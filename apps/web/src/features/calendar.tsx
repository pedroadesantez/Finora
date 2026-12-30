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

const marks = { urgent: 'bg-danger', normal: 'bg-chart-in', done: 'bg-control/60' };

function Entry({ item }: { item: Item }) {
  return (
    <li>
      <Link to={item.to} className="flex min-h-15 items-center gap-3 py-2.5 active:opacity-60">
        <span aria-hidden className={cx('h-8 w-1 shrink-0 rounded-full', marks[item.tone])} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{item.title}</span>
          <span
            className={cx(
              'block text-[0.8125rem] break-words',
              item.tone === 'urgent' ? 'font-medium text-danger' : 'text-muted',
            )}
          >
            {item.detail}
          </span>
        </span>
      </Link>
    </li>
  );
}

export function CalendarPage() {
  const { workspace, settings } = useWorkspace();
  const { locale, weekStartsOn, timezone } = settings;
  const today = todayIn(timezone);
  const [month, setMonth] = useState(today.slice(0, 7));
  /** A day someone tapped. Without one, the whole month is listed. */
  const [day, setDay] = useState<string | null>(null);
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
  const chosen = day?.startsWith(shown) ? day : null;
  const listed = [...items.keys()].sort().filter((date) => !chosen || date === chosen);
  return (
    <>
      <PageHeader title="Calendar" />
      {nav}
      <div
        aria-busy={query.isPlaceholderData}
        className={cx('mt-3 transition-opacity', query.isPlaceholderData && 'opacity-60')}
      >
        <div className="panel grid grid-cols-7 px-2 py-3 text-center">
          {weeks[0]!.map((date) => (
            <span key={date} aria-hidden className="pb-1.5 text-xs font-medium text-muted">
              {formatDate(date, locale, { weekday: 'narrow' })}
            </span>
          ))}
          {weeks.flat().map((date) => {
            if (!date.startsWith(shown)) return <span key={date} />;
            const found = items.get(date) ?? [];
            const name = formatDate(date, locale, { day: 'numeric', month: 'long' });
            return (
              <button
                key={date}
                type="button"
                disabled={found.length === 0}
                aria-label={`${name}, ${found.length === 1 ? '1 item' : `${found.length} items`}`}
                aria-pressed={date === chosen}
                aria-current={date === today ? 'date' : undefined}
                onClick={() => setDay(date === chosen ? null : date)}
                className="grid h-12 place-items-center content-center gap-1 rounded-xl transition active:scale-92"
              >
                <span
                  className={cx(
                    'grid size-8 place-items-center rounded-full text-sm tabular-nums transition-colors',
                    date === chosen
                      ? 'bg-accent font-semibold text-on-accent'
                      : date === today
                        ? 'bg-accent-soft font-semibold text-ink'
                        : found.length === 0 && 'text-muted',
                  )}
                >
                  {Number(date.slice(8))}
                </span>
                <span className="flex h-1 gap-0.5">
                  {found.slice(0, 3).map((item) => (
                    <span key={item.key} className={cx('size-1 rounded-full', marks[item.tone])} />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
        {chosen && (
          <button
            type="button"
            className="text-link mt-4 px-1 text-sm"
            onClick={() => setDay(null)}
          >
            Show the whole month
          </button>
        )}
        {listed.length === 0 ? (
          <p className="mt-6 px-1 text-muted">Nothing on the calendar this month.</p>
        ) : (
          <ol className="mt-6 space-y-5">
            {listed.map((date) => (
              <li key={date}>
                <h3 className="mb-2 px-1 text-[0.8125rem] font-medium text-muted">
                  {formatDate(date, locale, { weekday: 'long', day: 'numeric', month: 'long' })}
                  {date === today && ' · Today'}
                </h3>
                <ul className="panel rows">
                  {items.get(date)!.map((item) => (
                    <Entry key={item.key} item={item} />
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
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
