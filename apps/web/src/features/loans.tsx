import { compare, isZero, sum, todayIn, toMoney } from '@finora/finance';
import {
  createLoanEntrySchema,
  createLoanSchema,
  LOAN_TYPES,
  type Account,
  type Category,
  type Loan,
} from '@finora/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import {
  Button,
  ConfirmDialog,
  Drawer,
  EmptyState,
  LoadError,
  Loading,
  Meter,
  Notice,
  PageHeader,
  SelectField,
  TextAreaField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { checkedBy, orNull, showServerErrors, useAct } from '../lib/forms';
import {
  amountExample,
  formatDate,
  formatMoney,
  formatNumber,
  parseAmount,
  toInput,
} from '../lib/money';
import { loanEntriesQuery, loansQuery, useWorkspace } from '../lib/records';
import { currencyOptions } from '../lib/util';
import {
  AccountFields,
  accountPart,
  CategoryField,
  Figures,
  History,
  MissingRates,
  optionalAmount,
  WithLists,
} from './wealth-parts';

const typeOptions = LOAN_TYPES.map((t) => ({ value: t.code, label: t.name }));
const typeName = (code: Loan['type']) => LOAN_TYPES.find((t) => t.code === code)!.name;

function LoanFields({
  loan,
  accounts,
  close,
}: {
  loan?: Loan;
  accounts: Account[];
  close: () => void;
}) {
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const { act, busy } = useAct(close);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const schema = z
    .object({
      name: z.string(),
      type: z.string(),
      lender: z.string(),
      currency: z.string(),
      amount: z.string(),
      startsOn: z.string(),
      yearlyRate: z.string(),
      monthlyPayment: z.string(),
      accountId: z.string(),
      accountAmount: z.string(),
      notes: z.string(),
    })
    .transform((v) => ({
      ...v,
      ...accountPart(v, accounts, v.currency, locale),
      lender: orNull(v.lender),
      amount: parseAmount(v.amount, locale) ?? '',
      yearlyRate: optionalAmount(v.yearlyRate, locale),
      monthlyPayment: optionalAmount(v.monthlyPayment, locale),
      notes: orNull(v.notes),
    }))
    .pipe(checkedBy(createLoanSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: loan?.name ?? '',
      type: loan?.type ?? 'mortgage',
      lender: loan?.lender ?? '',
      currency: loan?.currency ?? workspace.baseCurrency,
      amount: loan ? toInput(loan.amount, locale) : '',
      startsOn: loan?.startsOn ?? todayIn(settings.timezone),
      yearlyRate: loan?.yearlyRate ? toInput(loan.yearlyRate, locale) : '',
      monthlyPayment: loan?.monthlyPayment ? toInput(loan.monthlyPayment, locale) : '',
      accountId: '',
      accountAmount: '',
      notes: loan?.notes ?? '',
    },
  });
  const { errors } = form.formState;
  const [currency, accountId] = useWatch({
    control: form.control,
    name: ['currency', 'accountId'],
  });
  const fail = (error: unknown) => showServerErrors(form, error);
  const path = `${base}/loans${loan ? `/${loan.id}` : ''}`;
  const submit = form.handleSubmit((body) => {
    const { name, type, lender, yearlyRate, monthlyPayment, notes } = body;
    return act(
      () =>
        loan
          ? api(path, {
              method: 'PATCH',
              body: {
                name,
                type,
                lender,
                yearlyRate,
                monthlyPayment,
                notes,
                version: loan.version,
              },
            })
          : api(path, { method: 'POST', body, idempotencyKey }),
      loan ? 'Changes saved' : 'Loan added',
      fail,
    );
  });
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <TextField
        label="Name"
        autoComplete="off"
        placeholder="For example, Home mortgage"
        error={errors.name?.message}
        {...form.register('name')}
      />
      <SelectField
        label="Type"
        options={typeOptions}
        error={errors.type?.message}
        {...form.register('type')}
      />
      <TextField
        label="Lender (optional)"
        autoComplete="off"
        error={errors.lender?.message}
        {...form.register('lender')}
      />
      {!loan && (
        <>
          <SelectField
            label="Currency"
            options={currencyOptions}
            error={errors.currency?.message}
            {...form.register('currency')}
          />
          <TextField
            label={`Amount owed (${currency})`}
            inputMode="decimal"
            autoComplete="off"
            placeholder={amountExample(currency, locale)}
            hint="For a loan you already have, what is still owed on the date below."
            error={errors.amount?.message}
            {...form.register('amount')}
          />
          <TextField
            label="Owed on"
            type="date"
            error={errors.startsOn?.message}
            {...form.register('startsOn')}
          />
          <AccountFields
            accounts={accounts}
            accountId={accountId}
            currency={currency}
            label="Money received in"
            none="No account, or I already had the loan"
            amountLabel="Amount that arrived"
            account={form.register('accountId')}
            amount={form.register('accountAmount')}
            errors={errors}
          />
        </>
      )}
      <TextField
        label="Interest per year in % (optional)"
        inputMode="decimal"
        autoComplete="off"
        error={errors.yearlyRate?.message}
        {...form.register('yearlyRate')}
      />
      <TextField
        label={`Monthly payment (${currency}, optional)`}
        inputMode="decimal"
        autoComplete="off"
        placeholder={amountExample(currency, locale)}
        hint="With both, Finora estimates when the loan ends."
        error={errors.monthlyPayment?.message}
        {...form.register('monthlyPayment')}
      />
      <TextAreaField
        label="Notes (optional)"
        error={errors.notes?.message}
        {...form.register('notes')}
      />
      <div className="flex flex-wrap gap-3 border-t border-line pt-5">
        <Button type="submit" busy={busy}>
          {loan ? 'Save changes' : 'Add loan'}
        </Button>
        {loan && (
          <ConfirmDialog
            trigger={
              <Button variant="secondary" disabled={busy}>
                Delete
              </Button>
            }
            title={`Delete “${loan.name}”?`}
            description="This works only when it has no payments. Money received from it is taken out of your account again."
            action="Delete"
            onConfirm={() =>
              act(
                () => api(`${path}?version=${loan.version}`, { method: 'DELETE' }),
                'Loan deleted',
                fail,
              )
            }
          />
        )}
      </div>
    </form>
  );
}

const entryKinds = [
  { value: 'payment', label: 'Payment' },
  { value: 'borrow', label: 'Borrowed more' },
  { value: 'correction', label: 'Correct the amount owed' },
];

/** Splits the usual payment into interest and repayment, as a starting point to adjust. */
function usualPayment(loan: Loan) {
  const interest = loan.nextInterest ?? '0';
  if (!loan.monthlyPayment || compare(loan.monthlyPayment, interest) <= 0)
    return { amount: '', interest };
  const part = toMoney(sum([loan.monthlyPayment]).minus(interest), loan.currency);
  return { amount: compare(part, loan.owed) > 0 ? loan.owed : part, interest };
}

function EntryFields({
  loan,
  accounts,
  categories,
  close,
}: {
  loan: Loan;
  accounts: Account[];
  categories: Category[];
  close: () => void;
}) {
  const { settings, base } = useWorkspace();
  const { locale } = settings;
  const { currency } = loan;
  const { act, busy } = useAct(close);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [usual] = useState(() => usualPayment(loan));
  const schema = z
    .object({
      kind: z.string(),
      date: z.string(),
      amount: z.string(),
      interest: z.string(),
      accountId: z.string(),
      accountAmount: z.string(),
      categoryId: z.string(),
      note: z.string(),
    })
    .transform((v) => ({
      ...v,
      ...accountPart(
        v.kind === 'correction' ? { accountId: '', accountAmount: '' } : v,
        accounts,
        currency,
        locale,
      ),
      amount: parseAmount(v.amount, locale) ?? '',
      interest: v.kind === 'payment' ? (optionalAmount(v.interest, locale) ?? '0') : '0',
      categoryId: v.kind === 'payment' ? orNull(v.categoryId) : null,
      note: orNull(v.note),
    }))
    .pipe(checkedBy(createLoanEntrySchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      kind: 'payment',
      date: todayIn(settings.timezone),
      amount: toInput(usual.amount, locale),
      interest: isZero(usual.interest) ? '' : toInput(usual.interest, locale),
      accountId: '',
      accountAmount: '',
      categoryId: '',
      note: '',
    },
  });
  const { errors } = form.formState;
  const [kind, accountId, amount, interest] = useWatch({
    control: form.control,
    name: ['kind', 'accountId', 'amount', 'interest'],
  });
  const parts = [amount, interest].map((text) => parseAmount(text, locale) ?? '0');
  return (
    <form
      onSubmit={form.handleSubmit((body) =>
        act(
          () => api(`${base}/loans/${loan.id}/entries`, { method: 'POST', body, idempotencyKey }),
          'Entry recorded',
          (error) => showServerErrors(form, error),
        ),
      )}
      noValidate
      className="space-y-5"
    >
      <p>
        <span className="text-lg font-semibold">{loan.name}</span>
        <span className="block text-muted">{formatMoney(loan.owed, currency, locale)} owed</span>
      </p>
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <SelectField
        label="What happened?"
        options={entryKinds}
        {...form.register('kind', { onChange: () => form.setValue('amount', '') })}
      />
      <TextField label="Date" type="date" error={errors.date?.message} {...form.register('date')} />
      <TextField
        label={`${kind === 'payment' ? 'Loan repaid' : kind === 'borrow' ? 'Amount borrowed' : 'What you really owe'} (${currency})`}
        inputMode="decimal"
        autoComplete="off"
        placeholder={amountExample(currency, locale)}
        hint={
          kind === 'correction'
            ? 'Use this when your lender shows another amount. No money moves.'
            : undefined
        }
        error={errors.amount?.message}
        {...form.register('amount')}
      />
      {kind === 'payment' && (
        <TextField
          label={`Interest and fees (${currency}, optional)`}
          inputMode="decimal"
          autoComplete="off"
          hint={`Only this part is an expense. Together you pay ${formatMoney(sum(parts).toFixed(), currency, locale)}. Your statement has the exact split.`}
          error={errors.interest?.message}
          {...form.register('interest')}
        />
      )}
      {kind !== 'correction' && (
        <AccountFields
          accounts={accounts}
          accountId={accountId}
          currency={currency}
          label={kind === 'payment' ? 'Paid from' : 'Money received in'}
          none="No account in Finora"
          amountLabel={kind === 'payment' ? 'Amount that left the account' : 'Amount that arrived'}
          account={form.register('accountId')}
          amount={form.register('accountAmount')}
          errors={errors}
        />
      )}
      {kind === 'payment' && accountId && !isZero(parts[1]!) && (
        <CategoryField
          categories={categories}
          kind="expense"
          field={form.register('categoryId')}
          error={errors.categoryId?.message}
        />
      )}
      <TextField
        label="Note (optional)"
        autoComplete="off"
        error={errors.note?.message}
        {...form.register('note')}
      />
      <Button type="submit" busy={busy}>
        Record
      </Button>
    </form>
  );
}

function Details({ loan, close }: { loan: Loan; close: () => void }) {
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const history = useQuery(loanEntriesQuery(workspace.id, loan.id));
  const money = (amount: string) => formatMoney(amount.replace('-', ''), loan.currency, locale);
  return (
    <>
      <LoanFields loan={loan} accounts={[]} close={close} />
      <History
        title="History"
        query={history}
        path={`${base}/loans/${loan.id}/entries`}
        empty="No payments yet."
        describe={(e) => ({
          title: {
            payment: `Repaid ${money(e.principal)}${isZero(e.interest) ? '' : ` and ${money(e.interest)} interest`}`,
            borrow: `Borrowed ${money(e.principal)} more`,
            correction: `Corrected by ${formatMoney(e.principal, loan.currency, locale, true)}`,
          }[e.kind],
          detail: [formatDate(e.date, locale), e.accountName, e.note].filter(Boolean).join(' · '),
        })}
        note="Its entries in your account are removed too."
      />
    </>
  );
}

function duration(months: number) {
  const [years, rest] = [Math.floor(months / 12), months % 12];
  const part = (n: number, unit: string) => n > 0 && `${n} ${unit}${n === 1 ? '' : 's'}`;
  return [part(years, 'year'), part(rest, 'month')].filter(Boolean).join(' and ');
}

function Row({ loan }: { loan: Loan }) {
  const { settings, canWrite } = useWorkspace();
  const { locale } = settings;
  const money = (amount: string) => formatMoney(amount, loan.currency, locale);
  const done = isZero(loan.owed);
  return (
    <li className="py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <p className="min-w-0 text-lg font-semibold break-words">{loan.name}</p>
        <p className="text-lg font-semibold tabular-nums">{done ? 'Paid off' : money(loan.owed)}</p>
      </div>
      <p className="mt-1 mb-3 text-muted">
        {[
          typeName(loan.type),
          loan.lender,
          loan.yearlyRate && `${formatNumber(loan.yearlyRate, locale)}% a year`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <Meter value={loan.repaid} label={`${loan.name} repaid`} />
      <p className="mt-2 text-muted">
        {Math.floor(loan.repaid * 100)}% repaid
        {!done &&
          loan.projection &&
          ` · Estimate: paid off in ${duration(loan.projection.months)}, with ${money(loan.projection.interest)} more interest`}
        {!done &&
          !loan.projection &&
          loan.yearlyRate &&
          loan.monthlyPayment &&
          ' · The monthly payment does not cover the interest'}
      </p>
      {canWrite && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Drawer
            title="Record"
            trigger={
              <Button variant="secondary" aria-label={`Record payment for ${loan.name}`}>
                Record payment
              </Button>
            }
          >
            {(close) => (
              <WithLists>
                {(lists) => <EntryFields loan={loan} {...lists} close={close} />}
              </WithLists>
            )}
          </Drawer>
          <Drawer
            title="Loan"
            trigger={
              <button
                type="button"
                aria-label={`Edit ${loan.name}`}
                className="grid size-11 place-items-center rounded-lg text-muted hover:bg-sunken hover:text-ink"
              >
                <Pencil size={18} aria-hidden />
              </button>
            }
          >
            {(close) => <Details loan={loan} close={close} />}
          </Drawer>
        </div>
      )}
    </li>
  );
}

export function LoansPage() {
  const { workspace, settings, canWrite } = useWorkspace();
  const query = useQuery(loansQuery(workspace.id));
  const data = query.data;
  const add = canWrite && (
    <Drawer
      title="Add loan"
      trigger={
        <Button>
          <Plus size={20} aria-hidden /> Add loan
        </Button>
      }
    >
      {(close) => (
        <WithLists>{({ accounts }) => <LoanFields accounts={accounts} close={close} />}</WithLists>
      )}
    </Drawer>
  );
  return (
    <div className="max-w-3xl">
      <PageHeader title="Loans" action={data && data.items.length > 0 && add} />
      {query.isPending ? (
        <Loading label="Loading loans" />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : data!.items.length === 0 ? (
        <EmptyState
          title="Add what you owe"
          text="Mortgages, car loans and other debts. Credit cards belong under Accounts."
          action={add}
        />
      ) : (
        <>
          <MissingRates currencies={data!.missingRates} />
          <Figures
            items={[
              {
                label: 'You owe today',
                value: formatMoney(data!.total, data!.currency, settings.locale),
              },
            ]}
          />
          <ul className="divide-y divide-line border-y border-line">
            {data!.items.map((item) => (
              <Row key={item.id} loan={item} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
