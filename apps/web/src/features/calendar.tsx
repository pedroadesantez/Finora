import {
  addDays,
  firstDay,
  isZero,
  lastDay,
  monthsEnding,
  nextMonth,
  todayIn,
} from '@finora/finance';
import type { Calendar } from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { LoadError, Loading, MonthNav, PageHeader } from '../components/ui';
import { formatDate, formatMoney, formatMonth } from '../lib/money';
import { calendarQuery, useWorkspace } from '../lib/records';
import { cx } from '../lib/util';

interface Item {
  key: string;
  to: string;
  title: string;
  detail: string;
  tone: 'normal' | 'urgent' | 'done';
}
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const billStatus = { due: 'due', overdue: 'overdue', paid: 'paid', skipped: 'skipped' };

/** Everything on the calendar, grouped by day. */
function itemsByDay(data: Calendar, locale: string) {
  const days = new Map<string, Item[]>();
  const add = (date: string, item: Item) => days.set(date, [...(days.get(date) ?? []), item]);
  for (const bill of data.bills) {
    add(bill.date, {
      key: `${bill.billId}-${bill.date}`,
      to: '/bills',
      title: bill.name,
      detail: `${formatMoney(bill.amount, bill.currency, locale)}, ${billStatus[bill.status]}`,
      tone: bill.status === 'overdue' ? 'urgent' : bill.status === 'due' ? 'normal' : 'done',
    });
  }
  for (const invoice of data.invoices) {
    const amount = formatMoney(invoice.amount, invoice.currency, locale);
    add(invoice.date, {
      key: invoice.invoiceId,
      to: `/${invoice.direction === 'sale' ? 'invoices' : 'purchases'}/${invoice.invoiceId}`,
      title: invoice.name,
      detail: `${amount} ${invoice.direction === 'sale' ? 'to receive' : 'to pay'}${invoice.overdue ? ', overdue' : ''}`,
      tone: invoice.overdue ? 'urgent' : 'normal',
    });
  }
  for (const goal of data.goals) {
    add(goal.date, {
      key: goal.goalId,
      to: '/goals',
      title: goal.name,
      detail: 'Goal date',
      tone: 'normal',
    });
  }
  for (const entry of data.pending) {
    add(entry.date, {
      key: entry.transactionId,
      to: '/transactions?status=pending',
      title: entry.description,
      detail: `${formatMoney(entry.amount, entry.currency, locale, true)}, pending`,
      tone: 'normal',
    });
  }
  for (const day of data.days) {
    const parts = [
      !isZero(day.income) && `${formatMoney(day.income, data.currency, locale)} in`,
      !isZero(day.expenses) && `${formatMoney(day.expenses, data.currency, locale)} out`,
    ].filter(Boolean);
    if (parts.length > 0) {
      add(day.date, {
        key: 'totals',
        to: `/transactions?from=${day.date}&to=${day.date}`,
        title: 'Transactions',
        detail: parts.join(', '),
        tone: 'done',
      });
    }
  }
  return days;
}

function Entry({ item }: { item: Item }) {
  return (
    <Link
      to={item.to}
      className={cx(
        'block rounded-md px-2 py-1.5 text-sm leading-snug hover:underline',
        item.tone === 'urgent'
          ? 'bg-danger-soft'
          : item.tone === 'normal'
            ? 'bg-accent-soft'
            : 'bg-sunken',
      )}
    >
      <span className="block truncate font-medium">{item.title}</span>
      <span className="block break-words">{item.detail}</span>
    </Link>
  );
}

export function CalendarPage() {
  const { workspace, settings } = useWorkspace();
  const { locale, weekStartsOn, timezone } = settings;
  const today = todayIn(timezone);
  const [month, setMonth] = useState(today.slice(0, 7));
  const query = useQuery(calendarQuery(workspace.id, month));
  const nav = (
    <MonthNav
      title={formatMonth(month, locale)}
      previous={month > '1970-01' ? () => setMonth(monthsEnding(month, 2)[0]!) : undefined}
      next={month < '2099-12' ? () => setMonth(nextMonth(month)) : undefined}
    />
  );
  if (!query.data) {
    return (
      <>
        <PageHeader title="Calendar" />
        {nav}
        {query.isError ? (
          <LoadError error={query.error} retry={query.refetch} />
        ) : (
          <Loading label="Loading calendar" />
        )}
      </>
    );
  }
  const items = itemsByDay(query.data, locale);
  const shown = query.data.month;
  const first = firstDay(shown);
  const start = addDays(first, -((weekday(first) - weekStartsOn + 7) % 7));
  const weeks: string[][] = [];
  for (let date = start; date <= lastDay(shown); date = addDays(date, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(date, i)));
  }
  const busy = [...items.keys()].sort();
  return (
    <>
      <PageHeader title="Calendar" />
      {nav}
      <div
        aria-busy={query.isPlaceholderData}
        className={cx('mt-5', query.isPlaceholderData && 'opacity-60')}
      >
        <table className="hidden w-full table-fixed border-collapse lg:table">
          <caption className="sr-only">{formatMonth(shown, locale)}</caption>
          <thead>
            <tr>
              {weeks[0]!.map((date) => (
                <th
                  key={date}
                  scope="col"
                  className="pb-2 text-left text-sm font-medium text-muted"
                >
                  {formatDate(date, locale, { weekday: 'short' })}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => (
              <tr key={week[0]}>
                {week.map((date) => {
                  const inside = date.startsWith(shown);
                  return (
                    <td
                      key={date}
                      className={cx(
                        'h-28 border border-line p-1.5 align-top',
                        !inside && 'bg-sunken',
                      )}
                    >
                      {inside && (
                        <>
                          <span
                            aria-current={date === today ? 'date' : undefined}
                            className={cx(
                              'mb-1 inline-grid size-7 place-items-center rounded-full text-sm tabular-nums',
                              date === today && 'bg-accent font-semibold text-on-accent',
                            )}
                          >
                            {Number(date.slice(8))}
                          </span>
                          <div className="space-y-1">
                            {items.get(date)?.map((item) => (
                              <Entry key={item.key} item={item} />
                            ))}
                          </div>
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="lg:hidden">
          {busy.length === 0 ? (
            <p className="py-6 text-muted">Nothing on the calendar this month.</p>
          ) : (
            <ol className="divide-y divide-line">
              {busy.map((date) => (
                <li key={date} className="py-4">
                  <h3 className="mb-2 font-semibold">
                    {formatDate(date, locale, { weekday: 'long', day: 'numeric', month: 'long' })}
                    {date === today && <span className="font-normal text-muted"> · Today</span>}
                  </h3>
                  <div className="space-y-1.5">
                    {items.get(date)!.map((item) => (
                      <Entry key={item.key} item={item} />
                    ))}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
        {query.data.missingRates.length > 0 && (
          <p className="mt-4 text-muted">
            Daily totals leave out {new Intl.ListFormat('en').format(query.data.missingRates)},
            because no exchange rate covers those dates.
          </p>
        )}
      </div>
    </>
  );
}
