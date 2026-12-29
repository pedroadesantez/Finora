import { compare, isZero, negate, sum, toMoney } from '@finora/finance';
import type { ENTRY_SOURCES } from '@finora/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Transaction } from '../db/client';
import { transactions } from '../db/schema';
import { audit } from '../lib/audit';
import { currentWorkspace } from '../plugins/auth';
import { checkCategory, checkDate, checkPrecision, invalid, lockAccounts } from './ledger';

export interface LinkedEntry {
  source: { type: (typeof ENTRY_SOURCES)[number]; id: string };
  direction: 'in' | 'out';
  accountId: string;
  /** Currency of the parts. */
  currency: string;
  parts: { kind: 'capital' | 'income' | 'expense'; amount: string; categoryId?: string | null }[];
  /** What really moved, in the account's currency. */
  accountAmount: string | null;
  /** Allows less than the parts within one currency, when something else paid the rest. */
  partly?: boolean;
  date: string;
  description: string;
}

/**
 * Records the account side of an investment, asset or loan inside the caller's database
 * transaction. Lock that record first and call this second, so locks are always taken in one order.
 * Returns the entry of each part, or null for a part too small to show in the account's currency.
 */
export async function addLinked(
  tx: Transaction,
  request: FastifyRequest,
  today: string,
  entry: LinkedEntry,
) {
  const { workspaceId, userId } = currentWorkspace(request);
  const account = (await lockAccounts(tx, workspaceId, [entry.accountId]))(
    entry.accountId,
    'accountId',
  );
  checkDate({ date: entry.date, status: 'posted' }, today, [account]);
  const whole = sum(entry.parts.map((part) => part.amount));
  let moved = whole.toFixed();
  if (entry.accountAmount) {
    checkPrecision('accountAmount', entry.accountAmount, account.currency);
    const difference = compare(entry.accountAmount, whole);
    if (account.currency === entry.currency && (entry.partly ? difference > 0 : difference !== 0)) {
      throw invalid(
        'accountAmount',
        entry.partly
          ? 'This is more than the cost'
          : 'Both use the same currency, so the amounts must match',
      );
    }
    moved = entry.accountAmount;
  } else if (account.currency !== entry.currency) {
    throw invalid('accountAmount', `Enter the amount in ${account.currency}`);
  }

  const ids: (string | null)[] = [];
  let left = sum([moved]);
  for (const [index, part] of entry.parts.entries()) {
    // The last part takes what is left, so the parts always add up to what moved.
    const amount =
      index === entry.parts.length - 1
        ? left.toFixed()
        : toMoney(sum([moved]).times(part.amount).div(whole), account.currency);
    left = left.minus(amount);
    if (isZero(amount)) {
      ids.push(null);
      continue;
    }
    if (part.categoryId && part.kind !== 'capital') {
      await checkCategory(tx, workspaceId, part.categoryId, part.kind);
    }
    const [row] = await tx
      .insert(transactions)
      .values({
        workspaceId,
        createdBy: userId,
        accountId: account.id,
        currency: account.currency,
        categoryId: part.kind === 'capital' ? null : (part.categoryId ?? null),
        kind: part.kind,
        status: 'posted',
        occurredOn: entry.date,
        amount: entry.direction === 'out' ? negate(amount) : amount,
        description: entry.description,
        [`${entry.source.type}Id`]: entry.source.id,
      })
      .returning({ id: transactions.id });
    await audit(tx, request, {
      userId,
      workspaceId,
      action: 'transaction.created',
      entityType: 'transaction',
      entityId: row!.id,
      metadata: { ...entry, amount, kind: part.kind },
    });
    ids.push(row!.id);
  }
  return ids;
}

/** Takes linked entries back out of their accounts. An archived account has to be restored first. */
export async function removeLinked(
  tx: Transaction,
  request: FastifyRequest,
  ids: (string | null)[],
) {
  const { workspaceId, userId } = currentWorkspace(request);
  const wanted = ids.filter((id) => id !== null);
  if (wanted.length === 0) return;
  const mine = and(
    eq(transactions.workspaceId, workspaceId),
    inArray(transactions.id, wanted),
    isNull(transactions.deletedAt),
  );
  const rows = await tx.select().from(transactions).where(mine);
  const accountIds = rows.map((row) => row.accountId);
  const use = await lockAccounts(tx, workspaceId, accountIds);
  accountIds.forEach((id) => use(id, 'accountId'));
  await tx.update(transactions).set({ deletedAt: new Date() }).where(mine);
  for (const row of rows) {
    await audit(tx, request, {
      userId,
      workspaceId,
      action: 'transaction.deleted',
      entityType: 'transaction',
      entityId: row.id,
    });
  }
}
