/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { RecordTable } from '@finora/shared';
import { initSync } from '@ironcalc/wasm-xlsx';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  fillRecords,
  newModel,
  openXlsx,
  pasteRows,
  pasteText,
  sheetNames,
  usedSize,
} from './engine';
import {
  cellInput,
  columnName,
  csvCells,
  engineLocale,
  fromBase64,
  parseSeparated,
  rangeName,
  recordKey,
  suggest,
  toBase64,
  toCsv,
  toTsv,
  wantsReference,
} from './sheet';

beforeAll(() => {
  const file = createRequire(import.meta.url).resolve('@ironcalc/wasm-xlsx/wasm_bg.wasm');
  initSync({ module: readFileSync(file) });
});
const cell = (row: number, column: number) => ({ row, column, toRow: row, toColumn: column });

describe('sheet text', () => {
  it('names columns and ranges', () => {
    expect([1, 26, 27, 702, 703, 16384].map(columnName)).toEqual([
      'A',
      'Z',
      'AA',
      'ZZ',
      'AAA',
      'XFD',
    ]);
    expect(rangeName(cell(3, 2))).toBe('B3');
    expect(rangeName({ row: 5, column: 3, toRow: 2, toColumn: 1 })).toBe('A2:C5');
    expect(rangeName({ row: 1, column: 6, toRow: 200, toColumn: 6, whole: 'columns' })).toBe('F:F');
  });
  it('keeps unclear numbers as text', () => {
    expect(cellInput('-3,25', 'en-US')).toBe("'-3,25");
    expect(cellInput('-3,25', 'de-DE')).toBe('-3,25');
    expect(cellInput('3.25', 'de-DE')).toBe("'3.25");
    expect(cellInput('1,234', 'en-US')).toBe('1,234');
    expect(cellInput('=A1', 'en-US')).toBe('=A1');
  });
  it('reads separated text with quotes, and finds the separator', () => {
    const rows = [
      ['a "b"', 'c,d', 'x\ny'],
      ['', '1', ''],
    ];
    expect(parseSeparated(toTsv(rows), '\t').rows).toEqual(rows);
    expect(parseSeparated('\uFEFFa;b\r\n1,5;"x;y"\r\n').rows).toEqual([
      ['a', 'b'],
      ['1,5', 'x;y'],
    ]);
  });
  it('reads CSV numbers by the style of the file and never runs its formulas', () => {
    expect(csvCells('a,b,c\n1234.5,=1+1,007', 'de')).toEqual([
      ['a', 'b', 'c'],
      ['1234,5', "'=1+1", "'007"],
    ]);
    expect(csvCells('a;b\n-1234,5;2026-01-31', 'en')[1]).toEqual(['-1234.5', '2026-01-31']);
  });
  it('writes CSV that other programs do not run', () => {
    const rows = [
      [
        { text: '=1+1', isText: true },
        { text: '-5', isText: false },
        { text: 'a "b", c', isText: true },
      ],
    ];
    expect(toCsv(rows)).toBe('\uFEFF\'=1+1,-5,"a ""b"", c"');
  });
  it('knows when a formula wants a function or a reference', () => {
    expect(suggest('=SU')?.matches).toEqual(['SUM', 'SUMIF', 'SUMIFS', 'SUMPRODUCT']);
    expect(suggest('=IF(sumi')?.typed).toBe('sumi');
    expect([suggest('SU'), suggest('=A1'), suggest('=Data!SU')]).toEqual([null, null, null]);
    expect(['=', '=SUM(', '=A1+', '=IF(A1>0, '].every(wantsReference)).toBe(true);
    expect(['', 'x(', '=A1', '=SUM(A1)'].some(wantsReference)).toBe(false);
  });
  it('converts bytes both ways', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256);
    expect(fromBase64(toBase64(bytes))).toEqual(bytes);
  });
});

const table = (rows: (string | null)[][]): RecordTable => ({
  key: 'transactions',
  columns: [
    { name: 'Date', type: 'date' },
    { name: 'Description', type: 'text' },
    { name: 'Amount', type: 'number' },
  ],
  rows,
  truncated: false,
});

describe('records in sheets', () => {
  for (const locale of ['en-US', 'en-GB', 'pt-PT', 'de-DE', 'fr-FR', 'it-IT']) {
    it(`fills, refreshes and saves them in ${locale}`, () => {
      const engine = engineLocale(locale);
      const comma = !engine.startsWith('en');
      let model = newModel(engine, 'Europe/Lisbon');
      model.setUserInput(0, 1, 1, 'mine');
      model = fillRecords(
        model,
        [
          table([
            ['2026-01-31', '=1+1', '-1234.5'],
            ['2026-02-01', '-3,25', null],
          ]),
        ],
        engine,
      );
      expect(sheetNames(model)).toEqual(['Sheet1', 'Finora Transactions']);
      expect(recordKey(sheetNames(model)[1]!)).toBe('transactions');
      expect(model.canUndo()).toBe(false);
      // Text stays text, and the number is the same whatever the format.
      expect(model.getFormattedCellValue(1, 2, 2)).toBe('=1+1');
      expect(model.getCellType(1, 3, 2)).toBe(2);
      expect(model.getFormattedCellValue(1, 2, 1)).toBe('2026-01-31');
      model.setUserInput(0, 2, 1, "=SUM('Finora Transactions'!C:C)*2");
      expect(model.getFormattedCellValue(0, 2, 1).replace(/[^\d-]/g, '')).toBe('-246900');

      model = fillRecords(model, [table([['2026-03-01', 'Shop', '10.25']])], engine);
      expect(usedSize(model, 1)).toEqual({ rows: 2, columns: 3 });
      expect(model.getCellContent(0, 2, 1)).toBe("=SUM('Finora Transactions'!C:C)*2");
      expect(model.getFormattedCellValue(0, 2, 1)).toBe(comma ? '20,50' : '20.50');

      const again = openXlsx(model.toXlsx(), engine, 'Europe/Lisbon');
      expect(again.getFormattedCellValue(0, 2, 1)).toBe(comma ? '20,50' : '20.50');
      expect(again.getFrozenRowsCount(1)).toBe(1);
      expect(again.getCellContent(0, 1, 1)).toBe('mine');
    });
  }
  it('keeps every row when rows have different lengths', () => {
    const model = newModel('en', 'UTC');
    pasteText(model, 0, cell(1, 1), 'Title\n\na\tb\tc\nd\te', 'en-US');
    const read = [1, 2, 3, 4].map((r) => [1, 2, 3].map((c) => model.getCellContent(0, r, c)));
    expect(read).toEqual([
      ['Title', '', ''],
      ['', '', ''],
      ['a', 'b', 'c'],
      ['d', 'e', ''],
    ]);
    pasteRows(model, 0, 1, 1, csvCells('My bank\nDay,Amount\n2026-01-31,5,extra', 'en'));
    expect(model.getCellContent(0, 3, 3)).toBe('extra');
  });
  it('pastes text from other programs at the chosen cell', () => {
    const model = newModel('en', 'UTC');
    pasteText(model, 0, cell(2, 2), 'a\t1.5\r\n"x\ny"\t=C2*2\r\n', 'en-US');
    expect([
      model.getCellContent(0, 2, 2),
      model.getFormattedCellValue(0, 3, 3),
      model.getCellContent(0, 3, 2),
    ]).toEqual(['a', '3', 'x\ny']);
    expect(usedSize(model, 0)).toEqual({ rows: 3, columns: 3 });
  });
});
