import { Decimal } from 'decimal.js';
import { compare, monthsEnding, sum, toMoney } from './index';
import { addDays, addMonths, daysBetween, firstDay, lastDay } from './planning';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

/* Rules that choose a category */

/** Text for comparing: capitals, accents and extra spaces make no difference. */
export const normalize = (text: string) =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

export interface CategoryRule {
  id: string;
  /** The rule applies to descriptions that contain this. */
  match: string;
  kind: 'expense' | 'income';
  categoryId: string;
}
/** The rule for a description. The longest text wins, because it says most precisely what is meant. */
export function matchRule<R extends CategoryRule>(
  rules: R[],
  description: string,
  kind: 'expense' | 'income',
): R | null {
  const text = normalize(description);
  let best: { rule: R; key: string } | null = null;
  for (const rule of rules) {
    const key = normalize(rule.match);
    if (rule.kind !== kind || !key || !text.includes(key)) continue;
    const longer = !best || key.length > best.key.length;
    if (longer || (key.length === best!.key.length && key < best!.key)) best = { rule, key };
  }
  return best?.rule ?? null;
}

/** The words before the first one with a digit: "Lidl 0423 Lisbon" and "Lidl 17" are both "Lidl". */
function leadingWords(description: string) {
  const words = description.trim().split(/\s+/);
  const end = words.findIndex((word) => /\d/.test(word));
  return (end < 0 ? words : words.slice(0, end)).join(' ');
}

const ENOUGH_USES = 3;
/** Rules worth adding: a description used at least three times, always with the same category. */
export function suggestRules(
  /** Newest first. */
  entries: { description: string; kind: 'expense' | 'income'; categoryId: string }[],
  rules: CategoryRule[],
) {
  const groups = new Map<
    string,
    { match: string; kind: 'expense' | 'income'; categoryId: string; uses: number; mixed: boolean }
  >();
  for (const { description, kind, categoryId } of entries) {
    const match = leadingWords(description);
    if (normalize(match).length < 3) continue;
    const key = `${kind}:${normalize(match)}`;
    const group = groups.get(key);
    if (!group) groups.set(key, { match, kind, categoryId, uses: 1, mixed: false });
    else {
      group.uses++;
      group.mixed ||= group.categoryId !== categoryId;
    }
  }
  return [...groups.values()]
    .filter((g) => !g.mixed && g.uses >= ENOUGH_USES && !matchRule(rules, g.match, g.kind))
    .sort((a, b) => b.uses - a.uses || a.match.localeCompare(b.match))
    .map(({ match, kind, categoryId, uses }) => ({ match, kind, categoryId, uses }));
}

/* What stands out */

export function median(values: (Decimal | string)[]) {
  if (values.length === 0) return new D(0);
  const sorted = values.map((v) => new D(v)).sort((a, b) => a.comparedTo(b));
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : sorted[middle - 1]!.plus(sorted[middle]!).div(2);
}

export interface Spending {
  id: string;
  date: string;
  /** Order of entry on one day. */
  createdAt: string;
  accountId: string;
  description: string;
  categoryId: string | null;
  kind: 'expense' | 'refund';
  /** Positive, in the main currency. */
  amount: Decimal | string;
}
/** How far back "usual" looks, and how many full months it needs at least. */
const USUAL_MONTHS = 6;
const LEAST_MONTHS = 3;
const RECENT_DAYS = 14;
const LEAST_ENTRIES = 5;

/** The full months before today's that lie wholly after the first entry, oldest first. */
export function fullMonths(first: string | null, today: string, count: number) {
  if (!first) return [];
  return monthsEnding(addMonths(today, -1).slice(0, 7), count).filter((m) => firstDay(m) >= first);
}
const net = (entries: Spending[]) =>
  sum(entries.map((e) => (e.kind === 'refund' ? new D(e.amount).negated() : new D(e.amount))));

/**
 * Spending that differs from what is usual for this person.
 * - high: a category is already 1.5 times over its median month.
 * - large: an expense of the last two weeks is at least three times the median of its category.
 * - duplicate: the same amount, text, account and day as an earlier expense.
 * The first two also have to matter: at least 5% of a usual month's spending.
 */
export function unusualSpending(entries: Spending[], first: string | null, today: string) {
  const months = fullMonths(first, today, USUAL_MONTHS);
  const enough = months.length >= LEAST_MONTHS;
  const inMonth = (list: Spending[], month: string) => list.filter((e) => e.date.startsWith(month));
  const usualMonth = median(months.map((m) => net(inMonth(entries, m))));
  const matters = (amount: Decimal) => amount.gte(usualMonth.times(0.05)) && amount.gt(0);
  const recent = addDays(today, -RECENT_DAYS);

  const byCategory = new Map<string | null, Spending[]>();
  for (const entry of entries) {
    const list = byCategory.get(entry.categoryId);
    if (list) list.push(entry);
    else byCategory.set(entry.categoryId, [entry]);
  }
  const high: { categoryId: string; amount: Decimal; usual: Decimal }[] = [];
  const large: { entry: Spending; usual: Decimal }[] = [];
  for (const [categoryId, list] of byCategory) {
    if (enough && categoryId) {
      const usual = median(months.map((m) => net(inMonth(list, m))));
      const amount = net(inMonth(list, today.slice(0, 7)));
      // Something bought for the first time has no usual amount to be over.
      if (usual.gt(0) && amount.gt(usual.times(1.5)) && matters(amount.minus(usual))) {
        high.push({ categoryId, amount, usual });
      }
    }
    if (!enough || !categoryId) continue;
    const expenses = list.filter((e) => e.kind === 'expense');
    // Entries of one day share what came before them.
    const usualBefore = new Map<string, Decimal | null>();
    for (const entry of expenses.filter((e) => e.date > recent && e.date <= today)) {
      let usual = usualBefore.get(entry.date);
      if (usual === undefined) {
        const others = expenses.filter((e) => e.date < entry.date);
        usual = others.length < LEAST_ENTRIES ? null : median(others.map((e) => e.amount));
        usualBefore.set(entry.date, usual);
      }
      if (!usual) continue;
      if (new D(entry.amount).gte(usual.times(3)) && matters(new D(entry.amount))) {
        large.push({ entry, usual });
      }
    }
  }

  const seen = new Set<string>();
  const duplicates: Spending[] = [];
  const oldestFirst = [...entries].sort(
    (a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt),
  );
  for (const entry of oldestFirst) {
    if (entry.kind !== 'expense' || entry.date <= recent || entry.date > today) continue;
    const { date, accountId, description, amount } = entry;
    const key = JSON.stringify([date, accountId, normalize(description), new D(amount).toFixed()]);
    if (seen.has(key)) duplicates.push(entry);
    seen.add(key);
  }
  return { high: high.sort((a, b) => b.amount.comparedTo(a.amount)), large, duplicates };
}

/* Forecast */

export interface IncomeEntry {
  date: string;
  description: string;
  amount: Decimal | string;
}
/** Days an expected income may be late before the forecast stops counting on it. */
const LATE_DAYS = 7;
/**
 * Income that came exactly once in each of the last three full months, expected again on its usual
 * day with its usual amount. Anything less regular is not assumed.
 */
export function recurringIncome(entries: IncomeEntry[], today: string, until: string) {
  const months = monthsEnding(addMonths(today, -1).slice(0, 7), LEAST_MONTHS);
  const groups = new Map<string, IncomeEntry[]>();
  for (const entry of entries) {
    const key = normalize(leadingWords(entry.description)) || normalize(entry.description);
    const list = groups.get(key);
    if (list) list.push(entry);
    else groups.set(key, [entry]);
  }
  const expected: { name: string; date: string; amount: Decimal }[] = [];
  for (const list of groups.values()) {
    const past = months.map((m) => list.filter((e) => e.date.startsWith(m)));
    if (past.some((month) => month.length !== 1)) continue;
    const [name, amount] = [past.at(-1)![0]!.description, median(past.map(([e]) => e!.amount))];
    const day = median(past.map(([e]) => String(Number(e!.date.slice(8)))))
      .round()
      .toNumber();
    const thisMonth = today.slice(0, 7);
    for (
      let month = thisMonth;
      firstDay(month) <= until;
      month = addMonths(firstDay(month), 1).slice(0, 7)
    ) {
      if (month === thisMonth && list.some((e) => e.date.startsWith(month))) continue;
      const last = lastDay(month);
      let date = `${month}-${String(Math.min(day, Number(last.slice(8)))).padStart(2, '0')}`;
      if (date <= today) {
        if (daysBetween(date, today) > LATE_DAYS) continue;
        date = addDays(today, 1);
      }
      if (date <= until) expected.push({ name, date, amount });
    }
  }
  return expected;
}

/** Usual spending per day from the last three full months, or null when there is less history. */
export function dailySpending(entries: Spending[], first: string | null, today: string) {
  const months = fullMonths(first, today, LEAST_MONTHS);
  if (months.length < LEAST_MONTHS) return null;
  const usual = median(months.map((m) => net(entries.filter((e) => e.date.startsWith(m)))));
  const days = daysBetween(firstDay(months[0]!), firstDay(today.slice(0, 7)));
  return Decimal.max(0, usual.times(LEAST_MONTHS).div(days));
}

/** The expected balance at the end of each day. A projection, not a promise. */
export function projectBalance(
  start: string,
  today: string,
  until: string,
  /** Signed amounts in the main currency. Dates in the past count today. */
  items: { date: string; amount: Decimal | string }[],
  daily: Decimal | null,
  currency: string,
) {
  const byDay = new Map<string, Decimal>();
  for (const { date, amount } of items) {
    const day = date < today ? today : date;
    byDay.set(day, (byDay.get(day) ?? new D(0)).plus(amount));
  }
  let balance = new D(start);
  const points: { date: string; balance: string }[] = [];
  for (let date = today; date <= until; date = addDays(date, 1)) {
    balance = balance.plus(byDay.get(date) ?? 0);
    if (daily && date > today) balance = balance.minus(daily);
    points.push({ date, balance: toMoney(balance, currency) });
  }
  const lowest = points.reduce((low, p) => (compare(p.balance, low.balance) < 0 ? p : low));
  return { points, lowest, end: points.at(-1)!.balance };
}
