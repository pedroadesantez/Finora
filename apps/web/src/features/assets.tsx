import { todayIn } from '@finora/finance';
import {
  ASSET_TYPES,
  createAssetSchema,
  sellAssetSchema,
  setValuationSchema,
  type Account,
  type Asset,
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
  Notice,
  PageHeader,
  SelectField,
  TextAreaField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { checkedBy, orNull, showServerErrors, useAct } from '../lib/forms';
import { amountExample, formatDate, formatMoney, parseAmount } from '../lib/money';
import { assetsQuery, useWorkspace, valuationsQuery } from '../lib/records';
import { currencyOptions } from '../lib/util';
import {
  AccountFields,
  accountPart,
  Figures,
  Gain,
  History,
  MissingRates,
  WithLists,
} from './wealth-parts';

const typeOptions = ASSET_TYPES.map((t) => ({ value: t.code, label: t.name }));
const typeName = (code: Asset['type']) => ASSET_TYPES.find((t) => t.code === code)!.name;

function AssetFields({
  asset,
  accounts,
  close,
}: {
  asset?: Asset;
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
      currency: z.string(),
      acquiredOn: z.string(),
      cost: z.string(),
      accountId: z.string(),
      accountAmount: z.string(),
      notes: z.string(),
    })
    .transform((v) => ({
      ...v,
      ...accountPart(v, accounts, v.currency, locale, true),
      cost: parseAmount(v.cost, locale) ?? '',
      notes: orNull(v.notes),
    }))
    .pipe(checkedBy(createAssetSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: asset?.name ?? '',
      type: asset?.type ?? 'property',
      currency: asset?.currency ?? workspace.baseCurrency,
      acquiredOn: asset?.acquiredOn ?? todayIn(settings.timezone),
      // Not shown when editing, but the shared schema still checks it.
      cost: asset ? '1' : '',
      accountId: '',
      accountAmount: '',
      notes: asset?.notes ?? '',
    },
  });
  const { errors } = form.formState;
  const [currency, accountId] = useWatch({
    control: form.control,
    name: ['currency', 'accountId'],
  });
  const fail = (error: unknown) => showServerErrors(form, error);
  const path = `${base}/assets${asset ? `/${asset.id}` : ''}`;
  const submit = form.handleSubmit((body) =>
    act(
      () =>
        asset
          ? api(path, {
              method: 'PATCH',
              body: { name: body.name, type: body.type, notes: body.notes, version: asset.version },
            })
          : api(path, { method: 'POST', body, idempotencyKey }),
      asset ? 'Changes saved' : 'Asset added',
      fail,
    ),
  );
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <TextField
        label="Name"
        autoComplete="off"
        placeholder="For example, Apartment"
        error={errors.name?.message}
        {...form.register('name')}
      />
      <SelectField
        label="Type"
        options={typeOptions}
        error={errors.type?.message}
        {...form.register('type')}
      />
      {!asset && (
        <>
          <SelectField
            label="Currency"
            options={currencyOptions}
            error={errors.currency?.message}
            {...form.register('currency')}
          />
          <TextField
            label={`What it cost (${currency})`}
            inputMode="decimal"
            autoComplete="off"
            placeholder={amountExample(currency, locale)}
            error={errors.cost?.message}
            {...form.register('cost')}
          />
          <TextField
            label="Owned since"
            type="date"
            error={errors.acquiredOn?.message}
            {...form.register('acquiredOn')}
          />
          <AccountFields
            accounts={accounts}
            accountId={accountId}
            currency={currency}
            label="Paid from"
            none="No account, I already owned it"
            amountLabel="Paid from this account"
            partly
            account={form.register('accountId')}
            amount={form.register('accountAmount')}
            errors={errors}
          />
          {accountId && (
            <p className="text-sm text-muted">
              If a loan paid the rest, add it under Loans without an account.
            </p>
          )}
        </>
      )}
      <TextAreaField
        label="Notes (optional)"
        error={errors.notes?.message}
        {...form.register('notes')}
      />
      <div className="flex flex-wrap gap-3 border-t border-line pt-5">
        <Button type="submit" busy={busy}>
          {asset ? 'Save changes' : 'Add asset'}
        </Button>
        {asset?.soldOn && (
          <ConfirmDialog
            trigger={
              <Button variant="secondary" disabled={busy}>
                Undo sale
              </Button>
            }
            title="Undo this sale?"
            description="You own it again, and the money from the sale leaves your account."
            action="Undo sale"
            onConfirm={() =>
              act(() => api(`${path}/sale`, { method: 'DELETE' }), 'Sale undone', fail)
            }
          />
        )}
        {asset && (
          <ConfirmDialog
            trigger={
              <Button variant="secondary" disabled={busy}>
                Delete
              </Button>
            }
            title={`Delete “${asset.name}”?`}
            description="Its valuations go too, and its purchase and sale are taken out of your accounts. If you sold it, record a sale instead."
            action="Delete"
            onConfirm={() =>
              act(
                () => api(`${path}?version=${asset.version}`, { method: 'DELETE' }),
                'Asset deleted',
                fail,
              )
            }
          />
        )}
      </div>
    </form>
  );
}

function ValueForm({ asset, close }: { asset: Asset; close: () => void }) {
  const { workspace, settings, base } = useWorkspace();
  const { locale } = settings;
  const { act, busy } = useAct(close);
  const history = useQuery(valuationsQuery(workspace.id, asset.id));
  const path = `${base}/assets/${asset.id}/valuations`;
  const schema = z
    .object({ date: z.string(), value: z.string() })
    .transform((v) => ({ ...v, value: parseAmount(v.value, locale) ?? '' }))
    .pipe(checkedBy(setValuationSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { date: todayIn(settings.timezone), value: '' },
  });
  const { errors } = form.formState;
  return (
    <>
      <form
        onSubmit={form.handleSubmit((body) =>
          act(
            () => api(path, { method: 'PUT', body }),
            'Value saved',
            (error) => showServerErrors(form, error),
          ),
        )}
        noValidate
        className="space-y-5"
      >
        <p className="text-lg font-semibold">{asset.name}</p>
        {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
        <TextField
          label={`What it is worth (${asset.currency})`}
          inputMode="decimal"
          autoComplete="off"
          placeholder={amountExample(asset.currency, locale)}
          hint="Your best estimate. A change in value is not income or an expense."
          error={errors.value?.message}
          {...form.register('value')}
        />
        <TextField
          label="Date"
          type="date"
          error={errors.date?.message}
          {...form.register('date')}
        />
        <Button type="submit" busy={busy}>
          Save value
        </Button>
      </form>
      <History
        title="Earlier values"
        query={history}
        path={path}
        empty="None yet. Until then Finora uses what it cost."
        describe={(v) => ({
          title: formatMoney(v.value, asset.currency, locale),
          detail: formatDate(v.date, locale),
        })}
        note="The asset then follows an earlier value."
      />
    </>
  );
}

function SaleFields({
  asset,
  accounts,
  close,
}: {
  asset: Asset;
  accounts: Account[];
  close: () => void;
}) {
  const { settings, base } = useWorkspace();
  const { locale } = settings;
  const { act, busy } = useAct(close);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const schema = z
    .object({
      date: z.string(),
      price: z.string(),
      accountId: z.string(),
      accountAmount: z.string(),
    })
    .transform((v) => ({
      ...v,
      ...accountPart(v, accounts, asset.currency, locale),
      price: parseAmount(v.price, locale) ?? '',
    }))
    .pipe(checkedBy(sellAssetSchema));
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      date: todayIn(settings.timezone),
      price: '',
      accountId: '',
      accountAmount: '',
    },
  });
  const { errors } = form.formState;
  const accountId = useWatch({ control: form.control, name: 'accountId' });
  return (
    <form
      onSubmit={form.handleSubmit((body) =>
        act(
          () => api(`${base}/assets/${asset.id}/sale`, { method: 'POST', body, idempotencyKey }),
          'Sale recorded',
          (error) => showServerErrors(form, error),
        ),
      )}
      noValidate
      className="space-y-5"
    >
      <p className="text-lg font-semibold">{asset.name}</p>
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <TextField
        label={`What you received (${asset.currency})`}
        inputMode="decimal"
        autoComplete="off"
        placeholder={amountExample(asset.currency, locale)}
        hint="After selling costs."
        error={errors.price?.message}
        {...form.register('price')}
      />
      <TextField label="Date" type="date" error={errors.date?.message} {...form.register('date')} />
      <AccountFields
        accounts={accounts}
        accountId={accountId}
        currency={asset.currency}
        label="Paid into"
        none="No account in Finora"
        amountLabel="Amount that arrived"
        account={form.register('accountId')}
        amount={form.register('accountAmount')}
        errors={errors}
      />
      <Button type="submit" busy={busy}>
        Record sale
      </Button>
    </form>
  );
}

function Row({ asset }: { asset: Asset }) {
  const { settings, canWrite } = useWorkspace();
  const { locale } = settings;
  const money = (amount: string) => formatMoney(amount, asset.currency, locale);
  return (
    <li className="py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <p className="min-w-0 text-lg font-semibold break-words">{asset.name}</p>
        <p className="text-lg font-semibold tabular-nums">
          {money(asset.salePrice ?? asset.value)}
        </p>
      </div>
      <div className="mt-1 flex flex-wrap justify-between gap-x-4 text-muted">
        <p>
          {typeName(asset.type)} ·{' '}
          {asset.soldOn
            ? `Sold ${formatDate(asset.soldOn, locale)}`
            : asset.valuedOn
              ? `Valued ${formatDate(asset.valuedOn, locale)}`
              : `Bought ${formatDate(asset.acquiredOn, locale)}`}
        </p>
        <p>
          <Gain amount={asset.gain} currency={asset.currency} /> since you paid {money(asset.cost)}
        </p>
      </div>
      {canWrite && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {!asset.soldOn && (
            <>
              <Drawer
                title="Update value"
                trigger={
                  <Button variant="secondary" aria-label={`Update value of ${asset.name}`}>
                    Update value
                  </Button>
                }
              >
                {(close) => <ValueForm asset={asset} close={close} />}
              </Drawer>
              <Drawer
                title="Record a sale"
                trigger={
                  <Button variant="secondary" aria-label={`Sell ${asset.name}`}>
                    Sell
                  </Button>
                }
              >
                {(close) => (
                  <WithLists>
                    {({ accounts }) => (
                      <SaleFields asset={asset} accounts={accounts} close={close} />
                    )}
                  </WithLists>
                )}
              </Drawer>
            </>
          )}
          <Drawer
            title="Edit asset"
            trigger={
              <button
                type="button"
                aria-label={`Edit ${asset.name}`}
                className="grid size-11 place-items-center rounded-lg text-muted hover:bg-sunken hover:text-ink"
              >
                <Pencil size={18} aria-hidden />
              </button>
            }
          >
            {(close) => <AssetFields asset={asset} accounts={[]} close={close} />}
          </Drawer>
        </div>
      )}
    </li>
  );
}

export function AssetsPage() {
  const { workspace, settings, canWrite } = useWorkspace();
  const query = useQuery(assetsQuery(workspace.id));
  const data = query.data;
  const [owned, sold] = [
    data?.items.filter((a) => !a.soldOn) ?? [],
    data?.items.filter((a) => a.soldOn) ?? [],
  ];
  const add = canWrite && (
    <Drawer
      title="Add asset"
      trigger={
        <Button>
          <Plus size={20} aria-hidden /> Add asset
        </Button>
      }
    >
      {(close) => (
        <WithLists>{({ accounts }) => <AssetFields accounts={accounts} close={close} />}</WithLists>
      )}
    </Drawer>
  );
  return (
    <div className="max-w-3xl">
      <PageHeader title="Assets" action={data && data.items.length > 0 && add} />
      {query.isPending ? (
        <Loading label="Loading assets" />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : data!.items.length === 0 ? (
        <EmptyState
          title="Add what you own"
          text="A home, a car or anything else of value. Update what it is worth whenever you like."
          action={add}
        />
      ) : (
        <>
          <MissingRates currencies={data!.missingRates} />
          <Figures
            items={[
              {
                label: 'Value today',
                value: formatMoney(data!.total, data!.currency, settings.locale),
              },
            ]}
          />
          {owned.length > 0 && (
            <ul className="divide-y divide-line border-y border-line">
              {owned.map((item) => (
                <Row key={item.id} asset={item} />
              ))}
            </ul>
          )}
          {sold.length > 0 && (
            <section className="mt-10">
              <h2 className="mb-2 text-xl font-semibold">Sold</h2>
              <ul className="divide-y divide-line border-y border-line">
                {sold.map((item) => (
                  <Row key={item.id} asset={item} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
