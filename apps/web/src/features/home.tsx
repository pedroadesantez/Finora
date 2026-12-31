import { isZero, lastDay, monthsEnding, nextMonth, todayIn } from '@finora/finance';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CashFlowChart, Sparkline, SpendingBars } from '../components/charts';
import {
  BigMoney,
  GroupTitle,
  LoadError,
  Loading,
  Meter,
  MonthNav,
  Notice,
} from '../components/ui';
import { formatMoney, formatMonth } from '../lib/money';
import {
  accountsQuery,
  budgetsQuery,
  dashboardQuery,
  goalsQuery,
  habitsQuery,
  investmentsQuery,
  netWorthQuery,
  transactionsQuery,
  useWorkspace,
} from '../lib/records';
import { useAccount } from '../lib/session';
import { countryOptions, currencyOptions, cx } from '../lib/util';
import { AddAccount } from './accounts';
import { ComingUp } from './bills';
import { SalesAndTax } from './business';
import { verdictTitles } from './habits';
import { TransactionList } from './transaction-list';
import { Gain } from './wealth-parts';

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
    <div>
      <h1 className="break-words">Hello, {user.displayName}</h1>
      <p className="mt-2 mb-6 text-muted">
        Add your first account and its balance today. Your overview grows from there.
      </p>
      {canWrite && <AddAccount />}
      <h2 className="mt-8">Check your basics</h2>
      <p className="mt-1 text-muted">Totals and dates depend on these.</p>
      <ul className="mt-4 panel rows">
        {rows.map((row) => (
          <li key={row.label}>
            <Link to={row.to} className="flex min-h-14 items-center gap-4 py-3">
              {/* Below each other, so a long value has the whole width of a narrow phone. */}
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{row.label}</span>
                <span className="block break-words text-muted">{row.value ?? 'Not set'}</span>
              </span>
              <span className="font-semibold text-accent">{row.value ? 'Change' : 'Set'}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One row of the overview for a part of Finora that has something in it. */
function Glance({
  to,
  label,
  value,
  detail,
  meter,
}: {
  to: string;
  label: string;
  value: ReactNode;
  detail: ReactNode;
  meter?: ReactNode;
}) {
  return (
    <li>
      <Link to={to} className="block py-3.5 active:opacity-60">
        <span className="flex items-baseline justify-between gap-3">
          <span className="font-medium">{label}</span>
          <span className="font-semibold tabular-nums">{value}</span>
        </span>
        {meter && <span className="mt-2.5 block">{meter}</span>}
        <span className="mt-1 block truncate text-[0.8125rem] text-muted tabular-nums">
          {detail}
        </span>
      </Link>
    </li>
  );
}

/** Budgets, goals and investments in one look. Parts nobody uses stay away. */
function AtAGlance({ month }: { month: string }) {
  const { workspace, isBusiness, settings } = useWorkspace();
  const { locale } = settings;
  const budgets = useQuery(budgetsQuery(workspace.id, month)).data;
  const goals = useQuery({ ...goalsQuery(workspace.id), enabled: !isBusiness }).data;
  const investments = useQuery(investmentsQuery(workspace.id)).data;
  const habits = useQuery({ ...habitsQuery(workspace.id, month), enabled: !isBusiness }).data;
  const goal = goals?.filter((g) => !g.archived && !g.reached)[0];
  const rows = [
    habits && habits.verdict !== 'empty' && (
      <Glance
        key="habits"
        to="/insights"
        label="How you use your money"
        value=""
        detail={verdictTitles[habits.verdict]}
      />
    ),
    budgets && budgets.items.length > 0 && (
      <Glance
        key="budgets"
        to="/budgets"
        label="Budgets"
        value={`${Math.round(budgets.total.used * 100)}%`}
        detail={`${formatMoney(budgets.total.spent, budgets.currency, locale)} of ${formatMoney(budgets.total.amount, budgets.currency, locale)}`}
        meter={
          <Meter
            value={budgets.total.used}
            label="Budgets used"
            tone={
              budgets.total.used > 1 ? 'danger' : budgets.total.used >= 0.8 ? 'warning' : 'normal'
            }
          />
        }
      />
    ),
    goal && (
      <Glance
        key="goal"
        to="/goals"
        label={goal.name}
        value={`${Math.floor(goal.progress * 100)}%`}
        detail={`${formatMoney(goal.saved, goal.currency, locale)} of ${formatMoney(goal.target, goal.currency, locale)}`}
        meter={<Meter value={goal.progress} label={`${goal.name} saved`} />}
      />
    ),
    investments && investments.items.length > 0 && (
      <Glance
        key="investments"
        to="/investments"
        label="Investments"
        value={formatMoney(investments.total.value, investments.currency, locale)}
        detail={
          <>
            <Gain amount={investments.total.unrealizedGain} currency={investments.currency} /> on
            paper
          </>
        }
      />
    ),
  ].filter(Boolean);
  if (rows.length === 0) return null;
  return (
    <section>
      <GroupTitle title="At a glance" />
      <ul className="panel rows">{rows}</ul>
    </section>
  );
}

function Overview() {
  const { workspace, isBusiness, settings } = useWorkspace();
  const { locale } = settings;
  const current = todayIn(settings.timezone).slice(0, 7);
  const [month, setMonth] = useState(current);
  const query = useQuery(dashboardQuery(workspace.id, month));
  const netWorth = useQuery(netWorthQuery(workspace.id)).data;
  const worth = netWorth?.today;
  const recent = useQuery(transactionsQuery(workspace.id, 'pageSize=5'));
  if (query.isPending) return <Loading label="Loading your overview" />;
  if (query.isError) return <LoadError error={query.error} retry={query.refetch} />;
  const { data } = query;
  const money = (amount: string) => formatMoney(amount, data.currency, locale);
  const quiet = data.trend.every((m) => isZero(m.income) && isZero(m.expenses));
  const hasWorth =
    worth &&
    [worth.investments, worth.assets, worth.loans, worth.receivables, worth.payables].some(
      (v) => !isZero(v),
    );

  return (
    <div className="space-y-8">
      <h1 className="sr-only">Overview</h1>
      <div>
        <section
          aria-label="Your money"
          className="overflow-hidden rounded-3xl bg-brand px-5 pt-5 text-on-brand"
        >
          <dl className="grid grid-cols-2 gap-x-4 gap-y-5 pb-1">
            <div className="col-span-2">
              <dt className="text-sm text-on-brand/75">Money you have today</dt>
              <dd className="mt-1">
                <BigMoney
                  amount={data.balances.held}
                  currency={data.currency}
                  locale={locale}
                  className="text-[2.5rem]"
                />
              </dd>
            </div>
            {hasWorth && (
              <div>
                <dt className="text-[0.8125rem] text-on-brand/75">
                  <Link to="/net-worth" className="underline decoration-lime/60 underline-offset-4">
                    Net worth
                  </Link>
                </dt>
                <dd className="mt-0.5 font-semibold break-words tabular-nums">
                  {money(worth.net)}
                </dd>
              </div>
            )}
            {!isZero(data.balances.owed) && (
              <div>
                <dt className="text-[0.8125rem] text-on-brand/75">Owed on cards</dt>
                <dd className="mt-0.5 font-semibold break-words tabular-nums">
                  {money(data.balances.owed)}
                </dd>
              </div>
            )}
          </dl>
          {hasWorth && netWorth.history.length > 2 ? (
            <Sparkline values={netWorth.history.map((point) => Number(point.net))} />
          ) : (
            <div className="h-5" />
          )}
        </section>
        {data.pendingCount > 0 && (
          <p className="mt-3 px-1 text-sm text-muted">
            Not counting{' '}
            <Link to="/transactions?status=pending" className="text-link">
              {data.pendingCount === 1 ? '1 pending entry' : `${data.pendingCount} pending entries`}
            </Link>
          </p>
        )}
      </div>
      {data.missingRates.length > 0 && (
        <Notice>
          Amounts in {new Intl.ListFormat('en').format(data.missingRates)} are not in some of these
          totals, because no exchange rate covers their dates.{' '}
          <Link to="/settings/exchange-rates" className="text-link">
            Add a rate
          </Link>
        </Notice>
      )}

      {isBusiness && <SalesAndTax />}
      <ComingUp />

      <section
        aria-busy={query.isPlaceholderData}
        className={cx('transition-opacity', query.isPlaceholderData && 'opacity-60')}
      >
        <MonthNav
          title={formatMonth(data.month, locale)}
          previous={month > '1970-06' ? () => setMonth(monthsEnding(month, 2)[0]!) : undefined}
          next={month < current ? () => setMonth(nextMonth(month)) : undefined}
        />
        <div className="panel mt-3 py-5">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-4">
            <div className="col-span-2">
              <dt className="text-sm text-muted">Net cash flow</dt>
              <dd className="text-2xl font-semibold tracking-[-0.03em] tabular-nums">
                {money(data.flow.net)}
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted">Income</dt>
              <dd className="figure-md break-words">{money(data.flow.income)}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted">Expenses</dt>
              <dd className="figure-md break-words">{money(data.flow.expenses)}</dd>
            </div>
          </dl>
          <h3 className="mt-7 mb-3">Income and expenses, six months</h3>
          {quiet ? (
            <p className="text-muted">No income or expenses in these months.</p>
          ) : (
            <CashFlowChart trend={data.trend} currency={data.currency} locale={locale} />
          )}
        </div>
        <div className="panel mt-3 py-5">
          <h3 className="mb-4">Spending by category</h3>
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
      </section>

      <AtAGlance month={current} />

      <section>
        <GroupTitle title="Latest transactions">
          <Link to="/transactions" className="text-link text-sm">
            See all
          </Link>
        </GroupTitle>
        {recent.isError ? (
          <LoadError error={recent.error} retry={recent.refetch} />
        ) : recent.data?.data.length === 0 ? (
          <p className="px-1 text-muted">None yet. Add one to see it here.</p>
        ) : (
          recent.data && <TransactionList items={recent.data.data} />
        )}
      </section>
    </div>
  );
}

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
