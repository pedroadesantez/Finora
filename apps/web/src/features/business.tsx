import { isZero, todayIn } from '@finora/finance';
import {
  businessProfileInputSchema,
  can,
  createBusinessSchema,
  type BusinessProfile,
  type Workspace,
} from '@finora/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, Outlet, useNavigate } from 'react-router';
import { z } from 'zod';
import { useToast } from '../components/toast';
import {
  Button,
  buttonClass,
  Drawer,
  EmptyState,
  LoadError,
  Loading,
  Notice,
  Section,
  SelectField,
  TextAreaField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { checkedBy, orNull, showServerErrors } from '../lib/forms';
import { formatMoney } from '../lib/money';
import {
  businessQuery,
  businessSummaryQuery,
  useRefreshRecords,
  useWorkspace,
} from '../lib/records';
import { useUpdateAccount } from '../lib/session';
import { countryOptions, currencyOptions, cx } from '../lib/util';
import { PERIODS, periodDates, type Period } from '../lib/periods';
import { openWorkspace } from '../lib/workspace';
import { SettingsForm } from './settings';
import { MissingRates } from './wealth-parts';

export function BusinessOnly() {
  const { isBusiness } = useWorkspace();
  if (isBusiness) return <Outlet />;
  return (
    <EmptyState
      title="This page belongs to a business"
      text="Open one of your businesses, or add one in Settings."
      action={
        <Link to="/settings/workspace" className={buttonClass()}>
          Go to Settings
        </Link>
      }
    />
  );
}

const businessForm = z
  .object({ name: z.string(), baseCurrency: z.string(), country: z.string() })
  .transform((v) => ({ ...v, country: v.country || null }))
  .pipe(checkedBy(createBusinessSchema));

function BusinessFields({ close }: { close: () => void }) {
  const { workspace } = useWorkspace();
  const update = useUpdateAccount();
  const navigate = useNavigate();
  const toast = useToast();
  const form = useForm<z.input<typeof businessForm>, unknown, z.output<typeof businessForm>>({
    resolver: zodResolver(businessForm),
    defaultValues: {
      name: '',
      baseCurrency: workspace.baseCurrency,
      country: workspace.country ?? '',
    },
  });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (body) => {
    try {
      const saved = await api<Workspace>('/workspaces', { method: 'POST', body });
      update((account) => ({ ...account, workspaces: [...account.workspaces, saved] }));
      close();
      openWorkspace(saved.id);
      navigate('/');
      toast(`${saved.name} is ready`);
    } catch (error) {
      showServerErrors(form, error);
    }
  });
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <TextField
        label="Business name"
        autoComplete="organization"
        error={errors.name?.message}
        {...form.register('name')}
      />
      <SelectField
        label="Main currency"
        options={currencyOptions}
        error={errors.baseCurrency?.message}
        {...form.register('baseCurrency')}
      />
      <SelectField
        label="Country"
        placeholder="Not set"
        options={countryOptions}
        error={errors.country?.message}
        {...form.register('country')}
      />
      <Button type="submit" busy={isSubmitting} className="min-h-13 w-full">
        Add business
      </Button>
    </form>
  );
}
export const AddBusiness = () => (
  <Drawer title="Add business" trigger={<Button variant="secondary">Add business</Button>}>
    {(close) => <BusinessFields close={close} />}
  </Drawer>
);

/* What invoices show */
const wholeNumber = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : Number.NaN);
const profileForm = z
  .object({
    legalName: z.string(),
    address: z.string(),
    taxId: z.string(),
    email: z.string(),
    phone: z.string(),
    paymentDetails: z.string(),
    footer: z.string(),
    invoicePrefix: z.string(),
    nextNumber: z.string(),
    paymentDays: z.string(),
    version: z.number(),
  })
  .transform((v) => ({
    ...v,
    address: orNull(v.address),
    taxId: orNull(v.taxId),
    email: orNull(v.email),
    phone: orNull(v.phone),
    paymentDetails: orNull(v.paymentDetails),
    footer: orNull(v.footer),
    nextNumber: wholeNumber(v.nextNumber),
    paymentDays: wholeNumber(v.paymentDays),
  }))
  .pipe(checkedBy(businessProfileInputSchema));
const toProfileForm = (p: BusinessProfile) => ({
  legalName: p.legalName,
  address: p.address ?? '',
  taxId: p.taxId ?? '',
  email: p.email ?? '',
  phone: p.phone ?? '',
  paymentDetails: p.paymentDetails ?? '',
  footer: p.footer ?? '',
  invoicePrefix: p.invoicePrefix,
  nextNumber: String(p.nextNumber),
  paymentDays: String(p.paymentDays),
  version: p.version,
});

function ProfileFields({ profile }: { profile: BusinessProfile }) {
  const { base } = useWorkspace();
  const refresh = useRefreshRecords();
  const form = useForm<z.input<typeof profileForm>, unknown, z.output<typeof profileForm>>({
    resolver: zodResolver(profileForm),
    defaultValues: toProfileForm(profile),
  });
  const { errors } = form.formState;
  return (
    <SettingsForm
      form={form}
      onSave={async (body) => {
        const saved = await api<BusinessProfile>(`${base}/business`, { method: 'PUT', body });
        form.reset(toProfileForm(saved));
        await refresh();
      }}
    >
      <TextField
        label="Legal name"
        error={errors.legalName?.message}
        {...form.register('legalName')}
      />
      <TextAreaField
        label="Address"
        error={errors.address?.message}
        {...form.register('address')}
      />
      <TextField
        label="Tax number"
        hint="Such as your VAT number."
        error={errors.taxId?.message}
        {...form.register('taxId')}
      />
      <TextField
        label="Email"
        type="email"
        error={errors.email?.message}
        {...form.register('email')}
      />
      <TextField
        label="Phone"
        type="tel"
        error={errors.phone?.message}
        {...form.register('phone')}
      />
      <TextAreaField
        label="How to pay you"
        hint="Such as your bank and IBAN."
        error={errors.paymentDetails?.message}
        {...form.register('paymentDetails')}
      />
      <TextAreaField
        label="Text at the bottom"
        error={errors.footer?.message}
        {...form.register('footer')}
      />
      <div className="grid gap-5">
        <TextField
          label="Number starts with"
          error={errors.invoicePrefix?.message}
          {...form.register('invoicePrefix')}
        />
        <TextField
          label="Next number"
          inputMode="numeric"
          error={errors.nextNumber?.message}
          {...form.register('nextNumber')}
        />
      </div>
      <TextField
        label="Days to pay"
        inputMode="numeric"
        hint="Sets the due date of new invoices."
        error={errors.paymentDays?.message}
        {...form.register('paymentDays')}
      />
    </SettingsForm>
  );
}

export function InvoicingPage() {
  const { workspace } = useWorkspace();
  const query = useQuery(businessQuery(workspace.id));
  return (
    <Section
      title="Your invoices"
      description="These details appear on the invoices you issue. Invoices already issued keep the old ones."
    >
      <title>Invoicing · Finora</title>
      {!can(workspace.role, 'workspace:update') ? (
        <Notice>Only owners and admins can change these details.</Notice>
      ) : query.isPending ? (
        <Loading />
      ) : query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : (
        <ProfileFields key={workspace.id} profile={query.data} />
      )}
    </Section>
  );
}

/* Home */
export function SalesAndTax() {
  const { workspace, settings } = useWorkspace();
  const [period, setPeriod] = useState<Period>('quarter');
  const { from, to } = periodDates(period, todayIn(settings.timezone).slice(0, 7));
  const query = useQuery(businessSummaryQuery(workspace.id, from, to));
  if (query.isError) return <LoadError error={query.error} retry={query.refetch} />;
  if (!query.data) return <Loading />;
  const { currency, sales, purchases, taxDifference, missingRates } = query.data;
  const money = (amount: string) => formatMoney(amount, currency, settings.locale);
  const waiting = (side: typeof sales, title: string, to: string) => (
    <Link
      to={`${to}?state=open`}
      className="flex min-h-15 items-center justify-between gap-3 py-2.5 active:opacity-60"
    >
      <span className="font-medium">{title}</span>{' '}
      <span className="text-right">
        <span className="font-semibold tabular-nums">{money(side.open)}</span>
        {!isZero(side.overdue) && (
          <span className="block text-[0.8125rem] font-medium text-danger">
            {money(side.overdue)} overdue
          </span>
        )}
      </span>
    </Link>
  );
  const columns = [
    ['Sales', sales.net],
    ['Tax on sales', sales.tax],
    ['Purchases', purchases.net],
    ['Tax on purchases', purchases.tax],
    ['Tax difference', taxDifference],
  ] as const;
  return (
    <section>
      <div className="mb-2.5 flex items-center justify-between gap-4 px-1">
        <h2>Invoices</h2>
        <select
          aria-label="Period"
          value={period}
          onChange={(event) => setPeriod(event.target.value as Period)}
          className="min-h-11 rounded-full bg-surface pr-9 pl-4 text-sm font-medium"
        >
          {Object.entries(PERIODS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <MissingRates currencies={missingRates} />
      <div className="panel rows mb-3">
        {waiting(sales, 'Customers owe you', '/invoices')}
        {waiting(purchases, 'You owe suppliers', '/purchases')}
      </div>
      <dl
        aria-busy={query.isPlaceholderData}
        className={cx(
          'panel grid grid-cols-2 gap-x-4 gap-y-4 py-5 *:last:col-span-2',
          query.isPlaceholderData && 'opacity-60',
        )}
      >
        {columns.map(([label, amount]) => (
          <div key={label}>
            <dt className="text-[0.8125rem] text-muted">{label}</dt>
            <dd className="figure-md break-words">{money(amount)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 px-1 text-[0.8125rem] text-muted">
        By invoice date, before tax. Check with your accountant when tax is due where you are.
      </p>
    </section>
  );
}
