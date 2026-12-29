import {
  addDays,
  buckets,
  cashStatement,
  categoryTotals,
  compare,
  createConverter,
  investmentIncome,
  invoiceTotals,
  isZero,
  previousPeriod,
  sum,
  toMoney,
  type CashLine,
  type EntryKind,
  type FlowGroup,
} from '@finora/finance';
import {
  REPORT_KINDS,
  reportQuerySchema,
  reportSchema,
  type Report,
  type ReportSection,
} from '@finora/shared';
import { and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable } from '../db/client';
import { categories, invoiceLines, invoices, transactions } from '../db/schema';
import { inWorkspace, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { listAccounts } from './accounts';
import { loadAssets } from './assets';
import { baseCurrency, postedFlows } from './dashboard';
import { listRates } from './exchange-rates';
import { loadInvestments } from './investments';
import { invalid, todayFor } from './ledger';
import { loadLoans } from './loans';
import { loadWealth, wealthOn } from './net-worth';

type Figures = Partial<Pick<Report, 'compared'>> &
  Pick<Report, 'headline' | 'chart' | 'sections' | 'missingRates'>;
interface Scope {
  tx: Queryable;
  workspaceId: string;
  isBusiness: boolean;
  from: string;
  to: string;
  /** The end that was asked for, which may still lie ahead. */
  asked: string;
}
type Cell = string | null;
const line = (...cells: Cell[]) => ({ cells, total: false });
const total = (...cells: Cell[]) => ({ cells, total: true });
const col = (name: string, type: ReportSection['columns'][number]['type'] = 'money') => ({
  name,
  type,
});
const section = (
  title: string,
  columns: ReportSection['columns'],
  rows: ReportSection['rows'],
  note: string | null = null,
): ReportSection => ({ title, note, columns, rows });
const pointName = (label: string) => (label.length === 4 ? 'Year' : 'Month');

async function categoryNames(tx: Queryable, workspaceId: string) {
  const rows = await tx
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(eq(categories.workspaceId, workspaceId));
  const names = new Map(rows.map((row) => [row.id, row.name]));
  return (id: string | null) => (id && names.get(id)) || 'No category';
}

async function income({ tx, workspaceId, from, to, asked }: Scope): Promise<Figures> {
  const currency = await baseCurrency(tx, workspaceId);
  const convert = createConverter(await listRates(tx, workspaceId), currency);
  const nameOf = await categoryNames(tx, workspaceId);
  const before = previousPeriod(from, asked, to);
  const groups = await postedFlows(tx, workspaceId, before.from, to);
  const within = (start: string, end: string) =>
    categoryTotals(
      groups.filter((g) => g.date >= start && g.date <= end) as FlowGroup[],
      currency,
      convert,
    );
  const [now, then] = [within(from, to), within(before.from, before.to)];
  const change = (a: string, b: string) => toMoney(sum([a]).minus(b), currency);
  const rowsOf = (side: 'income' | 'expenses') => [
    ...[...new Set([...now[side].keys(), ...then[side].keys()])]
      .map((id) => ({
        name: nameOf(id),
        now: now[side].get(id) ?? toMoney('0', currency),
        then: then[side].get(id) ?? toMoney('0', currency),
      }))
      .filter((row) => !isZero(row.now) || !isZero(row.then))
      .sort((a, b) => compare(b.now, a.now) || compare(b.then, a.then))
      .map((row) => line(row.name, row.now, row.then, change(row.now, row.then))),
    total(
      'Total',
      now.totals[side],
      then.totals[side],
      change(now.totals[side], then.totals[side]),
    ),
  ];
  const points = buckets(from, to).map((b) => ({
    month: b.label,
    ...within(b.from, b.to).totals,
  }));
  const columns = [
    col('Category', 'text'),
    col('This period'),
    col('Period before'),
    col('Change'),
  ];
  return {
    compared: before,
    headline: { label: 'Left over: income minus expenses', amount: now.totals.net },
    chart: { type: 'flow', points },
    sections: [
      section('Income', columns, rowsOf('income')),
      section('Expenses', columns, rowsOf('expenses'), 'Refunds are taken off expenses.'),
      section(
        'Left over',
        [col('', 'text'), ...columns.slice(1)],
        [
          total(
            'Income minus expenses',
            now.totals.net,
            then.totals.net,
            change(now.totals.net, then.totals.net),
          ),
        ],
      ),
      section(
        'Over time',
        [
          col(pointName(points[0]!.month), 'point'),
          col('Income'),
          col('Expenses'),
          col('Left over'),
        ],
        points.map((p) => line(p.month, p.income, p.expenses, p.net)),
      ),
    ],
    missingRates: [...new Set([...now.missing, ...then.missing])].sort(),
  };
}

const cashLabels: Record<CashLine, string> = {
  income: 'Income',
  expenses: 'Expenses, less refunds',
  investments: 'Investments bought and sold',
  assets: 'Assets bought and sold',
  loans: 'Loans received and repaid',
  contributions: 'Put in by the owner',
  withdrawals: 'Taken out by the owner',
};
function cashLine(kind: EntryKind, source: string | null): CashLine | null {
  switch (kind) {
    case 'income':
      return 'income';
    case 'expense':
    case 'refund':
      return 'expenses';
    case 'contribution':
      return 'contributions';
    case 'withdrawal':
      return 'withdrawals';
    case 'transfer':
      return null;
    case 'capital':
      return source as CashLine;
  }
}

async function cashFlowReport({ tx, workspaceId, from, to }: Scope): Promise<Figures> {
  const currency = await baseCurrency(tx, workspaceId);
  const convert = createConverter(await listRates(tx, workspaceId), currency);
  const source = sql<string | null>`case
    when ${transactions.kind} <> 'capital' then null
    when ${transactions.investmentId} is not null then 'investments'
    when ${transactions.assetId} is not null then 'assets'
    else 'loans' end`;
  const moves = await tx
    .select({
      date: transactions.occurredOn,
      currency: transactions.currency,
      kind: transactions.kind,
      source,
      amount: sql<string>`sum(${transactions.amount})`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.workspaceId, workspaceId),
        eq(transactions.status, 'posted'),
        isNull(transactions.deletedAt),
        lte(transactions.occurredOn, to),
      ),
    )
    .groupBy(transactions.occurredOn, transactions.currency, transactions.kind, source);
  const accounts = (await listAccounts(tx, workspaceId)).map((a) => ({
    date: a.openingDate,
    currency: a.currency,
    amount: a.openingBalance,
  }));
  const cash = cashStatement(
    accounts,
    moves.map((m) => ({ ...m, line: cashLine(m.kind, m.source) })),
    buckets(from, to),
    currency,
    convert,
  );
  const shown = (Object.keys(cashLabels) as CashLine[]).filter(
    (key) => key === 'income' || key === 'expenses' || !isZero(cash.lines[key]),
  );
  return {
    headline: { label: 'In your accounts at the end', amount: cash.end },
    chart: {
      type: 'line',
      points: cash.points.map((p) => ({ month: p.label, net: p.balance })),
    },
    sections: [
      section(
        'What changed',
        [col('', 'text'), col('Amount')],
        [
          total('In accounts at the start', cash.start),
          ...(isZero(cash.opened)
            ? []
            : [line('Balances of accounts added in this period', cash.opened)]),
          ...shown.map((key) => line(cashLabels[key], cash.lines[key])),
          ...(isZero(cash.exchange) ? [] : [line('Exchange rates', cash.exchange)]),
          total('In accounts at the end', cash.end),
        ],
        'All accounts together. What you owe on credit cards counts as negative. Transfers between your accounts are left out.',
      ),
      section(
        'Over time',
        [
          col(pointName(cash.points[0]!.label), 'point'),
          col('Change'),
          col('In accounts at the end'),
        ],
        cash.points.map((p) => line(p.label, p.change, p.balance)),
      ),
    ],
    missingRates: cash.missing,
  };
}

async function worth({ tx, workspaceId, isBusiness, from, to }: Scope): Promise<Figures> {
  const data = await loadWealth(tx, workspaceId);
  const { currency } = data;
  const convert = createConverter(data.rates, currency);
  const start = wealthOn(data, addDays(from, -1), convert);
  const points = buckets(from, to).map((b) => ({
    month: b.label,
    ...wealthOn(data, b.to, convert),
  }));
  const end = points.at(-1)!;
  const row = (
    make: typeof line,
    name: string,
    key: 'net' | 'owned' | 'owed' | keyof typeof start,
  ) => {
    const [a, b] = [start[key] as string, end[key] as string];
    return make(name, a, b, toMoney(sum([b]).minus(a), currency));
  };
  const columns = [col('', 'text'), col('At the start'), col('At the end'), col('Change')];
  return {
    headline: { label: 'Net worth at the end', amount: end.net },
    chart: {
      type: 'line',
      points: points.map(({ month, owned, owed, net }) => ({ month, owned, owed, net })),
    },
    sections: [
      section('What you own', columns, [
        row(line, 'Money in accounts', 'cash'),
        row(line, 'Investments', 'investments'),
        row(line, 'Assets', 'assets'),
        ...(isBusiness ? [row(line, 'Unpaid by customers', 'receivables')] : []),
        row(total, 'Total', 'owned'),
      ]),
      section('What you owe', columns, [
        row(line, 'Credit cards', 'cards'),
        row(line, 'Loans', 'loans'),
        ...(isBusiness ? [row(line, 'Unpaid to suppliers', 'payables')] : []),
        row(total, 'Total', 'owed'),
      ]),
      section('Net worth', columns, [row(total, 'What you own minus what you owe', 'net')]),
      section(
        'Over time',
        [col(pointName(end.month), 'point'), col('You own'), col('You owe'), col('Net worth')],
        points.map((p) => line(p.month, p.owned, p.owed, p.net)),
        'At the end of each month or year, with the prices and exchange rates of that time.',
      ),
    ],
    missingRates: [...new Set([start, ...points].flatMap((p) => p.missing))].sort(),
  };
}

async function tax({ tx, workspaceId, isBusiness, from, to }: Scope): Promise<Figures> {
  const currency = await baseCurrency(tx, workspaceId);
  const convert = createConverter(await listRates(tx, workspaceId), currency);
  const nameOf = await categoryNames(tx, workspaceId);
  const missing = new Set<string>();
  const converted = (amount: Parameters<typeof convert>[0], of: string, date: string) => {
    const result = convert(amount, of, date);
    if (!result && !isZero(amount)) missing.add(of);
    return result ?? sum([]);
  };
  const money = (values: Parameters<typeof sum>[0]) => toMoney(sum(values), currency);
  const inPeriod = (date: string | null) => date !== null && date >= from && date <= to;

  const flows = categoryTotals(
    (await postedFlows(tx, workspaceId, from, to)) as FlowGroup[],
    currency,
    convert,
  );
  flows.missing.forEach((of) => missing.add(of));
  const sections: ReportSection[] = [];

  let difference: string | null = null;
  if (isBusiness) {
    const issued = await tx
      .select()
      .from(invoices)
      .where(
        and(
          eq(invoices.workspaceId, workspaceId),
          eq(invoices.status, 'issued'),
          isNull(invoices.deletedAt),
          gte(invoices.issueDate, from),
          lte(invoices.issueDate, to),
        ),
      );
    const lines = issued.length
      ? await tx
          .select()
          .from(invoiceLines)
          .where(
            inArray(
              invoiceLines.invoiceId,
              issued.map((i) => i.id),
            ),
          )
          .orderBy(asc(invoiceLines.position))
      : [];
    const linesOf = new Map<string, typeof lines>();
    for (const item of lines) {
      const list = linesOf.get(item.invoiceId);
      if (list) list.push(item);
      else linesOf.set(item.invoiceId, [item]);
    }
    type Amount = ReturnType<typeof converted>;
    const byRate = new Map<
      string,
      Record<'saleBase' | 'saleTax' | 'buyBase' | 'buyTax', Amount[]>
    >();
    for (const invoice of issued) {
      // The same sums that are printed on the invoice.
      for (const { rate, base, amount } of invoiceTotals(
        linesOf.get(invoice.id) ?? [],
        invoice.currency,
      ).taxes) {
        const row = byRate.get(rate) ?? { saleBase: [], saleTax: [], buyBase: [], buyTax: [] };
        byRate.set(rate, row);
        const sale = invoice.direction === 'sale';
        row[sale ? 'saleBase' : 'buyBase'].push(
          converted(base, invoice.currency, invoice.issueDate),
        );
        row[sale ? 'saleTax' : 'buyTax'].push(
          converted(amount, invoice.currency, invoice.issueDate),
        );
      }
    }
    const rates = [...byRate].sort(([a], [b]) => compare(b, a));
    const all = (key: 'saleBase' | 'saleTax' | 'buyBase' | 'buyTax') =>
      money(rates.flatMap(([, row]) => row[key]));
    const [saleTax, buyTax] = [all('saleTax'), all('buyTax')];
    difference = toMoney(sum([saleTax]).minus(buyTax), currency);
    sections.push(
      section(
        'Tax on invoices',
        [
          col('Rate', 'percent'),
          col('Sales before tax'),
          col('Tax on sales'),
          col('Purchases before tax'),
          col('Tax on purchases'),
        ],
        [
          ...rates.map(([rate, row]) =>
            line(
              rate,
              money(row.saleBase),
              money(row.saleTax),
              money(row.buyBase),
              money(row.buyTax),
            ),
          ),
          total(null, all('saleBase'), saleTax, all('buyBase'), buyTax),
        ],
        'By invoice date, whether paid or not. Drafts and void invoices are left out.',
      ),
    );
  }

  sections.push(
    section(
      'Income by category',
      [col('Category', 'text'), col('Amount')],
      [
        ...[...flows.income]
          .filter(([, amount]) => !isZero(amount))
          .sort((a, b) => compare(b[1], a[1]))
          .map(([id, amount]) => line(nameOf(id), amount)),
        total('Total', flows.totals.income),
      ],
      isBusiness
        ? 'By the day the money arrived, tax included.'
        : 'By the day the money arrived. Dividends paid into an account are part of this.',
    ),
  );

  const investments = (await loadInvestments(tx, workspaceId))
    .map((investment) => {
      const days = investmentIncome(investment.events, from, to);
      return {
        name: investment.name,
        gain: days.map((d) => converted(d.gain, investment.currency, d.date)),
        dividends: days.map((d) => converted(d.dividends, investment.currency, d.date)),
        any: days.length > 0,
      };
    })
    .filter((i) => i.any);
  if (investments.length > 0) {
    sections.push(
      section(
        'Investments',
        [col('Investment', 'text'), col('Gain or loss from sales'), col('Dividends')],
        [
          ...investments.map((i) => line(i.name, money(i.gain), money(i.dividends))),
          total(
            'Total',
            money(investments.flatMap((i) => i.gain)),
            money(investments.flatMap((i) => i.dividends)),
          ),
        ],
        'After fees. The cost of units sold is their average cost.',
      ),
    );
  }

  const sold = (await loadAssets(tx, workspaceId))
    .filter((asset) => inPeriod(asset.soldOn))
    .map((asset) => {
      // Both at the rate of the day of sale, so the gain is that of the sale itself.
      const cost = money([converted(asset.cost, asset.currency, asset.soldOn!)]);
      const price = money([converted(asset.salePrice ?? '0', asset.currency, asset.soldOn!)]);
      return { name: asset.name, on: asset.soldOn, cost, price };
    });
  if (sold.length > 0) {
    const [cost, price] = [money(sold.map((s) => s.cost)), money(sold.map((s) => s.price))];
    sections.push(
      section(
        'Assets sold',
        [
          col('Asset', 'text'),
          col('Sold on', 'date'),
          col('Cost'),
          col('Sale price'),
          col('Gain or loss'),
        ],
        [
          ...sold.map((s) =>
            line(s.name, s.on, s.cost, s.price, money([sum([s.price]).minus(s.cost)])),
          ),
          total('Total', null, cost, price, money([sum([price]).minus(cost)])),
        ],
      ),
    );
  }

  const interest = (await loadLoans(tx, workspaceId))
    .map((loan) => ({
      name: loan.name,
      amounts: loan.entries
        .filter((e) => inPeriod(e.date) && !isZero(e.interest))
        .map((e) => converted(e.interest, loan.currency, e.date)),
    }))
    .filter((loan) => loan.amounts.length > 0);
  if (interest.length > 0) {
    sections.push(
      section(
        'Loan interest paid',
        [col('Loan', 'text'), col('Interest')],
        [
          ...interest.map((loan) => line(loan.name, money(loan.amounts))),
          total('Total', money(interest.flatMap((loan) => loan.amounts))),
        ],
      ),
    );
  }
  return {
    headline:
      difference === null
        ? { label: 'Income received', amount: flows.totals.income }
        : { label: 'Tax on sales minus tax on purchases', amount: difference },
    chart: null,
    sections,
    missingRates: [...missing].sort(),
  };
}

const builders = { income, 'cash-flow': cashFlowReport, 'net-worth': worth, tax };

export const reportRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);

  app.get(
    '/:kind',
    {
      preHandler: requireWorkspace('records:read'),
      schema: {
        tags: ['reports'],
        summary: 'A report for a period, in the main currency',
        params: inWorkspace.extend({ kind: z.enum(REPORT_KINDS) }),
        querystring: reportQuerySchema,
        response: ok(reportSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId, kind: workspaceKind } = currentWorkspace(request);
      const { kind } = request.params;
      const { from } = request.query;
      const today = await todayFor(db, userId);
      if (from > today) throw invalid('from', 'Choose today or an earlier date');
      const to = request.query.to > today ? today : request.query.to;
      // One snapshot, so the parts of a report agree with each other.
      const data = await db.transaction(
        async (tx) => ({
          currency: await baseCurrency(tx, workspaceId),
          ...(await builders[kind]({
            tx,
            workspaceId,
            isBusiness: workspaceKind === 'business',
            from,
            to,
            asked: request.query.to,
          })),
        }),
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
      return { data: { kind, from, to, compared: null, ...data } };
    },
  );
};
