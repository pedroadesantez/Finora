import { Decimal } from 'decimal.js';

/** Own instance, so no other code can change its precision or rounding. */
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
type Value = Decimal | string;

const digitsCache = new Map<string, number>();
/** Decimal places a currency uses: 2 for EUR, 0 for JPY, 3 for KWD. */
export function currencyDigits(currency: string) {
  let digits = digitsCache.get(currency);
  if (digits === undefined) {
    digits =
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2;
    digitsCache.set(currency, digits);
  }
  return digits;
}

export const fitsCurrency = (amount: string, currency: string) =>
  new D(amount).decimalPlaces() <= currencyDigits(currency);

/** Rounds half up to the currency's decimal places. Do this last: totals are summed unrounded. */
export function toMoney(value: Value, currency: string) {
  const text = new D(value).toFixed(currencyDigits(currency));
  return /^-0(\.0+)?$/.test(text) ? text.slice(1) : text;
}

export const sum = (values: Value[]) => values.reduce<Decimal>((a, b) => a.plus(b), new D(0));
export const negate = (value: Value) => new D(value).negated().toFixed();
export const abs = (value: Value) => new D(value).abs().toFixed();
export const isZero = (value: Value) => new D(value).isZero();
export const compare = (a: Value, b: Value) => new D(a).comparedTo(b);
/** For drawing only, never for arithmetic on money. */
export const ratio = (part: Value, whole: Value) =>
  new D(whole).isZero() ? 0 : new D(part).div(whole).toNumber();

/** Order of dates and other plain text. Much faster than localeCompare, which knows about languages. */
export const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** The last item on or before a date, in a list that runs from old to new. */
export function lastOn<T extends { date: string }>(items: T[], date: string): T | undefined {
  let [low, high] = [0, items.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (items[middle]!.date <= date) low = middle + 1;
    else high = middle;
  }
  return items[low - 1];
}

export interface Rate {
  fromCurrency: string;
  toCurrency: string;
  /** How much one unit of fromCurrency is worth in toCurrency. */
  rate: string;
  /** YYYY-MM-DD */
  date: string;
}
export type Converter = (amount: Value, from: string, date: string) => Decimal | null;

/**
 * Converts into one currency with the most recent rate on or before the given date.
 * A rate entered the other way round is inverted. Returns null when there is none:
 * callers must report that, never treat it as zero or as 1:1.
 */
export function createConverter(rates: Rate[], to: string): Converter {
  interface Known {
    date: string;
    rate: string;
    inverse: boolean;
    factor?: Decimal;
  }
  const byCurrency = new Map<string, Known[]>();
  for (const { fromCurrency, toCurrency, rate, date } of rates) {
    const inverse = fromCurrency === to;
    if (!inverse && toCurrency !== to) continue;
    const key = inverse ? toCurrency : fromCurrency;
    const list = byCurrency.get(key);
    if (list) list.push({ date, rate, inverse });
    else byCurrency.set(key, [{ date, rate, inverse }]);
  }
  for (const list of byCurrency.values()) {
    // Oldest first; on the same day a direct rate comes last, so it wins over an inverted one.
    list.sort((a, b) => byText(a.date, b.date) || Number(b.inverse) - Number(a.inverse));
  }
  return (amount, from, date) => {
    if (from === to) return new D(amount);
    const match = lastOn(byCurrency.get(from) ?? [], date);
    if (!match) return null;
    match.factor ??= match.inverse ? new D(1).div(match.rate) : new D(match.rate);
    return new D(amount).times(match.factor);
  };
}

export type EntryKind =
  'income' | 'expense' | 'refund' | 'transfer' | 'capital' | 'contribution' | 'withdrawal';
/**
 * Whether an entry is income or spending. A transfer moves money between accounts. Capital moves it
 * into or out of an investment, an asset or a loan: you own or owe more or less, but earned nothing.
 * Contributions and withdrawals are the owner's own money going into or out of a business.
 */
export const isCashFlow = (kind: EntryKind) =>
  kind === 'income' || kind === 'expense' || kind === 'refund';
/** Posted entries added up per day, currency, kind and category. Amounts are signed. */
export interface FlowGroup {
  date: string;
  currency: string;
  kind: EntryKind;
  categoryId: string | null;
  amount: string;
}
export interface MonthFlow {
  month: string;
  income: string;
  expenses: string;
  net: string;
}

/**
 * Income, expenses and net cash flow per month, in one currency.
 * Transfers and capital only change what form your money has, so they are left out.
 * Refunds reduce expenses; they are not income.
 */
export function cashFlow(
  groups: FlowGroup[],
  months: string[],
  currency: string,
  convert: Converter,
) {
  const totals = new Map(months.map((m) => [m, { income: new D(0), expenses: new D(0) }]));
  const spending = new Map<string, Map<string | null, Decimal>>(months.map((m) => [m, new Map()]));
  const missing = new Set<string>();
  for (const group of groups) {
    const month = group.date.slice(0, 7);
    const total = totals.get(month);
    if (!total || !isCashFlow(group.kind)) continue;
    const amount = convert(group.amount, group.currency, group.date);
    if (!amount) {
      missing.add(group.currency);
      continue;
    }
    if (group.kind === 'income') {
      total.income = total.income.plus(amount);
    } else {
      total.expenses = total.expenses.minus(amount);
      const byCategory = spending.get(month)!;
      byCategory.set(
        group.categoryId,
        (byCategory.get(group.categoryId) ?? new D(0)).minus(amount),
      );
    }
  }
  const flows: MonthFlow[] = months.map((month) => {
    const { income, expenses } = totals.get(month)!;
    // Net comes from the rounded figures, so what people see always adds up.
    const shown = { income: toMoney(income, currency), expenses: toMoney(expenses, currency) };
    return { month, ...shown, net: toMoney(new D(shown.income).minus(shown.expenses), currency) };
  });
  const spendingIn = (month: string) =>
    [...(spending.get(month) ?? [])]
      .sort((a, b) => b[1].comparedTo(a[1]))
      .map(([categoryId, amount]) => ({ categoryId, amount: toMoney(amount, currency) }))
      .filter(({ amount }) => !isZero(amount));
  return { flows, spendingIn, missing: [...missing].sort() };
}

/** What you have and what you owe, kept apart. Liability balances are negative while money is owed. */
export function totalBalances(
  accounts: { currency: string; balance: string; class: 'asset' | 'liability' }[],
  date: string,
  currency: string,
  convert: Converter,
) {
  let held = new D(0);
  let owed = new D(0);
  const missing = new Set<string>();
  for (const account of accounts) {
    if (isZero(account.balance)) continue;
    const amount = convert(account.balance, account.currency, date);
    if (!amount) missing.add(account.currency);
    else if (account.class === 'asset') held = held.plus(amount);
    else owed = owed.minus(amount);
  }
  return {
    held: toMoney(held, currency),
    owed: toMoney(owed, currency),
    missing: [...missing].sort(),
  };
}

/** The `count` months ending with `month` (YYYY-MM), oldest first. */
export function monthsEnding(month: string, count: number) {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
  return Array.from({ length: count }, (_, i) => {
    const n = index - count + 1 + i;
    return `${String(Math.floor(n / 12)).padStart(4, '0')}-${String((n % 12) + 1).padStart(2, '0')}`;
  });
}

/** Today's date (YYYY-MM-DD) where the person is. */
export const todayIn = (timeZone: string, now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);

/** Plain decimal text without trailing zeros, for values such as exchange rates. */
export const plain = (value: Value) => new D(value).toFixed();
export * from './planning';
export * from './wealth';
export * from './invoices';
export * from './reports';
export * from './insights';
export * from './habits';
