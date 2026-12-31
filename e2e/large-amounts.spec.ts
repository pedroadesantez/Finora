import type { APIRequestContext, Page } from '@playwright/test';
import { createUser, day, expect, inspect, PASSWORD, signIn, test } from './helpers';

test.use({ viewport: { width: 360, height: 740 } });
// Every test opens several pages and waits until each has all of its figures.
test.slow();

/** Amounts that are split over two lines, cut off, or outside the screen. */
async function brokenAmounts(page: Page) {
  return page.evaluate(() => {
    const found: string[] = [];
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const node = texts.currentNode as Text;
      const parent = node.parentElement!;
      if (parent.closest('script, style, title, option, .sr-only')) continue;
      for (const match of node.data.matchAll(/[-+]?KES\s?[-+]?[\d,.]*\d/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
        if (boxes.length === 0) continue;
        if (new Set(boxes.map((box) => Math.round(box.top))).size > 1)
          found.push(`${match[0]} is split`);
        const right = Math.max(...boxes.map((box) => box.right));
        for (let box: Element | null = parent; box; box = box.parentElement) {
          const { overflowX } = getComputedStyle(box);
          // Wide tables scroll sideways by design.
          if (overflowX === 'auto' || overflowX === 'scroll') break;
          const panel = box.matches('.panel, main');
          if ((panel || overflowX !== 'visible') && right > box.getBoundingClientRect().right + 1) {
            found.push(`${match[0]} is cut off`);
            break;
          }
        }
      }
    }
    return found;
  });
}

async function look(page: Page, path: string, text: string, kind = 'kes') {
  await page.goto(path);
  await expect(page.getByRole('main').getByText(text).first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  const name = `${kind}-${
    path
      .split('/')
      .filter(Boolean)
      .join('-')
      .replace(/-[\da-f-]{36}$/, '-one') || 'home'
  }`;
  expect.soft(await brokenAmounts(page), name).toEqual([]);
  await inspect(page, name);
}

const sender =
  (request: APIRequestContext, base: string) =>
  async (path: string, data: object, method = 'POST') => {
    const response = await request.fetch(`/api/v1${base}${path}`, {
      method,
      data,
      headers: { 'x-finora-client': 'web', 'idempotency-key': crypto.randomUUID() },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.status() === 204 ? null : (await response.json()).data;
  };

// In parts, so they can run at the same time.
for (const [part, pages] of [
  [
    'money',
    [
      ['/', 'Money you have today'],
      ['/transactions', 'Monthly salary'],
      ['/accounts', 'Daily account'],
      ['/budgets', 'Groceries'],
      ['/goals', 'House in Nairobi'],
    ],
  ],
  [
    'plans and wealth',
    [
      ['/bills', 'Electricity and gas'],
      ['/calendar', 'Electricity and gas'],
      ['/net-worth', 'You owe'],
      ['/investments', 'World index fund'],
      ['/assets', 'Apartment in Nairobi'],
    ],
  ],
  [
    'reports',
    [
      ['/loans', 'Home mortgage'],
      ['/reports/income', 'Left over'],
      ['/reports/cash-flow', 'What changed'],
      ['/insights', 'Cash flow forecast'],
      ['/notifications', 'Notifications'],
    ],
  ],
] as const) {
  test(`large amounts fit a narrow phone: ${part}`, async ({ page, request }) => {
    const email = await createUser(request, { baseCurrency: 'KES' });
    const session = await sender(request, '')('/auth/sign-in', { email, password: PASSWORD });
    const base = `/workspaces/${session.workspaces[0].id}`;
    const send = sender(request, base);
    const categories = (await (await request.get(`/api/v1${base}/categories`)).json()).data;
    const category = (name: string) => categories.find((c: { name: string }) => c.name === name).id;
    const currency = 'KES';
    const { id: accountId } = await send('/accounts', {
      name: 'Daily account',
      type: 'checking',
      currency,
      openingBalance: '128450000.50',
      openingDate: day(-200),
    });
    await send('/accounts', {
      name: 'Credit card',
      type: 'credit_card',
      currency,
      openingBalance: '-12345678.90',
      openingDate: day(-200),
    });
    for (const back of [0, 31, 62, 93]) {
      const entry = { accountId, date: day(-back) };
      await send('/transactions', {
        ...entry,
        kind: 'income',
        amount: '23456789.40',
        description: 'Monthly salary',
        categoryId: category('Salary'),
      });
      await send('/transactions', {
        ...entry,
        kind: 'expense',
        amount: '12345678.90',
        description: 'Groceries at the neighborhood market',
        categoryId: category('Groceries'),
      });
    }
    await send(
      '/budgets',
      { categoryId: category('Groceries'), month: day().slice(0, 7), amount: '11000000.50' },
      'PUT',
    );
    await send('/bills', {
      kind: 'bill',
      currency,
      unit: 'month',
      accountId,
      name: 'Electricity and gas for the apartment',
      amount: '12345678.90',
      nextDue: day(),
    });
    const goal = await send('/goals', {
      name: 'House in Nairobi',
      target: '248000000.50',
      currency,
      targetDate: day(200),
    });
    await send(`/goals/${goal.id}/contributions`, {
      direction: 'add',
      amount: '112345678.90',
      date: day(),
    });
    const fund = await send('/investments', { name: 'World index fund', type: 'fund', currency });
    await send(`/investments/${fund.id}/entries`, {
      kind: 'buy',
      date: day(-90),
      quantity: '1250.5',
      amount: '112345678.90',
    });
    await send(`/investments/${fund.id}/prices`, { date: day(), price: '123456.78' }, 'PUT');
    const home = await send('/assets', {
      name: 'Apartment in Nairobi',
      type: 'property',
      currency,
      acquiredOn: day(-100),
      cost: '210000000.50',
    });
    await send(`/assets/${home.id}/valuations`, { date: day(-20), value: '238000000.50' }, 'PUT');
    await send('/loans', {
      name: 'Home mortgage',
      type: 'mortgage',
      currency,
      amount: '198000000.50',
      startsOn: day(-100),
      yearlyRate: '13.2',
      monthlyPayment: '3940000.50',
    });

    await page.goto('/');
    await signIn(page, email);
    await expect(page.getByText('Money you have today')).toBeVisible();
    for (const [path, text] of pages) await look(page, path, text);
  });
}

test('large invoices fit a narrow phone', async ({ page, request }) => {
  const email = await createUser(request, { baseCurrency: 'KES' });
  const root = sender(request, '');
  await root('/auth/sign-in', { email, password: PASSWORD });
  const { id } = await root('/workspaces', { name: 'Studio Ines', baseCurrency: 'KES' });
  const send = sender(request, `/workspaces/${id}`);
  await send('/accounts', {
    name: 'Bank',
    type: 'checking',
    currency: 'KES',
    openingBalance: '128450000.50',
    openingDate: day(-60),
  });
  const contact = await send('/contacts', {
    name: 'Acme International Trading Company Ltd',
    isCustomer: true,
    isSupplier: true,
  });
  const invoice = (change: object) =>
    send('/invoices', {
      contactId: contact.id,
      currency: 'KES',
      issueDate: day(-20),
      dueDate: day(-3),
      lines: [
        {
          description: 'Design of a new website',
          quantity: '12.5',
          unitPrice: '9876543.20',
          taxRate: '16',
        },
      ],
      ...change,
    });
  const sale = await invoice({ direction: 'sale' });
  await send(`/invoices/${sale.id}/issue`, { version: sale.version });
  await send(`/invoices/${sale.id}/payments`, { date: day(), amount: '12345678.90' });
  await invoice({ direction: 'purchase', number: 'A-1' });

  await page.addInitScript((value) => localStorage.setItem('finora.workspace', value), id);
  await page.goto('/invoices');
  await signIn(page, email);
  await expect(page.getByRole('link', { name: /INV-0001/ })).toBeVisible();
  for (const [path, text] of [
    ['/', 'Tax difference'],
    ['/invoices', 'INV-0001'],
    ['/purchases', 'A-1'],
    [`/invoices/${sale.id}`, 'Design of a new website'],
    ['/invoices/new', 'Before tax'],
    ['/reports/tax', 'Tax'],
  ] as const) {
    await look(page, path, text, 'kes-business');
  }
});
