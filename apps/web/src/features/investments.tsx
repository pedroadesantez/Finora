import { compare, ratio, todayIn } from '@finora/finance';
import {
  createInvestmentEntrySchema,
  createInvestmentSchema,
  INVESTMENT_TYPES,
  setPriceSchema,
  type Account,
  type Category,
  type Investment,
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
  formatPrice,
  parseAmount,
} from '../lib/money';
import {
  investmentEntriesQuery,
  investmentsQuery,
  pricesQuery,
  useWorkspace,
} from '../lib/records';
import { currencyOptions } from '../lib/util';
import {
  AccountFields,
  accountPart,
  CategoryField,
  Figures,
  Gain,
  History,
  MissingRates,
  optionalAmount,
  WithLists,
} from './wealth-parts';

const typeOptions = INVESTMENT_TYPES.map((t) => ({ value: t.code, label: t.name }));
const typeName = (code: Investment['type']) => INVESTMENT_TYPES.find((t) => t.code === code)!.name;

function InvestmentForm({ investment, close }: { investment?: Investment; close: () => void }) {
  const { workspace, base } = useWorkspace();
  const { act, busy } = useAct(close);
  const schema = z
    .object({
      name: z.string(),
      symbol: z.string(),
      type: z.string(),
      currency: z.string(),
      notes: z.string(),
    })
    .transform((v) => ({ ...v, symbol: orNull(v.symbol), notes: orNull(v.notes) }))
    .pipe(checkedBy(createInvestmentSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: investment?.name ?? '',
      symbol: investment?.symbol ?? '',
      type: investment?.type ?? 'fund',
      currency: investment?.currency ?? workspace.baseCurrency,
      notes: investment?.notes ?? '',
    },
  });
  const { errors } = form.formState;
  const fail = (error: unknown) => showServerErrors(form, error);
  const path = `${base}/investments${investment ? `/${investment.id}` : ''}`;
  const submit = form.handleSubmit(({ currency, ...body }) =>
    act(
      () =>
        investment
          ? api(path, { method: 'PATCH', body: { ...body, version: investment.version } })
          : api(path, { method: 'POST', body: { ...body, currency } }),
      investment ? 'Changes saved' : 'Investment added. Record what you hold next.',
      fail,
    ),
  );
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <TextField
        label="Name"
        autoComplete="off"
        placeholder="For example, World index fund"
        error={errors.name?.message}
        {...form.register('name')}
      />
      <TextField
        label="Symbol (optional)"
        autoComplete="off"
        error={errors.symbol?.message}
        {...form.register('symbol')}
      />
      <SelectField
        label="Type"
        options={typeOptions}
        error={errors.type?.message}
        {...form.register('type')}
      />
      {!investment && (
        <SelectField
          label="Currency"
          options={currencyOptions}
          error={errors.currency?.message}
          {...form.register('currency')}
        />
      )}
      <TextAreaField
        label="Notes (optional)"
        error={errors.notes?.message}
        {...form.register('notes')}
      />
      <div className="form-actions">
        <Button type="submit" busy={busy} className="min-h-13">
          {investment ? 'Save changes' : 'Add investment'}
        </Button>
        {investment && (
          <ConfirmDialog
            trigger={
              <Button variant="secondary" disabled={busy}>
                Delete
              </Button>
            }
            title={`Delete “${investment.name}”?`}
            description="This works only when it has no purchases, sales or dividends."
            action="Delete"
            onConfirm={() =>
              act(
                () => api(`${path}?version=${investment.version}`, { method: 'DELETE' }),
                'Investment deleted',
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
  { value: 'buy', label: 'Purchase' },
  { value: 'sell', label: 'Sale' },
  { value: 'dividend', label: 'Dividend or interest' },
  { value: 'split', label: 'Split or bonus units' },
];

function EntryFields({
  investment,
  accounts,
  categories,
  close,
}: {
  investment: Investment;
  accounts: Account[];
  categories: Category[];
  close: () => void;
}) {
  const { settings, base } = useWorkspace();
  const { locale } = settings;
  const { currency } = investment;
  const { act, busy } = useAct(close);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const schema = z
    .object({
      kind: z.string(),
      date: z.string(),
      quantity: z.string(),
      amount: z.string(),
      fees: z.string(),
      accountId: z.string(),
      accountAmount: z.string(),
      categoryId: z.string(),
      note: z.string(),
    })
    .transform((v) => ({
      ...v,
      ...accountPart(v, accounts, currency, locale),
      quantity: v.kind === 'dividend' ? null : optionalAmount(v.quantity, locale),
      amount: v.kind === 'split' ? null : optionalAmount(v.amount, locale),
      fees: v.kind === 'split' ? '0' : (optionalAmount(v.fees, locale) ?? '0'),
      categoryId: v.kind === 'dividend' ? orNull(v.categoryId) : null,
      note: orNull(v.note),
    }))
    .pipe(checkedBy(createInvestmentEntrySchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      kind: 'buy',
      date: todayIn(settings.timezone),
      quantity: '',
      amount: '',
      fees: '',
      accountId: '',
      accountAmount: '',
      categoryId: '',
      note: '',
    },
  });
  const { errors } = form.formState;
  const [kind, accountId, quantity, amount] = useWatch({
    control: form.control,
    name: ['kind', 'accountId', 'quantity', 'amount'],
  });
  const [units, total] = [parseAmount(quantity, locale), parseAmount(amount, locale)];
  const each = units && total && compare(units, '0') > 0 ? ratio(total, units) : null;
  return (
    <form
      onSubmit={form.handleSubmit((body) =>
        act(
          () =>
            api(`${base}/investments/${investment.id}/entries`, {
              method: 'POST',
              body,
              idempotencyKey,
            }),
          'Entry recorded',
          (error) => showServerErrors(form, error),
        ),
      )}
      noValidate
      className="space-y-5"
    >
      <p className="text-lg font-semibold">{investment.name}</p>
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <SelectField label="What happened?" options={entryKinds} {...form.register('kind')} />
      <TextField label="Date" type="date" error={errors.date?.message} {...form.register('date')} />
      {kind !== 'dividend' && (
        <TextField
          label={kind === 'split' ? 'Units added' : 'Units'}
          inputMode="decimal"
          autoComplete="off"
          hint={
            kind === 'buy'
              ? undefined
              : `You hold ${formatNumber(investment.quantity, locale)} today.`
          }
          error={errors.quantity?.message}
          {...form.register('quantity')}
        />
      )}
      {kind !== 'split' && (
        <>
          <TextField
            label={`Total before fees (${currency})`}
            inputMode="decimal"
            autoComplete="off"
            placeholder={amountExample(currency, locale)}
            hint={
              each !== null && kind !== 'dividend'
                ? `About ${formatMoney(String(each), currency, locale)} a unit`
                : undefined
            }
            error={errors.amount?.message}
            {...form.register('amount')}
          />
          <TextField
            label={`${kind === 'buy' ? 'Fees' : 'Fees and tax withheld'} (${currency}, optional)`}
            inputMode="decimal"
            autoComplete="off"
            error={errors.fees?.message}
            {...form.register('fees')}
          />
          <AccountFields
            accounts={accounts}
            accountId={accountId}
            currency={currency}
            label={kind === 'buy' ? 'Paid from' : 'Paid into'}
            none={kind === 'buy' ? 'No account, I already owned these' : 'No account in Finora'}
            amountLabel={kind === 'buy' ? 'Amount that left the account' : 'Amount that arrived'}
            account={form.register('accountId')}
            amount={form.register('accountAmount')}
            errors={errors}
          />
        </>
      )}
      {kind === 'dividend' && accountId && (
        <CategoryField
          categories={categories}
          kind="income"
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
      <Button type="submit" busy={busy} className="min-h-13 w-full">
        Record
      </Button>
    </form>
  );
}

function PriceForm({ investment, close }: { investment: Investment; close: () => void }) {
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const { currency } = investment;
  const { act, busy } = useAct(close);
  const history = useQuery(pricesQuery(workspace.id, investment.id));
  const path = `${base}/investments/${investment.id}/prices`;
  const schema = z
    .object({ date: z.string(), price: z.string() })
    .transform((v) => ({ ...v, price: parseAmount(v.price, locale) ?? '' }))
    .pipe(checkedBy(setPriceSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { date: todayIn(settings.timezone), price: '' },
  });
  const { errors } = form.formState;
  return (
    <>
      <form
        onSubmit={form.handleSubmit((body) =>
          act(
            () => api(path, { method: 'PUT', body }),
            'Price saved',
            (error) => showServerErrors(form, error),
          ),
        )}
        noValidate
        className="space-y-5"
      >
        <p className="text-lg font-semibold">{investment.name}</p>
        {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
        <TextField
          label={`Price of one unit (${currency})`}
          inputMode="decimal"
          autoComplete="off"
          hint={
            investment.price && investment.priceDate
              ? `Now ${formatPrice(investment.price, currency, locale)}, from ${formatDate(investment.priceDate, locale)}.`
              : undefined
          }
          error={errors.price?.message}
          {...form.register('price')}
        />
        <TextField
          label="Date"
          type="date"
          error={errors.date?.message}
          {...form.register('date')}
        />
        <Button type="submit" busy={busy} className="min-h-13 w-full">
          Save price
        </Button>
      </form>
      <History
        title="Prices you entered"
        query={history}
        path={path}
        empty="None yet. Until then Finora uses the price of your last purchase or sale."
        describe={(p) => ({
          title: formatPrice(p.price, currency, locale),
          detail: formatDate(p.date, locale),
        })}
        note="The value then follows an earlier price."
      />
    </>
  );
}

function Details({ investment, close }: { investment: Investment; close: () => void }) {
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const history = useQuery(investmentEntriesQuery(workspace.id, investment.id));
  const money = (amount: string) => formatMoney(amount, investment.currency, locale);
  const units = (quantity: string | null) => `${formatNumber(quantity ?? '0', locale)} units`;
  return (
    <>
      <InvestmentForm investment={investment} close={close} />
      <History
        title="History"
        query={history}
        path={`${base}/investments/${investment.id}/entries`}
        empty="Nothing recorded yet."
        describe={(e) => ({
          title: {
            buy: `Bought ${units(e.quantity)} for ${money(e.amount ?? '0')}`,
            sell: `Sold ${units(e.quantity)} for ${money(e.amount ?? '0')}`,
            dividend: `Dividend of ${money(e.amount ?? '0')}`,
            split: `${units(e.quantity)} added by a split`,
          }[e.kind],
          detail: [
            formatDate(e.date, locale),
            /[1-9]/.test(e.fees) && `${money(e.fees)} fees`,
            e.accountName,
            e.note,
          ]
            .filter(Boolean)
            .join(' · '),
        })}
        note="Its entry in your account is removed too."
      />
    </>
  );
}

function Row({ investment }: { investment: Investment }) {
  const { settings, canWrite } = useWorkspace();
  const { locale } = settings;
  const { name, symbol, currency, quantity, price, priceDate } = investment;
  const held = compare(quantity, '0') > 0;
  return (
    <li className="panel py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <p className="min-w-0 text-[1.0625rem] font-semibold tracking-[-0.01em] break-words">
          {name}
          {symbol && <span className="font-normal text-muted"> {symbol}</span>}
        </p>
        <p className="figure-md">{formatMoney(investment.value, currency, locale)}</p>
      </div>
      <div className="mt-1 space-y-0.5 text-sm text-muted">
        <p>
          {typeName(investment.type)}
          {held && price
            ? ` · ${formatNumber(quantity, locale)} units at ${formatPrice(price, currency, locale)}, ${formatDate(priceDate!, locale)}`
            : investment.entryCount > 0
              ? ' · Sold'
              : ' · Nothing recorded yet'}
        </p>
        {held && (
          <p>
            <Gain amount={investment.unrealizedGain} currency={currency} /> on paper
          </p>
        )}
      </div>
      {canWrite && (
        <div className="mt-4 flex items-center gap-2.5 [&>button:not(.icon-button)]:grow">
          <Drawer
            title="Record"
            trigger={
              <Button variant="secondary" aria-label={`Record for ${name}`}>
                Record
              </Button>
            }
          >
            {(close) => (
              <WithLists>
                {(lists) => <EntryFields investment={investment} {...lists} close={close} />}
              </WithLists>
            )}
          </Drawer>
          {held && (
            <Drawer
              title="Update price"
              trigger={
                <Button variant="secondary" aria-label={`Update price of ${name}`}>
                  Update price
                </Button>
              }
            >
              {(close) => <PriceForm investment={investment} close={close} />}
            </Drawer>
          )}
          <Drawer
            title="Investment"
            trigger={
              <button type="button" aria-label={`Edit ${name}`} className="icon-button">
                <Pencil size={18} aria-hidden />
              </button>
            }
          >
            {(close) => <Details investment={investment} close={close} />}
          </Drawer>
        </div>
      )}
    </li>
  );
}

/** How the value is spread. Only when one currency makes the parts comparable. */
function Allocation({
  items,
  total,
  currency,
}: {
  items: Investment[];
  total: string;
  currency: string;
}) {
  const held = items
    .filter((item) => compare(item.value, '0') > 0)
    .sort((a, b) => compare(b.value, a.value));
  if (held.length < 2 || held.some((item) => item.currency !== currency)) return null;
  return (
    <section aria-label="Allocation" className="panel mb-3 py-5">
      <h2 className="mb-4">Allocation</h2>
      <ul className="space-y-3.5">
        {held.map((item) => {
          const share = ratio(item.value, total);
          return (
            <li key={item.id}>
              <div className="mb-1.5 flex justify-between gap-3 text-sm">
                <span className="truncate">
                  {typeName(item.type)}: {item.name}
                </span>
                <span className="font-medium tabular-nums">{Math.round(share * 100)}%</span>
              </div>
              <Meter value={share} label={`Share of ${item.name}`} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function InvestmentsPage() {
  const { workspace, settings, canWrite } = useWorkspace();
  const query = useQuery(investmentsQuery(workspace.id));
  const data = query.data;
  const add = canWrite && (
    <Drawer
      title="Add investment"
      trigger={
        // The full label does not fit next to the title on a small phone.
        <Button aria-label="Add investment">
          <Plus size={20} aria-hidden /> Add
        </Button>
      }
    >
      {(close) => <InvestmentForm close={close} />}
    </Drawer>
  );
  return (
    <div>
      <PageHeader title="Investments" action={data && data.items.length > 0 && add} />
      {query.isPending ? (
        <Loading label="Loading investments" />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : data!.items.length === 0 ? (
        <EmptyState
          title="Follow what you invest"
          text="Add a fund, stock or other investment, then record purchases, sales and dividends. You enter prices yourself."
          action={add}
        />
      ) : (
        <>
          <MissingRates currencies={data!.missingRates} />
          <Figures
            items={[
              {
                label: 'Value today',
                value: formatMoney(data!.total.value, data!.currency, settings.locale),
              },
              {
                label: 'Gain on paper',
                value: <Gain amount={data!.total.unrealizedGain} currency={data!.currency} />,
              },
              {
                label: 'Gain from sales',
                value: <Gain amount={data!.total.realizedGain} currency={data!.currency} />,
              },
              {
                label: 'Dividends',
                value: formatMoney(data!.total.dividends, data!.currency, settings.locale),
              },
            ]}
          />
          <Allocation items={data!.items} total={data!.total.value} currency={data!.currency} />
          <ul className="space-y-3">
            {data!.items.map((item) => (
              <Row key={item.id} investment={item} />
            ))}
          </ul>
          <p className="mt-4 text-sm text-muted">
            Gains use the average cost of your units, fees included. Tax rules can differ, so do not
            copy them into a tax return.
          </p>
        </>
      )}
    </div>
  );
}
