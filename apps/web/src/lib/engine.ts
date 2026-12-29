import init, { Model } from '@ironcalc/wasm-xlsx';
import wasmUrl from '@ironcalc/wasm-xlsx/wasm_bg.wasm?url';
import type { RecordTable } from '@finora/shared';
import { cellInput, parseSeparated, recordCells, recordSheets, toTsv, type Range } from './sheet';

export { Model };

let ready: Promise<unknown> | undefined;
/** Loads the formula engine once. A failed download can be tried again. */
export function loadEngine() {
  ready ??= init({ module_or_path: wasmUrl }).catch((error: unknown) => {
    ready = undefined;
    throw error;
  });
  return ready;
}

/** Text of messages is always English, like the rest of the app. */
const LANGUAGE = 'en';
export const newModel = (engine: string, timezone: string) =>
  new Model('Workbook', engine, timezone, LANGUAGE);
export const openXlsx = (bytes: Uint8Array, engine: string, timezone: string) =>
  Model.fromXlsx(bytes, 'Workbook', engine, timezone, LANGUAGE);

export const sheetNames = (model: Model) => model.getWorksheetsProperties().map((s) => s.name);
export const LAST_ROW = 1_048_576;
export const LAST_COLUMN = 16_384;

/** What was typed into a cell. The engine leaves the text mark behind in an emptied cell. */
export function contentOf(model: Model, sheet: number, row: number, column: number) {
  const content = model.getCellContent(sheet, row, column);
  return content === "'" ? '' : content;
}

/** Last row and column with something in them. */
export function usedSize(model: Model, sheet: number) {
  let [rows, columns] = [0, 0];
  let empty = 0;
  // Stops after many empty columns, because looking at all 16,384 would be slow.
  for (let column = 1; column <= LAST_COLUMN && empty < 100; column++) {
    // The engine also lists cells that were emptied, so those at the end are skipped.
    const last = model
      .getRowsWithData(sheet, column)
      .findLast((row) => contentOf(model, sheet, row, column) !== '');
    if (last === undefined) empty++;
    else {
      empty = 0;
      columns = column;
      rows = Math.max(rows, last);
    }
  }
  return { rows, columns };
}

export const areaOf = (sheet: number, r: Range) => ({
  sheet,
  row: r.row,
  column: r.column,
  width: r.toColumn - r.column + 1,
  height: r.toRow - r.row + 1,
});

export function pasteRows(
  model: Model,
  sheet: number,
  row: number,
  column: number,
  cells: string[][],
) {
  model.setSelectedSheet(sheet);
  model.setSelectedCell(row, column);
  model.setSelectedRange(row, column, row, column);
  model.pasteCsvText({ sheet, row, column, width: 1, height: 1 }, toTsv(cells));
}
/** Makes columns wide enough for what is in them, within reason. */
export function fitColumns(model: Model, sheet: number, cells: string[][]) {
  const longest: number[] = [];
  for (const row of cells) {
    row.forEach((cell, i) => (longest[i] = Math.max(longest[i] ?? 0, cell.length)));
  }
  longest.forEach((length, i) => {
    const width = Math.min(320, length * 8 + 16);
    if (width > model.getColumnWidth(sheet, i + 1))
      model.setColumnsWidth(sheet, i + 1, i + 1, width);
  });
}
/** Text from another program. A tab separates cells, as spreadsheets put it on the clipboard. */
export function pasteText(model: Model, sheet: number, at: Range, text: string, locale: string) {
  const { rows } = parseSeparated(text, '\t');
  pasteRows(
    model,
    sheet,
    at.row,
    at.column,
    rows.map((row) => row.map((cell) => cellInput(cell, locale))),
  );
  return rows;
}

/**
 * Puts records into their sheets and returns the model to go on with. Existing sheets are emptied and
 * filled again rather than replaced, so formulas that use them keep working. The new model starts
 * without an undo history: undoing must not bring old records back.
 */
export function fillRecords(model: Model, tables: RecordTable[], engine: string) {
  model.pauseEvaluation();
  try {
    for (const table of tables) {
      const name = recordSheets[table.key];
      let sheet = sheetNames(model).findIndex((n) => n.toLowerCase() === name.toLowerCase());
      if (sheet < 0) {
        model.newSheet();
        sheet = sheetNames(model).length - 1;
        model.renameSheet(sheet, name);
        model.setFrozenRowsCount(sheet, 1);
        const style = (area: Range, path: string, value: string) =>
          model.updateRangeStyle(areaOf(sheet, area), path, value);
        const width = table.columns.length;
        table.columns.forEach((column, i) => {
          const whole = { row: 1, toRow: LAST_ROW, column: i + 1, toColumn: i + 1 };
          if (column.type === 'number') style(whole, 'num_fmt', '#,##0.00######');
          if (column.type === 'date') style(whole, 'num_fmt', 'yyyy-mm-dd');
          model.setColumnsWidth(sheet, i + 1, i + 1, column.type === 'text' ? 150 : 120);
        });
        style({ row: 1, toRow: 1, column: 1, toColumn: width }, 'font.b', 'true');
      } else {
        const used = usedSize(model, sheet);
        if (used.rows > 0) model.rangeClearContents(sheet, 1, 1, used.rows, used.columns);
      }
      pasteRows(model, sheet, 1, 1, recordCells(table, engine));
    }
  } finally {
    model.resumeEvaluation();
  }
  model.evaluate();
  const next = Model.fromBytes(model.toBytes(), LANGUAGE);
  model.free();
  return next;
}
