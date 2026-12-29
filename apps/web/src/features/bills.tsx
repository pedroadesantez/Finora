import { addDays, isZero, todayIn } from '@finora/finance';
import { createBillSchema, payBillSchema, type Bill } from '@finora/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { Link } from 'react-router';
import { z } from 'zod';
import {
  Button,
  ConfirmDialog,
  Drawer,
  EmptyState,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  SelectField,
  TextAreaField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { checkedBy, orNull, showServerErrors, useAct } from '../lib/forms';
import { amountExample, formatDate, formatMoney, parseAmount, toInput } from '../lib/money';
import {
  accountsQuery,
  billPaymentsQuery,
  billsQuery,
  categoriesQuery,
  useWorkspace,
} from '../lib/records';
import { currencyOptions, cx } from '../lib/util';

const units = { once: '', week: 'week', month: 'month', year: 'year' };
const repeatLabel = (unit: Bill['unit'], every: number) =>
  unit === 'once'
    ? 'Once'
    : every === 1
      ? `Every ${units[unit]}`
      : `Every ${every} ${units[unit]}s`;
const REPEATS = [
  'month:1',
  'week:1',
  'week:2',
  'month:2',
  'month:3',
  'month:6',
  'year:1',
  'once:1',
];
const split = (repeat: string) => {
  const [unit, every] = repeat.split(':') as [Bill['unit'], string];
  return { unit, every: Number(every) };
};

function PaymentHistory({ bill }: { bill: Bill }) {
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const query = useQuery(billPaymentsQuery(workspace.id, bill.id));
  const { act, busy } = useAct();
  return (
    <section className="mt-10">
      <h3 className="text-lg font-semibold">History</h3>
      {query.isPending ? (
        <Loading />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : query.data.length === 0 ? (
        <p className="mt-2 text-muted">No payments yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {query.data.map((item) => (
            <li key={item.id} className="flex min-h-14 items-center justify-between gap-3">
              <span>
                Due {formatDate(item.dueDate, locale)}
                <span className="block text-sm text-muted">
                  {item.status === 'skipped'
                    ? 'Skipped'
                    : item.amount
                      ? `Paid ${formatMoney(item.amount, item.currency!, locale)} on ${formatDate(item.paidOn!, locale)}`
                      : 'Marked as paid'}
                </span>
              </span>
              {!item.transactionId && (
                <Button
                  variant="quiet"
                  busy={busy}
                  onClick={() =>
                    act(
                      () =>
                        api(`${base}/bills/${bill.id}/payments/${item.id}`, { method: 'DELETE' }),
                      'Date reopened',
                    )
                  }
                >
                  Undo
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {query.data?.some((item) => item.transactionId) && (
        <p className="mt-3 text-sm text-muted">
          To undo a recorded payment, delete its transaction. The bill is then due again.
        </p>
      )}
    </section>
  );
}

function BillFields({ bill, close }: { bill?: Bill; close: () => void }) {
  const { workspace, settings, base } = useWorkspace();
  const { locale, timezone } = settings;
  const accounts = (useQuery(accountsQuery(workspace.id)).data ?? []).filter((a) => !a.archived);
  const categories = useQuery(categoriesQuery(workspace.id)).data ?? [];
  const { act, busy } = useAct(close);
  const schema = z
    .object({
      kind: z.string(),
      name: z.string(),
      amount: z.string(),
      currency: z.string(),
      accountId: z.string(),
      categoryId: z.string(),
      unit: z.string(),
      nextDue: z.string(),
      endsOn: z.string(),
      remindDays: z.string(),
      notes: z.string(),
    })
    .transform((v) => ({
      ...v,
      ...split(v.unit),
      amount: parseAmount(v.amount, locale) ?? '',
      accountId: orNull(v.accountId),
      categoryId: orNull(v.categoryId),
      endsOn: orNull(split(v.unit).unit === 'once' ? '' : v.endsOn),
      remindDays: Number(v.remindDays),
      notes: orNull(v.notes),
    }))
    .pipe(checkedBy(createBillSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      kind: bill?.kind ?? 'bill',
      name: bill?.name ?? '',
      amount: bill ? toInput(bill.amount, locale) : '',
      currency: bill?.currency ?? workspace.baseCurrency,
      accountId: bill?.accountId ?? '',
      categoryId: bill?.categoryId ?? '',
      unit: bill ? `${bill.unit}:${bill.every}` : 'month:1',
      nextDue: bill?.nextDue ?? todayIn(timezone),
      endsOn: bill?.endsOn ?? '',
      remindDays: String(bill?.remindDays ?? 3),
      notes: bill?.notes ?? '',
    },
  });
  const { errors } = form.formState;
  const [currency, repeat] = useWatch({ control: form.control, name: ['currency', 'unit'] });
  const fail = (error: unknown) => showServerErrors(form, error);
  const path = `${base}/bills${bill ? `/${bill.id}` : ''}`;
  const repeats = bill && !REPEATS.includes(repeat) ? [repeat, ...REPEATS] : REPEATS;
  const reminders = [...new Set([0, 1, 3, 7, 14, 30, bill?.remindDays ?? 3])].sort((a, b) => a - b);

  return (
    <>
      <form
        onSubmit={form.handleSubmit((body) =>
          act(
            () =>
              bill
                ? api(path, { method: 'PUT', body: { ...body, version: bill.version } })
                : api(path, { method: 'POST', body }),
            bill ? 'Changes saved' : 'Added',
            fail,
          ),
        )}
        noValidate
        className="space-y-5"
      >
        {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
        <SelectField
          label="Type"
          options={[
            { value: 'bill', label: 'Bill' },
            { value: 'subscription', label: 'Subscription' },
          ]}
          error={errors.kind?.message}
          {...form.register('kind')}
        />
        <TextField
          label="Name"
          autoComplete="off"
          placeholder="For example, Electricity"
          error={errors.name?.message}
          {...form.register('name')}
        />
        <SelectField
          label="Currency"
          options={currencyOptions}
          error={errors.currency?.message}
          {...form.register('currency')}
        />
        <TextField
          label={`Expected amount (${currency})`}
          inputMode="decimal"
          autoComplete="off"
          placeholder={amountExample(currency, locale)}
          hint="You can change it each time you pay."
          error={errors.amount?.message}
          {...form.register('amount')}
        />
        <SelectField
          label="Repeats"
          options={repeats.map((value) => ({
            value,
            label: repeatLabel(split(value).unit, split(value).every),
          }))}
          error={errors.unit?.message}
          {...form.register('unit')}
        />
        <TextField
          label="Next due date"
          type="date"
          hint={
            bill && !bill.nextDue
              ? 'Nothing is left to pay. Saving makes this due again on this date.'
              : undefined
          }
          error={errors.nextDue?.message}
          {...form.register('nextDue')}
        />
        {split(repeat).unit !== 'once' && (
          <TextField
            label="Ends on (optional)"
            type="date"
            error={errors.endsOn?.message}
            {...form.register('endsOn')}
          />
        )}
        <SelectField
          label="Remind me"
          options={reminders.map((n) => ({
            value: String(n),
            label: n === 0 ? 'On the day' : n === 1 ? '1 day before' : `${n} days before`,
          }))}
          error={errors.remindDays?.message}
          {...form.register('remindDays')}
        />
        <SelectField
          label="Usual account"
          placeholder="Ask each time"
          options={accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` }))}
          error={errors.accountId?.message}
          {...form.register('accountId')}
        />
        <SelectField
          label="Category"
          placeholder="No category"
          options={categories
            .filter((c) => c.kind === 'expense' && (!c.archived || c.id === bill?.categoryId))
            .map((c) => ({ value: c.id, label: c.name }))}
          error={errors.categoryId?.message}
          {...form.register('categoryId')}
        />
        <TextAreaField
          label="Notes (optional)"
          error={errors.notes?.message}
          {...form.register('notes')}
        />
        <div className="flex flex-wrap gap-3 border-t border-line pt-5">
          <Button type="submit" busy={busy}>
            {bill ? 'Save changes' : 'Add'}
          </Button>
          {bill && (
            <>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  act(
                    () =>
                      api(path, {
                        method: 'PATCH',
                        body: { active: !bill.active, version: bill.version },
                      }),
                    bill.active ? 'Stopped' : 'Resumed',
                    fail,
                  )
                }
              >
                {bill.active ? 'Stop' : 'Resume'}
              </Button>
              <ConfirmDialog
                trigger={
                  <Button variant="secondary" disabled={busy}>
                    Delete
                  </Button>
                }
                title={`Delete “${bill.name}”?`}
                description="Payments you recorded stay in your transactions."
                action="Delete"
                onConfirm={() =>
                  act(
                    () => api(`${path}?version=${bill.version}`, { method: 'DELETE' }),
                    'Deleted',
                    fail,
                  )
                }
              />
            </>
          )}
        </div>
      </form>
      {bill && <PaymentHistory bill={bill} />}
    </>
  );
}

function PayFields({ bill, dueDate, close }: { bill: Bill; dueDate: string; close: () => void }) {
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const query = useQuery(accountsQuery(workspace.id));
  const accounts = (query.data ?? []).filter((a) => !a.archived);
  const { act, busy } = useAct(close);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const schema = z
    .object({ dueDate: z.string(), accountId: z.string(), amount: z.string(), date: z.string() })
    .transform((v) => ({ ...v, amount: parseAmount(v.amount, locale) ?? '' }))
    .pipe(checkedBy(payBillSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      dueDate,
      accountId: bill.accountId ?? '',
      amount: toInput(bill.amount, locale),
      date: todayIn(settings.timezone),
    },
  });
  const { errors } = form.formState;
  const accountId = useWatch({ control: form.control, name: 'accountId' });
  const currency = accounts.find((a) => a.id === accountId)?.currency ?? bill.currency;
  const fail = (error: unknown) => showServerErrors(form, error);
  const path = `${base}/bills/${bill.id}/payments`;
  const settle = (status: 'paid' | 'skipped', message: string) =>
    act(() => api(path, { method: 'PUT', body: { dueDate, status } }), message, fail);
  return (
    <form
      onSubmit={form.handleSubmit((body) =>
        act(() => api(path, { method: 'POST', body, idempotencyKey }), 'Payment recorded', fail),
      )}
      noValidate
      className="space-y-5"
    >
      <p>
        <span className="font-semibold">{bill.name}</span>, due {formatDate(dueDate, locale)}.{' '}
        <span className="text-muted">
          Finora records the payment as an expense. It does not send money.
        </span>
      </p>
      {(errors.root || errors.dueDate) && (
        <Notice kind="error">{errors.root?.message ?? errors.dueDate?.message}</Notice>
      )}
      <SelectField
        label="Paid from"
        placeholder="Choose an account"
        options={accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` }))}
        error={errors.accountId?.message}
        {...form.register('accountId')}
      />
      <TextField
        label={`Amount paid (${currency})`}
        inputMode="decimal"
        autoComplete="off"
        hint={
          currency !== bill.currency
            ? `The bill is ${formatMoney(bill.amount, bill.currency, locale)}. Enter what left the account in ${currency}.`
            : undefined
        }
        error={errors.amount?.message}
        {...form.register('amount')}
      />
      <TextField
        label="Payment date"
        type="date"
        error={errors.date?.message}
        {...form.register('date')}
      />
      <Button type="submit" busy={busy}>
        Record payment
      </Button>
      <div className="space-y-3 border-t border-line pt-5">
        <p className="text-muted">No new transaction needed?</p>
        <div className="flex flex-wrap gap-3">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => settle('paid', 'Marked as paid')}
          >
            Already recorded
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => settle('skipped', 'Date skipped')}
          >
            Skip this date
          </Button>
        </div>
      </div>
    </form>
  );
}

/** A select cannot show its saved value before its options are there, so the forms wait for them. */
function BillForm(props: ComponentProps<typeof BillFields>) {
  const { workspace } = useWorkspace();
  const accounts = useQuery(accountsQuery(workspace.id));
  const categories = useQuery(categoriesQuery(workspace.id));
  const failed = [accounts, categories].find((query) => query.isError && !query.data);
  if (failed) return <LoadError error={failed.error!} retry={failed.refetch} />;
  if (!accounts.data || !categories.data) return <Loading />;
  return <BillFields {...props} />;
}
function PayForm(props: ComponentProps<typeof PayFields>) {
  const { workspace } = useWorkspace();
  const accounts = useQuery(accountsQuery(workspace.id));
  if (accounts.isError && !accounts.data) {
    return <LoadError error={accounts.error} retry={accounts.refetch} />;
  }
  if (!accounts.data) return <Loading />;
  return <PayFields {...props} />;
}

function BillRow({ bill, compact }: { bill: Bill; compact?: boolean }) {
  const { settings, canWrite } = useWorkspace();
  const { locale, timezone } = settings;
  const today = todayIn(timezone);
  const { nextDue } = bill;
  const overdue = bill.active && nextDue !== null && nextDue < today;
  const when = !bill.active
    ? 'Stopped'
    : !nextDue
      ? 'Finished'
      : overdue
        ? `Overdue since ${formatDate(nextDue, locale)}${bill.overdueCount > 1 ? ` · ${bill.overdueCount} dates` : ''}`
        : nextDue === today
          ? 'Due today'
          : `Due ${formatDate(nextDue, locale)}`;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-4">
      <div className="min-w-32 flex-1">
        <p className="font-medium break-words">{bill.name}</p>
        <p className="text-sm text-muted">
          <span className={cx(overdue && 'font-semibold text-danger')}>{when}</span>
          {!compact && ` · ${repeatLabel(bill.unit, bill.every)}`}
        </p>
      </div>
      <p className="font-semibold tabular-nums">
        {formatMoney(bill.amount, bill.currency, locale)}
      </p>
      {canWrite && (
        <div className="flex items-center gap-1">
          {bill.active && nextDue && (
            <Drawer
              title="Pay"
              trigger={
                <Button variant="secondary" aria-label={`Pay ${bill.name}`}>
                  Pay
                </Button>
              }
            >
              {(close) => <PayForm bill={bill} dueDate={nextDue} close={close} />}
            </Drawer>
          )}
          {!compact && (
            <Drawer
              title={`Edit ${bill.kind}`}
              trigger={
                <button
                  type="button"
                  aria-label={`Edit ${bill.name}`}
                  className="grid size-11 place-items-center rounded-lg text-muted hover:bg-sunken hover:text-ink"
                >
                  <Pencil size={18} aria-hidden />
                </button>
              }
            >
              {(close) => <BillForm bill={bill} close={close} />}
            </Drawer>
          )}
        </div>
      )}
    </li>
  );
}

/** Overdue bills and those of the next two weeks, for the overview. */
export function ComingUp() {
  const { workspace, settings } = useWorkspace();
  const { data } = useQuery(billsQuery(workspace.id));
  const until = addDays(todayIn(settings.timezone), 14);
  const items =
    data?.items.filter((bill) => bill.active && bill.nextDue && bill.nextDue <= until) ?? [];
  if (items.length === 0) return null;
  return (
    <section className="mt-10 max-w-3xl">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-xl font-semibold">Bills coming up</h2>
        <Link to="/bills" className="font-semibold text-accent underline underline-offset-4">
          {items.length > 4 ? `See all ${items.length}` : 'See all'}
        </Link>
      </div>
      <ul className="mt-2 divide-y divide-line border-y border-line">
        {items.slice(0, 4).map((bill) => (
          <BillRow key={bill.id} bill={bill} compact />
        ))}
      </ul>
    </section>
  );
}

export function BillsPage() {
  const { workspace, settings, canWrite } = useWorkspace();
  const query = useQuery(billsQuery(workspace.id));
  const data = query.data;
  const running = (bill: Bill) => bill.active && bill.nextDue !== null;
  const add = canWrite && (
    <Drawer
      title="Add bill or subscription"
      trigger={
        <Button>
          <Plus size={20} aria-hidden /> Add bill
        </Button>
      }
    >
      {(close) => <BillForm close={close} />}
    </Drawer>
  );
  const group = (title: string, items: Bill[], cost?: string) =>
    items.length > 0 && (
      <section className="mb-10">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <h2 className="text-xl font-semibold">{title}</h2>
          {cost && !isZero(cost) && (
            <p className="text-muted">
              About {formatMoney(cost, data!.currency, settings.locale)} a month
            </p>
          )}
        </div>
        <ul className="mt-2 divide-y divide-line border-y border-line">
          {items.map((bill) => (
            <BillRow key={bill.id} bill={bill} />
          ))}
        </ul>
      </section>
    );
  const active = data?.items.filter(running) ?? [];
  return (
    <div className="max-w-3xl">
      <PageHeader title="Bills" action={data && data.items.length > 0 && add} />
      {query.isPending ? (
        <Loading label="Loading bills" />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : data!.items.length === 0 ? (
        <EmptyState
          title="Keep track of what is due"
          text="Add bills and subscriptions. Finora reminds you, and records a payment only when you confirm it."
          action={add}
        />
      ) : (
        <>
          {data!.missingRates.length > 0 && (
            <div className="mb-8">
              <Notice>
                Monthly costs leave out {new Intl.ListFormat('en').format(data!.missingRates)},
                because there is no exchange rate.{' '}
                <Link to="/settings/exchange-rates" className="font-semibold underline">
                  Add a rate
                </Link>
              </Notice>
            </div>
          )}
          {group(
            'Bills',
            active.filter((b) => b.kind === 'bill'),
            data!.monthlyCost.bill,
          )}
          {group(
            'Subscriptions',
            active.filter((b) => b.kind === 'subscription'),
            data!.monthlyCost.subscription,
          )}
          {group(
            'Stopped and finished',
            data!.items.filter((b) => !running(b)),
          )}
        </>
      )}
    </div>
  );
}
