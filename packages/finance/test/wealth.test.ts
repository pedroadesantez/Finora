import { describe, expect, it } from 'vitest';
import {
  assetValue,
  cashFlow,
  createConverter,
  followInvestment,
  loanOwed,
  monthlyInterest,
  netWorth,
  payoff,
  type InvestmentEvent,
} from '../src';

const text = (events: InvestmentEvent[], until?: string) => {
  const r = followInvestment(events, until);
  return (
    r &&
    Object.fromEntries(
      (['quantity', 'cost', 'realized', 'dividends', 'value', 'unrealized'] as const).map((k) => [
        k,
        r[k].toFixed(2),
      ]),
    )
  );
};
const buy = (date: string, quantity: string, amount: string, fees = '0'): InvestmentEvent => ({
  kind: 'buy',
  date,
  quantity,
  amount,
  fees,
});
const sell = (date: string, quantity: string, amount: string, fees = '0'): InvestmentEvent => ({
  kind: 'sell',
  date,
  quantity,
  amount,
  fees,
});

describe('investments', () => {
  it('uses the average cost, with fees', () => {
    const events = [
      buy('2026-01-01', '10', '100', '2'),
      buy('2026-02-01', '10', '200', '2'),
      sell('2026-03-01', '5', '125', '1'),
    ];
    // 304 / 20 = 15.20 a unit; 5 sold cost 76, and bring 124.
    expect(text(events)).toEqual({
      quantity: '15.00',
      cost: '228.00',
      realized: '48.00',
      dividends: '0.00',
      value: '375.00',
      unrealized: '147.00',
    });
  });
  it('leaves no cost behind when everything is sold', () => {
    const events = [
      buy('2026-01-01', '3', '100'),
      sell('2026-01-02', '1', '40'),
      sell('2026-01-03', '2', '70'),
    ];
    expect(text(events)).toMatchObject({
      quantity: '0.00',
      cost: '0.00',
      realized: '10.00',
      value: '0.00',
      unrealized: '0.00',
    });
  });
  it('refuses to sell units that were not held at that moment', () => {
    expect(
      followInvestment([buy('2026-02-01', '5', '50'), sell('2026-01-01', '1', '10')]),
    ).toBeNull();
    expect(
      followInvestment([sell('2026-02-01', '1', '10'), buy('2026-02-01', '1', '10')]),
    ).not.toBeNull();
  });
  it('values units at the latest price on or before the date', () => {
    const events = [
      buy('2026-01-10', '10', '100'),
      { kind: 'price', date: '2026-02-10', amount: '12' },
      { kind: 'price', date: '2026-01-10', amount: '9' },
    ] as InvestmentEvent[];
    expect(['2026-01-09', '2026-01-10', '2026-02-28'].map((d) => text(events, d)!.value)).toEqual([
      '0.00',
      '90.00',
      '120.00',
    ]);
  });
  it('keeps the value the same through a split', () => {
    const events = [
      buy('2026-01-01', '10', '100'),
      { kind: 'split', date: '2026-02-01', quantity: '30' },
    ] as InvestmentEvent[];
    expect(text(events)).toMatchObject({ quantity: '40.00', cost: '100.00', value: '100.00' });
    expect(followInvestment([{ kind: 'split', date: '2026-02-01', quantity: '30' }])).toBeNull();
  });
  it('counts dividends after tax, apart from gains', () => {
    const events = [
      buy('2026-01-01', '1', '10'),
      { kind: 'dividend', date: '2026-02-01', amount: '5', fees: '1.4' },
    ] as InvestmentEvent[];
    expect(text(events)).toMatchObject({ dividends: '3.60', realized: '0.00', unrealized: '0.00' });
  });
});

it('values an asset between purchase and sale', () => {
  const asset = { cost: '100', acquiredOn: '2026-01-10', soldOn: '2026-06-01' };
  const values = [
    { date: '2026-03-01', value: '80' },
    { date: '2026-02-01', value: '90' },
  ];
  expect(
    ['2026-01-09', '2026-01-10', '2026-02-05', '2026-05-31', '2026-06-01'].map((d) =>
      assetValue(asset, values, d),
    ),
  ).toEqual(['0', '100', '90', '80', '0']);
});

describe('loans', () => {
  const loan = { opening: '1000', startsOn: '2026-01-01' };
  it('follows what is owed', () => {
    const changes = [
      { date: '2026-02-01', principal: '-400' },
      { date: '2026-03-01', principal: '-600' },
    ];
    expect(
      ['2025-12-31', '2026-01-01', '2026-02-01', '2026-03-01'].map((d) =>
        loanOwed(loan, changes, d)!.toFixed(),
      ),
    ).toEqual(['0', '1000', '600', '0']);
    expect(
      loanOwed(loan, [
        { date: '2026-02-01', principal: '-1200' },
        { date: '2026-03-01', principal: '500' },
      ]),
    ).toBeNull();
  });
  it('projects the end of a loan', () => {
    expect(monthlyInterest('1200', '10', 'EUR')).toBe('10.00');
    expect(payoff('300', '0', '100', 'EUR')).toEqual({ months: 3, interest: '0.00' });
    // 1000 at 12%: 10.00, 5.05 and 0.05 of interest.
    expect(payoff('1000', '12', '505', 'EUR')).toEqual({ months: 3, interest: '15.10' });
    expect(payoff('1000', '12', '10', 'EUR')).toBeNull();
    expect(payoff('0', '5', '10', 'EUR')).toEqual({ months: 0, interest: '0.00' });
  });
});

describe('net worth', () => {
  it('keeps groups apart and reports missing rates', () => {
    const convert = createConverter(
      [{ fromCurrency: 'USD', toCurrency: 'EUR', rate: '0.5', date: '2026-01-01' }],
      'EUR',
    );
    const items = [
      { group: 'cash', currency: 'EUR', amount: '100' },
      { group: 'investments', currency: 'USD', amount: '50' },
      { group: 'assets', currency: 'GBP', amount: '9' },
      { group: 'cards', currency: 'EUR', amount: '20' },
      { group: 'loans', currency: 'EUR', amount: '200' },
    ] as const;
    expect(netWorth([...items], '2026-01-01', 'EUR', convert)).toEqual({
      cash: '100.00',
      investments: '25.00',
      assets: '0.00',
      receivables: '0.00',
      payables: '0.00',
      cards: '20.00',
      loans: '200.00',
      owned: '125.00',
      owed: '220.00',
      net: '-95.00',
      missing: ['GBP'],
    });
  });
  it('leaves capital out of income and spending', () => {
    const group = { date: '2026-01-05', currency: 'EUR', categoryId: null };
    const { flows, spendingIn } = cashFlow(
      [
        { ...group, kind: 'capital', amount: '-500' },
        { ...group, kind: 'capital', amount: '900' },
        { ...group, kind: 'expense', amount: '-5' },
      ],
      ['2026-01'],
      'EUR',
      createConverter([], 'EUR'),
    );
    expect(flows[0]).toMatchObject({ income: '0.00', expenses: '5.00' });
    expect(spendingIn('2026-01')).toHaveLength(1);
  });
});
