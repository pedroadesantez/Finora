import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { codeFor, stepAt } from '../apps/api/src/lib/totp';
import { addAccount, createUser, drawer, expect, inspect, PASSWORD, signIn, test } from './helpers';

const signOut = (page: Page) => page.getByRole('button', { name: 'Sign out' }).click();

test('two-step sign-in: turn on, sign in, recover and turn off', async ({ page, request }) => {
  const email = await createUser(request);
  await page.goto('/settings/security');
  await signIn(page, email);
  await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
  await drawer(page).getByLabel('Your password').fill('wrong password');
  await drawer(page).getByRole('button', { name: 'Continue' }).click();
  await expect(drawer(page).getByText('This password is incorrect')).toBeVisible();
  await drawer(page).getByLabel('Your password').fill(PASSWORD);
  await drawer(page).getByRole('button', { name: 'Continue' }).click();

  const key = (await drawer(page).getByTestId('setup-key').innerText()).replace(/\s/g, '');
  const qr = drawer(page).getByRole('img', { name: /QR code/ });
  await expect(qr).toBeVisible();
  // Kept so that the picture can be read with a real scanner.
  await qr.screenshot({ path: 'test-results/screens/two-step-qr.png' });
  await expect(drawer(page).getByRole('link', { name: /On this phone/ })).toHaveAttribute(
    'href',
    `otpauth://totp/Finora:${encodeURIComponent(email)}?secret=${key}&issuer=Finora`,
  );
  await inspect(page, 'two-step-setup');
  const code = (offset = 0) => codeFor(key, stepAt(Date.now()) + offset);
  await drawer(page).getByRole('button', { name: 'Turn on' }).click();
  await expect(drawer(page).getByText('Enter the code')).toBeVisible();
  await drawer(page).getByRole('textbox', { name: 'Code' }).fill(code());
  await drawer(page).getByRole('button', { name: 'Turn on' }).click();
  const list = drawer(page).getByRole('list', { name: 'Recovery codes' }).getByRole('listitem');
  await expect(list).toHaveCount(10);
  const codes = await list.allInnerTexts();
  const saving = page.waitForEvent('download');
  await drawer(page).getByRole('button', { name: 'Download' }).click();
  const file = readFileSync(await (await saving).path(), 'utf8');
  for (const each of codes) expect(file).toContain(each);
  await inspect(page, 'two-step-codes');
  await drawer(page).getByRole('button', { name: 'I saved them' }).click();
  await expect(page.getByText('On. 10 recovery codes left.')).toBeVisible();
  await inspect(page, 'two-step-on');

  await signOut(page);
  await signIn(page, email);
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await inspect(page, 'two-step-sign-in');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Enter the code', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Code' }).fill('000 000');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText(/This code is wrong or was already used\. Wait/)).toBeVisible();
  await page.getByRole('textbox', { name: 'Code' }).fill(code(1));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('This device')).toBeVisible();

  await signOut(page);
  await signIn(page, email);
  await page.getByRole('button', { name: 'Use another account' }).click();
  await signIn(page, email);
  await page.getByRole('textbox', { name: 'Code' }).fill(codes[0]!);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('This device')).toBeVisible();

  await page.goto('/settings/security');
  await expect(page.getByText('On. 9 recovery codes left.')).toBeVisible();
  await page.getByRole('button', { name: 'New recovery codes' }).click();
  await drawer(page).getByLabel('Your password').fill(PASSWORD);
  await drawer(page).getByRole('textbox', { name: 'Code' }).fill(codes[1]!);
  await drawer(page).getByRole('button', { name: 'Make new codes' }).click();
  await expect(list).toHaveCount(10);
  const fresh = await list.allInnerTexts();
  await drawer(page).getByRole('button', { name: 'I saved them' }).click();
  await page.getByRole('button', { name: 'Turn off' }).click();
  await drawer(page).getByLabel('Your password').fill(PASSWORD);
  await drawer(page).getByRole('textbox', { name: 'Code' }).fill(fresh[0]!);
  await drawer(page).getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('button', { name: 'Turn on two-step sign-in' })).toBeVisible();
  await signOut(page);
  await signIn(page, email);
  await expect(page.getByText('This device')).toBeVisible();
});

test('an account is deleted with everything in it', async ({ page, request }) => {
  const email = await createUser(request);
  await page.goto('/accounts');
  await signIn(page, email);
  await expect(page.getByRole('heading', { name: 'Accounts', level: 1 })).toBeVisible();
  await addAccount(page, { name: 'Daily', opening: '10.00' });
  await page.goto('/settings/security');
  await page.getByRole('button', { name: 'Delete account' }).click();
  const button = drawer(page).getByRole('button', { name: 'Delete my account' });
  await button.click();
  await expect(drawer(page).getByText('Enter your password')).toBeVisible();
  await expect(drawer(page).getByText('Tick this to continue')).toBeVisible();
  await inspect(page, 'delete-account');
  await drawer(page).getByLabel('Your password').fill('wrong password');
  await drawer(page)
    .getByLabel(/I understand/)
    .check();
  await button.click();
  await expect(drawer(page).getByText('This password is incorrect')).toBeVisible();
  await drawer(page).getByLabel('Your password').fill(PASSWORD);
  await button.click();
  await expect(page.getByRole('heading', { name: 'Your account was deleted' })).toBeVisible();
  await inspect(page, 'account-deleted');
  await page.goto('/accounts');
  await expect(page).toHaveURL(/sign-in/);
  await signIn(page, email);
  await expect(page.getByText('The email or password is incorrect.')).toBeVisible();
});

test('two-step and delete panels fit a phone in dark colors', async ({ page, request }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const email = await createUser(request);
  await page.goto('/settings/security');
  await signIn(page, email);
  await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
  await drawer(page).getByLabel('Your password').fill(PASSWORD);
  await drawer(page).getByRole('button', { name: 'Continue' }).click();
  await expect(drawer(page).getByRole('img', { name: /QR code/ })).toBeVisible();
  await inspect(page, 'phone-two-step-setup');
  await drawer(page).getByRole('button', { name: 'Close' }).click();
  // Leaving halfway changes nothing.
  await expect(page.getByText('Off. Anyone with your password can sign in.')).toBeVisible();
  await page.getByRole('button', { name: 'Delete account' }).click();
  await expect(drawer(page).getByLabel('Your password')).toBeVisible();
  await inspect(page, 'phone-delete-account');
});
