/**
 * Measures the API with a large history, in a throwaway database: `pnpm --filter @finora/api speed`.
 * Add part of a name to measure only what contains it.
 * One person has 100,000 entries over ten years, and others have 100,000 more.
 */
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { createDatabase } from '../src/db/client';
import { createTestDatabase } from './databases';

const ORIGIN = 'http://localhost:5173';
/** Slower than this at the median is worth a look. */
const TARGET_MS = 750;
/** Reports over all ten years, and 20,000 rows for a spreadsheet, may take longer. */
const LARGE_TARGET_MS = 2000;
/** Erasing 200,000 entries happens once. A request may take two minutes. */
const DELETE_TARGET_MS = 60_000;
const RUNS = 3;

const database = await createTestDatabase();
const { db, pool } = createDatabase(database.url, 10, 0);
let mail = '';
const app = await buildApp({
  db,
  config: loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: database.url,
    APP_ORIGIN: ORIGIN,
    LOG_LEVEL: 'silent',
  }),
  mailer: {
    async send({ text }) {
      mail = text;
    },
  },
});

let slow = 0;
try {
  let cookies: Record<string, string> = {};
  const call = async (method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) => {
    const response = await app.inject({
      method,
      url: `/api/v1${path}`,
      cookies,
      // A new address each time, so the rate limits do not get in the way.
      remoteAddress: `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250)).join('.')}`,
      headers: { 'x-finora-client': 'web', origin: ORIGIN, 'idempotency-key': randomUUID() },
      ...(payload && { payload }),
    });
    if (response.statusCode >= 300) throw new Error(`${method} ${path}: ${response.body}`);
    for (const { name, value } of response.cookies) cookies = { [name]: value };
    return { data: response.body ? response.json().data : null, size: response.body.length };
  };

  const email = 'speed@example.com';
  const password = 'correct horse battery';
  await call('POST', '/auth/sign-up', {
    email,
    password,
    displayName: 'Speed',
    baseCurrency: 'EUR',
    timezone: 'Europe/Lisbon',
  });
  await call('POST', '/auth/verify-email', { token: mail.match(/#token=([\w-]+)/)![1] });
  const session = (await call('POST', '/auth/sign-in', { email, password })).data;
  const id: string = session.workspaces[0].id;
  const { id: business } = (
    await call('POST', '/workspaces', { name: 'Firm', baseCurrency: 'EUR' })
  ).data;

  /** Accounts, categories and entries for one workspace, spread over ten years. */
  const fill = async (workspace: string, entries: number) => {
    await db.execute(sql`
      insert into accounts (workspace_id, name, type_code, currency, opening_balance, opening_date)
      select ${workspace}, 'Account ' || n, 'checking', case when n = 5 then 'USD' else 'EUR' end,
        1000, current_date - 3700 from generate_series(1, 5) n`);
    await db.execute(sql`
      with a as (select id, currency, row_number() over (order by name) n from accounts where workspace_id = ${workspace}),
        c as (select id, kind, row_number() over (partition by kind order by name) n, count(*) over (partition by kind) total
          from categories where workspace_id = ${workspace})
      insert into transactions (workspace_id, account_id, category_id, kind, status, occurred_on, amount, currency, description)
      select ${workspace}, a.id, case when i % 11 <> 0 then c.id end, e.kind::entry_kind, 'posted',
        current_date - (i % 3650), case when e.kind = 'income' then 1 else -1 end * (5 + (i * 7919) % 20000 / 100.0),
        a.currency, 'Shop ' || (i * 31) % 500 || ' ' || i
      from generate_series(1, ${entries}::int) i
      cross join lateral (select case when i % 10 = 0 then 'income' else 'expense' end kind) e
      join a on a.n = 1 + i % 5
      left join c on c.kind::text = e.kind and c.n = 1 + (i / 10) % c.total`);
  };
  const others = await db.execute<{ id: string }>(sql`
    insert into workspaces (name, kind, base_currency, created_by)
    select 'Other ' || n, 'business', 'EUR', ${session.user.id} from generate_series(1, 10) n returning id`);
  await fill(id, 100_000);
  await fill(business, 20_000);
  for (const other of others.rows) await fill(other.id, 8_000);

  await db.execute(sql`
    insert into exchange_rates (workspace_id, from_currency, to_currency, rate, rate_date)
    select w, c, 'EUR', 0.8 + (n % 200) / 1000.0, current_date - n
    from generate_series(0, 3699) n, unnest(array['USD', 'GBP']) c, unnest(array[${id}, ${business}]::uuid[]) w`);
  await db.execute(sql`
    with i as (insert into investments (workspace_id, name, type, currency)
      select ${id}, 'Fund ' || n, 'fund', 'USD' from generate_series(1, 20) n returning id),
    b as (insert into investment_transactions (workspace_id, investment_id, kind, occurred_on, quantity, amount)
      select ${id}, i.id, 'buy', current_date - m * 30, 1, 100 from i, generate_series(1, 120) m)
    insert into investment_prices (workspace_id, investment_id, price_date, price)
    select ${id}, i.id, current_date - d, 90 + d % 50 from i, generate_series(0, 1499) d`);
  await db.execute(sql`
    with c as (insert into contacts (workspace_id, name, is_customer, is_supplier)
      select ${business}, 'Client ' || n, true, true from generate_series(1, 300) n returning id, name),
    n as (select id, name, row_number() over () n from c),
    v as (insert into invoices (workspace_id, direction, status, contact_id, number, currency, issue_date, due_date, net, tax, total, parties)
      select ${business}, 'sale', 'issued', n.id, 'INV-' || i, 'EUR', current_date - i % 3000, current_date - i % 3000 + 30,
        100, 23, 123, jsonb_build_object('customer', jsonb_build_object('name', n.name))
      from generate_series(1, 10000) i join n on n.n = 1 + i % 300 returning id, issue_date, number),
    l as (insert into invoice_lines (invoice_id, position, description, quantity, unit_price, tax_rate)
      select id, 1, 'Work', 1, 100, 23 from v)
    insert into invoice_payments (workspace_id, invoice_id, paid_on, amount)
    select ${business}, id, issue_date, 123 from v where right(number, 1) <> '0'`);
  await db.execute(sql`analyze`);

  const today = new Date().toISOString().slice(0, 10);
  const from = `${Number(today.slice(0, 4)) - 9}-01-01`;
  const at = `/workspaces/${id}`;
  const firm = `/workspaces/${business}`;
  const account = (await call('GET', `${at}/accounts`)).data[0];
  const entry = {
    kind: 'expense',
    accountId: account.id,
    amount: '10',
    date: today,
    description: 'Shop',
  };
  await call('POST', `${at}/category-rules`, {
    match: 'shop 31',
    categoryId: (await call('GET', `${at}/categories`)).data.find(
      (c: { kind: string }) => c.kind === 'expense',
    ).id,
  });
  const checks: [string, () => Promise<{ size: number }>][] = [
    ...[
      `${at}/dashboard`,
      `${at}/accounts`,
      `${at}/categories`,
      `${at}/transactions?pageSize=50`,
      `${at}/transactions?pageSize=50&page=1500`,
      `${at}/transactions?pageSize=50&search=shop%20499`,
      `${at}/transactions?pageSize=50&sort=amount`,
      `${at}/budgets?month=${today.slice(0, 7)}`,
      `${at}/calendar?month=${today.slice(0, 7)}`,
      `${at}/notifications`,
      `${at}/insights`,
      `${at}/insights/forecast?days=90`,
      `${at}/category-rules/suggestions`,
      `${at}/category-rules/matches`,
      `${at}/exchange-rates`,
      `${at}/net-worth`,
      `${at}/investments`,
      ...['income', 'cash-flow', 'net-worth', 'tax'].map(
        (kind) => `${at}/reports/${kind}?from=${from}&to=${today}`,
      ),
      `${at}/workbooks/records?tables=transactions`,
      `${firm}/invoices?direction=sale`,
      `${firm}/invoices?direction=sale&search=client%2012`,
      `${firm}/business/summary?from=${from}&to=${today}`,
      `${firm}/contacts`,
      `${firm}/net-worth`,
      `${firm}/notifications`,
      `${firm}/reports/tax?from=${from}&to=${today}`,
    ].map((path): [string, () => Promise<{ size: number }>] => [
      path.replace(at, '').replace(firm, 'firm'),
      () => call('GET', path),
    ]),
    ['add a transaction', () => call('POST', `${at}/transactions`, entry)],
  ];
  const only = process.argv[2] ?? '';
  for (const [name, run] of checks.filter(([name]) => name.includes(only))) {
    const times: number[] = [];
    let size = 0;
    try {
      for (let i = 0; i < RUNS; i++) {
        const start = performance.now();
        ({ size } = await run());
        times.push(performance.now() - start);
        // One very slow answer says enough.
        if (times[0]! > 5000) break;
      }
    } catch (error) {
      console.log(`  FAILED  ${name} ${(error as Error).message.slice(0, 200)}`);
      slow++;
      continue;
    }
    const middle = times.sort((a, b) => a - b)[times.length >> 1]!;
    const target = /reports|records/.test(name) ? LARGE_TARGET_MS : TARGET_MS;
    if (middle > target) slow++;
    console.log(
      `${middle > target ? 'SLOW' : '    '} ${middle.toFixed(0).padStart(6)} ms ${(size / 1024).toFixed(0).padStart(6)} KB  ${name}`,
    );
  }
  if ('delete the account'.includes(only)) {
    const start = performance.now();
    await call('POST', '/users/me/delete', { password });
    const time = performance.now() - start;
    if (time > DELETE_TARGET_MS) slow++;
    console.log(
      `${time > DELETE_TARGET_MS ? 'SLOW' : '    '} ${time.toFixed(0).padStart(6)} ms      0 KB  delete the account`,
    );
  }
  console.log(`\n${slow} of ${checks.length + 1} above their target`);
} finally {
  await app.close();
  await pool.end();
  await database.drop();
}
process.exitCode = slow ? 1 : 0;
