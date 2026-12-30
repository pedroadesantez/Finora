import { zodResolver } from '@hookform/resolvers/zod';
import {
  emailOnlySchema,
  newPasswordSchema,
  signInSchema,
  signUpSchema,
  type AccountContext,
} from '@finora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { Link, Navigate, Outlet, useLocation, useSearchParams } from 'react-router';
import { z } from 'zod';
import {
  Button,
  buttonClass,
  Loading,
  Logo,
  Notice,
  PasswordField,
  SelectField,
  TextField,
} from '../components/ui';
import { api, ApiError } from '../lib/api';
import { showServerErrors } from '../lib/forms';
import { showTheme } from '../lib/native';
import { sessionQuery } from '../lib/session';
import { currencyOptions, deviceTimeZone, safePath } from '../lib/util';

/** Layout for signed-out pages. */
export function AuthLayout() {
  // Signing in happens on the brand's own dark ground, whatever the theme.
  useEffect(() => {
    showTheme(true, '#0c1614');
    return () => showTheme(document.documentElement.dataset.theme === 'dark');
  }, []);
  return (
    <div data-theme="dark" className="min-h-dvh bg-canvas pt-[env(safe-area-inset-top)] text-ink">
      <main className="mx-auto flex min-h-dvh max-w-lg flex-col px-6 pt-8 pb-10">
        <Logo />
        <p className="mt-8 mb-10 text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.03em] text-balance">
          Take control. <span className="text-accent">See the bigger picture.</span>
        </p>
        <Outlet />
      </main>
    </div>
  );
}

/** Sends people who are already signed in to the page they wanted. */
export function SignedOutOnly() {
  const { data, isPending } = useQuery(sessionQuery);
  const [params] = useSearchParams();
  if (isPending) return <Loading />;
  if (data) return <Navigate to={safePath(params.get('next'))} replace />;
  return <Outlet />;
}

function Page({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <title>{`${title} · Finora`}</title>
      <h1 className="text-xl">{title}</h1>
      {intro && <p className="mt-2 text-muted">{intro}</p>}
      <div className="mt-6 space-y-5">{children}</div>
    </>
  );
}
const TextLink = ({ to, children }: { to: string; children: ReactNode }) => (
  <Link to={to} className="text-link">
    {children}
  </Link>
);

function ResendButton({ email }: { email: string }) {
  const [state, setState] = useState<{ busy?: boolean; error?: string; sent?: boolean }>({});
  const resend = async () => {
    setState({ busy: true });
    try {
      await api('/auth/resend-verification', { method: 'POST', body: { email } });
      setState({ sent: true });
    } catch (error) {
      setState({ error: (error as Error).message });
    }
  };
  return (
    <div className="space-y-3">
      <Button variant="secondary" busy={state.busy} onClick={resend}>
        Send the email again
      </Button>
      {state.sent && <Notice kind="success">Sent. Check your inbox and spam folder.</Notice>}
      {state.error && <Notice kind="error">{state.error}</Notice>}
    </div>
  );
}

export function AccountDeletedPage() {
  const client = useQueryClient();
  // Nothing of the person stays in memory. Not earlier: the pages they came from still need it.
  useEffect(() => client.clear(), [client]);
  return (
    <Page
      title="Your account was deleted"
      intro="Everything you recorded was erased. You will get an email about it."
    >
      <p>
        <TextLink to="/sign-up">Create a new account</TextLink>
      </p>
    </Page>
  );
}

export function SignUpPage() {
  const [sentTo, setSentTo] = useState<string>();
  const form = useForm<z.input<typeof signUpSchema>, unknown, z.output<typeof signUpSchema>>({
    resolver: zodResolver(signUpSchema),
    defaultValues: {
      displayName: '',
      email: '',
      password: '',
      baseCurrency: 'USD',
      timezone: deviceTimeZone(),
    },
  });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (values) => {
    try {
      await api('/auth/sign-up', { method: 'POST', body: values });
      setSentTo(values.email);
    } catch (error) {
      showServerErrors(form, error);
    }
  });
  if (sentTo) {
    return (
      <Page
        title="Check your email"
        intro={
          <>
            We sent a message to <strong className="break-words text-ink">{sentTo}</strong>. Open
            its link to finish signing up.
          </>
        }
      >
        <ResendButton email={sentTo} />
        <p>
          <TextLink to="/sign-in">Back to sign in</TextLink>
        </p>
      </Page>
    );
  }
  return (
    <Page
      title="Create your account"
      intro={
        <>
          Already have one? <TextLink to="/sign-in">Sign in</TextLink>
        </>
      }
    >
      <form onSubmit={submit} noValidate className="space-y-5">
        {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
        <TextField
          label="Name"
          autoComplete="name"
          error={errors.displayName?.message}
          {...form.register('displayName')}
        />
        <TextField
          label="Email"
          type="email"
          autoComplete="email"
          error={errors.email?.message}
          {...form.register('email')}
        />
        <PasswordField
          label="Password"
          autoComplete="new-password"
          hint="At least 12 characters. A few unrelated words work well."
          error={errors.password?.message}
          {...form.register('password')}
        />
        <SelectField
          label="Main currency"
          hint="Used for your totals. You can change it later."
          options={currencyOptions}
          error={errors.baseCurrency?.message}
          {...form.register('baseCurrency')}
        />
        <Button type="submit" busy={isSubmitting} className="min-h-13 w-full">
          Create account
        </Button>
      </form>
    </Page>
  );
}

export function SignInPage() {
  const client = useQueryClient();
  const [unverified, setUnverified] = useState<string>();
  const [needsCode, setNeedsCode] = useState(false);
  const state = useLocation().state as { notice?: string } | null;
  const form = useForm<z.input<typeof signInSchema>, unknown, z.output<typeof signInSchema>>({
    resolver: zodResolver(signInSchema),
    defaultValues: { email: '', password: '', code: '' },
  });
  const { errors, isSubmitting } = form.formState;
  const startOver = () => {
    setNeedsCode(false);
    form.resetField('code');
    form.resetField('password');
  };
  const submit = form.handleSubmit(async ({ code, ...rest }) => {
    const values = { ...rest, code: code || undefined };
    if (needsCode && !code) {
      form.setError('code', { message: 'Enter the code' }, { shouldFocus: true });
      return;
    }
    setUnverified(undefined);
    try {
      const account = await api<AccountContext>('/auth/sign-in', { method: 'POST', body: values });
      // SignedOutOnly sees the new session and moves on to the requested page.
      client.setQueryData(sessionQuery.queryKey, account);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'TWO_STEP_REQUIRED') {
        setNeedsCode(true);
        return;
      }
      if (error instanceof ApiError && error.code === 'EMAIL_NOT_VERIFIED')
        setUnverified(values.email);
      // The password was changed in the meantime: only the first step can help.
      if (error instanceof ApiError && error.code === 'INVALID_CREDENTIALS') startOver();
      showServerErrors(form, error);
    }
  });
  if (needsCode) {
    return (
      <Page
        title="Enter your code"
        intro="Open your authenticator app and enter the code for Finora."
      >
        <form onSubmit={submit} noValidate className="space-y-5">
          {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
          <TextField
            label="Code"
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            className="tracking-wider tabular-nums"
            hint="No phone? Enter one of your recovery codes."
            error={errors.code?.message}
            {...form.register('code')}
          />
          <Button type="submit" busy={isSubmitting} className="min-h-13 w-full">
            Sign in
          </Button>
        </form>
        <Button variant="quiet" onClick={startOver}>
          Use another account
        </Button>
      </Page>
    );
  }
  return (
    <Page
      title="Sign in"
      intro={
        <>
          New to Finora? <TextLink to="/sign-up">Create an account</TextLink>
        </>
      }
    >
      {state?.notice && !errors.root && <Notice kind="success">{state.notice}</Notice>}
      <form onSubmit={submit} noValidate className="space-y-5">
        {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
        {unverified && <ResendButton key={unverified} email={unverified} />}
        <TextField
          label="Email"
          type="email"
          autoComplete="email"
          error={errors.email?.message}
          {...form.register('email')}
        />
        <PasswordField
          label="Password"
          autoComplete="current-password"
          error={errors.password?.message}
          {...form.register('password')}
        />
        <Button type="submit" busy={isSubmitting} className="min-h-13 w-full">
          Sign in
        </Button>
      </form>
      <p>
        <TextLink to="/forgot-password">Forgot your password?</TextLink>
      </p>
    </Page>
  );
}

export function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);
  const form = useForm({ resolver: zodResolver(emailOnlySchema), defaultValues: { email: '' } });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (values) => {
    try {
      await api('/auth/forgot-password', { method: 'POST', body: values });
      setSent(true);
    } catch (error) {
      showServerErrors(form, error);
    }
  });
  return (
    <Page
      title="Reset your password"
      intro="Enter your email and we will send you a link to choose a new one."
    >
      {sent ? (
        <Notice kind="success">
          If that email has an account, a link is on its way. It works for 1 hour.
        </Notice>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-5">
          {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
          <TextField
            label="Email"
            type="email"
            autoComplete="email"
            error={errors.email?.message}
            {...form.register('email')}
          />
          <Button type="submit" busy={isSubmitting} className="min-h-13 w-full">
            Send reset link
          </Button>
        </form>
      )}
      <p>
        <TextLink to="/sign-in">Back to sign in</TextLink>
      </p>
    </Page>
  );
}

/** Reads the token from an emailed link, then removes it from the address bar and history. */
function useLinkToken() {
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token'));
  useEffect(() => {
    if (window.location.hash) {
      window.history.replaceState(window.history.state, '', window.location.pathname);
    }
  }, []);
  return token;
}

export function ResetPasswordPage() {
  const token = useLinkToken();
  const client = useQueryClient();
  const [done, setDone] = useState(false);
  const form = useForm({
    resolver: zodResolver(z.object({ password: newPasswordSchema })),
    defaultValues: { password: '' },
  });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async ({ password }) => {
    try {
      await api('/auth/reset-password', { method: 'POST', body: { token, password } });
      client.setQueryData(sessionQuery.queryKey, null);
      setDone(true);
    } catch (error) {
      showServerErrors(form, error);
    }
  });
  if (done) {
    return (
      <Navigate
        to="/sign-in"
        replace
        state={{ notice: 'Password changed. Sign in with the new one.' }}
      />
    );
  }
  return (
    <Page title="Choose a new password" intro="This signs you out on every device.">
      {token ? (
        <form onSubmit={submit} noValidate className="space-y-5">
          {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
          <PasswordField
            label="New password"
            autoComplete="new-password"
            hint="At least 12 characters."
            error={errors.password?.message}
            {...form.register('password')}
          />
          <Button type="submit" busy={isSubmitting} className="min-h-13 w-full">
            Save new password
          </Button>
        </form>
      ) : (
        <Notice kind="error">This link is incomplete. Open it again from the email.</Notice>
      )}
      <p>
        <TextLink to="/forgot-password">Request a new link</TextLink>
      </p>
    </Page>
  );
}

/** Asks for a click, because mail scanners open links and would use the token up. */
export function VerifyEmailPage() {
  const token = useLinkToken();
  const [state, setState] = useState<{ busy?: boolean; error?: string; done?: boolean }>({});
  const confirm = async () => {
    setState({ busy: true });
    try {
      await api('/auth/verify-email', { method: 'POST', body: { token } });
      setState({ done: true });
    } catch (error) {
      setState({ error: (error as Error).message });
    }
  };
  if (state.done) {
    return (
      <Page title="Email confirmed" intro="Your account is ready.">
        <Link to="/sign-in" className={buttonClass()}>
          Continue to sign in
        </Link>
      </Page>
    );
  }
  return (
    <Page title="Confirm your email" intro="One last step before you can sign in.">
      {state.error && <Notice kind="error">{state.error}</Notice>}
      {token ? (
        <Button busy={state.busy} onClick={confirm} className="min-h-13 w-full">
          Confirm email
        </Button>
      ) : (
        <Notice kind="error">This link is incomplete. Open it again from the email.</Notice>
      )}
      <p className="text-muted">
        Link expired? <TextLink to="/sign-in">Sign in</TextLink> to get another.
      </p>
    </Page>
  );
}
