/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Report } from '@finora/shared';
import { initSync } from '@ironcalc/wasm-xlsx';
import { beforeAll, expect, it } from 'vitest';
import { openXlsx } from './engine';
import { reportCsv, reportLines, reportXlsx } from './report-files';

beforeAll(() => {
  const file = createRequire(import.meta.url).resolve('@ironcalc/wasm-xlsx/wasm_bg.wasm');
  initSync({ module: readFileSync(file) });
});
const report: Report = {
  kind: 'tax',
  currency: 'EUR',
  from: '2026-01-01',
  to: '2026-03-31',
  compared: null,
  headline: { label: 'x', amount: '0.00' },
  chart: null,
  missingRates: ['USD'],
  sections: [
    {
      title: 'Things',
      note: 'A note.',
      columns: [
        { name: 'Name', type: 'text' },
        { name: 'Rate', type: 'percent' },
        { name: 'Day', type: 'date' },
        { name: 'Month', type: 'point' },
        { name: 'Amount', type: 'money' },
      ],
      rows: [
        { cells: ['=1+1', '5.5', '2026-01-31', '2026-01', '-1234.50'], total: false },
        { cells: ['Total', null, null, null, '-1234.50'], total: true },
      ],
    },
  ],
};
const lines = reportLines(report, 'Tax figures', 'Studio');

it('writes a report as CSV without running text as a formula', () => {
  const text = reportCsv(lines);
  expect(text).toContain('"2026-01-01 to 2026-03-31, in EUR"');
  expect(text).toContain('no exchange rate: USD');
  expect(text).toContain("'=1+1,5.5,2026-01-31,2026-01,-1234.50\r\nTotal,,,,-1234.50");
});

it('writes a report as an Excel file with real numbers and dates', () => {
  const model = openXlsx(reportXlsx(lines, 'EUR', 'UTC'), 'en', 'UTC');
  const row = lines.findIndex((line) => line.cells[0]?.text === '=1+1') + 1;
  const shown = [1, 2, 3, 4, 5].map((column) => model.getFormattedCellValue(0, row, column));
  expect(shown).toEqual(['=1+1', '5.5%', '2026-01-31', '2026-01', '-1,234.50']);
  expect([1, 2, 3, 4, 5].map((column) => model.getCellType(0, row, column))).toEqual([
    2, 1, 1, 2, 1,
  ]);
  model.setUserInput(0, 50, 1, `=SUM(E${row}:E${row + 1})*2`);
  expect(model.getFormattedCellValue(0, 50, 1).replace(/,/g, '')).toMatch(/^-4938/);
});
