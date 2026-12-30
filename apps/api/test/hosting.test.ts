import { afterEach, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config';
import { createMailer } from '../src/lib/mailer';
import { createHarness, PASSWORD } from './harness';

afterEach(() => vi.unstubAllGlobals());

const production = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://nobody@localhost/none',
  APP_ORIGIN: 'https://finora.example.com',
  SECRET_KEY: 'x'.repeat(44),
  MAIL_FROM: 'Finora <me@example.com>',
};

it('only lets the listed addresses sign up, without telling others', async () => {
  const h = await createHarness({ SIGN_UP_EMAILS: 'Owner@example.com, second@example.com' });
  try {
    const signUp = (email: string) =>
      h.client().post('/auth/sign-up', {
        email,
        password: PASSWORD,
        displayName: 'Person',
        baseCurrency: 'KES',
        timezone: 'Africa/Nairobi',
      });
    const stranger = await signUp('stranger@example.com');
    expect(h.outbox).toEqual([]);
    const owner = await signUp('OWNER@example.com');
    expect(owner.status).toBe(202);
    expect(stranger.status).toBe(202);
    expect(stranger.body).toEqual(owner.body);
    expect(h.outbox.map((m) => m.to)).toEqual(['owner@example.com']);
  } finally {
    await h.close();
  }
});

it('sends email over https with Brevo, and hides the details of a refusal', async () => {
  const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  request.mockResolvedValue(new Response('{}', { status: 201 }));
  vi.stubGlobal('fetch', request);
  const mailer = createMailer(loadConfig({ ...production, BREVO_API_KEY: 'the-key' }));
  const message = { to: 'owner@example.com', subject: 'Hello', text: 'Line' };
  await mailer.send(message);
  const [url, init] = request.mock.calls[0]!;
  expect(url).toBe('https://api.brevo.com/v3/smtp/email');
  expect(init.headers).toMatchObject({ 'api-key': 'the-key' });
  expect(JSON.parse(init.body as string)).toEqual({
    sender: { name: 'Finora', email: 'me@example.com' },
    to: [{ email: 'owner@example.com' }],
    subject: 'Hello',
    textContent: 'Line',
  });
  request.mockResolvedValue(new Response('owner@example.com the-key', { status: 401 }));
  await expect(mailer.send(message)).rejects.toThrow(/^Brevo refused the email with status 401$/);
});

it('needs a way to send email in production, and real addresses in the list', () => {
  expect(() => loadConfig(production)).toThrow('SMTP_URL');
  expect(() => loadConfig({ ...production, BREVO_API_KEY: 'k', SIGN_UP_EMAILS: 'me' })).toThrow(
    'SIGN_UP_EMAILS',
  );
});
