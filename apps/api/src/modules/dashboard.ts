import {
  cashFlow,
  createConverter,
  firstDay,
  lastDay,
  monthsEnding,
  totalBalances,
} from '@finora/finance';
import { dashboardSchema, monthSchema } from '@finora/shared';
import { and, count, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable } from '../db/client';
import { categories, transactions, workspaces } from '../db/schema';
import { inWorkspace, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { listAccounts } from './accounts';
import { listRates } from './exchange-rates';
import { todayFor } from './ledger';

const TREND_MONTHS = 6;

/** Posted entries of a period, added up per day, currency, kind and category. */
export const postedFlows = (db: Queryable, workspaceId: string, from: string, to: string) =>
  db
    .select({
      date: transactions.occurredOn,
      currency: transactions.currency,
      kind: transactions.kind,
      categoryId: transactions.categoryId,
      amount: sql<string>`sum(${transactions.amount})`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        isNull(transactions.deletedAt),
        eq(transactions.status, 'posted'),
        gte(transactions.occurredOn, from),
        lte(transactions.occurredOn, to),
      ),
    )
    .groupBy(
      transactions.occurredOn,
      transactions.currency,
      transactions.kind,
      transactions.categoryId,
    );

export async function baseCurrency(db: Queryable, workspaceId: string) {
  const [row] = await db
    .select({ currency: workspaces.baseCurrency })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return row!.currency;
}

export const dashboardRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);

  app.get(
    '/',
    {
      preParsing: requireWorkspace('records:read'),
      schema: {
        tags: ['dashboard'],
        summary: 'Balances today, and cash flow for a month, in the main currency',
        params: inWorkspace,
        querystring: z.object({ month: monthSchema.optional() }),
        response: ok(dashboardSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      const month = request.query.month ?? today.slice(0, 7);
      const months = monthsEnding(month, TREND_MONTHS);
      const live = and(eq(transactions.workspaceId, workspaceId), isNull(transactions.deletedAt));
      // One snapshot, so balances and cash flow describe the same moment.
      const [currency, accounts, rates, groups, names, pending] = await db.transaction(
        async (tx) =>
          [
            await baseCurrency(tx, workspaceId),
            await listAccounts(tx, workspaceId),
            await listRates(tx, workspaceId),
            await postedFlows(tx, workspaceId, firstDay(months[0]!), lastDay(month)),
            new Map(
              (
                await tx
                  .select({ id: categories.id, name: categories.name })
                  .from(categories)
                  .where(eq(categories.workspaceId, workspaceId))
              ).map((c) => [c.id, c.name]),
            ),
            (
              await tx
                .select({ n: count() })
                .from(transactions)
                .where(and(live, eq(transactions.status, 'pending')))
            )[0]!.n,
          ] as const,
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
      const convert = createConverter(rates, currency);
      const { held, owed, missing } = totalBalances(accounts, today, currency, convert);
      const flow = cashFlow(groups, months, currency, convert);
      return {
        data: {
          currency,
          month,
          balances: { held, owed },
          flow: flow.flows.at(-1)!,
          trend: flow.flows,
          spending: flow.spendingIn(month).map((item) => ({
            ...item,
            name: item.categoryId ? (names.get(item.categoryId) ?? null) : null,
          })),
          pendingCount: pending,
          missingRates: [...new Set([...missing, ...flow.missing])].sort(),
        },
      };
    },
  );
};
