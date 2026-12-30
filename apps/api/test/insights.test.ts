import { addDays, addMonths, daysBetween, firstDay, todayIn } from '@finora/finance';
import type { Forecast, Insights, RuleMatch } from '@finora/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workspaceMemberships } from '../src/db/schema';
import { createHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const today = todayIn('Europe/Lisbon');
/** A day in the month `n` before this one. */
const back = (n: number, day = 3) => addDays(firstDay(addMonths(today, -n).slice(0, 7)), day - 1);

async function person() {
  const l = await h.ledger();
  const { browser, at } = l;
  const get = async (path: string) => (await browser.get(at(path))).body.data;
  const rule = (match: string, categoryId: string) =>
    browser.post(at('/category-rules'), { match, categoryId });
  const matches = (): Promise<RuleMatch[]> => get('/category-rules/matches');
  const apply = (entries: { id: string; categoryId: string }[]) =>
    browser.post(at('/category-rules/apply'), {
      entries: entries.map(({ id, categoryId }) => ({ id, categoryId })),
    });
  const insights = (): Promise<Insights> => get('/insights');
  const forecast = (days = 30): Promise<Forecast> => get(`/insights/forecast?days=${days}`);
  const types = async () =>
    (await get('/notifications')).items.map((n: { type: string }) => n.type);
  return { ...l, get, rule, matches, apply, insights, forecast, types };
}

describe('category rules', () => {
  it('fill in missing categories only after confirming, and only those shown', async () => {
    const p = await person();
    const account = await p.account({ openingDate: back(1) });
    const [food, home, salary] = [
      await p.category('Groceries'),
      await p.category('Housing'),
      await p.category('Salary'),
    ];
    const date = today;
    const lidl = await p.record(account.id, { date, description: 'LIDL Lisboa' });
    const mine = await p.record(account.id, { date, description: 'Lidl', categoryId: home });
    const income = await p.record(account.id, {
      date,
      description: 'Lidl payroll',
      kind: 'income',
    });
    const rent = await p.record(account.id, { date, description: 'Rent' });
    expect(await p.matches()).toEqual([]);

    const made = await p.rule('lidl', food);
    expect(made.body.data).toMatchObject({
      match: 'lidl',
      kind: 'expense',
      categoryName: 'Groceries',
    });
    expect((await p.rule(' LÍDL ', home)).body.error.fields).toHaveProperty('match');
    expect((await p.rule('Lidl payroll', salary)).status).toBe(201);
    expect((await p.rule('x', food)).status).toBe(422);
    // Adding a rule changes nothing by itself.
    expect((await p.get(`/transactions/${lidl.id}`)).categoryId).toBeNull();

    const found = await p.matches();
    expect(found.map((m) => [m.id, m.categoryName]).sort()).toEqual(
      [
        [lidl.id, 'Groceries'],
        [income.id, 'Salary'],
      ].sort(),
    );
    const result = await p.apply([
      ...found,
      { id: mine.id, categoryId: food },
      { id: rent.id, categoryId: food },
    ]);
    expect(result.body.data).toEqual({ changed: 2 });
    expect(await p.get(`/transactions/${lidl.id}`)).toMatchObject({ categoryId: food, version: 2 });
    expect((await p.get(`/transactions/${mine.id}`)).categoryId).toBe(home);
    expect((await p.get(`/transactions/${rent.id}`)).categoryId).toBeNull();
    expect((await p.apply(found)).body.data).toEqual({ changed: 0 });

    // The rule was changed after the list was shown.
    const later = await p.record(account.id, { date, description: 'Lidl 2' });
    const shown = await p.matches();
    await p.browser.put(p.at(`/category-rules/${made.body.data.id}`), {
      match: 'lidl',
      categoryId: home,
    });
    expect((await p.apply(shown)).body.data).toEqual({ changed: 0 });
    expect((await p.get(`/transactions/${later.id}`)).categoryId).toBeNull();
    expect((await p.browser.delete(p.at(`/category-rules/${made.body.data.id}`))).status).toBe(204);
    expect(await p.matches()).toEqual([]);
  });

  it('are suggested from habits and go away with their category', async () => {
    const p = await person();
    const account = await p.account({ openingDate: back(1) });
    const { data: category } = (
      await p.browser.post(p.at('/categories'), { name: 'Books', kind: 'expense' })
    ).body;
    for (let i = 0; i < 3; i++) {
      await p.record(account.id, {
        date: today,
        description: `Fnac ${i}`,
        categoryId: await p.category('Groceries'),
      });
    }
    expect(await p.get('/category-rules/suggestions')).toMatchObject([
      { match: 'Fnac', kind: 'expense', categoryName: 'Groceries', uses: 3 },
    ]);
    await p.rule('fnac', category.id);
    expect(await p.get('/category-rules/suggestions')).toEqual([]);
    await p.browser.patch(p.at(`/categories/${category.id}`), { archived: true });
    await p.record(account.id, { date: today, description: 'Fnac 9' });
    expect(await p.matches()).toEqual([]);
    expect((await p.browser.delete(p.at(`/categories/${category.id}`))).status).toBe(204);
    expect(await p.get('/category-rules')).toEqual([]);
  });

  it('leave archived accounts and linked entries alone', async () => {
    const p = await person();
    const account = await p.account({ openingBalance: '10', openingDate: back(1) });
    await p.record(account.id, { date: today, description: 'Shop', amount: '10' });
    await p.rule('shop', await p.category('Groceries'));
    const shown = await p.matches();
    expect(shown).toHaveLength(1);
    const { version } = await p.get(`/accounts/${account.id}`);
    expect(
      (await p.browser.patch(p.at(`/accounts/${account.id}`), { archived: true, version })).status,
    ).toBe(200);
    expect(await p.matches()).toEqual([]);
    expect((await p.apply(shown)).status).toBe(409);
  });
});

describe('insights and alerts', () => {
  it('say what stands out, with figures from the records', async () => {
    const p = await person();
    const account = await p.account({ openingBalance: '10000', openingDate: back(8) });
    const [food, home] = [await p.category('Groceries'), await p.category('Housing')];
    await p.record(account.id, { date: back(7), amount: '1', categoryId: home });
    expect((await p.insights()).learning).toBe(false);
    for (let n = 6; n >= 1; n--) {
      await p.record(account.id, {
        date: back(n, 1),
        amount: '100',
        categoryId: food,
        description: `Shop ${n}`,
      });
      await p.record(account.id, {
        date: back(n, 2),
        amount: '1000',
        kind: 'income',
        description: 'Salary',
      });
    }
    await p.record(account.id, { date: back(1, 1), amount: '300', categoryId: home });
    await p.record(account.id, {
      date: today,
      amount: '400',
      categoryId: food,
      description: 'Party',
    });
    await p.record(account.id, { date: today, amount: '9', categoryId: home, description: 'Taxi' });
    const twice = await p.record(account.id, {
      date: today,
      amount: '9',
      categoryId: home,
      description: 'taxi',
    });

    const { insights, unusual, currency } = await p.insights();
    expect(currency).toBe('EUR');
    expect(insights).toEqual([
      { type: 'pace', name: null, amount: '418.00', compare: '400.00' },
      { type: 'saved', name: null, amount: '600.00', compare: '1000.00' },
      { type: 'category_up', name: 'Housing', amount: '300.00', compare: '0.00' },
    ]);
    expect(unusual).toMatchObject([
      { type: 'possible_duplicate', transactionId: twice.id, amount: '9.00', usual: null },
      { type: 'spending_high', name: 'Groceries', amount: '400.00', usual: '100.00' },
      { type: 'large_expense', name: 'Party', amount: '400.00', usual: '100.00' },
    ]);
    const types = await p.types();
    expect(types).toEqual(
      expect.arrayContaining(['possible_duplicate', 'spending_high', 'large_expense']),
    );
    expect(types).not.toContain('balance_low');
    // Told once: a deleted duplicate takes its message with it.
    await p.browser.delete(p.at(`/transactions/${twice.id}?version=${twice.version}`));
    expect(await p.types()).not.toContain('possible_duplicate');
  });

  it('claim nothing about someone new', async () => {
    const p = await person();
    const account = await p.account({ openingDate: today });
    await p.record(account.id, {
      date: today,
      amount: '90',
      categoryId: await p.category('Groceries'),
    });
    expect(await p.insights()).toMatchObject({ insights: [], unusual: [], learning: true });
    const forecast = await p.forecast();
    expect(forecast).toMatchObject({
      start: '10.00',
      end: '10.00',
      dailySpending: null,
      items: [],
    });
    expect(forecast.points).toHaveLength(31);
  });
});

describe('forecast', () => {
  it('counts bills, pending entries, usual income and everyday spending once each', async () => {
    const p = await person();
    const account = await p.account({ openingBalance: '1000', openingDate: back(5) });
    const savings = await p.account({ name: 'Savings', openingBalance: '0', openingDate: back(5) });
    await p.record(account.id, { date: back(4), amount: '1' });
    for (let n = 3; n >= 1; n--) {
      await p.record(account.id, { date: back(n, 5), amount: '90', description: `Food ${n}` });
      await p.record(account.id, {
        date: back(n, 28),
        amount: '100',
        kind: 'income',
        description: 'Salary',
      });
    }
    const bill = await p.must(
      p.browser.post(p.at('/bills'), {
        kind: 'bill',
        name: 'Rent',
        amount: '200',
        currency: 'EUR',
        nextDue: addDays(today, -1),
        unit: 'month',
        every: 1,
      }),
    );
    await p.must(
      p.browser.post(p.at('/bills'), {
        kind: 'subscription',
        name: 'Music',
        amount: '10',
        currency: 'EUR',
        nextDue: addDays(today, 100),
        unit: 'month',
        every: 1,
      }),
    );
    await p.record(account.id, {
      date: addDays(today, 2),
      status: 'pending',
      amount: '50',
      description: 'Trip',
    });
    await p.must(
      p.browser.post(
        p.at('/transfers'),
        p.move(account.id, savings.id, { date: addDays(today, 2), status: 'pending' }),
      ),
    );

    const days = daysBetween(back(3, 1), back(0, 1));
    const first = await p.forecast(30);
    expect(first.start).toBe('1029.00');
    expect(first.dailySpending).toBe((270 / days).toFixed(2));
    const named = (f: Forecast, name: string) => f.items.filter((i) => i.name === name);
    expect(named(first, 'Rent').map((i) => i.date)[0]).toBe(today);
    expect(named(first, 'Trip')).toEqual([
      { kind: 'pending', name: 'Trip', date: addDays(today, 2), amount: '-50.00' },
    ]);
    expect(first.items.some((i) => i.name === 'Music' || i.name === 'Savings')).toBe(false);
    expect(named(await p.forecast(90), 'Salary').length).toBeGreaterThanOrEqual(2);
    const total = first.items.reduce((sum, i) => sum + Number(i.amount), 1029) - (270 / days) * 30;
    expect(Math.abs(Number(first.end) - total)).toBeLessThan(0.02);
    expect(first.points[0]!.balance).toBe('829.00');

    // Paying the bill moves it from the forecast into the balance, and the first day stays the same.
    await p.must(
      p.browser.post(p.at(`/bills/${bill.id}/payments`), {
        dueDate: addDays(today, -1),
        accountId: account.id,
        amount: '200',
        date: today,
      }),
    );
    const after = await p.forecast(30);
    expect([after.start, after.points[0]!.balance]).toEqual(['829.00', '829.00']);
    expect(after.dailySpending).toBe(first.dailySpending);
    expect((await p.insights()).insights.find((i) => i.type === 'subscriptions')).toMatchObject({
      amount: '10.00',
      compare: '120.00',
    });
    expect((await p.browser.get(p.at('/insights/forecast?days=45'))).status).toBe(422);
  });

  it('warns before the accounts fall below zero, but only when it knows the balance', async () => {
    const p = await person();
    const tax = {
      kind: 'bill',
      name: 'Tax',
      amount: '150',
      currency: 'EUR',
      nextDue: addDays(today, 10),
      unit: 'once',
      every: 1,
    };
    await p.must(p.browser.post(p.at('/bills'), tax));
    expect(await p.types()).not.toContain('balance_low');
    await p.account({ openingBalance: '100', openingDate: today });
    expect((await p.forecast()).lowest).toEqual({ date: addDays(today, 10), balance: '-50.00' });
    expect(await p.types()).toContain('balance_low');
    // These dollars might be enough, but there is no rate to tell.
    await p.account({
      name: 'Dollars',
      currency: 'USD',
      openingBalance: '900',
      openingDate: today,
    });
    expect((await p.forecast()).missingRates).toEqual(['USD']);
    expect(await p.types()).not.toContain('balance_low');
  });
});

it('hides insights and rules from other people and lets viewers only read', async () => {
  const owner = await person();
  const other = await person();
  const category = await owner.category('Groceries');
  const { id } = (await owner.rule('lidl', category)).body.data;
  const reads = [
    '/insights',
    '/insights/forecast',
    '/category-rules',
    '/category-rules/suggestions',
    '/category-rules/matches',
  ];
  const read = async () =>
    Promise.all(reads.map(async (path) => (await other.browser.get(owner.at(path))).status));
  const body = { match: 'x y', categoryId: category };
  const write = async () =>
    Promise.all(
      [
        other.browser.post(owner.at('/category-rules'), body),
        other.browser.put(owner.at(`/category-rules/${id}`), body),
        other.browser.delete(owner.at(`/category-rules/${id}`)),
        other.browser.post(owner.at('/category-rules/apply'), {
          entries: [{ id, categoryId: category }],
        }),
      ].map(async (r) => (await r).status),
    );
  expect(await read()).toEqual([404, 404, 404, 404, 404]);
  expect(await write()).toEqual([404, 404, 404, 404]);
  // Nor with a category of someone else.
  expect((await other.rule('mine', category)).status).toBe(422);
  await h.db
    .insert(workspaceMemberships)
    .values({ workspaceId: owner.workspaceId, userId: other.userId, role: 'viewer' });
  expect(await read()).toEqual([200, 200, 200, 200, 200]);
  expect(await write()).toEqual([403, 403, 403, 403]);
});
