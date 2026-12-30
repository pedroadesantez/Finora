import { isZero, sum, toMoney } from '@finora/finance';
import {
  accountSchema,
  createAccountSchema,
  updateAccountSchema,
  versionQuerySchema,
  type Account,
  type AccountTypeCode,
} from '@finora/shared';
import { and, eq, isNull, min, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import { accounts, accountTypes, bills, transactions } from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { checkPrecision, invalid, outdated, todayFor } from './ledger';

export async function listAccounts(
  db: Queryable,
  workspaceId: string,
  id?: string,
): Promise<Account[]> {
  const totalFor = (status: 'posted' | 'pending') =>
    sql<string>`coalesce(sum(${transactions.amount}) filter (where ${transactions.status} = ${status}), 0)`;
  // Added up per account rather than after a join, which is several times faster.
  const totals = db
    .select({
      posted: totalFor('posted').as('posted'),
      pending: totalFor('pending').as('pending'),
      entryCount: sql<number>`count(*)::int`.as('entry_count'),
    })
    .from(transactions)
    .where(and(eq(transactions.accountId, accounts.id), isNull(transactions.deletedAt)))
    .as('totals');
  const rows = await db
    .select({
      account: accounts,
      class: accountTypes.class,
      posted: totals.posted,
      pending: totals.pending,
      entryCount: totals.entryCount,
    })
    .from(accounts)
    .innerJoin(accountTypes, eq(accountTypes.code, accounts.type))
    .innerJoinLateral(totals, sql`true`)
    .where(
      and(
        eq(accounts.workspaceId, workspaceId),
        isNull(accounts.deletedAt),
        id ? eq(accounts.id, id) : undefined,
      ),
    )
    .orderBy(accountTypes.class, sql`lower(${accounts.name})`);
  return rows.map(({ account, posted, pending, ...rest }) => ({
    id: account.id,
    name: account.name,
    type: account.type as AccountTypeCode,
    class: rest.class,
    currency: account.currency,
    institution: account.institution,
    openingBalance: toMoney(account.openingBalance, account.currency),
    openingDate: account.openingDate,
    archived: account.archivedAt !== null,
    balance: toMoney(sum([account.openingBalance, posted]), account.currency),
    pending: toMoney(pending, account.currency),
    entryCount: rest.entryCount,
    version: account.version,
  }));
}

/**
 * Bills stop suggesting an account that can no longer be used. Comes before the account's own lock,
 * because paying a bill also locks the bill first. A refused change rolls this back.
 */
const forgetInBills = (tx: Transaction, accountId: string) =>
  tx.update(bills).set({ accountId: null }).where(eq(bills.accountId, accountId));

/** Takes the exclusive lock that waits for entries being recorded on this account. */
async function lockForChange(tx: Transaction, workspaceId: string, id: string, version: number) {
  const [row] = await tx
    .select()
    .from(accounts)
    .where(
      and(eq(accounts.id, id), eq(accounts.workspaceId, workspaceId), isNull(accounts.deletedAt)),
    )
    .for('update');
  if (!row) throw notFound();
  if (row.version !== version) throw outdated();
  return row;
}

export const accountRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  const read = requireWorkspace('records:read');
  const write = requireWorkspace('records:write');

  app.get(
    '/',
    {
      preParsing: read,
      schema: {
        tags: ['accounts'],
        summary: 'List accounts with their balances',
        params: inWorkspace,
        response: ok(z.array(accountSchema)),
      },
    },
    async (request) => ({ data: await listAccounts(db, currentWorkspace(request).workspaceId) }),
  );

  app.get(
    '/:id',
    {
      preParsing: read,
      schema: {
        tags: ['accounts'],
        summary: 'Get an account',
        params: itemInWorkspace,
        response: ok(accountSchema),
      },
    },
    async (request) => {
      const [account] = await listAccounts(
        db,
        currentWorkspace(request).workspaceId,
        request.params.id,
      );
      if (!account) throw notFound();
      return { data: account };
    },
  );

  app.post(
    '/',
    {
      preParsing: write,
      schema: {
        tags: ['accounts'],
        summary: 'Add an account',
        params: inWorkspace,
        body: createAccountSchema,
        response: created(accountSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { body } = request;
      checkPrecision('openingBalance', body.openingBalance, body.currency);
      if (body.openingDate > (await todayFor(db, userId))) {
        throw invalid('openingDate', 'Choose today or an earlier date');
      }
      const id = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(accounts)
          .values({ ...body, workspaceId, createdBy: userId })
          .returning({ id: accounts.id });
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'account.created',
          entityType: 'account',
          entityId: row!.id,
          metadata: body,
        });
        return row!.id;
      });
      const [account] = await listAccounts(db, workspaceId, id);
      return reply.code(201).send({ data: account! });
    },
  );

  app.patch(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['accounts'],
        summary: 'Edit, archive or restore an account',
        params: itemInWorkspace,
        body: updateAccountSchema,
        response: ok(accountSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { version, archived, ...changes } = request.body;
      const today = await todayFor(db, userId);
      await db.transaction(async (tx) => {
        if (archived) await forgetInBills(tx, id);
        const row = await lockForChange(tx, workspaceId, id, version);
        if (changes.openingBalance !== undefined && row.archivedAt && archived !== false) {
          throw new AppError(409, 'ACCOUNT_ARCHIVED', `Restore the account “${row.name}” first.`);
        }
        if (changes.openingBalance !== undefined) {
          checkPrecision('openingBalance', changes.openingBalance, row.currency);
        }
        if (changes.openingDate !== undefined) {
          if (changes.openingDate > today)
            throw invalid('openingDate', 'Choose today or an earlier date');
          const [first] = await tx
            .select({ date: min(transactions.occurredOn) })
            .from(transactions)
            .where(and(eq(transactions.accountId, id), isNull(transactions.deletedAt)));
          if (first?.date && changes.openingDate > first.date) {
            throw invalid(
              'openingDate',
              `This account has an entry on ${first.date}. Choose that date or earlier.`,
            );
          }
        }
        await tx
          .update(accounts)
          .set({
            ...changes,
            ...(archived !== undefined && { archivedAt: archived ? new Date() : null }),
            version: version + 1,
          })
          .where(eq(accounts.id, id));
        if (archived) {
          const [account] = await listAccounts(tx, workspaceId, id);
          const [waiting] = await tx
            .select({ n: sql<number>`count(*)::int` })
            .from(transactions)
            .where(
              and(
                eq(transactions.accountId, id),
                eq(transactions.status, 'pending'),
                isNull(transactions.deletedAt),
              ),
            );
          // An archived account is out of sight, so it must not hold money that totals still count.
          if (!isZero(account!.balance) || waiting!.n > 0) {
            throw new AppError(
              409,
              'ACCOUNT_NOT_EMPTY',
              'Only an account with a zero balance and no pending entries can be archived.',
            );
          }
        }
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'account.updated',
          entityType: 'account',
          entityId: id,
          metadata: { ...changes, archived },
        });
      });
      const [account] = await listAccounts(db, workspaceId, id);
      if (!account) throw notFound();
      return { data: account };
    },
  );

  app.delete(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['accounts'],
        summary: 'Delete an account without entries',
        params: itemInWorkspace,
        querystring: versionQuerySchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      await db.transaction(async (tx) => {
        await forgetInBills(tx, id);
        await lockForChange(tx, workspaceId, id, request.query.version);
        const [used] = await tx
          .select({ id: transactions.id })
          .from(transactions)
          .where(and(eq(transactions.accountId, id), isNull(transactions.deletedAt)))
          .limit(1);
        if (used) {
          throw new AppError(
            409,
            'IN_USE',
            'This account has entries. Delete them first, or archive the account.',
          );
        }
        await tx
          .update(accounts)
          .set({ deletedAt: new Date(), version: request.query.version + 1 })
          .where(eq(accounts.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'account.deleted',
          entityType: 'account',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
