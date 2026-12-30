import { addMonths, firstDay, todayIn } from '@finora/finance';
import type { Habits } from '@finora/shared';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const today = todayIn('Europe/Lisbon');
const last = addMonths(today, -1).slice(0, 7);
const date = `${last}-03`;

async function person() {
  const l = await h.ledger();
  const get = async (path: string) => (await l.browser.get(l.at(path))).body.data;
  const habits = (month = last): Promise<Habits> => get(`/insights/habits?month=${month}`);
  return { ...l, get, habits };
}

it('keeps who was paid or who paid, finds them again and remembers their category', async () => {
  const p = await person();
  const account = await p.account({ openingDate: firstDay(last) });
  const food = await p.category('Groceries');
  const paid = await p.record(account.id, {
    date,
    description: 'Vegetables',
    party: '  Mama Njeri ',
    categoryId: food,
  });
  expect(paid.party).toBe('Mama Njeri');
  await p.record(account.id, { date, kind: 'income', party: 'Acme', description: 'Pay' });
  await p.record(account.id, { date: `${last}-04`, party: 'mama njeri', description: 'Fruit' });
  const none = await p.record(account.id, { date, party: '  ' });
  expect(none.party).toBeNull();
  expect((await p.record(account.id, { date })).party).toBeNull();

  expect(await p.get('/transactions?search=njeri')).toHaveLength(2);
  // One line for each person, as last written.
  expect(await p.get('/transactions/parties')).toEqual([
    { name: 'mama njeri', income: false, categoryId: null },
    { name: 'Acme', income: true, categoryId: null },
  ]);
  const change = await p.browser.put(p.at(`/transactions/${paid.id}`), {
    ...p.entry(account.id, { date, party: 'Market' }),
    version: paid.version,
  });
  expect(change.body.data.party).toBe('Market');
  const long = await p.browser.post(
    p.at('/transactions'),
    p.entry(account.id, { date, party: 'x'.repeat(81) }),
  );
  expect(long.body.error.fields).toHaveProperty('party');

  const other = await person();
  expect(await other.get('/transactions/parties')).toEqual([]);
  expect((await other.browser.get(p.at('/transactions/parties'))).status).toBe(404);
  expect((await other.browser.get(p.at('/insights/habits'))).status).toBe(404);
});

it('says how a month was used, from the records of that month only', async () => {
  const p = await person();
  const account = await p.account({ openingDate: firstDay(addMonths(today, -2).slice(0, 7)) });
  expect(await p.habits()).toMatchObject({ verdict: 'empty', suggestions: [], paidTo: [] });
  const spend = async (amount: string, category: string | null, party: string | null, more = {}) =>
    p.record(account.id, {
      date,
      amount,
      party,
      categoryId: category && (await p.category(category)),
      ...more,
    });
  await spend('1000', 'Salary', 'Acme', { kind: 'income' });
  await spend('300', 'Housing', 'Landlord');
  await spend('250', 'Eating out', 'Java House');
  await spend('150', 'Shopping', 'java house');
  await spend('20', 'Eating out', 'Java House', { kind: 'refund' });
  await spend('100', null, null);
  // None of these belongs to the month or happened yet.
  await spend('999', 'Shopping', 'Before', { date: `${addMonths(date, -1).slice(0, 7)}-05` });
  await spend('999', 'Shopping', 'Later', { status: 'pending' });

  const result = await p.habits();
  expect(result).toMatchObject({
    finished: true,
    verdict: 'extras_high',
    income: '1000.00',
    needs: '300.00',
    wants: '380.00',
    unsorted: '100.00',
    spent: '780.00',
    kept: '220.00',
    forward: '0.00',
    receivedFrom: [{ name: 'Acme', amount: '1000.00' }],
  });
  expect(result.paidTo).toEqual([
    { name: 'Java House', amount: '380.00' },
    { name: 'Landlord', amount: '300.00' },
  ]);
  expect(result.suggestions.map((s) => [s.type, s.name, s.amount, s.compare])).toEqual([
    ['sort', null, '100.00', '780.00'],
    ['cut_extras', null, '80.00', '300.00'],
    ['trim', 'Eating out', '57.50', '690.00'],
    ['cushion', null, '0.00', '2340.00'],
  ]);
  expect((await p.browser.get(p.at('/insights/habits?month=2026-13'))).status).toBe(422);
});

it('counts investments as moving forward, and follows the purpose of a category', async () => {
  const p = await person();
  const account = await p.account({ openingDate: firstDay(last), openingBalance: '5000' });
  await p.record(account.id, { date, amount: '1000', kind: 'income' });
  const fund = await p.must(
    p.browser.post(p.at('/investments'), { name: 'Fund', type: 'fund', currency: 'EUR' }),
  );
  const bought = await p.browser.post(p.at(`/investments/${fund.id}/entries`), {
    kind: 'buy',
    date,
    quantity: '10',
    amount: '250',
    accountId: account.id,
  });
  expect(bought.status, JSON.stringify(bought.body)).toBe(201);
  expect(await p.habits()).toMatchObject({
    verdict: 'investing',
    forward: '250.00',
    kept: '1000.00',
  });

  const id = await p.category('Travel');
  await p.record(account.id, { date, amount: '100', categoryId: id });
  expect((await p.habits()).wants).toBe('100.00');
  const patch = (body: object, category = id) =>
    p.browser.patch(p.at(`/categories/${category}`), body);
  expect((await patch({ purpose: 'future' })).body.data.purpose).toBe('future');
  expect(await p.habits()).toMatchObject({ wants: '0.00', spent: '0.00', forward: '350.00' });
  expect((await patch({ purpose: null })).body.data.purpose).toBeNull();
  expect((await p.habits()).unsorted).toBe('100.00');
  expect((await patch({ purpose: 'fun' })).status).toBe(422);
  // Income has no purpose.
  expect(
    (await patch({ purpose: 'need' }, await p.category('Salary'))).body.data.purpose,
  ).toBeNull();
});
