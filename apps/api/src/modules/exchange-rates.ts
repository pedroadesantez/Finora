import { plain, type Rate } from '@finora/finance';
import { exchangeRateInputSchema, exchangeRateSchema } from '@finora/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable } from '../db/client';
import { exchangeRates } from '../db/schema';
import { audit } from '../lib/audit';
import { notFound } from '../lib/errors';
import { inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';

const columns = {
  id: exchangeRates.id,
  fromCurrency: exchangeRates.fromCurrency,
  toCurrency: exchangeRates.toCurrency,
  rate: exchangeRates.rate,
  date: exchangeRates.date,
};
const present = <T extends Rate>(row: T): T => ({ ...row, rate: plain(row.rate) });

export async function listRates(db: Queryable, workspaceId: string) {
  const rows = await db
    .select(columns)
    .from(exchangeRates)
    .where(eq(exchangeRates.workspaceId, workspaceId))
    .orderBy(desc(exchangeRates.date), exchangeRates.fromCurrency, exchangeRates.toCurrency);
  return rows.map(present);
}

export const exchangeRateRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  const write = requireWorkspace('records:write');

  app.get(
    '/',
    {
      preParsing: requireWorkspace('records:read'),
      schema: {
        tags: ['exchange rates'],
        summary: 'List exchange rates',
        params: inWorkspace,
        response: ok(z.array(exchangeRateSchema)),
      },
    },
    async (request) => ({ data: await listRates(db, currentWorkspace(request).workspaceId) }),
  );

  app.put(
    '/',
    {
      preParsing: write,
      schema: {
        tags: ['exchange rates'],
        summary: 'Set the rate for a pair of currencies on a date',
        params: inWorkspace,
        body: exchangeRateInputSchema,
        response: ok(exchangeRateSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const row = await db.transaction(async (tx) => {
        const [saved] = await tx
          .insert(exchangeRates)
          .values({ ...request.body, workspaceId, createdBy: userId })
          .onConflictDoUpdate({
            target: [
              exchangeRates.workspaceId,
              exchangeRates.fromCurrency,
              exchangeRates.toCurrency,
              exchangeRates.date,
            ],
            set: { rate: request.body.rate, updatedAt: new Date() },
          })
          .returning(columns);
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'exchange_rate.set',
          entityType: 'exchange_rate',
          entityId: saved!.id,
          metadata: request.body,
        });
        return saved!;
      });
      return { data: present(row) };
    },
  );

  app.delete(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['exchange rates'],
        summary: 'Delete an exchange rate',
        params: itemInWorkspace,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      await db.transaction(async (tx) => {
        const [row] = await tx
          .delete(exchangeRates)
          .where(and(eq(exchangeRates.id, id), eq(exchangeRates.workspaceId, workspaceId)))
          .returning(columns);
        if (!row) throw notFound();
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'exchange_rate.deleted',
          entityType: 'exchange_rate',
          entityId: id,
          metadata: row,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
