import { addDays, addMonths, todayIn } from '@finora/finance';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workspaceMemberships } from '../src/db/schema';
import { createHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const today = todayIn('Europe/Lisbon');
const day = (offset: number) => addDays(today, offset);
const month = today.slice(0, 7);

async function person() {
  const l = await h.ledger();
  const { browser, at } = l;
  const bill = (change: object = {}) => l.must(browser.post(at('/bills'), billBody(change)));
  const pay = (
    id: string,
    accountId: string,
    change: object = {},
    headers?: Record<string, string>,
  ) =>
    browser.post(
      at(`/bills/${id}/payments`),
      { dueDate: today, accountId, amount: '50', date: today, ...change },
      headers,
    );
  const bills = async () => (await browser.get(at('/bills'))).body.data;
  const goal = (change: object = {}) =>
    l.must(
      browser.post(at('/goals'), { name: 'Trip', target: '1000', currency: 'EUR', ...change }),
    );
  const contribute = (
    id: string,
    amount: string,
    direction = 'add',
    headers?: Record<string, string>,
  ) => browser.post(at(`/goals/${id}/contributions`), { direction, amount, date: today }, headers);
  const budget = (categoryId: string, amount: string | null, from = month) =>
    browser.put(at('/budgets'), { categoryId, month: from, amount });
  const budgets = async (of = month) => (await browser.get(at(`/budgets?month=${of}`))).body.data;
  const notices = async () => (await browser.get(at('/notifications'))).body.data;
  return { ...l, bill, pay, bills, goal, contribute, budget, budgets, notices };
}
const billBody = (change: object = {}) => ({
  kind: 'bill',
  name: 'Rent',
  amount: '50',
  currency: 'EUR',
  unit: 'month',
  nextDue: today,
  ...change,
});

describe('budgets', () => {
  it('compares each budget with spending, less refunds', async () => {
    const p = await person();
    const { id } = await p.account();
    const [food, travel] = [await p.category('Groceries'), await p.category('Travel')];
    await p.budget(food, '100', '2026-01');
    await p.record(id, { amount: '130', categoryId: food });
    await p.record(id, { kind: 'refund', amount: '10', categoryId: food });
    await p.record(id, { amount: '500', categoryId: food, date: '2026-02-01' });
    await p.record(id, { amount: '7', categoryId: travel });
    await p.record(id, { amount: '3' });
    const view = await p.budgets('2026-01');
    expect(view.items).toEqual([
      {
        categoryId: food,
        name: 'Groceries',
        amount: '100.00',
        spent: '120.00',
        remaining: '-20.00',
        used: 1.2,
      },
    ]);
    expect(view.total).toMatchObject({ amount: '100.00', spent: '120.00', remaining: '-20.00' });
    expect(view.unbudgeted).toEqual([
      { categoryId: travel, name: 'Travel', amount: '7.00' },
      { categoryId: null, name: null, amount: '3.00' },
    ]);
  });

  it('applies from its month on and leaves earlier months alone', async () => {
    const p = await person();
    const food = await p.category('Groceries');
    await p.budget(food, '100', '2026-01');
    await p.budget(food, '150', '2026-03');
    await p.budget(food, null, '2026-05');
    const amounts = [];
    for (const m of ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-09']) {
      amounts.push((await p.budgets(m)).items[0]?.amount ?? null);
    }
    expect(amounts).toEqual([null, '100.00', '100.00', '150.00', '150.00', null, null]);
  });

  it('refuses income categories, bad amounts and unknown categories', async () => {
    const p = await person();
    expect((await p.budget(await p.category('Salary'), '100')).body.error.fields).toHaveProperty(
      'categoryId',
    );
    expect(
      (await p.budget(await p.category('Groceries'), '1.001')).body.error.fields,
    ).toHaveProperty('amount');
    expect((await p.budget(await p.category('Groceries'), '0')).status).toBe(422);
    expect((await p.budget(randomUUID(), '1')).status).toBe(422);
  });

  it('keeps its currency when the main currency changes', async () => {
    const p = await person();
    await p.budget(await p.category('Groceries'), '100', '2026-01');
    await p.browser.patch(p.at(''), { baseCurrency: 'USD' });
    expect(await p.budgets('2026-01')).toMatchObject({ items: [], missingRates: ['EUR'] });
    await p.browser.put(p.at('/exchange-rates'), {
      fromCurrency: 'EUR',
      toCurrency: 'USD',
      rate: '1.1',
      date: '2026-01-01',
    });
    expect((await p.budgets('2026-01')).items[0].amount).toBe('110.00');
  });
});

describe('savings goals', () => {
  it('adds up contributions without moving account balances', async () => {
    const p = await person();
    const account = await p.account();
    const goal = await p.goal({ targetDate: addMonths(today, 4) });
    expect(goal).toMatchObject({ saved: '0.00', progress: 0, monthly: '250.00' });
    await p.contribute(goal.id, '400');
    const { body } = await p.contribute(goal.id, '100', 'take');
    expect(body.data).toMatchObject({
      saved: '300.00',
      remaining: '700.00',
      progress: 0.3,
      reached: false,
    });
    expect(await p.balance(account.id)).toBe('100.00');
  });

  it('never lets savings fall below zero, even with simultaneous withdrawals', async () => {
    const p = await person();
    const { id } = await p.goal();
    await p.contribute(id, '100');
    const results = await Promise.all([
      p.contribute(id, '70', 'take'),
      p.contribute(id, '70', 'take'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    const { body } = await p.browser.get(p.at(`/goals/${id}/contributions`));
    const first = body.data.find((c: { amount: string }) => c.amount === '100.00');
    const removal = await p.browser.delete(p.at(`/goals/${id}/contributions/${first.id}`));
    expect(removal.body.error.code).toBe('NEGATIVE_SAVINGS');
  });

  it('counts a repeated contribution once', async () => {
    const p = await person();
    const [a, b] = [await p.goal(), await p.goal({ name: 'Car' })];
    const headers = { 'idempotency-key': randomUUID() };
    await p.contribute(a.id, '10', 'add', headers);
    expect((await p.contribute(a.id, '10', 'add', headers)).body.data.saved).toBe('10.00');
    expect((await p.contribute(b.id, '10', 'add', headers)).status).toBe(409);
  });

  it('validates, archives and deletes', async () => {
    const p = await person();
    expect(
      (
        await p.browser.post(p.at('/goals'), {
          name: 'X',
          target: '1',
          currency: 'EUR',
          targetDate: today,
        })
      ).status,
    ).toBe(422);
    const { id } = await p.goal();
    const patch = (body: object) => p.browser.patch(p.at(`/goals/${id}`), body);
    expect((await patch({ archived: true, version: 1 })).body.data.archived).toBe(true);
    expect((await p.contribute(id, '1')).body.error.code).toBe('GOAL_ARCHIVED');
    expect((await patch({ name: 'Old tab', version: 1 })).status).toBe(409);
    expect((await p.browser.delete(p.at(`/goals/${id}?version=2`))).status).toBe(204);
    expect((await p.browser.get(p.at('/goals'))).body.data).toEqual([]);
  });
});

describe('bills', () => {
  it('records money only when a payment is confirmed', async () => {
    const p = await person();
    const account = await p.account();
    const housing = await p.category('Housing');
    const bill = await p.bill({ categoryId: housing, accountId: account.id });
    expect(bill).toMatchObject({ nextDue: today, overdueCount: 0, active: true });
    expect(await p.balance(account.id)).toBe('100.00');
    const paid = await p.pay(bill.id, account.id, { amount: '52.30' });
    expect(paid.body.data.nextDue).toBe(addMonths(today, 1));
    expect(await p.balance(account.id)).toBe('47.70');
    const { body } = await p.browser.get(p.at('/transactions'));
    expect(body.data).toMatchObject([
      { description: 'Rent', amount: '-52.30', categoryName: 'Housing' },
    ]);
    expect((await p.browser.get(p.at(`/bills/${bill.id}/payments`))).body.data).toMatchObject([
      { dueDate: today, status: 'paid', amount: '52.30', paidOn: today },
    ]);
  });

  it('pays a due date once, however the requests arrive', async () => {
    const p = await person();
    const account = await p.account();
    const bill = await p.bill();
    const results = await Promise.all([
      p.pay(bill.id, account.id),
      p.pay(bill.id, account.id),
      p.pay(bill.id, account.id),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await p.balance(account.id)).toBe('50.00');
    const headers = { 'idempotency-key': randomUUID() };
    const next = { dueDate: addMonths(today, 1) };
    expect((await p.pay(bill.id, account.id, next, headers)).status).toBe(201);
    expect((await p.pay(bill.id, account.id, next, headers)).status).toBe(201);
    expect(await p.balance(account.id)).toBe('0.00');
  });

  it('is due again when its transaction is deleted', async () => {
    const p = await person();
    const account = await p.account();
    const bill = await p.bill();
    await p.pay(bill.id, account.id);
    const entry = (await p.browser.get(p.at('/transactions'))).body.data[0];
    const edit = (change: object) =>
      p.browser.put(p.at(`/transactions/${entry.id}`), {
        ...p.entry(account.id, { date: today, ...change }),
        version: 1,
      });
    expect((await edit({ kind: 'income' })).body.error.fields).toHaveProperty('kind');
    const [payment] = (await p.browser.get(p.at(`/bills/${bill.id}/payments`))).body.data;
    expect(
      (await p.browser.delete(p.at(`/bills/${bill.id}/payments/${payment.id}`))).body.error.code,
    ).toBe('HAS_TRANSACTION');
    expect((await p.browser.delete(p.at(`/transactions/${entry.id}?version=1`))).status).toBe(204);
    expect((await p.bills()).items[0].nextDue).toBe(today);
    expect((await p.pay(bill.id, account.id)).status).toBe(201);
  });

  it('closes and reopens a date without recording money', async () => {
    const p = await person();
    const account = await p.account();
    const bill = await p.bill();
    const settle = (dueDate: string, status: string) =>
      p.browser.put(p.at(`/bills/${bill.id}/payments`), { dueDate, status });
    expect((await settle(today, 'skipped')).body.data.nextDue).toBe(addMonths(today, 1));
    expect((await settle(today, 'paid')).body.error.code).toBe('ALREADY_HANDLED');
    expect((await settle(day(1), 'paid')).body.error.fields).toHaveProperty('dueDate');
    const [payment] = (await p.browser.get(p.at(`/bills/${bill.id}/payments`))).body.data;
    expect((await p.browser.delete(p.at(`/bills/${bill.id}/payments/${payment.id}`))).status).toBe(
      204,
    );
    expect((await p.bills()).items[0].nextDue).toBe(today);
    expect(await p.balance(account.id)).toBe('100.00');
  });

  it('counts overdue dates and moves the schedule when asked', async () => {
    const p = await person();
    const bill = await p.bill({ unit: 'week', nextDue: day(-15) });
    expect(bill).toMatchObject({ nextDue: day(-15), overdueCount: 3 });
    const put = (change: object, version: number) =>
      p.browser.put(p.at(`/bills/${bill.id}`), {
        ...billBody({ unit: 'week', nextDue: day(-15), ...change }),
        version,
      });
    const renamed = await put({ name: 'Cleaning' }, 1);
    expect(renamed.body.data).toMatchObject({ name: 'Cleaning', overdueCount: 3, version: 2 });
    expect((await put({ nextDue: day(2) }, 2)).body.data).toMatchObject({
      nextDue: day(2),
      overdueCount: 0,
    });
    expect((await put({}, 2)).status).toBe(409);
    expect((await put({ nextDue: day(-800) }, 3)).body.error.fields).toHaveProperty('nextDue');
  });

  it('keeps the original day when only the details of a month-end bill change', async () => {
    const p = await person();
    // The latest 31 January: a short February follows, then March must return to the 31st.
    const year = Number(today.slice(0, 4)) - (today < `${today.slice(0, 4)}-01-31` ? 1 : 0);
    const start = `${year}-01-31`;
    const bill = await p.bill({ nextDue: start });
    await p.browser.put(p.at(`/bills/${bill.id}/payments`), { dueDate: start, status: 'paid' });
    const second = addMonths(start, 1);
    const edited = await p.browser.put(p.at(`/bills/${bill.id}`), {
      ...billBody({ nextDue: second, amount: '60' }),
      version: 1,
    });
    expect(edited.body.data.nextDue).toBe(second);
    const after = await p.browser.put(p.at(`/bills/${bill.id}/payments`), {
      dueDate: second,
      status: 'paid',
    });
    expect(after.body.data.nextDue).toBe(addMonths(start, 2));
  });

  it('ends one-off bills, and stops and resumes others', async () => {
    const p = await person();
    const account = await p.account();
    const once = await p.bill({ unit: 'once' });
    expect((await p.pay(once.id, account.id)).body.data.nextDue).toBeNull();
    const bill = await p.bill({ nextDue: day(-1) });
    const set = (active: boolean, version: number) =>
      p.browser.patch(p.at(`/bills/${bill.id}`), { active, version });
    expect((await set(false, 1)).body.data).toMatchObject({ active: false, overdueCount: 0 });
    expect((await p.pay(bill.id, account.id, { dueDate: day(-1) })).body.error.code).toBe(
      'BILL_STOPPED',
    );
    expect((await set(true, 2)).body.data.overdueCount).toBe(1);
  });

  it.each([
    [{ kind: 'subscription', unit: 'once' }, 'unit'],
    [{ every: 0 }, 'every'],
    [{ endsOn: '2000-01-01' }, 'endsOn'],
    [{ amount: '1.999' }, 'amount'],
    [{ accountId: randomUUID() }, 'accountId'],
  ])('rejects %j', async (change, field) => {
    const p = await person();
    const { status, body } = await p.browser.post(p.at('/bills'), billBody(change));
    expect([status, Object.keys(body.error.fields)]).toEqual([422, [field]]);
  });

  it('averages subscriptions per month and forgets removed accounts and categories', async () => {
    const p = await person();
    const account = await p.account();
    const pets = await p.must(
      p.browser.post(p.at('/categories'), { name: 'Pets', kind: 'expense' }),
    );
    const bill = await p.bill({
      kind: 'subscription',
      unit: 'year',
      amount: '120',
      accountId: account.id,
      categoryId: pets.id,
    });
    await p.bill({ kind: 'subscription', amount: '5.50', currency: 'USD' });
    expect(await p.bills()).toMatchObject({
      monthlyCost: { bill: '0.00', subscription: '10.00' },
      missingRates: ['USD'],
    });
    await p.budget(pets.id, '20');
    expect((await p.browser.delete(p.at(`/categories/${pets.id}`))).status).toBe(204);
    expect((await p.browser.delete(p.at(`/accounts/${account.id}?version=1`))).status).toBe(204);
    const after = (await p.bills()).items.find((b: { id: string }) => b.id === bill.id);
    expect(after).toMatchObject({ accountId: null, categoryId: null });
    expect((await p.budgets()).items).toEqual([]);
  });

  it('settles paying a bill and deleting its account at the same moment', async () => {
    const p = await person();
    for (let round = 0; round < 8; round++) {
      const account = await p.account({ name: `Account ${round}` });
      const bill = await p.bill({ accountId: account.id });
      const [paid, removed] = await Promise.all([
        p.pay(bill.id, account.id),
        p.browser.delete(p.at(`/accounts/${account.id}?version=1`)),
      ]);
      // Exactly one of them wins, and neither runs into a deadlock.
      expect([
        [201, 409],
        [422, 204],
      ]).toContainEqual([paid.status, removed.status]);
    }
  });

  it('keeps payments when the bill is deleted', async () => {
    const p = await person();
    const account = await p.account();
    const bill = await p.bill();
    await p.pay(bill.id, account.id);
    expect((await p.browser.delete(p.at(`/bills/${bill.id}?version=1`))).status).toBe(204);
    expect((await p.bills()).items).toEqual([]);
    expect(await p.balance(account.id)).toBe('50.00');
  });
});

describe('calendar', () => {
  it('collects a month of bills, goals, pending entries and totals', async () => {
    const p = await person();
    const { id } = await p.account();
    await p.record(id, { kind: 'income', amount: '20' });
    await p.record(id, { amount: '5' });
    await p.record(id, {
      amount: '9',
      date: '2090-01-15',
      status: 'pending',
      description: 'Later',
    });
    const next = addMonths(today, 1);
    const bill = await p.bill();
    await p.browser.put(p.at(`/bills/${bill.id}/payments`), { dueDate: today, status: 'skipped' });
    await p.goal({ targetDate: next });
    const get = async (m: string) => (await p.browser.get(p.at(`/calendar?month=${m}`))).body.data;
    expect((await get('2026-01')).days).toEqual([
      { date: '2026-01-10', income: '20.00', expenses: '5.00' },
    ]);
    expect((await get(month)).bills).toMatchObject([{ date: today, status: 'skipped' }]);
    expect(await get(next.slice(0, 7))).toMatchObject({
      bills: [{ date: next, status: 'due' }],
      goals: [{ name: 'Trip', date: next }],
    });
    expect((await get('2090-01')).pending).toMatchObject([
      { description: 'Later', amount: '-9.00' },
    ]);
  });
});

describe('notifications', () => {
  it('announces what matters, once, and withdraws what no longer applies', async () => {
    const p = await person();
    const account = await p.account({ openingBalance: '5000' });
    const food = await p.category('Groceries');
    const overdue = await p.bill({ name: 'Power', unit: 'once', nextDue: day(-2) });
    await p.bill({ name: 'Water', unit: 'once', nextDue: day(3) });
    await p.bill({ name: 'Too early', unit: 'once', nextDue: day(4) });
    await p.budget(food, '100');
    await p.record(account.id, { amount: '85', date: today, categoryId: food });
    const goal = await p.goal({ target: '10' });
    await p.contribute(goal.id, '10');
    const types = async () => (await p.notices()).items.map((n: { type: string }) => n.type).sort();
    expect(await types()).toEqual(['bill_due', 'bill_overdue', 'budget_near', 'goal_reached']);
    const [again] = await Promise.all([p.notices(), p.notices(), p.notices()]);
    expect(again.unread).toBe(4);

    await p.pay(overdue.id, account.id, { dueDate: day(-2) });
    await p.record(account.id, { amount: '40', date: today, categoryId: food });
    expect(await types()).toEqual(['bill_due', 'budget_over', 'goal_reached']);

    const { items } = await p.notices();
    const over = items.find((n: { type: string }) => n.type === 'budget_over');
    expect(over.data).toMatchObject({ name: 'Groceries', amount: '-25.00', currency: 'EUR' });
    await p.browser.post(p.at('/notifications/read'), { ids: [over.id] });
    expect((await p.notices()).unread).toBe(2);
    await p.browser.post(p.at('/notifications/read'), {});
    expect(await p.notices()).toMatchObject({
      unread: 0,
      items: [{ read: true }, { read: true }, { read: true }],
    });
  });
});

describe('access', () => {
  it('hides plans from other people and lets viewers only read', async () => {
    const [owner, other] = [await person(), await person()];
    const account = await owner.account();
    const [bill, goal] = [await owner.bill(), await owner.goal()];
    const reads = [
      '/budgets',
      '/goals',
      `/goals/${goal.id}/contributions`,
      '/bills',
      `/bills/${bill.id}/payments`,
      '/calendar',
      '/notifications',
    ];
    const attempts = (p: typeof owner) => [
      p.browser.put(owner.at('/budgets'), { categoryId: randomUUID(), month, amount: '1' }),
      p.browser.post(owner.at('/goals'), { name: 'X', target: '1', currency: 'EUR' }),
      p.browser.post(owner.at(`/goals/${goal.id}/contributions`), {
        direction: 'add',
        amount: '1',
        date: today,
      }),
      p.browser.post(owner.at('/bills'), billBody()),
      p.browser.post(owner.at(`/bills/${bill.id}/payments`), {
        dueDate: today,
        accountId: account.id,
        amount: '1',
        date: today,
      }),
      p.browser.delete(owner.at(`/bills/${bill.id}?version=1`)),
    ];
    for (const path of reads)
      expect((await other.browser.get(owner.at(path))).status, path).toBe(404);
    for (const attempt of attempts(other)) expect((await attempt).status).toBe(404);
    expect((await other.browser.get(other.at(`/bills/${bill.id}/payments`))).status).toBe(404);
    expect((await other.pay(bill.id, account.id)).status).toBe(404);
    expect((await other.contribute(goal.id, '1')).status).toBe(404);

    await h.db
      .insert(workspaceMemberships)
      .values({ workspaceId: owner.workspaceId, userId: other.userId, role: 'viewer' });
    for (const path of reads)
      expect((await other.browser.get(owner.at(path))).status, path).toBe(200);
    for (const attempt of attempts(other)) expect((await attempt).status).toBe(403);
    expect((await other.browser.post(owner.at('/notifications/read'), {})).status).toBe(204);
    expect((await owner.notices()).unread).toBe(1);
  });
});
