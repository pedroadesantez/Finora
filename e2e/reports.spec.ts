import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  addAccount,
  createUser,
  day,
  drawer,
  expect,
  fillEntry,
  go,
  inspect,
  row,
  save,
  signIn,
  test,
} from './helpers';

const section = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
const line = (page: Page, part: string, name: string) =>
  section(page, part)
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name, exact: true }) });

async function record(page: Page, values: Record<string, string>, kind?: string) {
  await page.goto('/transactions');
  await page.getByRole('button', { name: 'Add transaction' }).first().click();
  if (kind) await drawer(page).getByLabel(kind, { exact: true }).check();
  await fillEntry(drawer(page), values);
  await save(page);
}

test('someone reads reports and takes them along', async ({ page, request }) => {
  await page.goto('/accounts');
  await signIn(page, await createUser(request));
  await expect(page.getByRole('button', { name: 'Add account' })).toBeVisible();
  await addAccount(page, { name: 'Bank', opening: '1000' });
  await record(page, {
    Amount: '40.25',
    Description: 'Market',
    Category: 'Groceries',
    Date: day(),
  });

  await page.goto('/');
  await go(page, 'Reports');
  await expect(page.getByRole('heading', { name: 'Income and expenses' })).toBeVisible();
  await page.getByLabel('Period').selectOption({ label: 'This month' });
  await expect(page.getByText('compared with')).toBeVisible();
  await expect(line(page, 'Expenses', 'Groceries')).toContainText('€40.25');
  await expect(line(page, 'Left over', 'Income minus expenses')).toContainText('-€40.25');

  // The period stays when going to another report, and in the address.
  await page.getByRole('link', { name: 'Cash flow' }).click();
  await expect(page.getByLabel('Period')).toHaveValue('month');
  await expect(line(page, 'What changed', 'In accounts at the start')).toContainText('€1,000.00');
  await expect(line(page, 'What changed', 'In accounts at the end')).toContainText('€959.75');
  await page.reload();
  await expect(page.getByLabel('Period')).toHaveValue('month');

  // Own dates
  await page.getByLabel('Period').selectOption({ label: 'Choose dates' });
  await page.getByLabel('From').fill(day(-3));
  await page.getByLabel('To').fill(day(-5));
  await expect(page.getByText('The end date is before the start date')).toBeVisible();
  await page.getByLabel('To').fill(day(-1));
  await expect(line(page, 'What changed', 'In accounts at the end')).toContainText('€1,000.00');

  const take = async (name: string) => {
    const wait = page.waitForEvent('download');
    await page.getByRole('button', { name, exact: true }).click();
    const file = await wait;
    return { name: file.suggestedFilename(), path: await file.path() };
  };
  await page.goto('/reports/income?period=month');
  const csv = await take('CSV');
  expect(csv.name).toMatch(/^Income and expenses .*\.csv$/);
  expect(readFileSync(csv.path, 'utf8')).toMatch(/Groceries,40\.25,0\.00,40\.25/);
  const excel = await take('Excel');

  // The Excel file opens again with its figures.
  await page.goto('/workbooks');
  await page.getByRole('button', { name: 'Import a file' }).waitFor();
  await page.getByLabel('File to import').setInputFiles({
    name: excel.name,
    mimeType: '',
    buffer: readFileSync(excel.path),
  });
  await expect(page.getByRole('gridcell', { name: 'Groceries' })).toBeVisible();
  await expect(page.getByRole('gridcell', { name: '40.25', exact: true }).first()).toBeVisible();

  await page.goto('/reports/nothing');
  await expect(page.getByRole('heading', { name: 'Income and expenses' })).toBeVisible();
});

for (const [name, width, height, scheme] of [
  ['large-light', 430, 932, 'light'],
  ['large-dark', 430, 932, 'dark'],
  ['phone-light', 390, 844, 'light'],
  ['phone-dark', 390, 844, 'dark'],
] as const) {
  test(`reports look right on ${name}`, async ({ page, request }) => {
    const email = await createUser(request);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/accounts');
    await signIn(page, email);
    await expect(page.getByRole('button', { name: 'Add account' })).toBeVisible();
    // Records go in through the API, to leave time for looking.
    await page.evaluate(
      async ([first, dates]) => {
        const call = async (path: string, body?: object) => {
          const response = await fetch(`/api/v1${path}`, {
            method: body ? 'POST' : 'GET',
            headers: {
              'x-finora-client': 'web',
              'idempotency-key': crypto.randomUUID(),
              ...(body && { 'content-type': 'application/json' }),
            },
            body: body && JSON.stringify(body),
          });
          if (!response.ok) throw new Error(await response.text());
          return (await response.json()).data;
        };
        const { workspaces } = await call('/auth/session');
        const base = `/workspaces/${workspaces[0].id}`;
        const account = await call(`${base}/accounts`, {
          name: 'Bank',
          type: 'checking',
          currency: 'EUR',
          openingBalance: '2500',
          openingDate: first,
        });
        const categories: { id: string; name: string }[] = await call(`${base}/categories`);
        const category = (n: string) => categories.find((c) => c.name === n)!.id;
        for (const [i, date] of dates.entries()) {
          const add = (kind: string, amount: number, of: string) =>
            call(`${base}/transactions`, {
              kind,
              accountId: account.id,
              amount: amount.toFixed(2),
              date,
              description: of,
              categoryId: category(of),
            });
          await add('income', 2400 + i * 35, 'Salary');
          await add('expense', 310.4 + i * 61, 'Groceries');
          if (i % 2) await add('expense', 940, 'Housing');
        }
      },
      [day(-400), [330, 270, 210, 150, 90, 30, 1].map((n) => day(-n))] as const,
    );
    const from = day(-364);
    for (const [kind, text] of [
      ['income', 'Salary'],
      ['cash-flow', 'In accounts at the start'],
      ['net-worth', 'Money in accounts'],
      ['tax', 'Income by category'],
    ]) {
      await page.goto(`/reports/${kind}?from=${from}&to=${day()}`);
      await expect(page.getByRole('main').getByText(text!).first()).toBeVisible();
      await inspect(page, `report-${kind}-${name}`);
    }
    if (name !== 'large-dark') return;
    await page.goto(`/reports/income?from=${from}&to=${day()}`);
    await expect(row(page, 'Salary')).toBeVisible();
    await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
    await expect(page.getByRole('button', { name: 'Excel' })).toBeHidden();
    await page.pdf({ path: 'test-results/screens/report.pdf', format: 'A4' });
  });
}

test('the row of reports follows, and shillings have no cents', async ({ page, request }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const email = await createUser(request, { baseCurrency: 'KES' });
  await page.goto('/accounts');
  await signIn(page, email);
  await expect(page.getByRole('button', { name: 'Add account' })).toBeVisible();
  await addAccount(page, { name: 'Main', opening: '1000' });
  await page.goto('/reports/income');
  const row = page.getByRole('navigation', { name: 'Reports' });
  for (const name of ['Net worth', 'Tax figures', 'Cash flow', 'Net worth']) {
    await row.getByRole('link', { name }).click();
    await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
    await expect(row.getByRole('link', { name })).toBeInViewport({ ratio: 1 });
  }
  await expect(row.getByRole('link', { name: 'Tax figures' })).toBeInViewport();
  await expect(page.getByText(/KES\s1,000/).first()).toBeVisible();
  await inspect(page, 'reports-shillings');
  await expect(page.locator('main')).not.toContainText(/\d\.00/);
  await page.goto('/');
  await expect(page.getByText(/KES\s1,000/).first()).toBeVisible();
  await inspect(page, 'home-shillings');
  await expect(page.locator('main')).not.toContainText(/\d\.00/);
});
