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
import type { ReactNode } from 'react';
import { useForm, useWatch, type FieldValues, type UseFormReturn } from 'react-hook-form';
import { NavLink, Outlet } from 'react-router';
import { z } from 'zod';
import { useToast } from '../components/toast';
import {
  Button,
  ConfirmDialog,
  Loading,
  Notice,
  PasswordField,
  Section,
  SelectField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { showServerErrors } from '../lib/forms';
import { useWorkspace } from '../lib/records';
import { useAccount, useUpdateAccount } from '../lib/session';
import { countryOptions, currencyOptions, cx, describeDevice, timeZoneOptions } from '../lib/util';
import { AddBusiness } from './business';
import { DeleteAccount } from './delete-account';
import { TwoStepSettings } from './two-step';

const tabs = [
  ['profile', 'Profile'],
  ['preferences', 'Preferences'],
  ['workspace', 'Workspace'],
  ['business', 'Invoicing'],
  ['categories', 'Categories'],
  ['category-rules', 'Category rules'],
  ['exchange-rates', 'Exchange rates'],
  ['security', 'Security'],
] as const;

export function SettingsLayout() {
  const { isBusiness } = useWorkspace();
  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
      <nav
        aria-label="Settings"
        className="mt-5 mb-8 grid grid-cols-3 border-b border-line sm:flex sm:gap-1"
      >
        {tabs
          .filter(([path]) => path !== 'business' || isBusiness)
          .map(([path, label]) => (
            <NavLink
              key={path}
              to={path}
              className={({ isActive }) =>
                cx(
                  '-outline-offset-2 border-b-2 px-1 py-2.5 text-center text-[15px] font-medium sm:px-3 sm:text-base',
                  isActive
                    ? 'border-accent text-ink'
                    : 'border-transparent text-muted hover:text-ink',
                )
              }
            >
              {label}
            </NavLink>
          ))}
      </nav>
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
      <Button type="submit" busy={isSubmitting} disabled={!isDirty}>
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
    <Section title="Your profile" description="How Finora addresses you.">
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
    <Section title="Preferences" description="These apply to you, in every workspace.">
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
        <button type="button" className="font-semibold underline" onClick={() => query.refetch()}>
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
    <ul className="divide-y divide-line">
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
