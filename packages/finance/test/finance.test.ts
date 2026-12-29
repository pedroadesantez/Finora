import { describe, expect, it } from 'vitest';
import {
  cashFlow,
  createConverter,
  currencyDigits,
  fitsCurrency,
  monthsEnding,
  sum,
  todayIn,
  toMoney,
  totalBalances,
  type FlowGroup,
  type Rate,
} from '../src';

const rate = (fromCurrency: string, toCurrency: string, value: string, date: string): Rate => ({
  fromCurrency,
  toCurrency,
  rate: value,
  date,
});
const group = (
  date: string,
  kind: FlowGroup['kind'],
  amount: string,
  categoryId: string | null = null,
  currency = 'EUR',
): FlowGroup => ({ date, kind, amount, categoryId, currency });

describe('decimals', () => {
  it('adds without floating point drift', () => {
    expect(sum(['0.1', '0.2']).toFixed()).toBe('0.3');
    expect(sum(Array(1000).fill('0.01')).toFixed()).toBe('10');
    expect(toMoney(sum(['999999999999999.99', '0.01']), 'USD')).toBe('1000000000000000.00');
  });
  it('uses each currency’s decimal places and rounds half up', () => {
    expect([currencyDigits('EUR'), currencyDigits('JPY'), currencyDigits('KWD')]).toEqual([
      2, 0, 3,
    ]);
    expect([toMoney('1.005', 'EUR'), toMoney('-1.005', 'EUR')]).toEqual(['1.01', '-1.01']);
    expect([toMoney('2.5', 'JPY'), toMoney('-0.001', 'EUR')]).toEqual(['3', '0.00']);
    expect([
      fitsCurrency('1.5', 'JPY'),
      fitsCurrency('1.50', 'EUR'),
      fitsCurrency('1.555', 'EUR'),
    ]).toEqual([false, true, false]);
  });
});

describe('conversion', () => {
  const convert = createConverter(
    [
      rate('USD', 'EUR', '0.90', '2026-01-10'),
      rate('USD', 'EUR', '0.80', '2026-02-10'),
      rate('EUR', 'GBP', '0.80', '2026-01-01'),
    ],
    'EUR',
  );
  it('uses the latest rate on or before the date', () => {
    expect(convert('100', 'USD', '2026-01-10')?.toFixed()).toBe('90');
    expect(convert('100', 'USD', '2026-02-09')?.toFixed()).toBe('90');
    expect(convert('100', 'USD', '2026-03-01')?.toFixed()).toBe('80');
  });
  it('inverts a rate entered the other way round', () => {
    expect(convert('80', 'GBP', '2026-01-02')?.toFixed()).toBe('100');
  });
  it('returns null instead of guessing', () => {
    expect(convert('100', 'USD', '2026-01-09')).toBeNull();
    expect(convert('100', 'CHF', '2026-03-01')).toBeNull();
  });
  it('needs no rate for the same currency', () => {
    expect(convert('5.55', 'EUR', '1999-01-01')?.toFixed()).toBe('5.55');
  });
  it('prefers a direct rate over an inverted one from the same day', () => {
    const both = createConverter(
      [rate('EUR', 'USD', '2', '2026-01-01'), rate('USD', 'EUR', '0.6', '2026-01-01')],
      'EUR',
    );
    expect(both('10', 'USD', '2026-01-01')?.toFixed()).toBe('6');
  });
});

describe('cash flow', () => {
  const convert = createConverter([rate('USD', 'EUR', '0.5', '2026-02-01')], 'EUR');
  it('leaves out transfers and lets refunds reduce spending', () => {
    const { flows, spendingIn } = cashFlow(
      [
        group('2026-01-05', 'income', '2000'),
        group('2026-01-06', 'expense', '-300', 'food'),
        group('2026-01-07', 'refund', '50', 'food'),
        group('2026-01-08', 'expense', '-100'),
        group('2026-01-09', 'transfer', '-500'),
        group('2026-01-09', 'transfer', '500'),
      ],
      ['2026-01'],
      'EUR',
      convert,
    );
    expect(flows).toEqual([
      { month: '2026-01', income: '2000.00', expenses: '350.00', net: '1650.00' },
    ]);
    expect(spendingIn('2026-01')).toEqual([
      { categoryId: 'food', amount: '250.00' },
      { categoryId: null, amount: '100.00' },
    ]);
  });
  it('converts at the rate of each date and reports what it could not convert', () => {
    const { flows, missing } = cashFlow(
      [
        group('2026-02-02', 'income', '10', null, 'USD'),
        group('2026-01-02', 'income', '10', null, 'USD'),
      ],
      ['2026-01', '2026-02'],
      'EUR',
      convert,
    );
    expect(flows.map((f) => f.income)).toEqual(['0.00', '5.00']);
    expect(missing).toEqual(['USD']);
  });
  it('shows a net that matches the rounded figures', () => {
    const third = createConverter([rate('USD', 'EUR', '0.333', '2026-01-01')], 'EUR');
    const [flow] = cashFlow(
      [
        group('2026-01-02', 'income', '1.35', null, 'USD'),
        group('2026-01-02', 'expense', '-0.35', null, 'USD'),
      ],
      ['2026-01'],
      'EUR',
      third,
    ).flows;
    expect(flow).toEqual({ month: '2026-01', income: '0.45', expenses: '0.12', net: '0.33' });
  });
  it('allows negative spending when refunds exceed purchases', () => {
    const { flows } = cashFlow(
      [group('2026-01-02', 'refund', '20', 'food')],
      ['2026-01'],
      'EUR',
      convert,
    );
    expect(flows[0]).toMatchObject({ expenses: '-20.00', net: '20.00' });
  });
});

describe('balances', () => {
  it('keeps money held and money owed apart and reports missing rates', () => {
    const convert = createConverter([rate('USD', 'EUR', '0.5', '2026-01-01')], 'EUR');
    const accounts = [
      { currency: 'EUR', balance: '100', class: 'asset' as const },
      { currency: 'USD', balance: '-10', class: 'asset' as const },
      { currency: 'EUR', balance: '-40', class: 'liability' as const },
      { currency: 'CHF', balance: '7', class: 'asset' as const },
      { currency: 'SEK', balance: '0', class: 'asset' as const },
    ];
    expect(totalBalances(accounts, '2026-01-02', 'EUR', convert)).toEqual({
      held: '95.00',
      owed: '40.00',
      missing: ['CHF'],
    });
  });
});

describe('dates', () => {
  it('lists months across a year boundary', () => {
    expect(monthsEnding('2026-02', 4)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  });
  it('knows that today depends on the time zone', () => {
    const now = new Date('2026-01-01T03:00:00Z');
    expect(todayIn('America/New_York', now)).toBe('2025-12-31');
    expect(todayIn('Asia/Tokyo', now)).toBe('2026-01-01');
  });
});
