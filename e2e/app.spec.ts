import {
  createUser,
  emailedLink,
  expect,
  go,
  inspect,
  newEmail,
  PASSWORD,
  signIn,
  signOut,
  test,
} from './helpers';

test('sign up, confirm, sign in, finish setup and sign out', async ({ page }) => {
  const email = newEmail();
  await page.goto('/sign-up');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Enter your name')).toBeVisible();
  await expect(page.getByText('Use at least 12 characters')).toBeVisible();

  await page.getByLabel('Name').fill('Ines Duarte');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Main currency').selectOption('EUR');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();

  await page.goto('/sign-in');
  await signIn(page, email);
  await expect(page.getByText('Confirm your email address before signing in.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send the email again' })).toBeVisible();

  await page.goto(await emailedLink(email, '/verify-email'));
  await expect(page).toHaveURL('/verify-email');
  await page.getByRole('button', { name: 'Confirm email' }).click();
  await page.getByRole('link', { name: 'Continue to sign in' }).click();
  await signIn(page, email);
  await expect(page.getByRole('heading', { name: 'Hello, Ines Duarte' })).toBeVisible();
  await expect(page.getByText('Euro (EUR)')).toBeVisible();

  await page.getByRole('link', { name: /Country/ }).click();
  await page.getByLabel('Country').selectOption('PT');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Changes saved', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Country')).toHaveValue('PT');
  await go(page, 'Home');
  await expect(page.getByText('Portugal')).toBeVisible();

  await signOut(page);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('reset a forgotten password', async ({ page, request }) => {
  const email = await createUser(request);
  await page.goto('/sign-in');
  await signIn(page, email, 'not my password');
  await expect(page.getByRole('alert')).toHaveText('The email or password is incorrect.');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText('a link is on its way')).toBeVisible();
  const link = await emailedLink(email, '/reset-password');
  await page.goto(link);
  await page.getByLabel('New password').fill('a different password');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByText('Password changed.')).toBeVisible();
  await signIn(page, email, 'a different password');
  await expect(page.getByRole('heading', { name: /Hello/ })).toBeVisible();

  await page.goto(link);
  await page.getByLabel('New password').fill('yet another password');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByRole('alert')).toContainText('already used');
});

test('opens the requested page after sign-in, but never another site', async ({
  page,
  request,
}) => {
  const email = await createUser(request);
  await page.goto('/settings/security');
  await expect(page).toHaveURL(/sign-in\?next=/);
  await signIn(page, email);
  await expect(page).toHaveURL('/settings/security');
  await page.goto('/sign-in?next=//example.com');
  await expect(page).toHaveURL('/');
  await page.goto('/nothing-here');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});

test('profile and preferences persist', async ({ page, request }) => {
  const email = await createUser(request);
  await page.goto('/settings');
  await signIn(page, email);
  await page.getByRole('link', { name: 'Profile' }).click();
  await page.getByLabel('Name').fill('Ines D.');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('dialog').getByText('Ines D.')).toBeVisible();
  await page.getByRole('button', { name: 'Close menu' }).click();

  await page.getByRole('link', { name: 'Back' }).click();
  await page.getByRole('link', { name: 'Preferences' }).click();
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  await page.getByLabel('Theme').selectOption('dark');
  await page.getByLabel('Number and date format').selectOption('de-DE');
  await expect(page.getByText('12.345,67')).toBeVisible();
  await page.getByLabel('Week starts on').selectOption('Sunday');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByLabel('Week starts on')).toHaveValue('0');
  await expect(page.getByLabel('Number and date format')).toHaveValue('de-DE');
});

test('change password and end another session', async ({ page, request, browser }) => {
  const email = await createUser(request);
  const other = await (await browser.newContext()).newPage();
  await other.goto('/sign-in');
  await signIn(other, email);
  await expect(other.getByRole('heading', { name: /Hello/ })).toBeVisible();

  await page.goto('/settings/security');
  await signIn(page, email);
  await page.getByLabel('Current password').fill('wrong password');
  await page.getByLabel('New password').fill('a different password');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('This password is incorrect')).toBeVisible();

  await page.getByRole('button', { name: 'End session' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'End session' }).click();
  await expect(page.getByText('Session ended', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'End session' })).toHaveCount(0);
  await go(other, 'Settings');
  await other.getByRole('link', { name: 'Security' }).click();
  await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible();

  await page.getByLabel('Current password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Changes saved', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Current password')).toHaveValue('');
});

test('explains when the server cannot be reached', async ({ page }) => {
  await page.goto('/sign-in');
  await page.route('**/api/**', (route) => route.abort());
  await signIn(page, 'a@example.com');
  await expect(page.getByRole('alert')).toContainText('Could not reach Finora');
});

test('the basics stay on one line on a narrow phone', async ({ page, request }) => {
  const email = await createUser(request, { baseCurrency: 'KES', timezone: 'Africa/Nairobi' });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/sign-in');
  await signIn(page, email);
  for (const value of ['Kenyan Shilling (KES)', 'Africa/Nairobi']) {
    const lines = await page.getByText(value, { exact: true }).evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length;
    });
    expect(lines, value).toBe(1);
  }
  await inspect(page, 'narrow-basics');
});

for (const [device, viewport] of [
  ['large', { width: 430, height: 932 }],
  ['phone', { width: 360, height: 740 }],
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`pages are accessible and fit: ${device}, ${colorScheme}`, async ({
      browser,
      request,
    }) => {
      const email = await createUser(request);
      const context = await browser.newContext({ viewport, colorScheme });
      const page = await context.newPage();
      const problems: string[] = [];
      page.on('console', (m) => {
        // The browser logs the expected 401 of a signed-out visitor.
        if (m.type() === 'error' && !m.text().includes('401')) problems.push(m.text());
      });
      page.on('pageerror', (error) => problems.push(error.message));
      const name = (part: string) => `${device}-${colorScheme}-${part}`;
      await page.goto('/sign-up');
      await page.getByRole('button', { name: 'Create account' }).click();
      await expect(page.getByText('Enter your name')).toBeVisible();
      await inspect(page, name('sign-up'));
      await page.goto('/sign-in');
      await signIn(page, email);
      await expect(page.getByRole('heading', { name: /Hello/ })).toBeVisible();
      await inspect(page, name('home'));
      if (device === 'phone') {
        await page.getByRole('button', { name: 'More' }).click();
        await inspect(page, name('menu'));
        await page.getByRole('dialog').getByRole('link', { name: 'Settings' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
      for (const tab of [
        'profile',
        'preferences',
        'workspace',
        'categories',
        'exchange-rates',
        'security',
      ]) {
        await page.goto(`/settings/${tab}`);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        if (tab === 'security') await expect(page.getByText('This device')).toBeVisible();
        await inspect(page, name(tab));
      }
      expect(problems).toEqual([]);
    });
  }
}
