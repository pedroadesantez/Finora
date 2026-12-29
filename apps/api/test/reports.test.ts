import { addDays, addMonths, lastDay, todayIn } from '@finora/finance';
import type { Report } from '@finora/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workspaceMemberships } from '../src/db/schema';
import { createHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const today = todayIn('Europe/Lisbon');
const thisMonth = today.slice(0, 7);
const start = `${thisMonth}-01`;
const end = lastDay(thisMonth);
/** A day in the month before this one. */
const before = addMonths(start, -1);

type Browser = Awaited<ReturnType<Harness['ledger']>>['browser'];
function reader(browser: Browser, workspaceId: string) {
  const at = (path: string) => `/workspaces/${workspaceId}${path}`;
  const get = async (path: string) => (await browser.get(at(path))).body.data;
  const report = async (kind: string, from = start, to = end): Promise<Report> => {
    const { status, body } = await browser.get(at(`/reports/${kind}?from=${from}&to=${to}`));
    if (status !== 200) throw new Error(JSON.stringify(body));
    return body.data;
  };
  const must = async (path: string, body: object, status = 201) => {
    const result = await browser.post(at(path), body);
    if (result.status !== status) throw new Error(JSON.stringify(result.body));
    return result.body.data;
  };
  return { at, get, report, must };
}
/** Rows of a section by their first cell. */
const table = (report: Report, title: string) => {
  const section = report.sections.find((s) => s.title === title);
  if (!section) throw new Error(`No section ${title}`);
  return Object.fromEntries(
    section.rows.map(({ cells: [name, ...rest] }) => [name ?? 'Total', rest]),
  );
};

describe('personal reports', () => {
  it('show the same figures as the rest of the app', async () => {
    const l = await h.ledger();
    const r = reader(l.browser, l.workspaceId);
    const openingDate = addDays(before, -5);
    const main = await l.account({ openingBalance: '1000', openingDate });
    const card = await l.account({
      name: 'Card',
      type: 'credit_card',
      openingBalance: '-50',
      openingDate,
    });
    const groceries = await l.category('Groceries');
    await l.record(main.id, { date: before, amount: '30', categoryId: groceries });
    await l.record(main.id, { date: start, amount: '45.10', categoryId: groceries });
    await l.record(main.id, { date: start, amount: '5.10', kind: 'refund', categoryId: groceries });
    await l.record(main.id, { date: start, amount: '7' });
    await l.record(main.id, {
      date: start,
      amount: '200',
      kind: 'income',
      categoryId: await l.category('Salary'),
    });
    await l.must(l.browser.post(l.at('/transfers'), l.move(main.id, card.id, { date: start })));

    const fund = await r.must('/investments', { name: 'Fund', type: 'fund', currency: 'EUR' });
    const trade = (body: object) =>
      r.must(`/investments/${fund.id}/entries`, { accountId: main.id, ...body });
    await trade({ kind: 'buy', date: before, quantity: '10', amount: '100' });
    await trade({ kind: 'sell', date: start, quantity: '5', amount: '80', fees: '1' });
    await trade({ kind: 'dividend', date: start, quantity: null, amount: '8', fees: '2' });
    const car = await r.must('/assets', {
      name: 'Car',
      type: 'vehicle',
      currency: 'EUR',
      acquiredOn: before,
      cost: '300',
      accountId: main.id,
    });
    await r.must(`/assets/${car.id}/sale`, {
      date: start,
      price: '250',
      accountId: main.id,
      version: car.version,
    });
    const loan = await r.must('/loans', {
      name: 'Loan',
      type: 'personal',
      currency: 'EUR',
      amount: '500',
      startsOn: start,
      accountId: main.id,
    });
    await r.must(`/loans/${loan.id}/entries`, {
      kind: 'payment',
      date: start,
      amount: '60',
      interest: '10',
      accountId: main.id,
    });

    const flow = (await r.get(`/dashboard?month=${thisMonth}`)).flow;
    const income = await r.report('income');
    expect(income.headline.amount).toBe(flow.net);
    expect(table(income, 'Income')['Total']![0]).toBe(flow.income);
    expect(table(income, 'Expenses')).toMatchObject({
      Groceries: ['40.00', '30.00', expect.any(String)],
      Total: [flow.expenses, '30.00', expect.any(String)],
    });
    expect(income.compared!.from).toBe(before);
    expect(income.chart!.points).toEqual([
      { month: thisMonth, income: flow.income, expenses: flow.expenses, net: flow.net },
    ]);

    // Every line of the cash flow, ending at what the accounts really hold.
    const cash = await r.report('cash-flow');
    const accounts: { balance: string }[] = await r.get('/accounts');
    const held = accounts.reduce((sum, a) => sum + Number(a.balance), 0).toFixed(2);
    expect(cash.headline.amount).toBe(held);
    expect(table(cash, 'What changed')).toEqual({
      'In accounts at the start': ['520.00'],
      Income: ['206.00'],
      'Expenses, less refunds': ['-57.00'],
      'Investments bought and sold': ['79.00'],
      'Assets bought and sold': ['250.00'],
      'Loans received and repaid': ['440.00'],
      'In accounts at the end': [held],
    });

    const worth = await r.report('net-worth');
    const now = (await r.get('/net-worth')).today;
    expect(worth.headline.amount).toBe(now.net);
    expect(table(worth, 'What you own')['Total']![1]).toBe(now.owned);
    expect(table(worth, 'What you owe')['Loans']).toEqual(['0.00', '440.00', '440.00']);

    const tax = await r.report('tax');
    expect(tax.sections.map((s) => s.title)).toEqual([
      'Income by category',
      'Investments',
      'Assets sold',
      'Loan interest paid',
    ]);
    // 79 received for units that cost 50.
    expect(table(tax, 'Investments')['Fund']).toEqual(['29.00', '6.00']);
    expect(table(tax, 'Assets sold')['Car']).toEqual([start, '300.00', '250.00', '-50.00']);
    expect(table(tax, 'Loan interest paid')['Total']).toEqual(['10.00']);
    // Nothing of this month appears in a report about the one before.
    expect((await r.report('tax', before, lastDay(before.slice(0, 7)))).sections).toHaveLength(1);
  });

  it('name currencies without a rate instead of guessing', async () => {
    const l = await h.ledger();
    const r = reader(l.browser, l.workspaceId);
    const dollars = await l.account({ currency: 'USD', openingDate: before });
    await l.record(dollars.id, { date: start });
    for (const kind of ['income', 'cash-flow', 'net-worth']) {
      const report = await r.report(kind);
      expect([report.headline.amount, report.missingRates]).toEqual(['0.00', ['USD']]);
    }
  });

  it('end today and refuse impossible periods', async () => {
    const l = await h.ledger();
    const r = reader(l.browser, l.workspaceId);
    expect((await r.report('income', start, `${today.slice(0, 4)}-12-31`)).to).toBe(today);
    const status = async (kind: string, from: string, to: string) =>
      (await l.browser.get(r.at(`/reports/${kind}?from=${from}&to=${to}`))).status;
    expect(await status('income', '2026-02-01', '2026-01-01')).toBe(422);
    expect(await status('income', addDays(today, 1), addDays(today, 2))).toBe(422);
    expect(await status('income', '2010-01-01', '2020-01-01')).toBe(422);
    expect(await status('income', '2011-01-01', '2020-12-31')).toBe(200);
    expect(await status('income', '2026-02-30', '2026-03-01')).toBe(422);
    expect(await status('secrets', start, end)).toBe(422);
  });
});

describe('business reports', () => {
  it('split tax by rate and agree with the summary on Home', async () => {
    const person = await h.signedInUser();
    const { browser } = person;
    const { id } = (await browser.post('/workspaces', { name: 'Studio', baseCurrency: 'EUR' })).body
      .data;
    const r = reader(browser, id);
    const contact = await r.must('/contacts', {
      name: 'Acme',
      isCustomer: true,
      isSupplier: true,
      email: null,
    });
    const invoice = async (change: object, issue = true) => {
      const draft = await r.must('/invoices', {
        direction: 'sale',
        contactId: contact.id,
        currency: 'EUR',
        issueDate: start,
        dueDate: end,
        lines: [
          { description: 'Work', quantity: '3', unitPrice: '33.35', taxRate: '23' },
          { description: 'Book', quantity: '1', unitPrice: '19.99', taxRate: '6' },
        ],
        ...change,
      });
      if (issue) await r.must(`/invoices/${draft.id}/issue`, { version: draft.version }, 200);
    };
    await invoice({});
    await invoice(
      { lines: [{ description: 'x', quantity: '1', unitPrice: '1000', taxRate: '23' }] },
      false,
    );
    await invoice(
      {
        direction: 'purchase',
        number: 'A1',
        lines: [{ description: 'Paper', quantity: '1', unitPrice: '10', taxRate: '23' }],
      },
      false,
    );
    const account = await r.must('/accounts', {
      name: 'Bank',
      type: 'checking',
      currency: 'EUR',
      openingBalance: '100',
      openingDate: before,
    });
    await r.must('/transactions', {
      kind: 'contribution',
      accountId: account.id,
      amount: '40',
      date: start,
      description: 'Mine',
    });

    const tax = await r.report('tax');
    const summary = await r.get(`/business/summary?from=${start}&to=${end}`);
    expect(table(tax, 'Tax on invoices')).toEqual({
      '23': ['100.05', '23.01', '10.00', '2.30'],
      '6': ['19.99', '1.20', '0.00', '0.00'],
      Total: [summary.sales.net, summary.sales.tax, summary.purchases.net, summary.purchases.tax],
    });
    expect(tax.headline.amount).toBe(summary.taxDifference);
    expect(table(await r.report('cash-flow'), 'What changed')).toMatchObject({
      'Put in by the owner': ['40.00'],
      'In accounts at the end': ['140.00'],
    });
    const worth = await r.report('net-worth');
    expect(worth.headline.amount).toBe((await r.get('/net-worth')).today.net);
    expect(table(worth, 'What you own')['Unpaid by customers']![1]).toBe('144.25');
  });
});

it('hides reports from other people and shows them to viewers', async () => {
  const owner = await h.ledger();
  const other = await h.ledger();
  const read = async (kind: string) =>
    (await other.browser.get(owner.at(`/reports/${kind}?from=${start}&to=${end}`))).status;
  const all = () => Promise.all(['income', 'cash-flow', 'net-worth', 'tax'].map(read));
  expect(await all()).toEqual([404, 404, 404, 404]);
  await h.db
    .insert(workspaceMemberships)
    .values({ workspaceId: owner.workspaceId, userId: other.userId, role: 'viewer' });
  expect(await all()).toEqual([200, 200, 200, 200]);
});
