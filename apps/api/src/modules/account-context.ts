import type { AccountContext } from '@finora/shared';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Queryable } from '../db/client';
import { userSettings, users, workspaceMemberships, workspaces } from '../db/schema';
import { unauthenticated } from '../lib/errors';

export const settingsColumns = {
  locale: userSettings.locale,
  timezone: userSettings.timezone,
  theme: userSettings.theme,
  weekStartsOn: userSettings.weekStartsOn,
  emailReminders: userSettings.emailReminders,
};
export const workspaceColumns = {
  id: workspaces.id,
  name: workspaces.name,
  kind: workspaces.kind,
  baseCurrency: workspaces.baseCurrency,
  country: workspaces.country,
};

/** Personal first, because the web app opens the first one. */
export const listWorkspaces = (db: Queryable, userId: string) =>
  db
    .select({ ...workspaceColumns, role: workspaceMemberships.role })
    .from(workspaceMemberships)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
    .where(and(eq(workspaceMemberships.userId, userId), isNull(workspaces.deletedAt)))
    .orderBy(asc(workspaces.kind), asc(workspaces.createdAt));

/** What the web app needs to draw itself for the signed-in person. */
export async function getAccountContext(db: Queryable, userId: string): Promise<AccountContext> {
  const [row] = await db
    .select({
      user: {
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        createdAt: users.createdAt,
      },
      settings: settingsColumns,
    })
    .from(users)
    .innerJoin(userSettings, eq(userSettings.userId, users.id))
    .where(eq(users.id, userId));
  if (!row) throw unauthenticated();
  return {
    user: { ...row.user, createdAt: row.user.createdAt.toISOString() },
    settings: row.settings as AccountContext['settings'],
    workspaces: await listWorkspaces(db, userId),
  };
}
