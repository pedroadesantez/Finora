import { zodResolver } from '@hookform/resolvers/zod';
import {
  can,
  changePasswordSchema,
  countrySchema,
  currencySchema,
  FORMAT_LOCALES,
  settingsSchema,
  updateProfileSchema,
  workspaceNameSchema,
  type Session,
  type Settings,
  type User,
  type Workspace,
} from '@finora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  ChevronRight,
  Coins,
  FileText,
  Palette,
  ShieldCheck,
  Tags,
  User as User2,
  WandSparkles,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useForm, useWatch, type FieldValues, type UseFormReturn } from 'react-hook-form';
import { Link, Outlet, useLocation } from 'react-router';
import { z } from 'zod';
import { useToast } from '../components/toast';
import {
  Button,
  ConfirmDialog,
  GroupTitle,
  Loading,
  Notice,
  PasswordField,
  RowIcon,
  Section,
  SelectField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { showServerErrors } from '../lib/forms';
import { useWorkspace } from '../lib/records';
import { useAccount, useUpdateAccount } from '../lib/session';
import { countryOptions, currencyOptions, describeDevice, timeZoneOptions } from '../lib/util';
import { AddBusiness } from './business';
import { DeleteAccount } from './delete-account';
import { TwoStepSettings } from './two-step';

const pages = [
  {
    title: 'You',
    items: [
      { path: 'profile', label: 'Profile', detail: 'Your name and email', Icon: User2 },
      {
        path: 'preferences',
        label: 'Preferences',
        detail: 'Theme, formats and reminders',
        Icon: Palette,
      },
      {
        path: 'security',
        label: 'Security',
        detail: 'Password, two-step sign-in, devices',
        Icon: ShieldCheck,
      },
    ],
  },
  {
    title: 'Your records',
    items: [
      {
        path: 'workspace',
        label: 'Workspace',
        detail: 'Main currency and businesses',
        Icon: Building2,
      },
      { path: 'business', label: 'Invoicing', detail: 'What your invoices show', Icon: FileText },
      { path: 'categories', label: 'Categories', detail: 'Group spending and income', Icon: Tags },
      {
        path: 'category-rules',
        label: 'Category rules',
        detail: 'Fill in categories for you',
        Icon: WandSparkles,
      },
      {
        path: 'exchange-rates',
        label: 'Exchange rates',
        detail: 'For other currencies',
        Icon: Coins,
      },
    ],
  },
];

/** The list of settings. Each opens a page of its own. */
export function SettingsIndex() {
  const { isBusiness } = useWorkspace();
  return (
    <nav aria-label="Settings" className="space-y-7">
      <title>Settings · Finora</title>
      {pages.map(({ title, items }) => (
        <section key={title}>
          <GroupTitle title={title} />
          <ul className="panel rows">
            {items
              .filter(({ path }) => path !== 'business' || isBusiness)
              .map(({ path, label, detail, Icon }) => (
                <li key={path}>
                  <Link
                    to={`/settings/${path}`}
                    aria-label={label}
                    className="flex min-h-17 items-center gap-3 py-3 active:opacity-60"
                  >
                    <RowIcon Icon={Icon} />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{label}</span>
                      <span className="block truncate text-[0.8125rem] text-muted">{detail}</span>
                    </span>
                    <ChevronRight size={18} aria-hidden className="text-muted" />
                  </Link>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

export function SettingsLayout() {
  const { pathname } = useLocation();
  const current = pages
    .flatMap((group) => group.items)
    .find((p) => pathname.endsWith(`/${p.path}`));
  return (
    <>
      <div className="mb-5 flex min-h-11 items-center px-1">
        <h1>{current?.label ?? 'Settings'}</h1>
      </div>
      <Outlet />
    </>
  );
}

/** Form frame shared by the settings pages: error message, fields and a Save button. */
export function SettingsForm<T extends FieldValues, O>({
  form,
  onSave,
  children,
}: {
  form: UseFormReturn<T, unknown, O>;
  onSave: (values: O) => Promise<unknown>;
  children: ReactNode;
}) {
  const toast = useToast();
  const { errors, isSubmitting, isDirty } = form.formState;
  const submit = form.handleSubmit(async (values) => {
    try {
      await onSave(values);
      toast('Changes saved');
    } catch (error) {
      showServerErrors<T>(form, error);
    }
  });
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      {children}
      <Button type="submit" busy={isSubmitting} disabled={!isDirty} className="min-h-13 w-full">
        Save changes
      </Button>
    </form>
  );
}

export function ProfilePage() {
  const { user } = useAccount();
  const update = useUpdateAccount();
  const form = useForm({
    resolver: zodResolver(updateProfileSchema),
    defaultValues: { displayName: user.displayName },
  });
  return (
    <Section description="How Finora addresses you.">
      <title>Profile · Finora</title>
      <SettingsForm
        form={form}
        onSave={async (values) => {
          const saved = await api<User>('/users/me', { method: 'PATCH', body: values });
          update((account) => ({ ...account, user: saved }));
          form.reset({ displayName: saved.displayName });
        }}
      >
        <TextField
          label="Name"
          autoComplete="name"
          error={form.formState.errors.displayName?.message}
          {...form.register('displayName')}
        />
        <div>
          <p className="font-medium">Email</p>
          <p className="mt-1 break-words text-muted">{user.email}</p>
        </div>
      </SettingsForm>
    </Section>
  );
}

const localeNames = new Intl.DisplayNames(['en'], { type: 'language' });
const localeOptions = FORMAT_LOCALES.map((value) => ({
  value,
  label: localeNames.of(value) ?? value,
}));

export function PreferencesPage() {
  const { settings } = useAccount();
  const update = useUpdateAccount();
  const form = useForm({ resolver: zodResolver(settingsSchema), defaultValues: settings });
  const { errors } = form.formState;
  const locale = useWatch({ control: form.control, name: 'locale' });
  const example = `${new Intl.NumberFormat(locale).format(12345.67)} and ${new Intl.DateTimeFormat(locale).format(new Date(2026, 11, 31))}`;
  return (
    <Section description="These apply to you, in every workspace.">
      <title>Preferences · Finora</title>
      <SettingsForm
        form={form}
        onSave={async (values) => {
          const saved = await api<Settings>('/users/me/settings', {
            method: 'PATCH',
            body: values,
          });
          update((account) => ({ ...account, settings: saved }));
          form.reset(saved);
        }}
      >
        <SelectField
          label="Theme"
          error={errors.theme?.message}
          options={[
            { value: 'system', label: 'Match my device' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
          {...form.register('theme')}
        />
        <SelectField
          label="Number and date format"
          hint={`Example: ${example}`}
          options={localeOptions}
          error={errors.locale?.message}
          {...form.register('locale')}
        />
        <SelectField
          label="Time zone"
          options={timeZoneOptions(settings.timezone)}
          error={errors.timezone?.message}
          {...form.register('timezone')}
        />
        <SelectField
          label="Week starts on"
          error={errors.weekStartsOn?.message}
          options={[
            { value: 1, label: 'Monday' },
            { value: 0, label: 'Sunday' },
            { value: 6, label: 'Saturday' },
          ]}
          {...form.register('weekStartsOn', { valueAsNumber: true })}
        />
        <label className="flex min-h-11 items-center gap-3 px-1">
          <input
            type="checkbox"
            className="size-5 shrink-0 accent-accent"
            {...form.register('emailReminders')}
          />
          <span>
            <span className="font-medium">Email me reminders</span>
            <span className="block text-sm text-muted">
              At about 8 in the morning, when there is something new. Amounts are left out.
            </span>
          </span>
        </label>
      </SettingsForm>
    </Section>
  );
}

const workspaceForm = z.object({
  name: workspaceNameSchema,
  baseCurrency: currencySchema,
  country: z.union([z.literal('').transform(() => null), countrySchema]),
});
const toForm = ({ name, baseCurrency, country }: Workspace) => ({
  name,
  baseCurrency,
  country: country ?? '',
});

function WorkspaceSection({ workspace }: { workspace: Workspace }) {
  const update = useUpdateAccount();
  const form = useForm<z.input<typeof workspaceForm>, unknown, z.output<typeof workspaceForm>>({
    resolver: zodResolver(workspaceForm),
    defaultValues: toForm(workspace),
  });
  const { errors } = form.formState;
  if (!can(workspace.role, 'workspace:update')) {
    return (
      <Section title={workspace.name}>
        <Notice>Only owners and admins can change this workspace.</Notice>
      </Section>
    );
  }
  return (
    <Section title={workspace.name} description="A workspace holds one set of financial records.">
      <SettingsForm
        form={form}
        onSave={async (values) => {
          const saved = await api<Workspace>(`/workspaces/${workspace.id}`, {
            method: 'PATCH',
            body: values,
          });
          update((account) => ({
            ...account,
            workspaces: account.workspaces.map((item) => (item.id === saved.id ? saved : item)),
          }));
          form.reset(toForm(saved));
        }}
      >
        <TextField label="Workspace name" error={errors.name?.message} {...form.register('name')} />
        <SelectField
          label="Main currency"
          hint="Used for combined totals."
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
      </SettingsForm>
      {workspace.kind === 'business' && can(workspace.role, 'workspace:delete') && (
        <DeleteBusiness workspace={workspace} />
      )}
    </Section>
  );
}

/** A business can be deleted by its owner. The personal workspace stays with the account. */
function DeleteBusiness({ workspace }: { workspace: Workspace }) {
  const update = useUpdateAccount();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: () => api(`/workspaces/${workspace.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      update((account) => ({
        ...account,
        workspaces: account.workspaces.filter((item) => item.id !== workspace.id),
      }));
      toast('Business deleted');
    },
    onError: (error) => toast(error.message, 'error'),
  });
  return (
    <div className="mt-6 border-t border-line pt-6">
      <ConfirmDialog
        trigger={
          <Button variant="secondary" busy={remove.isPending}>
            Delete business
          </Button>
        }
        title={`Delete ${workspace.name}?`}
        description="Its accounts, invoices and every other record disappear for everyone. You cannot undo this in Finora."
        action="Delete business"
        onConfirm={() => remove.mutate()}
      />
    </div>
  );
}

export function WorkspacePage() {
  const { workspaces } = useAccount();
  return (
    <>
      <title>Workspace · Finora</title>
      {workspaces.map((workspace) => (
        <WorkspaceSection key={workspace.id} workspace={workspace} />
      ))}
      <Section
        title="Add a business"
        description="Its accounts, invoices and totals stay apart from your personal ones."
      >
        <AddBusiness />
      </Section>
    </>
  );
}

const sessionsKey = ['sessions'];

function SessionList() {
  const { settings } = useAccount();
  const client = useQueryClient();
  const toast = useToast();
  const query = useQuery({
    queryKey: sessionsKey,
    queryFn: () => api<Session[]>('/users/me/sessions'),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/users/me/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: () => toast('Session ended'),
    onError: (error) => toast(error.message, 'error'),
    onSettled: () => client.invalidateQueries({ queryKey: sessionsKey }),
  });
  if (query.isPending) return <Loading label="Loading sessions" />;
  if (query.isError) {
    return (
      <Notice kind="error">
        {query.error.message}{' '}
        <button type="button" className="text-link" onClick={() => query.refetch()}>
          Try again
        </button>
      </Notice>
    );
  }
  const format = new Intl.DateTimeFormat(settings.locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: settings.timezone,
  });
  return (
    <ul className="rows">
      {query.data.map((session) => (
        <li
          key={session.id}
          className="flex flex-wrap items-center justify-between gap-3 py-4 first:pt-0"
        >
          <div>
            <p className="font-medium">{describeDevice(session.userAgent)}</p>
            <p className="text-sm text-muted">
              {session.current
                ? 'This device'
                : `Last active ${format.format(new Date(session.lastSeenAt))}`}
              {session.ip && ` · ${session.ip}`}
            </p>
          </div>
          {!session.current && (
            <ConfirmDialog
              trigger={
                <Button
                  variant="secondary"
                  busy={revoke.isPending && revoke.variables === session.id}
                >
                  End session
                </Button>
              }
              title="End this session?"
              description={`${describeDevice(session.userAgent)} will be signed out and will need your password to get back in.`}
              action="End session"
              onConfirm={() => revoke.mutate(session.id)}
            />
          )}
        </li>
      ))}
    </ul>
  );
}

export function SecurityPage() {
  const client = useQueryClient();
  const form = useForm({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: '', newPassword: '' },
  });
  const { errors } = form.formState;
  return (
    <>
      <title>Security · Finora</title>
      <Section title="Password" description="Changing it signs you out on your other devices.">
        <SettingsForm
          form={form}
          onSave={async (values) => {
            await api('/users/me/password', { method: 'POST', body: values });
            form.reset();
            await client.invalidateQueries({ queryKey: sessionsKey });
          }}
        >
          <PasswordField
            label="Current password"
            autoComplete="current-password"
            error={errors.currentPassword?.message}
            {...form.register('currentPassword')}
          />
          <PasswordField
            label="New password"
            autoComplete="new-password"
            hint="At least 12 characters."
            error={errors.newPassword?.message}
            {...form.register('newPassword')}
          />
        </SettingsForm>
      </Section>
      <Section
        title="Two-step sign-in"
        description="Besides your password, a code from your phone. Signs you out on your other devices when you turn it on."
      >
        <TwoStepSettings />
      </Section>
      <Section title="Active sessions" description="Devices signed in to your account.">
        <SessionList />
      </Section>
      <Section title="Delete your account" description="Erases everything you recorded, for good.">
        <DeleteAccount />
      </Section>
    </>
  );
}
