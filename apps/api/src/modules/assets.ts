import { assetValue, createConverter, sum, toMoney } from '@finora/finance';
import {
  assetOverviewSchema,
  assetSchema,
  createAssetSchema,
  sellAssetSchema,
  setValuationSchema,
  updateAssetSchema,
  valuationSchema,
  versionQuerySchema,
  type Asset,
} from '@finora/shared';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import { assets, assetValuations, transactions } from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { idempotencyHeader, once } from '../lib/idempotency';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { baseCurrency } from './dashboard';
import { listRates } from './exchange-rates';
import { checkPrecision, invalid, outdated, todayFor } from './ledger';
import { addLinked, removeLinked } from './linked-entries';

export async function loadAssets(db: Queryable, workspaceId: string, id?: string) {
  const rows = await db
    .select()
    .from(assets)
    .where(
      and(
        eq(assets.workspaceId, workspaceId),
        isNull(assets.deletedAt),
        id ? eq(assets.id, id) : undefined,
      ),
    )
    .orderBy(sql`${assets.soldOn} desc nulls first`, sql`lower(${assets.name})`, assets.id);
  const valuations = rows.length
    ? await db
        .select()
        .from(assetValuations)
        .where(
          inArray(
            assetValuations.assetId,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(desc(assetValuations.date))
    : [];
  return rows.map((row) => ({
    ...row,
    valuations: valuations.filter((v) => v.assetId === row.id),
  }));
}

export function present(row: Awaited<ReturnType<typeof loadAssets>>[number]): Asset {
  const money = (amount: string) => toMoney(amount, row.currency);
  const value = money(assetValue(row, row.valuations, '9999-12-31'));
  const cost = money(row.cost);
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    currency: row.currency,
    acquiredOn: row.acquiredOn,
    notes: row.notes,
    cost,
    value,
    valuedOn: row.valuations[0]?.date ?? null,
    soldOn: row.soldOn,
    salePrice: row.salePrice && money(row.salePrice),
    gain: toMoney(sum([row.salePrice ?? value]).minus(cost), row.currency),
    version: row.version,
  };
}
async function getOne(db: Queryable, workspaceId: string, id: string) {
  const [row] = await loadAssets(db, workspaceId, id);
  if (!row) throw notFound();
  return present(row);
}
async function lock(tx: Transaction, workspaceId: string, id: string) {
  const [row] = await tx
    .select()
    .from(assets)
    .where(and(eq(assets.id, id), eq(assets.workspaceId, workspaceId), isNull(assets.deletedAt)))
    .for('update');
  if (!row) throw notFound();
  return row;
}
/** Purchase entries leave an account and sale entries reach one, so the sign tells them apart. */
const linkedIds = async (tx: Transaction, assetId: string, only?: 'sale') =>
  (
    await tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.assetId, assetId),
          isNull(transactions.deletedAt),
          only ? sql`${transactions.amount} > 0` : undefined,
        ),
      )
  ).map((row) => row.id);

export const assetRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);
  const read = requireWorkspace('records:read');
  const write = requireWorkspace('records:write');
  const tags = ['assets'];

  app.get(
    '/',
    {
      preHandler: read,
      schema: {
        tags,
        summary: 'List assets and what they are worth',
        params: inWorkspace,
        response: ok(assetOverviewSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      const currency = await baseCurrency(db, workspaceId);
      const convert = createConverter(await listRates(db, workspaceId), currency);
      const items = (await loadAssets(db, workspaceId)).map(present);
      const missing = new Set<string>();
      const values = items.flatMap((item) => {
        if (item.soldOn) return [];
        const amount = convert(item.value, item.currency, today);
        if (!amount) missing.add(item.currency);
        return amount ?? [];
      });
      return {
        data: {
          items,
          currency,
          total: toMoney(sum(values), currency),
          missingRates: [...missing].sort(),
        },
      };
    },
  );

  app.post(
    '/',
    {
      preHandler: write,
      schema: {
        tags,
        summary: 'Add an asset, and record what was paid for it',
        params: inWorkspace,
        headers: idempotencyHeader,
        body: createAssetSchema,
        response: created(assetSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { accountId, accountAmount, ...values } = request.body;
      const today = await todayFor(db, userId);
      if (values.acquiredOn > today) throw invalid('acquiredOn', 'Choose today or an earlier date');
      checkPrecision('cost', values.cost, values.currency);
      const id = await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          const [row] = await tx
            .insert(assets)
            .values({ ...values, workspaceId, createdBy: userId })
            .returning({ id: assets.id });
          if (accountId) {
            await addLinked(tx, request, today, {
              source: { type: 'asset', id: row!.id },
              direction: 'out',
              accountId,
              accountAmount,
              partly: true,
              currency: values.currency,
              parts: [{ kind: 'capital', amount: values.cost }],
              date: values.acquiredOn,
              description: `Bought ${values.name}`,
            });
          }
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'asset.created',
            entityType: 'asset',
            entityId: row!.id,
            metadata: request.body,
          });
          return row!.id;
        }),
      );
      return reply.code(201).send({ data: await getOne(db, workspaceId, id) });
    },
  );

  app.patch(
    '/:id',
    {
      preHandler: write,
      schema: {
        tags,
        summary: 'Edit the details of an asset',
        params: itemInWorkspace,
        body: updateAssetSchema,
        response: ok(assetSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { version, ...changes } = request.body;
      await db.transaction(async (tx) => {
        if ((await lock(tx, workspaceId, id)).version !== version) throw outdated();
        await tx
          .update(assets)
          .set({ ...changes, version: version + 1 })
          .where(eq(assets.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'asset.updated',
          entityType: 'asset',
          entityId: id,
          metadata: changes,
        });
      });
      return { data: await getOne(db, workspaceId, id) };
    },
  );

  app.delete(
    '/:id',
    {
      preHandler: write,
      schema: {
        tags,
        summary: 'Delete an asset and its account entries',
        params: itemInWorkspace,
        querystring: versionQuerySchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { version } = request.query;
      await db.transaction(async (tx) => {
        if ((await lock(tx, workspaceId, id)).version !== version) throw outdated();
        await removeLinked(tx, request, await linkedIds(tx, id));
        await tx
          .update(assets)
          .set({ deletedAt: new Date(), version: version + 1 })
          .where(eq(assets.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'asset.deleted',
          entityType: 'asset',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/:id/valuations',
    {
      preHandler: read,
      schema: {
        tags,
        summary: 'List valuations',
        params: itemInWorkspace,
        response: ok(z.array(valuationSchema)),
      },
    },
    async (request) => {
      const [asset] = await loadAssets(
        db,
        currentWorkspace(request).workspaceId,
        request.params.id,
      );
      if (!asset) throw notFound();
      return {
        data: asset.valuations.map(({ id, date, value }) => ({
          id,
          date,
          value: toMoney(value, asset.currency),
        })),
      };
    },
  );

  app.put(
    '/:id/valuations',
    {
      preHandler: write,
      schema: {
        tags,
        summary: 'Set what an asset is worth on a date',
        params: itemInWorkspace,
        body: setValuationSchema,
        response: ok(assetSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { date, value } = request.body;
      const today = await todayFor(db, userId);
      await db.transaction(async (tx) => {
        const asset = await lock(tx, workspaceId, id);
        checkPrecision('value', value, asset.currency);
        if (date > today) throw invalid('date', 'Choose today or an earlier date');
        if (date < asset.acquiredOn) throw invalid('date', 'You did not own it yet on that date');
        if (asset.soldOn && date >= asset.soldOn)
          throw invalid('date', 'It was already sold on that date');
        await tx
          .insert(assetValuations)
          .values({ workspaceId, assetId: id, date, value })
          .onConflictDoUpdate({
            target: [assetValuations.assetId, assetValuations.date],
            set: { value, updatedAt: new Date() },
          });
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'asset.valued',
          entityType: 'asset',
          entityId: id,
          metadata: request.body,
        });
      });
      return { data: await getOne(db, workspaceId, id) };
    },
  );

  app.delete(
    '/:id/valuations/:valuationId',
    {
      preHandler: write,
      schema: {
        tags,
        summary: 'Delete a valuation',
        params: itemInWorkspace.extend({ valuationId: z.uuid() }),
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id, valuationId } = request.params;
      await db.transaction(async (tx) => {
        await lock(tx, workspaceId, id);
        const [row] = await tx
          .delete(assetValuations)
          .where(and(eq(assetValuations.id, valuationId), eq(assetValuations.assetId, id)))
          .returning({ date: assetValuations.date, value: assetValuations.value });
        if (!row) throw notFound();
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'asset.valuation_deleted',
          entityType: 'asset',
          entityId: id,
          metadata: row,
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/:id/sale',
    {
      preHandler: write,
      schema: {
        tags,
        summary: 'Sell an asset',
        params: itemInWorkspace,
        headers: idempotencyHeader,
        body: sellAssetSchema,
        response: created(assetSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { date, price, accountId, accountAmount } = request.body;
      const today = await todayFor(db, userId);
      await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          const asset = await lock(tx, workspaceId, id);
          if (asset.soldOn)
            throw new AppError(409, 'ALREADY_SOLD', `“${asset.name}” was already sold.`);
          checkPrecision('price', price, asset.currency);
          if (date > today) throw invalid('date', 'Choose today or an earlier date');
          if (date < asset.acquiredOn) throw invalid('date', 'You did not own it yet on that date');
          if (accountId) {
            await addLinked(tx, request, today, {
              source: { type: 'asset', id },
              direction: 'in',
              accountId,
              accountAmount,
              currency: asset.currency,
              parts: [{ kind: 'capital', amount: price }],
              date,
              description: `Sold ${asset.name}`,
            });
          }
          await tx
            .update(assets)
            .set({ soldOn: date, salePrice: price, version: asset.version + 1 })
            .where(eq(assets.id, id));
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'asset.sold',
            entityType: 'asset',
            entityId: id,
            metadata: request.body,
          });
          return id;
        }),
      );
      return reply.code(201).send({ data: await getOne(db, workspaceId, id) });
    },
  );

  app.delete(
    '/:id/sale',
    {
      preHandler: write,
      schema: { tags, summary: 'Undo a sale', params: itemInWorkspace, response: noContent },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      await db.transaction(async (tx) => {
        const asset = await lock(tx, workspaceId, id);
        if (!asset.soldOn) throw notFound();
        await removeLinked(tx, request, await linkedIds(tx, id, 'sale'));
        await tx
          .update(assets)
          .set({ soldOn: null, salePrice: null, version: asset.version + 1 })
          .where(eq(assets.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'asset.sale_undone',
          entityType: 'asset',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
