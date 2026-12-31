import {
  CircleAlert,
  CircleCheck,
  Eye,
  EyeOff,
  ChevronLeft,
  ChevronRight,
  Info,
  LoaderCircle,
  X,
  type LucideIcon,
} from 'lucide-react';
import { AlertDialog, Dialog } from 'radix-ui';
import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { splitMoney } from '../lib/money';
import { cx } from '../lib/util';
import { DateInput } from './date-input';
import { Select } from './select';
import { overlayClass, sheetClass } from './sheet';

export { overlayClass, sheetClass };

const buttonStyles = {
  primary: 'bg-accent text-on-accent',
  secondary: 'bg-sunken text-ink',
  danger: 'bg-danger text-on-danger',
  quiet: 'text-accent',
};
type ButtonProps = ComponentProps<'button'> & {
  variant?: keyof typeof buttonStyles;
  busy?: boolean;
};
export const buttonClass = (variant: keyof typeof buttonStyles = 'primary') =>
  cx(
    'inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-[0.9375rem] font-semibold whitespace-nowrap',
    'transition duration-150 active:scale-97 disabled:cursor-not-allowed disabled:opacity-50',
    buttonStyles[variant],
  );

/** `busy` blocks repeated clicks while a request is running, and shows that it is. */
export function Button({
  variant,
  busy,
  disabled,
  className,
  type = 'button',
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(buttonClass(variant), className)}
      {...props}
    >
      {busy && <LoaderCircle size={18} aria-hidden className="shrink-0 animate-spin" />}
      {children}
    </button>
  );
}

interface FieldProps {
  label: string;
  hint?: string;
  error?: string;
}
const controlClass = (error?: string, size = 'min-h-13 text-base') =>
  cx(
    'block w-full rounded-control border bg-field px-4 text-ink transition-colors placeholder:text-muted',
    size,
    'focus:border-accent focus:bg-surface focus:outline-none',
    error ? 'border-danger' : 'border-control/40',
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
      <label htmlFor={id} className="block text-sm font-medium text-muted">
        {label}
      </label>
      {children}
      {hint && !error && (
        <p id={`${id}-note`} className="text-[0.8125rem] text-muted">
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
  prominent,
  clearable,
  ...props
}: FieldProps &
  ComponentProps<'input'> & {
    prominent?: boolean;
    /** Only for dates: offers to empty the field again. */
    clearable?: boolean;
  }) {
  const id = useId();
  if (props.type === 'date')
    return (
      <Field id={id} label={label} hint={hint} error={error}>
        <DateInput
          {...describe(id, { hint, error })}
          className={cx(controlClass(error), className)}
          clearable={clearable}
          {...props}
        />
      </Field>
    );
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <input
        {...describe(id, { hint, error })}
        className={cx(
          // The amount is what the form is about.
          prominent
            ? controlClass(
                error,
                'min-h-18 text-3xl font-semibold tracking-[-0.03em] tabular-nums placeholder:opacity-60',
              )
            : controlClass(error),
          className,
        )}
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
          className="absolute inset-y-0 right-0 grid w-12 place-items-center rounded-control text-muted"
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
      <Select
        {...describe(id, { hint, error })}
        className={cx(controlClass(error), 'pr-10 text-ellipsis')}
        {...props}
      >
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

const notices = {
  error: { Icon: CircleAlert, style: 'bg-danger-soft', icon: 'text-danger' },
  success: { Icon: CircleCheck, style: 'bg-accent-soft', icon: 'text-accent' },
  info: { Icon: Info, style: 'bg-sunken', icon: 'text-ink' },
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
      className={cx('flex gap-3 rounded-control p-3.5', style)}
    >
      <Icon size={20} aria-hidden className={cx('mt-0.5 shrink-0', icon)} />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** A titled part of a page. */
export function Section({
  title,
  description,
  children,
}: {
  /** Left out when the page already says it. */
  title?: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="mb-8">
      {(title || description) && (
        <div className="mb-3 px-1">
          {title && <h2>{title}</h2>}
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
      )}
      <div className="panel py-4">{children}</div>
    </section>
  );
}

export function ConfirmDialog({
  trigger,
  title,
  description,
  action,
  tone = 'danger',
  onConfirm,
  open,
  onOpenChange,
}: {
  trigger?: ReactNode;
  title: string;
  description: string;
  action: string;
  /** Red is for what removes something. */
  tone?: 'danger' | 'primary';
  onConfirm: () => void;
  /** For a dialog opened from a menu, without a trigger of its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <AlertDialog.Trigger asChild>{trigger}</AlertDialog.Trigger>}
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={cx(overlayClass, 'z-40')} />
        <AlertDialog.Content className={cx(sheetClass, 'z-50 p-5 pb-6')}>
          <AlertDialog.Title className="text-xl font-semibold tracking-[-0.02em] break-words">
            {title}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-muted">
            {description}
          </AlertDialog.Description>
          <div className="mt-6 grid gap-2.5">
            <AlertDialog.Action asChild>
              <Button variant={tone} onClick={onConfirm} className="min-h-13">
                {action}
              </Button>
            </AlertDialog.Action>
            <AlertDialog.Cancel asChild>
              <Button variant="secondary" className="min-h-13">
                Cancel
              </Button>
            </AlertDialog.Cancel>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

/** The shape of what is coming. It waits a moment, so a quick answer does not make it flash. */
export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="py-2">
      <span className="sr-only">{label}…</span>
      <div aria-hidden className="panel rows animate-late">
        {['w-2/5', 'w-3/5', 'w-1/2'].map((width) => (
          <div key={width} className="flex items-center gap-3 py-4">
            <div className="skeleton size-10 shrink-0 rounded-full" />
            <div className="flex-1 space-y-2.5">
              <div className={cx('skeleton h-3 rounded-full', width)} />
              <div className="skeleton h-2.5 w-1/4 rounded-full" />
            </div>
            <div className="skeleton h-3 w-14 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** While Finora starts. index.html shows the same before any of this has loaded. */
export function Splash() {
  return (
    <div role="status" className="grid min-h-dvh place-items-center bg-canvas">
      <div aria-hidden className="relative grid size-20 place-items-center">
        <span className="absolute inset-0 animate-spin rounded-full border-3 border-line border-t-accent" />
        <img src="/favicon.svg" alt="" className="size-10" />
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2.5 text-lg font-semibold tracking-[-0.03em]">
      <img src="/favicon.svg" alt="" className="size-8" />
      Finora
    </span>
  );
}

/** A form or details over the page. Its content is created again each time it opens. */
export function Drawer({
  trigger,
  title,
  onClose,
  open: controlled,
  onOpenChange,
  children,
}: {
  trigger?: ReactNode;
  title: string;
  onClose?: () => void;
  /** For a sheet opened from a menu, without a trigger of its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: (close: () => void) => ReactNode;
}) {
  const [own, setOwn] = useState(false);
  const change = (value: boolean) => {
    setOwn(value);
    onOpenChange?.(value);
    if (!value) onClose?.();
  };
  return (
    <Dialog.Root open={controlled ?? own} onOpenChange={change}>
      {trigger && <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>}
      <Dialog.Portal>
        <Dialog.Overlay className={cx(overlayClass, 'z-30')} />
        <Dialog.Content
          aria-describedby={undefined}
          // A stray tap outside must not throw away a half-filled form.
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          // Opening the keyboard at once would hide half of the form.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
          className={cx(sheetClass, 'z-30 flex max-h-[94dvh] flex-col')}
        >
          <div className="flex shrink-0 items-center justify-between gap-4 pt-3 pr-3 pb-2 pl-5">
            <Dialog.Title className="text-xl font-semibold tracking-[-0.02em]">
              {title}
            </Dialog.Title>
            <Dialog.Close aria-label="Close" className="icon-button bg-sunken text-ink">
              <X size={20} aria-hidden />
            </Dialog.Close>
          </div>
          <div className="scroll-pb-24 overflow-y-auto overscroll-contain px-5 pt-1 pb-5">
            {children(() => change(false))}
          </div>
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
        className={cx(controlClass(error), 'py-3')}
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
  Icon,
}: {
  title: string;
  text: string;
  action?: ReactNode;
  Icon?: LucideIcon;
}) {
  return (
    <div className="panel px-6 py-10 text-center">
      {Icon && (
        <span
          aria-hidden
          className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-accent-soft"
        >
          <Icon size={24} strokeWidth={1.75} />
        </span>
      )}
      <h2 className="text-lg">{title}</h2>
      <p className="mx-auto mt-1.5 mb-6 max-w-xs text-balance text-muted last:mb-0">{text}</p>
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
    <div className="mb-5 flex min-h-11 flex-wrap items-center justify-between gap-3 px-1 [&>button]:gap-1.5 [&>button]:px-4 [&>button]:text-sm">
      <title>{`${title} · Finora`}</title>
      <h1>{title}</h1>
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
  const arrow = 'icon-button bg-surface text-ink';
  return (
    <div className="flex items-center justify-between gap-3 pl-1">
      <h2 aria-live="polite">{title}</h2>
      <div className="flex gap-1.5">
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

const meterFill = { normal: 'bg-chart-in', warning: 'bg-chart-out', danger: 'bg-danger' };
/** How much of a whole is used. The text beside it always says the same in words. */
export function Meter({
  value,
  label,
  tone = 'normal',
  track = 'bg-sunken',
}: {
  value: number;
  label: string;
  tone?: keyof typeof meterFill;
  /** The part not used, in a colour that shows on the ground below. */
  track?: string;
}) {
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className={cx('h-1.5 overflow-hidden rounded-full', track)}
    >
      <div
        className={cx(
          'h-full origin-left animate-grow-x rounded-full transition-[width] duration-500',
          meterFill[tone],
        )}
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

/** Keeps a large figure on one line: it gets smaller when the space is too narrow for it. */
export function FitFigure({
  text,
  small = '',
  className,
}: {
  text: string;
  /** What follows in a smaller size. */
  small?: string;
  className?: string;
}) {
  // About how wide the characters are, in units of the font size. Digits all have the same width.
  const width = (part: string) =>
    [...part].reduce((sum, c) => sum + (/\p{L}/u.test(c) ? 0.7 : /[\d+−-]/.test(c) ? 0.6 : 0.3), 0);
  const units = width(text) + width(small) * 0.65;
  return (
    <span className={cx('@container block figure-lg', className)}>
      <span
        className="block whitespace-nowrap"
        style={{ fontSize: `min(1em, ${(100 / units).toFixed(2)}cqi)` }}
      >
        {text}
        {small && <span className="text-[0.65em] opacity-75">{small}</span>}
      </span>
    </span>
  );
}

/** The figure a page is about. Its decimals step back, because the whole part is what people read. */
export function BigMoney({
  amount,
  currency,
  locale,
  className,
}: {
  amount: string;
  currency: string;
  locale: string;
  className?: string;
}) {
  const [whole, fraction] = splitMoney(amount, currency, locale);
  return <FitFigure text={whole} small={fraction} className={className} />;
}

/** Small round mark at the start of a row, for what the row is at a glance. */
export function RowIcon({ Icon, tone }: { Icon: LucideIcon; tone?: 'in' }) {
  return (
    <span
      aria-hidden
      className={cx(
        'grid size-10 shrink-0 place-items-center rounded-full',
        tone === 'in' ? 'bg-accent-soft text-ink' : 'bg-sunken text-muted',
      )}
    >
      <Icon size={18} strokeWidth={1.75} />
    </span>
  );
}

/** Title of a group of rows, with an optional link or figure at its end. */
export function GroupTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-2.5 flex items-baseline justify-between gap-3 px-1">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

/** Views of one page beside each other. They scroll sideways when there are many. */
export const tabClass = (active: boolean) =>
  cx(
    'grid min-h-10 shrink-0 place-items-center rounded-full px-4 text-sm font-semibold whitespace-nowrap transition-colors',
    active ? 'bg-accent text-on-accent' : 'bg-surface text-muted',
  );
export const tabsClass = '-mx-4 flex gap-2 overflow-x-auto px-4 py-1 no-scrollbar';
