import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workbooks, workbookVersions, workspaceMemberships } from '../src/db/schema';
import { MAX_WORKBOOK_BYTES } from '@finora/shared';
import { createHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

/** The parts of an Excel file that the server looks at. */
const file = (text = 'one') =>
  Buffer.from(`PK\u0003\u0004 xl/workbook.xml ${text}`, 'latin1').toString('base64');

async function setup() {
  const person = await h.ledger();
  const { browser, at, must } = person;
  const add = (name = 'Budget', content = file()) =>
    must(browser.post(at('/workbooks'), { name, content }));
  const path = (id: string, rest = '') => at(`/workbooks/${id}${rest}`);
  const open = async (id: string) => (await browser.get(path(id))).body.data;
  const versions = async (id: string) => (await browser.get(path(id, '/versions'))).body.data;
  const saveAs = (id: string, content: string, version: number) =>
    browser.patch(path(id), { content: file(content), version });
  const tables = async (names: string) =>
    (await browser.get(at(`/workbooks/records?tables=${names}`))).body.data;
  return { ...person, add, path, open, versions, saveAs, tables };
}
/** Makes the workbook and its versions look older. */
async function age(id: string, minutes: number) {
  const createdAt = new Date(Date.now() - minutes * 60_000);
  await h.db.update(workbooks).set({ createdAt }).where(eq(workbooks.id, id));
  await h.db.update(workbookVersions).set({ createdAt }).where(eq(workbookVersions.workbookId, id));
}

describe('workbooks', () => {
  it('stores, opens, renames, lists and deletes them', async () => {
    const u = await setup();
    const { id, version, size } = await u.add();
    expect([version, size]).toEqual([1, Buffer.from(file(), 'base64').length]);
    expect((await u.open(id)).content).toBe(file());

    const renamed = await u.browser.patch(u.path(id), { name: ' Plan ', version: 1 });
    expect(renamed.body.data).toMatchObject({ name: 'Plan', version: 2, updatedBy: 'Test Person' });
    expect((await u.saveAs(id, 'two', 2)).body.data.version).toBe(3);
    expect(await u.open(id)).toMatchObject({ name: 'Plan', content: file('two'), version: 3 });

    // A list never carries the content.
    const list = (await u.browser.get(u.at('/workbooks'))).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('content');

    expect((await u.browser.delete(u.path(id, '?version=2'))).status).toBe(409);
    expect((await u.browser.delete(u.path(id, '?version=3'))).status).toBe(204);
    expect((await u.browser.get(u.path(id))).status).toBe(404);
    expect((await u.browser.get(u.path(id, '/versions'))).status).toBe(404);
    expect((await u.saveAs(id, 'three', 3)).status).toBe(404);
  });

  it('refuses to overwrite a newer save', async () => {
    const u = await setup();
    const { id } = await u.add();
    const [a, b] = await Promise.all([u.saveAs(id, 'a', 1), u.saveAs(id, 'b', 1)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((r) => r.status === 409)!.body.error.code).toBe('VERSION_CONFLICT');
    expect((await u.open(id)).content).toBe(file(a.status === 200 ? 'a' : 'b'));
  });

  it('adds a workbook once when the request is repeated', async () => {
    const u = await setup();
    const send = () =>
      u.browser.post(
        u.at('/workbooks'),
        { name: 'Once', content: file() },
        { 'idempotency-key': key },
      );
    const key = randomUUID();
    const [a, b] = [await send(), await send()];
    expect(a.body.data.id).toBe(b.body.data.id);
    expect((await u.browser.get(u.at('/workbooks'))).body.data).toHaveLength(1);
  });

  it('accepts only Excel files of a sensible size', async () => {
    const u = await setup();
    const attempt = async (content: string) =>
      (await u.browser.post(u.at('/workbooks'), { name: 'x', content })).status;
    expect(await attempt(Buffer.from('a,b').toString('base64'))).toBe(422);
    expect(await attempt(Buffer.from('PK\u0003\u0004 word/document.xml').toString('base64'))).toBe(
      422,
    );
    expect(await attempt('not base64!')).toBe(422);
    const padded = (size: number) => file(' '.repeat(size - 21));
    expect(await attempt(padded(MAX_WORKBOOK_BYTES))).toBe(201);
    expect(await attempt(padded(MAX_WORKBOOK_BYTES + 3))).toBe(422);
    expect(await attempt(padded(MAX_WORKBOOK_BYTES * 2))).toBe(413);
    const { id } = await u.add();
    expect((await u.browser.patch(u.path(id), { version: 1 })).status).toBe(422);
  });
});

describe('versions', () => {
  it('keeps a copy every ten minutes of work, and restores any of them', async () => {
    const u = await setup();
    const { id } = await u.add();
    await u.saveAs(id, 'two', 1);
    expect(await u.versions(id)).toEqual([]);
    await age(id, 11);
    await u.saveAs(id, 'three', 2);
    await u.saveAs(id, 'four', 3);
    const [copy, ...rest] = await u.versions(id);
    expect(rest).toEqual([]);
    expect(copy).toMatchObject({ name: null, savedBy: 'Test Person' });

    const restore = (versionId: string, version: number) =>
      u.browser.post(u.path(id, '/restore'), { versionId, version });
    expect((await restore(copy.id, 3)).status).toBe(409);
    expect((await restore(copy.id, 4)).body.data.version).toBe(5);
    expect((await u.open(id)).content).toBe(file('two'));
    // What was there before the restore can be brought back too.
    const before = (await u.versions(id))[0];
    await restore(before.id, 5);
    expect((await u.open(id)).content).toBe(file('four'));

    const other = await u.add('Other');
    const foreign = { versionId: copy.id, version: 1 };
    expect((await u.browser.post(u.path(other.id, '/restore'), foreign)).status).toBe(404);
  });

  it('keeps 50 automatic copies and every named one', async () => {
    const u = await setup();
    const { id } = await u.add();
    expect((await u.browser.post(u.path(id, '/versions'), { name: 'Start' })).status).toBe(204);
    for (let version = 1; version <= 53; version++) {
      await age(id, 60);
      expect((await u.saveAs(id, `v${version}`, version)).status).toBe(200);
    }
    const names = (await u.versions(id)).map((v: { name: string | null }) => v.name);
    expect(names.filter((name: string | null) => name === null)).toHaveLength(50);
    expect(names.filter(Boolean)).toEqual(['Start']);
  });

  it('stops at 500 MB in one workspace', async () => {
    const u = await setup();
    const { id } = await u.add();
    // Rows that claim the full size, without sending 500 MB. This database is only for this file.
    await h.db.execute(sql`alter table workbooks drop constraint workbooks_size`);
    const [row] = await h.db.select().from(workbooks).where(eq(workbooks.id, id));
    const full = { ...row!, size: MAX_WORKBOOK_BYTES };
    await h.db
      .insert(workbooks)
      .values(
        Array.from({ length: 100 }, (_, i) => ({ ...full, id: randomUUID(), name: `n${i}` })),
      );
    const refused = await u.browser.post(u.at('/workbooks'), { name: 'x', content: file() });
    expect([refused.status, refused.body.error.code]).toEqual([409, 'STORAGE_FULL']);
    const big = (await u.browser.get(u.at('/workbooks'))).body.data.find(
      (w: { name: string }) => w.name === 'n1',
    );
    await u.browser.delete(u.path(big.id, '?version=1'));
    await u.add();
  });
});

describe('records for sheets', () => {
  const byName = (table: { columns: { name: string }[]; rows: (string | null)[][] }) =>
    table.rows.map((row) => Object.fromEntries(row.map((v, i) => [table.columns[i]!.name, v])));

  it('gives transactions with both sides of a transfer and no invented rates', async () => {
    const u = await setup();
    const main = await u.account();
    const savings = await u.account({ name: 'Savings', type: 'savings' });
    const dollars = await u.account({ name: 'Dollars', currency: 'USD' });
    await u.record(main.id, { description: '=1+1', categoryId: await u.category('Groceries') });
    await u.must(
      u.browser.post(u.at('/transfers'), u.move(main.id, savings.id, { date: '2026-01-11' })),
    );
    await u.record(dollars.id, { date: '2026-01-12', kind: 'income', amount: '7.5' });
    const removed = await u.record(main.id, { date: '2026-01-13' });
    await u.browser.delete(u.at(`/transactions/${removed.id}?version=${removed.version}`));

    const [transactions, accounts] = await u.tables('transactions,accounts');
    expect(transactions).toMatchObject({ key: 'transactions', truncated: false });
    const rows = byName(transactions);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({
      Date: '2026-01-10',
      Description: '=1+1',
      Type: 'Expense',
      Category: 'Groceries',
      Amount: '-10.00',
      'Amount in EUR': '-10.00',
    });
    expect(
      rows
        .slice(1, 3)
        .map((r) => [r['Account'], r['Other account'], r['Amount']])
        .sort(),
    ).toEqual([
      ['Main', 'Savings', '-25.00'],
      ['Savings', 'Main', '25.00'],
    ]);
    expect(rows[3]).toMatchObject({ Amount: '7.50', Currency: 'USD', 'Amount in EUR': null });
    // The sheet and the app show the same balance.
    expect(byName(accounts).find((r) => r['Name'] === 'Main')!['Balance']).toBe(
      await u.balance(main.id),
    );
  });

  it('gives every other kind of record, also when there are none', async () => {
    const u = await setup();
    const result = await u.tables('investments,assets,loans,invoices,loans');
    expect(result.map((t: { key: string }) => t.key)).toEqual([
      'investments',
      'assets',
      'loans',
      'invoices',
    ]);
    for (const table of result) {
      expect(table.rows).toEqual([]);
      expect(table.columns.length).toBeGreaterThan(5);
    }
    await u.must(
      u.browser.post(u.at('/assets'), {
        name: 'Car',
        type: 'vehicle',
        currency: 'EUR',
        acquiredOn: '2026-01-01',
        cost: '9000',
        value: '8000',
      }),
    );
    expect(byName((await u.tables('assets'))[0])[0]).toMatchObject({
      Name: 'Car',
      Cost: '9000.00',
    });
    expect((await u.browser.get(u.at('/workbooks/records?tables=users'))).status).toBe(422);
    expect((await u.browser.get(u.at('/workbooks/records'))).status).toBe(422);
  });
});

it('hides workbooks from other people and lets viewers only read', async () => {
  const owner = await setup();
  const other = await setup();
  const { id } = await owner.add();
  await owner.browser.post(owner.path(id, '/versions'), { name: 'Start' });
  const [version] = await owner.versions(id);
  const reads = ['', '/versions'].map((rest) => owner.path(id, rest));
  reads.push(owner.at('/workbooks'), owner.at('/workbooks/records?tables=accounts'));
  const writes = () => [
    other.browser.post(owner.at('/workbooks'), { name: 'x', content: file() }),
    other.browser.patch(owner.path(id), { name: 'x', version: 1 }),
    other.browser.post(owner.path(id, '/versions'), { name: 'x' }),
    other.browser.post(owner.path(id, '/restore'), { versionId: version.id, version: 1 }),
    other.browser.delete(owner.path(id, '?version=1')),
  ];
  const statuses = async (work: Promise<{ status: number }>[]) =>
    (await Promise.all(work)).map((r) => r.status);
  expect(await statuses(reads.map((path) => other.browser.get(path)))).toEqual([
    404, 404, 404, 404,
  ]);
  expect(await statuses(writes())).toEqual([404, 404, 404, 404, 404]);
  // Nor through a workspace of their own.
  expect((await other.browser.get(other.path(id))).status).toBe(404);

  await h.db
    .insert(workspaceMemberships)
    .values({ workspaceId: owner.workspaceId, userId: other.userId, role: 'viewer' });
  expect(await statuses(reads.map((path) => other.browser.get(path)))).toEqual([
    200, 200, 200, 200,
  ]);
  expect(await statuses(writes())).toEqual([403, 403, 403, 403, 403]);
  expect((await owner.open(id)).name).toBe('Budget');
});
