import { addDays, compare, openDates, sum, toMoney } from '@finora/finance';
import { markReadSchema, NOTIFICATION_TYPES, notificationListSchema } from '@finora/shared';
import { and, asc, count, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Database, Queryable } from '../db/client';
import { notifications, type NotificationData } from '../db/schema';
import { inWorkspace, noContent, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { loadBills } from './bills';
import { budgetOverview } from './budgets';
import { listGoals } from './goals';
import { listAccounts } from './accounts';
import { findUnusual, forecast, loadHistory } from './insights';
import { loadOpenInvoices } from './invoices';
import { todayFor } from './ledger';

const NEAR = 0.8;
const LOW_BALANCE_DAYS = 30;
const PURCHASE_REMINDER_DAYS = 3;
interface Event {
  type: (typeof NOTIFICATION_TYPES)[number];
  eventKey: string;
  data: NotificationData;
}

/** Everything worth telling someone about right now. */
async function currentEvents(db: Queryable, workspaceId: string, today: string) {
  const events: Event[] = [];
  for (const bill of await loadBills(db, workspaceId)) {
    if (bill.stoppedAt) continue;
    for (const date of openDates(bill, bill.doneDates, addDays(today, bill.remindDays))) {
      const type = date < today ? 'bill_overdue' : 'bill_due';
      events.push({
        type,
        eventKey: `${type}:${bill.id}:${date}`,
        data: {
          name: bill.name,
          date,
          amount: toMoney(bill.amount, bill.currency),
          currency: bill.currency,
        },
      });
    }
  }
  const month = today.slice(0, 7);
  const budget = await budgetOverview(db, workspaceId, month, today);
  for (const item of budget.items) {
    if (item.used < NEAR) continue;
    const type = item.used > 1 ? 'budget_over' : 'budget_near';
    events.push({
      type,
      eventKey: `${type}:${item.categoryId}:${month}`,
      data: { name: item.name, date: null, amount: item.remaining, currency: budget.currency },
    });
  }
  for (const goal of await listGoals(db, workspaceId, today)) {
    if (goal.archived || !goal.reached) continue;
    events.push({
      type: 'goal_reached',
      eventKey: `goal_reached:${goal.id}:${goal.target}`,
      data: { name: goal.name, date: null, amount: goal.target, currency: goal.currency },
    });
  }
  for (const invoice of await loadOpenInvoices(db, workspaceId)) {
    const open = sum([invoice.total]).minus(sum(invoice.payments.map((p) => p.amount)));
    if (open.isZero()) continue;
    const sale = invoice.direction === 'sale';
    // Customers have to be late; your own payments are announced a few days ahead.
    if (invoice.dueDate >= (sale ? today : addDays(today, PURCHASE_REMINDER_DAYS + 1))) continue;
    const type = sale ? 'invoice_overdue' : 'purchase_due';
    events.push({
      type,
      eventKey: `${type}:${invoice.id}:${invoice.dueDate}`,
      data: {
        name: invoice.contactName,
        date: invoice.dueDate,
        amount: toMoney(open, invoice.currency),
        currency: invoice.currency,
      },
    });
  }
  const history = await loadHistory(db, workspaceId, today);
  const { currency, unusual } = await findUnusual(db, workspaceId, today, history);
  for (const { type, name, date, amount, transactionId, categoryId } of unusual) {
    events.push({
      type,
      eventKey: `${type}:${transactionId ?? `${categoryId}:${month}`}`,
      data: { name, date, amount, currency },
    });
  }
  const accounts = await listAccounts(db, workspaceId);
  const { start, points, missingRates } = await forecast(
    db,
    workspaceId,
    today,
    LOW_BALANCE_DAYS,
    history,
  );
  const low = points.find((p) => compare(p.balance, '0') < 0);
  // Without an account, or with money that cannot be converted, the balance is not really known.
  const known = accounts.length > 0 && missingRates.length === 0;
  // Someone who already owes more than they hold does not need to hear it every month.
  if (low && known && compare(start, '0') >= 0) {
    events.push({
      type: 'balance_low',
      eventKey: `balance_low:${month}`,
      data: { name: '', date: low.date, amount: low.balance, currency },
    });
  }
  return events;
}

/**
 * Brings one person's notifications up to date: adds new events, refreshes the facts of unread ones
 * and removes unread ones that no longer apply, such as a bill that has been paid.
 */
export async function refreshNotifications(db: Database, workspaceId: string, userId: string) {
  const events = await currentEvents(db, workspaceId, await todayFor(db, userId));
  const unread = and(
    eq(notifications.workspaceId, workspaceId),
    eq(notifications.userId, userId),
    isNull(notifications.readAt),
  );
  await db.transaction(async (tx) => {
    const keys = events.map((event) => event.eventKey);
    await tx
      .delete(notifications)
      .where(keys.length ? and(unread, notInArray(notifications.eventKey, keys)) : unread);
    if (events.length === 0) return;
    await tx
      .insert(notifications)
      .values(
        events
          // The same order every time, so two open tabs cannot deadlock.
          .sort((a, b) => a.eventKey.localeCompare(b.eventKey))
          .map((event) => ({ ...event, workspaceId, userId })),
      )
      .onConflictDoUpdate({
        target: [notifications.userId, notifications.workspaceId, notifications.eventKey],
        set: { data: sql`excluded.data` },
        setWhere: isNull(notifications.readAt),
      });
  });
}

export const notificationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  // Notifications are personal, so people who may only read records can still mark theirs as read.
  app.addHook('preParsing', requireWorkspace('records:read'));

  app.get(
    '/',
    {
      schema: {
        tags: ['notifications'],
        summary: 'List your notifications, newest first',
        params: inWorkspace,
        response: ok(notificationListSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      await refreshNotifications(db, workspaceId, userId);
      const mine = and(
        eq(notifications.workspaceId, workspaceId),
        eq(notifications.userId, userId),
      );
      const rows = await db
        .select()
        .from(notifications)
        .where(mine)
        .orderBy(desc(notifications.createdAt), asc(notifications.eventKey))
        .limit(50);
      const [unread] = await db
        .select({ n: count() })
        .from(notifications)
        .where(and(mine, isNull(notifications.readAt)));
      return {
        data: {
          items: rows.map((row) => ({
            id: row.id,
            type: row.type,
            data: row.data,
            read: row.readAt !== null,
            createdAt: row.createdAt.toISOString(),
          })),
          unread: unread!.n,
        },
      };
    },
  );

  app.post(
    '/read',
    {
      schema: {
        tags: ['notifications'],
        summary: 'Mark notifications as read',
        params: inWorkspace,
        body: markReadSchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { ids } = request.body;
      await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.workspaceId, workspaceId),
            eq(notifications.userId, userId),
            isNull(notifications.readAt),
            ids ? inArray(notifications.id, ids) : undefined,
          ),
        );
      return reply.code(204).send(null);
    },
  );
};
