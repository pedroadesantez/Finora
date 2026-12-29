import { ENTRY_KINDS } from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  Button,
  Drawer,
  EmptyState,
  LoadError,
  Loading,
  PageHeader,
  SelectField,
  TextField,
} from '../components/ui';
import { accountsQuery, categoriesQuery, transactionsQuery, useWorkspace } from '../lib/records';
import { cx } from '../lib/util';
import { EntryForm, kindLabels } from './entry-form';
import { TransactionList } from './transaction-list';

const FILTERS = ['search', 'accountId', 'categoryId', 'kind', 'status', 'from', 'to'];

export function AddEntry({ variant = 'primary' }: { variant?: 'primary' | 'secondary' }) {
  return (
    <Drawer
      title="Add transaction"
      trigger={
        <Button variant={variant}>
          <Plus size={20} aria-hidden /> Add transaction
        </Button>
      }
    >
      {(close) => <EntryForm close={close} />}
    </Drawer>
  );
}

export function TransactionsPage() {
  const { workspace, canWrite } = useWorkspace();
  // Filters live in the address, so a view can be bookmarked and Back works.
  const [params, setParams] = useSearchParams();
  const [showFilters, setShowFilters] = useState(false);
  const known = new URLSearchParams(
    [...params].filter(
      ([key, value]) => value && [...FILTERS, 'page', 'sort', 'order'].includes(key),
    ),
  );
  const accounts = useQuery(accountsQuery(workspace.id));
  const categories = useQuery(categoriesQuery(workspace.id));
  const query = useQuery(transactionsQuery(workspace.id, known.toString()));
  const filtered = FILTERS.some((key) => params.get(key));

  const set = (changes: Record<string, string>, replace = false) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (!('page' in changes)) next.delete('page');
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace },
    );
  const field = (key: string) => ({
    value: params.get(key) ?? '',
    onChange: (event: { target: { value: string } }) => set({ [key]: event.target.value }),
  });
  const kindOptions = ENTRY_KINDS.map((value) => ({ value, label: kindLabels[value] }));
  const meta = query.data?.meta;
  const pages = meta ? Math.max(1, Math.ceil(meta.total / meta.pageSize)) : 1;

  return (
    <>
      <PageHeader title="Transactions" action={canWrite && <AddEntry />} />
      <form
        role="search"
        className="mb-4 flex gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          set({ search: String(new FormData(event.currentTarget).get('search')).trim() });
        }}
      >
        <input
          // Starts again when the address changes, for example with Back.
          key={params.get('search') ?? ''}
          name="search"
          type="search"
          maxLength={100}
          defaultValue={params.get('search') ?? ''}
          aria-label="Search descriptions and notes"
          placeholder="Search descriptions and notes"
          className="min-h-11 w-full max-w-md rounded-lg border border-control bg-surface px-3 placeholder:text-muted"
        />
        <Button type="submit" variant="secondary" aria-label="Search">
          <Search size={20} aria-hidden />
        </Button>
        <Button
          variant="secondary"
          className="lg:hidden"
          aria-expanded={showFilters}
          onClick={() => setShowFilters(!showFilters)}
        >
          Filters
        </Button>
      </form>
      <div
        className={cx(
          'mb-6 gap-3 sm:grid-cols-3 xl:grid-cols-[repeat(4,minmax(0,1fr))_10.5rem_10.5rem]',
          showFilters ? 'grid' : 'hidden lg:grid',
        )}
      >
        <SelectField
          label="Account"
          placeholder="All"
          options={(accounts.data ?? []).map((a) => ({ value: a.id, label: a.name }))}
          {...field('accountId')}
        />
        <SelectField
          label="Category"
          placeholder="All"
          options={[
            { value: 'none', label: 'No category' },
            ...(categories.data ?? []).map((c) => ({ value: c.id, label: c.name })),
          ]}
          {...field('categoryId')}
        />
        <SelectField label="Type" placeholder="All" options={kindOptions} {...field('kind')} />
        <SelectField
          label="Status"
          placeholder="All"
          options={[
            { value: 'posted', label: 'Posted' },
            { value: 'pending', label: 'Pending' },
          ]}
          {...field('status')}
        />
        <TextField label="From" type="date" {...field('from')} />
        <TextField label="To" type="date" {...field('to')} />
      </div>

      {query.isError ? (
        <div className="space-y-4">
          <LoadError error={query.error} retry={query.refetch} />
          {filtered && (
            <Button variant="secondary" onClick={() => setParams({})}>
              Clear filters
            </Button>
          )}
        </div>
      ) : !query.data ? (
        <Loading label="Loading transactions" />
      ) : query.data.data.length === 0 ? (
        filtered || params.get('page') ? (
          <EmptyState
            title="Nothing matches"
            text="Try fewer filters or other words."
            action={
              <Button variant="secondary" onClick={() => setParams({})}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <EmptyState
            title="No transactions yet"
            text="Record what you earn, spend and move between accounts. Your balances follow."
          />
        )
      ) : (
        <div
          aria-busy={query.isPlaceholderData}
          className={cx(query.isPlaceholderData && 'opacity-60')}
        >
          <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
            <p role="status" className="text-muted">
              {meta!.total === 1 ? '1 transaction' : `${meta!.total} transactions`}
              {filtered && (
                <>
                  {' · '}
                  <button
                    type="button"
                    className="font-semibold text-accent underline underline-offset-4"
                    onClick={() => setParams({})}
                  >
                    Clear filters
                  </button>
                </>
              )}
            </p>
            <label className="flex items-center gap-2 text-muted">
              Order
              <select
                value={params.get('order') ?? 'desc'}
                onChange={(event) => set({ order: event.target.value === 'asc' ? 'asc' : '' })}
                className="min-h-11 rounded-lg border border-control bg-surface px-2 text-ink"
              >
                <option value="desc">Newest first</option>
                <option value="asc">Oldest first</option>
              </select>
            </label>
          </div>
          <TransactionList items={query.data.data} />
          {pages > 1 && (
            <nav aria-label="Pages" className="mt-5 flex items-center justify-between gap-3">
              <Button
                variant="secondary"
                disabled={meta!.page <= 1}
                onClick={() => set({ page: String(meta!.page - 1) })}
              >
                <ChevronLeft size={20} aria-hidden /> Previous
              </Button>
              <span className="text-muted">
                Page {meta!.page} of {pages}
              </span>
              <Button
                variant="secondary"
                disabled={meta!.page >= pages}
                onClick={() => set({ page: String(meta!.page + 1) })}
              >
                Next <ChevronRight size={20} aria-hidden />
              </Button>
            </nav>
          )}
        </div>
      )}
    </>
  );
}
