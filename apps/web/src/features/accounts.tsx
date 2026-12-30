import { isZero, negate, todayIn } from '@finora/finance';
import {
  ACCOUNT_TYPES,
  accountType,
  createAccountSchema,
  type Account,
  type AccountTypeCode,
} from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import {
  Banknote,
  CreditCard,
  Landmark,
  Pencil,
  PiggyBank,
  Plus,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useForm, useWatch, type FieldErrors, type Resolver } from 'react-hook-form';
import { Link } from 'react-router';
import type { z } from 'zod';
import { useToast } from '../components/toast';
import {
  Button,
  ConfirmDialog,
  Drawer,
  EmptyState,
  GroupTitle,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  RowIcon,
  SelectField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { showServerErrors } from '../lib/forms';
import { amountExample, formatMoney, parseAmount, toInput } from '../lib/money';
import { accountsQuery, useRefreshRecords, useWorkspace } from '../lib/records';
import { currencyOptions } from '../lib/util';

interface Values {
  name: string;
  type: AccountTypeCode;
  currency: string;
  institution: string;
  /** What the person has, or for a credit card what they owe. */
  openingBalance: string;
  openingDate: string;
}
const owes = (type: AccountTypeCode) => accountType(type).class === 'liability';
/** People enter a debt as a positive number; the API stores it as a negative balance. */
const flip = (amount: string, type: AccountTypeCode) =>
  owes(type) && !isZero(amount) ? negate(amount) : amount;

const resolverFor =
  (locale: string): Resolver<Values, unknown, z.output<typeof createAccountSchema>> =>
  (values) => {
    const amount = parseAmount(values.openingBalance || '0', locale);
    const result = createAccountSchema.safeParse({
      ...values,
      institution: values.institution.trim() || null,
      openingBalance: amount === null ? '' : flip(amount, values.type),
    });
    if (result.success) return { values: result.data, errors: {} };
    const errors: FieldErrors<Values> = {};
    for (const { path, message } of result.error.issues) {
      errors[path[0] as keyof Values] ??= { type: 'validation', message };
    }
    return { values: {}, errors };
  };

function AccountForm({ account, close }: { account?: Account; close: () => void }) {
  const { workspace, settings, base } = useWorkspace();
  const { locale, timezone } = settings;
  const refresh = useRefreshRecords();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const form = useForm<Values, unknown, z.output<typeof createAccountSchema>>({
    resolver: resolverFor(locale),
    defaultValues: {
      name: account?.name ?? '',
      type: account?.type ?? 'checking',
      currency: account?.currency ?? workspace.baseCurrency,
      institution: account?.institution ?? '',
      openingBalance: account ? toInput(flip(account.openingBalance, account.type), locale) : '',
      openingDate: account?.openingDate ?? todayIn(timezone),
    },
  });
  const { errors, isSubmitting } = form.formState;
  const [type, currency] = useWatch({ control: form.control, name: ['type', 'currency'] });

  const act = async (work: Promise<unknown>, message: string) => {
    setBusy(true);
    try {
      await work;
      await refresh();
      toast(message);
      close();
    } catch (error) {
      setBusy(false);
      showServerErrors(form, error);
    }
  };
  const submit = form.handleSubmit(async (values) => {
    const { name, institution, openingBalance, openingDate } = values;
    await act(
      account
        ? api(`${base}/accounts/${account.id}`, {
            method: 'PATCH',
            body: {
              name,
              institution,
              version: account.version,
              ...(!account.archived && { openingBalance, openingDate }),
            },
          })
        : api(`${base}/accounts`, { method: 'POST', body: values }),
      account ? 'Changes saved' : 'Account added',
    );
  });
  const setArchived = (archived: boolean) =>
    act(
      api(`${base}/accounts/${account!.id}`, {
        method: 'PATCH',
        body: { archived, version: account!.version },
      }),
      archived ? 'Account archived' : 'Account restored',
    );

  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <TextField
        label="Account name"
        autoComplete="off"
        placeholder="For example, Daily account"
        error={errors.name?.message}
        {...form.register('name')}
      />
      {account ? (
        <p className="text-muted">
          {accountType(account.type).name} in {account.currency}. The type and currency cannot be
          changed.
        </p>
      ) : (
        <>
          <SelectField
            label="Type"
            options={ACCOUNT_TYPES.map((t) => ({ value: t.code, label: t.name }))}
            error={errors.type?.message}
            {...form.register('type')}
          />
          <SelectField
            label="Currency"
            options={currencyOptions}
            hint="This cannot be changed later."
            error={errors.currency?.message}
            {...form.register('currency')}
          />
        </>
      )}
      <TextField
        label="Bank or provider (optional)"
        autoComplete="off"
        error={errors.institution?.message}
        {...form.register('institution')}
      />
      {!account?.archived && (
        <>
          <TextField
            label={
              owes(type)
                ? `Amount owed at the start (${currency})`
                : `Opening balance (${currency})`
            }
            hint="Leave empty for zero."
            inputMode="decimal"
            autoComplete="off"
            placeholder={amountExample(currency, locale)}
            error={errors.openingBalance?.message}
            {...form.register('openingBalance')}
          />
          <TextField
            label="Balance as of"
            type="date"
            hint="Record only transactions from this day on. Earlier ones are already in the balance."
            error={errors.openingDate?.message}
            {...form.register('openingDate')}
          />
        </>
      )}
      <div className="form-actions">
        <Button type="submit" busy={isSubmitting || busy}>
          {account ? 'Save changes' : 'Add account'}
        </Button>
        {account && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => setArchived(!account.archived)}
          >
            {account.archived ? 'Restore' : 'Archive'}
          </Button>
        )}
        {account && account.entryCount === 0 && (
          <ConfirmDialog
            trigger={
              <Button variant="secondary" disabled={busy}>
                Delete
              </Button>
            }
            title="Delete this account?"
            description={`“${account.name}” has no transactions. Its opening balance leaves your totals.`}
            action="Delete"
            onConfirm={() =>
              act(
                api(`${base}/accounts/${account.id}?version=${account.version}`, {
                  method: 'DELETE',
                }),
                'Account deleted',
              )
            }
          />
        )}
      </div>
    </form>
  );
}

export function AddAccount() {
  return (
    <Drawer
      title="Add account"
      trigger={
        <Button>
          <Plus size={20} aria-hidden /> Add account
        </Button>
      }
    >
      {(close) => <AccountForm close={close} />}
    </Drawer>
  );
}

const icons: Record<AccountTypeCode, LucideIcon> = {
  checking: Landmark,
  savings: PiggyBank,
  cash: Banknote,
  e_wallet: Wallet,
  credit_card: CreditCard,
};

function AccountGroup({ title, items }: { title: string; items: Account[] }) {
  const { settings, canWrite } = useWorkspace();
  if (items.length === 0) return null;
  return (
    <section className="mb-7">
      <GroupTitle title={title} />
      <ul className="panel rows">
        {items.map((account) => {
          const owed = account.class === 'liability' && !account.archived;
          const show = (amount: string) => formatMoney(amount, account.currency, settings.locale);
          return (
            <li key={account.id} className="flex items-start gap-3 py-4">
              <RowIcon Icon={icons[account.type]} />
              <div className="min-w-0 flex-1">
                <Link
                  to={`/transactions?accountId=${account.id}`}
                  className="-my-2 block py-2 font-medium break-words"
                >
                  {account.name}
                </Link>
                <p className="text-[0.8125rem] break-words text-muted">
                  {accountType(account.type).name}
                  {account.institution && ` · ${account.institution}`}
                </p>
                <p className="figure-md mt-1.5">
                  {show(owed ? flip(account.balance, account.type) : account.balance)}
                </p>
                {!isZero(account.pending) && (
                  <p className="text-[0.8125rem] text-muted tabular-nums">
                    {formatMoney(account.pending, account.currency, settings.locale, true)} pending
                  </p>
                )}
              </div>
              {canWrite && (
                <Drawer
                  title="Edit account"
                  trigger={
                    <button
                      type="button"
                      aria-label={`Edit ${account.name}`}
                      className="icon-button -mr-2"
                    >
                      <Pencil size={18} aria-hidden />
                    </button>
                  }
                >
                  {(close) => <AccountForm account={account} close={close} />}
                </Drawer>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function AccountsPage() {
  const { workspace, canWrite } = useWorkspace();
  const query = useQuery(accountsQuery(workspace.id));
  const accounts = query.data ?? [];
  const open = accounts.filter((account) => !account.archived);
  return (
    <div>
      <PageHeader title="Accounts" action={canWrite && accounts.length > 0 && <AddAccount />} />
      {query.isPending ? (
        <Loading label="Loading accounts" />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : accounts.length === 0 ? (
        <EmptyState
          title="Add your first account"
          text="Start with the account you use most. Enter today's balance, and Finora keeps it up to date from your transactions."
          action={canWrite && <AddAccount />}
        />
      ) : (
        <>
          <AccountGroup title="What you have" items={open.filter((a) => a.class === 'asset')} />
          <AccountGroup title="What you owe" items={open.filter((a) => a.class === 'liability')} />
          <AccountGroup title="Archived" items={accounts.filter((a) => a.archived)} />
        </>
      )}
    </div>
  );
}
