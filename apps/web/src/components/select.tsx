import { normalize } from '@finora/finance';
import { Check, Search, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useState, type ComponentProps, type KeyboardEvent } from 'react';
import { cx } from '../lib/util';
import { overlayClass, sheetClass } from './sheet';

interface Choice {
  value: string;
  label: string;
}
interface Opened {
  select: HTMLSelectElement;
  title: string;
  choices: Choice[];
}

/** Lists longer than this, such as currencies, can be searched. */
const SEARCH_FROM = 12;

/** Sets the value the way the browser does, so forms and `onChange` hear of it. */
function choose(select: HTMLSelectElement, value: string) {
  if (select.value === value) return;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function Choices({ opened, close }: { opened: Opened; close: () => void }) {
  const { select, title, choices } = opened;
  const [search, setSearch] = useState('');
  const searchable = choices.length > SEARCH_FROM;
  const words = normalize(search);
  const shown = words ? choices.filter((c) => normalize(c.label).includes(words)) : choices;

  const move = (event: KeyboardEvent<HTMLElement>) => {
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>('[role=option]')];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    all[Math.min(all.length - 1, Math.max(0, to))]?.focus();
  };

  return (
    <Dialog.Content
      aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        // Not the search: the keyboard would cover half of the list.
        const list = event.currentTarget as HTMLElement;
        const current =
          list.querySelector<HTMLElement>('[aria-selected=true]') ??
          list.querySelector<HTMLElement>('[role=option]');
        current?.focus({ preventScroll: true });
        current?.scrollIntoView({ block: 'center' });
      }}
      onCloseAutoFocus={() => select.focus({ preventScroll: true })}
      className={cx(
        sheetClass,
        'z-[60] flex max-h-[80dvh] flex-col',
        // The sheet keeps its height while a search makes the list shorter.
        searchable && 'h-[80dvh]',
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-4 pt-3 pr-3 pb-2 pl-5">
        <Dialog.Title className="text-xl font-semibold tracking-[-0.02em]">{title}</Dialog.Title>
        <Dialog.Close aria-label="Close list" className="icon-button bg-sunken text-ink">
          <X size={20} aria-hidden />
        </Dialog.Close>
      </div>
      {searchable && (
        <div className="relative mx-5 mb-2 shrink-0">
          <Search
            size={18}
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-4 my-auto text-muted"
          />
          <input
            type="search"
            aria-label="Search the list"
            placeholder="Search"
            autoComplete="off"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="block min-h-12 w-full rounded-full bg-sunken pr-4 pl-11 text-base placeholder:text-muted"
          />
        </div>
      )}
      <div
        role="listbox"
        aria-label={title}
        onKeyDown={move}
        className="grow overflow-y-auto overscroll-contain px-2.5 pt-1 pb-5"
      >
        {shown.map(({ value, label }) => {
          const selected = value === select.value;
          return (
            <button
              key={value}
              type="button"
              role="option"
              aria-selected={selected}
              onClick={() => {
                choose(select, value);
                close();
              }}
              className={cx(
                'flex min-h-13 w-full items-center justify-between gap-3 rounded-control -outline-offset-2 px-3.5 py-2 text-left text-base',
                selected ? 'bg-accent-soft font-semibold' : 'active:bg-sunken',
              )}
            >
              <span className="min-w-0 break-words">{label}</span>
              {selected && (
                <span
                  aria-hidden
                  className="grid size-6 shrink-0 place-items-center rounded-full bg-accent text-on-accent"
                >
                  <Check size={15} strokeWidth={3} />
                </span>
              )}
            </button>
          );
        })}
      </div>
      {shown.length === 0 && (
        <p role="status" className="absolute inset-x-5 top-40 text-center text-muted">
          Nothing matches “{search.trim()}”.
        </p>
      )}
    </Dialog.Content>
  );
}

/**
 * A select whose list opens in a sheet of Finora instead of the plain one of the phone. It stays a
 * real select underneath: forms, labels and screen readers treat it as one.
 */
export function Select(props: ComponentProps<'select'>) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [open, setOpen] = useState(false);
  const show = (select: HTMLSelectElement) => {
    // Also puts away the keyboard, and is where the focus returns to.
    select.focus({ preventScroll: true });
    setOpened({
      select,
      title: select.labels?.[0]?.textContent || select.getAttribute('aria-label') || 'Choose',
      choices: [...select.options]
        // “Choose an account” asks for something. It is not an answer.
        .filter((option) => option.value !== '' || !option.text.startsWith('Choose'))
        .map((option) => ({ value: option.value, label: option.text })),
    });
    setOpen(true);
  };
  return (
    <>
      <select
        {...props}
        // The browser opens its own list on this event.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => show(event.currentTarget)}
        onKeyDown={(event) => {
          const opens = [' ', 'Enter', 'F4'].includes(event.key);
          if (!opens && !(event.altKey && event.key === 'ArrowDown')) return;
          event.preventDefault();
          show(event.currentTarget);
        }}
      />
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className={cx(overlayClass, 'z-[60]')} />
          {opened && <Choices opened={opened} close={() => setOpen(false)} />}
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
