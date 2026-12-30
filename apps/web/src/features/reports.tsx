import { todayIn } from '@finora/finance';
import { MAX_REPORT_YEARS, REPORT_KINDS, type Report, type ReportKind } from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Navigate, NavLink, useLocation, useParams, useSearchParams } from 'react-router';
import { BalanceChart, CashFlowChart } from '../components/charts';
import { useToast } from '../components/toast';
import { Button, LoadError, Loading, PageHeader, TextField } from '../components/ui';
import { download, fileName, XLSX } from '../lib/files';
import { formatDate, formatMoney, formatMonth, formatNumber } from '../lib/money';
import { printPage } from '../lib/native';
import { PERIODS, periodDates, type Period } from '../lib/periods';
import { reportQuery, useWorkspace } from '../lib/records';
import { cx } from '../lib/util';
import { MissingRates } from './wealth-parts';

const titles: Record<ReportKind, string> = {
  income: 'Income and expenses',
  'cash-flow': 'Cash flow',
  'net-worth': 'Net worth',
  tax: 'Tax figures',
};
const isDate = (text: string | null) => /^\d{4}-\d{2}-\d{2}$/.test(text ?? '');

function Dates({ from, to, today }: { from: string; to: string; today: string }) {
  const [, setSearch] = useSearchParams();
  const [draft, setDraft] = useState({ from, to });
  const [error, setError] = useState('');
  const change = (part: Partial<typeof draft>) => {
    const next = { ...draft, ...part };
    setDraft(next);
    if (!isDate(next.from) || !isDate(next.to)) return;
    const years = Number(next.to.slice(0, 4)) - Number(next.from.slice(0, 4));
    const problem =
      next.from > next.to
        ? 'The end date is before the start date'
        : next.from > today
          ? 'Start today or earlier'
          : years >= MAX_REPORT_YEARS
            ? `Choose at most ${MAX_REPORT_YEARS} calendar years`
            : '';
    setError(problem);
    if (!problem) setSearch(next, { replace: true });
  };
  return (
    <div className="grid grid-cols-2 gap-4 sm:max-w-md">
      <TextField
        type="date"
        label="From"
        value={draft.from}
        max={today}
        onChange={(event) => change({ from: event.target.value })}
      />
      <TextField
        type="date"
        label="To"
        value={draft.to}
        error={error}
        onChange={(event) => change({ to: event.target.value })}
      />
    </div>
  );
}

function Section({
  section,
  currency,
  locale,
}: {
  section: Report['sections'][number];
  currency: string;
  locale: string;
}) {
  const show = (text: string | null, i: number) => {
    if (text === null) return '';
    switch (section.columns[i]!.type) {
      case 'money':
        return formatMoney(text, currency, locale);
      case 'date':
        return formatDate(text, locale);
      case 'point':
        return formatMonth(text, locale);
      case 'percent':
        return `${formatNumber(text, locale)}%`;
      case 'text':
        return text;
    }
  };
  // Amounts line up at the right, names and dates at the left.
  const side = (i: number) =>
    section.columns[i]!.type === 'money' ? 'pl-4 text-right whitespace-nowrap' : 'text-left';
  return (
    <section className="mt-10">
      <h2 className="text-xl font-semibold break-after-avoid">{section.title}</h2>
      <div
        className="mt-3 overflow-x-auto print:overflow-visible"
        tabIndex={0}
        role="group"
        aria-label={section.title}
      >
        <table className="w-full tabular-nums">
          <thead className="text-sm text-muted">
            <tr>
              {section.columns.map((column, i) => (
                <th key={i} scope="col" className={cx('py-2 align-bottom font-medium', side(i))}>
                  {column.name || <span className="sr-only">Item</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {section.rows.map((row, r) => (
              <tr
                key={r}
                className={cx(
                  'break-inside-avoid border-t',
                  row.total ? 'border-control font-semibold' : 'border-line',
                )}
              >
                {row.cells.map((cell, i) =>
                  i === 0 ? (
                    <th
                      key={i}
                      scope="row"
                      className={cx('min-w-32 py-2.5 text-left', !row.total && 'font-normal')}
                    >
                      {show(cell, i) || 'Total'}
                    </th>
                  ) : (
                    <td key={i} className={cx('py-2.5', side(i))}>
                      {show(cell, i)}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {section.note && <p className="mt-2 text-sm text-muted">{section.note}</p>}
    </section>
  );
}

function Body({ report, title }: { report: Report; title: string }) {
  const { workspace, settings } = useWorkspace();
  const { locale, timezone } = settings;
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const { currency, chart, headline } = report;
  const name = fileName(`${title} ${report.from} to ${report.to}`);
  const save = async (kind: 'xlsx' | 'csv') => {
    setBusy(true);
    try {
      const files = await import('../lib/report-files');
      const lines = files.reportLines(report, title, workspace.name);
      if (kind === 'csv') return download(`${name}.csv`, 'text/csv', files.reportCsv(lines));
      const { loadEngine } = await import('../lib/engine');
      await loadEngine();
      const bytes = files.reportXlsx(lines, currency, timezone) as Uint8Array<ArrayBuffer>;
      download(`${name}.xlsx`, XLSX, bytes);
    } catch {
      toast('The file could not be made. Check your connection and try again.', 'error');
    } finally {
      setBusy(false);
    }
  };
  const day = (date: string) => formatDate(date, locale);
  return (
    <>
      <p className="mb-1 hidden font-semibold print:block">{workspace.name}</p>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
        <div>
          <p className="text-muted">{headline.label}</p>
          <p className="text-4xl font-semibold tracking-tight tabular-nums">
            {formatMoney(headline.amount, currency, locale)}
          </p>
          <p className="mt-1 text-muted">
            {day(report.from)} to {day(report.to)}
            {report.compared &&
              `, compared with ${day(report.compared.from)} to ${day(report.compared.to)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-3 print:hidden">
          <Button variant="secondary" onClick={printPage}>
            Print or save as PDF
          </Button>
          <Button variant="secondary" busy={busy} onClick={() => void save('xlsx')}>
            Excel
          </Button>
          <Button variant="secondary" busy={busy} onClick={() => void save('csv')}>
            CSV
          </Button>
        </div>
      </div>
      <MissingRates currencies={report.missingRates} />
      {chart?.type === 'flow' && (
        <CashFlowChart
          trend={chart.points.map((p) => ({
            ...p,
            income: p.income ?? '0',
            expenses: p.expenses ?? '0',
          }))}
          currency={currency}
          locale={locale}
          table={false}
        />
      )}
      {chart?.type === 'line' && (
        <BalanceChart
          history={chart.points}
          currency={currency}
          locale={locale}
          columns={report.kind === 'cash-flow' ? [['net', 'In accounts']] : undefined}
          table={false}
        />
      )}
      {report.sections.map((section) => (
        <Section key={section.title} section={section} currency={currency} locale={locale} />
      ))}
      {report.kind === 'tax' && (
        <p className="mt-8 text-sm text-muted">
          These figures come from what you recorded. They are not a tax return, and Finora does not
          work out what you have to pay. Check them with your accountant.
        </p>
      )}
    </>
  );
}

export function ReportPage() {
  const { kind = '' } = useParams();
  const { search } = useLocation();
  const [params, setSearch] = useSearchParams();
  const { workspace, settings } = useWorkspace();
  const today = todayIn(settings.timezone);
  const known = REPORT_KINDS.find((k) => k === kind);
  const [askedFrom, askedTo] = [params.get('from'), params.get('to')];
  const custom = isDate(askedFrom) && isDate(askedTo);
  const asked = params.get('period') ?? 'year';
  const period = (asked in PERIODS ? asked : 'year') as Period;
  const { from, to } = custom
    ? { from: askedFrom!, to: askedTo! }
    : periodDates(period, today.slice(0, 7));
  const query = useQuery({
    ...reportQuery(workspace.id, known ?? 'income', from, to),
    enabled: known !== undefined,
  });
  if (!known) return <Navigate to="/reports/income" replace />;
  const title = titles[known];
  return (
    <div className="max-w-5xl">
      <div className="print:hidden">
        <p className="text-3xl font-semibold tracking-tight" aria-hidden>
          Reports
        </p>
        <nav
          aria-label="Reports"
          className="mt-5 mb-6 grid grid-cols-2 border-b border-line sm:flex sm:gap-1"
        >
          {REPORT_KINDS.map((k) => (
            <NavLink
              key={k}
              // The period stays while looking at another report.
              to={{ pathname: `/reports/${k}`, search }}
              className={({ isActive }) =>
                cx(
                  '-outline-offset-2 border-b-2 px-3 py-2.5 text-center font-medium',
                  isActive
                    ? 'border-accent text-ink'
                    : 'border-transparent text-muted hover:text-ink',
                )
              }
            >
              {titles[k]}
            </NavLink>
          ))}
        </nav>
        <div className="mb-8 flex flex-wrap items-end gap-4">
          <select
            aria-label="Period"
            value={custom ? 'custom' : period}
            onChange={(event) => {
              const { value } = event.target;
              const chosen: Record<string, string> =
                value === 'custom' ? { from, to: to > today ? today : to } : { period: value };
              setSearch(chosen, { replace: true });
            }}
            className="min-h-11 rounded-lg border border-control bg-surface px-3"
          >
            {Object.entries({ ...PERIODS, custom: 'Choose dates' }).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          {custom && <Dates from={from} to={to} today={today} />}
        </div>
      </div>
      <PageHeader title={title} />
      {query.isError ? (
        <LoadError error={query.error} retry={query.refetch} />
      ) : query.isPending ? (
        <Loading label="Preparing the report" />
      ) : (
        <Body report={query.data} title={title} />
      )}
    </div>
  );
}
