import type { Model } from '@ironcalc/wasm-xlsx';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
  PaintBucket,
  Redo2,
  Type,
  Undo2,
  WrapText,
  type LucideIcon,
} from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import type { ReactNode } from 'react';
import { buttonClass } from '../components/ui';
import { Select } from '../components/select';
import { cx } from '../lib/util';

const itemClass =
  'flex min-h-11 cursor-pointer items-center rounded-xl px-3.5 text-[0.9375rem] outline-none select-none data-disabled:cursor-default data-disabled:text-muted data-highlighted:bg-accent-soft';

export interface MenuItem {
  label: string;
  run: () => void;
  disabled?: boolean;
  /** Starts a new group. */
  first?: boolean;
}
export function ActionMenu({
  trigger,
  items,
  side,
}: {
  trigger: ReactNode;
  items: MenuItem[];
  side?: 'top' | 'bottom';
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side={side}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-30 max-h-(--radix-dropdown-menu-content-available-height) min-w-52 overflow-y-auto animate-pop-in rounded-2xl border border-line bg-surface p-1.5 shadow-float"
        >
          {items.map(({ label, run, disabled, first }) => (
            <div key={label} role="presentation">
              {first && <DropdownMenu.Separator className="my-1 h-px bg-line" />}
              <DropdownMenu.Item disabled={disabled} onSelect={run} className={itemClass}>
                {label}
              </DropdownMenu.Item>
            </div>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
export const MenuButton = ({ children, ...props }: React.ComponentProps<'button'>) => (
  <button
    type="button"
    {...props}
    className={cx(buttonClass('secondary'), 'min-h-10 shrink-0 px-4 text-sm')}
  >
    {children}
  </button>
);

const COLORS = [
  ['Yellow', '#FFF2B3', '#7A5B00'],
  ['Orange', '#FFDDBF', '#9A4A08'],
  ['Red', '#FAD4D1', '#B3261E'],
  ['Green', '#CDEBD8', '#1A7146'],
  ['Teal', '#C9E8E6', '#0B6469'],
  ['Blue', '#D2E3FA', '#1F5FAE'],
  ['Purple', '#E4D9F7', '#6A3FB0'],
  ['Gray', '#E3E7E7', '#546162'],
] as const;

function ColorMenu({
  label,
  Icon,
  text,
  none,
  disabled,
  choose,
}: {
  label: string;
  Icon: LucideIcon;
  /** Text colours are darker than fills. */
  text?: boolean;
  none: string;
  disabled: boolean;
  choose: (color: string) => void;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <ToolButton label={label} Icon={Icon} disabled={disabled} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-30 min-w-44 animate-pop-in rounded-2xl border border-line bg-surface p-1.5 shadow-float"
        >
          <DropdownMenu.Item onSelect={() => choose('')} className={itemClass}>
            {none}
          </DropdownMenu.Item>
          {COLORS.map(([name, fill, ink]) => (
            <DropdownMenu.Item
              key={name}
              onSelect={() => choose(text ? ink : fill)}
              className={cx(itemClass, 'gap-3')}
            >
              <span
                aria-hidden
                className="size-5 rounded-full border border-control"
                style={{ backgroundColor: text ? ink : fill }}
              />
              {name}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function ToolButton({
  label,
  Icon,
  pressed,
  ...props
}: React.ComponentProps<'button'> & { label: string; Icon: LucideIcon; pressed?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      {...props}
      className={cx(
        'grid size-11 shrink-0 place-items-center rounded-full transition active:scale-92 disabled:opacity-40',
        pressed ? 'bg-accent-soft text-ink' : 'text-muted',
      )}
    >
      <Icon size={18} aria-hidden />
    </button>
  );
}

/** Common formats. The person's own currency comes first among the amounts. */
export function numberFormats(currency: string, shortDate: string) {
  const symbol =
    new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0)
      .find((part) => part.type === 'currency')?.value ?? currency;
  return [
    ['general', 'Automatic'],
    ['#,##0', 'Whole number'],
    ['#,##0.00', 'Number, two decimals'],
    [`"${symbol}"#,##0.00`, `Amount in ${currency}`],
    ['0%', 'Percent'],
    ['0.00%', 'Percent, two decimals'],
    ['yyyy-mm-dd', 'Date, 2026-01-31'],
    [shortDate, `Date, ${shortDate}`],
    ['mmm yyyy', 'Month and year'],
    ['@', 'Text'],
  ] as const;
}

export function Toolbar({
  model,
  sheet,
  row,
  column,
  currency,
  readOnly,
  locked,
  style,
  undo,
  redo,
  cellMenu,
}: {
  model: Model;
  sheet: number;
  row: number;
  column: number;
  currency: string;
  readOnly: boolean;
  /** The records in this sheet cannot change, but their looks can. */
  locked: boolean;
  style: (path: string, value: string) => void;
  undo: () => void;
  redo: () => void;
  cellMenu: MenuItem[];
}) {
  const { font, alignment, num_fmt } = model.getCellStyle(sheet, row, column).style;
  const formats = numberFormats(currency, model.getFmtSettings().short_date);
  const known = formats.some(([code]) => code === num_fmt);
  const side = alignment?.horizontal ?? 'general';
  const align = (value: 'left' | 'center' | 'right', label: string, Icon: LucideIcon) => (
    <ToolButton
      label={label}
      Icon={Icon}
      disabled={readOnly}
      pressed={side === value}
      onClick={() => style('alignment.horizontal', side === value ? 'general' : value)}
    />
  );
  return (
    <div
      role="group"
      aria-label="Formatting"
      className="flex h-13 shrink-0 items-center gap-0.5 overflow-x-auto border-t border-line bg-surface px-2 no-scrollbar"
    >
      <ToolButton
        label="Undo"
        Icon={Undo2}
        disabled={readOnly || !model.canUndo()}
        onClick={undo}
      />
      <ToolButton
        label="Redo"
        Icon={Redo2}
        disabled={readOnly || !model.canRedo()}
        onClick={redo}
      />
      <span aria-hidden className="mx-1.5 h-6 w-px shrink-0 bg-line" />
      <ToolButton
        label="Bold"
        Icon={Bold}
        pressed={font.b ?? false}
        disabled={readOnly}
        onClick={() => style('font.b', String(!font.b))}
      />
      <ToolButton
        label="Italic"
        Icon={Italic}
        pressed={font.i ?? false}
        disabled={readOnly}
        onClick={() => style('font.i', String(!font.i))}
      />
      <ColorMenu
        label="Text colour"
        Icon={Type}
        text
        none="Automatic"
        disabled={readOnly}
        choose={(color) => style('font.color', color)}
      />
      <ColorMenu
        label="Fill colour"
        Icon={PaintBucket}
        none="No fill"
        disabled={readOnly}
        choose={(color) => style('fill.color', color)}
      />
      <span aria-hidden className="mx-1.5 h-6 w-px shrink-0 bg-line" />
      {align('left', 'Align left', AlignLeft)}
      {align('center', 'Align center', AlignCenter)}
      {align('right', 'Align right', AlignRight)}
      <ToolButton
        label="Wrap text"
        Icon={WrapText}
        pressed={alignment?.wrap_text ?? false}
        disabled={readOnly}
        onClick={() => style('alignment.wrap_text', String(!alignment?.wrap_text))}
      />
      <Select
        aria-label="Number format"
        value={num_fmt}
        disabled={readOnly}
        onChange={(event) => style('num_fmt', event.target.value)}
        className="mx-1 h-10 shrink-0 rounded-full bg-sunken pr-9 pl-4 text-sm font-medium disabled:opacity-55"
      >
        {!known && <option value={num_fmt}>Other format</option>}
        {formats.map(([code, label]) => (
          <option key={code} value={code}>
            {label}
          </option>
        ))}
      </Select>
      <ActionMenu
        trigger={<MenuButton disabled={readOnly || locked}>Rows and columns</MenuButton>}
        items={cellMenu}
      />
    </div>
  );
}
