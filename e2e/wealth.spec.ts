import type { Page } from '@playwright/test';
import {
  accountRow,
  addAccount,
  createUser,
  day,
  drawer,
  expect,
  fillEntry,
  inspect,
  PASSWORD,
  row,
  signIn,
  test,
} from './helpers';

const item = (page: Page, text: string) => page.getByRole('listitem').filter({ hasText: text });
const nav = (page: Page, name: string) =>
  page.getByRole('navigation').getByRole('link', { name }).click();
const submit = async (page: Page, name: string) => {
  await drawer(page).getByRole('button', { name, exact: true }).click();
  await expect(drawer(page)).toHaveCount(0);
};
async function start(page: Page, email: string) {
  await page.goto('/accounts');
  await signIn(page, email);
  await expect(page.getByText('Add your first account')).toBeVisible();
  await addAccount(page, { name: 'Daily', opening: '1,000.00' });
}

test('an investment is bought, priced, sold and corrected', async ({ page, request }) => {
  await start(page, await createUser(request));
  await nav(page, 'Investments');
  await page.getByRole('button', { name: 'Add investment' }).click();
  await fillEntry(drawer(page), { Name: 'World fund' });
  await submit(page, 'Add investment');
  await page.getByRole('button', { name: 'Record for World fund' }).click();
  await drawer(page).getByRole('button', { name: 'Record', exact: true }).click();
  await expect(drawer(page).getByText('Enter a number of units')).toBeVisible();
  await fillEntry(drawer(page), {
    'Total before fees': '400',
    'Fees (EUR, optional': '2',
    'Paid from': 'Daily (EUR)',
  });
  await drawer(page).getByLabel('Units', { exact: true }).fill('8');
  await expect(drawer(page).getByText('About €50.00 a unit')).toBeVisible();
  await submit(page, 'Record');
  await expect(item(page, 'World fund')).toContainText('8 units at €50.00');

  await page.getByRole('button', { name: 'Update price of World fund' }).click();
  await fillEntry(drawer(page), { 'Price of one unit': '60' });
  await submit(page, 'Save price');
  await expect(item(page, 'World fund')).toContainText('€480.00');
  await expect(item(page, 'World fund')).toContainText('+€78.00 on paper');

  await page.getByRole('button', { name: 'Record for World fund' }).click();
  await fillEntry(drawer(page), {
    'What happened?': 'Sale',
    'Total before fees': '600',
    'Paid into': 'Daily (EUR)',
  });
  await drawer(page).getByLabel('Units', { exact: true }).fill('10');
  await drawer(page).getByRole('button', { name: 'Record', exact: true }).click();
  await expect(drawer(page).getByText('You did not have this many units')).toBeVisible();
  await drawer(page).getByLabel('Units', { exact: true }).fill('4');
  await fillEntry(drawer(page), { 'Total before fees': '240' });
  await submit(page, 'Record');
  // 240 received for units that cost 201.
  await expect(page.getByText('+€39.00').first()).toBeVisible();

  await nav(page, 'Home');
  const figure = (label: string) => page.locator('dl > div').filter({ hasText: label });
  await expect(figure('Expenses')).toContainText('€0.00');
  await expect(figure('Income')).toContainText('€0.00');
  await expect(figure('Net worth')).toContainText('€1,078.00');
  await nav(page, 'Transactions');
  await expect(row(page, 'Bought World fund')).toContainText('-€402.00');
  await page.getByRole('link', { name: 'Sold World fund' }).click();
  await expect(page).toHaveURL('/investments');
  await page.getByRole('button', { name: 'Edit World fund' }).click();
  await drawer(page)
    .getByRole('button', { name: /^Remove Sold 4 units/ })
    .click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await expect(drawer(page).getByText('Sold 4 units')).toHaveCount(0);
  await expect(page.getByText('Entry removed', { exact: true })).toBeVisible();
  // Escape first dismisses the message that is on top, then the panel.
  await page.keyboard.press('Escape');
  await expect(page.getByText('Entry removed', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(drawer(page)).toHaveCount(0);
  await nav(page, 'Accounts');
  await expect(accountRow(page, 'Daily')).toContainText('€598.00');
});

test('a car bought with a loan, repaid with interest and sold', async ({ page, request }) => {
  await start(page, await createUser(request));
  await nav(page, 'Assets');
  await page.getByRole('button', { name: 'Add asset' }).click();
  await fillEntry(drawer(page), {
    Name: 'Car',
    Type: 'Vehicle',
    'What it cost': '5000',
    'Paid from': 'Daily (EUR)',
  });
  await fillEntry(drawer(page), { 'Paid from this account': '700' });
  await submit(page, 'Add asset');
  await nav(page, 'Loans');
  await page.getByRole('button', { name: 'Add loan' }).click();
  await fillEntry(drawer(page), {
    Name: 'Car loan',
    Type: 'Car loan',
    'Amount owed': '4300',
    'Interest per year': '6',
    'Monthly payment': '200',
  });
  await submit(page, 'Add loan');
  await expect(item(page, 'Car loan')).toContainText('paid off in 1 year and 11 months');
  await nav(page, 'Net worth');
  await expect(page.getByText('€1,000.00', { exact: true }).first()).toBeVisible();

  await nav(page, 'Loans');
  await page.getByRole('button', { name: 'Record payment for Car loan' }).click();
  // 6% a year on 4,300 is 21.50 for one month.
  await expect(drawer(page).getByLabel('Loan repaid')).toHaveValue('178.50');
  await expect(drawer(page).getByLabel('Interest and fees')).toHaveValue('21.50');
  await expect(drawer(page).getByText('Together you pay €200.00')).toBeVisible();
  await fillEntry(drawer(page), { 'Paid from': 'Daily (EUR)' });
  await fillEntry(drawer(page), { Category: 'Fees and taxes' });
  await submit(page, 'Record');
  await expect(item(page, 'Car loan')).toContainText('€4,121.50');
  await nav(page, 'Home');
  await expect(page.locator('dl > div').filter({ hasText: 'Expenses' })).toContainText('€21.50');

  await nav(page, 'Assets');
  await page.getByRole('button', { name: 'Sell Car' }).click();
  await fillEntry(drawer(page), { 'What you received': '4600', 'Paid into': 'Daily (EUR)' });
  await submit(page, 'Record sale');
  await expect(item(page, 'Car')).toContainText('-€400.00');
  await expect(page.getByRole('heading', { name: 'Sold' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit Car' }).click();
  await drawer(page).getByRole('button', { name: 'Undo sale' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Undo sale' }).click();
  await expect(page.getByRole('button', { name: 'Sell Car' })).toBeVisible();
  await nav(page, 'Accounts');
  await expect(accountRow(page, 'Daily')).toContainText('€100.00');
});

for (const [device, viewport] of [
  ['desktop', { width: 1280, height: 1000 }],
  ['phone', { width: 360, height: 740 }],
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`wealth pages are accessible and fit: ${device}, ${colorScheme}`, async ({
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
        return (await response.json()).data;
      };
      const { id: accountId } = await send('accounts', {
        name: 'Daily',
        type: 'checking',
        currency: 'EUR',
        openingBalance: '24000',
        openingDate: day(-330),
      });
      await send('accounts', {
        name: 'Visa',
        type: 'credit_card',
        currency: 'EUR',
        openingBalance: '-340',
        openingDate: day(-330),
      });
      const fund = await send('investments', {
        name: 'World index fund, accumulating',
        symbol: 'WRLD',
        type: 'fund',
        currency: 'EUR',
      });
      for (let back = 300, price = 80; back >= 0; back -= 50, price += back % 100 ? 6 : -2) {
        await send(`investments/${fund.id}/entries`, {
          kind: 'buy',
          date: day(-back),
          quantity: '12.5',
          amount: String(price * 12.5),
          fees: '1',
          accountId,
        });
      }
      const coin = await send('investments', { name: 'Bitcoin', type: 'crypto', currency: 'EUR' });
      await send(`investments/${coin.id}/entries`, {
        kind: 'buy',
        date: day(-100),
        quantity: '0.01234567',
        amount: '900',
      });
      await send(`investments/${coin.id}/prices`, { date: day(), price: '61000' }, 'PUT');
      const home = await send('assets', {
        name: 'Apartment in Lisbon',
        type: 'property',
        currency: 'EUR',
        acquiredOn: day(-200),
        cost: '210000',
        accountId,
        accountAmount: '12000',
      });
      await send(`assets/${home.id}/valuations`, { date: day(-20), value: '218000' }, 'PUT');
      const bike = await send('assets', {
        name: 'Old bicycle',
        type: 'other',
        currency: 'EUR',
        acquiredOn: day(-300),
        cost: '400',
      });
      await send(`assets/${bike.id}/sale`, { date: day(-30), price: '150', accountId });
      const mortgage = await send('loans', {
        name: 'Home mortgage',
        type: 'mortgage',
        lender: 'Banco do Tejo',
        currency: 'EUR',
        amount: '198000',
        startsOn: day(-200),
        yearlyRate: '3.2',
        monthlyPayment: '940',
      });
      await send(`loans/${mortgage.id}/entries`, {
        kind: 'payment',
        date: day(-170),
        amount: '412',
        interest: '528',
        accountId,
      });

      const page = await context.newPage();
      const problems: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' && !m.text().includes('401')) problems.push(m.text());
      });
      page.on('pageerror', (error) => problems.push(error.message));
      const look = (part: string) => inspect(page, `${device}-${colorScheme}-${part}`);
      await page.goto('/net-worth');
      await signIn(page, email);
      await expect(page.getByRole('heading', { name: 'You owe' })).toBeVisible();
      await look('net-worth');
      await page.getByText('Show as a table').click();
      await page.locator('svg circle').last().hover();
      await expect(page.getByRole('columnheader', { name: 'You own' })).toBeVisible();
      await look('net-worth-table');
      for (const [path, text, button] of [
        ['investments', 'Bitcoin', 'Record for Bitcoin'],
        ['assets', 'Apartment in Lisbon', 'Edit Old bicycle'],
        ['loans', 'Home mortgage', 'Record payment for Home mortgage'],
      ] as const) {
        await page.goto(`/${path}`);
        await expect(page.getByText(text)).toBeVisible();
        await look(path);
        await page.getByRole('button', { name: button }).click();
        await expect(
          drawer(page).getByRole('button', { name: /^(Record|Save changes)$/ }),
        ).toBeVisible();
        await look(`${path}-form`);
      }
      await page.goto('/investments');
      await page.getByRole('button', { name: 'Edit World index fund' }).click();
      await expect(drawer(page).getByText('Bought 12.5 units').first()).toBeVisible();
      await look('investment-history');
      await page.goto('/');
      await expect(page.locator('dl > div').filter({ hasText: 'Net worth' })).toBeVisible();
      await look('home-worth');
      expect(problems).toEqual([]);
      await api.dispose();
    });
  }
}
