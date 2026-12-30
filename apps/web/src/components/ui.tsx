import {
  CircleAlert,
  CircleCheck,
  Eye,
  EyeOff,
  ChevronLeft,
  ChevronRight,
  Info,
  X,
} from 'lucide-react';
import { AlertDialog, Dialog } from 'radix-ui';
import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { cx } from '../lib/util';

const buttonStyles = {
  primary: 'bg-accent text-on-accent hover:bg-accent-strong',
  secondary: 'border border-control text-ink hover:bg-sunken',
  danger: 'bg-danger text-on-danger hover:opacity-90',
  quiet: 'text-accent underline-offset-4 hover:underline',
};
type ButtonProps = ComponentProps<'button'> & {
  variant?: keyof typeof buttonStyles;
  busy?: boolean;
};
export const buttonClass = (variant: keyof typeof buttonStyles = 'primary') =>
  cx(
    'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 font-semibold transition-colors',
    'disabled:cursor-not-allowed disabled:opacity-55',
    buttonStyles[variant],
  );

/** `busy` blocks repeated clicks while a request is running. */
export function Button({
  variant,
  busy,
  disabled,
  className,
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(buttonClass(variant), className)}
      {...props}
    />
  );
}

interface FieldProps {
  label: string;
  hint?: string;
  error?: string;
}
const controlClass = (error?: string) =>
  cx(
    'block min-h-11 w-full rounded-lg border bg-surface px-3 text-base text-ink placeholder:text-muted',
    error ? 'border-danger' : 'border-control',
  );

function Field({
  id,
  label,
  hint,
  error,
  children,
}: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block font-medium">
        {label}
      </label>
      {children}
      {hint && !error && (
        <p id={`${id}-note`} className="text-sm text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-note`} className="text-sm font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
const describe = (id: string, { hint, error }: Pick<FieldProps, 'hint' | 'error'>) => ({
  id,
  'aria-invalid': error ? true : undefined,
  'aria-describedby': hint || error ? `${id}-note` : undefined,
});

export function TextField({
  label,
  hint,
  error,
  className,
  ...props
}: FieldProps & ComponentProps<'input'>) {
  const id = useId();
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <input
        {...describe(id, { hint, error })}
        className={cx(controlClass(error), className)}
        {...props}
      />
    </Field>
  );
}

export function PasswordField({
  label,
  hint,
  error,
  ...props
}: FieldProps & ComponentProps<'input'>) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <div className="relative">
        <input
          {...describe(id, { hint, error })}
          {...props}
          type={visible ? 'text' : 'password'}
          className={cx(controlClass(error), 'pr-12')}
        />
        <button
          type="button"
          onClick={() => setVisible(!visible)}
          aria-label={visible ? 'Hide password' : 'Show password'}
          className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-lg text-muted hover:text-ink"
        >
          <Icon size={20} aria-hidden />
        </button>
      </div>
    </Field>
  );
}

export function SelectField({
  label,
  hint,
  error,
  options,
  placeholder,
  ...props
}: FieldProps &
  ComponentProps<'select'> & {
    options: { value: string | number; label: string }[];
    placeholder?: string;
  }) {
  const id = useId();
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <select {...describe(id, { hint, error })} className={controlClass(error)} {...props}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

const notices = {
  error: { Icon: CircleAlert, style: 'bg-danger-soft', icon: 'text-danger' },
  success: { Icon: CircleCheck, style: 'bg-accent-soft', icon: 'text-accent' },
  info: { Icon: Info, style: 'bg-sunken', icon: 'text-muted' },
};
export function Notice({
  kind = 'info',
  children,
}: {
  kind?: keyof typeof notices;
  children: ReactNode;
}) {
  const { Icon, style, icon } = notices[kind];
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={cx('flex gap-3 rounded-lg p-3', style)}
    >
      <Icon size={20} aria-hidden className={cx('mt-0.5 shrink-0', icon)} />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** A titled part of a page: description on the left, content on the right. */
export function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-x-12 gap-y-5 border-t border-line py-8 first-of-type:border-0 first-of-type:pt-0 lg:grid-cols-[16rem_minmax(0,32rem)]">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        {description && <p className="mt-1 text-muted">{description}</p>}
      </div>
      <div>{children}</div>
    </section>
  );
}

export function ConfirmDialog({
  trigger,
  title,
  description,
  action,
  onConfirm,
}: {
  trigger: ReactNode;
  title: string;
  description: string;
  action: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger asChild>{trigger}</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <AlertDialog.Content className="fixed top-1/2 left-1/2 z-50 w-[min(28rem,calc(100vw-2rem))] -translate-1/2 rounded-xl border border-line bg-surface p-6 shadow-xl">
          <AlertDialog.Title className="text-lg font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-muted">
            {description}
          </AlertDialog.Description>
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <AlertDialog.Cancel asChild>
              <Button variant="secondary">Cancel</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button variant="danger" onClick={onConfirm}>
                {action}
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="grid place-items-center p-10 text-muted">
      {label}…
    </div>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2.5 text-xl font-bold tracking-tight">
      <img src="/favicon.svg" alt="" className="size-8" />
      Finora
    </span>
  );
}

/** A form or details beside the page. Its content is created again each time it opens. */
export function Drawer({
  trigger,
  title,
  onClose,
  children,
}: {
  trigger: ReactNode;
  title: string;
  onClose?: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const change = (value: boolean) => {
    setOpen(value);
    if (!value) onClose?.();
  };
  return (
    <Dialog.Root open={open} onOpenChange={change}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-30 bg-black/50" />
        <Dialog.Content
          aria-describedby={undefined}
          // A stray click outside must not throw away a half-filled form.
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          className="fixed inset-y-0 right-0 z-30 w-full max-w-lg overflow-y-auto bg-canvas p-5 shadow-xl sm:p-8"
        >
          <div className="mb-6 flex items-center justify-between gap-4">
            <Dialog.Title className="text-2xl font-semibold tracking-tight">{title}</Dialog.Title>
            <Dialog.Close
              aria-label="Close"
              className="grid size-11 shrink-0 place-items-center rounded-lg text-muted hover:text-ink"
            >
              <X aria-hidden />
            </Dialog.Close>
          </div>
          {children(() => change(false))}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function TextAreaField({
  label,
  hint,
  error,
  ...props
}: FieldProps & ComponentProps<'textarea'>) {
  const id = useId();
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <textarea
        {...describe(id, { hint, error })}
        className={cx(controlClass(error), 'py-2')}
        rows={3}
        {...props}
      />
    </Field>
  );
}

export function EmptyState({
  title,
  text,
  action,
}: {
  title: string;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div className="max-w-lg py-8">
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="mt-1 mb-5 text-muted">{text}</p>
      {action}
    </div>
  );
}

export function LoadError({ error, retry }: { error: Error; retry: () => unknown }) {
  return (
    <Notice kind="error">
      {error.message}{' '}
      <button type="button" className="font-semibold underline" onClick={() => retry()}>
        Try again
      </button>
    </Notice>
  );
}

export function PageHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
      <title>{`${title} · Finora`}</title>
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      {action}
    </div>
  );
}

/** Steps through months. The title is announced when it changes. */
export function MonthNav({
  title,
  previous,
  next,
}: {
  title: string;
  /** Left out at the first or last month allowed. */
  previous?: () => void;
  next?: () => void;
}) {
  const arrow =
    'grid size-11 place-items-center rounded-lg border border-control hover:bg-sunken disabled:opacity-40';
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 aria-live="polite" className="text-xl font-semibold">
        {title}
      </h2>
      <div className="flex gap-2">
        <button
          type="button"
          aria-label="Previous month"
          className={arrow}
          disabled={!previous}
          onClick={previous}
        >
          <ChevronLeft size={20} aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Next month"
          className={arrow}
          disabled={!next}
          onClick={next}
        >
          <ChevronRight size={20} aria-hidden />
        </button>
      </div>
    </div>
  );
}

const meterFill = { normal: 'bg-accent', warning: 'bg-chart-out', danger: 'bg-danger' };
/** How much of a whole is used. The text beside it always says the same in words. */
export function Meter({
  value,
  label,
  tone = 'normal',
}: {
  value: number;
  label: string;
  tone?: keyof typeof meterFill;
}) {
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="h-2.5 overflow-hidden rounded-full bg-line"
    >
      <div
        className={cx('h-full rounded-full', meterFill[tone])}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/** Steps through a long list. Shows nothing when everything fits on one page. */
export function Pager({
  meta,
  go,
}: {
  meta: { page: number; pageSize: number; total: number };
  go: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(meta.total / meta.pageSize));
  if (pages === 1) return null;
  return (
    <nav aria-label="Pages" className="mt-5 flex items-center justify-between gap-3">
      <Button variant="secondary" disabled={meta.page <= 1} onClick={() => go(meta.page - 1)}>
        <ChevronLeft size={20} aria-hidden /> Previous
      </Button>
      <span className="text-muted">
        Page {meta.page} of {pages}
      </span>
      <Button variant="secondary" disabled={meta.page >= pages} onClick={() => go(meta.page + 1)}>
        Next <ChevronRight size={20} aria-hidden />
      </Button>
    </nav>
  );
}
