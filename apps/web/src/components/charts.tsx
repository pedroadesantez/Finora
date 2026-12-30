import { ratio } from '@finora/finance';
import type { Dashboard } from '@finora/shared';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { formatCompact, formatMoney, formatMonth } from '../lib/money';

/** A round step that gives about four gridlines. */
function niceStep(range: number) {
  const rough = range / 4 || 1;
  const power = 10 ** Math.floor(Math.log10(rough));
  return ([1, 2, 5, 10].find((n) => n * power >= rough) ?? 10) * power;
}

/** Gridlines at round numbers around everything between low and high. */
function scale(low: number, high: number) {
  const step = niceStep(high - low || 100);
  const bottom = Math.floor(low / step) * step;
  const top = Math.max(Math.ceil(high / step) * step, bottom + step);
  const ticks = Array.from(
    { length: Math.round((top - bottom) / step) + 1 },
    (_, i) => bottom + i * step,
  );
  return { top, bottom, ticks };
}

/** The width available to a chart, following its container. */
function useWidth() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  return { box, width };
}

/** A bar with rounded corners at its value end and a square foot on the baseline. */
function barPath(x: number, width: number, base: number, end: number) {
  const r = Math.min(4, Math.abs(base - end), width / 2);
  const s = end < base ? 1 : -1;
  return `M${x},${base}V${end + s * r}Q${x},${end} ${x + r},${end}H${x + width - r}Q${x + width},${end} ${x + width},${end + s * r}V${base}Z`;
}

const series = [
  { key: 'income', label: 'Income', fill: 'fill-chart-in', swatch: 'bg-chart-in' },
  { key: 'expenses', label: 'Expenses', fill: 'fill-chart-out', swatch: 'bg-chart-out' },
] as const;

/** Income beside expenses for each month. Pixels use floating point; every shown figure is exact text. */
export function CashFlowChart({
  trend,
  currency,
  locale,
  table = true,
}: {
  trend: Dashboard['trend'];
  currency: string;
  locale: string;
  /** Off where the page shows the same figures in a table of its own. */
  table?: boolean;
}) {
  const { box, width } = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const values = trend.flatMap((m) => [Number(m.income), Number(m.expenses)]);
  const [low, high] = [Math.min(0, ...values), Math.max(0, ...values)];
  const { top, bottom, ticks } = scale(low, high);
  const area = { left: 52, right: 4, top: 10, height: 200 };
  const y = (value: number) => area.top + ((top - value) / (top - bottom)) * area.height;
  const band = Math.max(0, (width - area.left - area.right) / trend.length);
  const bar = Math.min(24, Math.max(3, (band - Math.min(14, band / 3)) / 2));
  const money = (amount: string) => formatMoney(amount, currency, locale);
  const shown = active === null ? null : trend[active];
  const every = Math.max(1, Math.ceil(34 / (band || 34)));

  return (
    <div>
      <ul className="mb-3 flex gap-5 text-sm">
        {series.map(({ key, label, swatch }) => (
          <li key={key} className="flex items-center gap-2">
            <span
              aria-hidden
              className={`size-3 rounded-sm [print-color-adjust:exact] ${swatch}`}
            />
            {label}
          </li>
        ))}
      </ul>
      <div ref={box} className="relative h-60" onPointerLeave={() => setActive(null)}>
        {width > 0 && (
          <svg
            width={width}
            height={240}
            // On paper the page may be narrower than the screen was.
            viewBox={`0 0 ${width} 240`}
            aria-hidden
            className="block max-w-full text-muted"
          >
            {ticks.map((tick) => (
              <g key={tick}>
                <line
                  x1={area.left}
                  x2={width - area.right}
                  y1={y(tick)}
                  y2={y(tick)}
                  className={tick === 0 ? 'stroke-control' : 'stroke-line'}
                />
                <text
                  x={area.left - 8}
                  y={y(tick) + 4}
                  textAnchor="end"
                  className="fill-current text-[13px] tabular-nums"
                >
                  {formatCompact(tick, locale)}
                </text>
              </g>
            ))}
            {trend.map((month, i) => {
              const middle = area.left + band * (i + 0.5);
              return (
                <g
                  key={month.month}
                  onPointerEnter={() => setActive(i)}
                  onPointerDown={() => setActive(i)}
                >
                  <rect
                    x={area.left + band * i}
                    y={0}
                    width={band}
                    height={240}
                    className={active === i ? 'fill-ink/5' : 'fill-transparent'}
                  />
                  {series.map(({ key, fill }, s) => (
                    <path
                      key={key}
                      className={fill}
                      d={barPath(middle + (s ? 1 : -1 - bar), bar, y(0), y(Number(month[key])))}
                    />
                  ))}
                  {(trend.length - 1 - i) % every === 0 && (
                    <text
                      x={middle}
                      y={232}
                      textAnchor="middle"
                      className="fill-current text-[13px]"
                    >
                      {formatMonth(month.month, locale, 'short')}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        )}
        {shown && (
          <div
            className="pointer-events-none absolute top-0 z-10 w-52 rounded-lg border border-line bg-surface p-3 text-sm shadow-lg"
            style={{
              left: Math.min(
                Math.max(0, area.left + band * (active! + 0.5) - 104),
                Math.max(0, width - 208),
              ),
            }}
          >
            <p className="mb-1 font-semibold">{formatMonth(shown.month, locale)}</p>
            {([...series, { key: 'net', label: 'Net', swatch: '' }] as const).map(
              ({ key, label, swatch }) => (
                <p key={key} className="flex items-center gap-2 tabular-nums">
                  <span className={`size-2.5 rounded-sm ${swatch}`} />
                  <span className="flex-1 text-muted">{label}</span>
                  {money(shown[key])}
                </p>
              ),
            )}
          </div>
        )}
      </div>
      {table && (
        <details className="mt-3">
          <summary className="w-fit cursor-pointer font-medium text-accent">
            Show as a table
          </summary>
          <div
            className="mt-2 overflow-x-auto"
            tabIndex={0}
            role="group"
            aria-label="Cash flow by month"
          >
            <table className="w-full text-right text-sm tabular-nums">
              <thead className="text-muted">
                <tr>
                  {['Month', 'Income', 'Expenses', 'Net'].map((name) => (
                    <th
                      key={name}
                      scope="col"
                      className="py-1.5 pl-3 font-medium first:pl-0 first:text-left"
                    >
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {trend.map((m) => (
                  <tr key={m.month} className="border-t border-line">
                    <th scope="row" className="py-1.5 text-left font-normal whitespace-nowrap">
                      {formatMonth(m.month, locale)}
                    </th>
                    {(['income', 'expenses', 'net'] as const).map((key) => (
                      <td key={key} className="pl-3 whitespace-nowrap">
                        {money(m[key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

/** Spending per category, largest first. The text carries every value, so the bars need no tooltip. */
export function SpendingBars({
  spending,
  currency,
  locale,
  linkFor,
}: {
  spending: Dashboard['spending'];
  currency: string;
  locale: string;
  linkFor: (categoryId: string | null) => string;
}) {
  const largest = spending[0]?.amount ?? '0';
  return (
    <ul className="space-y-3.5">
      {spending.map(({ categoryId, name, amount }) => (
        <li key={categoryId ?? 'none'}>
          <div className="mb-1 flex justify-between gap-3">
            <Link to={linkFor(categoryId)} className="truncate underline-offset-4 hover:underline">
              {name ?? 'No category'}
            </Link>
            <span className="font-medium tabular-nums">
              {formatMoney(amount, currency, locale)}
            </span>
          </div>
          <div
            aria-hidden
            className="h-2.5 rounded-r bg-chart-out"
            style={{ width: `${Math.max(0, ratio(amount, largest)) * 100}%` }}
          />
        </li>
      ))}
    </ul>
  );
}

type LinePoint = { month: string; net: string; owned?: string; owed?: string };
const worthColumns: (readonly ['owned' | 'owed' | 'net', string])[] = [
  ['owned', 'You own'],
  ['owed', 'You owe'],
  ['net', 'Net worth'],
];
/** An amount at the end of each day, month or year. One line, so it needs no legend. */
export function BalanceChart({
  history,
  currency,
  locale,
  columns = worthColumns,
  table = true,
  projected = false,
  period = 'Month',
  caption = 'Net worth by month',
  nameOf = (value, short) => formatMonth(value, locale, short ? 'short' : undefined),
}: {
  history: LinePoint[];
  currency: string;
  locale: string;
  columns?: typeof worthColumns;
  table?: boolean;
  /** Drawn with dashes, because it has not happened. */
  projected?: boolean;
  /** What one point stands for. */
  period?: string;
  caption?: string;
  nameOf?: (value: string, short: boolean) => string;
}) {
  const { box, width } = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const values = history.map((m) => Number(m.net));
  const { top, bottom, ticks } = scale(Math.min(0, ...values), Math.max(0, ...values));
  const area = { left: 52, right: 4, top: 10, height: 200 };
  const y = (value: number) => area.top + ((top - value) / (top - bottom)) * area.height;
  const band = Math.max(0, (width - area.left - area.right) / history.length);
  const x = (i: number) => area.left + band * (i + 0.5);
  const money = (amount: string) => formatMoney(amount, currency, locale);
  const shown = active === null ? null : history[active];
  // Names that do not fit are left out, counted back from the last.
  const room = period === 'Day' ? 64 : 34;
  const every = Math.max(1, Math.ceil(room / (band || room)));

  return (
    <div>
      <div ref={box} className="relative h-60" onPointerLeave={() => setActive(null)}>
        {width > 0 && (
          <svg
            width={width}
            height={240}
            // On paper the page may be narrower than the screen was.
            viewBox={`0 0 ${width} 240`}
            aria-hidden
            className="block max-w-full text-muted"
          >
            {ticks.map((tick) => (
              <g key={tick}>
                <line
                  x1={area.left}
                  x2={width - area.right}
                  y1={y(tick)}
                  y2={y(tick)}
                  className={tick === 0 ? 'stroke-control' : 'stroke-line'}
                />
                <text
                  x={area.left - 8}
                  y={y(tick) + 4}
                  textAnchor="end"
                  className="fill-current text-[13px] tabular-nums"
                >
                  {formatCompact(tick, locale)}
                </text>
              </g>
            ))}
            {active !== null && (
              <line
                x1={x(active)}
                x2={x(active)}
                y1={area.top}
                y2={area.top + area.height}
                className="stroke-control"
              />
            )}
            <polyline
              points={values.map((value, i) => `${x(i)},${y(value)}`).join(' ')}
              className="fill-none stroke-chart-in"
              strokeWidth={2}
              strokeDasharray={projected ? '6 5' : undefined}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {values.map((value, i) => (
              <g
                key={history[i]!.month}
                onPointerEnter={() => setActive(i)}
                onPointerDown={() => setActive(i)}
              >
                <rect
                  x={x(i) - band / 2}
                  y={0}
                  width={band}
                  height={240}
                  className="fill-transparent"
                />
                {(i === active || i === values.length - 1) && (
                  <circle
                    cx={x(i)}
                    cy={y(value)}
                    r={5}
                    strokeWidth={2}
                    className="fill-chart-in stroke-canvas"
                  />
                )}
                {(values.length - 1 - i) % every === 0 && (
                  <text
                    x={x(i)}
                    y={232}
                    textAnchor={x(i) + room / 2 > width ? 'end' : 'middle'}
                    className="fill-current text-[13px]"
                  >
                    {nameOf(history[i]!.month, true)}
                  </text>
                )}
              </g>
            ))}
          </svg>
        )}
        {shown && (
          <div
            className="pointer-events-none absolute top-0 z-10 w-52 rounded-lg border border-line bg-surface p-3 text-sm shadow-lg"
            style={{
              // Beside the point rather than over it.
              left:
                x(active!) > width / 2
                  ? Math.max(0, x(active!) - 220)
                  : Math.min(width - 208, x(active!) + 12),
            }}
          >
            <p className="mb-1 font-semibold">{nameOf(shown.month, false)}</p>
            {columns.map(([key, label]) => (
              <p key={key} className="flex justify-between gap-2 tabular-nums">
                <span className="text-muted">{label}</span>
                {money(shown[key] ?? '0')}
              </p>
            ))}
          </div>
        )}
      </div>
      {table && (
        <details className="mt-3">
          <summary className="w-fit cursor-pointer font-medium text-accent">
            Show as a table
          </summary>
          <div className="mt-2 overflow-x-auto" tabIndex={0} role="group" aria-label={caption}>
            <table className="w-full text-right text-sm tabular-nums">
              <thead className="text-muted">
                <tr>
                  {[period, ...columns.map(([, label]) => label)].map((name) => (
                    <th
                      key={name}
                      scope="col"
                      className="py-1.5 pl-3 font-medium first:pl-0 first:text-left"
                    >
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {history.map((m) => (
                  <tr key={m.month} className="border-t border-line">
                    <th scope="row" className="py-1.5 text-left font-normal whitespace-nowrap">
                      {nameOf(m.month, false)}
                    </th>
                    {columns.map(([key]) => (
                      <td key={key} className="pl-3 whitespace-nowrap">
                        {money(m[key] ?? '0')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
