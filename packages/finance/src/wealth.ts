import { Decimal } from 'decimal.js';
import { byText, isZero, sum, toMoney, type Converter } from './index';

/** Own instance: average prices need more digits than money. */
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export type InvestmentEventKind = 'buy' | 'sell' | 'dividend' | 'split' | 'price';
export interface InvestmentEvent {
  date: string;
  kind: InvestmentEventKind;
  /** Units bought, sold or, for a split, added. */
  quantity?: string | null;
  /** The total before fees. For a price, the price of one unit. */
  amount?: string | null;
  fees?: string | null;
}
/** On one day, things are bought before they are sold, and a price entered by hand counts last. */
const order: Record<InvestmentEventKind, number> = {
  buy: 0,
  split: 1,
  sell: 2,
  dividend: 3,
  price: 4,
};

/**
 * Follows an investment up to a date, with the average cost method: units sold take their share
 * of the total cost with them. Fees raise the cost of a purchase and lower the proceeds of a sale.
 * Returns null when more units are sold than were held at that moment.
 */
export function followInvestment(events: InvestmentEvent[], until = '9999-12-31') {
  let [quantity, cost, realized, dividends] = [new D(0), new D(0), new D(0), new D(0)];
  /** Text until it is needed: there may be thousands of prices, and only the last one counts. */
  let price: Decimal | string | null = null;
  let priceDate: string | null = null;
  const sorted = events
    .filter((event) => event.date <= until)
    .sort((a, b) => byText(a.date, b.date) || order[a.kind] - order[b.kind]);
  for (const event of sorted) {
    const { kind, date } = event;
    if (kind === 'price') {
      [price, priceDate] = [event.amount ?? '0', date];
      continue;
    }
    const [units, amount, fees] = [event.quantity, event.amount, event.fees].map(
      (v) => new D(v ?? 0),
    ) as [Decimal, Decimal, Decimal];
    if (kind === 'buy') {
      quantity = quantity.plus(units);
      cost = cost.plus(amount).plus(fees);
    } else if (kind === 'sell') {
      if (units.gt(quantity)) return null;
      const share = units.eq(quantity) ? cost : cost.times(units).div(quantity);
      realized = realized.plus(amount).minus(fees).minus(share);
      quantity = quantity.minus(units);
      cost = cost.minus(share);
    } else if (kind === 'dividend') {
      dividends = dividends.plus(amount).minus(fees);
    } else if (kind === 'split') {
      if (quantity.isZero()) return null;
      // The same value spread over more units: an older price has to shrink with it.
      price = price && new D(price).times(quantity).div(quantity.plus(units));
      quantity = quantity.plus(units);
    }
    if (kind === 'buy' || kind === 'sell') [price, priceDate] = [amount.div(units), date];
  }
  const value = price ? quantity.times(price) : new D(0);
  return {
    quantity,
    cost,
    realized,
    dividends,
    price: price === null ? null : new D(price),
    priceDate,
    value,
    unrealized: value.minus(cost),
  };
}

/** What an asset is worth on a date: its latest valuation, or what it cost when there is none. */
export function assetValue(
  asset: { cost: string; acquiredOn: string; soldOn: string | null },
  valuations: { date: string; value: string }[],
  date: string,
) {
  if (date < asset.acquiredOn || (asset.soldOn && date >= asset.soldOn)) return '0';
  const known = valuations.filter((v) => v.date <= date);
  return (
    known.reduce<{ date: string; value: string } | null>(
      (a, b) => (a && a.date > b.date ? a : b),
      null,
    )?.value ?? asset.cost
  );
}

export interface LoanChange {
  date: string;
  /** Effect on the amount owed: negative for a repayment. */
  principal: string;
}
/** What is owed on a date, or null when the changes would take it below zero on any day. */
export function loanOwed(
  loan: { opening: string; startsOn: string },
  changes: LoanChange[],
  until = '9999-12-31',
) {
  if (until < loan.startsOn) return new D(0);
  const days = new Map<string, Decimal>();
  for (const { date, principal } of changes) {
    if (date <= until) days.set(date, (days.get(date) ?? new D(0)).plus(principal));
  }
  let owed = new D(loan.opening);
  for (const date of [...days.keys()].sort()) {
    owed = owed.plus(days.get(date)!);
    if (owed.isNegative() && !owed.isZero()) return null;
  }
  return owed;
}

/** One month of interest at a yearly rate in percent. */
export const monthlyInterest = (owed: Decimal | string, yearlyRate: string, currency: string) =>
  toMoney(new D(owed).times(yearlyRate).div(1200), currency);

/**
 * Months until a loan is paid off with a fixed monthly payment, and the interest until then.
 * A projection: real lenders round and date payments in their own way.
 * Null when the payment never covers the interest, or it takes more than 100 years.
 */
export function payoff(
  owed: Decimal | string,
  yearlyRate: string,
  payment: string,
  currency: string,
) {
  let left = new D(owed);
  let interest = new D(0);
  for (let months = 0; months <= 1200; months++) {
    if (left.isZero()) return { months, interest: toMoney(interest, currency) };
    const due = new D(monthlyInterest(left, yearlyRate, currency));
    if (due.gte(payment)) return null;
    interest = interest.plus(due);
    left = Decimal.max(0, left.plus(due).minus(payment));
  }
  return null;
}

export const WEALTH_GROUPS = [
  'cash',
  'investments',
  'assets',
  'receivables',
  'cards',
  'loans',
  'payables',
] as const;
export type WealthGroup = (typeof WEALTH_GROUPS)[number];
export interface WealthItem {
  group: WealthGroup;
  currency: string;
  /** What it is worth or, for cards, loans and payables, what is owed. */
  amount: Decimal | string;
}
/** Net worth in one currency. The kinds of wealth stay apart, and the net adds up the figures as shown. */
export function netWorth(items: WealthItem[], date: string, currency: string, convert: Converter) {
  const missing = new Set<string>();
  const total = (group: WealthGroup) => {
    const amounts: Decimal[] = [];
    for (const item of items) {
      if (item.group !== group || isZero(item.amount)) continue;
      const amount = convert(item.amount, item.currency, date);
      if (amount) amounts.push(amount);
      else missing.add(item.currency);
    }
    return toMoney(sum(amounts), currency);
  };
  const groups = Object.fromEntries(WEALTH_GROUPS.map((g) => [g, total(g)])) as Record<
    WealthGroup,
    string
  >;
  const owned = sum([groups.cash, groups.investments, groups.assets, groups.receivables]);
  const owed = sum([groups.cards, groups.loans, groups.payables]);
  return {
    ...groups,
    owned: toMoney(owned, currency),
    owed: toMoney(owed, currency),
    net: toMoney(owned.minus(owed), currency),
    missing: [...missing].sort(),
  };
}
