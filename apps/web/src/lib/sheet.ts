import type { RecordTable, RecordTableKey } from '@finora/shared';
import { parseAmount } from './money';

/* Everything about sheets that does not need the formula engine. */

/** The engine knows six number and date styles. Each format uses the closest one. */
export function engineLocale(locale: string) {
  if (['es-ES', 'pt-PT', 'pt-BR'].includes(locale)) return 'es';
  if (locale === 'fr-FR') return 'fr';
  if (locale === 'de-DE') return 'de';
  if (['it-IT', 'nl-NL'].includes(locale)) return 'it';
  return ['en-US', 'ja-JP'].includes(locale) ? 'en' : 'en-GB';
}

/** Letters of a column: 1 is A, 27 is AA. */
export function columnName(column: number): string {
  let name = '';
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

export interface Range {
  row: number;
  column: number;
  toRow: number;
  toColumn: number;
  /** Chosen by its header, so it means every row or every column. */
  whole?: 'columns' | 'rows';
}
export const ordered = (r: Range): Range => ({
  ...r,
  row: Math.min(r.row, r.toRow),
  toRow: Math.max(r.row, r.toRow),
  column: Math.min(r.column, r.toColumn),
  toColumn: Math.max(r.column, r.toColumn),
});
export function rangeName(range: Range) {
  const { row, column, toRow, toColumn, whole } = ordered(range);
  if (whole === 'columns') return `${columnName(column)}:${columnName(toColumn)}`;
  if (whole === 'rows') return `${row}:${toRow}`;
  const first = `${columnName(column)}${row}`;
  return row === toRow && column === toColumn ? first : `${first}:${columnName(toColumn)}${toRow}`;
}

export const asText = (text: string) => `'${text}`;
/** Words are text anyway, so they need no mark. Anything that could mean something else gets one. */
const marked = (text: string) =>
  /^\p{L}[^=]*$/u.test(text) && !/^(true|false)$/i.test(text) ? text : asText(text);
/**
 * What to hand to the engine for typed text. The engine reads "-3,25" as -3 where the comma groups
 * thousands, so a number that is unclear in the person's format is kept as text instead.
 */
export function cellInput(text: string, locale: string) {
  return /^[-+]?\d+[.,]\d+$/.test(text) && parseAmount(text.replace('+', ''), locale) === null
    ? asText(text)
    : text;
}

const quoted = (text: string) => `"${text.replaceAll('"', '""')}"`;
/**
 * Rows as tab-separated text, the form the engine pastes. Every row gets the same number of cells,
 * because the engine silently drops rows that have more or fewer than the first one.
 */
export function toTsv(rows: string[][]) {
  const width = rows.reduce((most, row) => Math.max(most, row.length), 1);
  return rows
    .map((row) => Array.from({ length: width }, (_, i) => quoted(row[i] ?? '')).join('\t'))
    .join('\n');
}

/** Reads separated text with quotes. Without a separator it finds out which one is used. */
export function parseSeparated(source: string, separator?: string) {
  const text = source.replace(/^\uFEFF/, '');
  const count = (mark: string) => (text.split(/\r?\n/, 1)[0] ?? '').split(mark).length;
  const mark =
    separator ?? [',', ';', '\t'].reduce((best, m) => (count(m) > count(best) ? m : best));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inQuotes) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else inQuotes = false;
    } else if (c === '"' && cell === '') inQuotes = true;
    else if (c === mark) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      rows.push([...row, cell]);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) rows.push([...row, cell]);
  return { rows, separator: mark };
}

const decimalMark = (engine: string) => (engine.startsWith('en') ? '.' : ',');
const number = (value: string, engine: string) => value.replace('.', decimalMark(engine));

/**
 * A CSV file as cells. Its numbers are read by the file's own style, not the person's, and text that
 * looks like a formula stays text: the file may come from anyone.
 */
export function csvCells(source: string, engine: string) {
  const { rows, separator } = parseSeparated(source);
  return rows.map((row) =>
    row.map((cell) => {
      const value = cell.trim();
      if (/^-?\d+(\.\d+)?$/.test(value) && !/^-?0\d/.test(value)) return number(value, engine);
      if (separator !== ',' && /^-?\d+,\d+$/.test(value) && !/^-?0\d/.test(value)) {
        return number(value.replace(',', '.'), engine);
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(value) || value === '') return value;
      return marked(cell);
    }),
  );
}
/** Text for a CSV file. Text that a spreadsheet program would run as a formula gets an apostrophe. */
export const toCsv = (rows: { text: string; isText: boolean }[][]) =>
  `\uFEFF${rows
    .map((row) =>
      row
        .map(({ text, isText }) => {
          const safe = isText && /^[=+\-@\t\r]/.test(text) ? asText(text) : text;
          return /[",\r\n]/.test(safe) ? quoted(safe) : safe;
        })
        .join(','),
    )
    .join('\r\n')}`;

/* Sheets that Finora fills with records */
export const recordSheets: Record<RecordTableKey, string> = {
  accounts: 'Finora Accounts',
  transactions: 'Finora Transactions',
  investments: 'Finora Investments',
  assets: 'Finora Assets',
  loans: 'Finora Loans',
  invoices: 'Finora Invoices',
};
const names = new Map(Object.entries(recordSheets).map(([key, name]) => [name.toLowerCase(), key]));
export const recordKey = (sheet: string) =>
  names.get(sheet.trim().toLowerCase()) as RecordTableKey | undefined;

/** Records as cells. Text is always marked as text, so a description can never become a formula. */
export const recordCells = (table: RecordTable, engine: string) => [
  table.columns.map((column) => asText(column.name)),
  ...table.rows.map((row) =>
    row.map((value, i) => {
      if (value === null || value === '') return '';
      const { type } = table.columns[i]!;
      return type === 'text' ? asText(value) : type === 'number' ? number(value, engine) : value;
    }),
  ),
];

/* Formulas */
export const FUNCTIONS: Record<string, string> = {
  SUM: 'numbers or ranges',
  SUMIF: 'where to look, what to match, [what to add]',
  SUMIFS: 'what to add, where to look, what to match, …',
  SUMPRODUCT: 'range, range, …',
  AVERAGE: 'numbers or ranges',
  AVERAGEIF: 'where to look, what to match, [what to average]',
  AVERAGEIFS: 'what to average, where to look, what to match, …',
  COUNT: 'numbers or ranges',
  COUNTA: 'ranges',
  COUNTIF: 'where to look, what to match',
  COUNTIFS: 'where to look, what to match, …',
  MIN: 'numbers or ranges',
  MAX: 'numbers or ranges',
  MINIFS: 'numbers, where to look, what to match, …',
  MAXIFS: 'numbers, where to look, what to match, …',
  MEDIAN: 'numbers or ranges',
  ROUND: 'number, decimals',
  ROUNDUP: 'number, decimals',
  ROUNDDOWN: 'number, decimals',
  ABS: 'number',
  IF: 'test, value if true, value if false',
  IFS: 'test, value, test, value, …',
  IFERROR: 'value, value if there is an error',
  AND: 'test, test, …',
  OR: 'test, test, …',
  NOT: 'test',
  XLOOKUP: 'what to find, where to look, what to return, [if not found]',
  VLOOKUP: 'what to find, table, column number, FALSE',
  INDEX: 'range, row, [column]',
  MATCH: 'what to find, range, 0',
  FILTER: 'range, test, [if empty]',
  SORT: 'range, [column], [1 or -1]',
  UNIQUE: 'range',
  TODAY: '',
  DATE: 'year, month, day',
  YEAR: 'date',
  MONTH: 'date',
  DAY: 'date',
  EOMONTH: 'date, months later',
  EDATE: 'date, months later',
  DATEDIF: 'start, end, "D", "M" or "Y"',
  TEXT: 'value, format such as "yyyy-mm"',
  LEFT: 'text, number of characters',
  RIGHT: 'text, number of characters',
  LEN: 'text',
  TRIM: 'text',
  CONCAT: 'texts',
  TEXTJOIN: 'separator, TRUE, texts',
  PMT: 'rate per period, periods, amount',
  FV: 'rate per period, periods, payment, [amount now]',
  PV: 'rate per period, periods, payment',
  NPV: 'rate, values',
  IRR: 'values',
};
/** Functions that fit the name being typed at the end of the text before the caret. */
export function suggest(before: string) {
  const typed = before.startsWith('=')
    ? /(?:^|[^A-Za-z0-9_!'.$])([A-Za-z]{2,})$/.exec(before)?.[1]
    : null;
  if (!typed) return null;
  const matches = Object.keys(FUNCTIONS).filter((name) => name.startsWith(typed.toUpperCase()));
  return matches.length > 0 ? { typed, matches: matches.slice(0, 6) } : null;
}
/** Whether a click on a cell should add it to the formula: only where a value can come. */
export const wantsReference = (before: string) => /^=(.*[=(,;+\-*/^&<>:])?\s*$/s.test(before);

export function toBase64(bytes: Uint8Array) {
  let text = '';
  // In pieces, because a call can only take so many arguments.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}
export const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
