import {
  assetValue,
  createConverter,
  lastDay,
  monthsEnding,
  netWorth,
  sum,
  type WealthItem,
} from '@finora/finance';
import { netWorthSchema } from '@finora/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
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
      const month = sql<string>`to_char(${transactions.occurredOn}, 'YYYY-MM')`;
      // One snapshot, so money on its way from an account to an investment is counted exactly once.
      const data = await db.transaction(
        async (tx) => ({
          currency: await baseCurrency(tx, workspaceId),
          rates: await listRates(tx, workspaceId),
          accounts: await listAccounts(tx, workspaceId),
          moved: await tx
            .select({
              accountId: transactions.accountId,
              month,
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
            .groupBy(transactions.accountId, month),
          investments: await loadInvestments(tx, workspaceId),
          assets: await loadAssets(tx, workspaceId),
          loans: await loadLoans(tx, workspaceId),
          invoices: await loadOpenInvoices(tx, workspaceId),
        }),
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
      const convert = createConverter(data.rates, data.currency);
      const missing = new Set<string>();

      /** Posted entries are never in the future, so whole months are exact for a month end and for today. */
      const at = (date: string) => {
        const items: WealthItem[] = [];
        for (const account of data.accounts) {
          // Before its opening date nothing is known about an account.
          if (account.openingDate > date) continue;
          const balance = sum([
            account.openingBalance,
            ...data.moved
              .filter((m) => m.accountId === account.id && m.month <= date.slice(0, 7))
              .map((m) => m.amount),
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
        const { missing: without, ...figures } = netWorth(items, date, data.currency, convert);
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
