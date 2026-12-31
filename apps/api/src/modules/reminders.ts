import { todayIn } from '@finora/finance';
import { can } from '@finora/shared';
import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { notifications, userSettings, users } from '../db/schema';
import type { Mailer } from '../lib/mailer';
import { listWorkspaces } from './account-context';
import { refreshNotifications } from './notifications';

/** Hours of the day, where the person lives, in which an email may arrive. */
const FROM = 8;
const UNTIL = 21;

const hourIn = (timeZone: string) =>
  Number(
    new Intl.DateTimeFormat('en', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(
      new Date(),
    ),
  );

type Row = Pick<typeof notifications.$inferSelect, 'type' | 'data'>;

/** Without amounts, because phones show the start of an email on a locked screen. */
function describe({ type, data }: Row, today: string, locale: string) {
  const name = data.name.replace(/\s+/g, ' ');
  const day =
    data.date &&
    new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
      new Date(`${data.date}T00:00:00Z`),
    );
  const on = data.date === today ? 'today' : `on ${day}`;
  switch (type) {
    case 'bill_due':
      return `${name} is due ${on}`;
    case 'bill_overdue':
      return `${name} was due ${on} and is not paid yet`;
    case 'budget_near':
      return `Your ${name} budget is almost used`;
    case 'budget_over':
      return `You are over your ${name} budget`;
    case 'goal_reached':
      return `You reached your goal: ${name}`;
    case 'invoice_overdue':
      return `${name} has not paid you yet`;
    case 'purchase_due':
      return data.date! < today ? `Pay ${name}, was due ${on}` : `Pay ${name}, due ${on}`;
    case 'spending_high':
      return `You are spending more than usual on ${name}`;
    case 'large_expense':
      return `${name} was larger than usual`;
    case 'possible_duplicate':
      return `${name} may be recorded twice`;
    case 'balance_low':
      return `Your accounts may fall below zero ${on}`;
  }
}

/**
 * Emails everyone who asked for it what is new, once a day from eight in the morning. It can run as
 * often as wanted, also on several servers at once: claiming the day decides who sends.
 */
export async function sendReminders(app: FastifyInstance, mailer: Mailer) {
  const { db, config } = app;
  const people = await db
    .select({
      userId: users.id,
      email: users.email,
      locale: userSettings.locale,
      timezone: userSettings.timezone,
      remindedOn: userSettings.remindedOn,
    })
    .from(userSettings)
    .innerJoin(users, eq(users.id, userSettings.userId))
    .where(
      and(
        eq(userSettings.emailReminders, true),
        isNotNull(users.emailVerifiedAt),
        isNull(users.deletedAt),
      ),
    );
  for (const { userId, email, locale, timezone, remindedOn } of people) {
    const hour = hourIn(timezone);
    const today = todayIn(timezone);
    if (hour < FROM || hour >= UNTIL || remindedOn === today) continue;
    const mine = eq(userSettings.userId, userId);
    const claimed = await db
      .update(userSettings)
      .set({ remindedOn: today })
      .where(and(mine, or(isNull(userSettings.remindedOn), lt(userSettings.remindedOn, today))))
      .returning({ userId: userSettings.userId });
    if (claimed.length === 0) continue;
    try {
      const all = await listWorkspaces(db, userId);
      const readable = all.filter(({ role }) => can(role, 'records:read'));
      const ids: string[] = [];
      const lines: string[] = [];
      for (const workspace of readable) {
        await refreshNotifications(db, workspace.id, userId);
        const rows = await db
          .select()
          .from(notifications)
          .where(
            and(
              eq(notifications.workspaceId, workspace.id),
              eq(notifications.userId, userId),
              isNull(notifications.readAt),
              or(
                isNull(notifications.emailedAt),
                // The first email about a bill can be days old when it is due.
                and(
                  eq(notifications.type, 'bill_due'),
                  sql`${notifications.data} ->> 'date' = ${today}`,
                ),
              ),
            ),
          )
          .orderBy(asc(notifications.createdAt), asc(notifications.eventKey));
        for (const row of rows) {
          ids.push(row.id);
          const where = readable.length > 1 ? ` (${workspace.name})` : '';
          lines.push(describe(row, today, locale) + where);
        }
      }
      if (lines.length === 0) continue;
      await mailer.send({
        to: email,
        subject: lines.length === 1 ? lines[0]! : `${lines.length} new reminders from Finora`,
        text:
          `${lines.map((line) => `- ${line}`).join('\n')}\n\n` +
          `See them in Finora: ${config.APP_ORIGIN}/notifications\n\n` +
          'To stop these emails, open Settings, then Preferences.',
      });
      await db
        .update(notifications)
        .set({ emailedAt: new Date() })
        .where(inArray(notifications.id, ids));
    } catch (error) {
      app.log.error({ err: error }, 'Reminders were not sent and are tried again');
      await db.update(userSettings).set({ remindedOn }).where(mine);
    }
  }
}
