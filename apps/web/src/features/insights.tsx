import { addDays, addMonths, isZero, lastDay, todayIn } from '@finora/finance';
import { FORECAST_DAYS, type Forecast, type Insights } from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { BalanceChart } from '../components/charts';
import { LoadError, Loading, PageHeader, SelectField } from '../components/ui';
import { formatDate, formatDay, formatMoney, formatMonth } from '../lib/money';
import { forecastQuery, insightsQuery, useWorkspace } from '../lib/records';
import { cx } from '../lib/util';
import { MissingRates } from './wealth-parts';

const textLink = 'text-link';

function useFormats(currency: string) {
  const { settings } = useWorkspace();
  const { locale, timezone } = settings;
  return {
    locale,
    today: todayIn(timezone),
    money: (amount: string) => formatMoney(amount, currency, locale),
    date: (value: string) => formatDate(value, locale),
  };
}

function Sentence({ item, currency }: { item: Insights['insights'][number]; currency: string }) {
  const { locale, today, money } = useFormats(currency);
  const [last, before] = [1, 2].map((n) =>
    formatMonth(addMonths(today, -n).slice(0, 7), locale),
  ) as [string, string];
  const { type, name } = item;
  const [amount, compare] = [
    <strong key="a">{money(item.amount.replace('-', ''))}</strong>,
    money(item.compare),
  ];
  switch (type) {
    case 'pace':
      return item.amount.startsWith('-') ? (
        <>Refunds are {amount} more than your spending so far this month.</>
      ) : (
        <>
          You have spent {amount} so far this month. By the same day last month it was {compare}.
        </>
      );
    case 'saved':
      return item.amount.startsWith('-') ? (
        <>
          In {last} you spent {amount} more than your income of {compare}.
        </>
      ) : (
        <>
          In {last} you kept {amount} of your income of {compare}.
        </>
      );
    case 'category_up':
    case 'category_down':
      return (
        <>
          {name} {type === 'category_up' ? 'rose' : 'fell'} most in {last}: {amount}, compared with{' '}
          {compare} in {before}.
        </>
      );
    case 'subscriptions':
      return (
        <>
          Your subscriptions cost about {amount} a month, or {compare} a year.{' '}
          <Link to="/bills" className={textLink}>
            See bills
          </Link>
        </>
      );
  }
}

function Unusual({ item, currency }: { item: Insights['unusual'][number]; currency: string }) {
  const { today, money, date } = useFormats(currency);
  const { type, name, categoryId } = item;
  const month = today.slice(0, 7);
  const to =
    type === 'spending_high'
      ? `/transactions?categoryId=${categoryId}&from=${month}-01&to=${lastDay(month)}`
      : `/transactions?from=${item.date}&to=${item.date}`;
  const [title, detail] = {
    spending_high: () => [
      `More than usual on ${name}`,
      `${money(item.amount)} so far this month. A usual month is ${money(item.usual!)}.`,
    ],
    large_expense: () => [
      `${name} was larger than usual`,
      `${money(item.amount)} on ${date(item.date!)}. Expenses in this category are usually ${money(item.usual!)}.`,
    ],
    possible_duplicate: () => [
      `${name} may be recorded twice`,
      `${money(item.amount)} on ${date(item.date!)}, with the same account and description.`,
    ],
  }[type]() as [string, string];
  return (
    <li className="flex flex-wrap items-center gap-x-6 gap-y-1 py-4">
      <span className="min-w-0 flex-1 basis-64">
        <span className="block font-medium break-words">{title}</span>
        <span className="block text-sm text-muted">{detail}</span>
      </span>
      <Link to={to} className={textLink} aria-label={`See entries: ${title}`}>
        See entries
      </Link>
    </li>
  );
}

const kinds: Record<Forecast['items'][number]['kind'], string> = {
  bill: 'Bill',
  invoice: 'Invoice to a customer',
  purchase: 'Invoice from a supplier',
  pending: 'Pending entry',
  income: 'Usual income',
};

function ForecastPart() {
  const { workspace, settings } = useWorkspace();
  const [days, setDays] = useState<number>(FORECAST_DAYS[0]);
  const query = useQuery(forecastQuery(workspace.id, days));
  const { money, date, today, locale } = useFormats(query.data?.currency ?? workspace.baseCurrency);
  const { data } = query;
  return (
    <section className="mt-8" aria-labelledby="forecast">
      <div className="mb-4 space-y-4 px-1">
        <div>
          <h2 id="forecast">Cash flow forecast</h2>
          <p className="mt-1 text-sm text-muted">
            A projection for all your accounts together, with cards as negative. It is an estimate,
            and it is not part of your balances or reports.
          </p>
        </div>
        <SelectField
          label="Look ahead"
          value={days}
          options={FORECAST_DAYS.map((n) => ({ value: n, label: `${n} days` }))}
          onChange={(event) => setDays(Number(event.target.value))}
        />
      </div>
      {query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : !data ? (
        <Loading label="Loading the forecast" />
      ) : (
        <div
          aria-busy={query.isPlaceholderData}
          className={cx(query.isPlaceholderData && 'opacity-60')}
        >
          <MissingRates currencies={data.missingRates} />
          <dl className="mb-3 grid grid-cols-2 gap-x-4 gap-y-4 rounded-panel bg-surface p-5 *:first:col-span-2">
            {[
              ['In your accounts today', data.start],
              [`Expected on ${date(data.points.at(-1)!.date)}`, data.end],
              [`Lowest, on ${date(data.lowest.date)}`, data.lowest.balance],
            ].map(([label, amount]) => (
              <div key={label}>
                <dt className="text-[0.8125rem] text-muted">{label}</dt>
                <dd
                  className={cx('figure-md break-words', amount!.startsWith('-') && 'text-danger')}
                >
                  {money(amount!)}
                </dd>
              </div>
            ))}
          </dl>
          <div className="panel py-5">
            <BalanceChart
              projected
              history={data.points.map((p) => ({ month: p.date, net: p.balance }))}
              columns={[['net', 'Expected balance']]}
              currency={data.currency}
              locale={locale}
              period="Day"
              caption="Expected balance by day"
              nameOf={(day, short) => (short ? formatDay(day, locale) : formatDate(day, locale))}
            />
          </div>
          <h3 className="mt-8">What it counts on</h3>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted">
            <li>
              {data.dailySpending === null
                ? 'Everyday spending is not included yet. That needs three full months of entries.'
                : `Everyday spending of about ${money(data.dailySpending)} a day, from your last three full months.`}
            </li>
            {data.items.some((i) => i.kind === 'income') && (
              <li>Income that came once in each of the last three months, on its usual day.</li>
            )}
            {!isZero(data.leftOut) && (
              <li>
                {money(data.leftOut)} in overdue customer invoices is not counted, because nobody
                knows when it will arrive.
              </li>
            )}
          </ul>
          {data.items.length === 0 ? (
            <p className="mt-4 text-muted">
              No bills, invoices or pending entries before {date(addDays(today, days))}.
            </p>
          ) : (
            <table className="mt-5 block rounded-panel bg-surface px-4 text-left [&_tr]:flex [&_tr]:items-center [&_tr>*:first-child]:min-w-0 [&_tr>*:first-child]:flex-1">
              <caption className="sr-only">Expected money in and out</caption>
              <thead className="text-sm text-muted">
                <tr className="border-b border-line">
                  <th scope="col" className="py-2.5 font-medium">
                    Expected
                  </th>
                  <th scope="col" className="w-36 text-right font-medium">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody className="rows">
                {data.items.map((item, i) => (
                  <tr key={i}>
                    <td className="py-2.5 pr-3">
                      <span className="block truncate font-medium">{item.name}</span>
                      <span className="block text-sm text-muted">
                        {date(item.date)} · {kinds[item.kind]}
                      </span>
                    </td>
                    <td className="text-right font-medium whitespace-nowrap tabular-nums">
                      {formatMoney(item.amount, data.currency, settings.locale, true)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}

export function InsightsPage() {
  const { workspace } = useWorkspace();
  const query = useQuery(insightsQuery(workspace.id));
  const { data } = query;
  return (
    <div>
      <PageHeader title="Insights" />
      {query.isPending ? (
        <Loading label="Loading insights" />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : (
        data && (
          <>
            <MissingRates currencies={data.missingRates} />
            {data.insights.length > 0 && (
              <ul className="space-y-2.5">
                {data.insights.map((item, i) => (
                  <li
                    key={item.type}
                    className={cx(
                      'rounded-panel p-5 text-[1.0625rem] leading-relaxed',
                      // The first one is the headline.
                      i === 0 ? 'bg-brand text-on-brand [--accent:#c5f277]' : 'bg-surface',
                    )}
                  >
                    <Sentence item={item} currency={data.currency} />
                  </li>
                ))}
              </ul>
            )}
            {data.learning && (
              <p className={cx('px-1 text-sm text-muted', data.insights.length > 0 && 'mt-4')}>
                Finora needs three full months of entries to know what is usual for you.
              </p>
            )}
            <h2 className="mt-8 mb-2">Worth a look</h2>
            {data.unusual.length === 0 ? (
              <p className="px-1 text-muted">Nothing unusual in your recent spending.</p>
            ) : (
              <ul className="panel rows">
                {data.unusual.map((item) => (
                  <Unusual
                    key={`${item.type}${item.transactionId ?? item.categoryId}`}
                    item={item}
                    currency={data.currency}
                  />
                ))}
              </ul>
            )}
          </>
        )
      )}
      <ForecastPart />
      <p className="mt-8 text-sm text-muted">
        Finora works all of this out from your own records. Nothing is sent to an outside service.
      </p>
    </div>
  );
}
