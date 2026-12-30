import { abs, compare, isZero, monthsEnding, nextMonth, todayIn } from '@finora/finance';
import { setBudgetSchema, type BudgetOverview } from '@finora/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router';
import { z } from 'zod';
import {
  Button,
  Drawer,
  EmptyState,
  GroupTitle,
  LoadError,
  Loading,
  Meter,
  MonthNav,
  Notice,
  PageHeader,
  SelectField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { checkedBy, showServerErrors, useAct } from '../lib/forms';
import { amountExample, formatMoney, formatMonth, parseAmount, toInput } from '../lib/money';
import { budgetsQuery, categoriesQuery, useWorkspace } from '../lib/records';
import { cx } from '../lib/util';

type Item = BudgetOverview['items'][number];

function BudgetFields({
  month,
  item,
  categoryId,
  taken,
  close,
}: {
  month: string;
  item?: Item;
  categoryId?: string;
  taken: string[];
  close: () => void;
}) {
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const categories = useQuery(categoriesQuery(workspace.id)).data ?? [];
  const { act, busy } = useAct(close);
  const schema = z
    .object({ categoryId: z.string(), month: z.string(), amount: z.string() })
    .transform((v) => ({ ...v, amount: parseAmount(v.amount, locale) ?? '' }))
    .pipe(checkedBy(setBudgetSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      categoryId: item?.categoryId ?? categoryId ?? '',
      month,
      amount: item ? toInput(item.amount, locale) : '',
    },
  });
  const { errors } = form.formState;
  const save = (body: object, message: string) =>
    act(
      () => api(`${base}/budgets`, { method: 'PUT', body }),
      message,
      (error) => showServerErrors(form, error),
    );
  return (
    <form
      onSubmit={form.handleSubmit((body) => save(body, 'Budget saved'))}
      noValidate
      className="space-y-5"
    >
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      {item ? (
        <p className="text-lg font-semibold">{item.name}</p>
      ) : (
        <SelectField
          label="Category"
          placeholder="Choose a category"
          options={categories
            .filter((c) => c.kind === 'expense' && !c.archived && !taken.includes(c.id))
            .map((c) => ({ value: c.id, label: c.name }))}
          error={errors.categoryId?.message}
          {...form.register('categoryId')}
        />
      )}
      <TextField
        label={`Amount per month (${workspace.baseCurrency})`}
        inputMode="decimal"
        autoComplete="off"
        placeholder={amountExample(workspace.baseCurrency, locale)}
        hint={`Applies from ${formatMonth(month, locale)} until you change it. Earlier months stay as they are.`}
        error={errors.amount?.message}
        {...form.register('amount')}
      />
      <div className="form-actions">
        <Button type="submit" busy={busy} className="min-h-13">
          Save budget
        </Button>
        {item && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() =>
              save({ categoryId: item.categoryId, month, amount: null }, 'Budget ended')
            }
          >
            End from {formatMonth(month, locale)}
          </Button>
        )}
      </div>
    </form>
  );
}

/** A select cannot show its value before its options are there, so the form waits for them. */
function BudgetForm(props: ComponentProps<typeof BudgetFields>) {
  const { workspace } = useWorkspace();
  const query = useQuery(categoriesQuery(workspace.id));
  if (query.isError && !query.data) return <LoadError error={query.error} retry={query.refetch} />;
  if (!query.data) return <Loading />;
  return <BudgetFields {...props} />;
}

export function BudgetsPage() {
  const { workspace, settings, canWrite } = useWorkspace();
  const { locale } = settings;
  const [month, setMonth] = useState(() => todayIn(settings.timezone).slice(0, 7));
  const query = useQuery(budgetsQuery(workspace.id, month));
  const data = query.data;
  const money = (amount: string) => formatMoney(amount, data!.currency, locale);
  const status = (item: Pick<Item, 'remaining'>) =>
    compare(item.remaining, '0') < 0
      ? `${money(abs(item.remaining))} over`
      : `${money(item.remaining)} left`;
  const tone = (used: number) => (used > 1 ? 'danger' : used >= 0.8 ? 'warning' : 'normal');
  const taken = data?.items.map((item) => item.categoryId) ?? [];
  const add = canWrite && (
    <Drawer
      title="Add budget"
      trigger={
        <Button>
          <Plus size={20} aria-hidden /> Add budget
        </Button>
      }
    >
      {(close) => <BudgetForm month={month} taken={taken} close={close} />}
    </Drawer>
  );

  return (
    <div>
      <PageHeader title="Budgets" action={data && data.items.length > 0 && add} />
      <MonthNav
        title={formatMonth(month, locale)}
        previous={month > '1970-01' ? () => setMonth(monthsEnding(month, 2)[0]!) : undefined}
        next={month < '2099-12' ? () => setMonth(nextMonth(month)) : undefined}
      />
      {query.isPending ? (
        <Loading label="Loading budgets" />
      ) : query.isError ? (
        <div className="mt-6">
          <LoadError error={query.error} retry={query.refetch} />
        </div>
      ) : (
        <div
          aria-busy={query.isPlaceholderData}
          className={cx('mt-6', query.isPlaceholderData && 'opacity-60')}
        >
          {data!.missingRates.length > 0 && (
            <div className="mb-6">
              <Notice>
                Amounts in {new Intl.ListFormat('en').format(data!.missingRates)} are left out,
                because no exchange rate covers them.{' '}
                <Link to="/settings/exchange-rates" className="text-link">
                  Add a rate
                </Link>
              </Notice>
            </div>
          )}
          {data!.items.length === 0 ? (
            <EmptyState
              title="No budgets this month"
              text="Pick a category, such as groceries, and set how much you want to spend on it each month."
              action={add}
            />
          ) : (
            <>
              <div className="mb-6 px-1">
                <p className={cx('figure-lg mb-3', data!.total.used > 1 && 'text-danger')}>
                  {status(data!.total)}
                </p>
                <Meter
                  value={data!.total.used}
                  tone={tone(data!.total.used)}
                  label="All budgets used"
                  track="bg-line"
                />
                <p className="mt-2 text-sm text-muted tabular-nums">
                  {money(data!.total.spent)} spent of {money(data!.total.amount)} budgeted
                </p>
              </div>
              <ul className="panel rows">
                {data!.items.map((item) => (
                  <li key={item.categoryId} className="py-4">
                    <div className="mb-2.5 flex items-baseline justify-between gap-4">
                      {canWrite ? (
                        <Drawer
                          title="Edit budget"
                          trigger={
                            <button
                              type="button"
                              className="-my-2.5 min-w-0 flex-1 truncate py-2.5 text-left font-medium"
                            >
                              {item.name}
                            </button>
                          }
                        >
                          {(close) => (
                            <BudgetForm month={month} item={item} taken={taken} close={close} />
                          )}
                        </Drawer>
                      ) : (
                        <span className="truncate font-medium">{item.name}</span>
                      )}
                      <span
                        className={cx(
                          'text-sm font-medium whitespace-nowrap tabular-nums',
                          item.used > 1 && 'text-danger',
                        )}
                      >
                        {status(item)}
                      </span>
                    </div>
                    <Meter
                      value={item.used}
                      tone={tone(item.used)}
                      label={`${item.name} budget used`}
                    />
                    <p className="mt-1.5 text-sm text-muted tabular-nums">
                      {money(item.spent)} of {money(item.amount)}
                    </p>
                  </li>
                ))}
              </ul>
            </>
          )}
          {data!.unbudgeted.some((item) => !isZero(item.amount)) && (
            <section className="mt-8">
              <GroupTitle title="Spending without a budget" />
              <ul className="panel rows">
                {data!.unbudgeted.map(({ categoryId, name, amount }) => (
                  <li key={categoryId ?? 'none'} className="flex min-h-14 items-center gap-4">
                    <span className="min-w-0 flex-1 truncate">{name ?? 'No category'}</span>
                    <span className="tabular-nums">{money(amount)}</span>
                    {categoryId && canWrite && (
                      <Drawer
                        title="Add budget"
                        trigger={
                          <button
                            type="button"
                            aria-label={`Set budget for ${name}`}
                            className="min-h-11 text-sm text-link"
                          >
                            Set budget
                          </button>
                        }
                      >
                        {(close) => (
                          <BudgetForm
                            month={month}
                            categoryId={categoryId}
                            taken={taken}
                            close={close}
                          />
                        )}
                      </Drawer>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
