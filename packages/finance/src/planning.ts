import { Decimal } from 'decimal.js';
import { compare, currencyDigits, ratio, sum, toMoney, type Converter } from './index';

/** Calendar dates are YYYY-MM-DD text, so comparing them as text compares them in time. */
const toDays = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const fromDays = (days: number) => new Date(days * 86_400_000).toISOString().slice(0, 10);
export const addDays = (date: string, days: number) => fromDays(toDays(date) + days);
export const daysBetween = (from: string, to: string) => toDays(to) - toDays(from);

/** Keeps the day of the month where it exists, and uses the last day where it does not. */
export function addMonths(date: string, months: number) {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0));
  return `${last.toISOString().slice(0, 8)}${String(Math.min(day, last.getUTCDate())).padStart(2, '0')}`;
}
export const firstDay = (month: string) => `${month}-01`;
export const lastDay = (month: string) => addDays(addMonths(firstDay(month), 1), -1);
export const nextMonth = (month: string) => addMonths(firstDay(month), 1).slice(0, 7);

export type RepeatUnit = 'once' | 'week' | 'month' | 'year';
export interface Schedule {
  /** The first due date. Later ones are counted from it, so the 31st returns after February. */
  firstDue: string;
  unit: RepeatUnit;
  every: number;
  endsOn: string | null;
}

/** Due dates in order. Endless for a repeating schedule without an end, so callers must stop. */
export function* dueDates({ firstDue, unit, every, endsOn }: Schedule) {
  for (let i = 0; i === 0 || unit !== 'once'; i++) {
    const step = i * every;
    const date =
      unit === 'week'
        ? addDays(firstDue, step * 7)
        : addMonths(firstDue, unit === 'year' ? step * 12 : step);
    if ((endsOn && date > endsOn) || date > '2100-12-31') return;
    yield date;
  }
}

/** Due dates up to and including `to` that nobody has paid or skipped yet. */
export function openDates(schedule: Schedule, handled: ReadonlySet<string>, to: string) {
  const dates: string[] = [];
  for (const date of dueDates(schedule)) {
    if (date > to) break;
    if (!handled.has(date)) dates.push(date);
  }
  return dates;
}

export function nextOpenDate(schedule: Schedule, handled: ReadonlySet<string>) {
  for (const date of dueDates(schedule)) if (!handled.has(date)) return date;
  return null;
}

const PER_YEAR = { once: 0, week: 52, month: 12, year: 1 };
/** Average cost per month of repeating payments, in one currency. */
export function monthlyCost(
  items: { amount: string; currency: string; unit: RepeatUnit; every: number }[],
  date: string,
  currency: string,
  convert: Converter,
) {
  const missing = new Set<string>();
  const parts: Decimal[] = [];
  for (const { amount, currency: from, unit, every } of items) {
    const converted = convert(amount, from, date);
    if (converted) parts.push(converted.times(PER_YEAR[unit]).div(every).div(12));
    else missing.add(from);
  }
  return { amount: toMoney(sum(parts), currency), missing: [...missing] };
}

/** Budget remaining = budget - actual spending. Negative when overspent. */
export function budgetProgress(budget: string, spent: string, currency: string) {
  return {
    remaining: toMoney(sum([budget]).minus(spent), currency),
    /** Share used, for bars and thresholds: 1 is the whole budget. */
    used: ratio(spent, budget),
  };
}

/** What is left to save, and how much per month reaches the target in time. */
export function goalProgress(
  goal: { target: string; saved: string; currency: string; targetDate: string | null },
  today: string,
) {
  const left = sum([goal.target]).minus(goal.saved);
  const reached = compare(goal.saved, goal.target) >= 0;
  let monthly: string | null = null;
  if (!reached && goal.targetDate && goal.targetDate > today) {
    let months = 1;
    while (addMonths(today, months) < goal.targetDate) months++;
    // Rounded up: rounding down would miss the target by a few cents.
    monthly = left.div(months).toFixed(currencyDigits(goal.currency), Decimal.ROUND_UP);
  }
  return {
    remaining: reached ? toMoney('0', goal.currency) : toMoney(left, goal.currency),
    progress: ratio(goal.saved, goal.target),
    reached,
    monthly,
  };
}
