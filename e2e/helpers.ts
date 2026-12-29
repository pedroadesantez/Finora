import AxeBuilder from '@axe-core/playwright';
import { expect, test as base, type APIRequestContext, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUTBOX } from './global-setup';

/**
 * Gives every test its own client address, as different visitors have. The rate limits stay on,
 * and tests running together do not use up each other's allowance.
 */
export const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  extraHTTPHeaders: async ({}, use) => {
    const [a, b, c] = randomBytes(3);
    await use({ 'x-forwarded-for': `10.${a}.${b}.${c}` });
  },
});
export { expect };

export const PASSWORD = 'correct horse battery';
export const newEmail = () => `e2e-${randomBytes(5).toString('hex')}@example.com`;

/** The newest link of the given kind that was emailed to this address. */
export async function emailedLink(email: string, path: string) {
  let link: string | undefined;
  await expect
    .poll(() => {
      for (const file of readdirSync(OUTBOX).sort().reverse()) {
        const message = JSON.parse(readFileSync(join(OUTBOX, file), 'utf8'));
        if (message.to !== email) continue;
        link = message.text.match(new RegExp(`https?://\\S+${path}#\\S+`))?.[0];
        if (link) return true;
      }
      return false;
    })
    .toBe(true);
  return link!;
}

/** Creates a confirmed account through the API, for tests about something else. */
export async function createUser(request: APIRequestContext) {
  const email = newEmail();
  const post = async (path: string, data: object) => {
    const response = await request.post(`/api/v1/auth/${path}`, {
      data,
      headers: { 'x-finora-client': 'web' },
    });
    expect(response.ok()).toBe(true);
  };
  await post('sign-up', {
    email,
    password: PASSWORD,
    displayName: 'Ines Duarte',
    baseCurrency: 'EUR',
    timezone: 'Europe/Lisbon',
  });
  const link = await emailedLink(email, '/verify-email');
  await post('verify-email', { token: link.split('token=')[1] });
  return email;
}

export async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Fails on sideways scrolling or accessibility problems, and saves a screenshot. */
export async function inspect(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${name} scrolls sideways`).toBe(0);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${name}: ${v.id} ${v.nodes[0]?.html}`)).toEqual([]);
  await page.screenshot({ path: `test-results/screens/${name}.png` });
}
