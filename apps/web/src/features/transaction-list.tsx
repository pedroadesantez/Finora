import type { Transaction } from '@finora/shared';
import { Link } from 'react-router';
import { Drawer } from '../components/ui';
import { formatDate, formatMoney } from '../lib/money';
import { useWorkspace } from '../lib/records';
import { cx } from '../lib/util';
import { EntryForm, isOwnerKind, kindLabels } from './entry-form';

/** Where an entry that belongs to something else can be changed. */
const sources = {
  investment: { label: 'Investment', to: () => '/investments' },
  asset: { label: 'Asset', to: () => '/assets' },
  loan: { label: 'Loan', to: () => '/loans' },
  invoice: { label: 'Invoice', to: (id: string) => `/invoices/${id}` },
};
const category = (t: Transaction) =>
  t.kind === 'capital' && t.source
    ? sources[t.source.type].label
    : isOwnerKind(t.kind)
      ? kindLabels[t.kind]
      : t.kind === 'transfer'
        ? `Transfer ${t.amount.startsWith('-') ? 'to' : 'from'} ${t.counterpartName}`
        : `${t.categoryName ?? 'No category'}${t.kind === 'refund' ? ' · Refund' : ''}`;

export function TransactionList({ items }: { items: Transaction[] }) {
  const { settings, canWrite } = useWorkspace();
  return (
    <table className="w-full table-fixed border-y border-line text-left">
      <caption className="sr-only">Transactions</caption>
      <thead className="hidden text-sm text-muted md:table-header-group">
        <tr className="border-b border-line">
          <th className="w-32 py-2.5 font-medium">Date</th>
          <th className="font-medium">Description</th>
          <th className="w-[24%] font-medium">Category</th>
          <th className="w-[18%] font-medium">Account</th>
          <th className="w-40 text-right font-medium">Amount</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {items.map((t) => (
          <tr key={t.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 py-3 md:table-row">
            <td className="order-3 text-sm text-muted md:py-3 md:text-base">
              {formatDate(t.date, settings.locale)}
              <span className="md:hidden"> · {t.accountName}</span>
            </td>
            <td className="order-1 min-w-0 pr-3">
              {t.source ? (
                <Link
                  to={sources[t.source.type].to(t.source.id)}
                  className="block truncate font-medium underline-offset-4 hover:underline"
                >
                  {t.description}
                </Link>
              ) : canWrite && !t.accountArchived ? (
                <Drawer
                  title={`Edit ${kindLabels[t.kind].toLowerCase()}`}
                  trigger={
                    <button
                      type="button"
                      className="max-w-full truncate text-left font-medium underline-offset-4 hover:underline"
                    >
                      {t.description}
                    </button>
                  }
                >
                  {(close) => <EntryForm entry={t} close={close} />}
                </Drawer>
              ) : (
                <span className="block truncate font-medium">{t.description}</span>
              )}
            </td>
            <td className="order-5 col-span-2 truncate pr-3 text-sm text-muted md:text-base">
              {category(t)}
            </td>
            <td className="hidden truncate pr-3 text-muted md:table-cell">{t.accountName}</td>
            <td className="order-2 text-right font-medium whitespace-nowrap tabular-nums">
              <span className={cx(t.status === 'pending' && 'text-muted')}>
                {formatMoney(t.amount, t.currency, settings.locale, true)}
              </span>
              {t.status === 'pending' && (
                <span className="block text-sm font-normal text-muted">Pending</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
