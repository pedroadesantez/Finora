import { describe, expect, it } from 'vitest';
import {
  dailySpending,
  fullMonths,
  lastOn,
  matchRule,
  median,
  projectBalance,
  recurringIncome,
  suggestRules,
  unusualSpending,
  type Spending,
} from '../src';

const today = '2026-07-15';
const rule = (match: string, categoryId = match, kind: 'expense' | 'income' = 'expense') => ({
  id: match,
  match,
  categoryId,
  kind,
});
let n = 0;
const spent = (date: string, amount: string, change: Partial<Spending> = {}): Spending => ({
  id: String(++n),
  date,
  createdAt: String(n).padStart(6, '0'),
  accountId: 'a',
  description: `Shop ${n}`,
  categoryId: 'food',
  kind: 'expense',
  amount,
  ...change,
});
const first = '2026-01-01';

describe('rules', () => {
  it('ignore capitals and accents, and the most precise one wins', () => {
    const rules = [rule('cafe'), rule('Café Central'), rule('cafe', 'pay', 'income')];
    expect(matchRule(rules, 'CAFÉ  central 12', 'expense')?.id).toBe('Café Central');
    expect(matchRule(rules, 'Internet café', 'expense')?.categoryId).toBe('cafe');
    expect(matchRule(rules, 'Cafe', 'income')?.categoryId).toBe('pay');
    expect(matchRule(rules, 'Bakery', 'expense')).toBeNull();
    expect(matchRule([rule(' ')], 'Anything', 'expense')).toBeNull();
  });
  it('are suggested only for descriptions that always get the same category', () => {
    const used = (description: string, categoryId: string) => ({
      description,
      categoryId,
      kind: 'expense' as const,
    });
    const entries = [
      used('Lidl 0423 Lisbon', 'food'),
      used('LIDL 17', 'food'),
      used('Lidl', 'food'),
      used('Amazon', 'food'),
      used('Amazon', 'home'),
      used('Amazon', 'food'),
      used('Rare', 'food'),
      used('Rare', 'food'),
      used('Metro', 'travel'),
      used('Metro', 'travel'),
      used('Metro', 'travel'),
      used('Metro', 'travel'),
      used('42', 'x'),
      used('42', 'x'),
      used('42', 'x'),
    ];
    expect(suggestRules(entries, [])).toEqual([
      { match: 'Metro', kind: 'expense', categoryId: 'travel', uses: 4 },
      { match: 'Lidl', kind: 'expense', categoryId: 'food', uses: 3 },
    ]);
    expect(suggestRules(entries, [rule('metro')])).toHaveLength(1);
  });
});

describe('unusual spending', () => {
  const usual = ['01', '02', '03', '04', '05', '06'].flatMap((m) => [
    spent(`2026-${m}-05`, '50'),
    spent(`2026-${m}-20`, '50'),
  ]);
  it('finds a category far over its usual month', () => {
    expect(unusualSpending([...usual, spent('2026-07-10', '149')], first, today).high).toEqual([]);
    const { high } = unusualSpending(
      [...usual, spent('2026-07-10', '100'), spent('2026-07-11', '60')],
      first,
      today,
    );
    expect(high.map((h) => [h.categoryId, h.amount.toFixed(), h.usual.toFixed()])).toEqual([
      ['food', '160', '100'],
    ]);
    // A refund brings it back to normal.
    const back = [
      ...usual,
      spent('2026-07-10', '160'),
      spent('2026-07-12', '60', { kind: 'refund' }),
    ];
    expect(unusualSpending(back, first, today).high).toEqual([]);
  });
  it('finds a single expense far over the usual one, for two weeks', () => {
    const big = spent('2026-07-10', '150');
    expect(unusualSpending([...usual, big], first, today).large.map((l) => l.entry)).toEqual([big]);
    expect(unusualSpending([...usual, big], first, '2026-07-24').large).toEqual([]);
    expect(unusualSpending([...usual, spent('2026-07-10', '149')], first, today).large).toEqual([]);
  });
  it('says nothing about usual amounts without three full months', () => {
    const { high, large } = unusualSpending(
      [...usual, spent('2026-07-10', '900')],
      '2026-04-02',
      today,
    );
    expect([high, large]).toEqual([[], []]);
    expect(fullMonths('2026-04-02', today, 6)).toEqual(['2026-05', '2026-06']);
  });
  it('finds what was probably entered twice', () => {
    const same = { description: 'Taxi' };
    const twice = [
      spent('2026-07-14', '9.50', same),
      spent('2026-07-14', '9.5', { description: 'TAXI' }),
      spent('2026-07-13', '9.50', same),
      spent('2026-07-14', '9.50', { ...same, accountId: 'b' }),
      spent('2026-07-14', '9.60', same),
    ];
    expect(unusualSpending(twice, null, today).duplicates).toEqual([twice[1]]);
  });
});

describe('forecast', () => {
  it('expects income that came once in each of the last three months', () => {
    const pay = (date: string, amount: string, description = 'Salary 06') => ({
      date,
      amount,
      description,
    });
    const entries = [
      pay('2026-04-25', '1000'),
      pay('2026-05-24', '1100'),
      pay('2026-06-25', '1200'),
      pay('2026-05-02', '80', 'Gift'),
      pay('2026-06-02', '80', 'Gift'),
    ];
    const show = (list: ReturnType<typeof recurringIncome>) =>
      list.map((e) => [e.date, e.amount.toFixed()]);
    expect(show(recurringIncome(entries, today, '2026-08-31'))).toEqual([
      ['2026-07-25', '1100'],
      ['2026-08-25', '1100'],
    ]);
    expect(
      show(recurringIncome([...entries, pay('2026-07-14', '1200')], today, '2026-08-31')),
    ).toEqual([['2026-08-25', '1100']]);
    // A few days late is still expected; after a week it is not.
    expect(show(recurringIncome(entries, '2026-07-28', '2026-07-31'))).toEqual([
      ['2026-07-29', '1100'],
    ]);
    const early = [pay('2026-04-02', '5'), pay('2026-05-02', '5'), pay('2026-06-02', '5')];
    expect(recurringIncome(early, today, '2026-07-31')).toEqual([]);
  });
  it('fits the last day of short months', () => {
    const entries = ['2025-11-30', '2025-12-31', '2026-01-31'].map((date) => ({
      date,
      amount: '1',
      description: 'Pay',
    }));
    expect(recurringIncome(entries, '2026-02-10', '2026-02-28').map((e) => e.date)).toEqual([
      '2026-02-28',
    ]);
  });
  it('uses the median month for everyday spending', () => {
    const entries = [
      spent('2026-04-05', '910'),
      spent('2026-05-05', '9000'),
      spent('2026-06-05', '700'),
    ];
    expect(dailySpending(entries, first, today)!.toFixed()).toBe('30');
    expect(dailySpending(entries, '2026-04-02', today)).toBeNull();
  });
  it('adds everything up day by day and finds the lowest point', () => {
    const result = projectBalance(
      '100',
      today,
      '2026-07-18',
      [
        { date: '2026-07-01', amount: '-20' },
        { date: '2026-07-17', amount: '-100' },
        { date: '2026-07-18', amount: '500' },
        { date: '2026-08-01', amount: '-999' },
      ],
      median(['1', '2']),
      'EUR',
    );
    expect(result.points.map((p) => p.balance)).toEqual(['80.00', '78.50', '-23.00', '475.50']);
    expect(result.lowest).toEqual({ date: '2026-07-17', balance: '-23.00' });
    expect(result.end).toBe('475.50');
  });
});

describe('lastOn', () => {
  it('finds the newest item that is not later than the date', () => {
    const items = ['2026-01-01', '2026-01-03', '2026-01-03', '2026-02-01'].map((date, id) => ({
      date,
      id,
    }));
    const on = (date: string) => lastOn(items, date)?.id;
    expect(['2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03', '2027-01-01'].map(on)).toEqual([
      undefined,
      0,
      0,
      2,
      3,
    ]);
    expect(lastOn([], '2026-01-01')).toBeUndefined();
  });
});
