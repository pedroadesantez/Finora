import { todayIn } from '@finora/finance';
import { createContributionSchema, createGoalSchema, type Goal } from '@finora/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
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
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { checkedBy, orNull, showServerErrors, useAct } from '../lib/forms';
import { amountExample, formatDate, formatMoney, parseAmount, toInput } from '../lib/money';
import { contributionsQuery, goalsQuery, useWorkspace } from '../lib/records';
import { currencyOptions } from '../lib/util';

function GoalForm({ goal, close }: { goal?: Goal; close: () => void }) {
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const { act, busy } = useAct(close);
  const schema = z
    .object({ name: z.string(), target: z.string(), currency: z.string(), targetDate: z.string() })
    .transform((v) => ({
      ...v,
      target: parseAmount(v.target, locale) ?? '',
      targetDate: orNull(v.targetDate),
    }))
    .pipe(checkedBy(createGoalSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: goal?.name ?? '',
      target: goal ? toInput(goal.target, locale) : '',
      currency: goal?.currency ?? workspace.baseCurrency,
      targetDate: goal?.targetDate ?? '',
    },
  });
  const { errors } = form.formState;
  const currency = useWatch({ control: form.control, name: 'currency' });
  const fail = (error: unknown) => showServerErrors(form, error);
  const path = `${base}/goals${goal ? `/${goal.id}` : ''}`;
  const submit = form.handleSubmit(({ name, target, targetDate, currency }) =>
    act(
      () =>
        goal
          ? api(path, {
              method: 'PATCH',
              body: { name, target, targetDate, version: goal.version },
            })
          : api(path, { method: 'POST', body: { name, target, targetDate, currency } }),
      goal ? 'Changes saved' : 'Goal added',
      fail,
    ),
  );
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <TextField
        label="What are you saving for?"
        autoComplete="off"
        error={errors.name?.message}
        {...form.register('name')}
      />
      {!goal && (
        <SelectField
          label="Currency"
          options={currencyOptions}
          error={errors.currency?.message}
          {...form.register('currency')}
        />
      )}
      <TextField
        label={`Target (${currency})`}
        inputMode="decimal"
        autoComplete="off"
        placeholder={amountExample(currency, locale)}
        error={errors.target?.message}
        {...form.register('target')}
      />
      <TextField
        label="Target date (optional)"
        type="date"
        hint="With a date, Finora works out how much to save each month."
        error={errors.targetDate?.message}
        {...form.register('targetDate')}
      />
      <div className="flex flex-wrap gap-3 border-t border-line pt-5">
        <Button type="submit" busy={busy}>
          {goal ? 'Save changes' : 'Add goal'}
        </Button>
        {goal && (
          <>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                act(
                  () =>
                    api(path, {
                      method: 'PATCH',
                      body: { archived: !goal.archived, version: goal.version },
                    }),
                  goal.archived ? 'Goal restored' : 'Goal archived',
                  fail,
                )
              }
            >
              {goal.archived ? 'Restore' : 'Archive'}
            </Button>
            <ConfirmDialog
              trigger={
                <Button variant="secondary" disabled={busy}>
                  Delete
                </Button>
              }
              title="Delete this goal?"
              description={`“${goal.name}” and its savings history are removed. Your account balances do not change.`}
              action="Delete"
              onConfirm={() =>
                act(
                  () => api(`${path}?version=${goal.version}`, { method: 'DELETE' }),
                  'Goal deleted',
                  fail,
                )
              }
            />
          </>
        )}
      </div>
    </form>
  );
}

function ContributionForm({ goal, close }: { goal: Goal; close: () => void }) {
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const { act, busy } = useAct(close);
  const removal = useAct();
  const history = useQuery(contributionsQuery(workspace.id, goal.id));
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const schema = z
    .object({ direction: z.string(), amount: z.string(), date: z.string(), note: z.string() })
    .transform((v) => ({
      ...v,
      amount: parseAmount(v.amount, locale) ?? '',
      note: orNull(v.note),
    }))
    .pipe(checkedBy(createContributionSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { direction: 'add', amount: '', date: todayIn(settings.timezone), note: '' },
  });
  const { errors } = form.formState;
  const path = `${base}/goals/${goal.id}/contributions`;
  return (
    <>
      <form
        onSubmit={form.handleSubmit((body) =>
          act(
            () => api(path, { method: 'POST', body, idempotencyKey }),
            'Savings updated',
            (error) => showServerErrors(form, error),
          ),
        )}
        noValidate
        className="space-y-5"
      >
        <p className="text-muted">
          This marks money as saved for “{goal.name}”. It does not move money between accounts;
          record a transfer for that.
        </p>
        {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
        <SelectField
          label="What do you want to do?"
          options={[
            { value: 'add', label: 'Set money aside' },
            { value: 'take', label: 'Take money back' },
          ]}
          {...form.register('direction')}
        />
        <TextField
          label={`Amount (${goal.currency})`}
          inputMode="decimal"
          autoComplete="off"
          placeholder={amountExample(goal.currency, locale)}
          error={errors.amount?.message}
          {...form.register('amount')}
        />
        <TextField
          label="Date"
          type="date"
          error={errors.date?.message}
          {...form.register('date')}
        />
        <TextField
          label="Note (optional)"
          autoComplete="off"
          error={errors.note?.message}
          {...form.register('note')}
        />
        <Button type="submit" busy={busy}>
          Save
        </Button>
      </form>
      <h3 className="mt-10 text-lg font-semibold">History</h3>
      {history.isPending ? (
        <Loading />
      ) : history.isError ? (
        <LoadError error={history.error} retry={history.refetch} />
      ) : history.data.length === 0 ? (
        <p className="mt-2 text-muted">Nothing set aside yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {history.data.map((item) => (
            <li key={item.id} className="flex min-h-14 items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="font-medium tabular-nums">
                  {formatMoney(item.amount, goal.currency, locale, true)}
                </span>
                <span className="block truncate text-sm text-muted">
                  {formatDate(item.date, locale)}
                  {item.note && ` · ${item.note}`}
                </span>
              </span>
              <ConfirmDialog
                trigger={
                  <button
                    type="button"
                    aria-label={`Remove ${formatMoney(item.amount, goal.currency, locale, true)}`}
                    disabled={removal.busy}
                    className="grid size-11 place-items-center rounded-lg text-muted hover:bg-sunken hover:text-ink"
                  >
                    <Trash2 size={18} aria-hidden />
                  </button>
                }
                title="Remove this entry?"
                description="Use this for mistakes. The saved amount changes."
                action="Remove"
                onConfirm={() =>
                  removal.act(
                    () => api(`${path}/${item.id}`, { method: 'DELETE' }),
                    'Entry removed',
                  )
                }
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function GoalRow({ goal }: { goal: Goal }) {
  const { settings, canWrite } = useWorkspace();
  const { locale } = settings;
  const money = (amount: string) => formatMoney(amount, goal.currency, locale);
  const late = !goal.reached && goal.targetDate && !goal.monthly;
  return (
    <li className="py-6 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <p className="min-w-0 text-lg font-semibold break-words">{goal.name}</p>
        <p className="font-medium tabular-nums">
          {money(goal.saved)}{' '}
          <span className="font-normal text-muted">of {money(goal.target)}</span>
        </p>
      </div>
      <div className="my-3">
        <Meter value={goal.progress} label={`${goal.name} saved`} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted">
          {goal.reached
            ? 'Goal reached'
            : late
              ? `${money(goal.remaining)} to go. The target date, ${formatDate(goal.targetDate!, locale)}, has arrived.`
              : goal.monthly
                ? `Save ${money(goal.monthly)} a month to finish by ${formatDate(goal.targetDate!, locale)}`
                : `${money(goal.remaining)} to go`}
        </p>
        {canWrite && (
          <div className="flex gap-3">
            {!goal.archived && (
              <Drawer
                title="Update savings"
                trigger={
                  <Button variant="secondary" aria-label={`Update savings for ${goal.name}`}>
                    Update savings
                  </Button>
                }
              >
                {(close) => <ContributionForm goal={goal} close={close} />}
              </Drawer>
            )}
            <Drawer
              title="Edit goal"
              trigger={
                <Button variant="secondary" aria-label={`Edit ${goal.name}`}>
                  Edit
                </Button>
              }
            >
              {(close) => <GoalForm goal={goal} close={close} />}
            </Drawer>
          </div>
        )}
      </div>
    </li>
  );
}

export function GoalsPage() {
  const { workspace, canWrite } = useWorkspace();
  const query = useQuery(goalsQuery(workspace.id));
  const goals = query.data ?? [];
  const [active, archived] = [goals.filter((g) => !g.archived), goals.filter((g) => g.archived)];
  const add = canWrite && (
    <Drawer
      title="Add goal"
      trigger={
        <Button>
          <Plus size={20} aria-hidden /> Add goal
        </Button>
      }
    >
      {(close) => <GoalForm close={close} />}
    </Drawer>
  );
  return (
    <div className="max-w-3xl">
      <PageHeader title="Goals" action={goals.length > 0 && add} />
      {query.isPending ? (
        <Loading label="Loading goals" />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : goals.length === 0 ? (
        <EmptyState
          title="Save for something"
          text="Name a goal and an amount, then mark money as saved whenever you put some aside."
          action={add}
        />
      ) : (
        <>
          <ul className="divide-y divide-line">
            {active.map((goal) => (
              <GoalRow key={goal.id} goal={goal} />
            ))}
          </ul>
          {archived.length > 0 && (
            <section className="mt-10">
              <h2 className="mb-5 text-xl font-semibold">Archived</h2>
              <ul className="divide-y divide-line">
                {archived.map((goal) => (
                  <GoalRow key={goal.id} goal={goal} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
