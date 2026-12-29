import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { createHarness, PASSWORD, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness({ APP_ORIGIN: 'https://finora.example' });
});
afterAll(() => h.close());
const origin = 'https://finora.example';

describe('request protection', () => {
  it.each([
    ['GET', '/auth/session'],
    ['POST', '/auth/sign-out'],
    ['PATCH', '/users/me'],
    ['PATCH', '/users/me/settings'],
    ['POST', '/users/me/password'],
    ['GET', '/users/me/sessions'],
    ['GET', '/workspaces'],
  ] as const)('%s %s needs a session', async (method, path) => {
    const response = await h.app.inject({
      method,
      url: `/api/v1${path}`,
      headers: { 'x-finora-client': 'web', origin },
      ...(method !== 'GET' && {
        payload: { displayName: 'A', theme: 'dark', currentPassword: 'a', newPassword: PASSWORD },
      }),
    });
    expect(response.statusCode).toBe(401);
  });

  it.each([
    ['without the client header', { origin }],
    ['from another site', { origin: 'https://evil.example', 'x-finora-client': 'web' }],
  ])('rejects changes %s', async (_name, headers) => {
    const response = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/sign-in',
      headers: headers as Record<string, string>,
      payload: { email: 'a@example.com', password: 'x' },
    });
    expect([response.statusCode, response.json().error.code]).toEqual([403, 'CSRF_REJECTED']);
  });

  it('uses a Secure __Host- cookie on https', async () => {
    const email = h.newEmail();
    const browser = h.client();
    await browser.post('/auth/sign-up', h.signUpBody(email), { origin });
    await browser.post('/auth/verify-email', { token: h.lastToken(email) }, { origin });
    const { response } = await browser.post(
      '/auth/sign-in',
      { email, password: PASSWORD },
      { origin },
    );
    expect(response.cookies[0]).toMatchObject({ name: '__Host-finora_session', secure: true });
  });

  it('sends security headers and forbids caching', async () => {
    const { headers } = await h.app.inject('/api/v1/health');
    expect(headers['content-security-policy']).toContain("script-src 'self'");
    expect(headers['strict-transport-security']).toBeDefined();
    expect(headers['cache-control']).toBe('no-store');
    expect(headers['access-control-allow-origin']).toBeUndefined();
  });

  it('ignores X-Forwarded-For unless a proxy is configured', async () => {
    const email = h.newEmail();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const response = await h.app.inject({
        method: 'POST',
        url: '/api/v1/auth/sign-in',
        remoteAddress: '10.9.9.9',
        headers: { 'x-finora-client': 'web', origin, 'x-forwarded-for': `1.2.3.${i}` },
        payload: { email, password: 'guess' },
      });
      statuses.push(response.statusCode);
    }
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('errors and docs', () => {
  it('uses one error shape for unknown routes and malformed JSON', async () => {
    expect((await h.client().get('/nope')).body.error.code).toBe('NOT_FOUND');
    const response = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/sign-in',
      headers: { 'x-finora-client': 'web', origin, 'content-type': 'application/json' },
      payload: '{bad',
    });
    expect([response.statusCode, response.json().error.code]).toEqual([400, 'BAD_REQUEST']);
  });

  it('reports readiness and describes every route', async () => {
    expect((await h.app.inject('/api/v1/health/ready')).statusCode).toBe(200);
    const spec = (await h.app.inject('/api/docs/json')).json();
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(['/api/v1/auth/sign-in', '/api/v1/workspaces/{workspaceId}']),
    );
    const body = spec.paths['/api/v1/auth/sign-in'].post.requestBody;
    expect(JSON.stringify(body)).toContain('password');
  });
});

describe('configuration', () => {
  const base = { DATABASE_URL: 'postgres://secret-value', APP_ORIGIN: 'http://localhost' };
  it('refuses an unsafe production setup without printing values', () => {
    const load = () => loadConfig({ ...base, NODE_ENV: 'production' });
    expect(load).toThrow(/APP_ORIGIN: Must be https[\s\S]*SMTP_URL: Required/);
    expect(load).not.toThrow(/secret-value/);
  });
  it('treats empty optional values as missing', () => {
    expect(loadConfig({ ...base, WEB_DIST: '' }).WEB_DIST).toBeUndefined();
  });
});
