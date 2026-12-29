import { currencyDigits } from '@finora/finance';
import type { Report } from '@finora/shared';
import { areaOf, fitColumns, newModel, pasteRows } from './engine';
import { asText, toCsv } from './sheet';

type Kind = 'title' | 'head' | 'row' | 'total';
export interface Line {
  kind: Kind;
  cells: { text: string; type: Report['sections'][number]['columns'][number]['type'] }[];
}
/** A report as the lines of one sheet, the same for every kind of file. */
export function reportLines(report: Report, title: string, workspace: string): Line[] {
  const words = (kind: Kind, ...texts: string[]): Line => ({
    kind,
    cells: texts.map((text) => ({ text, type: 'text' })),
  });
  return [
    words('title', title),
    words('row', workspace),
    words('row', `${report.from} to ${report.to}, in ${report.currency}`),
    ...(report.compared
      ? [words('row', `Period before: ${report.compared.from} to ${report.compared.to}`)]
      : []),
    ...(report.missingRates.length > 0
      ? [words('row', `Left out, no exchange rate: ${report.missingRates.join(', ')}`)]
      : []),
    ...report.sections.flatMap((section) => [
      words('row'),
      words('title', section.title),
      ...(section.note ? [words('row', section.note)] : []),
      words('head', ...section.columns.map((c) => c.name)),
      ...section.rows.map((row): Line => ({
        kind: row.total ? 'total' : 'row',
        cells: row.cells.map((text, i) => ({ text: text ?? '', type: section.columns[i]!.type })),
      })),
    ]),
  ];
}

export const reportCsv = (lines: Line[]) =>
  toCsv(
    lines.map((line) => line.cells.map(({ text, type }) => ({ text, isText: type === 'text' }))),
  );

/** An Excel file with real numbers and dates, so people can go on calculating. */
export function reportXlsx(lines: Line[], currency: string, timezone: string) {
  // Excel files store numbers the same way for every language, so the simplest one will do.
  const model = newModel('en', timezone);
  const cells = lines.map((line) =>
    line.cells.map(({ text, type }) => {
      if (text === '' || type === 'money' || type === 'date') return text;
      return type === 'percent' ? `${text}%` : asText(text);
    }),
  );
  pasteRows(model, 0, 1, 1, cells);
  model.renameSheet(0, 'Report');
  const digits = currencyDigits(currency);
  const money = digits > 0 ? `#,##0.${'0'.repeat(digits)}` : '#,##0';
  lines.forEach((line, i) => {
    const row = i + 1;
    const style = (column: number, toColumn: number, path: string, value: string) =>
      model.updateRangeStyle(areaOf(0, { row, toRow: row, column, toColumn }), path, value);
    if (line.kind !== 'row' && line.cells.length > 0) style(1, line.cells.length, 'font.b', 'true');
    line.cells.forEach(({ text, type }, c) => {
      if (type === 'money') style(c + 1, c + 1, 'num_fmt', money);
      if (type === 'date') style(c + 1, c + 1, 'num_fmt', 'yyyy-mm-dd');
      if (type === 'percent' && text) style(c + 1, c + 1, 'num_fmt', '0.###%');
    });
    if (line.kind === 'head' && line.cells.length > 1) {
      style(2, line.cells.length, 'alignment.horizontal', 'right');
    }
  });
  // Titles and notes may run over the cells beside them; only tables decide the widths.
  fitColumns(
    model,
    0,
    cells.filter((row) => row.length > 1),
  );
  return model.toXlsx();
}
