import { eq, getTableName, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { users, workspaceMemberships } from '../src/db/schema';
import { RECORDS } from '../src/modules/erase';
import { createHarness, PASSWORD, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const rows = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) =>
  (await h.db.execute<T>(query)).rows;
const byName: string[] = RECORDS.map((table) => getTableName(table));
const remove = (browser: ReturnType<Harness['client']>, body: object = { password: PASSWORD }) =>
  browser.post('/users/me/delete', body);

/** Puts something in every table that belongs to a workspace. */
async function fill(w: string, user: string) {
  const [id, day] = [() => randomUUID(), '2026-01-05'];
  const a = {
    account: id(),
    category: id(),
    asset: id(),
    loan: id(),
    fund: id(),
    contact: id(),
    invoice: id(),
    bill: id(),
    goal: id(),
    book: id(),
    transfer: id(),
    entry: id(),
  };
  const run = (query: ReturnType<typeof sql>) => h.db.execute(query);
  await run(sql`insert into accounts (id, workspace_id, type_code, name, currency, opening_balance, opening_date, created_by)
    values (${a.account}, ${w}, 'checking', 'Main', 'EUR', 100, ${day}, ${user})`);
  await run(
    sql`insert into categories (id, workspace_id, kind, name) values (${a.category}, ${w}, 'expense', 'Private')`,
  );
  await run(
    sql`insert into category_rules (workspace_id, match, match_key, kind, category_id) values (${w}, 'x', 'x', 'expense', ${a.category})`,
  );
  await run(
    sql`insert into budgets (workspace_id, category_id, starts_on, currency, amount) values (${w}, ${a.category}, '2026-01-01', 'EUR', 10)`,
  );
  await run(
    sql`insert into assets (id, workspace_id, name, type, currency, acquired_on, cost) values (${a.asset}, ${w}, 'Car', 'vehicle', 'EUR', ${day}, 10)`,
  );
  await run(
    sql`insert into asset_valuations (workspace_id, asset_id, valued_on, value) values (${w}, ${a.asset}, ${day}, 9)`,
  );
  await run(
    sql`insert into loans (id, workspace_id, name, type, currency, amount, starts_on) values (${a.loan}, ${w}, 'Loan', 'car', 'EUR', 10, ${day})`,
  );
  await run(
    sql`insert into investments (id, workspace_id, name, type, currency) values (${a.fund}, ${w}, 'Fund', 'fund', 'EUR')`,
  );
  await run(
    sql`insert into investment_prices (workspace_id, investment_id, price_date, price) values (${w}, ${a.fund}, ${day}, 9)`,
  );
  await run(
    sql`insert into contacts (id, workspace_id, name, is_customer, is_supplier) values (${a.contact}, ${w}, 'Client', true, true)`,
  );
  await run(sql`insert into invoices (id, workspace_id, direction, status, contact_id, category_id, currency, issue_date, due_date, net, tax, total)
    values (${a.invoice}, ${w}, 'purchase', 'issued', ${a.contact}, ${a.category}, 'EUR', ${day}, ${day}, 10, 0, 10)`);
  await run(
    sql`insert into invoice_lines (invoice_id, position, description, quantity, unit_price, tax_rate) values (${a.invoice}, 1, 'Work', 1, 10, 0)`,
  );
  await run(sql`insert into transfers (id, workspace_id) values (${a.transfer}, ${w})`);
  await run(sql`insert into transactions (id, workspace_id, account_id, category_id, kind, status, occurred_on, amount, currency, description, created_by)
    values (${a.entry}, ${w}, ${a.account}, ${a.category}, 'expense', 'posted', ${day}, -5, 'EUR', 'Secret', ${user})`);
  for (const [column, value, kind] of [
    ['transfer_id', a.transfer, 'transfer'],
    ['asset_id', a.asset, 'capital'],
    ['loan_id', a.loan, 'capital'],
    ['investment_id', a.fund, 'capital'],
    ['invoice_id', a.invoice, 'expense'],
  ] as const) {
    await run(sql`insert into transactions (workspace_id, account_id, kind, status, occurred_on, amount, currency, description, ${sql.identifier(column)})
      values (${w}, ${a.account}, ${kind}, 'posted', ${day}, -5, 'EUR', 'Linked', ${value})`);
  }
  await run(
    sql`insert into invoice_payments (workspace_id, invoice_id, transaction_id, paid_on, amount) values (${w}, ${a.invoice}, ${a.entry}, ${day}, 5)`,
  );
  await run(
    sql`insert into investment_transactions (workspace_id, investment_id, transaction_id, kind, occurred_on, quantity, amount) values (${w}, ${a.fund}, ${a.entry}, 'buy', ${day}, 1, 5)`,
  );
  await run(
    sql`insert into loan_entries (workspace_id, loan_id, kind, occurred_on, principal, interest, principal_transaction_id) values (${w}, ${a.loan}, 'payment', ${day}, -5, 0, ${a.entry})`,
  );
  await run(sql`insert into bills (id, workspace_id, kind, name, amount, currency, first_due, repeat_unit, account_id, category_id)
    values (${a.bill}, ${w}, 'bill', 'Rent', 5, 'EUR', ${day}, 'month', ${a.account}, ${a.category})`);
  await run(
    sql`insert into bill_payments (workspace_id, bill_id, due_date, status, transaction_id) values (${w}, ${a.bill}, ${day}, 'paid', ${a.entry})`,
  );
  await run(
    sql`insert into savings_goals (id, workspace_id, name, target, currency) values (${a.goal}, ${w}, 'Trip', 10, 'EUR')`,
  );
  await run(
    sql`insert into goal_contributions (workspace_id, goal_id, amount, occurred_on) values (${w}, ${a.goal}, 1, ${day})`,
  );
  await run(
    sql`insert into workbooks (id, workspace_id, name, content, size, updated_by) values (${a.book}, ${w}, 'Plan', 'x', 1, ${user})`,
  );
  await run(
    sql`insert into workbook_versions (workspace_id, workbook_id, content, size, saved_at) values (${w}, ${a.book}, 'x', 1, now())`,
  );
  await run(
    sql`insert into exchange_rates (workspace_id, from_currency, to_currency, rate, rate_date) values (${w}, 'USD', 'EUR', 0.9, ${day})`,
  );
  await run(
    sql`insert into notifications (workspace_id, user_id, type, event_key, data) values (${w}, ${user}, 'bill_due', 'k', '{}')`,
  );
  await run(
    sql`insert into idempotency_keys (workspace_id, key, request_hash) values (${w}, ${id()}, 'x')`,
  );
}
const count = async (workspaces: string[]) =>
  Object.fromEntries(
    await Promise.all(
      byName.map(async (name) => {
        const [row] = await rows<{ n: number }>(
          sql`select count(*)::int n from ${sql.identifier(name)} where workspace_id in ${workspaces}`,
        );
        return [name, row!.n] as const;
      }),
    ),
  );

describe('the list of records to erase', () => {
  it('has every table of a workspace, those that point to others first', async () => {
    const tables = await rows<{ name: string }>(sql`
      select table_name name from information_schema.columns
      where table_schema = 'public' and column_name = 'workspace_id'`);
    expect([...byName].sort()).toEqual(tables.map((t) => t.name).sort());
    const links = await rows<{ child: string; parent: string }>(sql`
      select conrelid::regclass::text child, confrelid::regclass::text parent from pg_constraint
      where contype = 'f' and confrelid::regclass::text <> 'workspaces'`);
    const wrong = links.filter(
      ({ child, parent }) =>
        byName.includes(parent) && byName.indexOf(child) > byName.indexOf(parent),
    );
    expect(wrong).toEqual([]);
  });
});

describe('deleting your account', () => {
  it('erases every record of all workspaces, and nothing of anyone else', async () => {
    const [ana, ben] = [await h.signedInUser(), await h.signedInUser()];
    const business = async (p: typeof ana) =>
      (await p.browser.post('/workspaces', { name: 'Firm', baseCurrency: 'EUR' })).body.data
        .id as string;
    const mine = [ana.workspaceId, await business(ana), await business(ana)];
    const theirs = [ben.workspaceId, await business(ben)];
    for (const id of mine) await fill(id, ana.userId);
    for (const id of theirs) await fill(id, ben.userId);
    // One the person had deleted before, which only marks it.
    expect((await ana.browser.delete(`/workspaces/${mine[2]}`)).status).toBe(204);
    // Ana may look at Ben's business, and recorded something there.
    await h.db
      .insert(workspaceMemberships)
      .values({ workspaceId: theirs[1]!, userId: ana.userId, role: 'editor' });
    await h.db.execute(
      sql`update transactions set created_by = ${ana.userId} where workspace_id = ${theirs[1]}`,
    );
    const before = await count(mine);
    expect(Object.entries(before).filter(([, n]) => n === 0)).toEqual([]);
    const others = await count(theirs);

    const done = await remove(ana.browser);
    expect(done.status).toBe(204);
    expect(ana.browser.cookies()).toEqual({});
    expect(Object.values(await count(mine)).every((n) => n === 0)).toBe(true);
    expect(await count(theirs)).toEqual({
      ...others,
      workspace_memberships: others.workspace_memberships! - 1,
    });
    expect((await ben.browser.get(`/workspaces/${theirs[1]}/transactions`)).status).toBe(200);

    // The person appears nowhere any more, in any column of any table.
    const columns = await rows<{ t: string; c: string }>(sql`
      select table_name t, column_name c from information_schema.columns
      where table_schema = 'public' and udt_name in ('uuid', 'text', 'jsonb')`);
    for (const { t, c } of columns) {
      const [row] = await rows<{ n: number }>(sql`
        select count(*)::int n from ${sql.identifier(t)}
        where ${sql.identifier(c)}::text like ${`%${ana.userId}%`} or ${sql.identifier(c)}::text like ${`%${ana.email}%`}`);
      expect(row!.n, `${t}.${c}`).toBe(0);
    }
    expect(h.outbox.at(-1)).toMatchObject({
      to: ana.email,
      subject: 'Your Finora account was deleted',
    });
    expect(
      (await h.client().post('/auth/sign-in', { email: ana.email, password: PASSWORD })).status,
    ).toBe(401);
    // The email is free again.
    const again = await h.client().post('/auth/sign-up', h.signUpBody(ana.email));
    expect(again.status).toBe(202);
    expect(await h.findUser(ana.email)).toBeDefined();
  });

  it('needs the password, and the code when two-step sign-in is on', async () => {
    const { browser, userId } = await h.signedInUser();
    expect((await remove(browser, {})).status).toBe(422);
    const wrong = await remove(browser, { password: 'nope' });
    expect(wrong.body.error.fields).toHaveProperty('password');
    const { codeFor, stepAt } = await import('../src/lib/totp');
    const setup = await browser.post('/users/me/two-step/setup', { password: PASSWORD });
    const code = codeFor(setup.body.data.secret, stepAt(Date.now()));
    const on = await browser.post('/users/me/two-step/confirm', { code });
    expect((await remove(browser)).body.error.code).toBe('TWO_STEP_REQUIRED');
    const reused = await remove(browser, { password: PASSWORD, code });
    expect(reused.body.error.code).toBe('WRONG_CODE');
    expect(await h.db.$count(users, eq(users.id, userId))).toBe(1);
    const right = { password: PASSWORD, code: on.body.data.recoveryCodes[0] };
    expect((await remove(browser, right)).status).toBe(204);
    expect(await h.db.$count(users, eq(users.id, userId))).toBe(0);
  });

  it('waits until nobody else uses a business', async () => {
    const [ana, ben] = [await h.signedInUser(), await h.signedInUser()];
    const { body } = await ana.browser.post('/workspaces', { name: 'Shop', baseCurrency: 'EUR' });
    await h.db
      .insert(workspaceMemberships)
      .values({ workspaceId: body.data.id, userId: ben.userId, role: 'viewer' });
    const refused = await remove(ana.browser);
    expect(refused.body.error).toMatchObject({
      code: 'WORKSPACE_IN_USE',
      message: expect.stringMatching(/Shop/),
    });
    expect((await ana.browser.get('/auth/session')).status).toBe(200);
    await ana.browser.delete(`/workspaces/${body.data.id}`);
    expect((await remove(ana.browser)).status).toBe(204);
  });
});
