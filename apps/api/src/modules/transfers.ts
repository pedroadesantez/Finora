import { abs, compare, negate, toMoney } from '@finora/finance';
import {
  createTransferSchema,
  transferSchema,
  updateTransferSchema,
  versionQuerySchema,
} from '@finora/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import { transactions, transfers } from '../db/schema';
import { audit } from '../lib/audit';
import { notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { idempotencyHeader, once } from '../lib/idempotency';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { checkDate, checkPrecision, invalid, lockAccounts, outdated, todayFor } from './ledger';

async function legs(db: Queryable, transferId: string) {
  const rows = await db
    .select()
    .from(transactions)
    .where(and(eq(transactions.transferId, transferId), isNull(transactions.deletedAt)));
  const out = rows.find((row) => row.amount.startsWith('-'));
  const into = rows.find((row) => !row.amount.startsWith('-'));
  if (!out || !into) throw new Error(`Transfer ${transferId} does not have two entries`);
  return { out, into };
}

const live = (workspaceId: string, id: string) =>
  and(eq(transfers.id, id), eq(transfers.workspaceId, workspaceId), isNull(transfers.deletedAt));

async function getOne(db: Queryable, workspaceId: string, id: string) {
  const [transfer] = await db.select().from(transfers).where(live(workspaceId, id));
  if (!transfer) throw notFound();
  const { out, into } = await legs(db, id);
  return {
    id,
    fromAccountId: out.accountId,
    toAccountId: into.accountId,
    amount: toMoney(abs(out.amount), out.currency),
    receivedAmount: toMoney(into.amount, into.currency),
    status: out.status,
    date: out.occurredOn,
    description: out.description,
    notes: out.notes,
    version: transfer.version,
  };
}

async function lockTransfer(tx: Transaction, workspaceId: string, id: string, version: number) {
  const [row] = await tx.select().from(transfers).where(live(workspaceId, id)).for('update');
  if (!row) throw notFound();
  if (row.version !== version) throw outdated();
  return legs(tx, id);
}

/** Applies every rule and returns the two entries, which are always written together. */
async function prepare(
  tx: Transaction,
  workspaceId: string,
  today: string,
  body: z.output<typeof createTransferSchema>,
  previousAccountIds: string[] = [],
) {
  if (body.fromAccountId === body.toAccountId) {
    throw invalid('toAccountId', 'Choose two different accounts');
  }
  const use = await lockAccounts(tx, workspaceId, [
    body.fromAccountId,
    body.toAccountId,
    ...previousAccountIds,
  ]);
  const from = use(body.fromAccountId, 'fromAccountId');
  const to = use(body.toAccountId, 'toAccountId');
  previousAccountIds.forEach((id) => use(id, 'fromAccountId'));
  checkPrecision('amount', body.amount, from.currency);
  let received = body.amount;
  if (from.currency !== to.currency) {
    if (!body.receivedAmount) {
      throw invalid('receivedAmount', `Enter how much arrived in ${to.currency}`);
    }
    received = body.receivedAmount;
    checkPrecision('receivedAmount', received, to.currency);
  } else if (body.receivedAmount && compare(body.receivedAmount, body.amount) !== 0) {
    throw invalid(
      'receivedAmount',
      'Both accounts use the same currency, so the amounts must match. Record a fee as an expense.',
    );
  }
  checkDate(body, today, [from, to]);
  const shared = {
    kind: 'transfer' as const,
    status: body.status,
    occurredOn: body.date,
    description: body.description,
    notes: body.notes,
  };
  return {
    out: { ...shared, accountId: from.id, currency: from.currency, amount: negate(body.amount) },
    into: { ...shared, accountId: to.id, currency: to.currency, amount: received },
  };
}

export const transferRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  const write = requireWorkspace('records:write');

  app.get(
    '/:id',
    {
      preParsing: requireWorkspace('records:read'),
      schema: {
        tags: ['transfers'],
        summary: 'Get a transfer',
        params: itemInWorkspace,
        response: ok(transferSchema),
      },
    },
    async (request) => ({
      data: await getOne(db, currentWorkspace(request).workspaceId, request.params.id),
    }),
  );

  app.post(
    '/',
    {
      preParsing: write,
      schema: {
        tags: ['transfers'],
        summary: 'Move money between two accounts',
        params: inWorkspace,
        headers: idempotencyHeader,
        body: createTransferSchema,
        response: created(transferSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      const id = await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          const { out, into } = await prepare(tx, workspaceId, today, request.body);
          const [transfer] = await tx
            .insert(transfers)
            .values({ workspaceId, createdBy: userId })
            .returning({ id: transfers.id });
          const common = { workspaceId, createdBy: userId, transferId: transfer!.id };
          await tx.insert(transactions).values([
            { ...out, ...common },
            { ...into, ...common },
          ]);
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'transfer.created',
            entityType: 'transfer',
            entityId: transfer!.id,
            metadata: request.body,
          });
          return transfer!.id;
        }),
      );
      return reply.code(201).send({ data: await getOne(db, workspaceId, id) });
    },
  );

  app.put(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['transfers'],
        summary: 'Edit a transfer',
        params: itemInWorkspace,
        body: updateTransferSchema,
        response: ok(transferSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { version, ...body } = request.body;
      const today = await todayFor(db, userId);
      await db.transaction(async (tx) => {
        const before = await lockTransfer(tx, workspaceId, id, version);
        const { out, into } = await prepare(tx, workspaceId, today, body, [
          before.out.accountId,
          before.into.accountId,
        ]);
        const next = { version: version + 1 };
        await tx
          .update(transactions)
          .set({ ...out, ...next })
          .where(eq(transactions.id, before.out.id));
        await tx
          .update(transactions)
          .set({ ...into, ...next })
          .where(eq(transactions.id, before.into.id));
        await tx.update(transfers).set(next).where(eq(transfers.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'transfer.updated',
          entityType: 'transfer',
          entityId: id,
          metadata: {
            before: {
              fromAccountId: before.out.accountId,
              toAccountId: before.into.accountId,
              amount: before.out.amount,
              receivedAmount: before.into.amount,
              status: before.out.status,
              date: before.out.occurredOn,
            },
            after: body,
          },
        });
      });
      return { data: await getOne(db, workspaceId, id) };
    },
  );

  app.delete(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['transfers'],
        summary: 'Delete both entries of a transfer',
        params: itemInWorkspace,
        querystring: versionQuerySchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      await db.transaction(async (tx) => {
        const { out, into } = await lockTransfer(tx, workspaceId, id, request.query.version);
        const ids = [out.accountId, into.accountId];
        const use = await lockAccounts(tx, workspaceId, ids);
        ids.forEach((accountId) => use(accountId, 'fromAccountId'));
        const gone = { deletedAt: new Date(), version: request.query.version + 1 };
        await tx.update(transactions).set(gone).where(eq(transactions.transferId, id));
        await tx.update(transfers).set(gone).where(eq(transfers.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'transfer.deleted',
          entityType: 'transfer',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
