import { todayIn } from '@finora/finance';
import {
  createCategorySchema,
  exchangeRateInputSchema,
  PURPOSES,
  type Category,
} from '@finora/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Pencil, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { useToast } from '../components/toast';
import {
  Button,
  ConfirmDialog,
  Drawer,
  LoadError,
  Loading,
  Notice,
  Section,
  SelectField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { showServerErrors } from '../lib/forms';
import { formatDate, parseAmount, toInput } from '../lib/money';
import { categoriesQuery, ratesQuery, useRefreshRecords, useWorkspace } from '../lib/records';
import { currencyOptions } from '../lib/util';

const iconButton = 'icon-button';

const purposes = { need: 'Essential', want: 'Extra', future: 'For your future' };

/** Runs a change, reloads the records and says how it went. */
function useChange() {
  const refresh = useRefreshRecords();
  const toast = useToast();
  return useMutation({
    mutationFn: ({
      path,
      method,
      body,
    }: {
      path: string;
      method: 'PATCH' | 'DELETE';
      body?: object;
      done: string;
    }) => api(path, { method, body }),
    onSuccess: async (_data, { done }) => {
      await refresh();
      toast(done);
    },
    onError: (error) => toast(error.message, 'error'),
  });
}

function CategoryForm({ category, close }: { category?: Category; close?: () => void }) {
  const { base, isBusiness } = useWorkspace();
  const refresh = useRefreshRecords();
  const toast = useToast();
  // An empty choice in the list means that nobody decided yet.
  const schema = createCategorySchema.extend({
    purpose: z.enum(['', ...PURPOSES]).transform((value) => value || null),
  });
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: category?.name ?? '',
      kind: category?.kind ?? 'expense',
      purpose: category?.purpose ?? ('' as const),
    },
  });
  const kindNow = useWatch({ control: form.control, name: 'kind' });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async ({ name, kind, purpose }) => {
    try {
      if (category)
        await api(`${base}/categories/${category.id}`, {
          method: 'PATCH',
          body: { name, purpose },
        });
      else await api(`${base}/categories`, { method: 'POST', body: { name, kind, purpose } });
      await refresh();
      toast(category ? 'Changes saved' : 'Category added');
      form.reset({ name: '', kind, purpose: '' });
      close?.();
    } catch (error) {
      showServerErrors(form, error);
    }
  });
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <TextField
        label="Category name"
        autoComplete="off"
        error={errors.name?.message}
        {...form.register('name')}
      />
      {!category && (
        <SelectField
          label="Used for"
          options={[
            { value: 'expense', label: 'Expenses and refunds' },
            { value: 'income', label: 'Income' },
          ]}
          {...form.register('kind')}
        />
      )}
      {kindNow === 'expense' && !isBusiness && (
        <SelectField
          label="What it is for"
          placeholder="Not sorted yet"
          options={Object.entries(purposes).map(([value, label]) => ({ value, label }))}
          hint="Insights uses this to tell whether your money is well spent."
          {...form.register('purpose')}
        />
      )}
      <Button type="submit" busy={isSubmitting} className="min-h-13 w-full">
        {category ? 'Save changes' : 'Add category'}
      </Button>
    </form>
  );
}

function CategoryRow({ category }: { category: Category }) {
  const { base, canWrite, isBusiness } = useWorkspace();
  const change = useChange();
  const { id, name, kind, purpose, archived, entryCount } = category;
  const path = `${base}/categories/${id}`;
  return (
    <li className="flex min-h-14 items-center gap-1">
      <span className="min-w-0 flex-1 py-2">
        <span className="block truncate">{name}</span>
        <span className="block truncate text-[0.8125rem] text-muted">
          {[
            archived && 'Archived',
            kind === 'expense' && !isBusiness && (purpose ? purposes[purpose] : 'Not sorted yet'),
            entryCount > 0 && (entryCount === 1 ? '1 entry' : `${entryCount} entries`),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      {canWrite && (
        <>
          <Drawer
            title="Edit category"
            trigger={
              <button type="button" aria-label={`Edit ${name}`} className={iconButton}>
                <Pencil size={18} aria-hidden />
              </button>
            }
          >
            {(close) => <CategoryForm category={category} close={close} />}
          </Drawer>
          {entryCount === 0 && !archived ? (
            <ConfirmDialog
              trigger={
                <button type="button" aria-label={`Delete ${name}`} className={iconButton}>
                  <Trash2 size={18} aria-hidden />
                </button>
              }
              title={`Delete “${name}”?`}
              description="No transactions use it."
              action="Delete"
              onConfirm={() => change.mutate({ path, method: 'DELETE', done: 'Category deleted' })}
            />
          ) : (
            <button
              type="button"
              aria-label={`${archived ? 'Restore' : 'Archive'} ${name}`}
              disabled={change.isPending}
              onClick={() =>
                change.mutate({
                  path,
                  method: 'PATCH',
                  body: { archived: !archived },
                  done: archived ? 'Category restored' : 'Category archived',
                })
              }
              className={iconButton}
            >
              {archived ? (
                <ArchiveRestore size={18} aria-hidden />
              ) : (
                <Archive size={18} aria-hidden />
              )}
            </button>
          )}
        </>
      )}
    </li>
  );
}

export function CategoriesPage() {
  const { workspace, canWrite } = useWorkspace();
  const query = useQuery(categoriesQuery(workspace.id));
  const group = (kind: Category['kind'], title: string, description?: ReactNode) => (
    <Section title={title} description={description as string}>
      <ul className="rows">
        {query.data
          ?.filter((c) => c.kind === kind)
          .map((c) => (
            <CategoryRow key={c.id} category={c} />
          ))}
      </ul>
    </Section>
  );
  return (
    <>
      <title>Categories · Finora</title>
      {canWrite && (
        <Section title="Add a category" description="Categories group your spending and income.">
          <CategoryForm />
        </Section>
      )}
      {query.isPending ? (
        <Loading label="Loading categories" />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : (
        <>
          {group(
            'expense',
            'Expenses',
            'Archive a category to stop using it and keep its history.',
          )}
          {group('income', 'Income')}
        </>
      )}
    </>
  );
}

function RateForm() {
  const { workspace, settings, base } = useWorkspace();
  const { locale, timezone } = settings;
  const refresh = useRefreshRecords();
  const toast = useToast();
  const schema = z
    .object({
      fromCurrency: z.string(),
      toCurrency: z.string(),
      rate: z.string(),
      date: z.string(),
    })
    .transform((values) => ({ ...values, rate: parseAmount(values.rate, locale) ?? '' }))
    .pipe(exchangeRateInputSchema);
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      fromCurrency: workspace.baseCurrency === 'USD' ? 'EUR' : 'USD',
      toCurrency: workspace.baseCurrency,
      rate: '',
      date: todayIn(timezone),
    },
  });
  const { errors, isSubmitting } = form.formState;
  const [from, to] = useWatch({ control: form.control, name: ['fromCurrency', 'toCurrency'] });
  const submit = form.handleSubmit(async (body) => {
    try {
      await api(`${base}/exchange-rates`, { method: 'PUT', body });
      await refresh();
      toast('Exchange rate saved');
      form.resetField('rate');
    } catch (error) {
      showServerErrors(form, error);
    }
  });
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <SelectField
        label="From"
        options={currencyOptions}
        error={errors.fromCurrency?.message}
        {...form.register('fromCurrency')}
      />
      <SelectField
        label="To"
        options={currencyOptions}
        error={errors.toCurrency?.message}
        {...form.register('toCurrency')}
      />
      <TextField
        label={`1 ${from} in ${to}`}
        inputMode="decimal"
        autoComplete="off"
        placeholder={toInput('1.25', locale)}
        error={errors.rate?.message}
        {...form.register('rate')}
      />
      <TextField
        label="Valid from"
        type="date"
        error={errors.date?.message}
        {...form.register('date')}
      />
      <Button type="submit" busy={isSubmitting} className="min-h-13 w-full">
        Save rate
      </Button>
    </form>
  );
}

export function ExchangeRatesPage() {
  const { workspace, settings, base, canWrite } = useWorkspace();
  const query = useQuery(ratesQuery(workspace.id));
  const change = useChange();
  return (
    <>
      <title>Exchange rates · Finora</title>
      {canWrite && (
        <Section
          title="Add a rate"
          description={`Used to show other currencies in ${workspace.baseCurrency}. Each amount uses the latest rate on or before its date.`}
        >
          <RateForm />
        </Section>
      )}
      <Section title="Saved rates" description="Saving a rate again for the same day replaces it.">
        {query.isPending ? (
          <Loading label="Loading rates" />
        ) : query.isError ? (
          <LoadError error={query.error} retry={query.refetch} />
        ) : query.data.length === 0 ? (
          <p className="text-muted">
            None yet. You need them only if you use more than one currency.
          </p>
        ) : (
          <ul className="rows">
            {query.data.map((rate) => {
              const label = `1 ${rate.fromCurrency} = ${toInput(rate.rate, settings.locale)} ${rate.toCurrency}`;
              return (
                <li key={rate.id} className="flex min-h-14 items-center gap-3">
                  <span className="flex-1 tabular-nums">
                    {label}
                    <span className="block text-sm text-muted">
                      From {formatDate(rate.date, settings.locale)}
                    </span>
                  </span>
                  {canWrite && (
                    <ConfirmDialog
                      trigger={
                        <button type="button" aria-label={`Delete ${label}`} className={iconButton}>
                          <Trash2 size={18} aria-hidden />
                        </button>
                      }
                      title="Delete this rate?"
                      description="Totals that used it will use an earlier rate, or leave those amounts out if there is none."
                      action="Delete"
                      onConfirm={() =>
                        change.mutate({
                          path: `${base}/exchange-rates/${rate.id}`,
                          method: 'DELETE',
                          done: 'Exchange rate deleted',
                        })
                      }
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </>
  );
}
