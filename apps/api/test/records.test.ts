import { ACCOUNT_TYPES, DEFAULT_CATEGORIES } from '@finora/shared';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountTypes, transactions, workspaceMemberships } from '../src/db/schema';
import { createHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

describe('accounts', () => {
  it('has the same account types in code and database', async () => {
    const rows = await h.db.select().from(accountTypes);
    expect(rows).toHaveLength(ACCOUNT_TYPES.length);
    expect(rows).toEqual(expect.arrayContaining([...ACCOUNT_TYPES]));
  });

  it('edits an account, but never its currency', async () => {
    const l = await h.ledger();
    const { id } = await l.account();
    const { body } = await l.browser.patch(l.at(`/accounts/${id}`), {
      name: 'Daily',
      openingBalance: '-20.5',
      currency: 'USD',
      version: 1,
    });
    expect(body.data).toMatchObject({
      name: 'Daily',
      balance: '-20.50',
      currency: 'EUR',
      version: 2,
    });
    const stale = await l.browser.patch(l.at(`/accounts/${id}`), { name: 'Old tab', version: 1 });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('keeps the opening date before every entry', async () => {
    const l = await h.ledger();
    const { id } = await l.account();
    await l.record(id, { date: '2026-01-10' });
    const patch = (openingDate: string) =>
      l.browser.patch(l.at(`/accounts/${id}`), { openingDate, version: 1 });
    expect((await patch('2026-01-11')).body.error.fields).toHaveProperty('openingDate');
    expect((await patch('2026-01-10')).status).toBe(200);
  });

  it('archives only empty accounts, and freezes them', async () => {
    const l = await h.ledger();
    const { id } = await l.account({ openingBalance: '10' });
    const patch = (body: object) => l.browser.patch(l.at(`/accounts/${id}`), body);
    expect((await patch({ archived: true, version: 1 })).body.error.code).toBe('ACCOUNT_NOT_EMPTY');
    const t = await l.record(id, { amount: '10' });
    expect((await patch({ archived: true, version: 1 })).body.data.archived).toBe(true);
    expect((await l.browser.post(l.at('/transactions'), l.entry(id))).body.error.code).toBe(
      'ACCOUNT_ARCHIVED',
    );
    expect((await l.browser.delete(l.at(`/transactions/${t.id}?version=1`))).body.error.code).toBe(
      'ACCOUNT_ARCHIVED',
    );
    expect((await patch({ archived: false, version: 2 })).body.data.archived).toBe(false);
  });

  it('will not change the opening balance of an archived account', async () => {
    const l = await h.ledger();
    const { id } = await l.account({ openingBalance: '0' });
    await l.browser.patch(l.at(`/accounts/${id}`), { archived: true, version: 1 });
    const { body } = await l.browser.patch(l.at(`/accounts/${id}`), {
      openingBalance: '50',
      version: 2,
    });
    expect(body.error?.code).toBe('ACCOUNT_ARCHIVED');
  });

  it('deletes only accounts without entries', async () => {
    const l = await h.ledger();
    const [used, unused] = [await l.account(), await l.account()];
    await l.record(used.id);
    expect((await l.browser.delete(l.at(`/accounts/${used.id}?version=1`))).body.error.code).toBe(
      'IN_USE',
    );
    expect((await l.browser.delete(l.at(`/accounts/${unused.id}?version=1`))).status).toBe(204);
    expect((await l.browser.get(l.at('/accounts'))).body.data).toHaveLength(1);
  });
});

describe('categories', () => {
  it('starts with a default set and manages it', async () => {
    const l = await h.ledger();
    const list = async () => (await l.browser.get(l.at('/categories'))).body.data;
    expect(await list()).toHaveLength(
      DEFAULT_CATEGORIES.expense.length + DEFAULT_CATEGORIES.income.length,
    );
    const pets = await l.must(
      l.browser.post(l.at('/categories'), { name: 'Pets', kind: 'expense' }),
    );
    const twin = await l.browser.post(l.at('/categories'), { name: 'pets', kind: 'expense' });
    expect([twin.status, twin.body.error.code]).toEqual([409, 'NAME_TAKEN']);
    const { id } = await l.account();
    const t = await l.record(id, { categoryId: pets.id });
    expect((await l.browser.delete(l.at(`/categories/${pets.id}`))).body.error.code).toBe('IN_USE');
    expect(
      (await l.browser.patch(l.at(`/categories/${pets.id}`), { archived: true })).body.data
        .archived,
    ).toBe(true);
    const refused = await l.browser.post(
      l.at('/transactions'),
      l.entry(id, { categoryId: pets.id }),
    );
    expect(refused.body.error.fields).toHaveProperty('categoryId');
    const kept = await l.browser.put(l.at(`/transactions/${t.id}`), {
      ...l.entry(id, { categoryId: pets.id, amount: '3' }),
      version: 1,
    });
    expect(kept.status).toBe(200);
    await l.browser.delete(l.at(`/transactions/${t.id}?version=2`));
    expect((await l.browser.delete(l.at(`/categories/${pets.id}`))).status).toBe(204);
  });
});

describe('dashboard', () => {
  it('adds up currencies, refunds and transfers without counting twice', async () => {
    const l = await h.ledger();
    const eur = await l.account({ openingBalance: '1000' });
    const usd = await l.account({ currency: 'USD', openingBalance: '200' });
    const card = await l.account({ type: 'credit_card', openingBalance: '-50' });
    const groceries = await l.category('Groceries');
    await l.record(eur.id, { kind: 'income', amount: '500', date: '2026-02-01' });
    await l.record(card.id, { amount: '80', date: '2026-02-02', categoryId: groceries });
    await l.record(card.id, {
      kind: 'refund',
      amount: '30',
      date: '2026-02-03',
      categoryId: groceries,
    });
    await l.record(usd.id, { amount: '20', date: '2026-02-04' });
    await l.record(eur.id, { amount: '999', date: '2026-02-05', status: 'pending' });
    await l.record(eur.id, { amount: '7', date: '2026-01-31' });
    await l.must(
      l.browser.post(
        l.at('/transfers'),
        l.move(eur.id, card.id, { amount: '100', date: '2026-02-06' }),
      ),
    );
    const get = async () => (await l.browser.get(l.at('/dashboard?month=2026-02'))).body.data;

    const before = await get();
    expect(before.missingRates).toEqual(['USD']);
    expect(before.balances).toEqual({ held: '1393.00', owed: '0.00' });
    expect(before.flow).toEqual({
      month: '2026-02',
      income: '500.00',
      expenses: '50.00',
      net: '450.00',
    });

    await l.browser.put(l.at('/exchange-rates'), {
      fromCurrency: 'EUR',
      toCurrency: 'USD',
      rate: '2',
      date: '2026-02-01',
    });
    const after = await get();
    expect(after.missingRates).toEqual([]);
    expect(after.balances).toEqual({ held: '1483.00', owed: '0.00' });
    expect(after.flow).toMatchObject({ income: '500.00', expenses: '60.00', net: '440.00' });
    expect(after.spending).toEqual([
      { categoryId: groceries, name: 'Groceries', amount: '50.00' },
      { categoryId: null, name: null, amount: '10.00' },
    ]);
    expect(after.trend.map((m: { month: string }) => m.month)).toEqual([
      '2025-09',
      '2025-10',
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02',
    ]);
    expect(after.trend[4]).toMatchObject({ expenses: '7.00' });
    expect(after.pendingCount).toBe(1);
  });

  it('replaces a rate for the same day and trims zeros', async () => {
    const l = await h.ledger();
    const put = (rate: string) =>
      l.browser.put(l.at('/exchange-rates'), {
        fromCurrency: 'USD',
        toCurrency: 'EUR',
        rate,
        date: '2026-01-01',
      });
    await put('0.9');
    expect((await put('0.85')).body.data.rate).toBe('0.85');
    const { body } = await l.browser.get(l.at('/exchange-rates'));
    expect(body.data).toHaveLength(1);
    expect((await put('0')).status).toBe(422);
    expect((await l.browser.delete(l.at(`/exchange-rates/${body.data[0].id}`))).status).toBe(204);
  });

  it('rejects a bad month', async () => {
    const l = await h.ledger();
    expect((await l.browser.get(l.at('/dashboard?month=2026-13'))).status).toBe(422);
  });
});

describe('access', () => {
  it('hides every record from other people', async () => {
    const [mine, theirs] = [await h.ledger(), await h.ledger()];
    const a = await mine.account();
    const t = await mine.record(a.id);
    const paths = [
      '/accounts',
      `/accounts/${a.id}`,
      '/categories',
      '/transactions',
      `/transactions/${t.id}`,
      '/exchange-rates',
      '/dashboard',
    ];
    for (const path of paths) {
      expect((await theirs.browser.get(mine.at(path))).status, path).toBe(404);
      expect((await h.client().get(mine.at(path))).status, path).toBe(401);
    }
    // Their own workspace in the address, but someone else's records in the request.
    expect((await theirs.browser.get(theirs.at(`/transactions/${t.id}`))).status).toBe(404);
    expect((await theirs.browser.delete(theirs.at(`/transactions/${t.id}?version=1`))).status).toBe(
      404,
    );
    expect(
      (await theirs.browser.patch(theirs.at(`/accounts/${a.id}`), { name: 'X', version: 1 }))
        .status,
    ).toBe(404);
    const own = await theirs.account();
    expect((await theirs.browser.post(theirs.at('/transactions'), theirs.entry(a.id))).status).toBe(
      422,
    );
    expect(
      (await theirs.browser.post(theirs.at('/transfers'), theirs.move(own.id, a.id))).status,
    ).toBe(422);
    const foreign = await mine.category('Groceries');
    expect(
      (
        await theirs.browser.post(
          theirs.at('/transactions'),
          theirs.entry(own.id, { categoryId: foreign }),
        )
      ).status,
    ).toBe(422);
    expect(await mine.balance(a.id)).toBe('90.00');
  });

  it('is enforced by the database as well', async () => {
    const [mine, theirs] = [await h.ledger(), await h.ledger()];
    const a = await mine.account();
    const row = {
      workspaceId: mine.workspaceId,
      accountId: a.id,
      kind: 'expense' as const,
      status: 'posted' as const,
      occurredOn: '2026-01-10',
      amount: '-1',
      currency: 'EUR',
      description: 'x',
    };
    const insert = (change: object) => h.db.insert(transactions).values({ ...row, ...change });
    await expect(insert({ workspaceId: theirs.workspaceId })).rejects.toThrow();
    await expect(insert({ currency: 'USD' })).rejects.toThrow();
    await expect(insert({ amount: '1' })).rejects.toThrow();
    await expect(insert({ kind: 'transfer' })).rejects.toThrow();
    await expect(insert({})).resolves.toBeDefined();
  });

  it('lets viewers read and editors write', async () => {
    const owner = await h.ledger();
    const { id } = await owner.account();
    const t = await owner.record(id);
    for (const [role, allowed] of [
      ['viewer', false],
      ['editor', true],
    ] as const) {
      const member = await h.signedInUser();
      await h.db
        .insert(workspaceMemberships)
        .values({ workspaceId: owner.workspaceId, userId: member.userId, role });
      const b = member.browser;
      expect((await b.get(owner.at('/transactions'))).status).toBe(200);
      const attempts = [
        await b.post(owner.at('/transactions'), owner.entry(id)),
        await b.post(owner.at('/categories'), { name: `By ${role}`, kind: 'expense' }),
        await b.put(owner.at('/exchange-rates'), {
          fromCurrency: 'USD',
          toCurrency: 'EUR',
          rate: '1',
          date: '2026-01-01',
        }),
        await b.patch(owner.at(`/accounts/${id}`), { name: `By ${role}`, version: 1 }),
        await b.delete(owner.at(`/transactions/${t.id}?version=1`)),
      ];
      const good = allowed ? [201, 201, 200, 200, 204] : [403, 403, 403, 403, 403];
      expect(attempts.map((a) => a.status)).toEqual(good);
    }
    expect((await owner.browser.get(owner.at(`/transactions/${randomUUID()}`))).status).toBe(404);
  });
});
