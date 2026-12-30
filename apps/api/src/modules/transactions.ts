import { negate, toMoney } from '@finora/finance';
import {
  createTransactionSchema,
  listTransactionsSchema,
  OWNER_KINDS,
  partySchema,
  transactionSchema,
  updateTransactionSchema,
  versionQuerySchema,
  type Transaction as TransactionView,
} from '@finora/shared';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import { accounts, billPayments, categories, transactions } from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok, page } from '../lib/http';
import { idempotencyHeader, once } from '../lib/idempotency';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import {
  checkCategory,
  checkDate,
  checkPrecision,
  invalid,
  lockAccounts,
  outdated,
  todayFor,
} from './ledger';

const otherLeg = alias(transactions, 'other_leg');
const otherAccount = alias(accounts, 'other_account');

function select(db: Queryable, where: SQL | undefined) {
  return db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      accountName: accounts.name,
      archivedAt: accounts.archivedAt,
      categoryId: transactions.categoryId,
      categoryName: categories.name,
      transferId: transactions.transferId,
      counterpartName: otherAccount.name,
      investmentId: transactions.investmentId,
      assetId: transactions.assetId,
      loanId: transactions.loanId,
      invoiceId: transactions.invoiceId,
      kind: transactions.kind,
      status: transactions.status,
      date: transactions.occurredOn,
      amount: transactions.amount,
      currency: transactions.currency,
      description: transactions.description,
      party: transactions.party,
      notes: transactions.notes,
      version: transactions.version,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .leftJoin(
      otherLeg,
      and(eq(otherLeg.transferId, transactions.transferId), ne(otherLeg.id, transactions.id)),
    )
    .leftJoin(otherAccount, eq(otherAccount.id, otherLeg.accountId))
    .where(where)
    .$dynamic();
}
type Row = Awaited<ReturnType<typeof select>>[number];
function sourceOf(
  row: Pick<Row, 'investmentId' | 'assetId' | 'loanId' | 'invoiceId'>,
): TransactionView['source'] {
  if (row.investmentId) return { type: 'investment', id: row.investmentId };
  if (row.assetId) return { type: 'asset', id: row.assetId };
  if (row.loanId) return { type: 'loan', id: row.loanId };
  if (row.invoiceId) return { type: 'invoice', id: row.invoiceId };
  return null;
}
const present = ({
  archivedAt,
  investmentId,
  assetId,
  loanId,
  invoiceId,
  ...row
}: Row): TransactionView => ({
  ...row,
  source: sourceOf({ investmentId, assetId, loanId, invoiceId }),
  accountArchived: archivedAt !== null,
  amount: toMoney(row.amount, row.currency),
});

async function getOne(db: Queryable, workspaceId: string, id: string) {
  const [row] = await select(
    db,
    and(
      eq(transactions.id, id),
      eq(transactions.workspaceId, workspaceId),
      isNull(transactions.deletedAt),
    ),
  );
  if (!row) throw notFound();
  return present(row);
}

async function lockEntry(tx: Transaction, workspaceId: string, id: string, version: number) {
  const [row] = await tx
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.id, id),
        eq(transactions.workspaceId, workspaceId),
        isNull(transactions.deletedAt),
      ),
    )
    .for('update');
  if (!row) throw notFound();
  if (row.transferId) {
    throw new AppError(
      409,
      'PART_OF_TRANSFER',
      'This entry belongs to a transfer. Change the transfer instead.',
    );
  }
  const source = sourceOf(row);
  if (source) {
    throw new AppError(
      409,
      'PART_OF_RECORD',
      `This entry belongs to ${{ investment: 'an investment', asset: 'an asset', loan: 'a loan', invoice: 'an invoice' }[source.type]}. Change it there instead.`,
    );
  }
  if (row.version !== version) throw outdated();
  return row;
}

async function billPaymentOf(tx: Transaction, transactionId: string) {
  const [row] = await tx
    .select({ id: billPayments.id })
    .from(billPayments)
    .where(eq(billPayments.transactionId, transactionId));
  return row;
}

/** Applies every rule and returns the columns to store. */
async function prepare(
  tx: Transaction,
  workspaceId: string,
  today: string,
  body: z.output<typeof createTransactionSchema>,
  previous?: { accountId: string; categoryId: string | null },
) {
  const ids = [body.accountId, ...(previous ? [previous.accountId] : [])];
  const use = await lockAccounts(tx, workspaceId, ids);
  const account = use(body.accountId, 'accountId');
  if (previous) use(previous.accountId, 'accountId');
  checkPrecision('amount', body.amount, account.currency);
  checkDate(body, today, [account]);
  if (body.kind === 'contribution' || body.kind === 'withdrawal') {
    if (body.categoryId) throw invalid('categoryId', 'Money of the owner has no category');
  } else if (body.categoryId) {
    await checkCategory(tx, workspaceId, body.categoryId, body.kind, previous?.categoryId);
  }
  const { date, amount, ...rest } = body;
  return {
    ...rest,
    occurredOn: date,
    amount: body.kind === 'expense' || body.kind === 'withdrawal' ? negate(amount) : amount,
    currency: account.currency,
  };
}

/** Records an entry inside the caller's database transaction. Used by bills as well. */
export async function insertEntry(
  tx: Transaction,
  request: FastifyRequest,
  today: string,
  body: z.output<typeof createTransactionSchema>,
) {
  const { workspaceId, userId } = currentWorkspace(request);
  const values = await prepare(tx, workspaceId, today, body);
  const [row] = await tx
    .insert(transactions)
    .values({ ...values, workspaceId, createdBy: userId })
    .returning({ id: transactions.id });
  await audit(tx, request, {
    userId,
    workspaceId,
    action: 'transaction.created',
    entityType: 'transaction',
    entityId: row!.id,
    metadata: body,
  });
  return row!.id;
}

/** Only a business has an owner whose money is apart from its own. */
function checkOwnerKind(request: FastifyRequest, kind: string) {
  if (
    (OWNER_KINDS as readonly string[]).includes(kind) &&
    request.membership?.kind !== 'business'
  ) {
    throw invalid('kind', 'This is only available in a business');
  }
}

const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

export const transactionRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  const read = requireWorkspace('records:read');
  const write = requireWorkspace('records:write');

  app.get(
    '/',
    {
      preParsing: read,
      schema: {
        tags: ['transactions'],
        summary: 'Search transactions',
        params: inWorkspace,
        querystring: listTransactionsSchema,
        response: page(transactionSchema),
      },
    },
    async (request) => {
      const { workspaceId } = currentWorkspace(request);
      const q = request.query;
      const where = and(
        eq(transactions.workspaceId, workspaceId),
        isNull(transactions.deletedAt),
        q.accountId ? eq(transactions.accountId, q.accountId) : undefined,
        q.categoryId === 'none'
          ? and(isNull(transactions.categoryId), isNull(transactions.transferId))
          : q.categoryId
            ? eq(transactions.categoryId, q.categoryId)
            : undefined,
        q.kind && eq(transactions.kind, q.kind),
        q.status && eq(transactions.status, q.status),
        q.from ? gte(transactions.occurredOn, q.from) : undefined,
        q.to ? lte(transactions.occurredOn, q.to) : undefined,
        q.search
          ? or(
              ilike(transactions.description, likePattern(q.search)),
              ilike(transactions.notes, likePattern(q.search)),
              ilike(transactions.party, likePattern(q.search)),
            )
          : undefined,
      );
      const direction = q.order === 'asc' ? asc : desc;
      const column = q.sort === 'amount' ? transactions.amount : transactions.occurredOn;
      // The id breaks ties, so no entry repeats or goes missing between pages.
      const order = [
        direction(column),
        direction(transactions.createdAt),
        direction(transactions.id),
      ];
      const [ids, [total]] = await Promise.all([
        // The page is chosen first. Looking up names for every entry just to sort them is slow.
        db
          .select({ id: transactions.id })
          .from(transactions)
          .where(where)
          .orderBy(...order)
          .limit(q.pageSize)
          .offset((q.page - 1) * q.pageSize),
        db.select({ n: count() }).from(transactions).where(where),
      ]);
      const rows = ids.length
        ? await select(
            db,
            and(
              eq(transactions.workspaceId, workspaceId),
              isNull(transactions.deletedAt),
              inArray(
                transactions.id,
                ids.map((row) => row.id),
              ),
            ),
          ).orderBy(...order)
        : [];
      return {
        data: rows.map(present),
        meta: { page: q.page, pageSize: q.pageSize, total: total!.n },
      };
    },
  );

  app.get(
    '/parties',
    {
      preParsing: read,
      schema: {
        tags: ['transactions'],
        summary: 'People and companies in earlier entries, latest first',
        params: inWorkspace,
        response: ok(z.array(partySchema)),
      },
    },
    async (request) => {
      const latest = db
        .selectDistinctOn(
          [sql`lower(${transactions.party})`, sql`${transactions.kind} = 'income'`],
          {
            name: sql<string>`${transactions.party}`.as('name'),
            income: sql<boolean>`${transactions.kind} = 'income'`.as('income'),
            categoryId: transactions.categoryId,
            date: transactions.occurredOn,
          },
        )
        .from(transactions)
        .where(
          and(
            eq(transactions.workspaceId, currentWorkspace(request).workspaceId),
            isNull(transactions.deletedAt),
            isNotNull(transactions.party),
          ),
        )
        .orderBy(
          sql`lower(${transactions.party})`,
          sql`${transactions.kind} = 'income'`,
          desc(transactions.occurredOn),
          desc(transactions.createdAt),
        )
        .as('latest');
      return {
        data: await db
          .select({ name: latest.name, income: latest.income, categoryId: latest.categoryId })
          .from(latest)
          .orderBy(desc(latest.date), latest.name)
          .limit(300),
      };
    },
  );

  app.get(
    '/:id',
    {
      preParsing: read,
      schema: {
        tags: ['transactions'],
        summary: 'Get a transaction',
        params: itemInWorkspace,
        response: ok(transactionSchema),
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
        tags: ['transactions'],
        summary: 'Record income, an expense or a refund',
        params: inWorkspace,
        headers: idempotencyHeader,
        body: createTransactionSchema,
        response: created(transactionSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      checkOwnerKind(request, request.body.kind);
      const id = await db.transaction((tx) =>
        once(tx, request, workspaceId, () => insertEntry(tx, request, today, request.body)),
      );
      return reply.code(201).send({ data: await getOne(db, workspaceId, id) });
    },
  );

  app.put(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['transactions'],
        summary: 'Edit a transaction',
        params: itemInWorkspace,
        body: updateTransactionSchema,
        response: ok(transactionSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { version, ...body } = request.body;
      const today = await todayFor(db, userId);
      checkOwnerKind(request, request.body.kind);
      await db.transaction(async (tx) => {
        const before = await lockEntry(tx, workspaceId, id, version);
        if (body.kind !== 'expense' && (await billPaymentOf(tx, id))) {
          throw invalid('kind', 'This entry pays a bill, so it has to stay an expense');
        }
        const values = await prepare(tx, workspaceId, today, body, before);
        await tx
          .update(transactions)
          .set({ ...values, version: version + 1 })
          .where(eq(transactions.id, id));
        const { accountId, categoryId, kind, status, occurredOn, amount, description, party } =
          before;
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'transaction.updated',
          entityType: 'transaction',
          entityId: id,
          metadata: {
            before: {
              accountId,
              categoryId,
              kind,
              status,
              date: occurredOn,
              amount,
              description,
              party,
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
        tags: ['transactions'],
        summary: 'Delete a transaction',
        params: itemInWorkspace,
        querystring: versionQuerySchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      await db.transaction(async (tx) => {
        const row = await lockEntry(tx, workspaceId, id, request.query.version);
        (await lockAccounts(tx, workspaceId, [row.accountId]))(row.accountId, 'accountId');
        await tx
          .update(transactions)
          .set({ deletedAt: new Date(), version: row.version + 1 })
          .where(eq(transactions.id, id));
        // The bill it paid is due again.
        await tx.delete(billPayments).where(eq(billPayments.transactionId, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'transaction.deleted',
          entityType: 'transaction',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
