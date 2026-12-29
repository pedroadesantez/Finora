import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  budgetProgress,
  createConverter,
  goalProgress,
  lastDay,
  monthlyCost,
  nextMonth,
  nextOpenDate,
  openDates,
  type Schedule,
} from '../src';

const schedule = (change: Partial<Schedule>): Schedule => ({
  firstDue: '2026-01-31',
  unit: 'month',
  every: 1,
  endsOn: null,
  ...change,
});
const none = new Set<string>();

describe('dates', () => {
  it('handles month ends, leap years and year ends', () => {
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2026-12-31', 2)).toBe('2027-02-28');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect([lastDay('2028-02'), lastDay('2026-12'), nextMonth('2026-12')]).toEqual([
      '2028-02-29',
      '2026-12-31',
      '2027-01',
    ]);
  });
});

describe('schedules', () => {
  it('returns to the 31st after a short month', () => {
    expect(openDates(schedule({}), none, '2026-05-31')).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
    ]);
  });
  it.each([
    ['week', 2, ['2026-01-31', '2026-02-14', '2026-02-28']],
    ['month', 3, ['2026-01-31']],
    ['once', 1, ['2026-01-31']],
  ] as const)('repeats every %s x%i', (unit, every, expected) => {
    expect(openDates(schedule({ unit, every }), none, '2026-03-01')).toEqual(expected);
  });
  it('repeats a leap day every year', () => {
    expect(
      openDates(schedule({ firstDue: '2024-02-29', unit: 'year' }), none, '2028-12-31'),
    ).toEqual(['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']);
  });
  it('leaves out handled dates and stops at the end date', () => {
    const handled = new Set(['2026-01-31', '2026-03-31']);
    expect(openDates(schedule({ endsOn: '2026-04-29' }), handled, '2030-01-01')).toEqual([
      '2026-02-28',
    ]);
    expect(nextOpenDate(schedule({}), handled)).toBe('2026-02-28');
    expect(nextOpenDate(schedule({ unit: 'once' }), handled)).toBeNull();
    expect(nextOpenDate(schedule({ endsOn: '2026-01-31' }), handled)).toBeNull();
  });
});

describe('costs, budgets and goals', () => {
  it('averages repeating payments per month', () => {
    const convert = createConverter([], 'EUR');
    const item = (
      amount: string,
      unit: 'once' | 'week' | 'month' | 'year',
      every = 1,
      currency = 'EUR',
    ) => ({ amount, unit, every, currency });
    expect(
      monthlyCost(
        [
          item('120', 'year'),
          item('30', 'month', 3),
          item('3', 'week'),
          item('99', 'once'),
          item('5', 'month', 1, 'USD'),
        ],
        '2026-01-01',
        'EUR',
        convert,
      ),
    ).toEqual({ amount: '33.00', missing: ['USD'] });
  });
  it('shows overspending as a negative remainder', () => {
    expect(budgetProgress('100', '40', 'EUR')).toEqual({ remaining: '60.00', used: 0.4 });
    expect(budgetProgress('100', '125.5', 'EUR')).toMatchObject({ remaining: '-25.50' });
  });
  it('plans a goal so that rounding never falls short', () => {
    const goal = { target: '1000', saved: '0', currency: 'EUR', targetDate: '2026-04-10' };
    expect(goalProgress(goal, '2026-01-10')).toMatchObject({
      monthly: '333.34',
      remaining: '1000.00',
      progress: 0,
      reached: false,
    });
    expect(goalProgress({ ...goal, targetDate: '2026-04-11' }, '2026-01-10').monthly).toBe(
      '250.00',
    );
    expect(goalProgress({ ...goal, targetDate: '2026-01-11' }, '2026-01-10').monthly).toBe(
      '1000.00',
    );
    expect(goalProgress(goal, '2026-04-10').monthly).toBeNull();
    expect(goalProgress({ ...goal, saved: '1200' }, '2026-01-10')).toMatchObject({
      reached: true,
      remaining: '0.00',
      monthly: null,
    });
  });
});
