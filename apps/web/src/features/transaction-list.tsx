import { addDays, todayIn } from '@finora/finance';
import type { Transaction } from '@finora/shared';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  ChartLine,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Drawer, RowIcon } from '../components/ui';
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

const icons: Record<Transaction['kind'], LucideIcon> = {
  expense: ArrowUpRight,
  income: ArrowDownLeft,
  refund: Undo2,
  transfer: ArrowLeftRight,
  capital: ChartLine,
  contribution: ArrowDownLeft,
  withdrawal: ArrowUpRight,
};

function Row({ t }: { t: Transaction }) {
  const { settings, canWrite } = useWorkspace();
  const rowClass = 'flex min-h-16 w-full items-center gap-3 py-2.5 text-left active:opacity-60';
  const content: ReactNode = (
    <>
      <RowIcon Icon={icons[t.kind]} tone={t.kind === 'income' ? 'in' : undefined} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{t.description}</span>
        <span className="block truncate text-[0.8125rem] text-muted">
          {[t.party !== t.description && t.party, category(t), t.accountName]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      <span className="text-right font-medium whitespace-nowrap tabular-nums">
        <span
          className={cx(
            t.status === 'pending'
              ? 'text-muted'
              : t.kind === 'income'
                ? 'text-positive'
                : undefined,
          )}
        >
          {formatMoney(t.amount, t.currency, settings.locale, true)}
        </span>
        {t.status === 'pending' && (
          <span className="block text-[0.8125rem] font-normal text-muted">Pending</span>
        )}
      </span>
    </>
  );
  if (t.source)
    return (
      <Link to={sources[t.source.type].to(t.source.id)} className={rowClass}>
        {content}
      </Link>
    );
  if (!canWrite || t.accountArchived) return <div className={rowClass}>{content}</div>;
  return (
    <Drawer
      title={`Edit ${kindLabels[t.kind].toLowerCase()}`}
      trigger={
        <button type="button" className={rowClass}>
          {content}
        </button>
      }
    >
      {(close) => <EntryForm entry={t} close={close} />}
    </Drawer>
  );
}

/** Entries under the day they happened. They arrive sorted by date. */
export function TransactionList({ items }: { items: Transaction[] }) {
  const { settings } = useWorkspace();
  const today = todayIn(settings.timezone);
  const days: { date: string; items: Transaction[] }[] = [];
  for (const item of items) {
    const last = days.at(-1);
    if (last?.date === item.date) last.items.push(item);
    else days.push({ date: item.date, items: [item] });
  }
  return (
    <div className="space-y-5">
      {days.map((day) => (
        <section key={day.date} aria-label={formatDate(day.date, settings.locale)}>
          <h3 className="mb-2 px-1 text-[0.8125rem] font-medium text-muted">
            {day.date === today
              ? 'Today'
              : day.date === addDays(today, -1)
                ? 'Yesterday'
                : formatDate(day.date, settings.locale)}
          </h3>
          <ul className="panel rows">
            {day.items.map((t) => (
              <li key={t.id}>
                <Row t={t} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
