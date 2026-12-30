import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workspaceMemberships } from '../src/db/schema';
import { describeError } from '../src/lib/log';
import { backgroundPlugin } from '../src/plugins/background';
import { createHarness, ORIGIN, PASSWORD, type Harness } from './harness';

let h: Harness;
let routes: { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string }[];
beforeAll(async () => {
  h = await createHarness();
  // Every route the API has, so a new one without a guard fails here.
  const { paths } = (await h.app.inject('/api/docs/json')).json();
  routes = Object.entries(paths as Record<string, object>).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => ({
      method: method.toUpperCase() as (typeof routes)[number]['method'],
      path,
    })),
  );
});
afterAll(() => h.close());

const PUBLIC = [
  'sign-up',
  'verify-email',
  'resend-verification',
  'sign-in',
  'forgot-password',
  'reset-password',
].map((name) => `POST /api/v1/auth/${name}`);
let address = 0;
const call = async (
  route: (typeof routes)[number],
  workspaceId: string,
  cookies: Record<string, string> = {},
) => {
  const response = await h.app.inject({
    method: route.method,
    url: route.path.replace('{workspaceId}', workspaceId).replace(/\{\w+\}/g, () => randomUUID()),
    remoteAddress: `10.77.${Math.floor(++address / 250)}.${address % 250}`,
    cookies,
    headers: { 'x-finora-client': 'web', origin: ORIGIN },
    ...(route.method !== 'GET' && { payload: {} }),
  });
  return `${response.statusCode} ${route.method} ${route.path}`;
};
const nameOf = (route: (typeof routes)[number]) => `${route.method} ${route.path}`;

describe('every route', () => {
  it('needs a session, except for signing up and in', async () => {
    expect(routes.length).toBeGreaterThan(100);
    const guarded = routes.filter((r) => !PUBLIC.includes(nameOf(r)));
    expect(routes.length - guarded.length).toBe(PUBLIC.length);
    const answers = await Promise.all(guarded.map((r) => call(r, randomUUID())));
    expect(answers.filter((a) => !a.startsWith('401'))).toEqual([]);
  });

  it('of a workspace is not found by people outside it, and changes nothing for viewers', async () => {
    const [owner, other] = [await h.signedInUser(), await h.signedInUser()];
    const inside = routes.filter((r) => r.path.includes('{workspaceId}'));
    const cookies = other.browser.cookies();
    const outside = await Promise.all(inside.map((r) => call(r, owner.workspaceId, cookies)));
    expect(outside.filter((a) => !a.startsWith('404'))).toEqual([]);

    await h.db
      .insert(workspaceMemberships)
      .values({ workspaceId: owner.workspaceId, userId: other.userId, role: 'viewer' });
    const changes = inside.filter((r) => r.method !== 'GET');
    const answers = await Promise.all(changes.map((r) => call(r, owner.workspaceId, cookies)));
    // Marking your own notifications as read changes no records.
    const refused = answers.filter((a) => !a.includes('/notifications'));
    expect(refused.length).toBeGreaterThan(60);
    expect(refused.filter((a) => !a.startsWith('403'))).toEqual([]);
  });

  it('answers a malformed workspace address with not found', async () => {
    const { browser } = await h.signedInUser();
    expect((await browser.get("/workspaces/1'%20or%20true/accounts")).status).toBe(404);
  });

  it('checks who is asking before it reads what they send', async () => {
    const response = await h.app.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${randomUUID()}/workbooks`,
      headers: { 'x-finora-client': 'web', origin: ORIGIN, 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('passwords', () => {
  it('tell their owner by email when they change', async () => {
    const { email, browser } = await h.signedInUser();
    const subjects = () => h.outbox.filter((m) => m.to === email).map((m) => m.subject);
    const wrong = { currentPassword: 'nope', newPassword: `${PASSWORD} 2` };
    expect((await browser.post('/users/me/password', wrong)).status).toBe(400);
    expect(subjects()).not.toContain('Your Finora password was changed');
    const right = { ...wrong, currentPassword: PASSWORD };
    expect((await browser.post('/users/me/password', right)).status).toBe(204);
    expect(subjects().at(-1)).toBe('Your Finora password was changed');

    await browser.post('/auth/forgot-password', { email });
    const token = h.lastToken(email);
    expect((await browser.post('/auth/reset-password', { token, password: PASSWORD })).status).toBe(
      204,
    );
    expect(subjects().slice(-2)).toEqual([
      'Reset your Finora password',
      'Your Finora password was changed',
    ]);
  });
});

describe('emails', () => {
  const run = async (failures: number, delays: number[], stopAfter?: number) => {
    let tries = 0;
    const app = Fastify();
    await app.register(
      backgroundPlugin(
        {
          async send() {
            if (++tries <= failures) throw new Error('Mail server is away');
          },
        },
        delays,
      ),
    );
    await app.ready();
    app.deliver({ to: 'a@example.com', subject: 'Hello', text: 'Hi' });
    if (stopAfter === undefined) await app.settled();
    else await new Promise((done) => setTimeout(done, stopAfter));
    await app.close();
    return tries;
  };
  it('are tried again when the mail server is away', async () => {
    expect(await run(2, [1, 1, 1])).toBe(3);
    expect(await run(9, [1, 1])).toBe(3);
  });
  it('do not keep a stopping server waiting', async () => {
    expect(await run(1, [60_000], 20)).toBe(2);
  });
});

describe('the log', () => {
  it('leaves out the values of a failed query', async () => {
    const secret = 'someone@example.com';
    const error = await h.db
      .execute(sql`select ${secret}::int`)
      .then(() => null)
      .catch((e: unknown) => e);
    // The error itself does contain it.
    expect(String((error as Error).message)).toContain(secret);
    const logged = describeError(error);
    expect(JSON.stringify(logged)).not.toContain(secret);
    expect(logged).toMatchObject({ message: 'A database query failed', code: '22P02' });
    expect(logged.stack).toContain(' at ');
    expect(describeError(new Error('Plain')).message).toBe('Plain');
  });
});
