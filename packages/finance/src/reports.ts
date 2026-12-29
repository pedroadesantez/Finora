import { Decimal } from 'decimal.js';
import { isZero, monthsEnding, sum, toMoney, type Converter, type FlowGroup } from './index';
import { addDays, addMonths, daysBetween, firstDay, lastDay } from './planning';
import { followInvestment, type InvestmentEvent } from './wealth';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

/** The months (YYYY-MM) a period touches. */
export function monthsBetween(from: string, to: string) {
  const index = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  return monthsEnding(to.slice(0, 7), index(to) - index(from) + 1);
}

/**
 * The period of the same length just before. Whole months are compared with whole months. When only
 * the days until `until` have passed, they are compared with the same days of the earlier period.
 */
export function previousPeriod(from: string, to: string, until = to) {
  const end = addDays(from, -1);
  if (from.endsWith('-01') && to === lastDay(to.slice(0, 7))) {
    const months = -monthsBetween(from, to).length;
    return { from: addMonths(from, months), to: until < to ? addMonths(until, months) : end };
  }
  const last = addDays(from, -1 - daysBetween(until, to));
  return { from: addDays(end, -daysBetween(from, to)), to: last };
}

export interface Bucket {
  /** YYYY-MM or, for long periods, YYYY. */
  label: string;
  from: string;
  to: string;
}
/** A period in months, or in years when it is longer than two years. The ends may be partial. */
export function buckets(from: string, to: string): Bucket[] {
  const months = monthsBetween(from, to);
  const whole =
    months.length <= 24
      ? months.map((label) => ({ label, from: firstDay(label), to: lastDay(label) }))
      : [...new Set(months.map((m) => m.slice(0, 4)))].map((label) => ({
          label,
          from: `${label}-01-01`,
          to: `${label}-12-31`,
        }));
  return whole.map((b) => ({
    label: b.label,
    from: b.from < from ? from : b.from,
    to: b.to > to ? to : b.to,
  }));
}

/**
 * Income and spending per category in one currency. Refunds reduce spending. Totals are added up
 * before rounding, like everywhere in the app, and the net comes from the totals as shown.
 */
export function categoryTotals(groups: FlowGroup[], currency: string, convert: Converter) {
  const missing = new Set<string>();
  const sides = {
    income: new Map<string | null, Decimal>(),
    expenses: new Map<string | null, Decimal>(),
  };
  for (const group of groups) {
    const income = group.kind === 'income';
    if (!income && group.kind !== 'expense' && group.kind !== 'refund') continue;
    const amount = convert(group.amount, group.currency, group.date);
    if (!amount) {
      missing.add(group.currency);
      continue;
    }
    const side = income ? sides.income : sides.expenses;
    const before = side.get(group.categoryId) ?? new D(0);
    side.set(group.categoryId, income ? before.plus(amount) : before.minus(amount));
  }
  const present = (side: Map<string | null, Decimal>) =>
    new Map([...side].map(([id, amount]) => [id, toMoney(amount, currency)]));
  const income = toMoney(sum([...sides.income.values()]), currency);
  const expenses = toMoney(sum([...sides.expenses.values()]), currency);
  return {
    income: present(sides.income),
    expenses: present(sides.expenses),
    totals: { income, expenses, net: toMoney(sum([income]).minus(expenses), currency) },
    missing: [...missing].sort(),
  };
}

export const CASH_LINES = [
  'income',
  'expenses',
  'investments',
  'assets',
  'loans',
  'contributions',
  'withdrawals',
] as const;
export type CashLine = (typeof CASH_LINES)[number];
export interface CashMove {
  date: string;
  currency: string;
  /** Transfers have no line: between accounts nothing comes in or goes out. */
  line: CashLine | null;
  amount: string;
}
export interface OpenedAccount {
  date: string;
  currency: string;
  amount: string;
}

/**
 * How the money in all accounts together went from its start to its end. Each move counts at the rate
 * of its day and the balances at the rate of theirs, so what is left over is the effect of exchange
 * rates. A currency that lacks a rate anywhere is left out of every line, or the lines would not add up.
 */
export function cashStatement(
  accounts: OpenedAccount[],
  moves: CashMove[],
  periods: Bucket[],
  currency: string,
  convert: Converter,
) {
  const from = periods[0]!.from;
  const until = periods.at(-1)!.to;
  const dates = [addDays(from, -1), ...periods.map((p) => p.to)];
  const inside = (date: string) => date >= from && date <= until;
  const missing = new Set<string>();

  // What each account currency held on each date.
  const balances = dates.map(() => new Map<string, Decimal>());
  for (const { date, currency: of, amount } of [...accounts, ...moves]) {
    dates.forEach((day, i) => {
      if (date > day) return;
      balances[i]!.set(of, (balances[i]!.get(of) ?? new D(0)).plus(amount));
    });
    if (inside(date) && !isZero(amount) && !convert(amount, of, date)) missing.add(of);
  }
  balances.forEach((held, i) => {
    for (const [of, amount] of held) {
      if (!isZero(amount) && !convert(amount, of, dates[i]!)) missing.add(of);
    }
  });

  const total = (items: { date: string; currency: string; amount: Decimal | string }[]) =>
    toMoney(
      sum(
        items
          .filter((item) => !missing.has(item.currency) && !isZero(item.amount))
          .map((item) => convert(item.amount, item.currency, item.date)!),
      ),
      currency,
    );
  const points = balances.map((held, i) =>
    total([...held].map(([of, amount]) => ({ date: dates[i]!, currency: of, amount }))),
  );
  const [start, end] = [points[0]!, points.at(-1)!];
  const lines = Object.fromEntries(
    CASH_LINES.map((line) => [
      line,
      total(moves.filter((move) => move.line === line && inside(move.date))),
    ]),
  ) as Record<CashLine, string>;
  const opened = total(accounts.filter((account) => inside(account.date)));
  const exchange = toMoney(
    sum([end])
      .minus(start)
      .minus(opened)
      .minus(sum(Object.values(lines))),
    currency,
  );
  return {
    start,
    lines,
    opened,
    exchange,
    end,
    points: periods.map((p, i) => ({
      label: p.label,
      balance: points[i + 1]!,
      change: toMoney(sum([points[i + 1]!]).minus(points[i]!), currency),
    })),
    missing: [...missing].sort(),
  };
}

/** Gains from sales and dividends after fees, for each day in a period that had any. */
export function investmentIncome(events: InvestmentEvent[], from: string, to: string) {
  const days = new Set(
    events
      .filter((e) => (e.kind === 'sell' || e.kind === 'dividend') && e.date >= from && e.date <= to)
      .map((e) => e.date),
  );
  return [...days].sort().map((date) => {
    const [before, after] = [addDays(date, -1), date].map((d) => followInvestment(events, d));
    if (!before || !after) throw new Error('An investment sells more than it holds');
    return {
      date,
      gain: after.realized.minus(before.realized),
      dividends: after.dividends.minus(before.dividends),
    };
  });
}
