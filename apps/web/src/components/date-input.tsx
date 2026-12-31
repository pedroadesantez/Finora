import { addDays, addMonths, firstDay, todayIn } from '@finora/finance';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useEffect, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react';
import { formatDate, formatMonth } from '../lib/money';
import { useAccount } from '../lib/session';
import { cx, setNativeValue } from '../lib/util';
import { overlayClass, sheetClass } from './sheet';

type View = 'days' | 'months' | 'years';

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const pad = (value: number) => String(value).padStart(2, '0');
const range = (count: number) => Array.from({ length: count }, (_, i) => i);
/** Years are shown twelve at a time. */
const firstOfYears = (year: number) => year - (year % 12);

const cell = (selected: boolean, current: boolean) =>
  cx(
    'grid place-items-center tabular-nums transition active:scale-92 disabled:opacity-30',
    selected
      ? 'bg-accent font-semibold text-on-accent'
      : current
        ? 'bg-accent-soft font-semibold'
        : 'active:bg-sunken',
  );

function Calendar({
  input,
  title,
  clearable,
  close,
}: {
  input: HTMLInputElement;
  title: string;
  clearable?: boolean;
  close: () => void;
}) {
  const { locale, timezone, weekStartsOn } = useAccount().settings;
  const today = todayIn(timezone);
  const min = input.min || '1970-01-01';
  const max = input.max || '2099-12-31';
  const within = (date: string) => date >= min && date <= max;
  const { value } = input;
  const start = value || (today < min ? min : today > max ? max : today);
  const [month, setMonth] = useState(start.slice(0, 7));
  const [view, setView] = useState<View>('days');
  /** The day the arrow keys went to. */
  const [target, setTarget] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (target) body.current?.querySelector<HTMLElement>(`[data-date="${target}"]`)?.focus();
  }, [target]);

  const choose = (date: string) => {
    setNativeValue(input, date);
    close();
  };
  const year = Number(month.slice(0, 4));
  const inYear = (to: number) => `${to}${month.slice(4)}`;
  // One step is a month, a year or twelve years, whatever is on screen.
  const stepped = (by: 1 | -1) =>
    view === 'days'
      ? addMonths(firstDay(month), by).slice(0, 7)
      : inYear(year + by * (view === 'months' ? 1 : 12));
  const [back, forward] = [stepped(-1), stepped(1)];
  const unit = view === 'days' ? 'month' : view === 'months' ? 'year' : 'years';
  const canGoBack =
    view === 'years'
      ? firstOfYears(year) > Number(min.slice(0, 4))
      : view === 'months'
        ? year > Number(min.slice(0, 4))
        : back >= min.slice(0, 7);
  const canGoForward =
    view === 'years'
      ? firstOfYears(year) + 11 < Number(max.slice(0, 4))
      : view === 'months'
        ? year < Number(max.slice(0, 4))
        : forward <= max.slice(0, 7);

  const move = (event: KeyboardEvent<HTMLElement>) => {
    const from = (event.target as HTMLElement).dataset.date;
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!from || !by) return;
    event.preventDefault();
    const to = addDays(from, by);
    if (!within(to)) return;
    setMonth(to.slice(0, 7));
    setTarget(to);
  };

  const first = firstDay(month);
  const gridStart = addDays(first, -((weekday(first) - weekStartsOn + 7) % 7));
  // Always six weeks, so that nothing jumps from month to month.
  const days = range(42).map((i) => addDays(gridStart, i));
  const arrow = 'icon-button bg-sunken text-ink';

  return (
    <Dialog.Content
      aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        body.current?.querySelector<HTMLElement>(`[data-date="${start}"]`)?.focus();
      }}
      onCloseAutoFocus={() => input.focus({ preventScroll: true })}
      className={cx(sheetClass, 'z-[60] max-h-[94dvh] overflow-y-auto overscroll-contain pb-5')}
    >
      <div className="flex items-center justify-between gap-4 pt-3 pr-3 pb-2 pl-5">
        <Dialog.Title className="text-xl font-semibold tracking-[-0.02em]">{title}</Dialog.Title>
        <Dialog.Close aria-label="Close calendar" className="icon-button bg-sunken text-ink">
          <X size={20} aria-hidden />
        </Dialog.Close>
      </div>
      <div className="flex items-center justify-between gap-3 px-5 pb-2">
        <button
          type="button"
          disabled={view === 'years'}
          onClick={() => setView(view === 'days' ? 'months' : 'years')}
          className="-ml-3 flex min-h-11 items-center gap-1.5 rounded-full px-3 text-[1.0625rem] font-semibold active:bg-sunken"
        >
          <span aria-live="polite">
            {view === 'days'
              ? formatMonth(month, locale)
              : view === 'months'
                ? year
                : `${firstOfYears(year)} – ${firstOfYears(year) + 11}`}
          </span>
          {view !== 'years' && (
            <>
              <ChevronDown size={18} aria-hidden className="text-muted" />
              <span className="sr-only">
                {view === 'days' ? 'Choose another month' : 'Choose another year'}
              </span>
            </>
          )}
        </button>
        <div className="flex gap-1.5">
          <button
            type="button"
            aria-label={`Previous ${unit}`}
            className={arrow}
            disabled={!canGoBack}
            onClick={() => setMonth(back)}
          >
            <ChevronLeft size={20} aria-hidden />
          </button>
          <button
            type="button"
            aria-label={`Next ${unit}`}
            className={arrow}
            disabled={!canGoForward}
            onClick={() => setMonth(forward)}
          >
            <ChevronRight size={20} aria-hidden />
          </button>
        </div>
      </div>
      {/* The three views have the same height, so the arrows stay where the thumb is. */}
      <div ref={body} onKeyDown={move} className="h-80 px-3.5">
        {view === 'days' ? (
          <div className="grid h-full grid-cols-7 grid-rows-[1.75rem_repeat(6,1fr)] text-center">
            {days.slice(0, 7).map((date) => (
              <span key={date} aria-hidden className="text-xs font-medium text-muted">
                {formatDate(date, locale, { weekday: 'narrow' })}
              </span>
            ))}
            {days.map((date) =>
              date.startsWith(month) ? (
                <button
                  key={date}
                  type="button"
                  data-date={date}
                  disabled={!within(date)}
                  aria-label={formatDate(date, locale, { dateStyle: 'full' })}
                  aria-pressed={date === value}
                  aria-current={date === today ? 'date' : undefined}
                  onClick={() => choose(date)}
                  className="grid min-h-11 place-items-center rounded-full"
                >
                  <span
                    className={cx(cell(date === value, date === today), 'size-10 rounded-full')}
                  >
                    {Number(date.slice(8))}
                  </span>
                </button>
              ) : (
                <span key={date} />
              ),
            )}
          </div>
        ) : (
          <div className="grid h-full grid-cols-3 grid-rows-4 gap-2 pt-1">
            {range(12).map((i) => {
              const to =
                view === 'months' ? `${year}-${pad(i + 1)}` : inYear(firstOfYears(year) + i);
              const length = view === 'months' ? 7 : 4;
              return (
                <button
                  key={to}
                  type="button"
                  disabled={
                    to.slice(0, length) < min.slice(0, length) ||
                    to.slice(0, length) > max.slice(0, length)
                  }
                  aria-pressed={to.slice(0, length) === value.slice(0, length)}
                  onClick={() => {
                    setMonth(to);
                    setView(view === 'years' ? 'months' : 'days');
                  }}
                  className={cx(
                    cell(
                      to.slice(0, length) === value.slice(0, length),
                      to.slice(0, length) === today.slice(0, length),
                    ),
                    'rounded-control font-medium',
                  )}
                >
                  {view === 'months' ? formatMonth(to, locale, 'short') : to.slice(0, 4)}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <div className="mt-3 flex gap-2.5 px-5 *:min-h-12 *:flex-1 *:rounded-full *:bg-sunken *:font-semibold *:active:opacity-70">
        {within(today) && (
          <button type="button" onClick={() => choose(today)}>
            Today
          </button>
        )}
        {clearable && value && (
          <button type="button" onClick={() => choose('')}>
            Clear
          </button>
        )}
      </div>
    </Dialog.Content>
  );
}

/**
 * A date field whose calendar opens in a sheet of Finora instead of the one of the phone. It stays
 * a real date field underneath, so forms work as before and a keyboard can still type the date.
 */
export function DateInput({
  className,
  clearable,
  ...props
}: ComponentProps<'input'> & {
  /** Offers to empty the field again. */
  clearable?: boolean;
}) {
  const [input, setInput] = useState<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const show = (element: HTMLInputElement) => {
    element.focus({ preventScroll: true });
    setInput(element);
    setOpen(true);
  };
  return (
    <div className="relative">
      <input
        {...props}
        type="date"
        className={cx(className, 'date-input')}
        onClick={(event) => {
          // The browser opens its own calendar on this event.
          event.preventDefault();
          show(event.currentTarget);
        }}
        onKeyDown={(event) => {
          if (event.key !== ' ' && event.key !== 'F4') return;
          event.preventDefault();
          show(event.currentTarget);
        }}
      />
      <CalendarDays
        size={18}
        strokeWidth={1.75}
        aria-hidden
        className="pointer-events-none absolute inset-y-0 right-4 my-auto text-muted"
      />
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className={cx(overlayClass, 'z-[60]')} />
          {input && (
            <Calendar
              input={input}
              title={input.labels?.[0]?.textContent || 'Date'}
              clearable={clearable}
              close={() => setOpen(false)}
            />
          )}
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
