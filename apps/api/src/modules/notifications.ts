import { addDays, openDates, toMoney } from '@finora/finance';
import { markReadSchema, NOTIFICATION_TYPES, notificationListSchema } from '@finora/shared';
import { and, asc, count, desc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Database, Queryable } from '../db/client';
import { notifications, type NotificationData } from '../db/schema';
import { inWorkspace, noContent, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { loadBills } from './bills';
import { budgetOverview } from './budgets';
import { listGoals } from './goals';
import { todayFor } from './ledger';

const NEAR = 0.8;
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
  return events;
}

/**
 * Brings one person's notifications up to date: adds new events, refreshes the facts of unread ones
 * and removes unread ones that no longer apply, such as a bill that has been paid.
 */
async function refresh(db: Database, workspaceId: string, userId: string) {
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
    // The same order every time, so two open tabs cannot deadlock.
    for (const event of events.sort((a, b) => a.eventKey.localeCompare(b.eventKey))) {
      await tx
        .insert(notifications)
        .values({ ...event, workspaceId, userId })
        .onConflictDoUpdate({
          target: [notifications.userId, notifications.workspaceId, notifications.eventKey],
          set: { data: event.data },
          setWhere: isNull(notifications.readAt),
        });
    }
  });
}

export const notificationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);
  // Notifications are personal, so people who may only read records can still mark theirs as read.
  app.addHook('preHandler', requireWorkspace('records:read'));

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
      await refresh(db, workspaceId, userId);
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
