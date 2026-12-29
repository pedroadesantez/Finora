import { isZero } from '@finora/finance';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { NetWorthChart } from '../components/charts';
import { EmptyState, LoadError, Loading, PageHeader } from '../components/ui';
import { formatMoney } from '../lib/money';
import { netWorthQuery, useWorkspace } from '../lib/records';
import { MissingRates } from './wealth-parts';

export function NetWorthPage() {
  const { workspace, isBusiness, settings } = useWorkspace();
  const { locale } = settings;
  const query = useQuery(netWorthQuery(workspace.id));
  if (query.isPending || query.isError) {
    return (
      <>
        <PageHeader title="Net worth" />
        {query.isError ? (
          <LoadError error={query.error} retry={query.refetch} />
        ) : (
          <Loading label="Loading net worth" />
        )}
      </>
    );
  }
  const { today, history, currency, missingRates } = query.data;
  const money = (amount: string) => formatMoney(amount, currency, locale);
  const group = (
    title: string,
    total: string,
    rows: { label: string; amount: string; to: string }[],
  ) => (
    <section>
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-xl font-semibold">{title}</h2>
        <p className="text-xl font-semibold tabular-nums">{money(total)}</p>
      </div>
      <ul className="mt-2 divide-y divide-line border-y border-line">
        {rows.map(({ label, amount, to }) => (
          <li key={to}>
            <Link
              to={to}
              className="flex min-h-13 items-center justify-between gap-4 py-2 hover:bg-sunken"
            >
              <span className="underline-offset-4">{label}</span>
              <span className="tabular-nums">{money(amount)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
  const empty = isZero(today.owned) && isZero(today.owed) && missingRates.length === 0;
  return (
    <div className="max-w-5xl">
      <PageHeader title="Net worth" />
      <MissingRates currencies={missingRates} />
      {empty ? (
        <EmptyState
          title="Nothing to add up yet"
          text="Net worth is what you own minus what you owe. It grows from your accounts, investments, assets and loans."
        />
      ) : (
        <>
          <p className="text-4xl font-semibold tracking-tight tabular-nums">{money(today.net)}</p>
          <p className="mt-1 mb-8 text-muted">What you own minus what you owe, today</p>
          <NetWorthChart history={history} currency={currency} locale={locale} />
          <p className="mt-3 text-sm text-muted">
            At the end of each month, with the prices and exchange rates of that time. Accounts
            count from their opening date.
          </p>
          <div className="mt-12 grid grid-cols-1 gap-x-14 gap-y-10 lg:grid-cols-2">
            {group('You own', today.owned, [
              { label: 'Money in accounts', amount: today.cash, to: '/accounts' },
              { label: 'Investments', amount: today.investments, to: '/investments' },
              { label: 'Assets', amount: today.assets, to: '/assets' },
              ...(isBusiness
                ? [
                    {
                      label: 'Unpaid by customers',
                      amount: today.receivables,
                      to: '/invoices?state=open',
                    },
                  ]
                : []),
            ])}
            {group('You owe', today.owed, [
              { label: 'Credit cards', amount: today.cards, to: '/accounts' },
              { label: 'Loans', amount: today.loans, to: '/loans' },
              ...(isBusiness
                ? [
                    {
                      label: 'Unpaid to suppliers',
                      amount: today.payables,
                      to: '/purchases?state=open',
                    },
                  ]
                : []),
            ])}
          </div>
        </>
      )}
    </div>
  );
}
