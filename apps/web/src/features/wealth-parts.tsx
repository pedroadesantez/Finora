import type { Account, Category } from '@finora/shared';
import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import type { UseFormRegisterReturn } from 'react-hook-form';
import { Link } from 'react-router';
import {
  ConfirmDialog,
  LoadError,
  Loading,
  Notice,
  SelectField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { useAct } from '../lib/forms';
import { amountExample, formatMoney, parseAmount } from '../lib/money';
import { accountsQuery, categoriesQuery, useWorkspace } from '../lib/records';
import { cx } from '../lib/util';

/* What the investment, asset and loan pages share. */

export function MissingRates({ currencies }: { currencies: string[] }) {
  if (currencies.length === 0) return null;
  return (
    <div className="mb-8">
      <Notice>
        Amounts in {new Intl.ListFormat('en').format(currencies)} are left out of the totals,
        because no exchange rate covers them.{' '}
        <Link to="/settings/exchange-rates" className="font-semibold underline">
          Add a rate
        </Link>
      </Notice>
    </div>
  );
}

/** A gain or loss. The sign says it, the colour only repeats it. */
export function Gain({ amount, currency }: { amount: string; currency: string }) {
  const { settings } = useWorkspace();
  const tone = amount.startsWith('-') ? 'text-danger' : /[1-9]/.test(amount) ? 'text-positive' : '';
  return (
    <span className={cx('tabular-nums', tone)}>
      {formatMoney(amount, currency, settings.locale, true)}
    </span>
  );
}

/** A select cannot show a saved value before its options are there, so forms wait for both lists. */
export function WithLists({
  children,
}: {
  children: (lists: { accounts: Account[]; categories: Category[] }) => ReactNode;
}) {
  const { workspace } = useWorkspace();
  const accounts = useQuery(accountsQuery(workspace.id));
  const categories = useQuery(categoriesQuery(workspace.id));
  const failed = [accounts, categories].find((query) => query.isError && !query.data);
  if (failed) return <LoadError error={failed.error!} retry={failed.refetch} />;
  if (!accounts.data || !categories.data) return <Loading />;
  return children({
    accounts: accounts.data.filter((a) => !a.archived),
    categories: categories.data.filter((c) => !c.archived),
  });
}

/** Text of an optional amount: null when empty, and never silently null when unreadable. */
export const optionalAmount = (text: string, locale: string) =>
  text.trim() ? (parseAmount(text, locale) ?? '') : null;

const differs = (accounts: Account[], accountId: string, currency: string) => {
  const account = accounts.find((a) => a.id === accountId);
  return account && account.currency !== currency ? account.currency : null;
};
/** The account part of a request. The second amount counts only while its field is on screen. */
export const accountPart = (
  values: { accountId: string; accountAmount: string },
  accounts: Account[],
  currency: string,
  locale: string,
  partly = false,
) => ({
  accountId: values.accountId || null,
  accountAmount:
    values.accountId && (partly || differs(accounts, values.accountId, currency))
      ? optionalAmount(values.accountAmount, locale)
      : null,
});

export function AccountFields({
  accounts,
  accountId,
  currency,
  label,
  none,
  amountLabel,
  partly,
  account,
  amount,
  errors,
}: {
  accounts: Account[];
  accountId: string;
  /** Currency of the investment, asset or loan. */
  currency: string;
  label: string;
  /** What it means to choose no account. */
  none: string;
  amountLabel: string;
  /** The account may have paid only a part. */
  partly?: boolean;
  account: UseFormRegisterReturn;
  amount: UseFormRegisterReturn;
  errors: { accountId?: { message?: string }; accountAmount?: { message?: string } };
}) {
  const { settings } = useWorkspace();
  const other = differs(accounts, accountId, currency);
  return (
    <>
      <SelectField
        label={label}
        placeholder={none}
        options={accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` }))}
        error={errors.accountId?.message}
        {...account}
      />
      {accountId && (other || partly) && (
        <TextField
          label={`${amountLabel} (${other ?? currency})`}
          inputMode="decimal"
          autoComplete="off"
          placeholder={amountExample(other ?? currency, settings.locale)}
          hint={
            other
              ? `The amount on your statement, in ${other}.`
              : 'Leave empty if it paid the whole cost.'
          }
          error={errors.accountAmount?.message}
          {...amount}
        />
      )}
    </>
  );
}

export function CategoryField({
  categories,
  kind,
  field,
  error,
}: {
  categories: Category[];
  kind: Category['kind'];
  field: UseFormRegisterReturn;
  error?: string;
}) {
  return (
    <SelectField
      label="Category"
      placeholder="No category"
      options={categories
        .filter((c) => c.kind === kind)
        .map((c) => ({ value: c.id, label: c.name }))}
      error={error}
      {...field}
    />
  );
}

/** Past entries with a way to remove mistakes. */
export function History<T extends { id: string }>({
  title,
  query,
  path,
  empty,
  describe,
  note,
}: {
  title: string;
  query: UseQueryResult<T[]>;
  /** Address of the list; an item is removed under its id. */
  path: string;
  empty: string;
  describe: (item: T) => { title: string; detail: string };
  /** What else happens when an item is removed. */
  note: string;
}) {
  const { canWrite } = useWorkspace();
  const { act, busy } = useAct();
  return (
    <section className="mt-10">
      <h3 className="text-lg font-semibold">{title}</h3>
      {query.isPending ? (
        <Loading />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : query.data.length === 0 ? (
        <p className="mt-2 text-muted">{empty}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {query.data.map((item) => {
            const text = describe(item);
            return (
              <li key={item.id} className="flex min-h-14 items-center gap-3 py-2">
                <span className="min-w-0 flex-1 break-words tabular-nums">
                  {text.title}
                  <span className="block text-sm text-muted">{text.detail}</span>
                </span>
                {canWrite && (
                  <ConfirmDialog
                    trigger={
                      <button
                        type="button"
                        aria-label={`Remove ${text.title}`}
                        disabled={busy}
                        className="grid size-11 shrink-0 place-items-center rounded-lg text-muted hover:bg-sunken hover:text-ink"
                      >
                        <Trash2 size={18} aria-hidden />
                      </button>
                    }
                    title="Remove this entry?"
                    description={note}
                    action="Remove"
                    onConfirm={() =>
                      act(() => api(`${path}/${item.id}`, { method: 'DELETE' }), 'Entry removed')
                    }
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function Figures({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="mb-8 flex flex-wrap gap-x-14 gap-y-4">
      {items.map(({ label, value }, i) => (
        <div key={label}>
          <dt className="text-muted">{label}</dt>
          <dd
            className={cx(
              'font-semibold tracking-tight tabular-nums',
              i === 0 ? 'text-4xl' : 'text-2xl leading-10',
            )}
          >
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
