import type { Locator, Page } from '@playwright/test';
import { createUser, expect, inspect, PASSWORD, signIn, test } from './helpers';

const drawer = (page: Page) => page.getByRole('dialog');
const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text });
const accountRow = (page: Page, name: string) =>
  page.getByRole('listitem').filter({ hasText: name });
/** The local calendar day in Lisbon, the time zone of the test user. */
const day = (offset = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(
    Date.now() + offset * 86_400_000,
  );

async function addAccount(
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

async function fillEntry(form: Locator, values: Record<string, string>) {
  for (const [label, value] of Object.entries(values)) {
    const field = form.getByLabel(label);
    if ((await field.evaluate((node) => node.tagName)) === 'SELECT')
      await field.selectOption({ label: value });
    else await field.fill(value);
  }
}
const chooseKind = (page: Page, kind: string) =>
  drawer(page).getByText(kind, { exact: true }).click();

async function save(page: Page) {
  await drawer(page).getByRole('button', { name: /^Save/ }).click();
  await expect(drawer(page)).toHaveCount(0);
}

test('accounts, spending, refunds, transfers and the overview agree', async ({ page, request }) => {
  await page.goto('/');
  await signIn(page, await createUser(request));
  await expect(page.getByText('Add your first account')).toBeVisible();
  await addAccount(page, { name: 'Daily', opening: '1,000.00' });
  await addAccount(page, { name: 'Visa', type: 'credit_card', opening: '200' });
  await expect(accountRow(page, 'Visa')).toContainText('€200.00');

  await page.getByRole('link', { name: 'Transactions' }).click();
  const add = page.getByRole('button', { name: 'Add transaction' });
  await add.click();
  await drawer(page).getByRole('button', { name: 'Save expense' }).click();
  await expect(drawer(page).getByText('Enter a valid amount')).toBeVisible();
  await expect(drawer(page).getByText('Choose an account', { exact: true }).last()).toBeVisible();
  await fillEntry(drawer(page), {
    Account: 'Daily (EUR)',
    Amount: '1,5',
    Description: 'Market',
    Category: 'Groceries',
    Date: day(),
  });
  await drawer(page).getByRole('button', { name: 'Save expense' }).click();
  await expect(drawer(page).getByText('Enter a valid amount')).toBeVisible();
  await fillEntry(drawer(page), { Amount: '80.25' });
  await save(page);
  await expect(row(page, 'Market')).toContainText('-€80.25');

  await add.click();
  await chooseKind(page, 'Refund');
  await fillEntry(drawer(page), {
    Account: 'Daily (EUR)',
    Amount: '30.25',
    Description: 'Returned jar',
    Category: 'Groceries',
    Date: day(),
  });
  await save(page);
  await add.click();
  await chooseKind(page, 'Income');
  await fillEntry(drawer(page), {
    Account: 'Daily (EUR)',
    Amount: '500',
    Description: 'Pay',
    Category: 'Salary',
    Date: day(),
  });
  await save(page);
  await add.click();
  await chooseKind(page, 'Transfer');
  await fillEntry(drawer(page), {
    'From account': 'Daily (EUR)',
    'To account': 'Visa (EUR)',
    Amount: '150',
    Description: 'Card payment',
    Date: day(),
  });
  await save(page);
  await expect(row(page, 'Card payment')).toHaveCount(2);

  // A future date is refused until the entry is marked as pending.
  await add.click();
  await fillEntry(drawer(page), {
    Account: 'Daily (EUR)',
    Amount: '9',
    Description: 'Later',
    Date: day(5),
  });
  await drawer(page).getByRole('button', { name: 'Save expense' }).click();
  await expect(drawer(page).getByText('This date is in the future')).toBeVisible();
  await drawer(page).getByLabel('Pending').check();
  await save(page);

  await page.getByRole('link', { name: 'Home' }).click();
  const figure = (label: string) => page.locator('dl > div').filter({ hasText: label });
  await expect(figure('Money you have today')).toContainText('€1,300.00');
  await expect(figure('Owed on cards')).toContainText('€50.00');
  await expect(figure('Income')).toContainText('€500.00');
  await expect(figure('Expenses')).toContainText('€50.00');
  await expect(figure('Net cash flow')).toContainText('€450.00');
  await expect(page.getByRole('link', { name: '1 pending entry' })).toBeVisible();

  // Editing and deleting carry through to balances.
  await page.getByRole('link', { name: 'Transactions' }).click();
  await page.getByRole('button', { name: 'Market' }).click();
  await expect(drawer(page).getByLabel('Amount')).toHaveValue('80.25');
  await fillEntry(drawer(page), { Amount: '100' });
  await save(page);
  await page.getByRole('button', { name: 'Card payment' }).first().click();
  await drawer(page).getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(row(page, 'Card payment')).toHaveCount(0);
  await page.getByRole('link', { name: 'Accounts' }).click();
  await expect(accountRow(page, 'Daily')).toContainText('€1,430.25');
  await expect(accountRow(page, 'Daily')).toContainText('-€9.00 pending');
  await expect(accountRow(page, 'Visa')).toContainText('€200.00');

  await accountRow(page, 'Daily').getByRole('link').click();
  await page.getByLabel('Search descriptions and notes').fill('jar');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText('1 transaction', { exact: false }).first()).toBeVisible();
  await expect(row(page, 'Returned jar')).toBeVisible();
  await page.goBack();
  await expect(row(page, 'Pay')).toBeVisible();
});

test('other currencies need a rate and show up once there is one', async ({ page, request }) => {
  await page.goto('/accounts');
  await signIn(page, await createUser(request));
  await expect(page).toHaveURL('/accounts');
  await addAccount(page, { name: 'Euros', opening: '100' });
  await addAccount(page, { name: 'Dollars', currency: 'USD', opening: '200' });
  await page.getByRole('link', { name: 'Transactions' }).click();
  await page.getByRole('button', { name: 'Add transaction' }).click();
  await chooseKind(page, 'Transfer');
  await fillEntry(drawer(page), {
    'From account': 'Euros (EUR)',
    'To account': 'Dollars (USD)',
    'Amount (EUR)': '10',
    'Amount received (USD)': '11.50',
    Description: 'Exchange',
  });
  await save(page);
  await page.getByRole('link', { name: 'Home' }).click();
  await expect(page.getByText('Amounts in USD are not in some of these totals')).toBeVisible();
  await expect(page.getByText('€90.00')).toBeVisible();
  await page.getByRole('link', { name: 'Add a rate' }).click();
  await page.getByLabel('1 USD in EUR').fill('0.5');
  await page.getByRole('button', { name: 'Save rate' }).click();
  await expect(page.getByText('1 USD = 0.5 EUR')).toBeVisible();
  await page.getByRole('link', { name: 'Home' }).click();
  await expect(page.getByText('€195.75')).toBeVisible();
  await expect(page.getByText('not in some of these totals')).toHaveCount(0);
});

test('categories and archived accounts', async ({ page, request }) => {
  await page.goto('/settings/categories');
  await signIn(page, await createUser(request));
  await page.getByLabel('Category name').fill('groceries');
  await page.getByRole('button', { name: 'Add category' }).click();
  await expect(page.getByText('You already have a category with this name')).toBeVisible();
  await page.getByLabel('Category name').fill('Pets');
  await page.getByRole('button', { name: 'Add category' }).click();
  await page.getByRole('button', { name: 'Rename Pets' }).click();
  await drawer(page).getByLabel('Category name').fill('Animals');
  await save(page);
  await page.getByRole('button', { name: 'Delete Animals' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('button', { name: 'Delete Animals' })).toHaveCount(0);

  await addAccount(page, { name: 'Old wallet', opening: '5' });
  await page.getByRole('button', { name: 'Edit Old wallet' }).click();
  await drawer(page).getByRole('button', { name: 'Archive' }).click();
  await expect(drawer(page).getByText('Only an account with a zero balance')).toBeVisible();
  await drawer(page)
    .getByLabel(/Opening balance/)
    .fill('');
  await save(page);
  await page.getByRole('button', { name: 'Edit Old wallet' }).click();
  await drawer(page).getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByRole('heading', { name: 'Archived' })).toBeVisible();
});

test('trying again after a lost answer records one entry', async ({ page, request }) => {
  await page.goto('/accounts');
  await signIn(page, await createUser(request));
  await expect(page.getByText('Add your first account')).toBeVisible();
  await addAccount(page, { name: 'Daily', opening: '100' });
  await page.getByRole('link', { name: 'Transactions' }).click();
  await page.getByRole('button', { name: 'Add transaction' }).click();
  await fillEntry(drawer(page), { Amount: '10', Description: 'Once', Date: day() });
  // The server saves the entry, but the answer is lost; the person tries again.
  let lost = false;
  await page.route('**/transactions', async (route) => {
    if (route.request().method() !== 'POST' || lost) return route.continue();
    lost = true;
    await route.fetch();
    await route.abort();
  });
  await drawer(page).getByRole('button', { name: 'Save expense' }).click();
  await expect(drawer(page).getByText('Could not reach Finora')).toBeVisible();
  await save(page);
  await expect(row(page, 'Once')).toHaveCount(1);
});

for (const [device, viewport] of [
  ['desktop', { width: 1280, height: 1000 }],
  ['phone', { width: 360, height: 740 }],
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`money pages are accessible and fit: ${device}, ${colorScheme}`, async ({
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
      const page = await context.newPage();
      const signedIn = await api.post('/api/v1/auth/sign-in', {
        data: { email, password: PASSWORD },
      });
      const workspace = (await signedIn.json()).data.workspaces[0].id;
      const send = async (path: string, data: object) => {
        const response = await api.post(`/api/v1/workspaces/${workspace}/${path}`, {
          data,
          headers: { 'idempotency-key': crypto.randomUUID() },
        });
        expect(response.ok(), await response.text()).toBe(true);
        return (await response.json()).data;
      };
      const categories = (
        await (await api.get(`/api/v1/workspaces/${workspace}/categories`)).json()
      ).data;
      const category = (name: string) =>
        categories.find((c: { name: string }) => c.name === name).id;
      const opening = { openingDate: day(-200), currency: 'EUR' };
      const daily = await send('accounts', {
        ...opening,
        name: 'Daily account',
        type: 'checking',
        openingBalance: '2400',
        institution: 'Banco do Tejo',
      });
      const card = await send('accounts', {
        ...opening,
        name: 'Credit card',
        type: 'credit_card',
        openingBalance: '-120',
      });
      const [year, month] = day().split('-').map(Number) as [number, number];
      for (let back = 5; back >= 0; back--) {
        const date = new Date(Date.UTC(year, month - 1 - back, 1)).toISOString().slice(0, 10);
        const entries = [
          ['income', daily.id, `${2650 + back * 35}.40`, 'Salary', 'Monthly salary'],
          ['expense', daily.id, '890', 'Housing', 'Rent'],
          [
            'expense',
            card.id,
            `${310 + ((back * 73) % 120)}.15`,
            'Groceries',
            'Groceries at the neighborhood market, with a long description',
          ],
          ['expense', card.id, `${60 + ((back * 41) % 90)}.90`, 'Eating out', 'Dinner'],
          ['expense', daily.id, '48.20', 'Transport', 'Train pass'],
        ] as const;
        for (const [kind, accountId, amount, name, description] of entries) {
          await send('transactions', {
            kind,
            accountId,
            amount,
            date,
            description,
            categoryId: category(name),
          });
        }
      }
      await send('transfers', {
        fromAccountId: daily.id,
        toAccountId: card.id,
        amount: '400',
        date: day(),
        description: 'Card payment',
      });
      await send('transactions', {
        kind: 'expense',
        accountId: daily.id,
        amount: '35',
        date: day(3),
        status: 'pending',
        description: 'Concert ticket',
      });

      const problems: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' && !m.text().includes('401')) problems.push(m.text());
      });
      page.on('pageerror', (error) => problems.push(error.message));
      const name = (part: string) => `${device}-${colorScheme}-${part}`;
      await page.goto('/');
      await signIn(page, email);
      await expect(page.getByText('Money you have today')).toBeVisible();
      await expect(page.getByText('Concert ticket')).toBeVisible();
      await inspect(page, name('overview'));
      await page.getByText('Show as a table').click();
      await expect(page.getByRole('columnheader', { name: 'Net' })).toBeVisible();
      await page.locator('svg g').last().hover();
      await inspect(page, name('overview-table'));
      await page.goto('/transactions');
      await expect(page.getByText('33 transactions')).toBeVisible();
      await inspect(page, name('transactions'));
      await page.getByRole('button', { name: 'Next' }).click();
      await expect(page.getByText('Page 2 of 2')).toBeVisible();
      await page.getByRole('button', { name: 'Add transaction' }).click();
      await expect(drawer(page).getByLabel('Description')).toBeVisible();
      await inspect(page, name('entry-form'));
      await page.goto('/accounts');
      await expect(accountRow(page, 'Daily account')).toBeVisible();
      await inspect(page, name('accounts'));
      expect(problems).toEqual([]);
      await api.dispose();
    });
  }
}
