import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLogs, transactions } from '../src/db/schema';
import { createHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

describe('recording transactions', () => {
  it('moves the balance by kind and keeps pending entries apart', async () => {
    const l = await h.ledger();
    const { id } = await l.account();
    expect((await l.record(id, { amount: '30.10' })).amount).toBe('-30.10');
    await l.record(id, { kind: 'income', amount: '0.20' });
    await l.record(id, { kind: 'refund', amount: '5' });
    await l.record(id, { amount: '40', status: 'pending', date: '2090-01-01' });
    const { body } = await l.browser.get(l.at(`/accounts/${id}`));
    expect(body.data).toMatchObject({ balance: '75.10', pending: '-40.00', entryCount: 4 });
  });

  it.each([
    ['zero', { amount: '0.00' }, 'amount'],
    ['a negative amount', { amount: '-5' }, 'amount'],
    ['a JSON number', { amount: 5 }, 'amount'],
    ['exponent notation', { amount: '1e3' }, 'amount'],
    ['too many decimals for the currency', { amount: '1.234' }, 'amount'],
    ['an impossible date', { date: '2026-02-30' }, 'date'],
    ['a future posted entry', { date: '2090-01-01' }, 'date'],
    ['a date before the account starts', { date: '2025-12-31' }, 'date'],
    ['an empty description', { description: ' ' }, 'description'],
    ['a transfer sent as a transaction', { kind: 'transfer' }, 'kind'],
    ['an unknown account', { accountId: randomUUID() }, 'accountId'],
    ['an unknown category', { categoryId: randomUUID() }, 'categoryId'],
  ])('rejects %s', async (_name, change, field) => {
    const l = await h.ledger();
    const { id } = await l.account();
    const { status, body } = await l.browser.post(l.at('/transactions'), l.entry(id, change));
    expect(status).toBe(422);
    expect(Object.keys(body.error.fields)).toEqual([field]);
    expect(await l.balance(id)).toBe('100.00');
  });

  it('follows the decimals of the account currency', async () => {
    const l = await h.ledger();
    const yen = await l.account({ currency: 'JPY', openingBalance: '1000' });
    const bad = await l.browser.post(l.at('/transactions'), l.entry(yen.id, { amount: '1.5' }));
    expect(bad.body.error.fields.amount).toBe('JPY has no decimals');
    expect((await l.record(yen.id, { amount: '150' })).amount).toBe('-150');
  });

  it('matches categories to the kind of entry', async () => {
    const l = await h.ledger();
    const { id } = await l.account();
    const [salary, groceries] = [await l.category('Salary'), await l.category('Groceries')];
    const wrong = await l.browser.post(l.at('/transactions'), l.entry(id, { categoryId: salary }));
    expect(wrong.body.error.fields).toHaveProperty('categoryId');
    expect((await l.record(id, { kind: 'refund', categoryId: groceries })).categoryName).toBe(
      'Groceries',
    );
    expect((await l.record(id, { kind: 'income', categoryId: salary })).categoryName).toBe(
      'Salary',
    );
  });
});

describe('repeated and simultaneous requests', () => {
  it('records a double submission once', async () => {
    const l = await h.ledger();
    const { id } = await l.account();
    const headers = { 'idempotency-key': randomUUID() };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => l.browser.post(l.at('/transactions'), l.entry(id), headers)),
    );
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
    expect(await l.balance(id)).toBe('90.00');
    const other = await l.browser.post(
      l.at('/transactions'),
      l.entry(id, { amount: '11' }),
      headers,
    );
    expect([other.status, other.body.error.code]).toEqual([409, 'ALREADY_SAVED']);
  });

  it('frees the key when the first attempt was invalid, and requires one', async () => {
    const l = await h.ledger();
    const { id } = await l.account();
    const headers = { 'idempotency-key': randomUUID() };
    const path = l.at('/transactions');
    expect((await l.browser.post(path, l.entry(id, { amount: '1.234' }), headers)).status).toBe(
      422,
    );
    expect((await l.browser.post(path, l.entry(id), headers)).status).toBe(201);
    expect((await l.browser.post(path, l.entry(id), { 'idempotency-key': '' })).status).toBe(422);
  });

  it('loses nothing when many entries are recorded at once', async () => {
    const l = await h.ledger();
    const a = await l.account({ openingBalance: '0' });
    const b = await l.account({ openingBalance: '0' });
    await Promise.all([
      ...Array.from({ length: 10 }, () => l.record(a.id, { amount: '0.10' })),
      ...Array.from({ length: 5 }, () =>
        l.must(l.browser.post(l.at('/transfers'), l.move(a.id, b.id, { amount: '1' }))),
      ),
      ...Array.from({ length: 5 }, () =>
        l.must(l.browser.post(l.at('/transfers'), l.move(b.id, a.id, { amount: '2' }))),
      ),
    ]);
    expect([await l.balance(a.id), await l.balance(b.id)]).toEqual(['4.00', '-5.00']);
  });

  it('lets only one of two simultaneous edits through', async () => {
    const l = await h.ledger();
    const { id } = await l.account();
    const t = await l.record(id);
    const edit = (amount: string) =>
      l.browser.put(l.at(`/transactions/${t.id}`), { ...l.entry(id, { amount }), version: 1 });
    const results = await Promise.all([edit('20'), edit('30')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const saved = results.find((r) => r.status === 200)!.body.data.amount;
    expect(await l.balance(id)).toBe(saved === '-20.00' ? '80.00' : '70.00');
  });

  it('never archives an account while money is being recorded on it', async () => {
    const l = await h.ledger();
    for (let i = 0; i < 4; i++) {
      const { id } = await l.account({ openingBalance: '0' });
      const [archive, entry] = await Promise.all([
        l.browser.patch(l.at(`/accounts/${id}`), { archived: true, version: 1 }),
        l.browser.post(l.at('/transactions'), l.entry(id)),
      ]);
      expect([
        [200, 409],
        [409, 201],
      ]).toContainEqual([archive.status, entry.status]);
    }
  });
});

describe('editing and deleting', () => {
  it('moves an entry to another account and records what changed', async () => {
    const l = await h.ledger();
    const [a, b] = [await l.account(), await l.account({ currency: 'USD' })];
    const t = await l.record(a.id);
    const { body } = await l.browser.put(l.at(`/transactions/${t.id}`), {
      ...l.entry(b.id, { kind: 'income', amount: '7' }),
      version: 1,
    });
    expect(body.data).toMatchObject({ amount: '7.00', currency: 'USD', version: 2 });
    expect([await l.balance(a.id), await l.balance(b.id)]).toEqual(['100.00', '107.00']);
    const [log] = await h.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, t.id), eq(auditLogs.action, 'transaction.updated')));
    expect(log?.metadata).toMatchObject({ before: { amount: '-10.0000' }, after: { amount: '7' } });
  });

  it('deletes softly and restores the balance', async () => {
    const l = await h.ledger();
    const { id } = await l.account();
    const t = await l.record(id);
    const path = l.at(`/transactions/${t.id}`);
    expect((await l.browser.delete(`${path}?version=9`)).status).toBe(409);
    expect((await l.browser.delete(`${path}?version=1`)).status).toBe(204);
    expect((await l.browser.get(path)).status).toBe(404);
    expect(await l.balance(id)).toBe('100.00');
    expect(
      (await h.db.select().from(transactions).where(eq(transactions.id, t.id)))[0]?.deletedAt,
    ).toBeInstanceOf(Date);
  });
});

describe('transfers', () => {
  it('writes, edits and deletes both sides together', async () => {
    const l = await h.ledger();
    const [a, b, c] = [await l.account(), await l.account(), await l.account()];
    const t = await l.must(l.browser.post(l.at('/transfers'), l.move(a.id, b.id)));
    expect([await l.balance(a.id), await l.balance(b.id)]).toEqual(['75.00', '125.00']);
    const edited = await l.browser.put(l.at(`/transfers/${t.id}`), {
      ...l.move(c.id, a.id, { amount: '40' }),
      version: 1,
    });
    expect(edited.status).toBe(200);
    expect([await l.balance(a.id), await l.balance(b.id), await l.balance(c.id)]).toEqual([
      '140.00',
      '100.00',
      '60.00',
    ]);
    expect((await l.browser.delete(l.at(`/transfers/${t.id}?version=2`))).status).toBe(204);
    expect([await l.balance(a.id), await l.balance(c.id)]).toEqual(['100.00', '100.00']);
  });

  it('keeps both amounts when the currencies differ', async () => {
    const l = await h.ledger();
    const [eur, usd] = [await l.account(), await l.account({ currency: 'USD' })];
    const missing = await l.browser.post(l.at('/transfers'), l.move(eur.id, usd.id));
    expect(missing.body.error.fields).toHaveProperty('receivedAmount');
    await l.must(
      l.browser.post(l.at('/transfers'), l.move(eur.id, usd.id, { receivedAmount: '27.13' })),
    );
    expect([await l.balance(eur.id), await l.balance(usd.id)]).toEqual(['75.00', '127.13']);
  });

  it('refuses one account, uneven amounts, and edits to a single side', async () => {
    const l = await h.ledger();
    const [a, b] = [await l.account(), await l.account()];
    const post = (body: object) => l.browser.post(l.at('/transfers'), body);
    expect((await post(l.move(a.id, a.id))).body.error.fields).toHaveProperty('toAccountId');
    expect(
      (await post(l.move(a.id, b.id, { receivedAmount: '20' }))).body.error.fields,
    ).toHaveProperty('receivedAmount');
    await l.must(post(l.move(a.id, b.id)));
    const { body } = await l.browser.get(l.at(`/transactions?accountId=${a.id}`));
    const leg = body.data[0];
    expect(leg).toMatchObject({
      kind: 'transfer',
      amount: '-25.00',
      accountName: 'Main',
      counterpartName: 'Main',
    });
    expect(
      (await l.browser.delete(l.at(`/transactions/${leg.id}?version=1`))).body.error.code,
    ).toBe('PART_OF_TRANSFER');
    expect(
      (await l.browser.put(l.at(`/transactions/${leg.id}`), { ...l.entry(a.id), version: 1 }))
        .status,
    ).toBe(409);
  });
});

describe('finding transactions', () => {
  it('pages, sorts, filters and searches', async () => {
    const l = await h.ledger();
    const [a, b] = [await l.account(), await l.account()];
    const groceries = await l.category('Groceries');
    for (let day = 1; day <= 5; day++) {
      await l.record(a.id, {
        date: `2026-01-0${day}`,
        amount: String(day),
        description: `Entry ${day}`,
      });
    }
    await l.record(b.id, {
      date: '2026-01-03',
      description: '100% juice',
      categoryId: groceries,
      notes: 'from the market',
    });
    await l.must(l.browser.post(l.at('/transfers'), l.move(a.id, b.id)));
    const find = async (query: string) =>
      (await l.browser.get(l.at(`/transactions?${query}`))).body;
    const names = async (query: string) =>
      (await find(query)).data.map((t: { description: string }) => t.description);

    const seen = [
      ...(await names('pageSize=3')),
      ...(await names('pageSize=3&page=2')),
      ...(await names('pageSize=3&page=3')),
    ];
    expect(seen).toHaveLength(8);
    expect((await find('pageSize=3')).meta).toEqual({ page: 1, pageSize: 3, total: 8 });
    expect(await names(`accountId=${a.id}&kind=expense&sort=date&order=asc&pageSize=2`)).toEqual([
      'Entry 1',
      'Entry 2',
    ]);
    expect(await names('from=2026-01-02&to=2026-01-03&order=asc')).toEqual([
      'Entry 2',
      'Entry 3',
      '100% juice',
    ]);
    expect(await names(`categoryId=${groceries}`)).toEqual(['100% juice']);
    expect(await names('categoryId=none')).toHaveLength(5);
    expect(await names('search=0%25')).toEqual(['100% juice']);
    expect(await names('search=MARKET')).toEqual(['100% juice']);
    expect(await names('search=_')).toEqual([]);
    expect((await l.browser.get(l.at('/transactions?from=2026-02-01&to=2026-01-01'))).status).toBe(
      422,
    );
    expect((await l.browser.get(l.at('/transactions?pageSize=1000'))).status).toBe(422);
  });
});
