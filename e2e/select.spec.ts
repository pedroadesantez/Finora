import { addAccount, createUser, drawer, expect, inspect, save, signIn, test } from './helpers';

for (const colorScheme of ['light', 'dark'] as const)
  test(`lists open in a sheet and messages show what happened: ${colorScheme}`, async ({
    page,
    request,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ colorScheme });
    const email = await createUser(request, { baseCurrency: 'KES' });
    await page.goto('/accounts');
    await expect(page.getByLabel('Email')).toBeVisible();
    await signIn(page, email);
    await expect(page.getByRole('button', { name: 'Add account' })).toBeVisible();
    await addAccount(page, { name: 'Main', opening: '1000' });
    const look = (part: string) => inspect(page, `select-${colorScheme}-${part}`);
    await expect(page.getByText('Account added', { exact: true })).toBeVisible();
    await look('message');

    await page.getByRole('button', { name: 'Add transaction' }).click();
    const form = page.getByRole('dialog', { name: 'Add transaction' });
    const category = form.getByLabel('Category');
    await category.click();
    const list = page.getByRole('dialog', { name: 'Category' });
    await expect(list.getByRole('option', { name: 'No category' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await look('list');
    // Back, or Escape, closes the list and leaves the form.
    expect(await page.evaluate('window.finoraBack()')).toBe('closed');
    await expect(list).toHaveCount(0);
    await expect(form).toBeVisible();
    await expect(category).toBeFocused();

    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(list).toHaveCount(0);
    await expect(category).not.toHaveValue('');
    await category.click();
    await list.getByRole('option', { name: 'Groceries' }).click();
    await expect(category.locator('option:checked')).toHaveText('Groceries');

    await form.getByLabel('Amount').fill('250');
    await form.getByLabel('Paid to').fill('Naivas');
    await look('form');
    await save(page);
    await expect(page.getByText('Expense saved', { exact: true })).toBeVisible();

    // Long lists can be searched, without accents or capitals.
    await page.goto('/settings/workspace');
    await page.getByLabel('Country').click();
    const countries = page.getByRole('dialog', { name: 'Country' });
    await look('long-list');
    await countries.getByLabel('Search the list').fill('cote');
    await countries.getByRole('option').first().click();
    await expect(page.getByLabel('Country')).toHaveValue('CI');
    await page.getByLabel('Country').click();
    await countries.getByLabel('Search the list').fill('zzz');
    await expect(countries.getByText('Nothing matches')).toBeVisible();
    await countries.getByRole('button', { name: 'Close list' }).click();
    await expect(drawer(page)).toHaveCount(0);

    // While records are on their way.
    let answer = () => {};
    const held = new Promise<void>((done) => (answer = done));
    await page.route('**/notifications', async (route) => {
      if (route.request().resourceType() !== 'document') await held;
      await route.continue();
    });
    await page.goto('/notifications');
    await expect(page.getByText('Loading notifications')).toBeAttached();
    await look('loading');
    answer();
    await expect(page.getByText('You are up to date')).toBeVisible();
    await look('up-to-date');
  });
