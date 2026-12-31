import { todayIn } from '@finora/finance';
import { MAX_REPORT_YEARS, REPORT_KINDS, type Report, type ReportKind } from '@finora/shared';
import { useQuery } from '@tanstack/react-query';
import { FileDown, FileSpreadsheet, Printer } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Navigate, NavLink, useLocation, useParams, useSearchParams } from 'react-router';
import { BalanceChart, CashFlowChart } from '../components/charts';
import { Select } from '../components/select';
import { useToast } from '../components/toast';
import {
  BigMoney,
  GroupTitle,
  LoadError,
  Loading,
  PageHeader,
  tabClass,
  tabsClass,
  TextField,
} from '../components/ui';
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
    <div className="grid grid-cols-2 gap-4">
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

/** A currency shown by its code, not by a sign such as $. */
const CODE = /[A-Z]{3}\s|\s[A-Z]{3}$/;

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
        // A code such as KES in every cell would push the last column off the screen.
        return formatMoney(text, currency, locale).replace(CODE, '');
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
    section.columns[i]!.type === 'money' ? 'pl-3 text-right whitespace-nowrap' : 'text-left';
  return (
    <section className="mt-8">
      <div className="flex items-baseline justify-between gap-3 px-1 break-after-avoid">
        <h2>{section.title}</h2>
        {section.columns.some((column) => column.type === 'money') && (
          <p className="text-[0.8125rem] text-muted">In {currency}</p>
        )}
      </div>
      <div
        className="panel mt-2.5 overflow-x-auto py-1 print:overflow-visible print:px-0"
        tabIndex={0}
        role="group"
        aria-label={section.title}
      >
        <table className="w-full text-sm tabular-nums">
          <thead className="text-[0.8125rem] text-muted">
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
                      className={cx('min-w-24 py-2.5 text-left', !row.total && 'font-normal')}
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
      <div className="mb-6 px-1">
        <p className="text-sm text-muted">{headline.label}</p>
        <p>
          <BigMoney amount={headline.amount} currency={currency} locale={locale} />
        </p>
        <p className="mt-1 text-sm text-muted">
          {day(report.from)} to {day(report.to)}
          {report.compared &&
            `, compared with ${day(report.compared.from)} to ${day(report.compared.to)}`}
        </p>
      </div>
      <MissingRates currencies={report.missingRates} />
      {chart && (
        <div className="panel py-5">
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
        </div>
      )}
      {report.sections.map((section) => (
        <Section key={section.title} section={section} currency={currency} locale={locale} />
      ))}
      <section className="mt-8 print:hidden">
        <GroupTitle title="Take it with you" />
        <div className="grid grid-cols-3 gap-2.5">
          {(
            [
              ['Print or PDF', Printer, printPage],
              ['Excel', FileSpreadsheet, () => void save('xlsx')],
              ['CSV', FileDown, () => void save('csv')],
            ] as const
          ).map(([label, Icon, run]) => (
            <button
              key={label}
              type="button"
              disabled={busy}
              onClick={run}
              className="flex min-h-20 flex-col items-center justify-center gap-2 rounded-panel bg-surface text-sm font-medium transition active:scale-97 disabled:opacity-50"
            >
              <Icon size={20} strokeWidth={1.75} aria-hidden />
              {label}
            </button>
          ))}
        </div>
      </section>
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
  // The report on screen comes to the middle of the row, so its neighbours show that there are more.
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = tabs.current;
    const tab = row?.querySelector('[aria-current=page]');
    if (!row || !tab) return;
    const [a, b] = [row.getBoundingClientRect(), tab.getBoundingClientRect()];
    row.scrollBy({
      left: b.left + b.width / 2 - (a.left + a.width / 2),
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  }, [known]);
  if (!known) return <Navigate to="/reports/income" replace />;
  const title = titles[known];
  return (
    <div>
      <PageHeader title={title} />
      <div className="mb-6 space-y-3 print:hidden">
        <nav ref={tabs} aria-label="Reports" className={tabsClass}>
          {REPORT_KINDS.map((k) => (
            <NavLink
              key={k}
              // The period stays while looking at another report.
              to={{ pathname: `/reports/${k}`, search }}
              className={({ isActive }) => tabClass(isActive)}
            >
              {titles[k]}
            </NavLink>
          ))}
        </nav>
        <div className="space-y-4">
          <Select
            aria-label="Period"
            value={custom ? 'custom' : period}
            onChange={(event) => {
              const { value } = event.target;
              const chosen: Record<string, string> =
                value === 'custom' ? { from, to: to > today ? today : to } : { period: value };
              setSearch(chosen, { replace: true });
            }}
            className="min-h-12 w-full rounded-control border border-transparent bg-surface pr-10 pl-4 font-medium"
          >
            {Object.entries({ ...PERIODS, custom: 'Choose dates' }).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
          {custom && <Dates from={from} to={to} today={today} />}
        </div>
      </div>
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
