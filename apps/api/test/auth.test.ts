import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLogs, authTokens, sessions, users, workspaceMemberships } from '../src/db/schema';
import { purgeExpired } from '../src/plugins/auth';
import { createHarness, PASSWORD, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());
const DAY = 86_400_000;

describe('sign-up', () => {
  it('creates a user, settings and an owned personal workspace', async () => {
    const { browser, userId } = await h.signedInUser();
    const { body } = await browser.get('/auth/session');
    expect(body.data.settings.timezone).toBe('Europe/Lisbon');
    expect(body.data.workspaces).toMatchObject([
      { kind: 'personal', role: 'owner', baseCurrency: 'EUR' },
    ]);
    const log = await h.db.select().from(auditLogs).where(eq(auditLogs.userId, userId));
    expect(log.map((entry) => entry.action)).toEqual(
      expect.arrayContaining(['user.signed_up', 'user.email_verified', 'session.started']),
    );
  });

  it('stores an Argon2id hash and never returns it', async () => {
    const { email, browser } = await h.signedInUser();
    expect((await h.findUser(email))?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(JSON.stringify((await browser.get('/auth/session')).body)).not.toMatch(/hash|argon/i);
  });

  it('answers the same for a taken email and leaves the account unchanged', async () => {
    const { email } = await h.signedInUser();
    const before = await h.findUser(email);
    const fresh = await h.client().post('/auth/sign-up', h.signUpBody(h.newEmail()));
    const taken = await h
      .client()
      .post('/auth/sign-up', { ...h.signUpBody(email), password: 'attacker password' });
    expect(taken.status).toBe(202);
    expect(taken.body).toEqual(fresh.body);
    expect((await h.findUser(email))?.passwordHash).toBe(before?.passwordHash);
    expect(h.outbox.at(-1)).toMatchObject({
      to: email,
      subject: 'You already have a Finora account',
    });
  });

  it('creates one account when the same sign-up arrives several times at once', async () => {
    const email = h.newEmail();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => h.client().post('/auth/sign-up', h.signUpBody(email))),
    );
    expect(results.map((r) => r.status)).toEqual([202, 202, 202, 202]);
    const rows = await h.db.select().from(users).where(eq(users.email, email));
    expect(rows).toHaveLength(1);
    const owned = await h.db
      .select()
      .from(workspaceMemberships)
      .where(eq(workspaceMemberships.userId, rows[0]!.id));
    expect(owned).toHaveLength(1);
  });

  it('reports each invalid field', async () => {
    const { status, body } = await h.client().post('/auth/sign-up', {
      email: 'x',
      password: 'short',
      displayName: '',
      baseCurrency: 'ZZZ',
    });
    expect(status).toBe(422);
    expect(Object.keys(body.error.fields).sort()).toEqual([
      'baseCurrency',
      'displayName',
      'email',
      'password',
    ]);
  });
});

describe('email verification', () => {
  it('blocks sign-in until the email is confirmed', async () => {
    const email = h.newEmail();
    const browser = h.client();
    await browser.post('/auth/sign-up', h.signUpBody(email));
    const blocked = await browser.post('/auth/sign-in', { email, password: PASSWORD });
    expect([blocked.status, blocked.body.error.code]).toEqual([403, 'EMAIL_NOT_VERIFIED']);
    const wrong = await browser.post('/auth/sign-in', { email, password: 'wrong password' });
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('accepts a link once, including when it is opened twice at the same time', async () => {
    const email = h.newEmail();
    await h.client().post('/auth/sign-up', h.signUpBody(email));
    const token = h.lastToken(email);
    const results = await Promise.all([
      h.client().post('/auth/verify-email', { token }),
      h.client().post('/auth/verify-email', { token }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 400]);
  });

  it('rejects an expired link and a link meant for something else', async () => {
    const email = h.newEmail();
    const browser = h.client();
    await browser.post('/auth/sign-up', h.signUpBody(email));
    const token = h.lastToken(email);
    expect((await browser.post('/auth/reset-password', { token, password: PASSWORD })).status).toBe(
      400,
    );
    const user = await h.findUser(email);
    await h.db
      .update(authTokens)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(authTokens.userId, user!.id));
    const expired = await browser.post('/auth/verify-email', { token });
    expect([expired.status, expired.body.error.code]).toEqual([400, 'INVALID_TOKEN']);
    await browser.post('/auth/resend-verification', { email });
    expect((await browser.post('/auth/verify-email', { token: h.lastToken(email) })).status).toBe(
      204,
    );
  });
});

describe('sessions', () => {
  it('sets an HttpOnly cookie and stores only its hash', async () => {
    const { browser, userId, email } = await h.signedInUser();
    const { response } = await browser.post('/auth/sign-in', { email, password: PASSWORD });
    const cookie = response.cookies[0]!;
    expect(cookie).toMatchObject({
      name: 'finora_session',
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
    });
    const rows = await h.db.select().from(sessions).where(eq(sessions.userId, userId));
    expect(rows.some((row) => row.tokenHash === cookie.value)).toBe(false);
  });

  it('answers the same for an unknown email and a wrong password', async () => {
    const { email } = await h.signedInUser();
    const wrong = await h.client().post('/auth/sign-in', { email, password: 'not the password' });
    const unknown = await h
      .client()
      .post('/auth/sign-in', { email: h.newEmail(), password: 'not the password' });
    expect(wrong.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
  });

  it('makes the old cookie useless after sign-out', async () => {
    const { browser } = await h.signedInUser();
    const stolen = browser.cookies();
    expect((await browser.post('/auth/sign-out')).status).toBe(204);
    browser.setCookies(stolen);
    expect((await browser.get('/auth/session')).status).toBe(401);
  });

  it.each([
    ['past its absolute limit', { expiresAt: new Date(Date.now() - 1000) }],
    ['idle for over a week', { lastSeenAt: new Date(Date.now() - 8 * DAY) }],
  ])('rejects a session %s, then purges it', async (_name, change) => {
    const { browser, userId } = await h.signedInUser();
    await h.db.update(sessions).set(change).where(eq(sessions.userId, userId));
    expect((await browser.get('/auth/session')).status).toBe(401);
    await purgeExpired(h.db);
    expect(await h.db.select().from(sessions).where(eq(sessions.userId, userId))).toHaveLength(0);
  });

  it('rejects the session of a deleted user', async () => {
    const { browser, userId } = await h.signedInUser();
    await h.db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, userId));
    expect((await browser.get('/auth/session')).status).toBe(401);
  });
});

describe('password reset', () => {
  it('changes the password, ends every session and retires other links', async () => {
    const { email, browser } = await h.signedInUser();
    const visitor = h.client();
    await visitor.post('/auth/forgot-password', { email });
    const first = h.lastToken(email);
    await visitor.post('/auth/forgot-password', { email });
    const second = h.lastToken(email);
    const password = 'a brand new password';
    expect((await visitor.post('/auth/reset-password', { token: second, password })).status).toBe(
      204,
    );
    expect((await visitor.post('/auth/reset-password', { token: first, password })).status).toBe(
      400,
    );
    expect((await browser.get('/auth/session')).status).toBe(401);
    expect((await visitor.post('/auth/sign-in', { email, password: PASSWORD })).status).toBe(401);
    expect((await visitor.post('/auth/sign-in', { email, password })).status).toBe(200);
  });

  it('sends nothing for an unknown email but answers the same', async () => {
    const { email } = await h.signedInUser();
    const known = await h.client().post('/auth/forgot-password', { email });
    const count = h.outbox.length;
    const unknown = await h.client().post('/auth/forgot-password', { email: h.newEmail() });
    expect(unknown.body).toEqual(known.body);
    expect(h.outbox).toHaveLength(count);
  });
});

describe('rate limits', () => {
  it('stops password guessing even when the guesses arrive together', async () => {
    const { email } = await h.signedInUser();
    const attacker = h.client();
    const results = await Promise.all(
      Array.from({ length: 14 }, () =>
        attacker.post('/auth/sign-in', { email, password: 'guess' }),
      ),
    );
    expect(results.filter((r) => r.status === 401)).toHaveLength(10);
    expect(results.filter((r) => r.status === 429)).toHaveLength(4);
    expect((await h.client().post('/auth/sign-in', { email, password: PASSWORD })).status).toBe(
      200,
    );
  });

  it('limits emails sent to one address', async () => {
    const { email } = await h.signedInUser();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await h.client().post('/auth/forgot-password', { email })).status);
    }
    expect(statuses.at(0)).toBe(202);
    expect(statuses.at(-1)).toBe(429);
  });

  it('limits requests from one address to sign-in routes', async () => {
    const browser = h.client();
    let last = 0;
    for (let i = 0; i < 21; i++) {
      last = (await browser.post('/auth/sign-in', { email: 'bad', password: 'x' })).status;
    }
    expect(last).toBe(429);
  });
});
