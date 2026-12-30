import { zodResolver } from '@hookform/resolvers/zod';
import { deleteUserSchema } from '@finora/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { z } from 'zod';
import {
  Button,
  Drawer,
  Loading,
  LoadError,
  Notice,
  PasswordField,
  TextField,
} from '../components/ui';
import { api } from '../lib/api';
import { showServerErrors } from '../lib/forms';
import { sessionQuery, useAccount } from '../lib/session';
import { codeField, useTwoStep } from './two-step';

const schema = deleteUserSchema.extend({
  understood: z.boolean().refine(Boolean, 'Tick this to continue'),
});

function DeleteForm({ needsCode }: { needsCode: boolean }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { workspaces } = useAccount();
  const businesses = workspaces.filter((w) => w.kind === 'business' && w.role === 'owner');
  const form = useForm<z.input<typeof schema>, unknown, z.output<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { password: '', code: '', understood: false },
  });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async ({ password, code }) => {
    try {
      await api('/users/me/delete', {
        method: 'POST',
        body: { password, code: code || undefined },
      });
      await navigate('/account-deleted', { replace: true });
      // Nothing of the person stays in the memory of this page.
      client.clear();
      client.setQueryData(sessionQuery.queryKey, null);
    } catch (error) {
      showServerErrors(form, error);
    }
  });
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <p>
        This erases your accounts, transactions, budgets, investments, spreadsheets and everything
        else you recorded.
        {businesses.length > 0 && (
          <> It also erases {businesses.map((b) => b.name).join(', ')}, invoices included.</>
        )}{' '}
        Nobody can bring it back.
      </p>
      <p>
        Want to keep a copy? Export your{' '}
        <Link to="/reports" className="font-semibold text-accent underline underline-offset-4">
          reports
        </Link>{' '}
        and spreadsheets first. You may have to keep business records for some years by law.
      </p>
      <PasswordField
        label="Your password"
        autoComplete="current-password"
        error={errors.password?.message}
        {...form.register('password')}
      />
      {needsCode && (
        <TextField
          {...codeField}
          hint="From your authenticator app, or a recovery code."
          error={errors.code?.message}
          {...form.register('code')}
        />
      )}
      <div>
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            className="size-5 shrink-0 accent-accent"
            aria-invalid={errors.understood ? true : undefined}
            aria-describedby={errors.understood ? 'understood-note' : undefined}
            {...form.register('understood')}
          />
          I understand that everything is erased for good
        </label>
        {errors.understood && (
          <p id="understood-note" className="text-sm font-medium text-danger">
            {errors.understood.message}
          </p>
        )}
      </div>
      <Button type="submit" variant="danger" busy={isSubmitting}>
        Delete my account
      </Button>
      {isSubmitting && <Notice>Erasing. A history of many years can take a minute.</Notice>}
    </form>
  );
}

export function DeleteAccount() {
  const twoStep = useTwoStep();
  return (
    <Drawer
      title="Delete your account"
      trigger={<Button variant="secondary">Delete account</Button>}
    >
      {() =>
        twoStep.isPending ? (
          <Loading />
        ) : twoStep.isError ? (
          <LoadError error={twoStep.error} retry={twoStep.refetch} />
        ) : (
          <DeleteForm needsCode={twoStep.data.enabled} />
        )
      }
    </Drawer>
  );
}
