import { addMonths, isZero, lastDay, negate, ratio, sum, todayIn, toMoney } from '@finora/finance';
import type { Habits } from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { BigMoney, GroupTitle, LoadError, Loading, MonthNav } from '../components/ui';
import { formatMoney, formatMonth } from '../lib/money';
import { habitsQuery, useWorkspace } from '../lib/records';
import { cx } from '../lib/util';
import { MissingRates } from './wealth-parts';

export const verdictTitles: Record<Habits['verdict'], string> = {
  empty: 'Nothing recorded this month',
  no_income: 'No income recorded yet',
  overspent: 'You are spending more than you receive',
  extras_high: 'Too much is going to extras',
  little_left: 'Almost everything gets used up',
  steady: 'You are doing fine, with room to keep more',
  investing: 'You are investing in your future',
  wise: 'You are using your money wisely',
};
const reasons: Record<Habits['verdict'], string> = {
  empty: 'Add what you spend and receive, and Finora tells you how you are doing.',
  no_income: 'Finora compares your spending with what you receive, so add that as well.',
  overspent: 'The difference comes out of your savings, or becomes debt.',
  extras_high: 'More than 30% of your income went to things you could do without.',
  little_left: 'Less than 10% of your income is left for a bad month.',
  steady: 'You keep part of your income. The usual aim is 20%.',
  investing: 'At least 20% of your income goes to investments, debts or your future.',
  wise: 'Extras stay within 30% of your income, and you keep at least 20%.',
};

function Suggestion({
  item,
  money,
  month,
}: {
  item: Habits['suggestions'][number];
  money: (amount: string) => string;
  month: string;
}) {
  const { type, name } = item;
  const amount = <strong>{money(item.amount)}</strong>;
  const compare = item.compare && money(item.compare);
  const range = `from=${month}-01&to=${lastDay(month)}`;
  const [title, text]: [string, ReactNode] = {
    record_income: (): [string, ReactNode] => [
      'Add what you received',
      <>You spent {amount}. Without your income, nobody can say whether that is much.</>,
    ],
    sort: (): [string, ReactNode] => [
      'Say what your spending is for',
      <>
        {amount} of {compare} is neither essential nor extra yet.{' '}
        <Link to={`/transactions?categoryId=none&${range}`} className="text-link">
          Add categories
        </Link>{' '}
        or{' '}
        <Link to="/settings/categories" className="text-link">
          sort them
        </Link>
        .
      </>,
    ],
    close_gap: (): [string, ReactNode] => [
      'Stop the gap first',
      <>Spend {amount} less a month, and you no longer live on savings or debt.</>,
    ],
    cut_extras: (): [string, ReactNode] => [
      'Set a limit for extras',
      <>
        They were {amount} over the usual limit of {compare}.{' '}
        <Link to="/budgets" className="text-link">
          Set a budget
        </Link>
      </>,
    ],
    trim: (): [string, ReactNode] => [
      `Start with ${name}`,
      <>
        It is your largest extra. A quarter less saves {amount} a month, or {compare} a year.
      </>,
    ],
    check_essentials: (): [string, ReactNode] => [
      'Look at your fixed costs',
      <>
        Essentials took {amount}. Half of your income would be {compare}.
        {name && ` The largest is ${name}: ask for a better price or compare providers.`}
      </>,
    ],
    save_first: (): [string, ReactNode] => [
      'Set money aside first',
      <>
        Keep {amount} more to reach 20%, which is {compare}. It works best on the day you are paid.{' '}
        <Link to="/goals" className="text-link">
          Set a goal
        </Link>
      </>,
    ],
    cushion: (): [string, ReactNode] => [
      'Build a cushion before you invest',
      <>
        You have {amount}. Three months like this one cost {compare}, and that much is good to have
        at hand.
      </>,
    ],
    invest: (): [string, ReactNode] => [
      'Put what is left to work',
      <>
        {amount} is just sitting there, and you have three months of spending at hand. You could
        invest it or pay off a loan early. Only invest what you will not need for some years.
      </>,
    ],
  }[type]();
  return (
    <li className="py-4">
      <p className="font-medium">{title}</p>
      <p className="mt-0.5 text-[0.9375rem] text-muted [&_strong]:text-ink">{text}</p>
    </li>
  );
}

function Parts({ data, money }: { data: Habits; money: (amount: string) => string }) {
  const left = toMoney(sum([data.kept, negate(data.forward)]), data.currency);
  const parts = [
    { label: 'Essentials', amount: data.needs, fill: 'bg-chart-in' },
    { label: 'Extras', amount: data.wants, fill: 'bg-chart-out' },
    { label: 'Not sorted yet', amount: data.unsorted, fill: 'bg-control' },
    { label: 'Invested, repaid or for the future', amount: data.forward, fill: 'bg-accent' },
    { label: 'Left over', amount: left, fill: 'bg-sunken' },
  ].filter((part) => !isZero(part.amount));
  // Spending above the income would otherwise run out of the bar.
  const whole = sum(parts.filter((p) => !p.amount.startsWith('-')).map((p) => p.amount)).toFixed();
  return (
    <div className="panel py-5">
      <div aria-hidden className="mb-4 flex h-3 gap-0.5 overflow-hidden rounded-full">
        {parts
          .filter((part) => !part.amount.startsWith('-'))
          .map((part) => (
            <span
              key={part.label}
              className={part.fill}
              style={{ width: `${ratio(part.amount, whole) * 100}%` }}
            />
          ))}
      </div>
      <dl className="space-y-3">
        {parts.map((part) => (
          <div key={part.label} className="flex items-baseline gap-3">
            <dt className="flex min-w-0 flex-1 items-baseline gap-2.5">
              <span
                aria-hidden
                className={cx(
                  'size-2.5 shrink-0 rounded-full',
                  part.fill,
                  part.fill === 'bg-sunken' && 'ring-1 ring-control',
                )}
              />
              {part.label}
            </dt>
            <dd
              className={cx(
                'text-right font-medium whitespace-nowrap tabular-nums',
                part.amount.startsWith('-') && 'text-danger',
              )}
            >
              {money(part.amount)}
              {!isZero(data.income) && (
                <span className="block text-[0.8125rem] font-normal text-muted">
                  {Math.round(ratio(part.amount, data.income) * 100)}% of income
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function People({
  title,
  items,
  money,
  month,
}: {
  title: string;
  items: Habits['paidTo'];
  money: (amount: string) => string;
  month: string;
}) {
  if (items.length === 0) return null;
  return (
    <section>
      <GroupTitle title={title} />
      <ul className="panel rows">
        {items.map(({ name, amount }) => (
          <li key={name}>
            <Link
              to={`/transactions?search=${encodeURIComponent(name)}&from=${month}-01&to=${lastDay(month)}`}
              className="flex min-h-13 items-center justify-between gap-3 py-2 active:opacity-60"
            >
              <span className="min-w-0 truncate font-medium">{name}</span>
              <span className="tabular-nums">{money(amount)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Whether a month's money was used well, why, and what to do about it. */
export function HabitsPart() {
  const { workspace, settings } = useWorkspace();
  const { locale } = settings;
  const current = todayIn(settings.timezone).slice(0, 7);
  const [month, setMonth] = useState(current);
  const query = useQuery(habitsQuery(workspace.id, month));
  const { data } = query;
  const move = (by: number) => setMonth(addMonths(`${month}-01`, by).slice(0, 7));
  const money = (amount: string) => formatMoney(amount, data!.currency, locale);
  return (
    <div className="space-y-3">
      <MonthNav
        title={formatMonth(month, locale)}
        previous={() => move(-1)}
        next={month < current ? () => move(1) : undefined}
      />
      {query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : !data ? (
        <Loading label="Looking at your month" />
      ) : (
        <div
          aria-busy={query.isPlaceholderData}
          className={cx('space-y-3', query.isPlaceholderData && 'opacity-60')}
        >
          <MissingRates currencies={data.missingRates} />
          <section
            aria-label="How you use your money"
            className="rounded-3xl bg-brand p-5 text-on-brand"
          >
            <h2 className="text-xl">{verdictTitles[data.verdict]}</h2>
            <p className="mt-1.5 text-[0.9375rem] text-on-brand/80">{reasons[data.verdict]}</p>
            {data.verdict !== 'empty' && data.verdict !== 'no_income' && (
              <p className="mt-5">
                <span className="block text-sm text-on-brand/75">
                  {data.kept.startsWith('-') ? 'Spent above your income' : 'Kept'}
                  {!data.finished && ' so far'}
                </span>
                <BigMoney
                  amount={data.kept.replace('-', '')}
                  currency={data.currency}
                  locale={locale}
                />
                <span className="mt-1 block text-sm text-on-brand/75">
                  of {money(data.income)} received
                </span>
              </p>
            )}
          </section>
          {data.verdict !== 'empty' && <Parts data={data} money={money} />}
          <div className="space-y-7 pt-4">
            {data.suggestions.length > 0 && (
              <section>
                <GroupTitle title="What you can do" />
                <ul className="panel rows">
                  {data.suggestions.map((item) => (
                    <Suggestion key={item.type} item={item} money={money} month={month} />
                  ))}
                </ul>
              </section>
            )}
            <People title="You paid" items={data.paidTo} money={money} month={month} />
            <People
              title="You received from"
              items={data.receivedFrom}
              money={money}
              month={month}
            />
          </div>
          <p className="px-1 pt-2 text-[0.8125rem] text-muted">
            Based on the common guide of 50% for essentials, 30% for extras and 20% kept. It is a
            rule of thumb, not financial advice.
          </p>
        </div>
      )}
    </div>
  );
}
