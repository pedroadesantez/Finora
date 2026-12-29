import type { Model } from '@ironcalc/wasm-xlsx';
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { contentOf } from '../lib/engine';
import { columnName, ordered, type Range } from '../lib/sheet';
import { cx } from '../lib/util';

const HEAD_WIDTH = 48;
const HEAD_HEIGHT = 26;
const OVERSCAN = 4;
/** What the engine says a cell holds. */
export const CELL = { number: 1, text: 2, logical: 4, error: 16 };

export interface Extent {
  rows: number;
  columns: number;
}
export interface Editing {
  sheet: number;
  row: number;
  column: number;
  text: string;
}
/** Where each row or column starts. Index 0 is the first one; the last value is the full size. */
function offsets(count: number, sizeOf: (n: number) => number) {
  const at = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) at[i + 1] = at[i]! + sizeOf(i + 1);
  return at;
}
/** Number (from 1) of the row or column at a position. */
function find(at: Float64Array, position: number) {
  let [low, high] = [0, at.length - 2];
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (at[middle]! <= position) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

let context: CanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();
const digitWidths = new Map<string, number>();
/** Digits are drawn equally wide, which a canvas cannot measure. */
function digitWidth(font: string) {
  let width = digitWidths.get(font);
  if (width === undefined) {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
    probe.style.font = font;
    probe.style.fontVariantNumeric = 'tabular-nums';
    probe.textContent = '0'.repeat(100);
    document.body.append(probe);
    width = probe.getBoundingClientRect().width / 100;
    probe.remove();
    digitWidths.set(font, width);
  }
  return width;
}
function textWidth(text: string, font: string) {
  const key = `${font}|${text}`;
  let width = widths.get(key);
  if (width === undefined) {
    context ??= document.createElement('canvas').getContext('2d');
    if (!context) return 0;
    context.font = font;
    const digits = text.length - text.replace(/\d/g, '').length;
    width = context.measureText(text.replace(/\d/g, '')).width + digits * digitWidth(font);
    if (widths.size > 20_000) widths.clear();
    widths.set(key, width);
  }
  return width;
}

interface CellsProps extends Extent {
  model: Model;
  sheet: number;
  /** Not read: they say that something inside the model changed. */
  revision: number;
  layout: number;
  xs: Float64Array;
  ys: Float64Array;
  merged: ReturnType<Model['getMergedCells']>;
  row: number;
  toRow: number;
  column: number;
  toColumn: number;
  /** The selection, as text so that an equal one draws nothing again. */
  selected: string;
}
/** The cells of one part of the grid. Frozen rows and columns are drawn in parts of their own. */
const Cells = memo(function Cells(p: CellsProps) {
  const [row1, row2, column1, column2] = p.selected.split(' ').map(Number) as [
    number,
    number,
    number,
    number,
  ];
  if (p.column > p.toColumn) return null;
  const drawn = { row: row1, toRow: row2, column: column1, toColumn: column2 };
  const rows = [];
  for (let row = p.row; row <= p.toRow; row++) {
    const items = [];
    for (let column = p.column; column <= p.toColumn; column++) {
      const m = p.merged.find(
        (one) =>
          row >= one.row &&
          row < one.row + one.height &&
          column >= one.column &&
          column < one.column + one.width,
      );
      if (m && (m.row !== row || m.column !== column)) continue;
      const [endRow, endColumn] = m
        ? [Math.min(p.rows, row + m.height - 1), Math.min(p.columns, column + m.width - 1)]
        : [row, column];
      const width = p.xs[endColumn]! - p.xs[column - 1]!;
      const height = p.ys[endRow]! - p.ys[row - 1]!;
      if (width === 0 || height === 0) continue;
      const text = p.model.getFormattedCellValue(p.sheet, row, column);
      const { style } = p.model.getCellStyle(p.sheet, row, column);
      const type = text ? p.model.getCellType(p.sheet, row, column) : 0;
      const fill = style.fill.color && p.model.resolveColor(style.fill.color);
      const { font, alignment } = style;
      const size = Math.min(40, Math.max(8, font.sz)) * 1.1;
      // Digits that are cut off would show another number.
      const tooWide =
        type === CELL.number &&
        textWidth(text, `${font.b ? 700 : 400} ${size}px 'Instrument Sans Variable', sans-serif`) >
          width - 9;
      const spills =
        type === CELL.text &&
        !m &&
        !alignment?.wrap_text &&
        column < p.columns &&
        (alignment?.horizontal ?? 'general') !== 'right' &&
        contentOf(p.model, p.sheet, row, column + 1) === '';
      const side = alignment?.horizontal ?? 'general';
      items.push(
        <div
          key={column}
          id={`cell-${row}-${column}`}
          role="gridcell"
          aria-colindex={column}
          aria-selected={
            row >= drawn.row &&
            row <= drawn.toRow &&
            column >= drawn.column &&
            column <= drawn.toColumn
          }
          className={cx(
            'absolute top-0 flex border-r border-b border-sheet-line px-1',
            spills ? 'overflow-visible' : 'overflow-hidden',
            text && 'z-1',
            alignment?.wrap_text ? 'whitespace-pre-wrap' : 'whitespace-pre',
            side === 'center' ||
              (side === 'general' && (type === CELL.logical || type === CELL.error))
              ? 'justify-center text-center'
              : side === 'right' || (side === 'general' && type === CELL.number)
                ? 'justify-end text-right'
                : 'justify-start',
            alignment?.vertical === 'top'
              ? 'items-start'
              : alignment?.vertical === 'center'
                ? 'items-center'
                : 'items-end',
          )}
          style={{
            left: HEAD_WIDTH + p.xs[column - 1]!,
            width,
            height,
            backgroundColor: fill || (text && !spills ? 'var(--sheet)' : undefined),
            color: font.color ? p.model.resolveColor(font.color) : undefined,
            fontSize: size,
            fontWeight: font.b ? 700 : undefined,
            fontStyle: font.i ? 'italic' : undefined,
            textDecoration: cx(font.u && 'underline', font.strike && 'line-through') || undefined,
          }}
        >
          {tooWide ? (
            <span aria-label={text}>{'#'.repeat(Math.max(2, Math.floor((width - 9) / 9)))}</span>
          ) : (
            text
          )}
        </div>,
      );
    }
    rows.push(
      <div
        key={row}
        role="row"
        aria-rowindex={row}
        className="absolute left-0"
        style={{ top: HEAD_HEIGHT + p.ys[row - 1]! }}
      >
        {items}
      </div>,
    );
  }
  return <>{rows}</>;
});

export function SheetGrid({
  model,
  sheet,
  name,
  revision,
  layout,
  extent,
  growTo,
  selection,
  select,
  editing,
  startEdit,
  editor,
  pointing,
  gridRef,
  onKeyDown,
  resizeColumn,
  fillTo,
}: {
  model: Model;
  sheet: number;
  name: string;
  /** Changes with every change of the model. */
  revision: number;
  /** Changes when rows or columns may have another size. */
  layout: number;
  extent: Extent;
  growTo: (extent: Extent) => void;
  selection: Range;
  select: (range: Range, source: 'start' | 'extend') => void;
  editing: Editing | null;
  startEdit?: () => void;
  editor: ReactNode;
  /** A formula is waiting for a reference, so clicks choose cells for it. */
  pointing: boolean;
  gridRef: RefObject<HTMLDivElement | null>;
  onKeyDown: (event: KeyboardEvent) => void;
  resizeColumn?: (column: number, width: number) => void;
  fillTo?: (row: number, column: number) => void;
}) {
  const [view, setView] = useState({ top: 0, left: 0, width: 800, height: 500 });
  const drag = useRef<'cells' | 'rows' | 'columns' | 'fill' | null>(null);
  const [resizing, setResizing] = useState<{ column: number; width: number } | null>(null);
  const [filling, setFilling] = useState<{ row: number; column: number } | null>(null);

  // `layout` stands for changes inside the model that React cannot see.
  const xs = useMemo(
    () => offsets(extent.columns, (n) => Math.round(model.getColumnWidth(sheet, n))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, sheet, extent.columns, layout],
  );
  const ys = useMemo(
    () => offsets(extent.rows, (n) => Math.round(model.getRowHeight(sheet, n))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, sheet, extent.rows, layout],
  );
  const frozen = useMemo(() => {
    // Never so much that nothing is left to scroll.
    const rows = Math.min(model.getFrozenRowsCount(sheet), 20);
    const columns = Math.min(model.getFrozenColumnsCount(sheet), 6);
    return { rows, columns, height: ys[rows]!, width: xs[columns]! };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, sheet, xs, ys, layout]);
  const merged = useMemo(
    () => model.getMergedCells(sheet),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, sheet, revision],
  );

  useLayoutEffect(() => {
    const node = gridRef.current;
    if (!node) return;
    const measure = () =>
      setView((v) => ({ ...v, width: node.clientWidth, height: node.clientHeight }));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [gridRef]);
  useLayoutEffect(() => {
    const node = gridRef.current;
    if (node) node.scrollTop = node.scrollLeft = 0;
  }, [gridRef, sheet]);

  // Keeps the end of the selection that moves in sight.
  const { toRow, toColumn, whole } = selection;
  useLayoutEffect(() => {
    const node = gridRef.current;
    if (!node || drag.current) return;
    if (whole !== 'columns' && toRow > frozen.rows && toRow <= extent.rows) {
      const [start, end] = [ys[toRow - 1]!, ys[toRow]!];
      if (start < node.scrollTop + frozen.height) node.scrollTop = start - frozen.height;
      else if (end > node.scrollTop + node.clientHeight - HEAD_HEIGHT)
        node.scrollTop = end - node.clientHeight + HEAD_HEIGHT;
    }
    if (whole !== 'rows' && toColumn > frozen.columns && toColumn <= extent.columns) {
      const [start, end] = [xs[toColumn - 1]!, xs[toColumn]!];
      if (start < node.scrollLeft + frozen.width) node.scrollLeft = start - frozen.width;
      else if (end > node.scrollLeft + node.clientWidth - HEAD_WIDTH)
        node.scrollLeft = end - node.clientWidth + HEAD_WIDTH;
    }
    // Only a move of the selection scrolls, not a change of sizes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toRow, toColumn, whole, sheet]);

  const window_ = {
    row: Math.max(frozen.rows + 1, find(ys, view.top + frozen.height) - OVERSCAN),
    toRow: Math.min(extent.rows, find(ys, view.top + view.height) + OVERSCAN),
    column: Math.max(frozen.columns + 1, find(xs, view.left + frozen.width) - 2),
    toColumn: Math.min(extent.columns, find(xs, view.left + view.width) + 2),
  };
  const { row: r1, toRow: r2, column: c1, toColumn: c2 } = window_;

  const position = (event: { clientX: number; clientY: number }) => {
    const node = gridRef.current!;
    const box = node.getBoundingClientRect();
    const x = event.clientX - box.left - HEAD_WIDTH;
    const y = event.clientY - box.top - HEAD_HEIGHT;
    const column = find(xs, Math.max(0, x < frozen.width ? x : x + node.scrollLeft));
    const row = find(ys, Math.max(0, y < frozen.height ? y : y + node.scrollTop));
    return { row, column, onColumns: y < 0, onRows: x < 0 };
  };
  const at = (row: number, column: number): Range => {
    const cell = merged.find(
      (m) =>
        row >= m.row && row < m.row + m.height && column >= m.column && column < m.column + m.width,
    );
    const [r, c] = cell ? [cell.row, cell.column] : [row, column];
    return { row: r, column: c, toRow: r, toColumn: c };
  };
  const press = (event: PointerEvent) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('textarea, [data-handle]'))
      return;
    // A finger scrolls; it chooses a cell with a tap, which arrives as a click.
    if (event.pointerType === 'touch') return;
    begin(event);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const begin = (event: {
    clientX: number;
    clientY: number;
    shiftKey: boolean;
    preventDefault: () => void;
  }) => {
    const { row, column, onColumns, onRows } = position(event);
    // The text field must keep the focus while a formula takes a reference.
    if (pointing) event.preventDefault();
    if (onColumns && onRows) {
      select({ row: 1, column: 1, toRow: extent.rows, toColumn: extent.columns }, 'start');
      return;
    }
    drag.current = onColumns ? 'columns' : onRows ? 'rows' : 'cells';
    const next: Range = onColumns
      ? { row: 1, toRow: extent.rows, column, toColumn: column, whole: 'columns' }
      : onRows
        ? { column: 1, toColumn: extent.columns, row, toRow: row, whole: 'rows' }
        : at(row, column);
    if (event.shiftKey && !pointing) {
      select({ ...next, row: selection.row, column: selection.column }, 'extend');
    } else select(next, 'start');
  };
  const move = (event: PointerEvent) => {
    if (!drag.current) return;
    const { row, column } = position(event);
    if (drag.current === 'fill') return setFilling({ row, column });
    const next = {
      ...selection,
      ...(drag.current !== 'columns' && { toRow: row }),
      ...(drag.current !== 'rows' && { toColumn: column }),
    };
    if (next.toRow !== selection.toRow || next.toColumn !== selection.toColumn)
      select(next, 'extend');
  };
  const release = () => {
    if (drag.current === 'fill' && filling) fillTo?.(filling.row, filling.column);
    drag.current = null;
    setFilling(null);
  };

  const drawn = ordered(selection);
  const activeId = `cell-${selection.row}-${selection.column}`;

  const common = {
    model,
    sheet,
    revision,
    layout,
    ...extent,
    xs,
    ys,
    merged,
    selected: [drawn.row, drawn.toRow, drawn.column, drawn.toColumn].join(' '),
  };
  const inMain = { row: r1, toRow: r2, column: c1, toColumn: c2 };
  const inTop = { row: 1, toRow: frozen.rows };
  const inLeft = { column: 1, toColumn: frozen.columns };

  const box = (r: Range) => {
    const o = ordered(r);
    const [top_, left_] = [ys[o.row - 1] ?? 0, xs[o.column - 1] ?? 0];
    const m = at(o.row, o.column);
    const own = merged.find((one) => one.row === m.row && one.column === m.column);
    const bottom =
      ys[Math.min(extent.rows, Math.max(o.toRow, own ? own.row + own.height - 1 : 0))]!;
    const right =
      xs[Math.min(extent.columns, Math.max(o.toColumn, own ? own.column + own.width - 1 : 0))]!;
    return {
      top: HEAD_HEIGHT + top_,
      left: HEAD_WIDTH + left_,
      width: right - left_,
      height: bottom - top_,
    };
  };
  const filled = filling && {
    ...drawn,
    ...(filling.row > drawn.toRow
      ? { toRow: filling.row }
      : filling.column > drawn.toColumn
        ? { toColumn: filling.column }
        : {}),
  };
  const marks = (withHandle: boolean) => {
    const area = box(selection);
    return (
      <div aria-hidden className="pointer-events-none">
        <div className="absolute z-2 border-2 border-sheet-accent bg-sheet-accent/8" style={area} />
        <div
          className="absolute z-2 outline-2 -outline-offset-2 outline-sheet-accent"
          style={box({ ...selection, toRow: selection.row, toColumn: selection.column })}
        />
        {filled && (
          <div
            className="absolute z-2 border-2 border-dashed border-sheet-accent"
            style={box(filled)}
          />
        )}
        {withHandle && fillTo && !editing && !selection.whole && (
          <div
            data-handle
            className="pointer-events-auto absolute z-3 size-2.5 cursor-crosshair border border-sheet bg-sheet-accent"
            style={{ top: area.top + area.height - 5, left: area.left + area.width - 5 }}
            onPointerDown={(event) => {
              drag.current = 'fill';
              gridRef.current!.setPointerCapture(event.pointerId);
            }}
          />
        )}
      </div>
    );
  };

  const columnHeads = (from: number, to: number) => {
    const items = [];
    for (let column = from; column <= to; column++) {
      const chosen = column >= drawn.column && column <= drawn.toColumn;
      const width = xs[column]! - xs[column - 1]!;
      if (width === 0) continue;
      items.push(
        <div
          key={column}
          role="columnheader"
          aria-colindex={column}
          className={cx(
            'absolute top-0 grid place-items-center border-r border-b border-line text-sm select-none',
            chosen ? 'bg-accent-soft font-semibold text-ink' : 'bg-sunken text-muted',
          )}
          style={{ left: HEAD_WIDTH + xs[column - 1]!, width, height: HEAD_HEIGHT }}
        >
          {columnName(column)}
          {resizeColumn && (
            <span
              data-handle
              aria-hidden
              className="absolute inset-y-0 right-0 w-2 cursor-col-resize touch-none"
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                setResizing({ column, width });
              }}
              onPointerMove={(event) => {
                if (resizing?.column !== column) return;
                const start = event.currentTarget.parentElement!.getBoundingClientRect().left;
                setResizing({ column, width: Math.min(800, Math.max(24, event.clientX - start)) });
              }}
              onPointerUp={() => {
                if (resizing && resizing.width !== width) resizeColumn(column, resizing.width);
                setResizing(null);
              }}
            />
          )}
        </div>,
      );
    }
    return items;
  };
  const rowHeads = (from: number, to: number) => {
    const items = [];
    for (let row = from; row <= to; row++) {
      const height = ys[row]! - ys[row - 1]!;
      if (height === 0) continue;
      const chosen = row >= drawn.row && row <= drawn.toRow;
      items.push(
        <div key={row} role="row" aria-rowindex={row}>
          <div
            role="rowheader"
            className={cx(
              'absolute left-0 grid place-items-center border-r border-b border-line text-sm tabular-nums select-none',
              chosen ? 'bg-accent-soft font-semibold text-ink' : 'bg-sunken text-muted',
            )}
            style={{ top: HEAD_HEIGHT + ys[row - 1]!, width: HEAD_WIDTH, height }}
          >
            {row}
          </div>
        </div>,
      );
    }
    return items;
  };

  const editorAt = editing && editing.sheet === sheet ? box(at(editing.row, editing.column)) : null;
  /** The text field belongs to the part that shows its cell, or a frozen part would cover it. */
  const editorIn = (onTop: boolean, onLeft: boolean) =>
    editing &&
    editorAt &&
    editing.row <= frozen.rows === onTop &&
    editing.column <= frozen.columns === onLeft && (
      <div
        className="absolute z-10"
        style={{ ...editorAt, width: undefined, minWidth: editorAt.width }}
      >
        {editor}
      </div>
    );
  useEffect(() => {
    // Adds rows and columns while scrolling towards the end.
    if (r2 >= extent.rows || c2 >= extent.columns) {
      growTo({
        rows: r2 >= extent.rows ? extent.rows + 200 : extent.rows,
        columns: c2 >= extent.columns ? extent.columns + 10 : extent.columns,
      });
    }
  }, [r2, c2, extent, growTo]);

  const layer = 'sticky col-start-1 row-start-1 overflow-hidden';
  return (
    <div
      ref={gridRef}
      role="grid"
      tabIndex={0}
      aria-label={name}
      aria-rowcount={extent.rows}
      aria-colcount={extent.columns}
      aria-multiselectable
      aria-activedescendant={activeId}
      className="relative h-full overflow-auto border border-line bg-sheet text-sheet-ink tabular-nums select-none outline-none focus-visible:outline-2 focus-visible:outline-accent"
      onScroll={(event) => {
        const { scrollTop, scrollLeft } = event.currentTarget;
        setView((v) => ({ ...v, top: scrollTop, left: scrollLeft }));
      }}
      onKeyDown={onKeyDown}
      onPointerDown={press}
      onPointerMove={move}
      onPointerUp={release}
      onPointerCancel={release}
      onMouseDown={(event) => {
        // Pressing the mouse moves the focus, which would end the formula being written.
        if (pointing && !(event.target as HTMLElement).closest('textarea')) event.preventDefault();
      }}
      onClick={(event) => {
        if ((event.nativeEvent as unknown as globalThis.PointerEvent).pointerType !== 'touch')
          return;
        const cell = position(event);
        const again =
          !pointing &&
          !cell.onColumns &&
          !cell.onRows &&
          cell.row === selection.row &&
          cell.column === selection.column;
        if (again) startEdit?.();
        else begin(event);
        drag.current = null;
      }}
      onDoubleClick={(event) => {
        const cell = position(event);
        if (!cell.onColumns && !cell.onRows && !pointing) startEdit?.();
      }}
    >
      <div
        className="grid"
        role="presentation"
        style={{ width: HEAD_WIDTH + xs[extent.columns]!, height: HEAD_HEIGHT + ys[extent.rows]! }}
      >
        <div role="rowgroup" className="relative col-start-1 row-start-1 overflow-hidden">
          <Cells {...common} {...inMain} />
          {marks(true)}
          {editorIn(false, false)}
        </div>
        <div
          role="rowgroup"
          className={cx(
            layer,
            'top-0 z-11 self-start bg-sheet',
            frozen.rows > 0 && 'border-b-2 border-control',
          )}
          style={{ height: HEAD_HEIGHT + frozen.height }}
        >
          <div role="row">{columnHeads(c1, c2)}</div>
          <Cells {...common} {...inMain} {...inTop} />
          {marks(false)}
          {editorIn(true, false)}
        </div>
        <div
          role="rowgroup"
          className={cx(
            layer,
            'left-0 z-11 justify-self-start bg-sheet',
            frozen.columns > 0 && 'border-r-2 border-control',
          )}
          style={{ width: HEAD_WIDTH + frozen.width }}
        >
          {rowHeads(r1, r2)}
          <Cells {...common} {...inMain} {...inLeft} />
          {marks(false)}
          {editorIn(false, true)}
        </div>
        <div
          role="rowgroup"
          className={cx(layer, 'top-0 left-0 z-12 self-start justify-self-start bg-sunken')}
          style={{ width: HEAD_WIDTH + frozen.width, height: HEAD_HEIGHT + frozen.height }}
        >
          <div role="row">
            <div
              role="columnheader"
              className="absolute top-0 left-0 border-r border-b border-line"
              style={{ width: HEAD_WIDTH, height: HEAD_HEIGHT }}
            >
              <span className="sr-only">Select all</span>
            </div>
            {columnHeads(1, frozen.columns)}
          </div>
          {rowHeads(1, frozen.rows)}
          <Cells {...common} {...inTop} {...inLeft} />
          {marks(false)}
          {editorIn(true, true)}
        </div>
      </div>
      {resizing && (
        <div
          aria-hidden
          className="pointer-events-none absolute z-20 w-0.5 bg-sheet-accent"
          style={{
            left: HEAD_WIDTH + xs[resizing.column - 1]! + resizing.width,
            top: 0,
            height: HEAD_HEIGHT + ys[extent.rows]!,
          }}
        />
      )}
    </div>
  );
}
