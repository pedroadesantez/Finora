import { addAccount, createUser, day, expect, inspect, signIn, test } from './helpers';

for (const colorScheme of ['light', 'dark'] as const)
  test(`dates are chosen in a calendar: ${colorScheme}`, async ({ page, request }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ colorScheme });
    const email = await createUser(request);
    await page.goto('/accounts');
    await signIn(page, email);
    await expect(page.getByRole('button', { name: 'Add account' })).toBeVisible();
    await addAccount(page, { name: 'Main', opening: '1000' });
    const look = (part: string) => inspect(page, `date-${colorScheme}-${part}`);

    await page.getByRole('button', { name: 'Add transaction' }).click();
    const form = page.getByRole('dialog', { name: 'Add transaction' });
    const date = form.getByLabel('Date');
    const sheet = page.getByRole('dialog', { name: 'Date', exact: true });
    await date.click();
    await expect(sheet.locator('[aria-current=date]')).toBeFocused();
    await expect(sheet.locator('[aria-pressed=true]')).toHaveAttribute('data-date', day());
    await expect(sheet.getByRole('button', { name: 'Clear' })).toHaveCount(0);
    await look('days');

    // Another month and year, through the title.
    await sheet.getByRole('button', { name: 'Choose another month' }).click();
    await look('months');
    await sheet.getByRole('button', { name: 'Choose another year' }).click();
    await look('years');
    await sheet.getByRole('button', { name: '2024', exact: true }).click();
    await sheet.getByRole('button', { name: 'Feb', exact: true }).click();
    await sheet.getByRole('button', { name: 'Thursday, February 29, 2024' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(date).toHaveValue('2024-02-29');
    await expect(date).toBeFocused();

    // The arrow keys walk into the next month.
    await page.keyboard.press('Space');
    await expect(sheet.locator('[data-date="2024-02-29"]')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(sheet.locator('[data-date="2024-03-01"]')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(date).toHaveValue('2024-03-01');

    // Back closes the calendar only.
    await date.click();
    await page.evaluate('window.finoraBack()');
    await expect(sheet).toHaveCount(0);
    await expect(form).toBeVisible();
    await date.click();
    await sheet.getByRole('button', { name: 'Today' }).click();
    await expect(date).toHaveValue(day());
    await look('form');

    // The keyboard still types a date, and the field then shows it in the format of the preferences.
    const shown = form.locator('div:has(> input[type=date]) > span');
    await date.fill('2026-11-05');
    await expect(shown).toHaveText('11/05/2026');
    await page.goto('/settings/preferences');
    await page.getByLabel('Number and date format').selectOption('en-GB');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Example: 12,345.67 and 31/12/2026')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /saved/i }).first()).toBeVisible();
    await page.goto('/accounts');
    await page.getByRole('button', { name: 'Add transaction' }).click();
    // The value came from the form, without anyone touching the field.
    await expect(shown).toHaveText(day().split('-').reverse().join('/'));
    await date.fill('2026-11-05');
    await expect(shown).toHaveText('05/11/2026');
    await date.press('ArrowUp');
    await expect(shown).toHaveCount(0);
    await date.press('ArrowDown');
    await form.getByLabel('Notes').focus();
    await expect(shown).toHaveText('05/11/2026');
    await look('day-first');

    // An optional date can be emptied again.
    await page.goto('/goals');
    await page.getByRole('button', { name: 'Add goal' }).click();
    const target = page.getByLabel('Target date');
    await target.click();
    const goal = page.getByRole('dialog', { name: /Target date/ });
    await goal.getByRole('button', { name: 'Today' }).click();
    await expect(target).not.toHaveValue('');
    await target.click();
    await goal.getByRole('button', { name: 'Clear' }).click();
    await expect(target).toHaveValue('');

    // Days outside the limits of a field cannot be chosen.
    await page.goto('/reports/income');
    await page.getByLabel('Period').selectOption({ label: 'Choose dates' });
    await page.getByLabel('From', { exact: true }).click();
    const from = page.getByRole('dialog', { name: 'From', exact: true });
    await expect(from.locator('[data-date]').first()).toBeVisible();
    const next = from.getByRole('button', { name: 'Next month' });
    // It opens on the month of its own value, which can be earlier.
    while (await next.isEnabled()) await next.click();
    await expect(from.locator(`[data-date="${day()}"]`)).toBeEnabled();
    const after = from.locator(`[data-date="${day(1)}"]`);
    if (await after.count()) await expect(after).toBeDisabled();
  });
