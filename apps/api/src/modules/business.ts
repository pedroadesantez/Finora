import { createConverter, invoiceState, sum, toMoney } from '@finora/finance';
import {
  businessProfileInputSchema,
  businessProfileSchema,
  businessSummarySchema,
  periodSchema,
} from '@finora/shared';
import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Queryable } from '../db/client';
import { businesses, invoices } from '../db/schema';
import { audit } from '../lib/audit';
import { notFound } from '../lib/errors';
import { inWorkspace, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireBusiness, requireWorkspace } from '../plugins/auth';
import { baseCurrency } from './dashboard';
import { listRates } from './exchange-rates';
import { loadOpenInvoices } from './invoices';
import { outdated, todayFor } from './ledger';

export async function getProfile(db: Queryable, workspaceId: string) {
  const [row] = await db.select().from(businesses).where(eq(businesses.workspaceId, workspaceId));
  if (!row) throw notFound();
  return row;
}

export const businessRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);
  const tags = ['business'];

  app.get(
    '/',
    {
      preHandler: [requireWorkspace('records:read'), requireBusiness],
      schema: {
        tags,
        summary: 'Get the details printed on invoices',
        params: inWorkspace,
        response: ok(businessProfileSchema),
      },
    },
    async (request) => ({ data: await getProfile(db, currentWorkspace(request).workspaceId) }),
  );

  app.put(
    '/',
    {
      preHandler: [requireWorkspace('workspace:update'), requireBusiness],
      schema: {
        tags,
        summary: 'Change the details printed on invoices',
        params: inWorkspace,
        body: businessProfileInputSchema,
        response: ok(businessProfileSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { version, ...values } = request.body;
      const row = await db.transaction(async (tx) => {
        // Issuing an invoice raises the number and the version, so an old form cannot turn it back.
        const [updated] = await tx
          .update(businesses)
          .set({ ...values, version: version + 1 })
          .where(and(eq(businesses.workspaceId, workspaceId), eq(businesses.version, version)))
          .returning();
        if (!updated) throw outdated();
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'business.updated',
          entityType: 'business',
          entityId: workspaceId,
          metadata: values,
        });
        return updated;
      });
      return { data: row };
    },
  );

  app.get(
    '/summary',
    {
      preHandler: [requireWorkspace('records:read'), requireBusiness],
      schema: {
        tags,
        summary: 'Unpaid invoices today, and sales, purchases and tax for a period',
        params: inWorkspace,
        querystring: periodSchema,
        response: ok(businessSummarySchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { from, to } = request.query;
      const today = await todayFor(db, userId);
      const currency = await baseCurrency(db, workspaceId);
      const convert = createConverter(await listRates(db, workspaceId), currency);
      const open = await loadOpenInvoices(db, workspaceId);
      const issued = await db
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.workspaceId, workspaceId),
            eq(invoices.status, 'issued'),
            isNull(invoices.deletedAt),
            gte(invoices.issueDate, from),
            lte(invoices.issueDate, to),
          ),
        );
      const missing = new Set<string>();
      const total = (items: { amount: string; currency: string; date: string }[]) =>
        toMoney(
          sum(
            items.flatMap((item) => {
              const amount = convert(item.amount, item.currency, item.date);
              if (!amount) missing.add(item.currency);
              return amount ?? [];
            }),
          ),
          currency,
        );
      const side = (direction: 'sale' | 'purchase') => {
        const waiting = open
          .filter((i) => i.direction === direction)
          .map((i) => {
            const paid = sum(i.payments.map((p) => p.amount));
            return {
              currency: i.currency,
              date: today,
              amount: sum([i.total]).minus(paid).toFixed(),
              state: invoiceState({ ...i, status: 'issued', paid: paid.toFixed() }, today),
            };
          })
          .filter((i) => i.state !== 'paid');
        const mine = issued.filter((i) => i.direction === direction);
        const part = (key: 'net' | 'tax') =>
          total(mine.map((i) => ({ amount: i[key], currency: i.currency, date: i.issueDate })));
        return {
          open: total(waiting),
          overdue: total(waiting.filter((i) => i.state === 'overdue')),
          net: part('net'),
          tax: part('tax'),
        };
      };
      const [sales, purchases] = [side('sale'), side('purchase')];
      return {
        data: {
          currency,
          from,
          to,
          sales,
          purchases,
          taxDifference: toMoney(sum([sales.tax]).minus(purchases.tax), currency),
          missingRates: [...missing].sort(),
        },
      };
    },
  );
};
