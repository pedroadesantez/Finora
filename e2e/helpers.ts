import AxeBuilder from '@axe-core/playwright';
import {
  expect,
  test as base,
  type APIRequestContext,
  type Locator,
  type Page,
} from '@playwright/test';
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
  // React recovers from some errors without a trace on the page, so every test looks for them.
  page: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await use(page);
    expect(errors, 'errors on the page').toEqual([]);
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
      for (const file of readdirSync(OUTBOX)
        // Names start with the time. Messages of earlier runs are left alone.
        .filter((name) => name.endsWith('.json') && parseInt(name) > Date.now() - 600_000)
        .sort()
        .reverse()) {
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
export async function createUser(
  request: APIRequestContext,
  basics: { baseCurrency?: string; timezone?: string } = {},
) {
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
    ...basics,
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
  // Soft, so one run reports the problems of every page.
  expect.soft(overflow, `${name} scrolls sideways`).toBe(0);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect.soft(violations.map((v) => `${name}: ${v.id} ${v.nodes[0]?.html}`)).toEqual([]);
  await page.screenshot({ path: `test-results/screens/${name}.png` });
}

export const drawer = (page: Page) => page.getByRole('dialog');
/** A line in a list or a table. */
export const row = (page: Page, text: string) =>
  page.getByRole('row').or(page.getByRole('listitem')).filter({ hasText: text });

/** Opens a page the way people do: from the bar at the bottom, or from “More”. */
export async function go(page: Page, name: string) {
  const bar = page.getByRole('navigation', { name: 'Main' });
  await expect(bar).toBeVisible();
  if (name === 'Notifications')
    return page
      .getByRole('banner')
      .getByRole('link', { name: /^Notifications/ })
      .click();
  const tab = bar.getByRole('link', { name, exact: true });
  if (await tab.count()) return tab.click();
  await bar.getByRole('button', { name: 'More' }).click();
  await drawer(page).getByRole('link', { name, exact: true }).click();
  await expect(drawer(page)).toHaveCount(0);
}
/** Opens the workspace with this name. Only there for people who have more than one. */
export async function openWorkspace(page: Page, name: string) {
  await page.getByRole('button', { name: 'More' }).click();
  await drawer(page).getByLabel('Workspace').selectOption({ label: name });
  await expect(drawer(page)).toHaveCount(0);
}
export async function signOut(page: Page) {
  await page.getByRole('button', { name: 'More' }).click();
  await drawer(page).getByRole('button', { name: 'Sign out' }).click();
}
export const accountRow = (page: Page, name: string) =>
  page.getByRole('listitem').filter({ hasText: name });
/** The local calendar day in Lisbon, the time zone of the test user. */
export const day = (offset = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(
    Date.now() + offset * 86_400_000,
  );

export async function addAccount(
  page: Page,
  values: { name: string; type?: string; currency?: string; opening: string; from?: string },
) {
  await page.goto('/accounts');
  await page.getByRole('button', { name: 'Add account' }).click();
  const form = drawer(page);
  await form.getByLabel('Account name').fill(values.name);
  if (values.type) await form.getByLabel('Type').selectOption(values.type);
  if (values.currency) await form.getByLabel('Currency').selectOption(values.currency);
  await form.getByLabel(/Opening balance|Amount owed/).fill(values.opening);
  await form.getByLabel('Balance as of').fill(values.from ?? day(-60));
  await form.getByRole('button', { name: 'Add account' }).click();
  await expect(accountRow(page, values.name)).toBeVisible();
}

export async function fillEntry(form: Locator, values: Record<string, string>) {
  for (const [label, value] of Object.entries(values)) {
    const field = form.getByLabel(label);
    if ((await field.evaluate((node) => node.tagName)) === 'SELECT')
      await field.selectOption({ label: value });
    else await field.fill(value);
  }
}
export async function save(page: Page) {
  await drawer(page).getByRole('button', { name: /^Save/ }).click();
  await expect(drawer(page)).toHaveCount(0);
}
