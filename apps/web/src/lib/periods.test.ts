import { expect, it } from 'vitest';
import { periodDates } from './periods';

it('finds the first and last day of a period, also across a new year', () => {
  expect(periodDates('month', '2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  expect(periodDates('lastMonth', '2026-01')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
  for (const month of ['2026-10', '2026-11', '2026-12'])
    expect(periodDates('quarter', month)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
  expect(periodDates('lastQuarter', '2026-03')).toEqual({ from: '2025-10-01', to: '2025-12-31' });
  expect(periodDates('lastQuarter', '2026-06')).toEqual({ from: '2026-01-01', to: '2026-03-31' });
  expect(periodDates('year', '2026-06')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  expect(periodDates('lastYear', '2026-06')).toEqual({ from: '2025-01-01', to: '2025-12-31' });
});
