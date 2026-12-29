import { describe, expect, it } from 'vitest';
import {
  buckets,
  cashStatement,
  categoryTotals,
  createConverter,
  investmentIncome,
  monthsBetween,
  previousPeriod,
  type FlowGroup,
} from '../src';

const rate = (from: string, value: string, date = '2026-01-01') => ({
  fromCurrency: from,
  toCurrency: 'EUR',
  rate: value,
  date,
});

describe('periods', () => {
  it('compares whole months with whole months, and other periods by days', () => {
    expect(previousPeriod('2026-03-01', '2026-03-31')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
    expect(previousPeriod('2028-01-01', '2028-12-31')).toEqual({
      from: '2027-01-01',
      to: '2027-12-31',
    });
    expect(previousPeriod('2026-03-10', '2026-03-12')).toEqual({
      from: '2026-03-07',
      to: '2026-03-09',
    });
  });
  it('compares an unfinished period with the same days of the one before', () => {
    expect(previousPeriod('2026-03-01', '2026-03-31', '2026-03-10')).toEqual({
      from: '2026-02-01',
      to: '2026-02-10',
    });
    // The end of March has no counterpart in February.
    expect(previousPeriod('2026-03-01', '2026-03-31', '2026-03-30').to).toBe('2026-02-28');
    expect(previousPeriod('2026-03-10', '2026-03-19', '2026-03-12')).toEqual({
      from: '2026-02-28',
      to: '2026-03-02',
    });
  });
  it('divides a period into months, or years when it is long', () => {
    expect(monthsBetween('2025-11-30', '2026-01-01')).toEqual(['2025-11', '2025-12', '2026-01']);
    expect(buckets('2026-01-15', '2026-02-10')).toEqual([
      { label: '2026-01', from: '2026-01-15', to: '2026-01-31' },
      { label: '2026-02', from: '2026-02-01', to: '2026-02-10' },
    ]);
    expect(buckets('2024-01-01', '2025-12-31')).toHaveLength(24);
    expect(buckets('2023-12-31', '2025-12-30')).toEqual([
      { label: '2023', from: '2023-12-31', to: '2023-12-31' },
      { label: '2024', from: '2024-01-01', to: '2024-12-31' },
      { label: '2025', from: '2025-01-01', to: '2025-12-30' },
    ]);
  });
});

it('adds up categories, with refunds taken off and nothing but income and spending', () => {
  const group = (
    kind: FlowGroup['kind'],
    amount: string,
    categoryId: string | null,
    currency = 'EUR',
  ) => ({
    date: '2026-01-05',
    kind,
    amount,
    categoryId,
    currency,
  });
  const result = categoryTotals(
    [
      group('income', '100', 'pay'),
      group('expense', '-30.10', 'food'),
      group('refund', '10', 'food'),
      group('expense', '-5', null),
      group('transfer', '-50', null),
      group('capital', '-70', null),
      group('withdrawal', '-9', null),
      group('expense', '-1', 'food', 'USD'),
    ],
    'EUR',
    createConverter([], 'EUR'),
  );
  expect(result.totals).toEqual({ income: '100.00', expenses: '25.10', net: '74.90' });
  expect([...result.expenses]).toEqual([
    ['food', '20.10'],
    [null, '5.00'],
  ]);
  expect(result.missing).toEqual(['USD']);
});

describe('cash statement', () => {
  const periods = buckets('2026-02-01', '2026-03-31');
  const account = (amount: string, currency = 'EUR', date = '2026-01-01') => ({
    amount,
    currency,
    date,
  });

  it('explains every cent between start and end', () => {
    const result = cashStatement(
      [account('100'), account('-20'), account('7', 'EUR', '2026-03-05')],
      [
        { date: '2026-01-20', currency: 'EUR', line: 'income', amount: '50' },
        { date: '2026-02-10', currency: 'EUR', line: 'income', amount: '10.10' },
        { date: '2026-03-10', currency: 'EUR', line: 'expenses', amount: '-3' },
        { date: '2026-03-11', currency: 'EUR', line: 'investments', amount: '-40' },
        { date: '2026-04-01', currency: 'EUR', line: 'income', amount: '999' },
      ],
      periods,
      'EUR',
      createConverter([], 'EUR'),
    );
    expect(result).toMatchObject({
      start: '130.00',
      opened: '7.00',
      exchange: '0.00',
      end: '104.10',
    });
    expect(result.lines).toMatchObject({
      income: '10.10',
      expenses: '-3.00',
      investments: '-40.00',
    });
    expect(result.points).toEqual([
      { label: '2026-02', balance: '140.10', change: '10.10' },
      { label: '2026-03', balance: '104.10', change: '-36.00' },
    ]);
  });

  it('shows what exchange rates did on their own line', () => {
    const result = cashStatement(
      [account('100', 'USD')],
      [{ date: '2026-02-10', currency: 'USD', line: 'income', amount: '10' }],
      periods,
      'EUR',
      createConverter([rate('USD', '0.9'), rate('USD', '0.8', '2026-03-01')], 'EUR'),
    );
    // 90 + 9 came in; 110 dollars are worth 88 at the end.
    expect(result).toMatchObject({ start: '90.00', end: '88.00', exchange: '-11.00' });
    expect(result.lines.income).toBe('9.00');
  });

  it('leaves a currency out everywhere when it lacks a rate on any day', () => {
    const result = cashStatement(
      [account('100'), account('100', 'USD')],
      [{ date: '2026-03-10', currency: 'USD', line: 'income', amount: '10' }],
      periods,
      'EUR',
      // Known only from March, so the start cannot be valued.
      createConverter([rate('USD', '0.9', '2026-03-01')], 'EUR'),
    );
    expect(result).toMatchObject({
      start: '100.00',
      end: '100.00',
      exchange: '0.00',
      missing: ['USD'],
    });
    expect(result.lines.income).toBe('0.00');
  });
});

it('finds gains and dividends of a period, day by day', () => {
  const events = [
    { date: '2025-01-01', kind: 'buy' as const, quantity: '10', amount: '100' },
    { date: '2025-06-01', kind: 'sell' as const, quantity: '2', amount: '30' },
    { date: '2026-02-01', kind: 'sell' as const, quantity: '4', amount: '60', fees: '1' },
    { date: '2026-02-01', kind: 'dividend' as const, amount: '5', fees: '0.5' },
    { date: '2026-03-01', kind: 'sell' as const, quantity: '4', amount: '30' },
  ];
  const days = investmentIncome(events, '2026-01-01', '2026-12-31').map((d) => [
    d.date,
    d.gain.toFixed(2),
    d.dividends.toFixed(2),
  ]);
  expect(days).toEqual([
    ['2026-02-01', '19.00', '4.50'],
    ['2026-03-01', '-10.00', '0.00'],
  ]);
});
