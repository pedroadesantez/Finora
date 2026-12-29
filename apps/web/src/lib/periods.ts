import { addMonths, firstDay, lastDay, monthsEnding } from '@finora/finance';

export const PERIODS = {
  month: 'This month',
  lastMonth: 'Last month',
  quarter: 'This quarter',
  lastQuarter: 'Last quarter',
  year: 'This year',
  lastYear: 'Last year',
};
export type Period = keyof typeof PERIODS;
/** First and last day of a period, for the calendar month (YYYY-MM) that today is in. */
export function periodDates(period: Period, month: string) {
  const year = month.slice(0, 4);
  const index = Number(month.slice(5)) - 1;
  const back = (months: number) => monthsEnding(month, months + 1)[0]!;
  const quarter = (start: string) => ({
    from: firstDay(start),
    to: lastDay(addMonths(firstDay(start), 2).slice(0, 7)),
  });
  switch (period) {
    case 'month':
      return { from: firstDay(month), to: lastDay(month) };
    case 'lastMonth':
      return { from: firstDay(back(1)), to: lastDay(back(1)) };
    case 'quarter':
      return quarter(back(index % 3));
    case 'lastQuarter':
      return quarter(back((index % 3) + 3));
    case 'lastYear':
      return { from: `${Number(year) - 1}-01-01`, to: `${Number(year) - 1}-12-31` };
    case 'year':
      return { from: `${year}-01-01`, to: `${year}-12-31` };
  }
}
