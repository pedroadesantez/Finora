import { INVOICE_FILTERS, type InvoiceDirection, type InvoiceSummary } from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import {
  Button,
  buttonClass,
  EmptyState,
  LoadError,
  Loading,
  PageHeader,
  Pager,
  SelectField,
  TextField,
} from '../components/ui';
import { formatDate, formatMoney } from '../lib/money';
import { contactsQuery, invoicesQuery, useWorkspace } from '../lib/records';
import { cx } from '../lib/util';

export const words = {
  sale: {
    title: 'Invoices',
    one: 'invoice',
    path: '/invoices',
    role: 'customer',
    contact: 'Customer',
    add: 'New invoice',
    paid: 'Money received in',
    empty: 'Make your first invoice',
    text: 'Write it as a draft, issue it when it is ready, and record the payment when it arrives.',
  },
  purchase: {
    title: 'Purchases',
    one: 'purchase',
    path: '/purchases',
    role: 'supplier',
    contact: 'Supplier',
    add: 'Add purchase',
    paid: 'Paid from',
    empty: 'Add an invoice from a supplier',
    text: 'You see what you owe and when. It becomes an expense when you record the payment.',
  },
} as const;

const stateLabels = {
  draft: 'Draft',
  unpaid: 'Unpaid',
  overdue: 'Overdue',
  paid: 'Paid',
  void: 'Void',
};
const filterLabels = { ...stateLabels, open: 'Unpaid' };

export function StateBadge({ state }: { state: InvoiceSummary['state'] }) {
  return (
    <span
      className={cx(
        'inline-block rounded-full px-2.5 py-0.5 text-sm font-semibold',
        state === 'overdue'
          ? 'bg-danger-soft text-danger'
          : state === 'unpaid'
            ? 'bg-accent-soft text-ink'
            : 'bg-sunken text-ink',
      )}
    >
      {stateLabels[state]}
    </span>
  );
}

export function InvoicesPage({ direction }: { direction: InvoiceDirection }) {
  const { workspace, settings, canWrite } = useWorkspace();
  const { locale } = settings;
  const word = words[direction];
  const [params, setParams] = useSearchParams();
  const known = new URLSearchParams({ direction });
  for (const key of ['state', 'contactId', 'search', 'page'])
    if (params.get(key)) known.set(key, params.get(key)!);
  const query = useQuery(invoicesQuery(workspace.id, known.toString()));
  const contacts = useQuery(contactsQuery(workspace.id));
  const filtered = ['state', 'contactId', 'search', 'page'].some((key) => params.get(key));
  const set = (key: string, value: string) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('page');
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  const add = canWrite && (
    <Link to={`${word.path}/new`} className={buttonClass()}>
      <Plus size={20} aria-hidden /> {word.add}
    </Link>
  );
  const nothing = query.data?.data.length === 0;
  const clear = (
    <Button variant="secondary" onClick={() => setParams({})}>
      Clear filters
    </Button>
  );
  return (
    <div className="max-w-5xl">
      <PageHeader title={word.title} action={!(nothing && !filtered) && add} />
      {!(nothing && !filtered) && (
        <div className="mb-6 grid gap-3 sm:grid-cols-3">
          <form
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              set('search', String(new FormData(event.currentTarget).get('search')).trim());
            }}
          >
            <TextField
              key={params.get('search') ?? ''}
              label="Number or name"
              name="search"
              type="search"
              enterKeyHint="search"
              maxLength={100}
              placeholder="Press Enter to search"
              defaultValue={params.get('search') ?? ''}
            />
          </form>
          <SelectField
            label="Status"
            placeholder="All"
            value={params.get('state') ?? ''}
            options={INVOICE_FILTERS.filter(
              (value) => direction === 'sale' || (value !== 'draft' && value !== 'void'),
            ).map((value) => ({ value, label: filterLabels[value] }))}
            onChange={(event) => set('state', event.target.value)}
          />
          <SelectField
            label={word.contact}
            placeholder="All"
            value={params.get('contactId') ?? ''}
            options={(contacts.data ?? [])
              .filter((c) => (direction === 'sale' ? c.isCustomer : c.isSupplier))
              .map((c) => ({ value: c.id, label: c.name }))}
            onChange={(event) => set('contactId', event.target.value)}
          />
        </div>
      )}
      {query.isError ? (
        <div className="space-y-4">
          <LoadError error={query.error} retry={query.refetch} />
          {filtered && clear}
        </div>
      ) : !query.data ? (
        <Loading label={`Loading ${word.title.toLowerCase()}`} />
      ) : nothing ? (
        filtered ? (
          <EmptyState title="Nothing matches" text="Try fewer filters." action={clear} />
        ) : (
          <EmptyState title={word.empty} text={word.text} action={add} />
        )
      ) : (
        <div className={cx(query.isPlaceholderData && 'opacity-60')}>
          <ul className="divide-y divide-line border-y border-line">
            {query.data.data.map((invoice) => (
              <li key={invoice.id}>
                <Link
                  to={`${word.path}/${invoice.id}`}
                  className="grid min-h-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 py-3 hover:bg-sunken md:grid-cols-[minmax(0,1fr)_7rem_11rem_9rem]"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{invoice.contactName}</span>
                    <span className="block truncate text-sm text-muted">
                      {invoice.number ?? 'No number'} · {formatDate(invoice.issueDate, locale)}
                    </span>
                  </span>
                  <span className="order-3 md:order-none">
                    <StateBadge state={invoice.state} />
                  </span>
                  <span className="order-4 text-right text-sm text-muted md:order-none md:text-left">
                    {(invoice.state === 'unpaid' || invoice.state === 'overdue') &&
                      `Due ${formatDate(invoice.dueDate, locale)}`}
                  </span>
                  <span className="text-right font-semibold tabular-nums">
                    {formatMoney(invoice.total, invoice.currency, locale)}
                    {invoice.state !== 'paid' && Number(invoice.paid) > 0 && (
                      <span className="block text-sm font-normal text-muted">
                        {formatMoney(invoice.open, invoice.currency, locale)} left
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <Pager meta={query.data.meta} go={(page) => set('page', String(page))} />
        </div>
      )}
    </div>
  );
}
