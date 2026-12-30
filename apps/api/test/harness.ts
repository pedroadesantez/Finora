import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { InjectOptions } from 'fastify';
import { inject } from 'vitest';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { createDatabase } from '../src/db/client';
import { users } from '../src/db/schema';
import type { Message } from '../src/lib/mailer';
import { createTestDatabase } from './databases';

export const PASSWORD = 'correct horse battery';
export const ORIGIN = 'http://localhost:5173';
let counter = 0;

export async function createHarness(env: Record<string, string> = {}) {
  const database = await createTestDatabase(inject('template'));
  const { db, pool } = createDatabase(database.url, 10);
  const outbox: Message[] = [];
  const app = await buildApp({
    db,
    config: loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: database.url,
      APP_ORIGIN: ORIGIN,
      LOG_LEVEL: 'silent',
      ...env,
    }),
    mailer: {
      async send(message) {
        outbox.push(message);
      },
    },
  });

  /** A separate browser: its own cookies and IP address. */
  function client() {
    const n = ++counter;
    const remoteAddress = `10.0.${Math.floor(n / 250)}.${(n % 250) + 1}`;
    let cookies: Record<string, string> = {};
    const request = async (
      method: InjectOptions['method'],
      path: string,
      payload?: object,
      headers: Record<string, string> = {},
    ) => {
      const response = await app.inject({
        method,
        url: `/api/v1${path}`,
        remoteAddress,
        cookies,
        headers: {
          'x-finora-client': 'web',
          origin: ORIGIN,
          ...(method === 'POST' && { 'idempotency-key': randomUUID() }),
          ...headers,
        },
        ...(payload && { payload }),
      });
      await app.settled();
      for (const cookie of response.cookies) {
        if (cookie.value) cookies = { ...cookies, [cookie.name]: cookie.value };
        else cookies = {};
      }
      return {
        status: response.statusCode,
        body: response.body ? response.json() : null,
        response,
      };
    };
    return {
      get: (path: string) => request('GET', path),
      post: (path: string, body: object = {}, headers?: Record<string, string>) =>
        request('POST', path, body, headers),
      put: (path: string, body: object) => request('PUT', path, body),
      patch: (path: string, body: object) => request('PATCH', path, body),
      delete: (path: string) => request('DELETE', path),
      cookies: () => cookies,
      setCookies: (value: Record<string, string>) => {
        cookies = value;
      },
    };
  }

  const lastToken = (email: string) => {
    const message = outbox.filter((m) => m.to === email).at(-1);
    const token = message?.text.match(/#token=([\w-]+)/)?.[1];
    if (!token) throw new Error(`No link was emailed to ${email}`);
    return token;
  };
  const newEmail = () => `person${++counter}@example.com`;
  const signUpBody = (email: string) => ({
    email,
    password: PASSWORD,
    displayName: 'Test Person',
    baseCurrency: 'EUR',
    timezone: 'Europe/Lisbon',
  });

  async function signedInUser() {
    const email = newEmail();
    const browser = client();
    await browser.post('/auth/sign-up', signUpBody(email));
    await browser.post('/auth/verify-email', { token: lastToken(email) });
    const { body } = await browser.post('/auth/sign-in', { email, password: PASSWORD });
    return {
      email,
      browser,
      userId: body.data.user.id as string,
      workspaceId: body.data.workspaces[0].id as string,
    };
  }
  /** A signed-in person with shortcuts for recording money. Their main currency is EUR. */
  async function ledger() {
    const person = await signedInUser();
    const at = (path: string) => `/workspaces/${person.workspaceId}${path}`;
    const { browser } = person;
    const must = async (work: ReturnType<typeof browser.post>) => {
      const result = await work;
      if (result.status !== 201) throw new Error(JSON.stringify(result.body));
      return result.body.data;
    };
    const account = (change: object = {}) =>
      must(
        browser.post(at('/accounts'), {
          name: 'Main',
          type: 'checking',
          currency: 'EUR',
          openingBalance: '100.00',
          openingDate: '2026-01-01',
          ...change,
        }),
      );
    const entry = (accountId: string, change: object = {}) => ({
      kind: 'expense',
      accountId,
      amount: '10.00',
      date: '2026-01-10',
      description: 'Lunch',
      ...change,
    });
    const record = (accountId: string, change: object = {}) =>
      must(browser.post(at('/transactions'), entry(accountId, change)));
    const move = (fromAccountId: string, toAccountId: string, change: object = {}) => ({
      fromAccountId,
      toAccountId,
      amount: '25.00',
      date: '2026-01-10',
      description: 'Savings',
      ...change,
    });
    const balance = async (id: string) =>
      (await browser.get(at(`/accounts/${id}`))).body.data.balance as string;
    const category = async (name: string) =>
      (await browser.get(at('/categories'))).body.data.find(
        (c: { name: string }) => c.name === name,
      ).id as string;
    return { ...person, at, account, entry, record, move, must, balance, category };
  }
  const findUser = async (email: string) =>
    (await db.select().from(users).where(eq(users.email, email)))[0];

  return {
    app,
    db,
    outbox,
    client,
    lastToken,
    newEmail,
    signUpBody,
    signedInUser,
    ledger,
    findUser,
    async close() {
      await app.close();
      await pool.end();
      await database.drop();
    },
  };
}
export type Harness = Awaited<ReturnType<typeof createHarness>>;
