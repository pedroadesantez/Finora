import { isZero, monthsEnding, todayIn } from '@finora/finance';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { CashFlowChart, SpendingBars } from '../components/charts';
import { LoadError, Loading, Notice } from '../components/ui';
import { formatMoney, formatMonth } from '../lib/money';
import { accountsQuery, dashboardQuery, transactionsQuery, useWorkspace } from '../lib/records';
import { useAccount } from '../lib/session';
import { countryOptions, currencyOptions, cx } from '../lib/util';
import { AddAccount } from './accounts';
import { TransactionList } from './transaction-list';
import { AddEntry } from './transactions';

const textLink = 'font-semibold text-accent underline underline-offset-4';

/** First visit: the basics that totals depend on, then the first account. */
function Setup() {
  const { user } = useAccount();
  const { workspace, settings, canWrite } = useWorkspace();
  const labelOf = (options: { value: string; label: string }[], value: string | null) =>
    options.find((option) => option.value === value)?.label;
  const rows = [
    {
      label: 'Main currency',
      value: labelOf(currencyOptions, workspace.baseCurrency),
      to: '/settings/workspace',
    },
    {
      label: 'Country',
      value: labelOf(countryOptions, workspace.country),
      to: '/settings/workspace',
    },
    {
      label: 'Time zone',
      value: settings.timezone.replaceAll('_', ' '),
      to: '/settings/preferences',
    },
  ];
  return (
    <div className="max-w-2xl">
      <h1 className="text-3xl font-semibold tracking-tight break-words">
        Hello, {user.displayName}
      </h1>
      <p className="mt-2 mb-6 text-muted">
        Add your first account and its balance today. Your overview grows from there.
      </p>
      {canWrite && <AddAccount />}
      <h2 className="mt-12 text-xl font-semibold">Check your basics</h2>
      <p className="mt-1 text-muted">Totals and dates depend on these.</p>
      <ul className="mt-4 divide-y divide-line border-y border-line">
        {rows.map((row) => (
          <li key={row.label}>
            <Link
              to={row.to}
              className="flex min-h-14 flex-wrap items-center gap-x-4 py-2 hover:bg-sunken"
            >
              <span className="w-36 font-medium">{row.label}</span>
              <span className="min-w-0 flex-1 break-words text-muted">
                {row.value ?? 'Not set'}
              </span>
              <span className="font-semibold text-accent">{row.value ? 'Change' : 'Set'}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Figure({ label, value, large }: { label: string; value: string; large?: boolean }) {
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd
        className={cx(
          'font-semibold tracking-tight break-words tabular-nums',
          large ? 'text-4xl' : 'text-2xl',
        )}
      >
        {value}
      </dd>
    </div>
  );
}

function Overview() {
  const { workspace, settings, canWrite } = useWorkspace();
  const { locale } = settings;
  const current = todayIn(settings.timezone).slice(0, 7);
  const [month, setMonth] = useState(current);
  const query = useQuery(dashboardQuery(workspace.id, month));
  const recent = useQuery(transactionsQuery(workspace.id, 'pageSize=5'));
  if (query.isPending) return <Loading label="Loading your overview" />;
  if (query.isError) return <LoadError error={query.error} retry={query.refetch} />;
  const { data } = query;
  const money = (amount: string) => formatMoney(amount, data.currency, locale);
  const step = (by: -1 | 1) => setMonth(by < 0 ? monthsEnding(month, 2)[0]! : monthsAfter(month));
  const quiet = data.trend.every((m) => isZero(m.income) && isZero(m.expenses));
  const arrow =
    'grid size-11 place-items-center rounded-lg border border-control hover:bg-sunken disabled:opacity-40';

  return (
    <div className="max-w-6xl">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-semibold tracking-tight">Overview</h1>
        {canWrite && <AddEntry />}
      </div>
      {data.missingRates.length > 0 && (
        <div className="mb-8">
          <Notice>
            Amounts in {new Intl.ListFormat('en').format(data.missingRates)} are not in some of
            these totals, because no exchange rate covers their dates.{' '}
            <Link to="/settings/exchange-rates" className={textLink}>
              Add a rate
            </Link>
          </Notice>
        </div>
      )}
      <dl className="flex flex-wrap gap-x-16 gap-y-5">
        <Figure large label="Money you have today" value={money(data.balances.held)} />
        {!isZero(data.balances.owed) && (
          <Figure large label="Owed on cards" value={money(data.balances.owed)} />
        )}
      </dl>
      {data.pendingCount > 0 && (
        <p className="mt-3 text-muted">
          Not counting{' '}
          <Link to="/transactions?status=pending" className={textLink}>
            {data.pendingCount === 1 ? '1 pending entry' : `${data.pendingCount} pending entries`}
          </Link>
        </p>
      )}

      <section
        aria-busy={query.isPlaceholderData}
        className={cx('mt-10 border-t border-line pt-8', query.isPlaceholderData && 'opacity-60')}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 aria-live="polite" className="text-xl font-semibold">
            {formatMonth(data.month, locale)}
          </h2>
          <div className="flex gap-2">
            <button
              type="button"
              aria-label="Previous month"
              className={arrow}
              disabled={month <= '1970-06'}
              onClick={() => step(-1)}
            >
              <ChevronLeft size={20} aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Next month"
              className={arrow}
              disabled={month >= current}
              onClick={() => step(1)}
            >
              <ChevronRight size={20} aria-hidden />
            </button>
          </div>
        </div>
        <dl className="mt-5 flex flex-wrap gap-x-14 gap-y-4">
          <Figure label="Income" value={money(data.flow.income)} />
          <Figure label="Expenses" value={money(data.flow.expenses)} />
          <Figure label="Net cash flow" value={money(data.flow.net)} />
        </dl>
        <div className="mt-10 grid grid-cols-1 gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div>
            <h3 className="mb-4 text-lg font-semibold">Income and expenses, six months</h3>
            {quiet ? (
              <p className="text-muted">No income or expenses in these months.</p>
            ) : (
              <CashFlowChart trend={data.trend} currency={data.currency} locale={locale} />
            )}
          </div>
          <div>
            <h3 className="mb-4 text-lg font-semibold">Spending by category</h3>
            {data.spending.length === 0 ? (
              <p className="text-muted">Nothing spent this month.</p>
            ) : (
              <SpendingBars
                spending={data.spending}
                currency={data.currency}
                locale={locale}
                linkFor={(id) =>
                  `/transactions?categoryId=${id ?? 'none'}&from=${data.month}-01&to=${lastDay(data.month)}`
                }
              />
            )}
          </div>
        </div>
      </section>

      <section className="mt-12">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="text-xl font-semibold">Latest transactions</h2>
          <Link to="/transactions" className={textLink}>
            See all
          </Link>
        </div>
        {recent.isError ? (
          <LoadError error={recent.error} retry={recent.refetch} />
        ) : recent.data?.data.length === 0 ? (
          <p className="text-muted">None yet. Add one to see it here.</p>
        ) : (
          recent.data && <TransactionList items={recent.data.data} />
        )}
      </section>
    </div>
  );
}

const monthsAfter = (month: string) => {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 7);
};
const lastDay = (month: string) => {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
};

export function HomePage() {
  const { workspace } = useWorkspace();
  const accounts = useQuery(accountsQuery(workspace.id));
  return (
    <>
      <title>Home · Finora</title>
      {accounts.isPending ? (
        <Loading />
      ) : accounts.isError ? (
        <LoadError error={accounts.error} retry={accounts.refetch} />
      ) : accounts.data.length === 0 ? (
        <Setup />
      ) : (
        <Overview />
      )}
    </>
  );
}
