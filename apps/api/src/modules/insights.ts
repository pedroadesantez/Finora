import {
  addDays,
  addMonths,
  createConverter,
  dailySpending,
  firstDay,
  fullMonths,
  isZero,
  judgeMonth,
  lastDay,
  monthlyCost,
  negate,
  normalize,
  openDates,
  projectBalance,
  recurringIncome,
  sum,
  toMoney,
  unusualSpending,
  type IncomeEntry,
  type Spending,
} from '@finora/finance';
import {
  forecastQuerySchema,
  forecastSchema,
  habitsQuerySchema,
  habitsSchema,
  insightsSchema,
  type Forecast,
  type Habits,
  type Insights,
} from '@finora/shared';
import { and, asc, eq, gte, inArray, isNull, lte, min } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Queryable } from '../db/client';
import { billPayments, categories, transactions } from '../db/schema';
import { inWorkspace, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { listAccounts } from './accounts';
import { loadBills } from './bills';
import { baseCurrency } from './dashboard';
import { listRates } from './exchange-rates';
import { loadOpenInvoices } from './invoices';
import { todayFor } from './ledger';

/**
 * Everything here is worked out from the workspace's own records with the fixed rules in
 * packages/finance. Nothing is sent to anyone.
 */
const HISTORY_MONTHS = 6;

export async function loadHistory(db: Queryable, workspaceId: string, today: string) {
  const currency = await baseCurrency(db, workspaceId);
  const convert = createConverter(await listRates(db, workspaceId), currency);
  const missing = new Set<string>();
  const mine = and(
    eq(transactions.workspaceId, workspaceId),
    isNull(transactions.deletedAt),
    eq(transactions.status, 'posted'),
  );
  const [oldest] = await db
    .select({ date: min(transactions.occurredOn) })
    .from(transactions)
    .where(mine);
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.occurredOn,
      createdAt: transactions.createdAt,
      accountId: transactions.accountId,
      description: transactions.description,
      categoryId: transactions.categoryId,
      kind: transactions.kind,
      amount: transactions.amount,
      currency: transactions.currency,
      invoiceId: transactions.invoiceId,
      billPaymentId: billPayments.id,
    })
    .from(transactions)
    .leftJoin(billPayments, eq(billPayments.transactionId, transactions.id))
    .where(
      and(
        mine,
        inArray(transactions.kind, ['expense', 'refund', 'income']),
        gte(transactions.occurredOn, firstDay(addMonths(today, -HISTORY_MONTHS).slice(0, 7))),
        lte(transactions.occurredOn, today),
      ),
    )
    .orderBy(asc(transactions.occurredOn), asc(transactions.createdAt));
  const spending: (Spending & { planned: boolean })[] = [];
  const income: (IncomeEntry & { invoiced: boolean })[] = [];
  for (const row of rows) {
    const amount = convert(row.amount, row.currency, row.date);
    if (!amount) {
      missing.add(row.currency);
      continue;
    }
    if (row.kind === 'income') {
      income.push({
        date: row.date,
        description: row.description,
        amount,
        invoiced: row.invoiceId !== null,
      });
    } else {
      spending.push({
        id: row.id,
        date: row.date,
        createdAt: row.createdAt.toISOString(),
        accountId: row.accountId,
        description: row.description,
        categoryId: row.categoryId,
        kind: row.kind === 'refund' ? 'refund' : 'expense',
        amount: amount.abs(),
        planned: row.billPaymentId !== null || row.invoiceId !== null,
      });
    }
  }
  return { currency, convert, first: oldest?.date ?? null, spending, income, missing };
}

type History = Awaited<ReturnType<typeof loadHistory>>;

export async function findUnusual(
  db: Queryable,
  workspaceId: string,
  today: string,
  history?: History,
) {
  history ??= await loadHistory(db, workspaceId, today);
  const { currency, first, spending } = history;
  const names = new Map(
    (
      await db
        .select({ id: categories.id, name: categories.name })
        .from(categories)
        .where(eq(categories.workspaceId, workspaceId))
    ).map((c) => [c.id, c.name]),
  );
  const { high, large, duplicates } = unusualSpending(spending, first, today);
  const money = (amount: Parameters<typeof toMoney>[0]) => toMoney(amount, currency);
  const unusual: Insights['unusual'] = [
    ...duplicates.map((e) => ({
      type: 'possible_duplicate' as const,
      name: e.description,
      transactionId: e.id,
      categoryId: e.categoryId,
      date: e.date,
      amount: money(e.amount),
      usual: null,
    })),
    ...high.map((h) => ({
      type: 'spending_high' as const,
      name: names.get(h.categoryId) ?? '',
      transactionId: null,
      categoryId: h.categoryId,
      date: null,
      amount: money(h.amount),
      usual: money(h.usual),
    })),
    ...large.map(({ entry, usual }) => ({
      type: 'large_expense' as const,
      name: entry.description,
      transactionId: entry.id,
      categoryId: entry.categoryId,
      date: entry.date,
      amount: money(entry.amount),
      usual: money(usual),
    })),
  ];
  return { ...history, names, unusual };
}

async function insights(db: Queryable, workspaceId: string, today: string): Promise<Insights> {
  const { currency, convert, first, spending, income, missing, names, unusual } = await findUnusual(
    db,
    workspaceId,
    today,
  );
  const money = (amount: Parameters<typeof toMoney>[0]) => toMoney(amount, currency);
  const spentIn = (from: string, to: string, categoryId?: string | null) =>
    sum(
      spending
        .filter(
          (e) =>
            e.date >= from &&
            e.date <= to &&
            (categoryId === undefined || e.categoryId === categoryId),
        )
        .map((e) => (e.kind === 'refund' ? negate(e.amount) : e.amount)),
    );
  const items: Insights['insights'] = [];
  const add = (
    type: Insights['insights'][number]['type'],
    amount: Parameters<typeof toMoney>[0],
    compare: Parameters<typeof toMoney>[0],
    name: string | null = null,
  ) => items.push({ type, name, amount: money(amount), compare: money(compare) });

  const month = today.slice(0, 7);
  const sameDay = addMonths(today, -1);
  const last = sameDay.slice(0, 7);
  const before = addMonths(today, -2).slice(0, 7);
  const months = new Set(fullMonths(first, today, 2));
  if (months.has(last)) {
    const then = spentIn(firstDay(last), sameDay);
    if (then.gt(0)) add('pace', spentIn(firstDay(month), today), then);
    const earned = sum(income.filter((e) => e.date.startsWith(last)).map((e) => e.amount));
    if (earned.gt(0)) add('saved', earned.minus(spentIn(firstDay(last), lastDay(last))), earned);
  }
  if (months.has(before)) {
    const total = spentIn(firstDay(before), lastDay(before));
    const moves = [...new Set(spending.map((e) => e.categoryId))]
      .filter((id) => id !== null)
      .map((id) => {
        const [now, then] = [last, before].map((m) => spentIn(firstDay(m), lastDay(m), id));
        return { id, now: now!, then: then!, change: now!.minus(then!) };
      })
      // Small changes happen every month and mean nothing.
      .filter((m) => m.change.abs().gte(total.times(0.05)) && !m.change.isZero())
      .sort((a, b) => b.change.comparedTo(a.change));
    const [up, down] = [moves[0], moves.at(-1)];
    if (up?.change.gt(0)) add('category_up', up.now, up.then, names.get(up.id) ?? '');
    if (down?.change.lt(0)) add('category_down', down.now, down.then, names.get(down.id) ?? '');
  }
  const subscriptions = (await loadBills(db, workspaceId)).filter(
    (bill) => bill.kind === 'subscription' && !bill.stoppedAt && bill.unit !== 'once',
  );
  const cost = monthlyCost(subscriptions, today, currency, convert);
  cost.missing.forEach((code) => missing.add(code));
  if (!isZero(cost.amount)) add('subscriptions', cost.amount, sum([cost.amount]).times(12));

  return {
    currency,
    insights: items,
    unusual,
    learning: fullMonths(first, today, 3).length < 3,
    missingRates: [...missing].sort(),
  };
}

export async function forecast(
  db: Queryable,
  workspaceId: string,
  today: string,
  days: number,
  history?: History,
): Promise<Forecast> {
  history ??= await loadHistory(db, workspaceId, today);
  const { currency, convert, first, spending, income } = history;
  const missing = new Set(history.missing);
  const until = addDays(today, days);
  /** What is still to come is valued at today's rate; nobody knows a later one. */
  const now = (amount: string, of: string) => {
    if (isZero(amount)) return null;
    const result = convert(amount, of, today);
    if (!result) missing.add(of);
    return result;
  };
  const items: Forecast['items'] = [];
  const add = (
    kind: Forecast['items'][number]['kind'],
    name: string,
    date: string,
    amount: Parameters<typeof toMoney>[0] | null,
  ) => {
    if (amount && date <= until)
      items.push({ kind, name, date, amount: toMoney(amount, currency) });
  };

  for (const bill of await loadBills(db, workspaceId)) {
    if (bill.stoppedAt) continue;
    for (const date of openDates(bill, bill.doneDates, until)) {
      add('bill', bill.name, date, now(negate(bill.amount), bill.currency));
    }
  }
  let leftOut = sum([]);
  for (const invoice of await loadOpenInvoices(db, workspaceId)) {
    const open = sum([invoice.total]).minus(sum(invoice.payments.map((p) => p.amount)));
    if (open.lte(0)) continue;
    const sale = invoice.direction === 'sale';
    const amount = now(sale ? open.toFixed() : open.negated().toFixed(), invoice.currency);
    // A customer who is late may pay any day, so counting on it would be a guess.
    if (sale && invoice.dueDate < today) leftOut = leftOut.plus(amount ?? 0);
    else add(sale ? 'invoice' : 'purchase', invoice.contactName, invoice.dueDate, amount);
  }
  const pending = await db
    .select({
      date: transactions.occurredOn,
      name: transactions.description,
      kind: transactions.kind,
      amount: transactions.amount,
      currency: transactions.currency,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        eq(transactions.status, 'pending'),
        isNull(transactions.deletedAt),
        lte(transactions.occurredOn, until),
      ),
    );
  for (const entry of pending) {
    // Both sides of a transfer cancel out, except for what the bank takes to convert it.
    if (entry.kind !== 'transfer')
      add('pending', entry.name, entry.date, now(entry.amount, entry.currency));
  }
  const waiting = new Set(pending.filter((e) => e.kind === 'income').map((e) => e.name));
  for (const expected of recurringIncome(
    income.filter((e) => !e.invoiced),
    today,
    until,
  )) {
    // Already announced by a pending entry this month.
    if (expected.date.startsWith(today.slice(0, 7)) && waiting.has(expected.name)) continue;
    add('income', expected.name, expected.date, expected.amount);
  }

  const start = toMoney(
    sum((await listAccounts(db, workspaceId)).flatMap((a) => now(a.balance, a.currency) ?? [])),
    currency,
  );
  // Bills and invoices are counted one by one, so they are left out of everyday spending.
  const daily = dailySpending(
    spending.filter((e) => !e.planned),
    first,
    today,
  );
  const projection = projectBalance(start, today, until, items, daily, currency);
  return {
    currency,
    start,
    ...projection,
    items: items
      .map((item) => ({ ...item, date: item.date < today ? today : item.date }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name)),
    dailySpending: daily && toMoney(daily, currency),
    leftOut: toMoney(leftOut, currency),
    missingRates: [...missing].sort(),
  };
}

const PEOPLE = 8;

/** How the money of one month was used. */
async function habits(
  db: Queryable,
  workspaceId: string,
  today: string,
  month: string,
): Promise<Habits> {
  const currency = await baseCurrency(db, workspaceId);
  const convert = createConverter(await listRates(db, workspaceId), currency);
  const missing = new Set<string>();
  const rows = await db
    .select({
      date: transactions.occurredOn,
      kind: transactions.kind,
      amount: transactions.amount,
      currency: transactions.currency,
      party: transactions.party,
      investmentId: transactions.investmentId,
      loanId: transactions.loanId,
      category: categories.name,
      purpose: categories.purpose,
    })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        isNull(transactions.deletedAt),
        eq(transactions.status, 'posted'),
        inArray(transactions.kind, ['expense', 'refund', 'income', 'capital']),
        gte(transactions.occurredOn, firstDay(month)),
        lte(transactions.occurredOn, lastDay(month)),
      ),
    )
    .orderBy(asc(transactions.occurredOn), asc(transactions.createdAt));
  const none = sum([]);
  const income = { total: none };
  const spent = { need: none, want: none, future: none, unsorted: none };
  const put = { invested: none, debt: none, assets: none };
  const byCategory = new Map<string, { purpose: string; amount: typeof none }>();
  const people = { in: new Map<string, Person>(), out: new Map<string, Person>() };
  type Person = { name: string; amount: typeof none };
  for (const row of rows) {
    const amount = convert(row.amount, row.currency, row.date);
    if (!amount) {
      missing.add(row.currency);
      continue;
    }
    if (row.kind === 'capital') {
      const to = row.investmentId ? 'invested' : row.loanId ? 'debt' : 'assets';
      // Money borrowed is not a debt paid off.
      if (to !== 'debt' || amount.lt(0)) put[to] = put[to].minus(amount);
      continue;
    }
    const received = row.kind === 'income';
    if (received) income.total = income.total.plus(amount);
    else {
      // The interest on a loan has to be paid, whatever its category.
      const purpose = row.purpose ?? (row.loanId ? 'need' : 'unsorted');
      spent[purpose] = spent[purpose].minus(amount);
      if (row.category) {
        const before = byCategory.get(row.category)?.amount ?? none;
        byCategory.set(row.category, { purpose, amount: before.minus(amount) });
      }
    }
    if (row.party) {
      const side = received ? people.in : people.out;
      const key = normalize(row.party);
      const before = side.get(key)?.amount ?? none;
      side.set(key, {
        name: row.party,
        amount: received ? before.plus(amount) : before.minus(amount),
      });
    }
  }
  const held = sum(
    (await listAccounts(db, workspaceId)).flatMap((a) => {
      if (isZero(a.balance)) return [];
      const value = convert(a.balance, a.currency, today);
      if (!value) missing.add(a.currency);
      return value ?? [];
    }),
  );
  const top = (purpose: string) =>
    [...byCategory]
      .map(([name, value]) => ({ name, ...value }))
      .filter((c) => c.purpose === purpose && c.amount.gt(0))
      .sort((a, b) => b.amount.comparedTo(a.amount))[0] ?? null;
  // Selling more than was bought in a month is not a negative investment.
  const atLeastZero = (value: typeof none) => (value.lt(0) ? none : value);
  const finished = month < today.slice(0, 7);
  const result = judgeMonth({
    income: income.total,
    needs: spent.need,
    wants: spent.want,
    future: spent.future,
    unsorted: spent.unsorted,
    invested: atLeastZero(put.invested),
    debt: put.debt,
    assets: atLeastZero(put.assets),
    held,
    topNeed: top('need')?.name ?? null,
    topWant: top('want'),
    finished,
  });
  const money = (amount: Parameters<typeof toMoney>[0]) => toMoney(amount, currency);
  const largest = (side: Map<string, Person>) =>
    [...side.values()]
      .filter((p) => p.amount.gt(0))
      .sort((a, b) => b.amount.comparedTo(a.amount) || a.name.localeCompare(b.name))
      .slice(0, PEOPLE)
      .map((p) => ({ name: p.name, amount: money(p.amount) }));
  return {
    currency,
    month,
    finished,
    verdict: result.verdict,
    income: money(income.total),
    spent: money(result.spent),
    needs: money(spent.need),
    wants: money(spent.want),
    unsorted: money(spent.unsorted),
    forward: money(result.forward),
    kept: money(result.kept),
    suggestions: result.suggestions.map((s) => ({
      ...s,
      amount: money(s.amount),
      compare: s.compare && money(s.compare),
    })),
    paidTo: largest(people.out),
    receivedFrom: largest(people.in),
    missingRates: [...missing].sort(),
  };
}

export const insightRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  app.addHook('preParsing', requireWorkspace('records:read'));
  const snapshot = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
  const tags = ['insights'];

  app.get(
    '/',
    {
      schema: {
        tags,
        summary: 'What stands out in your spending',
        params: inWorkspace,
        response: ok(insightsSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      return { data: await db.transaction((tx) => insights(tx, workspaceId, today), snapshot) };
    },
  );

  app.get(
    '/habits',
    {
      schema: {
        tags,
        summary: 'How the money of a month was used, with suggestions',
        params: inWorkspace,
        querystring: habitsQuerySchema,
        response: ok(habitsSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      const month = request.query.month ?? today.slice(0, 7);
      return {
        data: await db.transaction((tx) => habits(tx, workspaceId, today, month), snapshot),
      };
    },
  );

  app.get(
    '/forecast',
    {
      schema: {
        tags,
        summary: 'Expected balance of all accounts together for the next days. A projection',
        params: inWorkspace,
        querystring: forecastQuerySchema,
        response: ok(forecastSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      const { days } = request.query;
      return {
        data: await db.transaction((tx) => forecast(tx, workspaceId, today, days), snapshot),
      };
    },
  );
};
