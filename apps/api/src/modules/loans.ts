import {
  createConverter,
  isZero,
  loanOwed,
  monthlyInterest,
  negate,
  payoff,
  plain,
  ratio,
  sum,
  toMoney,
} from '@finora/finance';
import {
  createLoanEntrySchema,
  createLoanSchema,
  loanEntrySchema,
  loanOverviewSchema,
  loanSchema,
  updateLoanSchema,
  versionQuerySchema,
  type Loan,
} from '@finora/shared';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import { accounts, loanEntries, loans, transactions } from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { idempotencyHeader, once } from '../lib/idempotency';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { baseCurrency } from './dashboard';
import { listRates } from './exchange-rates';
import { checkPrecision, invalid, outdated, todayFor } from './ledger';
import { addLinked, removeLinked, type LinkedEntry } from './linked-entries';

export async function loadLoans(db: Queryable, workspaceId: string, id?: string) {
  const rows = await db
    .select()
    .from(loans)
    .where(
      and(
        eq(loans.workspaceId, workspaceId),
        isNull(loans.deletedAt),
        id ? eq(loans.id, id) : undefined,
      ),
    )
    .orderBy(sql`lower(${loans.name})`, loans.id);
  const entries = rows.length
    ? await db
        .select()
        .from(loanEntries)
        .where(
          inArray(
            loanEntries.loanId,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(asc(loanEntries.occurredOn), asc(loanEntries.createdAt))
    : [];
  return rows.map((row) => ({
    ...row,
    opening: row.amount,
    entries: entries.filter((e) => e.loanId === row.id).map((e) => ({ ...e, date: e.occurredOn })),
  }));
}
type LoadedLoan = Awaited<ReturnType<typeof loadLoans>>[number];
export function owedOn(loan: LoadedLoan, until?: string) {
  const owed = loanOwed(loan, loan.entries, until);
  if (!owed) throw new Error(`Loan ${loan.id} is repaid beyond what is owed`);
  return owed;
}

export function present(loan: LoadedLoan): Loan {
  const { currency, yearlyRate, monthlyPayment } = loan;
  const owed = owedOn(loan);
  // Everything ever borrowed, so that borrowing more does not look like a repayment undone.
  const borrowed = sum([
    loan.amount,
    ...loan.entries.filter((e) => e.kind === 'borrow').map((e) => e.principal),
  ]);
  const paid = sum(
    loan.entries.filter((e) => e.kind === 'payment').map((e) => e.principal),
  ).negated();
  return {
    id: loan.id,
    name: loan.name,
    type: loan.type,
    lender: loan.lender,
    currency,
    startsOn: loan.startsOn,
    notes: loan.notes,
    amount: toMoney(loan.amount, currency),
    owed: toMoney(owed, currency),
    repaid: owed.isZero() ? 1 : Math.min(1, ratio(paid, borrowed)),
    interestPaid: toMoney(sum(loan.entries.map((e) => e.interest)), currency),
    yearlyRate: yearlyRate && plain(yearlyRate),
    monthlyPayment: monthlyPayment && toMoney(monthlyPayment, currency),
    nextInterest: yearlyRate && monthlyInterest(owed, yearlyRate, currency),
    projection:
      yearlyRate && monthlyPayment ? payoff(owed, yearlyRate, monthlyPayment, currency) : null,
    entryCount: loan.entries.length,
    version: loan.version,
  };
}
async function getOne(db: Queryable, workspaceId: string, id: string) {
  const [row] = await loadLoans(db, workspaceId, id);
  if (!row) throw notFound();
  return present(row);
}
async function lock(tx: Transaction, workspaceId: string, id: string) {
  const [row] = await tx
    .select({ id: loans.id })
    .from(loans)
    .where(and(eq(loans.id, id), eq(loans.workspaceId, workspaceId), isNull(loans.deletedAt)))
    .for('update');
  if (!row) throw notFound();
  return (await loadLoans(tx, workspaceId, id))[0]!;
}

export const loanRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);
  const read = requireWorkspace('records:read');
  const write = requireWorkspace('records:write');
  const tags = ['loans'];

  app.get(
    '/',
    {
      preHandler: read,
      schema: {
        tags,
        summary: 'List loans and what is owed',
        params: inWorkspace,
        response: ok(loanOverviewSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      const currency = await baseCurrency(db, workspaceId);
      const convert = createConverter(await listRates(db, workspaceId), currency);
      const items = (await loadLoans(db, workspaceId)).map(present);
      const missing = new Set<string>();
      const amounts = items.flatMap((item) => {
        if (isZero(item.owed)) return [];
        const amount = convert(item.owed, item.currency, today);
        if (!amount) missing.add(item.currency);
        return amount ?? [];
      });
      return {
        data: {
          items,
          currency,
          total: toMoney(sum(amounts), currency),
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
        summary: 'Add a loan, and record money received',
        params: inWorkspace,
        headers: idempotencyHeader,
        body: createLoanSchema,
        response: created(loanSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { accountId, accountAmount, ...values } = request.body;
      const today = await todayFor(db, userId);
      if (values.startsOn > today) throw invalid('startsOn', 'Choose today or an earlier date');
      checkPrecision('amount', values.amount, values.currency);
      if (values.monthlyPayment)
        checkPrecision('monthlyPayment', values.monthlyPayment, values.currency);
      const id = await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          const [row] = await tx
            .insert(loans)
            .values({ ...values, workspaceId, createdBy: userId })
            .returning({ id: loans.id });
          if (accountId) {
            await addLinked(tx, request, today, {
              source: { type: 'loan', id: row!.id },
              direction: 'in',
              accountId,
              accountAmount,
              currency: values.currency,
              parts: [{ kind: 'capital', amount: values.amount }],
              date: values.startsOn,
              description: `Borrowed: ${values.name}`,
            });
          }
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'loan.created',
            entityType: 'loan',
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
        summary: 'Edit the terms of a loan',
        params: itemInWorkspace,
        body: updateLoanSchema,
        response: ok(loanSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { version, ...changes } = request.body;
      await db.transaction(async (tx) => {
        const loan = await lock(tx, workspaceId, id);
        if (loan.version !== version) throw outdated();
        if (changes.monthlyPayment)
          checkPrecision('monthlyPayment', changes.monthlyPayment, loan.currency);
        await tx
          .update(loans)
          .set({ ...changes, version: version + 1 })
          .where(eq(loans.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'loan.updated',
          entityType: 'loan',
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
        summary: 'Delete a loan without entries',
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
        const loan = await lock(tx, workspaceId, id);
        if (loan.version !== version) throw outdated();
        if (loan.entries.length > 0)
          throw new AppError(409, 'HAS_ENTRIES', 'Delete its payments and other entries first.');
        // Only the money received at the start can be left.
        const received = await tx
          .select({ id: transactions.id })
          .from(transactions)
          .where(and(eq(transactions.loanId, id), isNull(transactions.deletedAt)));
        await removeLinked(
          tx,
          request,
          received.map((row) => row.id),
        );
        await tx
          .update(loans)
          .set({ deletedAt: new Date(), version: version + 1 })
          .where(eq(loans.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'loan.deleted',
          entityType: 'loan',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/:id/entries',
    {
      preHandler: read,
      schema: {
        tags,
        summary: 'List payments, extra borrowing and corrections',
        params: itemInWorkspace,
        response: ok(z.array(loanEntrySchema)),
      },
    },
    async (request) => {
      const { workspaceId } = currentWorkspace(request);
      const { currency } = await getOne(db, workspaceId, request.params.id);
      const rows = await db
        .selectDistinctOn([loanEntries.occurredOn, loanEntries.createdAt, loanEntries.id], {
          entry: loanEntries,
          accountName: accounts.name,
        })
        .from(loanEntries)
        .leftJoin(
          transactions,
          or(
            eq(transactions.id, loanEntries.principalTransactionId),
            eq(transactions.id, loanEntries.interestTransactionId),
          ),
        )
        .leftJoin(accounts, eq(accounts.id, transactions.accountId))
        .where(eq(loanEntries.loanId, request.params.id))
        .orderBy(desc(loanEntries.occurredOn), desc(loanEntries.createdAt), loanEntries.id);
      return {
        data: rows.map(({ entry, accountName }) => ({
          id: entry.id,
          kind: entry.kind,
          date: entry.occurredOn,
          principal: toMoney(entry.principal, currency),
          interest: toMoney(entry.interest, currency),
          accountName,
          note: entry.note,
        })),
      };
    },
  );

  app.post(
    '/:id/entries',
    {
      preHandler: write,
      schema: {
        tags,
        summary: 'Record a payment, extra borrowing or a correction',
        params: itemInWorkspace,
        headers: idempotencyHeader,
        body: createLoanEntrySchema,
        response: created(loanSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { body } = request;
      const { kind, date, amount } = body;
      const interest = kind === 'payment' ? body.interest : '0';
      const today = await todayFor(db, userId);
      if (date > today) throw invalid('date', 'Choose today or an earlier date');
      await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          const loan = await lock(tx, workspaceId, id);
          checkPrecision('amount', amount, loan.currency);
          checkPrecision('interest', interest, loan.currency);
          if (date < loan.startsOn)
            throw invalid(
              'date',
              `This loan starts on ${loan.startsOn}. Choose that date or later.`,
            );
          const principal =
            kind === 'payment'
              ? negate(amount)
              : kind === 'borrow'
                ? amount
                : sum([amount]).minus(owedOn(loan, date)).toFixed();
          if (isZero(principal) && isZero(interest)) {
            throw invalid(
              'amount',
              kind === 'correction'
                ? 'This is already the amount owed on that date'
                : 'Enter an amount above zero',
            );
          }
          if (!loanOwed(loan, [...loan.entries, { date, principal }])) {
            throw invalid(
              'amount',
              kind === 'payment'
                ? 'This is more than you owe'
                : 'Later payments would then be more than you owe',
            );
          }
          let [principalTransactionId, interestTransactionId]: (string | null)[] = [null, null];
          if (body.accountId && kind !== 'correction') {
            const parts: LinkedEntry['parts'] = [];
            if (!isZero(amount)) parts.push({ kind: 'capital', amount });
            if (!isZero(interest))
              parts.push({ kind: 'expense', amount: interest, categoryId: body.categoryId });
            const ids = await addLinked(tx, request, today, {
              source: { type: 'loan', id },
              direction: kind === 'payment' ? 'out' : 'in',
              accountId: body.accountId,
              accountAmount: body.accountAmount,
              currency: loan.currency,
              parts,
              date,
              description: kind === 'payment' ? `Payment: ${loan.name}` : `Borrowed: ${loan.name}`,
            });
            principalTransactionId = ids[parts.findIndex((p) => p.kind === 'capital')] ?? null;
            interestTransactionId = ids[parts.findIndex((p) => p.kind === 'expense')] ?? null;
          }
          const [row] = await tx
            .insert(loanEntries)
            .values({
              workspaceId,
              loanId: id,
              kind,
              occurredOn: date,
              principal,
              interest,
              note: body.note,
              principalTransactionId,
              interestTransactionId,
              createdBy: userId,
            })
            .returning({ id: loanEntries.id });
          await audit(tx, request, {
            userId,
            workspaceId,
            action: `loan.${kind}`,
            entityType: 'loan',
            entityId: id,
            metadata: body,
          });
          return row!.id;
        }),
      );
      return reply.code(201).send({ data: await getOne(db, workspaceId, id) });
    },
  );

  app.delete(
    '/:id/entries/:entryId',
    {
      preHandler: write,
      schema: {
        tags,
        summary: 'Delete an entry and its account side',
        params: itemInWorkspace.extend({ entryId: z.uuid() }),
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id, entryId } = request.params;
      await db.transaction(async (tx) => {
        const loan = await lock(tx, workspaceId, id);
        const entry = loan.entries.find((e) => e.id === entryId);
        if (!entry) throw notFound();
        if (
          !loanOwed(
            loan,
            loan.entries.filter((e) => e !== entry),
          )
        ) {
          throw new AppError(
            409,
            'REPAID_LATER',
            'Later payments would then be more than you owe. Delete those first.',
          );
        }
        await tx.delete(loanEntries).where(eq(loanEntries.id, entryId));
        await removeLinked(tx, request, [
          entry.principalTransactionId,
          entry.interestTransactionId,
        ]);
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'loan.entry_deleted',
          entityType: 'loan',
          entityId: id,
          metadata: {
            kind: entry.kind,
            date: entry.date,
            principal: entry.principal,
            interest: entry.interest,
          },
        });
      });
      return reply.code(204).send(null);
    },
  );
};
