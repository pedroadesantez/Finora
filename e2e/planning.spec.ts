import type { Page } from '@playwright/test';
import {
  accountRow,
  addAccount,
  createUser,
  day,
  drawer,
  expect,
  fillEntry,
  go,
  inspect,
  PASSWORD,
  row,
  save,
  signIn,
  test,
} from './helpers';

const item = (page: Page, text: string) => page.getByRole('listitem').filter({ hasText: text });
const nav = (page: Page, name: string) => go(page, name);

async function start(page: Page, email: string) {
  await page.goto('/accounts');
  await signIn(page, email);
  await expect(page.getByText('Add your first account')).toBeVisible();
  await addAccount(page, { name: 'Daily', opening: '1,000.00' });
}

test('a bill waits for confirmation, then becomes an expense', async ({ page, request }) => {
  await start(page, await createUser(request));
  await nav(page, 'Bills');
  await page.getByRole('button', { name: 'Add bill' }).click();
  await drawer(page).getByRole('button', { name: 'Add', exact: true }).click();
  await expect(drawer(page).getByText('Enter a valid amount')).toBeVisible();
  await fillEntry(drawer(page), {
    Name: 'Electricity',
    'Expected amount': '60',
    'Next due date': day(-1),
    'Usual account': 'Daily (EUR)',
    Category: 'Utilities',
  });
  await drawer(page).getByRole('button', { name: 'Add', exact: true }).click();
  await expect(item(page, 'Electricity')).toContainText('Overdue since');
  await expect(page.getByText('About €60.00 a month')).toBeVisible();

  await nav(page, 'Accounts');
  await expect(accountRow(page, 'Daily')).toContainText('€1,000.00');
  await nav(page, 'Notifications');
  await expect(page.getByText('Electricity was due')).toBeVisible();

  await nav(page, 'Home');
  await page.getByRole('button', { name: 'Pay Electricity' }).click();
  await expect(drawer(page).getByLabel('Amount paid')).toHaveValue('60.00');
  await fillEntry(drawer(page), { 'Amount paid': '63.40' });
  await drawer(page).getByRole('button', { name: 'Record payment' }).click();
  await expect(drawer(page)).toHaveCount(0);
  await expect(page.getByText('€936.60')).toBeVisible();
  await nav(page, 'Notifications');
  await expect(page.getByText('You are up to date')).toBeVisible();

  // Deleting the expense makes the bill due again; it can then be skipped, and that undone.
  await nav(page, 'Transactions');
  await expect(row(page, 'Electricity')).toContainText('-€63.40');
  await page.getByRole('button', { name: 'Electricity' }).click();
  await drawer(page).getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(row(page, 'Electricity')).toHaveCount(0);
  await nav(page, 'Bills');
  await expect(item(page, 'Electricity')).toContainText('Overdue since');
  await page.getByRole('button', { name: 'Pay Electricity' }).click();
  await drawer(page).getByRole('button', { name: 'Skip this date' }).click();
  await expect(item(page, 'Electricity')).not.toContainText('Overdue');
  await page.getByRole('button', { name: 'Edit Electricity' }).click();
  await drawer(page).getByRole('button', { name: 'Undo' }).click();
  await expect(drawer(page).getByText('No payments yet')).toBeVisible();
  await drawer(page).getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('heading', { name: 'Stopped and finished' })).toBeVisible();
});

test('budgets follow spending', async ({ page, request }) => {
  await start(page, await createUser(request));
  await nav(page, 'Transactions');
  await page.getByRole('button', { name: 'Add transaction' }).click();
  await fillEntry(drawer(page), {
    Account: 'Daily (EUR)',
    Amount: '120',
    Description: 'Market',
    Category: 'Groceries',
    Date: day(),
  });
  await save(page);
  await nav(page, 'Budgets');
  await page.getByRole('button', { name: 'Set budget for Groceries' }).click();
  await expect(drawer(page).getByLabel('Category')).toHaveValue(/.+/);
  await fillEntry(drawer(page), { 'Amount per month': '100' });
  await save(page);
  await expect(item(page, 'Groceries')).toContainText('€20.00 over');
  await page.getByRole('button', { name: 'Groceries' }).click();
  await fillEntry(drawer(page), { 'Amount per month': '200' });
  await save(page);
  await expect(item(page, 'Groceries')).toContainText('€80.00 left');
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(item(page, 'Groceries')).toContainText('€200.00 left');
  await page.getByRole('button', { name: 'Groceries' }).click();
  await drawer(page)
    .getByRole('button', { name: /^End from/ })
    .click();
  await expect(page.getByText('No budgets this month')).toBeVisible();
  await page.getByRole('button', { name: 'Previous month' }).click();
  await expect(item(page, 'Groceries')).toContainText('€80.00 left');
});

test('savings goals grow, shrink and finish', async ({ page, request }) => {
  await start(page, await createUser(request));
  await nav(page, 'Goals');
  await page.getByRole('button', { name: 'Add goal' }).click();
  await fillEntry(drawer(page), { 'What are you saving for': 'Bicycle', 'Target (EUR)': '300' });
  await drawer(page).getByRole('button', { name: 'Add goal' }).click();
  const update = async (what: string, amount: string) => {
    await page.getByRole('button', { name: 'Update savings for Bicycle' }).click();
    await fillEntry(drawer(page), { 'What do you want to do': what, Amount: amount });
    await drawer(page).getByRole('button', { name: 'Save', exact: true }).click();
  };
  await update('Set money aside', '100');
  await expect(item(page, 'Bicycle')).toContainText('€200.00 to go');
  await update('Take money back', '150');
  await expect(drawer(page).getByText('This is more than you have set aside')).toBeVisible();
  await fillEntry(drawer(page), { 'What do you want to do': 'Set money aside', Amount: '200' });
  await drawer(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(item(page, 'Bicycle')).toContainText('Goal reached');
  await nav(page, 'Accounts');
  await expect(accountRow(page, 'Daily')).toContainText('€1,000.00');
  await nav(page, 'Notifications');
  await page.getByRole('link', { name: 'You reached your goal: Bicycle' }).click();
  await expect(page).toHaveURL('/goals');
  await expect(page.getByText('unread')).toHaveCount(0);
});

for (const [device, viewport] of [
  ['large', { width: 430, height: 932 }],
  ['phone', { width: 360, height: 740 }],
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`planning pages are accessible and fit: ${device}, ${colorScheme}`, async ({
      browser,
      playwright,
      extraHTTPHeaders,
    }) => {
      const context = await browser.newContext({ viewport, colorScheme });
      const api = await playwright.request.newContext({
        baseURL: 'http://localhost:4100',
        extraHTTPHeaders: { ...extraHTTPHeaders, 'x-finora-client': 'web' },
      });
      const email = await createUser(api);
      const session = await api.post('/api/v1/auth/sign-in', {
        data: { email, password: PASSWORD },
      });
      const base = `/api/v1/workspaces/${(await session.json()).data.workspaces[0].id}`;
      const send = async (path: string, data: object, method = 'POST') => {
        const response = await api.fetch(`${base}/${path}`, {
          method,
          data,
          headers: { 'idempotency-key': crypto.randomUUID() },
        });
        expect(response.ok(), await response.text()).toBe(true);
        return response.status() === 204 ? null : (await response.json()).data;
      };
      const categories = (await (await api.get(`${base}/categories`)).json()).data;
      const category = (name: string) =>
        categories.find((c: { name: string }) => c.name === name).id;
      const today = day();
      const { id: accountId } = await send('accounts', {
        name: 'Daily',
        type: 'checking',
        currency: 'EUR',
        openingBalance: '4000',
        openingDate: day(-200),
      });
      for (const [name, amount, limit] of [
        ['Groceries', '345.20', '400'],
        ['Eating out', '131.90', '100'],
        ['Transport', '48', '120'],
      ] as const) {
        await send('transactions', {
          kind: 'expense',
          accountId,
          amount,
          date: today,
          description: name,
          categoryId: category(name),
        });
        await send(
          'budgets',
          { categoryId: category(name), month: today.slice(0, 7), amount: limit },
          'PUT',
        );
      }
      await send('transactions', {
        kind: 'expense',
        accountId,
        amount: '64',
        date: today,
        description: 'Books',
        categoryId: category('Shopping'),
      });
      const bill = { kind: 'bill', currency: 'EUR', unit: 'month', accountId };
      await send('bills', { ...bill, name: 'Rent', amount: '890', nextDue: today });
      await send('bills', {
        ...bill,
        name: 'Electricity and gas for the apartment',
        amount: '71.35',
        nextDue: day(-3),
      });
      await send('bills', {
        ...bill,
        kind: 'subscription',
        name: 'Music',
        amount: '10.99',
        nextDue: day(2),
      });
      const trip = await send('goals', {
        name: 'Trip to the Azores',
        target: '1800',
        currency: 'EUR',
        targetDate: day(200),
      });
      await send(`goals/${trip.id}/contributions`, {
        direction: 'add',
        amount: '650',
        date: today,
      });
      const fund = await send('goals', { name: 'Emergency fund', target: '500', currency: 'EUR' });
      await send(`goals/${fund.id}/contributions`, {
        direction: 'add',
        amount: '500',
        date: today,
      });

      const page = await context.newPage();
      const problems: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' && !m.text().includes('401')) problems.push(m.text());
      });
      page.on('pageerror', (error) => problems.push(error.message));
      await page.goto('/');
      await signIn(page, email);
      await expect(page.getByRole('heading', { name: 'Bills coming up' })).toBeVisible();
      const look = (part: string) => inspect(page, `${device}-${colorScheme}-${part}`);
      await look('home-bills');
      for (const [path, text] of [
        ['budgets', 'Spending without a budget'],
        ['goals', 'Trip to the Azores'],
        ['bills', 'Electricity and gas'],
        ['notifications', 'You reached your goal'],
      ] as const) {
        await page.goto(`/${path}`);
        await expect(page.getByText(text).first()).toBeVisible();
        await look(path);
      }
      await page.goto('/calendar');
      await expect(page.getByRole('link', { name: /Rent/ })).toBeVisible();
      await look('calendar');
      // A day shows only what happens on it.
      const total = await page.getByRole('main').getByRole('heading', { level: 3 }).count();
      const days = page.getByRole('main').getByRole('button', { name: /items?$/, disabled: false });
      await expect(days).toHaveCount(total);
      await days.first().click();
      await expect(page.getByRole('main').getByRole('heading', { level: 3 })).toHaveCount(1);
      await page.getByRole('button', { name: 'Show the whole month' }).click();
      await expect(page.getByRole('main').getByRole('heading', { level: 3 })).toHaveCount(total);
      await page.goto('/bills');
      await page.getByRole('button', { name: 'Pay Rent' }).click();
      await expect(drawer(page).getByLabel('Paid from')).toHaveValue(accountId);
      await look('pay-form');
      if (device === 'phone') {
        await page.goto('/');
        await page.getByRole('button', { name: 'More' }).click();
        await expect(drawer(page).getByRole('link', { name: 'Calendar' })).toBeVisible();
        await look('menu');
      }
      expect(problems).toEqual([]);
      await api.dispose();
    });
  }
}
