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
  openWorkspace,
  PASSWORD,
  row,
  save,
  signIn,
  test,
} from './helpers';

const main = (page: Page) => page.getByRole('main');
const line = (page: Page, n: number) => page.getByRole('listitem', { name: `Line ${n}` });
const confirm = (page: Page, name: string) =>
  page.getByRole('alertdialog').getByRole('button', { name }).click();

test('a business sends an invoice, gets paid and pays a supplier', async ({ page, request }) => {
  const email = await createUser(request);
  await page.goto('/invoices');
  await signIn(page, email);
  await expect(page.getByText('This page belongs to a business')).toBeVisible();
  await page.getByRole('link', { name: 'Go to Settings' }).click();
  await page.getByRole('button', { name: 'Add business' }).click();
  await drawer(page).getByRole('button', { name: 'Add business' }).click();
  await expect(drawer(page).getByText('Enter a name')).toBeVisible();
  await drawer(page).getByLabel('Business name').fill('Studio Ines');
  await drawer(page).getByRole('button', { name: 'Add business' }).click();
  await expect(page.getByRole('banner').getByText('Studio Ines')).toBeVisible();
  await go(page, 'Purchases');
  await expect(page.getByRole('heading', { name: 'Purchases', level: 1 })).toBeVisible();
  await addAccount(page, { name: 'Business bank', opening: '1000' });

  await page.goto('/settings/business');
  await page.getByLabel('Address').fill('Rua Nova 1\nLisbon');
  await page.getByLabel('How to pay you').fill('IBAN PT50 0000');
  await page.getByLabel('Number starts with').fill('SI-');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Changes saved', { exact: true })).toBeVisible();

  // A first customer can be added from the invoice itself.
  await page.goto('/invoices');
  await page.getByRole('link', { name: 'New invoice' }).click();
  await page.getByRole('button', { name: 'Add customer' }).click();
  await drawer(page).getByLabel('Name').fill('Acme Ltd');
  await drawer(page).getByLabel('Supplier').check();
  await drawer(page).getByRole('button', { name: 'Add contact' }).click();
  await expect(drawer(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByText('Choose a contact')).toBeVisible();
  await expect(line(page, 1).getByText('Enter a valid price')).toBeVisible();
  await main(page).getByLabel('Customer').selectOption({ label: 'Acme Ltd' });
  await main(page).getByLabel('Category').selectOption({ label: 'Sales' });
  await fillEntry(line(page, 1), {
    Description: 'Website',
    Quantity: '2.5',
    Price: '100',
    'Tax %': '23',
  });
  await page.getByRole('button', { name: 'Add line' }).click();
  await fillEntry(line(page, 2), { Description: 'Discount', Price: '-50' });
  await expect(line(page, 2).getByLabel('Tax %')).toHaveValue('23');
  await expect(main(page).getByText('€246.00')).toBeVisible();
  await page.getByRole('button', { name: 'Save draft' }).click();

  await expect(page.getByRole('heading', { name: 'Invoice draft' })).toBeVisible();
  await page.getByRole('link', { name: 'Edit' }).click();
  await expect(main(page).getByLabel('Customer')).toHaveValue(/.+/);
  await expect(line(page, 1).getByLabel('Quantity')).toHaveValue('2.5');
  await page.getByLabel('Notes').fill('Thank you');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await confirm(page, 'Issue invoice');
  await expect(page.getByRole('heading', { name: 'Invoice SI-0001' })).toBeVisible();
  await expect(main(page).getByText('IBAN PT50 0000')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Record payment' }).click();
  await fillEntry(drawer(page), { 'Amount (EUR)': '46' });
  await drawer(page).getByRole('button', { name: 'Record payment' }).click();
  await expect(drawer(page)).toHaveCount(0);
  await expect(main(page).getByText('Left to pay')).toBeVisible();
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(drawer(page).getByLabel('Amount (EUR)')).toHaveValue('200.00');
  await drawer(page).getByRole('button', { name: 'Record payment' }).click();
  await expect(drawer(page)).toHaveCount(0);
  await expect(main(page).getByText('Paid', { exact: true }).first()).toBeVisible();

  await page.goto('/purchases');
  await page.getByRole('link', { name: 'Add purchase' }).click();
  await main(page).getByLabel('Supplier').selectOption({ label: 'Acme Ltd' });
  await main(page).getByLabel('Invoice number').fill('B-9');
  await fillEntry(line(page, 1), { Description: 'Hosting', Price: '30', 'Tax %': '10' });
  await page.getByRole('button', { name: 'Add purchase' }).click();
  await expect(page.getByRole('heading', { name: 'Purchase B-9' })).toBeVisible();

  await page.goto('/');
  await expect(main(page).getByRole('link', { name: /You owe suppliers/ })).toContainText('€33.00');
  await expect(row(page, 'Acme Ltd, SI-0001').first()).toBeVisible();
  await page.getByRole('button', { name: 'Add transaction' }).click();
  await drawer(page).getByLabel('Type').selectOption({ label: 'Money to owner' });
  await expect(drawer(page).getByLabel('Category')).toHaveCount(0);
  await fillEntry(drawer(page), { Amount: '100', Description: 'For me' });
  await save(page);
  await expect(row(page, 'For me')).toContainText('Money to owner');

  // The personal workspace knows nothing of this.
  await openWorkspace(page, 'Personal');
  await expect(page.getByRole('heading', { name: 'Hello, Ines Duarte' })).toBeVisible();
  await page.getByRole('button', { name: 'More' }).click();
  await expect(drawer(page).getByLabel('Workspace')).toBeVisible();
  await expect(drawer(page).getByRole('link', { name: 'Purchases' })).toHaveCount(0);
  await page.goto('/settings/workspace');
  await page.getByRole('button', { name: 'Delete business' }).click();
  await confirm(page, 'Delete business');
  await expect(page.getByText('Business deleted', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'More' }).click();
  await expect(drawer(page).getByRole('link', { name: 'Budgets' })).toBeVisible();
  await expect(drawer(page).getByLabel('Workspace')).toHaveCount(0);
});

for (const [name, viewport, theme] of [
  ['large-light', { width: 430, height: 932 }, 'light'],
  ['large-dark', { width: 430, height: 932 }, 'dark'],
  ['phone-light', { width: 375, height: 800 }, 'light'],
  ['phone-dark', { width: 375, height: 800 }, 'dark'],
] as const) {
  // In two parts, so they can run at the same time.
  for (const part of ['lists', 'details'] as const)
    test(`business ${part} are accessible and fit on ${name}`, async ({ page, request }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: theme });
      const email = await createUser(request);
      const headers = () => ({
        'x-finora-client': 'web',
        'idempotency-key': crypto.randomUUID(),
      });
      const send = async (path: string, data: object) => {
        const response = await request.post(`/api/v1${path}`, { data, headers: headers() });
        expect(response.ok(), await response.text()).toBe(true);
        return (await response.json()).data;
      };
      await send('/auth/sign-in', { email, password: PASSWORD });
      const { id } = await send('/workspaces', { name: 'Studio Ines', baseCurrency: 'EUR' });
      const base = `/workspaces/${id}`;
      await send(`${base}/accounts`, {
        name: 'Bank',
        type: 'checking',
        currency: 'EUR',
        openingBalance: '900',
        openingDate: day(-60),
      });
      const contact = await send(`${base}/contacts`, {
        name: 'Acme International Trading Company Ltd',
        isCustomer: true,
        isSupplier: true,
        email: 'accounts@acme.example',
        address: 'Long street 12\n1000 Lisbon',
      });
      const invoice = (change: object = {}) =>
        send(`${base}/invoices`, {
          direction: 'sale',
          contactId: contact.id,
          currency: 'EUR',
          issueDate: day(-20),
          dueDate: day(10),
          lines: [
            {
              description: 'Design of a new website',
              quantity: '12.5',
              unitPrice: '80',
              taxRate: '23',
            },
            { description: 'Printed guide', quantity: '3', unitPrice: '19.99', taxRate: '6' },
          ],
          ...change,
        });
      const draft = await invoice();
      const late = await invoice({ dueDate: day(-3) });
      await send(`${base}/invoices/${late.id}/issue`, { version: late.version });
      await send(`${base}/invoices/${late.id}/payments`, { date: day(), amount: '100' });
      await invoice({ direction: 'purchase', number: 'A-1', dueDate: day(1) });

      await page.addInitScript((value) => localStorage.setItem('finora.workspace', value), id);
      await page.goto('/invoices');
      await signIn(page, email);
      await expect(page.getByRole('link', { name: /INV-0001/ })).toBeVisible();
      const lists: [string, string, string][] = [
        ['invoices', '/invoices', 'INV-0001'],
        ['purchases', '/purchases', 'A-1'],
        ['contacts', '/contacts', 'accounts@acme.example'],
        ['business-home', '/', 'Tax difference'],
        ['business-worth', '/net-worth', 'Unpaid by customers'],
        ['business-calendar', '/calendar', 'Calendar'],
        ['business-notifications', '/notifications', 'has not paid you yet'],
      ];
      for (const [shot, path, text] of part === 'lists' ? lists : []) {
        await page.goto(path);
        await expect(page.getByRole('main').getByText(text).first()).toBeVisible();
        await inspect(page, `${shot}-${name}`);
      }
      if (part === 'lists') return;
      for (const [shot, path, label] of [
        ['invoice-form', `/invoices/${draft.id}/edit`, 'Due date'],
        ['invoicing', '/settings/business', 'Legal name'],
        ['workspace', '/settings/workspace', 'Workspace name'],
      ] as const) {
        await page.goto(path);
        await expect(page.getByRole('main').getByLabel(label).first()).toBeVisible();
        await inspect(page, `${shot}-${name}`);
      }
      await page.goto(`/invoices/${late.id}`);
      await expect(page.getByText('Design of a new website')).toBeVisible();
      await inspect(page, `invoice-${name}`);
      await page.getByRole('button', { name: 'Record payment' }).click();
      await expect(drawer(page).getByLabel('Amount (EUR)')).toBeVisible();
      await inspect(page, `invoice-payment-${name}`);
      await page.keyboard.press('Escape');
      if (name === 'large-dark') {
        await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
        await expect(page.getByRole('link', { name: 'Purchases' })).toBeHidden();
        await expect(page.getByRole('button', { name: 'Record payment' })).toBeHidden();
        await page.pdf({ path: 'test-results/screens/invoice.pdf', format: 'A4' });
        await page.setViewportSize({ width: 794, height: 1123 });
        await page.screenshot({ path: 'test-results/screens/invoice-print.png' });
      }
    });
}
