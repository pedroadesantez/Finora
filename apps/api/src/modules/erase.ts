import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { Queryable } from '../db/client';
import {
  accounts,
  assets,
  assetValuations,
  auditLogs,
  billPayments,
  bills,
  budgets,
  businesses,
  categories,
  categoryRules,
  contacts,
  exchangeRates,
  goalContributions,
  idempotencyKeys,
  investmentPrices,
  investments,
  investmentTransactions,
  invoicePayments,
  invoices,
  loanEntries,
  loans,
  notifications,
  savingsGoals,
  transactions,
  transfers,
  users,
  workbooks,
  workbookVersions,
  workspaceMemberships,
  workspaces,
} from '../db/schema';
import { AppError } from '../lib/errors';

/**
 * Every table with records of a workspace, those that point to others first. A new table belongs
 * here too: test/privacy.test.ts fails when one is missing.
 */
export const RECORDS = [
  billPayments,
  investmentTransactions,
  investmentPrices,
  loanEntries,
  invoicePayments,
  transactions,
  transfers,
  bills,
  budgets,
  categoryRules,
  goalContributions,
  savingsGoals,
  invoices, // and their lines
  contacts,
  categories,
  accounts,
  assetValuations,
  assets,
  investments,
  loans,
  workbookVersions,
  workbooks,
  exchangeRates,
  notifications,
  idempotencyKeys,
  businesses,
  auditLogs,
  workspaceMemberships,
];

/**
 * In portions: PostgreSQL checks every link of every row, and one query over a very long history
 * would run into the time limit. The caller's transaction still makes it all or nothing.
 */
async function eraseRows(
  tx: Queryable,
  table: (typeof RECORDS)[number],
  ids: string[],
  portion = 20_000,
) {
  for (;;) {
    const { rowCount } = await tx.execute(sql`
      delete from ${table} where ctid = any (array(
        select ctid from ${table} where ${inArray(table.workspaceId, ids)} limit ${portion}))`);
    if ((rowCount ?? 0) < portion) return;
  }
}

/** Erases a person with all their workspaces, also the ones they deleted earlier. For good. */
export async function eraseUser(tx: Queryable, userId: string) {
  // Waits for requests of this person that are still running.
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  const owned = await tx
    .select({ id: workspaces.id, name: workspaces.name, deletedAt: workspaces.deletedAt })
    .from(workspaces)
    .where(eq(workspaces.createdBy, userId))
    .for('update');
  const ids = owned.map((workspace) => workspace.id);
  if (ids.length) {
    const [shared] = await tx
      .select({ name: workspaces.name })
      .from(workspaceMemberships)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
      .where(
        and(
          inArray(workspaces.id, ids),
          isNull(workspaces.deletedAt),
          ne(workspaceMemberships.userId, userId),
        ),
      )
      .limit(1);
    if (shared) {
      throw new AppError(
        409,
        'WORKSPACE_IN_USE',
        `Other people still use ${shared.name}. Delete that business first.`,
      );
    }
    for (const table of RECORDS) await eraseRows(tx, table, ids);
    await tx.delete(workspaces).where(inArray(workspaces.id, ids));
  }
  await tx.delete(auditLogs).where(eq(auditLogs.userId, userId));
  // Settings, sessions, emailed links and two-step sign-in go with it.
  await tx.delete(users).where(eq(users.id, userId));
}
