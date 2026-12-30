import {
  MAX_WORKBOOK_BYTES,
  RECORD_TABLES,
  type RecordTable,
  type RecordTableKey,
  type Workbook,
  type WorkbookFile,
  type WorkbookVersion,
} from '@finora/shared';
import type { ClipboardData as SheetClipboard, Model } from '@ironcalc/wasm-xlsx';
import { quoteName } from '@ironcalc/wasm-xlsx';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, DatabaseZap, EllipsisVertical, Plus } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { Link, useNavigate, useParams } from 'react-router';
import { useToast } from '../components/toast';
import {
  Button,
  buttonClass,
  ConfirmDialog,
  Drawer,
  EmptyState,
  LoadError,
  Loading,
  Notice,
  TextField,
} from '../components/ui';
import { api, ApiError } from '../lib/api';
import {
  areaOf,
  contentOf,
  fillRecords,
  LAST_COLUMN,
  LAST_ROW,
  loadEngine,
  openXlsx,
  pasteText,
  sheetNames,
  usedSize,
} from '../lib/engine';
import { download, fileName, XLSX } from '../lib/files';
import { useRefreshRecords, useWorkspace, workbooksQuery } from '../lib/records';
import {
  cellInput,
  engineLocale,
  fromBase64,
  FUNCTIONS,
  ordered,
  rangeName,
  recordKey,
  suggest,
  toBase64,
  toCsv,
  wantsReference,
  type Range,
} from '../lib/sheet';
import { cx } from '../lib/util';
import { CELL, SheetGrid, type Editing, type Extent } from './sheet-grid';
import { ActionMenu, Toolbar, type MenuItem } from './sheet-toolbar';

const FIRST: Range = { row: 1, column: 1, toRow: 1, toColumn: 1 };
const labels: Record<RecordTableKey, string> = {
  accounts: 'Accounts',
  transactions: 'Transactions',
  investments: 'Investments',
  assets: 'Assets',
  loans: 'Loans',
  invoices: 'Invoices',
};

type SaveState = 'saved' | 'waiting' | 'saving' | 'failed' | 'conflict';
const saveText: Record<SaveState, string> = {
  saved: 'All changes saved',
  waiting: 'Saving…',
  saving: 'Saving…',
  failed: 'Not saved',
  conflict: 'Not saved',
};

/** Saves in the background, one request at a time, a moment after the last change. */
function useAutosave(path: string, start: { version: number; name: string }) {
  const [state, setState] = useState<SaveState>('saved');
  const [problem, setProblem] = useState('');
  const work = useRef({
    version: start.version,
    content: null as null | (() => Uint8Array),
    name: null as string | null,
    running: null as Promise<boolean> | null,
    timer: 0,
    stopped: false,
  });

  const flush = useCallback(async (): Promise<boolean> => {
    const w = work.current;
    window.clearTimeout(w.timer);
    while (w.running) await w.running;
    const send = async () => {
      const { content, name } = w;
      w.content = null;
      w.name = null;
      setState('saving');
      try {
        const bytes = content?.();
        if (bytes && bytes.length > MAX_WORKBOOK_BYTES) {
          throw new Error('This workbook is larger than 5 MB. Remove something to save it.');
        }
        const saved = await api<Workbook>(path, {
          method: 'PATCH',
          body: {
            version: w.version,
            ...(name !== null && { name }),
            ...(bytes && { content: toBase64(bytes) }),
          },
        });
        w.version = saved.version;
        return true;
      } catch (error) {
        // What was not saved waits for the next attempt, unless something newer replaced it.
        w.content ??= content;
        w.name ??= name;
        w.stopped =
          error instanceof ApiError && (error.status === 404 || error.code === 'VERSION_CONFLICT');
        setProblem((error as Error).message);
        setState(w.stopped ? 'conflict' : 'failed');
        return false;
      }
    };
    // Changes made while a request was on its way go out in the next one.
    while (!w.stopped && (w.content || w.name !== null)) {
      const request = send();
      w.running = request;
      const done = await request;
      w.running = null;
      if (!done) return false;
    }
    if (w.stopped) return false;
    setProblem('');
    setState('saved');
    return true;
  }, [path]);

  const later = useCallback(
    (change: { content?: () => Uint8Array; name?: string }) => {
      const w = work.current;
      if (change.content) w.content = change.content;
      if (change.name !== undefined) w.name = change.name;
      if (w.stopped) return;
      setState('waiting');
      window.clearTimeout(w.timer);
      w.timer = window.setTimeout(() => void flush(), 1500);
    },
    [flush],
  );

  const unsaved = state !== 'saved';
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
  // Leaving the page inside Finora saves what is left.
  const toast = useToast();
  useEffect(
    () => () => {
      const { stopped } = work.current;
      void flush().then((done) => {
        if (!done && !stopped) toast('Your last changes to the workbook were not saved.', 'error');
      });
    },
    [flush, toast],
  );
  return { state, problem, later, flush, version: () => work.current.version };
}

function SaveVersion({
  save,
  close,
}: {
  save: (name: string) => Promise<void>;
  close: () => void;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="space-y-5"
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        if (!name.trim()) return setError('Enter a name');
        setBusy(true);
        try {
          await save(name.trim());
          close();
        } catch (problem) {
          setError((problem as Error).message);
          setBusy(false);
        }
      }}
    >
      <TextField
        label="Name of this version"
        hint="Such as “Before the new budget”."
        maxLength={80}
        autoComplete="off"
        value={name}
        error={error}
        onChange={(event) => setName(event.target.value)}
      />
      <Button type="submit" busy={busy} className="min-h-13 w-full">
        Save version
      </Button>
    </form>
  );
}

function Versions({
  path,
  canWrite,
  save,
  restore,
}: {
  path: string;
  canWrite: boolean;
  save: (name: string) => Promise<void>;
  restore: (versionId: string) => Promise<void>;
}) {
  const { settings } = useWorkspace();
  const toast = useToast();
  const [naming, setNaming] = useState(false);
  const query = useQuery({
    queryKey: ['workbook-versions', path],
    queryFn: () => api<WorkbookVersion[]>(`${path}/versions`),
    gcTime: 0,
  });
  const when = new Intl.DateTimeFormat(settings.locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: settings.timezone,
  });
  return (
    <>
      <p className="mb-5 text-muted">
        While you work, Finora keeps a copy every ten minutes, and the last 50 of them. Versions you
        name are kept until you delete the workbook.
      </p>
      {canWrite &&
        (naming ? (
          <SaveVersion
            save={save}
            close={() => {
              setNaming(false);
              void query.refetch();
            }}
          />
        ) : (
          <Button onClick={() => setNaming(true)}>Save a version now</Button>
        ))}
      <div className="mt-8">
        {query.isPending ? (
          <Loading />
        ) : query.isError ? (
          <LoadError error={query.error} retry={query.refetch} />
        ) : query.data.length === 0 ? (
          <p className="text-muted">No earlier versions yet.</p>
        ) : (
          <ul className="rows">
            {query.data.map((version) => {
              const time = when.format(new Date(version.savedAt));
              return (
                <li
                  key={version.id}
                  className="flex min-h-16 items-center justify-between gap-4 py-2"
                >
                  <span className="min-w-0 break-words">
                    <span className={cx('block', version.name && 'font-semibold')}>
                      {version.name ?? time}
                    </span>
                    <span className="block text-sm text-muted">
                      {[version.name && time, version.savedBy].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  {canWrite && (
                    <ConfirmDialog
                      trigger={
                        <Button variant="secondary" aria-label={`Restore ${version.name ?? time}`}>
                          Restore
                        </Button>
                      }
                      title="Go back to this version?"
                      description="The workbook as it is now is kept as a version first."
                      action="Restore"
                      onConfirm={() =>
                        restore(version.id).catch((error: Error) => toast(error.message, 'error'))
                      }
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}

function SheetTab({
  name,
  active,
  open,
  rename,
  items,
}: {
  name: string;
  active: boolean;
  open: () => void;
  /** Left out for sheets with records, whose name says what they are. */
  rename?: (name: string) => boolean;
  items: MenuItem[] | null;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const finish = () => {
    if (draft !== null && (draft.trim() === name || !draft.trim() || rename?.(draft.trim())))
      setDraft(null);
  };
  if (draft !== null) {
    return (
      <input
        aria-label="Sheet name"
        autoFocus
        maxLength={31}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={finish}
        onKeyDown={(event) => {
          if (event.key === 'Enter') finish();
          if (event.key === 'Escape') setDraft(null);
        }}
        className="h-9 w-40 shrink-0 rounded-full border border-accent bg-surface px-4"
      />
    );
  }
  return (
    <div
      className={cx(
        'flex shrink-0 items-center rounded-full transition-colors',
        active ? 'bg-accent-soft' : 'bg-transparent',
      )}
    >
      <button
        type="button"
        aria-pressed={active}
        // Keeps the focus in a formula, so a sheet can be opened to pick cells from it.
        onMouseDown={(event) => event.preventDefault()}
        onClick={open}
        className={cx(
          'h-9 pl-4 text-sm whitespace-nowrap',
          active && items
            ? 'pr-1 font-semibold'
            : active
              ? 'pr-4 font-semibold'
              : 'pr-4 text-muted',
        )}
      >
        {name}
      </button>
      {active && items && (
        <ActionMenu
          side="top"
          trigger={
            <button
              type="button"
              aria-label={`Options for ${name}`}
              className="grid h-9 w-9 place-items-center rounded-full"
            >
              <ChevronDown size={16} aria-hidden />
            </button>
          }
          items={[...(rename ? [{ label: 'Rename', run: () => setDraft(name) }] : []), ...items]}
        />
      )}
    </div>
  );
}

function Editor({ file, reload }: { file: WorkbookFile; reload: () => void }) {
  const { workspace, isBusiness, settings, base, canWrite } = useWorkspace();
  const { locale, timezone } = settings;
  const engine = engineLocale(locale);
  const path = `${base}/workbooks/${file.id}`;
  const toast = useToast();
  const navigate = useNavigate();
  const refreshLists = useRefreshRecords();
  const [model, setModel] = useState<Model>(() =>
    openXlsx(fromBase64(file.content), engine, timezone),
  );
  const [name, setName] = useState(file.name);
  const [revision, setRevision] = useState(0);
  const [layout, setLayout] = useState(0);
  const [sheet, setSheet] = useState(0);
  const [selection, setSelection] = useState<Range>(FIRST);
  const [editing, setEditing] = useState<Editing | null>(null);
  /** Where a reference chosen with the mouse sits in the formula, so dragging replaces it. */
  const [picked, setPicked] = useState<{ start: number; end: number } | null>(null);
  const [caret, setCaret] = useState(0);
  const [recordState, setRecordState] = useState<{
    time?: Date;
    problem?: string;
    busy?: boolean;
    cut?: string[];
  }>({});
  /** What the options menu opened. */
  const [panel, setPanel] = useState<'versions' | 'delete' | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLTextAreaElement>(null);
  const inCell = useRef<HTMLTextAreaElement>(null);
  const copied = useRef<{
    text: string;
    data: SheetClipboard;
    sheet: number;
    range: [number, number, number, number];
    cut: boolean;
  } | null>(null);
  const save = useAutosave(path, file);
  const lastName = useRef(file.name);
  const names = sheetNames(model);
  const sheetName = names[sheet] ?? '';
  const locked = recordKey(sheetName) !== undefined;
  const editable = canWrite && !locked;
  const modelRef = useRef(model);
  modelRef.current = model;

  const sizeOf = (m: Model, index: number): Extent => {
    const used = usedSize(m, index);
    return {
      rows: Math.min(LAST_ROW, Math.max(200, used.rows + 50)),
      columns: Math.min(LAST_COLUMN, Math.max(26, used.columns + 5)),
    };
  };
  const [extent, setExtent] = useState<Extent>(() => sizeOf(model, 0));
  const growTo = useCallback(
    (next: Extent) =>
      setExtent((now) => {
        const grown = {
          rows: Math.min(LAST_ROW, Math.max(now.rows, next.rows)),
          columns: Math.min(LAST_COLUMN, Math.max(now.columns, next.columns)),
        };
        return grown.rows === now.rows && grown.columns === now.columns ? now : grown;
      }),
    [],
  );

  /** Runs a change of the workbook, shows its result and saves it. */
  const change = (work: (m: Model) => void, options: { sizes?: boolean } = {}) => {
    if (!canWrite) return false;
    try {
      work(model);
    } catch (error) {
      toast((error as Error).message, 'error');
      return false;
    } finally {
      setRevision((n) => n + 1);
      if (options.sizes) setLayout((n) => n + 1);
    }
    save.later({ content: () => modelRef.current.toXlsx() });
    return true;
  };
  const refuse = () =>
    toast(
      locked
        ? 'These cells show your Finora records. Change them in Finora, or use them in another sheet.'
        : 'You can look at this workbook, but not change it.',
      'error',
    );

  const openSheet = (index: number, keepEditing = false) => {
    if (!keepEditing) setEditing(null);
    setSheet(index);
    setSelection(FIRST);
    setPicked(null);
    setExtent(sizeOf(modelRef.current, index));
  };

  /* Records */
  const present = names.map(recordKey).filter((key) => key !== undefined);
  const loadRecords = async (keys: RecordTableKey[], added?: RecordTableKey) => {
    if (keys.length === 0) return;
    setRecordState((state) => ({ ...state, busy: true }));
    try {
      const tables = await api<RecordTable[]>(`${base}/workbooks/records?tables=${keys.join(',')}`);
      const next = fillRecords(modelRef.current, tables, engine);
      modelRef.current = next;
      setModel(next);
      setRevision((n) => n + 1);
      setLayout((n) => n + 1);
      const cut = tables.filter((t) => t.truncated).map((t) => labels[t.key]);
      setRecordState({ time: new Date(), cut });
      if (added) {
        openSheet(sheetNames(next).findIndex((n) => recordKey(n) === added));
        save.later({ content: () => modelRef.current.toXlsx() });
        toast(`${labels[added]} added`);
      }
    } catch (error) {
      setRecordState((state) => ({ ...state, busy: false, problem: (error as Error).message }));
    }
  };
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void loadRecords(present);
  });
  const addRecords: MenuItem[] = RECORD_TABLES.filter(
    (key) => key !== 'invoices' || isBusiness,
  ).map((key) => ({
    label: labels[key],
    disabled: present.includes(key),
    run: () => void loadRecords([...present, key], key),
  }));

  /* Editing */
  const formula = editing?.text.startsWith('=') ?? false;
  const before = editing?.text.slice(0, picked ? picked.start : caret) ?? '';
  const pointing = formula && (picked !== null || wantsReference(before));
  const hint = editing && !picked ? suggest(editing.text.slice(0, caret)) : null;

  const startEdit = (text?: string) => {
    if (!editable) return refuse();
    const { row, column } = selection;
    const content = text ?? contentOf(model, sheet, row, column);
    // At once, so that the key being pressed already goes into the text field.
    flushSync(() => {
      setSelection({ row, column, toRow: row, toColumn: column });
      setEditing({ sheet, row, column, text: content });
      setCaret(content.length);
      setPicked(null);
    });
    inCell.current?.focus();
    inCell.current?.setSelectionRange(content.length, content.length);
  };
  const step = (from: Range, down: number, right: number): Range => {
    const m = model
      .getMergedCells(sheet)
      .find(
        (one) =>
          from.row >= one.row &&
          from.row < one.row + one.height &&
          from.column >= one.column &&
          from.column < one.column + one.width,
      );
    let row = down > 0 && m ? m.row + m.height : from.row + down;
    let column = right > 0 && m ? m.column + m.width : from.column + right;
    row = Math.min(LAST_ROW, Math.max(1, row));
    column = Math.min(LAST_COLUMN, Math.max(1, column));
    const target = model
      .getMergedCells(sheet)
      .find(
        (one) =>
          row >= one.row &&
          row < one.row + one.height &&
          column >= one.column &&
          column < one.column + one.width,
      );
    if (target) [row, column] = [target.row, target.column];
    return { row, column, toRow: row, toColumn: column };
  };
  const go = (next: Range) => {
    growTo({ rows: next.whole ? 0 : next.toRow + 20, columns: next.whole ? 0 : next.toColumn + 3 });
    setSelection(next);
  };
  const commit = (down = 0, right = 0, focus = true) => {
    if (!editing) return;
    const { sheet: home, row, column, text } = editing;
    const old = contentOf(model, home, row, column);
    if (text !== old && !change((m) => m.setUserInput(home, row, column, cellInput(text, locale))))
      return;
    setEditing(null);
    setPicked(null);
    if (home !== sheet) {
      setSheet(home);
      setExtent(sizeOf(model, home));
    }
    const here = { row, column, toRow: row, toColumn: column };
    go(down || right ? step(here, down, right) : here);
    if (focus) grid.current?.focus({ preventScroll: true });
  };
  const cancel = () => {
    if (!editing) return;
    const { sheet: home, row, column } = editing;
    if (home !== sheet) openSheet(home);
    setEditing(null);
    setPicked(null);
    setSelection({ row, column, toRow: row, toColumn: column });
    grid.current?.focus({ preventScroll: true });
  };
  const setText = (text: string, at: number) => {
    setEditing((now) => now && { ...now, text });
    setCaret(at);
  };
  /** Puts text into the formula, in place of `from` to `to`, with the caret after it. */
  const insert = (text: string, from: number, to: number) => {
    const next = editing!.text.slice(0, from) + text + editing!.text.slice(to);
    const field = document.activeElement === inCell.current ? inCell.current : bar.current;
    flushSync(() => setText(next, from + text.length));
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(from + text.length, from + text.length);
  };
  const accept = () => {
    if (!hint) return false;
    insert(`${hint.matches[0]!}(`, caret - hint.typed.length, caret);
    return true;
  };
  const select = (range: Range, source: 'start' | 'extend') => {
    if (!editing) return go(range);
    if (pointing) {
      const at = picked ?? { start: caret, end: caret };
      const prefix = editing.sheet === sheet ? '' : `${quoteName(sheetName)}!`;
      const text = prefix + rangeName(range);
      insert(text, at.start, at.end);
      setPicked({ start: at.start, end: at.start + text.length });
      setSelection(range);
      return;
    }
    if (source === 'extend') return;
    commit();
    if (editing.sheet === sheet) go(range);
  };
  const field = (kind: 'bar' | 'cell') => ({
    value: editing?.text ?? contentOf(model, sheet, selection.row, selection.column),
    spellCheck: false,
    autoComplete: 'off',
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
      setPicked(null);
      setText(event.target.value, event.target.selectionStart);
    },
    onSelect: (event: React.SyntheticEvent<HTMLTextAreaElement>) => {
      const at = event.currentTarget.selectionStart;
      if (at !== caret) {
        setCaret(at);
        if (picked && at !== picked.end) setPicked(null);
      }
    },
    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
      event.stopPropagation();
      if (!editing || event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
      } else if (event.key === 'Enter' && event.altKey) {
        event.preventDefault();
        const { selectionStart, selectionEnd } = event.currentTarget;
        insert('\n', selectionStart, selectionEnd);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        commit(event.shiftKey ? -1 : 1, 0);
      } else if (event.key === 'Tab') {
        event.preventDefault();
        if (!event.shiftKey && accept()) return;
        commit(0, event.shiftKey ? -1 : 1);
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        commit();
      }
    },
    onBlur: () => {
      // Moving between the two fields, or picking cells, goes on with the same text.
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now === bar.current || now === inCell.current || !document.hasFocus()) return;
        if (now === document.body && kind === 'cell') return;
        blurred.current();
      });
    },
  });
  const blurred = useRef(() => {});
  blurred.current = () => {
    if (editing) commit(0, 0, false);
  };

  /* Keyboard in the grid */
  const chosen = ordered(selection);
  /** Only cells that exist on screen: working through a million empty ones would take very long. */
  const within = (): Range => ({
    ...chosen,
    toRow: Math.min(chosen.toRow, extent.rows),
    toColumn: Math.min(chosen.toColumn, extent.columns),
  });
  const clear = () => {
    if (!editable) return refuse();
    const r = within();
    change((m) => m.rangeClearContents(sheet, r.row, r.column, r.toRow, r.toColumn));
  };
  const style = (stylePath: string, value: string) => {
    // A whole column keeps its style for rows that are added later.
    const r =
      selection.whole === 'columns'
        ? { ...chosen, toRow: LAST_ROW }
        : selection.whole === 'rows'
          ? { ...chosen, toColumn: LAST_COLUMN }
          : within();
    change((m) => m.updateRangeStyle(areaOf(sheet, r), stylePath, value), { sizes: true });
  };
  const travel = (kind: 'undo' | 'redo') => {
    if (!canWrite || !(kind === 'undo' ? model.canUndo() : model.canRedo())) return;
    change((m) => m[kind](), { sizes: true });
    // The change may have taken a sheet away.
    if (sheet >= sheetNames(model).length) openSheet(0);
  };
  const edge = (from: number, by: 1 | -1, last: number, filled: (n: number) => boolean) => {
    let n = from + by;
    if (n < 1) return 1;
    // From the edge of a block to the next one, or to the end of this one.
    const inside = filled(from) && filled(n);
    while (n + by >= 1 && n + by <= last && (inside ? filled(n + by) : !filled(n))) n += by;
    return Math.min(last, Math.max(1, n));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== grid.current || event.nativeEvent.isComposing) return;
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const page = Math.max(1, Math.floor((grid.current?.clientHeight ?? 500) / 25) - 2);
    const end = { ...selection, row: selection.toRow, column: selection.toColumn };
    const from = event.shiftKey ? end : selection;
    const moveTo = (next: Range) => {
      event.preventDefault();
      go(
        event.shiftKey
          ? { ...selection, whole: undefined, toRow: next.row, toColumn: next.column }
          : next,
      );
    };
    const jump = (row: number, column: number) =>
      moveTo({ row, column, toRow: row, toColumn: column });
    const isFull = (row: number, column: number) => contentOf(model, sheet, row, column) !== '';
    const arrows: Record<string, [1 | -1 | 0, 1 | -1 | 0]> = {
      ArrowDown: [1, 0],
      ArrowUp: [-1, 0],
      ArrowRight: [0, 1],
      ArrowLeft: [0, -1],
    };
    const arrow = arrows[key];
    if (arrow) {
      const [down, right] = arrow;
      if (!ctrl) return moveTo(step(from, down, right));
      return down
        ? jump(
            edge(from.row, down, extent.rows, (n) => isFull(n, from.column)),
            from.column,
          )
        : jump(
            from.row,
            edge(from.column, right as 1 | -1, extent.columns, (n) => isFull(from.row, n)),
          );
    }
    if (key === 'PageDown') return moveTo(step(from, page, 0));
    if (key === 'PageUp') return moveTo(step(from, -page, 0));
    if (key === 'Home') return jump(ctrl ? 1 : from.row, 1);
    if (key === 'End') {
      const used = usedSize(model, sheet);
      return jump(ctrl ? Math.max(1, used.rows) : from.row, Math.max(1, used.columns));
    }
    if (ctrl && !event.altKey) {
      const shortcuts: Record<string, () => void> = {
        z: () => travel(event.shiftKey ? 'redo' : 'undo'),
        y: () => travel('redo'),
        b: () =>
          style(
            'font.b',
            String(!model.getCellStyle(sheet, selection.row, selection.column).style.font.b),
          ),
        i: () =>
          style(
            'font.i',
            String(!model.getCellStyle(sheet, selection.row, selection.column).style.font.i),
          ),
        s: () => void save.flush(),
        a: () => {
          const used = usedSize(model, sheet);
          setSelection({
            row: 1,
            column: 1,
            toRow: Math.max(1, used.rows),
            toColumn: Math.max(1, used.columns),
          });
        },
        d: () => {
          if (!editable) return refuse();
          if (chosen.toRow > chosen.row)
            change((m) =>
              m.autoFillRows(areaOf(sheet, { ...within(), toRow: chosen.row }), within().toRow),
            );
        },
      };
      const run = shortcuts[key];
      if (run) {
        event.preventDefault();
        run();
      }
      return;
    }
    if (key === 'Delete' || key === 'Backspace') {
      event.preventDefault();
      clear();
    } else if (key === 'Enter' || key === 'F2') {
      event.preventDefault();
      startEdit();
    } else if (event.key.length === 1 || event.key === 'Dead') {
      // The key itself is typed into the field that opens, so accents and other input methods work.
      if (editable) startEdit('');
      else refuse();
    }
  };

  const copy = (event: ClipboardEvent, cut: boolean) => {
    if (document.activeElement !== grid.current || !event.clipboardData) return;
    event.preventDefault();
    if (cut && !editable) return refuse();
    const r = within();
    model.setSelectedSheet(sheet);
    model.setSelectedCell(r.row, r.column);
    model.setSelectedRange(r.row, r.column, r.toRow, r.toColumn);
    const { csv, data, range } = model.copyToClipboard();
    copied.current = { text: csv, data, sheet, range, cut };
    event.clipboardData.setData('text/plain', csv);
  };
  const paste = (event: ClipboardEvent) => {
    if (document.activeElement !== grid.current || !event.clipboardData) return;
    event.preventDefault();
    if (!editable) return refuse();
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    const own = copied.current;
    // Other programs may change line ends on the way.
    const same = own && own.text.replace(/\r/g, '').trimEnd() === text.replace(/\r/g, '').trimEnd();
    const { row, column } = chosen;
    const done = change(
      (m) => {
        if (same) {
          m.setSelectedSheet(sheet);
          m.setSelectedCell(row, column);
          const r = within();
          m.setSelectedRange(row, column, r.toRow, r.toColumn);
          m.pasteFromClipboard(own.sheet, own.range, own.data, own.cut);
        } else pasteText(m, sheet, chosen, text, locale);
      },
      { sizes: true },
    );
    if (done && own?.cut) copied.current = null;
    if (done)
      setExtent((now) => ({
        ...now,
        ...((next) => ({
          rows: Math.max(now.rows, next.rows),
          columns: Math.max(now.columns, next.columns),
        }))(sizeOf(model, sheet)),
      }));
  };

  // The browser sends these to wherever text was last selected, not to the grid that has the focus.
  const clipboard = useRef({ copy, paste });
  useEffect(() => {
    clipboard.current = { copy, paste };
  });
  useEffect(() => {
    const onCopy = (event: ClipboardEvent) => clipboard.current.copy(event, false);
    const onCut = (event: ClipboardEvent) => clipboard.current.copy(event, true);
    const onPaste = (event: ClipboardEvent) => clipboard.current.paste(event);
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCut);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCut);
      document.removeEventListener('paste', onPaste);
    };
  }, []);

  /* Menus */
  const rows = chosen.toRow - chosen.row + 1;
  const columns = chosen.toColumn - chosen.column + 1;
  const many = (n: number, word: string) => (n === 1 ? word : `${n} ${word}s`);
  const wholeRows = selection.whole === 'rows';
  const wholeColumns = selection.whole === 'columns';
  const isMerged = model
    .getMergedCells(sheet)
    .some((m) => m.row === chosen.row && m.column === chosen.column);
  const frozenRows = model.getFrozenRowsCount(sheet);
  const frozenColumns = model.getFrozenColumnsCount(sheet);
  const resize = (work: (m: Model) => void) => change(work, { sizes: true });
  const cellMenu: MenuItem[] = [
    {
      label: `Insert ${many(rows, 'row')} above`,
      disabled: wholeColumns,
      run: () => resize((m) => m.insertRows(sheet, chosen.row, rows)),
    },
    {
      label: `Insert ${many(rows, 'row')} below`,
      disabled: wholeColumns,
      run: () => resize((m) => m.insertRows(sheet, chosen.toRow + 1, rows)),
    },
    {
      label: `Insert ${many(columns, 'column')} to the left`,
      disabled: wholeRows,
      run: () => resize((m) => m.insertColumns(sheet, chosen.column, columns)),
    },
    {
      label: `Insert ${many(columns, 'column')} to the right`,
      disabled: wholeRows,
      run: () => resize((m) => m.insertColumns(sheet, chosen.toColumn + 1, columns)),
    },
    {
      label: `Delete ${many(rows, 'row')}`,
      first: true,
      disabled: wholeColumns,
      run: () => resize((m) => m.deleteRows(sheet, chosen.row, rows)),
    },
    {
      label: `Delete ${many(columns, 'column')}`,
      disabled: wholeRows,
      run: () => resize((m) => m.deleteColumns(sheet, chosen.column, columns)),
    },
    {
      label: 'Widen columns',
      first: true,
      disabled: wholeRows,
      run: () =>
        resize((m) =>
          m.setColumnsWidth(
            sheet,
            chosen.column,
            chosen.toColumn,
            Math.min(800, m.getColumnWidth(sheet, chosen.column) + 40),
          ),
        ),
    },
    {
      label: 'Narrow columns',
      disabled: wholeRows,
      run: () =>
        resize((m) =>
          m.setColumnsWidth(
            sheet,
            chosen.column,
            chosen.toColumn,
            Math.max(30, m.getColumnWidth(sheet, chosen.column) - 40),
          ),
        ),
    },
    frozenRows > 0
      ? {
          label: 'Unfreeze rows',
          first: true,
          run: () => resize((m) => m.setFrozenRowsCount(sheet, 0)),
        }
      : {
          label: `Freeze rows up to ${chosen.toRow}`,
          first: true,
          disabled: wholeColumns || chosen.toRow > 20,
          run: () => resize((m) => m.setFrozenRowsCount(sheet, chosen.toRow)),
        },
    frozenColumns > 0
      ? { label: 'Unfreeze columns', run: () => resize((m) => m.setFrozenColumnsCount(sheet, 0)) }
      : {
          label: `Freeze columns up to ${rangeName({ ...chosen, column: chosen.toColumn, whole: 'columns' }).split(':')[0]}`,
          disabled: wholeRows || chosen.toColumn > 6,
          run: () => resize((m) => m.setFrozenColumnsCount(sheet, chosen.toColumn)),
        },
    isMerged
      ? {
          label: 'Split cells',
          first: true,
          run: () => resize((m) => m.unmergeCells(areaOf(sheet, chosen))),
        }
      : {
          label: 'Merge cells',
          first: true,
          disabled: Boolean(selection.whole) || rows * columns === 1,
          run: () => resize((m) => m.mergeCells(areaOf(sheet, chosen))),
        },
    {
      label: 'Clear formatting',
      run: () => {
        const r = within();
        resize((m) => m.rangeClearFormatting(sheet, r.row, r.column, r.toRow, r.toColumn));
      },
    },
  ];
  const tabMenu = (index: number): MenuItem[] => [
    {
      label: 'Duplicate',
      run: () => {
        if (resize((m) => m.duplicateSheet(index))) openSheet(index + 1);
      },
    },
    {
      label: 'Move left',
      disabled: index === 0,
      run: () => {
        if (resize((m) => m.moveSheet(index, index - 1))) openSheet(index - 1);
      },
    },
    {
      label: 'Move right',
      disabled: index === names.length - 1,
      run: () => {
        if (resize((m) => m.moveSheet(index, index + 1))) openSheet(index + 1);
      },
    },
    {
      label: 'Delete sheet',
      first: true,
      disabled: names.length === 1,
      run: () => {
        if (resize((m) => m.deleteSheet(index))) {
          openSheet(Math.max(0, index - 1));
          toast('Sheet deleted. Undo brings it back.');
        }
      },
    },
  ];
  const exportCsv = () => {
    const used = usedSize(model, sheet);
    const cells = Array.from({ length: used.rows }, (_, r) =>
      Array.from({ length: used.columns }, (_, c) => {
        const text = model.getFormattedCellValue(sheet, r + 1, c + 1);
        return {
          text,
          isText: text !== '' && model.getCellType(sheet, r + 1, c + 1) === CELL.text,
        };
      }),
    );
    download(`${fileName(name)} - ${fileName(sheetName)}.csv`, 'text/csv', toCsv(cells));
  };
  const exportExcel = () =>
    download(`${fileName(name)}.xlsx`, XLSX, model.toXlsx() as Uint8Array<ArrayBuffer>);
  const saveVersion = async (versionName: string) => {
    if (!(await save.flush())) throw new Error('Your last changes are not saved yet. Try again.');
    await api(`${path}/versions`, {
      method: 'POST',
      body: { name: versionName },
      idempotencyKey: crypto.randomUUID(),
    });
    toast('Version saved');
  };
  const restore = async (versionId: string) => {
    if (!(await save.flush())) throw new Error('Your last changes are not saved yet. Try again.');
    await api(`${path}/restore`, { method: 'POST', body: { versionId, version: save.version() } });
    toast('Version restored');
    reload();
  };
  const remove = async () => {
    try {
      await save.flush();
      await api(`${path}?version=${save.version()}`, { method: 'DELETE' });
      await refreshLists();
      toast('Workbook deleted');
      navigate('/workbooks');
    } catch (error) {
      toast((error as Error).message, 'error');
    }
  };

  const time = (date: Date) =>
    new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: timezone }).format(date);
  const fieldClass = 'block w-full resize-none bg-sheet px-1.5 py-1 text-sheet-ink outline-none';
  const shown = editing
    ? { row: editing.row, column: editing.column, toRow: editing.row, toColumn: editing.column }
    : selection;

  return (
    <div className="flex h-dvh flex-col bg-canvas pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <title>{`${name} · Finora`}</title>
      <div className="sheet-head flex h-14 shrink-0 items-center gap-1 px-2">
        <Link to="/workbooks" aria-label="All spreadsheets" className="icon-button text-ink">
          <ArrowLeft size={22} aria-hidden />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="text-base">
            {canWrite ? (
              <input
                aria-label="Workbook name"
                value={name}
                maxLength={80}
                onChange={(event) => setName(event.target.value)}
                onBlur={() => {
                  const next = name.trim() || file.name;
                  setName(next);
                  if (next !== lastName.current) {
                    lastName.current = next;
                    save.later({ name: next });
                  }
                }}
                onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
                className="block w-full truncate rounded-md bg-transparent px-1 focus:bg-surface"
              />
            ) : (
              <span className="block truncate px-1">{name}</span>
            )}
          </h1>
          <p
            role="status"
            className={cx(
              'truncate px-1 text-xs',
              save.state === 'failed' || save.state === 'conflict'
                ? 'font-semibold text-danger'
                : 'text-muted',
            )}
          >
            {canWrite ? saveText[save.state] : 'View only'}
          </p>
        </div>
        {canWrite && (
          <ActionMenu
            trigger={
              <button
                type="button"
                aria-label="Add records"
                disabled={recordState.busy}
                className="icon-button text-ink"
              >
                <DatabaseZap size={20} strokeWidth={1.75} aria-hidden />
              </button>
            }
            items={addRecords}
          />
        )}
        <ActionMenu
          trigger={
            <button type="button" aria-label="Workbook options" className="icon-button text-ink">
              <EllipsisVertical size={20} aria-hidden />
            </button>
          }
          items={[
            { label: 'Download as Excel (.xlsx)', run: exportExcel },
            { label: 'Download this sheet as CSV', run: exportCsv },
            { label: 'Versions', first: true, run: () => setPanel('versions') },
            ...(canWrite
              ? [{ label: 'Delete workbook', first: true, run: () => setPanel('delete') }]
              : []),
          ]}
        />
        <Drawer
          title="Versions"
          open={panel === 'versions'}
          onOpenChange={(open) => setPanel(open ? 'versions' : null)}
        >
          {(close) => (
            <Versions
              path={path}
              canWrite={canWrite}
              save={saveVersion}
              restore={async (id) => {
                await restore(id);
                close();
              }}
            />
          )}
        </Drawer>
        <ConfirmDialog
          open={panel === 'delete'}
          onOpenChange={(open) => setPanel(open ? 'delete' : null)}
          title={`Delete ${name}?`}
          description="The workbook and its versions disappear. Your Finora records stay as they are."
          action="Delete"
          onConfirm={() => void remove()}
        />
      </div>
      {save.state === 'conflict' && (
        <div className="shrink-0 px-3 pb-3">
          <Notice kind="error">
            Someone else changed this workbook, or it was deleted. Your last changes are only on
            this screen.{' '}
            <button type="button" className="text-link" onClick={exportExcel}>
              Download your copy
            </button>
            , then{' '}
            <button type="button" className="text-link" onClick={reload}>
              open the latest one
            </button>
            .
          </Notice>
        </div>
      )}
      {save.state === 'failed' && (
        <div className="shrink-0 px-3 pb-3">
          <Notice kind="error">
            {save.problem}{' '}
            <button type="button" className="text-link" onClick={() => void save.flush()}>
              Save again
            </button>
          </Notice>
        </div>
      )}
      <div className="relative flex shrink-0 items-stretch border-y border-line bg-surface">
        <span className="grid min-w-14 place-items-center border-r border-line px-2 text-[0.8125rem] font-semibold text-muted tabular-nums">
          {rangeName(shown)}
        </span>
        <textarea
          ref={bar}
          rows={1}
          aria-label="Cell content"
          readOnly={!editing && !editable}
          className={
            'block min-h-11 w-full resize-none bg-surface px-3 py-2.5 text-ink outline-none focus:bg-canvas'
          }
          {...field('bar')}
          onFocus={(event) => {
            if (editing || !editable) return;
            const { row, column } = selection;
            const text = contentOf(model, sheet, row, column);
            setEditing({ sheet, row, column, text });
            setCaret(event.currentTarget.selectionStart);
          }}
        />
        {hint && (
          <div
            role="status"
            className="absolute inset-x-3 top-full z-20 mt-2 rounded-2xl border border-line bg-surface p-3 text-sm shadow-float"
          >
            <p>
              <span className="font-semibold">{hint.matches[0]}</span>({FUNCTIONS[hint.matches[0]!]}
              )
            </p>
            <p className="text-sm text-muted">
              Tab to use it
              {hint.matches.length > 1 && `. Also: ${hint.matches.slice(1).join(', ')}`}
            </p>
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1">
        <SheetGrid
          model={model}
          sheet={sheet}
          name={`${sheetName}${locked ? ', records from Finora' : ''}`}
          revision={revision}
          layout={layout}
          extent={extent}
          growTo={growTo}
          selection={selection}
          select={select}
          editing={editing}
          startEdit={() => startEdit()}
          pointing={pointing}
          gridRef={grid}
          onKeyDown={onKeyDown}
          resizeColumn={
            canWrite
              ? (column, width) => resize((m) => m.setColumnsWidth(sheet, column, column, width))
              : undefined
          }
          fillTo={
            editable
              ? (row, column) => {
                  const area = areaOf(sheet, within());
                  if (row > chosen.toRow) {
                    if (change((m) => m.autoFillRows(area, row)))
                      setSelection({ ...chosen, toRow: row });
                  } else if (
                    column > chosen.toColumn &&
                    change((m) => m.autoFillColumns(area, column))
                  ) {
                    setSelection({ ...chosen, toColumn: column });
                  }
                }
              : undefined
          }
          editor={
            <textarea
              ref={inCell}
              rows={editing?.text.split('\n').length ?? 1}
              aria-label={`Edit ${rangeName(shown)}`}
              className={cx(
                fieldClass,
                'field-sizing-content h-full max-w-md outline-2 outline-sheet-accent',
              )}
              {...field('cell')}
            />
          }
        />
      </div>
      <div className="shrink-0 border-t border-line bg-surface">
        <div
          role="group"
          aria-label="Sheets"
          className="flex h-12 items-center gap-1.5 overflow-x-auto px-3 no-scrollbar"
        >
          {names.map((tab, index) => (
            <SheetTab
              key={`${index}-${tab}`}
              name={tab}
              active={index === sheet}
              open={() => {
                if (index === sheet) return;
                if (editing && !pointing) commit();
                openSheet(index, pointing);
              }}
              rename={
                canWrite && !recordKey(tab)
                  ? (next) => {
                      if (recordKey(next)) {
                        toast('This name is reserved for Finora records.', 'error');
                        return false;
                      }
                      return change((m) => m.renameSheet(index, next));
                    }
                  : undefined
              }
              items={canWrite ? (recordKey(tab) ? tabMenu(index).slice(1) : tabMenu(index)) : null}
            />
          ))}
          {canWrite && (
            <button
              type="button"
              aria-label="Add sheet"
              onClick={() => {
                if (change((m) => m.newSheet())) openSheet(sheetNames(model).length - 1);
              }}
              className="icon-button size-9"
            >
              <Plus size={18} aria-hidden />
            </button>
          )}
        </div>
        {present.length > 0 && (
          <p className="px-4 pb-1.5 text-xs text-muted">
            {recordState.busy
              ? 'Loading records…'
              : recordState.problem
                ? 'Records could not be loaded. You see the last saved ones.'
                : recordState.time && `Records from ${time(recordState.time)}`}
            {recordState.cut?.length ? `, newest 20,000 of ${recordState.cut.join(' and ')}` : ''}{' '}
            {!recordState.busy && (
              <button type="button" className="text-link" onClick={() => void loadRecords(present)}>
                Refresh
              </button>
            )}
          </p>
        )}
      </div>
      <Toolbar
        model={model}
        sheet={sheet}
        row={selection.row}
        column={selection.column}
        currency={workspace.baseCurrency}
        readOnly={!canWrite}
        locked={locked}
        style={style}
        undo={() => travel('undo')}
        redo={() => travel('redo')}
        cellMenu={cellMenu}
      />
    </div>
  );
}

function Opened({ id }: { id: string }) {
  const { base, workspace } = useWorkspace();
  const client = useQueryClient();
  const [engine, setEngine] = useState<'loading' | 'ready' | Error>('loading');
  // Kept apart from the other records: refreshing those must not replace a workbook being edited.
  const query = useQuery({
    queryKey: ['workbook', id],
    queryFn: () => api<WorkbookFile>(`${base}/workbooks/${id}`),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const start = useCallback(() => {
    loadEngine().then(
      () => setEngine('ready'),
      () => setEngine(new Error('The formula engine could not be loaded. Check your connection.')),
    );
  }, []);
  useEffect(start, [start]);
  useEffect(
    () => () => void client.invalidateQueries({ queryKey: workbooksQuery(workspace.id).queryKey }),
    [client, workspace.id],
  );
  if (query.isError) return <LoadError error={query.error} retry={query.refetch} />;
  if (engine instanceof Error)
    return (
      <LoadError
        error={engine}
        retry={() => {
          setEngine('loading');
          start();
        }}
      />
    );
  if (query.isPending || query.isFetching || engine === 'loading')
    return <Loading label="Opening workbook" />;
  return <Editor key={query.data.version} file={query.data} reload={() => void query.refetch()} />;
}

export function Component() {
  const { id = '' } = useParams();
  return <Opened key={id} id={id} />;
}

/** Shown when something in a workbook breaks the page. The saved workbook is not affected. */
export function ErrorBoundary(): ReactNode {
  return (
    <EmptyState
      title="This workbook stopped working"
      text="Open it again to go on from the last saved change. An earlier version may help if it keeps happening."
      action={
        <a href="/workbooks" className={buttonClass()}>
          Go to Spreadsheets
        </a>
      }
    />
  );
}
