import { ENTRY_KINDS } from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import { Search, SlidersHorizontal } from 'lucide-react';
import { useSearchParams } from 'react-router';
import {
  Button,
  Drawer,
  EmptyState,
  LoadError,
  Loading,
  PageHeader,
  Pager,
  SelectField,
  TextField,
} from '../components/ui';
import { accountsQuery, categoriesQuery, transactionsQuery, useWorkspace } from '../lib/records';
import { cx } from '../lib/util';
import { isOwnerKind, kindLabels } from './entry-form';
import { TransactionList } from './transaction-list';

const FILTERS = ['search', 'accountId', 'categoryId', 'kind', 'status', 'from', 'to'];

export function TransactionsPage() {
  const { workspace, isBusiness } = useWorkspace();
  // Filters live in the address, so a view can be bookmarked and Back works.
  const [params, setParams] = useSearchParams();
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
  const kindOptions = ENTRY_KINDS.filter((kind) => isBusiness || !isOwnerKind(kind)).map(
    (value) => ({ value, label: kindLabels[value] }),
  );
  const meta = query.data?.meta;

  const active = FILTERS.filter((key) => key !== 'search' && params.get(key)).length;

  return (
    <>
      <PageHeader title="Transactions" />
      <div className="mb-5 flex gap-2.5">
        <form
          role="search"
          className="relative flex-1"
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
            enterKeyHint="search"
            maxLength={100}
            defaultValue={params.get('search') ?? ''}
            aria-label="Search names, descriptions and notes"
            placeholder="Search"
            className="min-h-12 w-full rounded-full border border-transparent bg-surface pr-4 pl-12 text-base placeholder:text-muted focus:border-accent focus:outline-none"
          />
          <button
            type="submit"
            aria-label="Search"
            className="absolute inset-y-0 left-0 grid w-12 place-items-center text-muted"
          >
            <Search size={18} aria-hidden />
          </button>
        </form>
        <Drawer
          title="Filters"
          trigger={
            <button
              type="button"
              aria-label={active ? `Filters, ${active} in use` : 'Filters'}
              className={cx(
                'relative grid size-12 shrink-0 place-items-center rounded-full transition active:scale-92',
                active ? 'bg-accent text-on-accent' : 'bg-surface',
              )}
            >
              <SlidersHorizontal size={18} aria-hidden />
            </button>
          }
        >
          {(close) => (
            <div className="space-y-5">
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
              <div className="grid grid-cols-2 gap-3">
                <SelectField
                  label="Type"
                  placeholder="All"
                  options={kindOptions}
                  {...field('kind')}
                />
                <SelectField
                  label="Status"
                  placeholder="All"
                  options={[
                    { value: 'posted', label: 'Posted' },
                    { value: 'pending', label: 'Pending' },
                  ]}
                  {...field('status')}
                />
                <TextField label="From" type="date" clearable {...field('from')} />
                <TextField label="To" type="date" clearable {...field('to')} />
              </div>
              <SelectField
                label="Order"
                value={params.get('order') ?? 'desc'}
                options={[
                  { value: 'desc', label: 'Newest first' },
                  { value: 'asc', label: 'Oldest first' },
                ]}
                onChange={(event) => set({ order: event.target.value === 'asc' ? 'asc' : '' })}
              />
              <div className="form-actions">
                <Button onClick={close} className="min-h-13">
                  {meta
                    ? `Show ${meta.total === 1 ? '1 result' : `${meta.total} results`}`
                    : 'Show'}
                </Button>
              </div>
            </div>
          )}
        </Drawer>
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
          <h2 className="sr-only">Entries</h2>
          <div className="mb-4 flex min-h-6 items-center justify-between gap-3 px-1 text-sm">
            <p role="status" className="text-muted">
              {meta!.total === 1 ? '1 transaction' : `${meta!.total} transactions`}
            </p>
            {filtered && (
              <button type="button" className="text-link" onClick={() => setParams({})}>
                Clear filters
              </button>
            )}
          </div>
          <TransactionList items={query.data.data} />
          <Pager meta={meta!} go={(page) => set({ page: String(page) })} />
        </div>
      )}
    </>
  );
}
