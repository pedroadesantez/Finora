import { createUser, expect, inspect, signIn, test } from './helpers';

for (const colorScheme of ['light', 'dark'] as const)
  test(`reminders by email are a choice: ${colorScheme}`, async ({ page, request }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ colorScheme });
    const email = await createUser(request);
    await page.goto('/settings/preferences');
    await signIn(page, email);
    const choice = page.getByRole('checkbox', { name: 'Email me reminders' });
    await expect(choice).not.toBeChecked();
    await choice.check();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status').filter({ hasText: /saved/i }).first()).toBeVisible();
    await page.reload();
    await expect(choice).toBeChecked();
    await choice.scrollIntoViewIfNeeded();
    await inspect(page, `reminders-${colorScheme}`);
  });
