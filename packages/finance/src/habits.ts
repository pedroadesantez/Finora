import { Decimal } from 'decimal.js';
import { sum } from './index';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
type Amount = Decimal | string;

/** The common 50/30/20 guide: at most half for essentials, 30% for extras, at least 20% kept. */
export const GUIDE = { needs: 0.5, wants: 0.3, kept: 0.2 } as const;
/** Below this share of income, hardly anything is left for a bad month. */
const LITTLE = 0.1;
const CUSHION_MONTHS = 3;

export type Verdict =
  | 'empty'
  | 'no_income'
  | 'overspent'
  | 'extras_high'
  | 'little_left'
  | 'steady'
  | 'investing'
  | 'wise';
export type SuggestionType =
  | 'record_income'
  | 'sort'
  | 'close_gap'
  | 'cut_extras'
  | 'trim'
  | 'check_essentials'
  | 'save_first'
  | 'cushion'
  | 'invest';
export interface Suggestion {
  type: SuggestionType;
  name: string | null;
  amount: Decimal;
  /** What `amount` is measured against, if anything. */
  compare: Decimal | null;
}

export interface MonthOfMoney {
  income: Amount;
  /** Spending by what it is for. `future` is spending such as a pension plan. */
  needs: Amount;
  wants: Amount;
  future: Amount;
  unsorted: Amount;
  /** Put into investments, paid off loans, and put into assets. None of these is spending. */
  invested: Amount;
  debt: Amount;
  assets: Amount;
  /** In all accounts today, with cards as negative. */
  held: Amount;
  topNeed: string | null;
  topWant: { name: string; amount: Amount } | null;
  /** The month is over, so what is left will not be spent any more. */
  finished: boolean;
}

/**
 * Says how a month's money was used, by fixed rules on the person's own figures.
 * The first rule that applies decides, from the most to the least pressing.
 */
export function judgeMonth(month: MonthOfMoney) {
  const [income, needs, wants, unsorted] = [
    month.income,
    month.needs,
    month.wants,
    month.unsorted,
  ].map((v) => new D(v)) as [Decimal, Decimal, Decimal, Decimal];
  const spent = sum([needs, wants, unsorted]);
  const forward = sum([month.future, month.invested, month.debt]);
  /** Not used up: still there, or put to work. */
  const kept = income.minus(spent);
  const part = (share: number) => income.times(share);

  const verdict: Verdict = income.lte(0)
    ? spent.lte(0) && forward.lte(0)
      ? 'empty'
      : 'no_income'
    : kept.lt(0)
      ? 'overspent'
      : wants.gt(part(GUIDE.wants))
        ? 'extras_high'
        : kept.lt(part(LITTLE))
          ? 'little_left'
          : forward.gte(part(GUIDE.kept))
            ? 'investing'
            : kept.gte(part(GUIDE.kept))
              ? 'wise'
              : 'steady';

  const suggestions: Suggestion[] = [];
  const add = (
    type: SuggestionType,
    amount: Decimal,
    compare: Decimal | null = null,
    name: string | null = null,
  ) => suggestions.push({ type, name, amount, compare });
  if (verdict === 'no_income') add('record_income', spent);
  if (unsorted.gt(0) && unsorted.gt(spent.times(0.1))) add('sort', unsorted, spent);
  if (income.gt(0)) {
    const { topWant } = month;
    if (kept.lt(0)) add('close_gap', kept.negated());
    if (wants.gt(part(GUIDE.wants)))
      add('cut_extras', wants.minus(part(GUIDE.wants)), part(GUIDE.wants));
    if (topWant && new D(topWant.amount).gt(0) && (wants.gt(part(0.15)) || kept.lt(part(LITTLE)))) {
      const quarter = new D(topWant.amount).div(4);
      add('trim', quarter, quarter.times(12), topWant.name);
    }
    if (needs.gt(part(GUIDE.needs)))
      add('check_essentials', needs, part(GUIDE.needs), month.topNeed);
    if (kept.gte(0) && kept.lt(part(GUIDE.kept)))
      add('save_first', part(GUIDE.kept).minus(kept), part(GUIDE.kept));
    const idle = kept.minus(forward).minus(month.assets);
    if (month.finished && idle.gt(0)) {
      const cushion = spent.times(CUSHION_MONTHS);
      // Money that may be needed next month does not belong in investments.
      if (new D(month.held).lt(cushion)) add('cushion', Decimal.max(0, month.held), cushion);
      else add('invest', idle);
    }
  }
  return { verdict, spent, forward, kept, suggestions };
}
