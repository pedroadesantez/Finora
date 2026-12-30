import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  addAccount,
  createUser,
  day,
  drawer,
  expect,
  fillEntry,
  inspect,
  save,
  signIn,
  test,
} from './helpers';

// Wide enough to see all the cells these tests use. How it looks on a phone is tested at the end.
test.use({ viewport: { width: 1100, height: 860 } });

const grid = (page: Page) => page.getByRole('grid');
const cell = (page: Page, row: number, column: number) => page.locator(`#cell-${row}-${column}`);
const saved = (page: Page) => expect(page.getByText('All changes saved')).toBeVisible();
const menu = async (page: Page, button: string, item: string) => {
  await page.getByRole('button', { name: button, exact: true }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
};
/** Types into cells below each other, starting at the chosen one. */
const typeDown = async (page: Page, values: string[]) => {
  for (const value of values) {
    await page.keyboard.type(value);
    await page.keyboard.press('Enter');
  }
};
async function start(page: Page, email: string) {
  await page.goto('/workbooks');
  await signIn(page, email);
}

test('someone calculates, formats, saves and restores a workbook', async ({ page, request }) => {
  const errors: string[] = [];
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(error.message));
  await start(page, await createUser(request));
  await expect(page.getByText('Work with your numbers your way')).toBeVisible();
  await page.getByRole('button', { name: 'New workbook' }).click();
  await expect(grid(page)).toBeVisible();

  // Before signing in, the app asks who is there and is told: nobody.
  errors.length = 0;

  // Typing replaces, Enter goes down, clicking adds a cell to a formula.
  await cell(page, 1, 1).click();
  await typeDown(page, ['Item', 'Rent', 'Food']);
  await cell(page, 1, 2).click();
  await typeDown(page, ['Amount', '800.10', '200.20']);
  await page.keyboard.type('=SU');
  await expect(page.getByText('numbers or ranges')).toBeVisible();
  await page.keyboard.press('Tab');
  await cell(page, 2, 2).hover();
  await page.mouse.down();
  await cell(page, 3, 2).hover();
  await page.mouse.up();
  await expect(page.getByLabel('Cell content')).toHaveValue('=SUM(B2:B3');
  await page.keyboard.type(')');
  await page.keyboard.press('Enter');
  await expect(cell(page, 4, 2)).toHaveText('1000.3');

  // Formatting, undo and redo
  await cell(page, 4, 2).click();
  await page.getByLabel('Number format').selectOption({ label: 'Amount in EUR' });
  await expect(cell(page, 4, 2)).toHaveText('€1,000.30');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Bold' }).click();
  await expect(page.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(cell(page, 4, 2)).toHaveCSS('font-weight', '700');

  // A new row moves the formula along.
  await cell(page, 3, 1).click();
  await menu(page, 'Rows and columns', 'Insert row above');
  await expect(cell(page, 5, 2)).toHaveText('€1,000.30');
  await cell(page, 3, 2).click();
  await page.keyboard.type('50');
  await page.keyboard.press('Enter');
  await expect(cell(page, 5, 2)).toHaveText('€1,050.30');

  // Copy and paste move references; Delete empties.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await cell(page, 5, 2).click();
  await page.keyboard.press('Control+c');
  await cell(page, 5, 3).click();
  await page.keyboard.press('Control+v');
  await expect(page.getByLabel('Cell content')).toHaveValue('=SUM(C2:C4)');
  await page.keyboard.press('Delete');
  await expect(cell(page, 5, 3)).toHaveText('');
  await expect(page.getByLabel('Cell content')).toHaveValue('');
  // Clicking elsewhere finishes a cell without taking the focus back.
  await cell(page, 7, 1).click();
  await page.keyboard.type('note');
  await page.getByLabel('Workbook name').click();
  await expect(cell(page, 7, 1)).toHaveText('note');
  await expect(page.getByLabel('Workbook name')).toBeFocused();
  await page.getByLabel('Workbook name').fill('Home budget');
  await page.keyboard.press('Enter');

  // Sheets
  await page.getByRole('button', { name: 'Add sheet' }).click();
  await cell(page, 1, 1).click();
  await page.keyboard.type('=');
  await page.getByRole('button', { name: 'Sheet1', exact: true }).click();
  await cell(page, 5, 2).click();
  await expect(page.getByLabel('Cell content')).toHaveValue('=Sheet1!B5');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Sheet2', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(cell(page, 1, 1)).toHaveText(/1,?050.30?/);
  await page.getByRole('button', { name: 'Sheet1', exact: true }).click();
  await menu(page, 'Options for Sheet1', 'Rename');
  await page.getByLabel('Sheet name').fill('Costs');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Sheet2', exact: true }).click();
  await cell(page, 1, 1).click();
  await expect(page.getByLabel('Cell content')).toHaveValue('=Costs!B5');
  await saved(page);

  // A named version, a change, and back again
  await menu(page, 'Workbook options', 'Versions');
  await drawer(page).getByRole('button', { name: 'Save a version now' }).click();
  await drawer(page).getByRole('button', { name: 'Save version' }).click();
  await expect(drawer(page).getByText('Enter a name')).toBeVisible();
  await drawer(page).getByLabel('Name of this version').fill('First draft');
  await drawer(page).getByRole('button', { name: 'Save version' }).click();
  await expect(drawer(page).getByText('First draft')).toBeVisible();
  await drawer(page).getByRole('button', { name: 'Close' }).click();
  await expect(drawer(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Costs', exact: true }).click();
  await cell(page, 2, 2).click();
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await expect(cell(page, 5, 2)).toHaveText('€251.20');
  await saved(page);
  await page.reload();
  await expect(cell(page, 5, 2)).toHaveText('€251.20');
  await menu(page, 'Workbook options', 'Versions');
  await drawer(page).getByRole('button', { name: 'Restore First draft' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Restore' }).click();
  await expect(cell(page, 5, 2)).toHaveText('€1,050.30');

  await page.getByRole('link', { name: 'All spreadsheets' }).click();
  await page.getByRole('link', { name: /Home budget/ }).click();
  await menu(page, 'Workbook options', 'Delete workbook');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Work with your numbers your way')).toBeVisible();
  expect(errors).toEqual([]);
});

test('the grid works by keyboard and mouse, in the format of the person', async ({
  page,
  request,
}) => {
  await start(page, await createUser(request));
  await expect(page.getByRole('button', { name: 'New workbook' })).toBeVisible();
  const changed = await page.evaluate(async () => {
    const response = await fetch('/api/v1/users/me/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-finora-client': 'web' },
      body: JSON.stringify({ locale: 'de-DE' }),
    });
    return response.status;
  });
  expect(changed).toBe(200);
  await page.reload();
  await page.getByRole('button', { name: 'New workbook' }).click();
  const content = page.getByLabel('Cell content');
  const press = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key);
  };

  await cell(page, 1, 1).click();
  await typeDown(page, ['1,5', '3', '3.25']);
  // Not a number in this format, so it stays what was typed.
  await expect(cell(page, 3, 1)).toHaveText('3.25');
  await cell(page, 1, 2).click();
  await typeDown(page, ['=A1*2']);
  await expect(cell(page, 1, 2)).toHaveText('3');
  await cell(page, 2, 2).click();
  await typeDown(page, ['=SUM(A1:A3)']);
  await expect(cell(page, 2, 2)).toHaveText('4,5');

  // A date fits a column of the usual width.
  await cell(page, 1, 8).click();
  await typeDown(page, ['2026-12-28']);
  await expect(cell(page, 1, 8)).toHaveText('2026-12-28');
  await cell(page, 1, 8).click();
  await press('Delete');

  // Fill down, then with the handle
  await cell(page, 1, 2).click();
  await press('Shift+ArrowDown', 'Shift+ArrowDown', 'Control+d');
  await expect(content).toHaveValue('=A1*2');
  await expect(cell(page, 2, 2)).toHaveText('6');
  await cell(page, 1, 1).click();
  await press('Shift+ArrowDown');
  const handle = (await page.locator('[data-handle].size-2\\.5').boundingBox())!;
  await page.mouse.move(handle.x + 5, handle.y + 5);
  await page.mouse.down();
  await cell(page, 4, 1).hover();
  await page.mouse.up();
  await expect(cell(page, 4, 1)).toHaveText('6');

  // Cut and paste move the cell, and formulas follow it.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await cell(page, 1, 1).click();
  await press('Control+x');
  await cell(page, 1, 4).click();
  await press('Control+v');
  await expect(cell(page, 1, 4)).toHaveText('1,5');
  await expect(cell(page, 1, 1)).toHaveText('');
  await cell(page, 1, 2).click();
  await expect(content).toHaveValue('=D1*2');
  // Text from another program
  await page.evaluate(() => navigator.clipboard.writeText('x\t2,5\r\ny\t=F1*2\r\n'));
  await cell(page, 1, 5).click();
  await press('Control+v');
  await expect(cell(page, 2, 6)).toHaveText('5');

  // Moving around
  await press('Control+Home');
  await expect(grid(page)).toHaveAttribute('aria-activedescendant', 'cell-1-1');
  await press('Control+End');
  await expect(grid(page)).toHaveAttribute('aria-activedescendant', 'cell-4-6');
  await press('PageDown', 'PageDown', 'PageDown');
  await page.keyboard.type('far');
  await press('Tab', 'Control+ArrowUp');
  await expect(grid(page)).toHaveAttribute('aria-activedescendant', /^cell-2-7$|^cell-1-7$/);
  await press('F2');
  await page.keyboard.type('gone');
  await press('Escape');
  await expect(grid(page)).toBeFocused();
  await expect(content).toHaveValue('');

  // Merge and split
  await cell(page, 6, 1).click();
  await press('Shift+ArrowRight');
  await menu(page, 'Rows and columns', 'Merge cells');
  await expect(cell(page, 6, 2)).toHaveCount(0);
  await cell(page, 6, 1).click();
  await menu(page, 'Rows and columns', 'Split cells');
  await expect(cell(page, 6, 2)).toHaveCount(1);

  // Column width, and a deleted sheet that comes back
  const head = page.getByRole('columnheader', { name: 'D', exact: true });
  const before = (await head.boundingBox())!;
  await page.mouse.move(before.x + before.width - 3, before.y + 10);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width + 60, before.y + 10, { steps: 3 });
  await page.mouse.up();
  await expect
    .poll(async () => (await head.boundingBox())!.width)
    .toBeGreaterThan(before.width + 50);
  await page.getByRole('button', { name: 'Add sheet' }).click();
  await page.getByRole('button', { name: 'Sheet1', exact: true }).click();
  await menu(page, 'Options for Sheet1', 'Delete sheet');
  await expect(page.getByRole('button', { name: 'Sheet1', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'Sheet1', exact: true }).click();
  await expect(cell(page, 1, 4)).toHaveText('1,5');
  await saved(page);
});

test('sheets follow records without changing them', async ({ page, request }) => {
  const email = await createUser(request);
  await page.goto('/accounts');
  await signIn(page, email);
  await expect(page.getByRole('button', { name: 'Add account' })).toBeVisible();
  await addAccount(page, { name: 'Bank', opening: '100' });
  const spend = async (amount: string, description: string) => {
    await page.goto('/transactions');
    await page.getByRole('button', { name: 'Add transaction' }).first().click();
    await fillEntry(drawer(page), { Amount: amount, Description: description, Date: day() });
    await save(page);
  };
  await spend('12.50', '=1+1');

  await page.goto('/workbooks');
  await page.getByRole('button', { name: 'New workbook' }).click();
  await menu(page, 'Add records', 'Transactions');
  await expect(grid(page)).toHaveAccessibleName('Finora Transactions, records from Finora');
  await expect(cell(page, 2, 2)).toHaveText('=1+1');
  await expect(cell(page, 2, 7)).toHaveText('-12.50');
  await cell(page, 2, 7).click();
  await page.keyboard.type('9');
  await expect(page.getByText('These cells show your Finora records').first()).toBeVisible();
  await page.keyboard.press('Delete');
  await expect(cell(page, 2, 7)).toHaveText('-12.50');
  await expect(page.getByRole('button', { name: 'Rows and columns' })).toBeDisabled();

  // A whole column can be picked for a formula on another sheet.
  await page.getByRole('button', { name: 'Sheet1', exact: true }).click();
  await cell(page, 1, 1).click();
  await page.keyboard.type('=SUM(');
  await page.getByRole('button', { name: 'Finora Transactions', exact: true }).click();
  await page.getByRole('columnheader', { name: 'G', exact: true }).click();
  await expect(page.getByLabel('Cell content')).toHaveValue("=SUM('Finora Transactions'!G:G");
  await page.keyboard.type(')');
  await page.keyboard.press('Enter');
  await expect(cell(page, 1, 1)).toHaveText('-12.50');
  await saved(page);
  const address = page.url();

  await spend('7.50', 'Lunch');
  await page.goto(address);
  await expect(cell(page, 1, 1)).toHaveText('-20.00');
  await page.goto('/accounts');
  await expect(page.getByText('€80.00').first()).toBeVisible();
});

test('files come in and go out, and a clash of two windows is noticed', async ({
  page,
  request,
}) => {
  const email = await createUser(request);
  await start(page, email);
  await page.getByRole('button', { name: 'Import a file' }).first().waitFor();
  const choose = (name: string, content: string) =>
    page
      .getByLabel('File to import')
      .setInputFiles({ name, mimeType: '', buffer: Buffer.from(content) });
  await choose('broken.xlsx', 'nothing');
  await expect(page.getByText('could not read this Excel file')).toBeVisible();
  await choose('old.xls', 'nothing');
  await expect(page.getByText('Older .xls files do not work')).toBeVisible();
  await choose(
    'Bank export.csv',
    'Day;Text;Amount\r\n2026-01-31;"=2+2; x";-1234,5\r\n2026-02-01;Shop;10\r\n',
  );
  await expect(page.getByLabel('Workbook name')).toHaveValue('Bank export');
  await expect(cell(page, 2, 2)).toHaveText('=2+2; x');
  await expect(cell(page, 2, 3)).toHaveText('-1234.5');
  await cell(page, 4, 3).click();
  await page.keyboard.type('=SUM(C2:C3)');
  await page.keyboard.press('Enter');
  await expect(cell(page, 4, 3)).toHaveText('-1224.5');
  await saved(page);

  const take = async (item: string) => {
    const wait = page.waitForEvent('download');
    await menu(page, 'Workbook options', item);
    const file = await wait;
    return { name: file.suggestedFilename(), path: await file.path() };
  };
  const csv = await take('Download this sheet as CSV');
  expect(csv.name).toBe('Bank export - Sheet1.csv');
  expect(readFileSync(csv.path, 'utf8')).toContain("'=2+2; x,-1234.5\r\n");
  const excel = await take('Download as Excel (.xlsx)');
  const address = page.url();

  // Another window saves first.
  const second = await page.context().newPage();
  await second.goto(address);
  await cell(second, 6, 1).click();
  await second.keyboard.type('from the second window');
  await second.keyboard.press('Enter');
  await saved(second);
  await cell(page, 7, 1).click();
  await page.keyboard.type('from the first');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Someone else changed this workbook')).toBeVisible();
  await page.getByRole('button', { name: 'open the latest one' }).click();
  await expect(cell(page, 6, 1)).toHaveText('from the second window');
  await expect(cell(page, 7, 1)).toHaveText('');

  // The downloaded file opens again with its formula.
  await page.goto('/workbooks');
  await page.getByRole('button', { name: 'Import a file' }).waitFor();
  await page
    .getByLabel('File to import')
    .setInputFiles({ name: 'Again.xlsx', mimeType: '', buffer: readFileSync(excel.path) });
  await expect(page.getByLabel('Workbook name')).toHaveValue('Again');
  await cell(page, 4, 3).click();
  await expect(page.getByLabel('Cell content')).toHaveValue('=SUM(C2:C3)');
});

for (const [name, width, height, scheme] of [
  ['large-light', 430, 932, 'light'],
  ['large-dark', 430, 932, 'dark'],
  ['phone-light', 390, 844, 'light'],
  ['phone-dark', 390, 844, 'dark'],
] as const) {
  test(`workbooks look right on ${name}`, async ({ page, request }) => {
    const email = await createUser(request);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await start(page, email);
    await expect(page.getByRole('button', { name: 'New workbook' })).toBeVisible();
    await inspect(page, `workbooks-empty-${name}`);
    const rows = Array.from(
      { length: 300 },
      (_, i) => `2026-01-${String((i % 28) + 1).padStart(2, '0')},Item ${i},${i}.5`,
    );
    await page.getByLabel('File to import').setInputFiles({
      name: 'Costs.csv',
      mimeType: '',
      buffer: Buffer.from(['Day,Text,Amount', ...rows].join('\n')),
    });
    await expect(cell(page, 2, 1)).toHaveText('2026-01-01');
    await cell(page, 1, 1).click();
    await page.getByRole('button', { name: 'Bold' }).click();
    await menu(page, 'Rows and columns', 'Freeze rows up to 1');
    await menu(page, 'Fill colour', 'Yellow');
    await saved(page);
    await cell(page, 3, 2).click();
    await inspect(page, `workbook-${name}`);
    await grid(page).evaluate((node) => (node.scrollTop = 4000));
    await expect(page.getByRole('gridcell', { name: 'Item 165', exact: true })).toBeVisible();
    await expect(cell(page, 1, 1)).toBeInViewport();
    await page.screenshot({ path: `test-results/screens/workbook-scrolled-${name}.png` });
    await menu(page, 'Workbook options', 'Versions');
    await expect(drawer(page).getByText('No earlier versions yet')).toBeVisible();
    await inspect(page, `workbook-versions-${name}`);
    await page.goto('/workbooks');
    await expect(page.getByRole('link', { name: /Costs/ })).toBeVisible();
    await inspect(page, `workbooks-${name}`);
  });
}
