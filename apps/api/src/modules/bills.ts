import {
  addMonths,
  createConverter,
  monthlyCost,
  nextOpenDate,
  openDates,
  addDays,
  toMoney,
  abs,
} from '@finora/finance';
import {
  billActiveSchema,
  billOverviewSchema,
  billPaymentSchema,
  billSchema,
  createBillSchema,
  payBillSchema,
  settleBillSchema,
  updateBillSchema,
  versionQuerySchema,
  type Bill,
} from '@finora/shared';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import { billPayments, bills, categories, transactions } from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { idempotencyHeader, once } from '../lib/idempotency';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { baseCurrency } from './dashboard';
import { listRates } from './exchange-rates';
import { checkCategory, checkPrecision, invalid, lockAccounts, outdated, todayFor } from './ledger';
import { insertEntry } from './transactions';

/** Bills with the due dates already paid or skipped. */
export async function loadBills(db: Queryable, workspaceId: string, id?: string) {
  const rows = await db
    .select({ bill: bills, categoryName: categories.name })
    .from(bills)
    .leftJoin(categories, eq(categories.id, bills.categoryId))
    .where(
      and(
        eq(bills.workspaceId, workspaceId),
        isNull(bills.deletedAt),
        id ? eq(bills.id, id) : undefined,
      ),
    )
    .orderBy(asc(bills.createdAt));
  const handled = new Map<string, Map<string, 'paid' | 'skipped'>>();
  if (rows.length > 0) {
    const payments = await db
      .select({
        billId: billPayments.billId,
        dueDate: billPayments.dueDate,
        status: billPayments.status,
      })
      .from(billPayments)
      .where(
        inArray(
          billPayments.billId,
          rows.map((row) => row.bill.id),
        ),
      );
    for (const { billId, dueDate, status } of payments) {
      handled.set(billId, (handled.get(billId) ?? new Map()).set(dueDate, status));
    }
  }
  return rows.map(({ bill, categoryName }) => {
    const done = handled.get(bill.id) ?? new Map<string, 'paid' | 'skipped'>();
    return { ...bill, categoryName, done, doneDates: new Set(done.keys()) };
  });
}

export async function listBills(
  db: Queryable,
  workspaceId: string,
  today: string,
  id?: string,
): Promise<Bill[]> {
  const rows = await loadBills(db, workspaceId, id);
  return rows
    .map((bill) => ({
      id: bill.id,
      kind: bill.kind,
      name: bill.name,
      amount: toMoney(bill.amount, bill.currency),
      currency: bill.currency,
      accountId: bill.accountId,
      categoryId: bill.categoryId,
      categoryName: bill.categoryName,
      unit: bill.unit,
      every: bill.every,
      endsOn: bill.endsOn,
      remindDays: bill.remindDays,
      notes: bill.notes,
      active: bill.stoppedAt === null,
      nextDue: nextOpenDate(bill, bill.doneDates),
      overdueCount: bill.stoppedAt ? 0 : openDates(bill, bill.doneDates, addDays(today, -1)).length,
      version: bill.version,
    }))
    .sort(
      (a, b) =>
        (a.nextDue ?? '9999').localeCompare(b.nextDue ?? '9999') || a.name.localeCompare(b.name),
    );
}

async function lockBill(tx: Transaction, workspaceId: string, id: string) {
  const [locked] = await tx
    .select({ id: bills.id })
    .from(bills)
    .where(and(eq(bills.id, id), eq(bills.workspaceId, workspaceId), isNull(bills.deletedAt)))
    .for('update');
  if (!locked) throw notFound();
  const [bill] = await loadBills(tx, workspaceId, id);
  return bill!;
}

/** Locks the bill and checks that this date is still waiting for a payment. */
async function claimDate(tx: Transaction, workspaceId: string, id: string, dueDate: string) {
  const bill = await lockBill(tx, workspaceId, id);
  if (bill.stoppedAt) throw new AppError(409, 'BILL_STOPPED', `Resume “${bill.name}” first.`);
  if (bill.doneDates.has(dueDate)) {
    throw new AppError(409, 'ALREADY_HANDLED', 'This due date was already paid or skipped.');
  }
  if (!openDates(bill, bill.doneDates, dueDate).includes(dueDate)) {
    throw invalid('dueDate', 'This bill is not due on that date');
  }
  return bill;
}

async function checkBill(
  tx: Transaction,
  workspaceId: string,
  body: z.output<typeof createBillSchema>,
  previousCategoryId?: string | null,
) {
  checkPrecision('amount', body.amount, body.currency);
  if (body.accountId)
    (await lockAccounts(tx, workspaceId, [body.accountId]))(body.accountId, 'accountId');
  if (body.categoryId)
    await checkCategory(tx, workspaceId, body.categoryId, 'expense', previousCategoryId);
}
const checkStart = (nextDue: string, today: string) => {
  // Keeps a mistyped year from producing hundreds of overdue dates.
  if (nextDue < addMonths(today, -12))
    throw invalid('nextDue', 'Choose a date within the last 12 months or later');
};

export const billRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  const read = requireWorkspace('records:read');
  const write = requireWorkspace('records:write');
  const getOne = async (workspaceId: string, id: string, today: string) => {
    const [bill] = await listBills(db, workspaceId, today, id);
    if (!bill) throw notFound();
    return bill;
  };

  app.get(
    '/',
    {
      preParsing: read,
      schema: {
        tags: ['bills'],
        summary: 'List bills and subscriptions',
        params: inWorkspace,
        response: ok(billOverviewSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      const items = await listBills(db, workspaceId, today);
      const currency = await baseCurrency(db, workspaceId);
      const convert = createConverter(await listRates(db, workspaceId), currency);
      const cost = (kind: Bill['kind']) =>
        monthlyCost(
          items.filter((b) => b.kind === kind && b.active && b.nextDue),
          today,
          currency,
          convert,
        );
      const [bill, subscription] = [cost('bill'), cost('subscription')];
      return {
        data: {
          items,
          currency,
          monthlyCost: { bill: bill.amount, subscription: subscription.amount },
          missingRates: [...new Set([...bill.missing, ...subscription.missing])].sort(),
        },
      };
    },
  );

  app.post(
    '/',
    {
      preParsing: write,
      schema: {
        tags: ['bills'],
        summary: 'Add a bill or subscription',
        params: inWorkspace,
        body: createBillSchema,
        response: created(billSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      const { nextDue, ...values } = request.body;
      checkStart(nextDue, today);
      const id = await db.transaction(async (tx) => {
        await checkBill(tx, workspaceId, request.body);
        const [row] = await tx
          .insert(bills)
          .values({ ...values, firstDue: nextDue, workspaceId, createdBy: userId })
          .returning({ id: bills.id });
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'bill.created',
          entityType: 'bill',
          entityId: row!.id,
          metadata: request.body,
        });
        return row!.id;
      });
      return reply.code(201).send({ data: await getOne(workspaceId, id, today) });
    },
  );

  app.put(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['bills'],
        summary: 'Edit a bill or subscription',
        params: itemInWorkspace,
        body: updateBillSchema,
        response: ok(billSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { version, nextDue, ...values } = request.body;
      const today = await todayFor(db, userId);
      await db.transaction(async (tx) => {
        const bill = await lockBill(tx, workspaceId, id);
        if (bill.version !== version) throw outdated();
        await checkBill(tx, workspaceId, request.body, bill.categoryId);
        // Keep counting from the original date unless the schedule itself changed.
        const rescheduled =
          values.unit !== bill.unit ||
          values.every !== bill.every ||
          nextDue !== nextOpenDate(bill, bill.doneDates);
        if (rescheduled) {
          checkStart(nextDue, today);
          if (bill.doneDates.has(nextDue))
            throw invalid('nextDue', 'This date was already paid or skipped');
        }
        await tx
          .update(bills)
          .set({ ...values, ...(rescheduled && { firstDue: nextDue }), version: version + 1 })
          .where(eq(bills.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'bill.updated',
          entityType: 'bill',
          entityId: id,
          metadata: request.body,
        });
      });
      return { data: await getOne(workspaceId, id, today) };
    },
  );

  app.patch(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['bills'],
        summary: 'Stop or resume a bill',
        params: itemInWorkspace,
        body: billActiveSchema,
        response: ok(billSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { active, version } = request.body;
      await db.transaction(async (tx) => {
        const bill = await lockBill(tx, workspaceId, id);
        if (bill.version !== version) throw outdated();
        await tx
          .update(bills)
          .set({ stoppedAt: active ? null : new Date(), version: version + 1 })
          .where(eq(bills.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: active ? 'bill.resumed' : 'bill.stopped',
          entityType: 'bill',
          entityId: id,
        });
      });
      return { data: await getOne(workspaceId, id, await todayFor(db, userId)) };
    },
  );

  app.delete(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['bills'],
        summary: 'Delete a bill, keeping its recorded payments',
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
        const bill = await lockBill(tx, workspaceId, id);
        if (bill.version !== version) throw outdated();
        await tx
          .update(bills)
          .set({ deletedAt: new Date(), version: version + 1 })
          .where(eq(bills.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'bill.deleted',
          entityType: 'bill',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/:id/payments',
    {
      preParsing: read,
      schema: {
        tags: ['bills'],
        summary: 'List paid and skipped dates',
        params: itemInWorkspace,
        response: ok(z.array(billPaymentSchema)),
      },
    },
    async (request) => {
      const { workspaceId } = currentWorkspace(request);
      const { id } = request.params;
      if ((await loadBills(db, workspaceId, id)).length === 0) throw notFound();
      const rows = await db
        .select({
          id: billPayments.id,
          dueDate: billPayments.dueDate,
          status: billPayments.status,
          transactionId: billPayments.transactionId,
          amount: transactions.amount,
          currency: transactions.currency,
          paidOn: transactions.occurredOn,
        })
        .from(billPayments)
        .leftJoin(transactions, eq(transactions.id, billPayments.transactionId))
        .where(eq(billPayments.billId, id))
        .orderBy(desc(billPayments.dueDate))
        .limit(100);
      return {
        data: rows.map((row) => ({
          ...row,
          amount: row.amount && row.currency ? toMoney(abs(row.amount), row.currency) : null,
        })),
      };
    },
  );

  app.post(
    '/:id/payments',
    {
      preParsing: write,
      schema: {
        tags: ['bills'],
        summary: 'Pay a due date and record the expense',
        params: itemInWorkspace,
        headers: idempotencyHeader,
        body: payBillSchema,
        response: created(billSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { dueDate, accountId, amount, date } = request.body;
      const today = await todayFor(db, userId);
      await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          const bill = await claimDate(tx, workspaceId, id, dueDate);
          const [category] = bill.categoryId
            ? await tx.select().from(categories).where(eq(categories.id, bill.categoryId))
            : [];
          const transactionId = await insertEntry(tx, request, today, {
            kind: 'expense',
            status: 'posted',
            accountId,
            amount,
            date,
            // An archived category takes no new entries; the payment still has to go through.
            categoryId: category && !category.archivedAt ? category.id : null,
            description: bill.name,
            party: null,
            notes: null,
          });
          const [row] = await tx
            .insert(billPayments)
            .values({
              workspaceId,
              billId: id,
              dueDate,
              status: 'paid',
              transactionId,
              createdBy: userId,
            })
            .returning({ id: billPayments.id });
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'bill.paid',
            entityType: 'bill',
            entityId: id,
            metadata: { ...request.body, transactionId },
          });
          return row!.id;
        }),
      );
      return reply.code(201).send({ data: await getOne(workspaceId, id, today) });
    },
  );

  app.put(
    '/:id/payments',
    {
      preParsing: write,
      schema: {
        tags: ['bills'],
        summary: 'Close a due date without recording money',
        params: itemInWorkspace,
        body: settleBillSchema,
        response: ok(billSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      await db.transaction(async (tx) => {
        await claimDate(tx, workspaceId, id, request.body.dueDate);
        await tx
          .insert(billPayments)
          .values({ workspaceId, billId: id, ...request.body, createdBy: userId });
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'bill.settled',
          entityType: 'bill',
          entityId: id,
          metadata: request.body,
        });
      });
      return { data: await getOne(workspaceId, id, await todayFor(db, userId)) };
    },
  );

  app.delete(
    '/:id/payments/:paymentId',
    {
      preParsing: write,
      schema: {
        tags: ['bills'],
        summary: 'Reopen a due date closed without money',
        params: itemInWorkspace.extend({ paymentId: z.uuid() }),
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id, paymentId } = request.params;
      await db.transaction(async (tx) => {
        await lockBill(tx, workspaceId, id);
        const mine = and(eq(billPayments.id, paymentId), eq(billPayments.billId, id));
        const [row] = await tx.select().from(billPayments).where(mine);
        if (!row) throw notFound();
        if (row.transactionId) {
          throw new AppError(
            409,
            'HAS_TRANSACTION',
            'Delete the transaction instead. The bill is then due again.',
          );
        }
        await tx.delete(billPayments).where(mine);
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'bill.reopened',
          entityType: 'bill',
          entityId: id,
          metadata: { dueDate: row.dueDate },
        });
      });
      return reply.code(204).send(null);
    },
  );
};
