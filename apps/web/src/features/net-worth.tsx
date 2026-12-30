import { isZero } from '@finora/finance';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router';
import { BalanceChart } from '../components/charts';
import { BigMoney, EmptyState, GroupTitle, LoadError, Loading, PageHeader } from '../components/ui';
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
      <GroupTitle title={title}>
        <p className="font-semibold tabular-nums">{money(total)}</p>
      </GroupTitle>
      <ul className="panel rows">
        {rows.map(({ label, amount, to }) => (
          <li key={to}>
            <Link to={to} className="flex min-h-14 items-center gap-3 py-2 active:opacity-60">
              <span className="min-w-0 flex-1">{label}</span>
              <span className="font-medium tabular-nums">{money(amount)}</span>
              <ChevronRight size={16} aria-hidden className="-mr-1 shrink-0 text-muted" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
  const empty = isZero(today.owned) && isZero(today.owed) && missingRates.length === 0;
  return (
    <div>
      <PageHeader title="Net worth" />
      <MissingRates currencies={missingRates} />
      {empty ? (
        <EmptyState
          title="Nothing to add up yet"
          text="Net worth is what you own minus what you owe. It grows from your accounts, investments, assets and loans."
        />
      ) : (
        <>
          <div className="mb-6 px-1">
            <p>
              <BigMoney amount={today.net} currency={currency} locale={locale} />
            </p>
            <p className="mt-1 text-sm text-muted">What you own minus what you owe, today</p>
          </div>
          <div className="panel py-5">
            <BalanceChart history={history} currency={currency} locale={locale} />
          </div>
          <p className="mt-3 px-1 text-[0.8125rem] text-muted">
            At the end of each month, with the prices and exchange rates of that time. Accounts
            count from their opening date.
          </p>
          <div className="mt-8 space-y-7">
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
