import { fitsCurrency, currencyDigits, todayIn } from '@finora/finance';
import type { STATUSES } from '@finora/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Queryable, Transaction } from '../db/client';
import { accounts, categories, userSettings } from '../db/schema';
import { AppError } from '../lib/errors';

/** Rules shared by everything that records money. */
export const invalid = (field: string, message: string) =>
  new AppError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.', { [field]: message });
export const outdated = () =>
  new AppError(
    409,
    'VERSION_CONFLICT',
    'This was changed somewhere else. Close it, then open it again to see the latest version.',
  );

export async function todayFor(db: Queryable, userId: string) {
  const [row] = await db
    .select({ timezone: userSettings.timezone })
    .from(userSettings)
    .where(eq(userSettings.userId, userId));
  return todayIn(row?.timezone ?? 'UTC');
}

export function checkPrecision(field: string, amount: string, currency: string) {
  if (!fitsCurrency(amount, currency)) {
    const digits = currencyDigits(currency);
    throw invalid(
      field,
      digits ? `${currency} has ${digits} decimal places` : `${currency} has no decimals`,
    );
  }
}

/**
 * Loads the accounts an entry touches and locks them until commit, so none can be archived,
 * deleted or have its opening date moved meanwhile. Always locks in id order to avoid deadlocks.
 */
export async function lockAccounts(tx: Transaction, workspaceId: string, ids: string[]) {
  const rows = await tx
    .select()
    .from(accounts)
    .where(
      and(
        eq(accounts.workspaceId, workspaceId),
        inArray(accounts.id, [...new Set(ids)]),
        isNull(accounts.deletedAt),
      ),
    )
    .orderBy(accounts.id)
    .for('share');
  return (id: string, field: string) => {
    const account = rows.find((row) => row.id === id);
    if (!account) throw invalid(field, 'Choose an account from the list');
    if (account.archivedAt) {
      throw new AppError(409, 'ACCOUNT_ARCHIVED', `Restore the account “${account.name}” first.`);
    }
    return account;
  };
}

export function checkDate(
  entry: { date: string; status: (typeof STATUSES)[number] },
  today: string,
  used: { name: string; openingDate: string }[],
) {
  if (entry.status === 'posted' && entry.date > today) {
    throw invalid('date', 'This date is in the future. Mark the entry as pending instead.');
  }
  for (const account of used) {
    // Earlier entries are already part of the opening balance and would count twice.
    if (entry.date < account.openingDate) {
      throw invalid(
        'date',
        `“${account.name}” starts on ${account.openingDate}. Choose that date or later.`,
      );
    }
  }
}

export async function checkCategory(
  tx: Transaction,
  workspaceId: string,
  categoryId: string,
  kind: 'expense' | 'income' | 'refund',
  previousId?: string | null,
) {
  const [category] = await tx
    .select()
    .from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.workspaceId, workspaceId)))
    .for('share');
  if (!category) throw invalid('categoryId', 'Choose a category from the list');
  if (category.kind !== (kind === 'income' ? 'income' : 'expense')) {
    throw invalid(
      'categoryId',
      `“${category.name}” is for ${category.kind === 'income' ? 'income' : 'expenses'}`,
    );
  }
  if (category.archivedAt && categoryId !== previousId) {
    throw invalid('categoryId', `“${category.name}” is archived`);
  }
}
