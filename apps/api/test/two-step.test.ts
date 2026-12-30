import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { recoveryCodes, twoStep } from '../src/db/schema';
import { seal, unseal } from '../src/lib/crypto';
import { codeFor, fromBase32, matchingStep, newSecret, stepAt, toBase32 } from '../src/lib/totp';
import { createHarness, PASSWORD, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const AT = '/users/me/two-step';
/** The current code, or one some steps away. The server allows one step either way. */
const codeOf = (secret: string, offset = 0) => codeFor(secret, stepAt(Date.now()) + offset);
/** A code that no step around now has. */
const wrongFor = (secret: string) => {
  const near = [-2, -1, 0, 1, 2].map((n) => codeOf(secret, n));
  return ['000000', '111111', '222222', '333333', '444444', '555555'].find(
    (code) => !near.includes(code),
  )!;
};
/** Lets a test use the same 30 seconds again. */
const forgetLastCode = (userId: string) =>
  h.db.update(twoStep).set({ lastStep: null }).where(eq(twoStep.userId, userId));

async function protectedUser() {
  const person = await h.signedInUser();
  const setup = await person.browser.post(`${AT}/setup`, { password: PASSWORD });
  const secret = setup.body.data.secret as string;
  const confirmed = await person.browser.post(`${AT}/confirm`, { code: codeOf(secret) });
  expect(confirmed.status).toBe(200);
  const signIn = (code?: string, browser = h.client(), password = PASSWORD) =>
    browser.post('/auth/sign-in', { email: person.email, password, code });
  return { ...person, secret, codes: confirmed.body.data.recoveryCodes as string[], signIn };
}

describe('codes', () => {
  it('match the examples of RFC 6238', () => {
    const secret = toBase32(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    const at = (seconds: number) => codeFor(secret, stepAt(seconds * 1000));
    expect([59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000].map(at)).toEqual([
      '287082',
      '081804',
      '050471',
      '005924',
      '279037',
      '353130',
    ]);
  });
  it('are accepted one step early or late, and no further', () => {
    const secret = newSecret();
    expect(fromBase32(secret)).toHaveLength(20);
    const now = 1_800_000_000_000;
    const step = stepAt(now);
    for (const offset of [-1, 0, 1]) {
      expect(matchingStep(secret, codeFor(secret, step + offset), now)).toBe(step + offset);
    }
    expect(matchingStep(secret, 'abcdef', now)).toBeUndefined();
    expect(matchingStep(secret, '', now)).toBeUndefined();
  });
  it('come from keys that only the right secret and person can open', () => {
    const sealed = seal('a'.repeat(32), 'KEY', 'person-1');
    expect(sealed).not.toContain('KEY');
    expect(unseal('a'.repeat(32), sealed, 'person-1')).toBe('KEY');
    expect(() => unseal('b'.repeat(32), sealed, 'person-1')).toThrow();
    expect(() => unseal('a'.repeat(32), sealed, 'person-2')).toThrow();
  });
  it('need a secret key in production', () => {
    const env = {
      NODE_ENV: 'production',
      DATABASE_URL: 'x',
      APP_ORIGIN: 'https://finora.example.com',
      SMTP_URL: 'smtps://x',
    };
    expect(() => loadConfig(env)).toThrow(/SECRET_KEY: Required/);
    expect(() => loadConfig({ ...env, SECRET_KEY: 'short' })).toThrow(/at least 32/);
    expect(loadConfig({ ...env, SECRET_KEY: 'k'.repeat(32) }).SECRET_KEY).toHaveLength(32);
  });
});

describe('turning it on', () => {
  it('needs the password and a right code, and changes nothing before that', async () => {
    const { browser, email, userId } = await h.signedInUser();
    expect((await browser.post(`${AT}/confirm`, { code: '123456' })).status).toBe(409);
    const refused = await browser.post(`${AT}/setup`, { password: 'nope' });
    expect(refused.body.error.fields).toHaveProperty('password');
    const { body } = await browser.post(`${AT}/setup`, { password: PASSWORD });
    const { secret, link } = body.data;
    expect(link).toBe(
      `otpauth://totp/Finora:${encodeURIComponent(email)}?secret=${secret}&issuer=Finora`,
    );
    const wrong = await browser.post(`${AT}/confirm`, { code: wrongFor(secret) });
    expect(wrong.body.error).toMatchObject({
      code: 'WRONG_CODE',
      fields: { code: expect.stringMatching(/wrong/) },
    });
    expect((await browser.get(AT)).body.data).toEqual({ enabled: false, recoveryCodesLeft: 0 });
    // Not on yet, so the password is still enough.
    const other = h.client();
    expect((await other.post('/auth/sign-in', { email, password: PASSWORD })).status).toBe(200);

    const right = await browser.post(`${AT}/confirm`, { code: codeOf(secret) });
    expect(new Set(right.body.data.recoveryCodes).size).toBe(10);
    expect((await browser.get(AT)).body.data).toEqual({ enabled: true, recoveryCodesLeft: 10 });
    // Other devices had signed in with only the password.
    expect((await other.get('/auth/session')).status).toBe(401);
    expect((await browser.get('/auth/session')).status).toBe(200);
    expect(h.outbox.at(-1)).toMatchObject({
      to: email,
      subject: 'Two-step sign-in is on for Finora',
    });
    expect((await browser.post(`${AT}/setup`, { password: PASSWORD })).status).toBe(409);

    const [row] = await h.db.select().from(twoStep).where(eq(twoStep.userId, userId));
    expect(row!.secret).not.toContain(secret);
    const stored = await h.db.select().from(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    const plain = right.body.data.recoveryCodes[0].replace('-', '');
    expect(JSON.stringify(stored)).not.toContain(plain);
  });
});

describe('signing in', () => {
  it('asks for the code only after the right password, and starts no session without it', async () => {
    const p = await protectedUser();
    const wrongPassword = await p.signIn(codeOf(p.secret, 1), h.client(), 'wrong password');
    expect(wrongPassword.body.error.code).toBe('INVALID_CREDENTIALS');
    const browser = h.client();
    for (const code of [undefined, '', ' ']) {
      const { status, body } = await p.signIn(code, browser);
      expect([status, body.error.code]).toEqual([401, 'TWO_STEP_REQUIRED']);
    }
    const wrong = await p.signIn(wrongFor(p.secret), browser);
    expect([wrong.status, wrong.body.error.code]).toEqual([400, 'WRONG_CODE']);
    expect(browser.cookies()).toEqual({});
    const next = codeOf(p.secret, 1);
    const right = await p.signIn(`${next.slice(0, 3)} ${next.slice(3)}`, browser);
    expect(right.status).toBe(200);
    expect((await browser.get('/auth/session')).status).toBe(200);
  });

  it('accepts each code once, also when it arrives several times at once', async () => {
    const p = await protectedUser();
    // This one turned it on.
    expect((await p.signIn(codeOf(p.secret))).status).toBe(400);
    const code = codeOf(p.secret, 1);
    const answers = await Promise.all([1, 2, 3, 4].map(() => p.signIn(code)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 400, 400, 400]);
  });

  it('accepts a recovery code once and tells the owner', async () => {
    const p = await protectedUser();
    const code = p.codes[0]!.toLowerCase();
    const answers = await Promise.all([1, 2, 3].map(() => p.signIn(code)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 400, 400]);
    const { body } = await p.browser.get(AT);
    expect(body.data.recoveryCodesLeft).toBe(9);
    const mail = h.outbox.filter((m) => m.to === p.email).at(-1)!;
    expect(mail.subject).toBe('A recovery code was used to sign in to Finora');
    expect(mail.text).toContain('You have 9 left');
    // Codes belong to one person.
    const other = await protectedUser();
    expect((await other.signIn(p.codes[1])).status).toBe(400);
  });

  it('stops guesses, and a password reset by email lets the owner back in with a code', async () => {
    const p = await protectedUser();
    const wrong = wrongFor(p.secret);
    const statuses: number[] = [];
    // From different addresses, so only the limit of the person can stop it.
    for (let i = 0; i < 11; i++) statuses.push((await p.signIn(wrong)).status);
    expect(statuses).toEqual([...Array(10).fill(400), 429]);
    expect((await p.signIn(codeOf(p.secret, 1))).status).toBe(429);

    await h.client().post('/auth/forgot-password', { email: p.email });
    const password = `${PASSWORD} 2`;
    const token = h.lastToken(p.email);
    expect((await h.client().post('/auth/reset-password', { token, password })).status).toBe(204);
    const without = await p.signIn(undefined, h.client(), password);
    expect(without.body.error.code).toBe('TWO_STEP_REQUIRED');
    expect((await p.signIn(codeOf(p.secret, 1), h.client(), password)).status).toBe(200);
  });
});

describe('changing it', () => {
  it('replaces the recovery codes with the password and a code', async () => {
    const p = await protectedUser();
    const post = (body: object) => p.browser.post(`${AT}/recovery-codes`, body);
    expect((await post({ password: PASSWORD, code: '' })).status).toBe(422);
    expect((await post({ password: 'nope', code: codeOf(p.secret, 1) })).status).toBe(400);
    const { body } = await post({ password: PASSWORD, code: codeOf(p.secret, 1) });
    expect(body.data.recoveryCodes).toHaveLength(10);
    expect((await p.signIn(p.codes[0])).status).toBe(400);
    expect((await p.signIn(body.data.recoveryCodes[0])).status).toBe(200);
  });

  it('turns off with the password and a code', async () => {
    const p = await protectedUser();
    const off = (body: object) => p.browser.post(`${AT}/disable`, body);
    expect((await off({ password: 'nope', code: p.codes[0] })).status).toBe(400);
    expect((await off({ password: PASSWORD, code: wrongFor(p.secret) })).status).toBe(400);
    expect((await p.browser.get(AT)).body.data.enabled).toBe(true);
    await forgetLastCode(p.userId);
    expect((await off({ password: PASSWORD, code: codeOf(p.secret) })).status).toBe(204);
    expect((await p.signIn()).status).toBe(200);
    expect(await h.db.$count(recoveryCodes, eq(recoveryCodes.userId, p.userId))).toBe(0);
    const again = await off({ password: PASSWORD, code: p.codes[0] });
    expect(again.body.error.code).toBe('TWO_STEP_OFF');
  });
});
