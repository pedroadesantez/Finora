import { matchRule, normalize, todayIn } from '@finora/finance';
import {
  createTransactionSchema,
  createTransferSchema,
  ENTRY_KINDS,
  OWNER_KINDS,
  type Party,
  type Transaction,
  type Transfer,
} from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useForm, useWatch, type FieldErrors, type Resolver } from 'react-hook-form';
import { Link } from 'react-router';
import type { z } from 'zod';
import { useToast } from '../components/toast';
import {
  Button,
  buttonClass,
  ConfirmDialog,
  EmptyState,
  LoadError,
  Loading,
  Notice,
  SelectField,
  TextAreaField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { showServerErrors } from '../lib/forms';
import { amountExample, parseAmount, toInput } from '../lib/money';
import {
  accountsQuery,
  categoriesQuery,
  categoryRulesQuery,
  partiesQuery,
  transferQuery,
  useRefreshRecords,
  useWorkspace,
} from '../lib/records';
import { cx } from '../lib/util';

export const kindLabels = {
  expense: 'Expense',
  income: 'Income',
  refund: 'Refund',
  transfer: 'Transfer',
  capital: 'Investments, assets and loans',
  contribution: 'Money from owner',
  withdrawal: 'Money to owner',
} as const;
export const isOwnerKind = (kind: string) => (OWNER_KINDS as readonly string[]).includes(kind);

/** Transfers and the owner's money have two known sides. */
const hasParty = (kind: string) => kind !== 'transfer' && !isOwnerKind(kind);
const partyLabels: Partial<Record<Values['kind'], string>> = {
  expense: 'Paid to',
  income: 'Received from',
  refund: 'Refund from',
};

const refundHint =
  'Money back for something you bought. It lowers your spending and is not income.';

interface Values {
  kind: (typeof ENTRY_KINDS)[number];
  /** The account of the entry, or the one a transfer leaves. */
  accountId: string;
  toAccountId: string;
  amount: string;
  receivedAmount: string;
  categoryId: string;
  date: string;
  pending: boolean;
  party: string;
  description: string;
  notes: string;
}
type Payload =
  | { type: 'transfer'; body: z.output<typeof createTransferSchema> }
  | { type: 'transaction'; body: z.output<typeof createTransactionSchema> };

/** Reads amounts in the person's format, then applies the same rules as the API. */
const resolverFor =
  (
    locale: string,
    needsReceived: (values: Values) => boolean,
  ): Resolver<Values, unknown, Payload> =>
  (values) => {
    const amount = parseAmount(values.amount, locale) ?? '';
    const common = {
      amount,
      date: values.date,
      status: values.pending ? 'pending' : 'posted',
      // The name says enough when nothing else was filled in.
      description: values.description.trim() || (hasParty(values.kind) ? values.party : ''),
      notes: values.notes.trim() || null,
    };
    const transfer = values.kind === 'transfer';
    const received = needsReceived(values);
    const result = transfer
      ? createTransferSchema.safeParse({
          ...common,
          fromAccountId: values.accountId,
          toAccountId: values.toAccountId,
          receivedAmount: received ? (parseAmount(values.receivedAmount, locale) ?? '') : null,
        })
      : createTransactionSchema.safeParse({
          ...common,
          kind: values.kind,
          accountId: values.accountId,
          categoryId: isOwnerKind(values.kind) ? null : values.categoryId || null,
          party: hasParty(values.kind) ? values.party.trim() || null : null,
        });
    if (result.success) {
      const payload = { type: transfer ? 'transfer' : 'transaction', body: result.data } as Payload;
      return { values: payload, errors: {} };
    }
    const errors: FieldErrors<Values> = {};
    for (const issue of result.error.issues) {
      const path = String(issue.path[0]);
      const name = (path === 'fromAccountId' ? 'accountId' : path) as keyof Values;
      errors[name] ??= { type: 'validation', message: issue.message };
    }
    return { values: {}, errors };
  };

/** Loads what the form needs, then shows it. */
export function EntryForm({ entry, close }: { entry?: Transaction; close: () => void }) {
  const { workspace } = useWorkspace();
  const accounts = useQuery(accountsQuery(workspace.id));
  const categories = useQuery(categoriesQuery(workspace.id));
  const transfer = useQuery({
    ...transferQuery(workspace.id, entry?.transferId ?? ''),
    enabled: Boolean(entry?.transferId),
  });
  const failed = [accounts, categories, transfer].find((query) => query.isError);
  if (failed) return <LoadError error={failed.error!} retry={failed.refetch} />;
  if (!accounts.data || !categories.data || (entry?.transferId && !transfer.data))
    return <Loading />;
  if (!accounts.data.some((account) => !account.archived)) {
    return (
      <EmptyState
        title="Add an account first"
        text="Every entry belongs to an account, such as your bank account or your wallet."
        action={
          <Link to="/accounts" className={buttonClass()} onClick={close}>
            Go to Accounts
          </Link>
        }
      />
    );
  }
  return <LoadedForm entry={entry} transfer={transfer.data} close={close} />;
}

function LoadedForm({
  entry,
  transfer,
  close,
}: {
  entry?: Transaction;
  transfer?: Transfer;
  close: () => void;
}) {
  const { workspace, isBusiness, settings, base } = useWorkspace();
  const { locale } = settings;
  const accounts = useQuery(accountsQuery(workspace.id)).data ?? [];
  const categories = useQuery(categoriesQuery(workspace.id)).data ?? [];
  const rules = useQuery(categoryRulesQuery(workspace.id)).data;
  const parties = useQuery(partiesQuery(workspace.id)).data ?? [];
  /** Someone picked the category, so rules leave it alone. */
  const [picked, setPicked] = useState(false);
  const refresh = useRefreshRecords();
  const toast = useToast();
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [deleting, setDeleting] = useState(false);
  const open = accounts.filter((account) => !account.archived);
  const currencyOf = (id: string) => accounts.find((account) => account.id === id)?.currency;
  const needsReceived = ({ accountId, toAccountId }: Pick<Values, 'accountId' | 'toAccountId'>) => {
    const [from, to] = [currencyOf(accountId), currencyOf(toAccountId)];
    return Boolean(from && to && from !== to);
  };

  const record = transfer ?? entry;
  const form = useForm<Values, unknown, Payload>({
    resolver: resolverFor(locale, needsReceived),
    defaultValues: {
      kind: entry?.kind ?? 'expense',
      accountId:
        transfer?.fromAccountId ?? entry?.accountId ?? (open.length === 1 ? open[0]!.id : ''),
      toAccountId: transfer?.toAccountId ?? '',
      amount: record ? toInput(record.amount.replace('-', ''), locale) : '',
      receivedAmount: transfer ? toInput(transfer.receivedAmount, locale) : '',
      categoryId: entry?.categoryId ?? '',
      date: record?.date ?? todayIn(settings.timezone),
      pending: record?.status === 'pending',
      party: entry?.party ?? '',
      description: record?.description ?? '',
      notes: record?.notes ?? '',
    },
  });
  const { errors, isSubmitting } = form.formState;
  const [kind, accountId, toAccountId, description, party] = useWatch({
    control: form.control,
    name: ['kind', 'accountId', 'toAccountId', 'description', 'party'],
  });
  const isTransfer = kind === 'transfer';
  const rule =
    record || picked || isTransfer || isOwnerKind(kind)
      ? null
      : matchRule(
          (rules ?? []).filter((r) => !r.categoryArchived),
          description.trim() || party,
          kind === 'income' ? 'income' : 'expense',
        );
  const ruleCategory = rule?.categoryId ?? '';
  const { setValue } = form;
  useEffect(() => {
    if (!record && !picked) setValue('categoryId', ruleCategory);
  }, [record, picked, kind, ruleCategory, setValue]);
  const typed = normalize(party);
  const known = hasParty(kind)
    ? parties
        .filter((p) => p.income === (kind === 'income') && normalize(p.name).includes(typed))
        .slice(0, 6)
    : [];
  const chooseParty = (choice: Party) => {
    setValue('party', choice.name);
    const usual = categories.find((c) => c.id === choice.categoryId && !c.archived);
    // What someone picked, or a rule found, is worth more than a guess.
    if (usual && !picked && !ruleCategory) {
      setPicked(true);
      setValue('categoryId', usual.id);
    }
  };
  const changeKind = () => {
    setPicked(false);
    setValue('categoryId', '');
  };
  const currency = currencyOf(accountId);
  const toCurrency = currencyOf(toAccountId);
  const path = `${base}/${isTransfer ? 'transfers' : 'transactions'}`;

  const submit = form.handleSubmit(async ({ body }) => {
    try {
      if (record) {
        await api(`${path}/${record.id}`, {
          method: 'PUT',
          body: { ...body, version: record.version },
        });
      } else {
        await api(path, { method: 'POST', body, idempotencyKey });
      }
      await refresh();
      toast(record ? 'Changes saved' : `${kindLabels[kind]} saved`);
      close();
    } catch (error) {
      showServerErrors(form, error, { fromAccountId: 'accountId' });
    }
  });
  const remove = async () => {
    setDeleting(true);
    try {
      await api(`${path}/${record!.id}?version=${record!.version}`, { method: 'DELETE' });
      await refresh();
      toast(isTransfer ? 'Transfer deleted' : 'Transaction deleted');
      close();
    } catch (error) {
      setDeleting(false);
      showServerErrors(form, error);
    }
  };

  const accountOptions = open.map((account) => ({
    value: account.id,
    label: `${account.name} (${account.currency})`,
  }));
  const categoryKind = kind === 'income' ? 'income' : 'expense';
  const categoryOptions = categories
    .filter((c) => c.kind === categoryKind && (!c.archived || c.id === entry?.categoryId))
    .map((c) => ({ value: c.id, label: c.name }));
  // A transfer has two sides, so an existing entry cannot turn into one, or back.
  const kinds = ENTRY_KINDS.filter(
    // Capital entries come from an investment, asset or loan.
    (k) =>
      k !== 'capital' &&
      (isBusiness || !isOwnerKind(k)) &&
      (!entry || (k === 'transfer') === (entry.kind === 'transfer')),
  );

  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      {kinds.length > 1 && isBusiness && (
        <SelectField
          label="Type"
          options={kinds.map((value) => ({ value, label: kindLabels[value] }))}
          hint={
            isOwnerKind(kind)
              ? 'Your own money going into or out of the business. It is not income or an expense.'
              : kind === 'refund'
                ? refundHint
                : undefined
          }
          {...form.register('kind', { onChange: changeKind })}
        />
      )}
      {kinds.length > 1 && !isBusiness && (
        <fieldset>
          <legend className="sr-only">Type</legend>
          <div className="flex rounded-full bg-sunken p-1">
            {kinds.map((value) => (
              <label
                key={value}
                className={cx(
                  'grid min-h-10 flex-1 cursor-pointer place-items-center rounded-full px-1 text-sm font-semibold transition-colors has-focus-visible:outline-2 has-focus-visible:outline-accent',
                  kind === value ? 'bg-surface text-ink shadow-xs' : 'text-muted',
                )}
              >
                <input
                  type="radio"
                  value={value}
                  className="sr-only"
                  {...form.register('kind', { onChange: changeKind })}
                />
                {kindLabels[value]}
              </label>
            ))}
          </div>
          {kind === 'refund' && <p className="mt-1.5 text-sm text-muted">{refundHint}</p>}
        </fieldset>
      )}
      <TextField
        prominent
        label={currency ? `Amount (${currency})` : 'Amount'}
        inputMode="decimal"
        autoComplete="off"
        placeholder={amountExample(currency ?? workspace.baseCurrency, locale)}
        error={errors.amount?.message}
        {...form.register('amount')}
      />
      <SelectField
        label={isTransfer ? 'From account' : 'Account'}
        placeholder="Choose an account"
        options={accountOptions}
        error={errors.accountId?.message}
        {...form.register('accountId')}
      />
      {isTransfer && (
        <SelectField
          label="To account"
          placeholder="Choose an account"
          options={accountOptions}
          error={errors.toAccountId?.message}
          {...form.register('toAccountId')}
        />
      )}
      {isTransfer && needsReceived({ accountId, toAccountId }) && (
        <TextField
          label={`Amount received (${toCurrency})`}
          inputMode="decimal"
          autoComplete="off"
          hint={`What arrived in ${toCurrency}, after the bank converted it.`}
          error={errors.receivedAmount?.message}
          {...form.register('receivedAmount')}
        />
      )}
      {hasParty(kind) && (
        <div>
          <TextField
            label={`${partyLabels[kind]} (optional)`}
            autoComplete="off"
            maxLength={80}
            error={errors.party?.message}
            {...form.register('party')}
          />
          {known.length > 0 && !known.some((p) => normalize(p.name) === typed) && (
            <div
              role="group"
              aria-label="Names you used before"
              className="-mx-5 mt-2 flex gap-2 overflow-x-auto px-5 no-scrollbar"
            >
              {known.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => chooseParty(p)}
                  className="min-h-10 shrink-0 rounded-full bg-sunken px-4 text-sm font-medium active:opacity-60"
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <TextField
        label="Description"
        hint={
          hasParty(kind)
            ? 'What it was for. You can leave it out if you fill in the name.'
            : undefined
        }
        autoComplete="off"
        maxLength={140}
        error={errors.description?.message}
        {...form.register('description')}
      />
      {!isTransfer && !isOwnerKind(kind) && (
        <SelectField
          label="Category"
          placeholder="No category"
          options={categoryOptions}
          error={errors.categoryId?.message}
          hint={rule ? `Chosen by your rule for “${rule.match}”.` : undefined}
          {...form.register('categoryId', { onChange: () => setPicked(true) })}
        />
      )}
      <TextField label="Date" type="date" error={errors.date?.message} {...form.register('date')} />
      <label className="flex min-h-11 items-center gap-3 px-1">
        <input
          type="checkbox"
          className="size-5 shrink-0 accent-accent"
          {...form.register('pending')}
        />
        <span>
          <span className="font-medium">Pending</span>
          <span className="block text-sm text-muted">Not part of your balance or totals yet.</span>
        </span>
      </label>
      <TextAreaField
        label="Notes (optional)"
        maxLength={1000}
        error={errors.notes?.message}
        {...form.register('notes')}
      />
      <div className="form-actions">
        <Button type="submit" busy={isSubmitting} disabled={deleting} className="min-h-13">
          {record ? 'Save changes' : `Save ${kindLabels[kind].toLowerCase()}`}
        </Button>
        {record && (
          <ConfirmDialog
            trigger={
              <Button variant="secondary" busy={deleting} disabled={isSubmitting}>
                Delete
              </Button>
            }
            title={isTransfer ? 'Delete this transfer?' : 'Delete this transaction?'}
            description={
              isTransfer
                ? 'Both sides are removed and both balances change.'
                : 'It is removed and the account balance changes.'
            }
            action="Delete"
            onConfirm={remove}
          />
        )}
      </div>
    </form>
  );
}
