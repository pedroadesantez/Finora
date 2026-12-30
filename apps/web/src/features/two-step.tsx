import { zodResolver } from '@hookform/resolvers/zod';
import {
  codeOnlySchema,
  passwordAndCodeSchema,
  passwordOnlySchema,
  type RecoveryCodes,
  type TwoStep,
  type TwoStepSetup,
} from '@finora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { encode } from 'uqr';
import { useToast } from '../components/toast';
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
import { download } from '../lib/files';
import { showServerErrors } from '../lib/forms';

const PATH = '/users/me/two-step';
const twoStepKey = ['two-step'];
export const useTwoStep = () =>
  useQuery({ queryKey: twoStepKey, queryFn: () => api<TwoStep>(PATH) });

export const codeField = {
  label: 'Code',
  autoComplete: 'one-time-code',
  autoCapitalize: 'none',
  spellCheck: false,
  className: 'tabular-nums tracking-wider',
} as const;

/** Drawn here, so the key is never sent to another service. */
function QrCode({ text }: { text: string }) {
  const { data, size } = useMemo(() => encode(text, { ecc: 'M', border: 2 }), [text]);
  const path = data
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
    .join('');
  return (
    // Always dark on white: many cameras cannot read it the other way round.
    <svg
      role="img"
      aria-label="QR code for your authenticator app"
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="mx-auto size-52 rounded-2xl"
    >
      <path fill="#fff" d={`M0 0h${size}v${size}h-${size}z`} />
      <path fill="#000" d={path} />
    </svg>
  );
}

function CodeList({ codes, done }: { codes: string[]; done: () => void }) {
  const toast = useToast();
  const text = codes.join('\n');
  return (
    <div className="space-y-5">
      <Notice>
        Save these codes now. Finora does not show them again. Each one signs you in once if you
        lose your phone.
      </Notice>
      <ul
        aria-label="Recovery codes"
        className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-control bg-sunken p-5 font-mono"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2.5 *:grow">
        <Button
          variant="secondary"
          onClick={() =>
            navigator.clipboard.writeText(text).then(
              () => toast('Codes copied'),
              () => toast('Could not copy. Download them instead.', 'error'),
            )
          }
        >
          Copy
        </Button>
        <Button
          variant="secondary"
          onClick={() =>
            download(
              'finora-recovery-codes.txt',
              'text/plain',
              `Finora recovery codes. Each works once.\r\n\r\n${codes.join('\r\n')}\r\n`,
            )
          }
        >
          Download
        </Button>
        <Button onClick={done}>I saved them</Button>
      </div>
    </div>
  );
}

function PasswordStep({ onDone }: { onDone: (setup: TwoStepSetup) => void }) {
  const form = useForm({
    resolver: zodResolver(passwordOnlySchema),
    defaultValues: { password: '' },
  });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (body) => {
    try {
      onDone(await api<TwoStepSetup>(`${PATH}/setup`, { method: 'POST', body }));
    } catch (error) {
      showServerErrors(form, error);
    }
  });
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <p>
        You need an authenticator app on your phone, such as Google Authenticator, Microsoft
        Authenticator or 2FAS.
      </p>
      <PasswordField
        label="Your password"
        autoComplete="current-password"
        error={errors.password?.message}
        {...form.register('password')}
      />
      <Button type="submit" busy={isSubmitting} className="min-h-13 w-full">
        Continue
      </Button>
    </form>
  );
}

function ScanStep({ setup, onDone }: { setup: TwoStepSetup; onDone: (codes: string[]) => void }) {
  const form = useForm({ resolver: zodResolver(codeOnlySchema), defaultValues: { code: '' } });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (body) => {
    try {
      const { recoveryCodes } = await api<RecoveryCodes>(`${PATH}/confirm`, {
        method: 'POST',
        body,
      });
      onDone(recoveryCodes);
    } catch (error) {
      showServerErrors(form, error);
    }
  });
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <p>Scan this with your authenticator app.</p>
      <QrCode text={setup.link} />
      <p>
        <a href={setup.link} className="text-link">
          On this phone? Open your authenticator app
        </a>
      </p>
      <div>
        <p className="text-muted">Cannot scan it? Enter this key in the app instead:</p>
        <p data-testid="setup-key" className="mt-1 font-mono break-words">
          {setup.secret.match(/.{1,4}/g)!.join(' ')}
        </p>
      </div>
      <TextField
        {...codeField}
        hint="The six digits that the app shows now."
        inputMode="numeric"
        error={errors.code?.message}
        {...form.register('code')}
      />
      <Button type="submit" busy={isSubmitting} className="min-h-13 w-full">
        Turn on
      </Button>
    </form>
  );
}

function TurnOn({ close }: { close: () => void }) {
  const client = useQueryClient();
  const [setup, setSetup] = useState<TwoStepSetup>();
  const [codes, setCodes] = useState<string[]>();
  if (codes) {
    return <CodeList codes={codes} done={close} />;
  }
  if (!setup) return <PasswordStep onDone={setSetup} />;
  return (
    <ScanStep
      setup={setup}
      onDone={(value) => {
        setCodes(value);
        void client.invalidateQueries({ queryKey: ['sessions'] });
      }}
    />
  );
}

/** For changes that need the password and a code. */
function PasswordAndCode({
  action,
  danger,
  onSubmit,
}: {
  action: string;
  danger?: boolean;
  onSubmit: (values: { password: string; code: string }) => Promise<void>;
}) {
  const form = useForm({
    resolver: zodResolver(passwordAndCodeSchema),
    defaultValues: { password: '', code: '' },
  });
  const { errors, isSubmitting } = form.formState;
  const submit = form.handleSubmit(async (values) => {
    try {
      await onSubmit(values);
    } catch (error) {
      showServerErrors(form, error);
    }
  });
  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {errors.root && <Notice kind="error">{errors.root.message}</Notice>}
      <PasswordField
        label="Your password"
        autoComplete="current-password"
        error={errors.password?.message}
        {...form.register('password')}
      />
      <TextField
        {...codeField}
        hint="From your authenticator app, or a recovery code."
        error={errors.code?.message}
        {...form.register('code')}
      />
      <Button type="submit" variant={danger ? 'danger' : 'primary'} busy={isSubmitting}>
        {action}
      </Button>
    </form>
  );
}

function NewCodes({ close }: { close: () => void }) {
  const [codes, setCodes] = useState<string[]>();
  if (codes) return <CodeList codes={codes} done={close} />;
  return (
    <div className="space-y-5">
      <p>Your earlier recovery codes stop working.</p>
      <PasswordAndCode
        action="Make new codes"
        onSubmit={async (body) => {
          const result = await api<RecoveryCodes>(`${PATH}/recovery-codes`, {
            method: 'POST',
            body,
          });
          setCodes(result.recoveryCodes);
        }}
      />
    </div>
  );
}

export function TwoStepSettings() {
  const client = useQueryClient();
  const toast = useToast();
  const query = useTwoStep();
  // Asked again when a panel closes, so the codes in it are not taken away while they are read.
  const refresh = () => void client.invalidateQueries({ queryKey: twoStepKey });
  if (query.isPending) return <Loading label="Loading two-step sign-in" />;
  if (query.isError) return <LoadError error={query.error} retry={query.refetch} />;
  const { enabled, recoveryCodesLeft: left } = query.data;
  if (!enabled) {
    return (
      <div className="space-y-4">
        <p>Off. Anyone with your password can sign in.</p>
        <Drawer
          title="Turn on two-step sign-in"
          onClose={refresh}
          trigger={<Button>Turn on two-step sign-in</Button>}
        >
          {(close) => <TurnOn close={close} />}
        </Drawer>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <p>On. {left === 1 ? '1 recovery code' : `${left} recovery codes`} left.</p>
      {left < 3 && <Notice>Make new recovery codes before you run out.</Notice>}
      <div className="flex flex-wrap gap-3">
        <Drawer
          title="New recovery codes"
          onClose={refresh}
          trigger={<Button variant="secondary">New recovery codes</Button>}
        >
          {(close) => <NewCodes close={close} />}
        </Drawer>
        <Drawer
          title="Turn off two-step sign-in"
          trigger={<Button variant="secondary">Turn off</Button>}
        >
          {(close) => (
            <PasswordAndCode
              action="Turn off"
              danger
              onSubmit={async (body) => {
                await api(`${PATH}/disable`, { method: 'POST', body });
                close();
                refresh();
                toast('Two-step sign-in is off');
              }}
            />
          )}
        </Drawer>
      </div>
    </div>
  );
}
