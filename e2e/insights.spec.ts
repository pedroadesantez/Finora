import type { Page } from '@playwright/test';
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

/** Records go in through the API, to leave time for looking. */
const seed = (page: Page, dates: string[], today: string, bill: string) =>
  page.evaluate(
    async ([dates, today, bill]) => {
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
        openingBalance: '900',
        openingDate: `${dates[0]}-01`,
      });
      const categories: { id: string; name: string }[] = await call(`${base}/categories`);
      const add = (kind: string, amount: string, date: string, description: string, of?: string) =>
        call(`${base}/transactions`, {
          kind,
          accountId: account.id,
          amount,
          date,
          description,
          categoryId: categories.find((c) => c.name === of)?.id ?? null,
        });
      for (const [i, month] of dates.entries()) {
        await add('income', '1200', `${month}-02`, 'Salary', 'Salary');
        await add('expense', String(200 + i * 10), `${month}-01`, `Market ${i}`, 'Groceries');
        await add('expense', '300', `${month}-08`, 'Pharmacy', i % 2 ? 'Health' : 'Housing');
      }
      await add('expense', '700', today, 'Party food', 'Groceries');
      await add('expense', '12', today, 'Taxi');
      await add('expense', '12', today, 'Taxi');
      await call(`${base}/bills`, {
        kind: 'bill',
        name: 'Property tax',
        amount: '9000',
        currency: 'EUR',
        nextDue: bill,
        unit: 'once',
        every: 1,
      });
      await call(`${base}/category-rules`, {
        match: 'taxi',
        categoryId: categories.find((c) => c.name === 'Housing')!.id,
      });
    },
    [dates, today, bill] as const,
  );
const months = () => {
  const [year, month] = day().split('-').map(Number) as [number, number];
  return [5, 4, 3, 2, 1].map((n) =>
    new Date(Date.UTC(year, month - 1 - n, 1)).toISOString().slice(0, 7),
  );
};

test('who was paid is remembered, and a month is judged with suggestions', async ({
  page,
  request,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/accounts');
  await signIn(page, await createUser(request));
  await expect(page.getByRole('button', { name: 'Add account' })).toBeVisible();
  await addAccount(page, { name: 'Bank', opening: '1000' });
  const add = async (kind: string, values: Record<string, string>) => {
    await page.getByRole('button', { name: 'Add transaction' }).click();
    await drawer(page).getByText(kind, { exact: true }).click();
    await fillEntry(drawer(page), values);
  };
  // Without a name or a description nobody would know the entry again.
  await add('Expense', { Amount: '450' });
  await drawer(page).getByRole('button', { name: 'Save expense' }).click();
  await expect(drawer(page).getByText('Enter a name')).toBeVisible();
  await fillEntry(drawer(page), { 'Paid to': 'Java House', Category: 'Eating out' });
  await inspect(page, 'entry-with-name');
  await save(page);
  await go(page, 'Transactions');
  await expect(row(page, 'Java House')).toContainText('Eating out');

  await go(page, 'Insights');
  const verdict = page.getByRole('region', { name: 'How you use your money' });
  await expect(verdict).toContainText('No income recorded yet');
  await add('Income', { Amount: '1000', 'Received from': 'Acme', Description: 'Pay' });
  await save(page);
  await expect(verdict).toContainText('Too much is going to extras');
  await expect(verdict).toContainText('€550.00');
  await expect(page.getByText('They were €150.00 over the usual limit of €300.00.')).toBeVisible();
  await expect(page.getByText('Start with Eating out')).toBeVisible();
  await inspect(page, 'habits-dark');

  // Someone known: one tap fills in the name and the usual category.
  await add('Expense', { Amount: '600' });
  await drawer(page).getByRole('button', { name: 'Java House' }).click();
  await expect(drawer(page).getByLabel('Paid to')).toHaveValue('Java House');
  await expect(drawer(page).getByLabel('Category').locator('option:checked')).toHaveText(
    'Eating out',
  );
  await save(page);
  await expect(verdict).toContainText('You are spending more than you receive');
  await page.getByRole('link', { name: /^Java House/ }).click();
  await expect(page.getByText('2 transactions')).toBeVisible();

  // Each person decides what is essential.
  await page.goto('/settings/categories');
  await page.getByRole('button', { name: 'Edit Eating out' }).click();
  await drawer(page).getByLabel('What it is for').selectOption({ label: 'Essential' });
  await save(page);
  await expect(row(page, 'Eating out')).toContainText('Essential');
  await page.emulateMedia({ colorScheme: 'light' });
  await go(page, 'Insights');
  await expect(page.getByText('Look at your fixed costs')).toBeVisible();
  await inspect(page, 'habits-light');
  await page.getByRole('button', { name: 'Previous month' }).click();
  await expect(verdict).toContainText('Nothing recorded this month');
  await go(page, 'Home');
  await expect(page.getByRole('link', { name: /How you use your money/ })).toBeVisible();
});

test('rules choose categories, and earlier entries only after confirming', async ({
  page,
  request,
}) => {
  await page.goto('/accounts');
  await signIn(page, await createUser(request));
  await expect(page.getByRole('button', { name: 'Add account' })).toBeVisible();
  await addAccount(page, { name: 'Bank', opening: '1000' });
  const start = async (description: string) => {
    await page.goto('/transactions');
    await page.getByRole('button', { name: 'Add transaction' }).first().click();
    await drawer(page).getByLabel('Amount').fill('10');
    await drawer(page).getByLabel('Description').fill(description);
  };
  await start('Lidl Porto');
  await expect(drawer(page).getByLabel('Category')).toHaveValue('');
  await save(page);

  await page.goto('/settings/category-rules');
  await page.getByRole('button', { name: 'Add rule' }).click();
  await expect(page.getByText('Choose a category', { exact: true }).last()).toBeVisible();
  await page.getByLabel('When the description contains').fill('lidl');
  await page.getByLabel('Use the category').selectOption({ label: 'Groceries' });
  await page.getByRole('button', { name: 'Add rule' }).click();
  await expect(page.getByText('“lidl” → Groceries')).toBeVisible();
  await expect(page.getByLabel('When the description contains')).toHaveValue('');

  await expect(page.getByText('Lidl Porto → Groceries')).toBeVisible();
  await page.getByRole('button', { name: 'Set category of 1 entry' }).click();
  await expect(page.getByText('None to change.')).toBeVisible();
  await page.goto('/transactions');
  await expect(row(page, 'Lidl Porto')).toContainText('Groceries');

  // New entries: the rule fills it in, and the person has the last word.
  await start('LIDL 2');
  const category = drawer(page).getByLabel('Category');
  await expect(category.locator('option:checked')).toHaveText('Groceries');
  await expect(drawer(page).getByText('Chosen by your rule for “lidl”.')).toBeVisible();
  await category.selectOption({ label: 'Housing' });
  await drawer(page).getByLabel('Description').fill('LIDL 2 lamp');
  await save(page);
  await expect(row(page, 'LIDL 2 lamp')).toContainText('Housing');
  await start('LIDL 3');
  await expect(category.locator('option:checked')).toHaveText('Groceries');
  await category.selectOption({ label: 'No category' });
  await save(page);
  await expect(row(page, 'LIDL 3')).toContainText('No category');

  await page.goto('/settings/category-rules');
  await page.getByRole('button', { name: 'Edit rule lidl' }).click();
  await drawer(page).getByLabel('When the description contains').fill('lidl porto');
  await save(page);
  await expect(page.getByText('“lidl porto” → Groceries')).toBeVisible();
  await page.getByRole('button', { name: 'Delete rule lidl porto' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('None yet.')).toBeVisible();
});

test('insights and the forecast lead to the entries behind them', async ({ page, request }) => {
  await page.goto('/accounts');
  await signIn(page, await createUser(request));
  await expect(page.getByRole('button', { name: 'Add account' })).toBeVisible();
  await seed(page, months(), day(), day(10));
  await page.goto('/');
  await go(page, 'Insights');
  await expect(page.getByText('You have spent €724.00 so far this month.')).toBeVisible();
  await expect(page.getByText('More than usual on Groceries')).toBeVisible();
  await expect(page.getByText('Party food was larger than usual')).toBeVisible();

  const forecast = page.getByRole('region', { name: 'Cash flow forecast' });
  await expect(forecast.getByRole('row', { name: /Property tax/ })).toContainText('-€9,000.00');
  await forecast.getByLabel('Look ahead').selectOption('90');
  await expect(forecast.getByRole('row', { name: /Salary/ }).nth(1)).toBeVisible();
  await forecast.getByText('Show as a table').click();
  await expect(
    forecast.getByRole('group', { name: 'Expected balance by day' }).getByRole('row'),
  ).toHaveCount(92);

  await page.goto('/notifications');
  await expect(page.getByText('Your accounts may fall below zero on')).toBeVisible();
  await page.getByText('Taxi may be recorded twice').click();
  await expect(page.getByRole('heading', { name: 'Insights' })).toBeVisible();
  await page.getByRole('link', { name: 'See entries: Taxi may be recorded twice' }).click();
  await expect(row(page, 'Taxi')).toHaveCount(2);
});

for (const [name, width, height, scheme] of [
  ['large-light', 430, 932, 'light'],
  ['large-dark', 430, 932, 'dark'],
  ['phone-light', 390, 844, 'light'],
  ['phone-dark', 390, 844, 'dark'],
] as const) {
  test(`insights look right on ${name}`, async ({ page, request }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/accounts');
    await signIn(page, await createUser(request));
    await expect(page.getByRole('button', { name: 'Add account' })).toBeVisible();
    await page.goto('/insights');
    await expect(page.getByText('Nothing unusual in your recent spending.')).toBeVisible();
    await expect(page.getByText('What it counts on')).toBeVisible();
    await inspect(page, `insights-empty-${name}`);
    await seed(page, months(), day(), day(10));
    await page.goto('/insights');
    await expect(page.getByText('More than usual on Groceries')).toBeVisible();
    await expect(page.getByText('Property tax')).toBeVisible();
    await inspect(page, `insights-${name}`);
    await page.getByRole('heading', { name: 'Cash flow forecast' }).scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `test-results/screens/insights-full-${name}.png`,
      fullPage: true,
    });
    await page.goto('/settings/category-rules');
    await expect(page.getByText('“taxi” → Housing')).toBeVisible();
    await expect(page.getByText('Taxi → Housing').first()).toBeVisible();
    await inspect(page, `category-rules-${name}`);
    await page.goto('/notifications');
    await expect(page.getByText('may be recorded twice')).toBeVisible();
    await inspect(page, `alerts-${name}`);
  });
}
