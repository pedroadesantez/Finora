import {
  assetValue,
  createConverter,
  lastDay,
  monthsEnding,
  netWorth,
  sum,
  type Converter,
  type WealthItem,
} from '@finora/finance';
import { netWorthSchema } from '@finora/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Queryable } from '../db/client';
import { transactions } from '../db/schema';
import { inWorkspace, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { listAccounts } from './accounts';
import { loadAssets } from './assets';
import { baseCurrency } from './dashboard';
import { listRates } from './exchange-rates';
import { follow, loadInvestments } from './investments';
import { loadOpenInvoices } from './invoices';
import { todayFor } from './ledger';
import { loadLoans, owedOn } from './loans';

const HISTORY_MONTHS = 12;

/** Everything net worth is made of. Call it inside one snapshot. */
export async function loadWealth(tx: Queryable, workspaceId: string) {
  const moved = await tx
    .select({
      accountId: transactions.accountId,
      date: transactions.occurredOn,
      amount: sql<string>`sum(${transactions.amount})`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        eq(transactions.status, 'posted'),
        isNull(transactions.deletedAt),
      ),
    )
    .groupBy(transactions.accountId, transactions.occurredOn);
  const byAccount = new Map<string, typeof moved>();
  for (const move of moved) {
    const list = byAccount.get(move.accountId);
    if (list) list.push(move);
    else byAccount.set(move.accountId, [move]);
  }
  return {
    currency: await baseCurrency(tx, workspaceId),
    rates: await listRates(tx, workspaceId),
    accounts: await listAccounts(tx, workspaceId),
    moved: byAccount,
    investments: await loadInvestments(tx, workspaceId),
    assets: await loadAssets(tx, workspaceId),
    loans: await loadLoans(tx, workspaceId),
    invoices: await loadOpenInvoices(tx, workspaceId),
  };
}

/** Net worth at the end of any day, with the prices and exchange rates known then. */
export function wealthOn(
  data: Awaited<ReturnType<typeof loadWealth>>,
  date: string,
  convert: Converter,
) {
  const items: WealthItem[] = [];
  for (const account of data.accounts) {
    // Before its opening date nothing is known about an account.
    if (account.openingDate > date) continue;
    const balance = sum([
      account.openingBalance,
      ...(data.moved.get(account.id) ?? []).filter((m) => m.date <= date).map((m) => m.amount),
    ]);
    items.push(
      account.class === 'asset'
        ? { group: 'cash', currency: account.currency, amount: balance }
        : { group: 'cards', currency: account.currency, amount: balance.negated() },
    );
  }
  for (const investment of data.investments) {
    items.push({
      group: 'investments',
      currency: investment.currency,
      amount: follow(investment, date).value,
    });
  }
  for (const asset of data.assets) {
    items.push({
      group: 'assets',
      currency: asset.currency,
      amount: assetValue(asset, asset.valuations, date),
    });
  }
  for (const loan of data.loans) {
    items.push({ group: 'loans', currency: loan.currency, amount: owedOn(loan, date) });
  }
  for (const invoice of data.invoices) {
    if (invoice.issueDate > date) continue;
    const paid = invoice.payments.filter((p) => p.date <= date).map((p) => p.amount);
    items.push({
      group: invoice.direction === 'sale' ? 'receivables' : 'payables',
      currency: invoice.currency,
      amount: sum([invoice.total]).minus(sum(paid)),
    });
  }
  return netWorth(items, date, data.currency, convert);
}

export const netWorthRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);

  app.get(
    '/',
    {
      preHandler: requireWorkspace('records:read'),
      schema: {
        tags: ['net worth'],
        summary: 'What you own minus what you owe, now and over the last year',
        params: inWorkspace,
        response: ok(netWorthSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      const data = await db.transaction((tx) => loadWealth(tx, workspaceId), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      const convert = createConverter(data.rates, data.currency);
      const missing = new Set<string>();
      const at = (date: string) => {
        const { missing: without, ...figures } = wealthOn(data, date, convert);
        without.forEach((currency) => missing.add(currency));
        return figures;
      };

      const months = monthsEnding(today.slice(0, 7), HISTORY_MONTHS);
      const points = months.map((m, i) => ({
        month: m,
        ...at(i === months.length - 1 ? today : lastDay(m)),
      }));
      return {
        data: {
          currency: data.currency,
          today: points.at(-1)!,
          history: points,
          missingRates: [...missing].sort(),
        },
      };
    },
  );
};
