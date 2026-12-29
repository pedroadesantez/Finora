import { addDays, todayIn } from '@finora/finance';
import { BUSINESS_CATEGORIES } from '@finora/shared';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workspaceMemberships } from '../src/db/schema';
import { createHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const today = todayIn('Europe/Lisbon');
const day = (offset: number) => addDays(today, offset);
const line = (change: object = {}) => ({
  description: 'Design work',
  quantity: '2',
  unitPrice: '50',
  taxRate: '23',
  ...change,
});

async function business() {
  const person = await h.signedInUser();
  const { browser } = person;
  const must = async (work: ReturnType<typeof browser.post>, status = 201) => {
    const result = await work;
    if (result.status !== status) throw new Error(JSON.stringify(result.body));
    return result.body.data;
  };
  const { id } = await must(
    browser.post('/workspaces', { name: 'Studio Ana', baseCurrency: 'EUR' }),
  );
  const at = (path: string) => `/workspaces/${id}${path}`;
  const get = async (path: string) => (await browser.get(at(path))).body.data;
  const account = (change: object = {}) =>
    must(
      browser.post(at('/accounts'), {
        name: 'Bank',
        type: 'checking',
        currency: 'EUR',
        openingBalance: '1000',
        openingDate: day(-60),
        ...change,
      }),
    );
  const contact = (change: object = {}) =>
    must(
      browser.post(at('/contacts'), {
        name: 'Acme',
        isCustomer: true,
        isSupplier: true,
        email: null,
        address: 'Old street 1',
        ...change,
      }),
    );
  const body = (contactId: string, change: object = {}) => ({
    direction: 'sale',
    contactId,
    currency: 'EUR',
    issueDate: day(-10),
    dueDate: day(20),
    lines: [line()],
    ...change,
  });
  const invoice = (contactId: string, change: object = {}) =>
    must(browser.post(at('/invoices'), body(contactId, change)));
  const issue = (invoice: { id: string; version: number }) =>
    must(browser.post(at(`/invoices/${invoice.id}/issue`), { version: invoice.version }), 200);
  const pay = (invoiceId: string, change: object = {}, headers?: Record<string, string>) =>
    browser.post(
      at(`/invoices/${invoiceId}/payments`),
      { date: today, amount: '123', ...change },
      headers,
    );
  const balance = async (accountId: string) => (await get(`/accounts/${accountId}`)).balance;
  return {
    ...person,
    businessId: id as string,
    must,
    at,
    get,
    account,
    contact,
    body,
    invoice,
    issue,
    pay,
    balance,
  };
}
const fieldsOf = (result: { body: { error: { fields?: object } } }) =>
  Object.keys(result.body.error.fields ?? {});

describe('a business', () => {
  it('has its own records, apart from the personal ones', async () => {
    const b = await business();
    const { body } = await b.browser.get('/auth/session');
    expect(body.data.workspaces.map((w: { kind: string }) => w.kind)).toEqual([
      'personal',
      'business',
    ]);
    await b.account();
    expect((await b.browser.get(`/workspaces/${b.workspaceId}/accounts`)).body.data).toEqual([]);
    expect(await b.get('/categories')).toHaveLength(
      BUSINESS_CATEGORIES.expense.length + BUSINESS_CATEGORIES.income.length,
    );
    expect(await b.get('/business')).toMatchObject({
      legalName: 'Studio Ana',
      invoicePrefix: 'INV-',
      nextNumber: 1,
      paymentDays: 30,
    });
    for (const path of ['business', 'contacts', 'invoices?direction=sale']) {
      const personal = await b.browser.get(`/workspaces/${b.workspaceId}/${path}`);
      expect(personal.body.error.code, path).toBe('NOT_A_BUSINESS');
    }
  });

  it('can be deleted, but the personal workspace cannot', async () => {
    const b = await business();
    expect((await b.browser.delete(`/workspaces/${b.workspaceId}`)).status).toBe(409);
    expect((await b.browser.delete(b.at(''))).status).toBe(204);
    expect((await b.browser.get(b.at('/accounts'))).status).toBe(404);
    expect((await b.browser.get('/workspaces')).body.data).toHaveLength(1);
  });

  it('keeps the owner’s money out of income and expenses', async () => {
    const b = await business();
    const { id: accountId } = await b.account();
    const entry = {
      kind: 'contribution',
      accountId,
      amount: '500',
      date: today,
      description: 'Savings into the business',
    };
    const put = await b.must(b.browser.post(b.at('/transactions'), entry));
    await b.must(
      b.browser.post(b.at('/transactions'), { ...entry, kind: 'withdrawal', amount: '200' }),
    );
    expect(await b.balance(accountId)).toBe('1300.00');
    expect((await b.get('/dashboard')).flow).toMatchObject({ income: '0.00', expenses: '0.00' });
    const [category] = await b.get('/categories');
    const withCategory = await b.browser.post(b.at('/transactions'), {
      ...entry,
      categoryId: category.id,
    });
    expect(fieldsOf(withCategory)).toEqual(['categoryId']);
    // An edit can turn it around.
    const edited = await b.browser.put(b.at(`/transactions/${put.id}`), {
      ...entry,
      kind: 'withdrawal',
      version: put.version,
    });
    expect(edited.body.data.amount).toBe('-500.00');

    const p = await h.ledger();
    const mine = await p.account();
    const refused = await p.browser.post(p.at('/transactions'), { ...entry, accountId: mine.id });
    expect(fieldsOf(refused)).toEqual(['kind']);
  });
});

describe('contacts', () => {
  it('needs a role, and is archived rather than deleted once it has invoices', async () => {
    const b = await business();
    const none = await b.browser.post(b.at('/contacts'), {
      name: 'X',
      isCustomer: false,
      isSupplier: false,
      email: null,
    });
    expect(fieldsOf(none)).toEqual(['isCustomer']);
    const contact = await b.contact();
    const unused = await b.contact({ name: 'Unused' });
    expect(
      (await b.browser.delete(b.at(`/contacts/${unused.id}?version=${unused.version}`))).status,
    ).toBe(204);
    await b.invoice(contact.id);
    expect(
      (await b.browser.delete(b.at(`/contacts/${contact.id}?version=${contact.version}`))).body
        .error.code,
    ).toBe('CONTACT_IN_USE');
    const change = {
      name: 'Acme',
      isCustomer: true,
      isSupplier: false,
      email: null,
      archived: true,
      version: contact.version,
    };
    expect((await b.browser.put(b.at(`/contacts/${contact.id}`), change)).body.data).toMatchObject({
      archived: true,
      invoiceCount: 1,
    });
    expect((await b.browser.put(b.at(`/contacts/${contact.id}`), change)).status).toBe(409);
    const next = await b.browser.post(b.at('/invoices'), b.body(contact.id));
    expect(fieldsOf(next)).toEqual(['contactId']);
  });
});

describe('invoices to customers', () => {
  it('goes from draft to issued to paid, and only payments are income', async () => {
    const b = await business();
    const { id: accountId } = await b.account();
    const contact = await b.contact();
    const sales = (await b.get('/categories')).find((c: { name: string }) => c.name === 'Sales');
    const draft = await b.invoice(contact.id, { categoryId: sales.id });
    expect(draft).toMatchObject({
      state: 'draft',
      number: null,
      net: '100.00',
      tax: '23.00',
      total: '123.00',
      open: '0.00',
    });
    expect((await b.pay(draft.id)).body.error.code).toBe('NOT_ISSUED');
    const issued = await b.issue(draft);
    expect(issued).toMatchObject({ state: 'unpaid', number: 'INV-0001', open: '123.00' });
    expect((await b.get('/dashboard')).flow.income).toBe('0.00');
    expect((await b.get('/net-worth')).today).toMatchObject({
      cash: '1000.00',
      receivables: '123.00',
      net: '1123.00',
    });

    const part = await b.pay(draft.id, { amount: '23', accountId });
    expect(part.body.data).toMatchObject({ state: 'unpaid', paid: '23.00', open: '100.00' });
    expect(fieldsOf(await b.pay(draft.id, { amount: '100.01', accountId }))).toEqual(['amount']);
    const paid = await b.pay(draft.id, { amount: '100', accountId });
    expect(paid.body.data).toMatchObject({ state: 'paid', open: '0.00' });
    expect(await b.balance(accountId)).toBe('1123.00');
    expect((await b.get('/dashboard')).flow.income).toBe('123.00');
    // The customer's debt became cash, so net worth did not move.
    expect((await b.get('/net-worth')).today).toMatchObject({
      receivables: '0.00',
      net: '1123.00',
    });

    const { data: entries } = (await b.browser.get(b.at('/transactions'))).body;
    expect(entries[0]).toMatchObject({
      source: { type: 'invoice', id: draft.id },
      description: 'Acme, INV-0001',
      categoryId: sales.id,
    });
    const direct = await b.browser.delete(
      b.at(`/transactions/${entries[0].id}?version=${entries[0].version}`),
    );
    expect(direct.body.error.code).toBe('PART_OF_RECORD');

    const [first] = paid.body.data.payments;
    expect(
      (await b.browser.delete(b.at(`/invoices/${draft.id}/payments/${first.id}`))).status,
    ).toBe(204);
    expect(await b.get(`/invoices/${draft.id}`)).toMatchObject({ state: 'unpaid', open: '23.00' });
    expect(await b.balance(accountId)).toBe('1100.00');
  });

  it('stays as it was issued', async () => {
    const b = await business();
    const contact = await b.contact();
    const draft = await b.invoice(contact.id);
    const issued = await b.issue(draft);
    await b.browser.put(b.at(`/contacts/${contact.id}`), {
      name: 'Acme Renamed',
      isCustomer: true,
      isSupplier: false,
      email: null,
      address: 'New street 9',
      archived: false,
      version: contact.version,
    });
    expect((await b.get(`/invoices/${draft.id}`)).customer).toMatchObject({
      name: 'Acme',
      address: 'Old street 1',
    });
    const change = b.body(contact.id);
    const edit = await b.browser.put(b.at(`/invoices/${draft.id}`), {
      ...change,
      version: issued.version,
    });
    expect(edit.body.error.code).toBe('INVOICE_ISSUED');
    const path = b.at(`/invoices/${draft.id}`);
    expect((await b.browser.delete(`${path}?version=${issued.version}`)).body.error.code).toBe(
      'INVOICE_ISSUED',
    );
    const voided = await b.browser.post(`${path}/void`, { version: issued.version });
    expect(voided.body.data).toMatchObject({ state: 'void', number: 'INV-0001', open: '0.00' });
    expect((await b.get('/net-worth')).today.receivables).toBe('0.00');
    // Its number is not given out again.
    expect((await b.issue(await b.invoice(contact.id))).number).toBe('INV-0002');
  });

  it('cannot be voided while it has payments', async () => {
    const b = await business();
    const issued = await b.issue(await b.invoice((await b.contact()).id));
    await b.pay(issued.id, { amount: '1' });
    const refused = await b.browser.post(b.at(`/invoices/${issued.id}/void`), {
      version: issued.version,
    });
    expect(refused.body.error.code).toBe('HAS_PAYMENTS');
  });

  it('numbers invoices without gaps or repeats when many are issued at once', async () => {
    const b = await business();
    const contact = await b.contact();
    const drafts = await Promise.all(Array.from({ length: 6 }, () => b.invoice(contact.id)));
    const issued = await Promise.all(drafts.map(b.issue));
    expect(issued.map((i) => i.number).sort()).toEqual(
      [1, 2, 3, 4, 5, 6].map((n) => `INV-000${n}`),
    );
    const again = await b.browser.post(b.at(`/invoices/${drafts[0].id}/issue`), {
      version: issued[0].version,
    });
    expect(again.body.error.code).toBe('INVOICE_ISSUED');

    // Turning the counter back does not reuse a number.
    const profile = await b.get('/business');
    expect(profile.nextNumber).toBe(7);
    const back = await b.browser.put(b.at('/business'), { ...profile, nextNumber: 3 });
    expect(back.status).toBe(200);
    const draft = await b.invoice(contact.id);
    const refused = await b.browser.post(b.at(`/invoices/${draft.id}/issue`), {
      version: draft.version,
    });
    expect(refused.body.error.code).toBe('NUMBER_TAKEN');
    expect((await b.browser.put(b.at('/business'), profile)).status).toBe(409);
  });

  it('never takes more than is owed, and a repeated request pays once', async () => {
    const b = await business();
    const { id: accountId } = await b.account();
    const contact = await b.contact();
    const { id } = await b.issue(await b.invoice(contact.id));
    const both = await Promise.all([b.pay(id, { accountId }), b.pay(id, { accountId })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await b.balance(accountId)).toBe('1123.00');

    const other = await b.issue(await b.invoice(contact.id));
    const key = { 'idempotency-key': randomUUID() };
    const same = await Promise.all(
      [1, 2].map(() => b.pay(other.id, { accountId, amount: '10' }, key)),
    );
    expect(same.map((r) => r.status)).toEqual([201, 201]);
    expect((await b.get(`/invoices/${other.id}`)).paid).toBe('10.00');
  });

  it('checks dates, totals and roles', async () => {
    const b = await business();
    const supplier = await b.contact({ name: 'Only supplier', isCustomer: false });
    const contact = await b.contact();
    const attempt = (change: object, id = contact.id) =>
      b.browser.post(b.at('/invoices'), b.body(id, change));
    expect(fieldsOf(await attempt({}, supplier.id))).toEqual(['contactId']);
    expect(fieldsOf(await attempt({}, randomUUID()))).toEqual(['contactId']);
    expect(fieldsOf(await attempt({ dueDate: day(-11) }))).toEqual(['dueDate']);
    expect(fieldsOf(await attempt({ lines: [line({ unitPrice: '-5' })] }))).toEqual(['lines']);
    expect(fieldsOf(await attempt({ lines: [] }))).toEqual(['lines']);
    const future = await b.invoice(contact.id, { issueDate: day(1) });
    const early = await b.browser.post(b.at(`/invoices/${future.id}/issue`), {
      version: future.version,
    });
    expect(fieldsOf(early)).toEqual(['issueDate']);
    const issued = await b.issue(await b.invoice(contact.id));
    expect(fieldsOf(await b.pay(issued.id, { date: day(1) }))).toEqual(['date']);
    expect(fieldsOf(await b.pay(issued.id, { date: day(-11) }))).toEqual(['date']);
  });

  it('is paid into an account in another currency with the amount that arrived', async () => {
    const b = await business();
    const { id: accountId } = await b.account();
    const issued = await b.issue(await b.invoice((await b.contact()).id, { currency: 'USD' }));
    expect(fieldsOf(await b.pay(issued.id, { accountId }))).toEqual(['accountAmount']);
    expect((await b.pay(issued.id, { accountId, accountAmount: '110' })).status).toBe(201);
    expect(await b.balance(accountId)).toBe('1110.00');
  });
});

describe('invoices from suppliers', () => {
  it('counts as owed at once and as an expense when paid', async () => {
    const b = await business();
    const { id: accountId } = await b.account();
    const contact = await b.contact();
    const bill = await b.invoice(contact.id, { direction: 'purchase', number: 'A-7' });
    expect(bill).toMatchObject({
      state: 'unpaid',
      number: 'A-7',
      seller: { name: 'Acme' },
      customer: { name: 'Studio Ana' },
    });
    expect((await b.get('/net-worth')).today).toMatchObject({
      payables: '123.00',
      net: '877.00',
    });
    const twin = await b.browser.post(
      b.at('/invoices'),
      b.body(contact.id, { direction: 'purchase', number: 'a-7' }),
    );
    expect(fieldsOf(twin)).toEqual(['number']);
    const paid = await b.pay(bill.id, { accountId });
    expect(paid.body.data.state).toBe('paid');
    expect(await b.balance(accountId)).toBe('877.00');
    expect((await b.get('/dashboard')).flow.expenses).toBe('123.00');

    const path = b.at(`/invoices/${bill.id}`);
    const change = b.body(contact.id, { number: 'A-8' });
    const blocked = await b.browser.put(path, { ...change, version: bill.version });
    expect(blocked.body.error.code).toBe('HAS_PAYMENTS');
    await b.browser.delete(`${path}/payments/${paid.body.data.payments[0].id}`);
    const edited = await b.browser.put(path, { ...change, version: bill.version });
    expect(edited.body.data.number).toBe('A-8');
    expect((await b.browser.delete(`${path}?version=${edited.body.data.version}`)).status).toBe(
      204,
    );
    expect((await b.get('/net-worth')).today.payables).toBe('0.00');
    // The number is free again.
    await b.invoice(contact.id, { direction: 'purchase', number: 'A-8' });
  });

  it('refuses the same number twice at once', async () => {
    const b = await business();
    const contact = await b.contact();
    const add = () =>
      b.browser.post(
        b.at('/invoices'),
        b.body(contact.id, { direction: 'purchase', number: 'Z-1' }),
      );
    const both = await Promise.all([add(), add()]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
  });
});

describe('following up', () => {
  it('finds invoices by state, contact and text, in pages', async () => {
    const b = await business();
    const [acme, bolt] = [await b.contact(), await b.contact({ name: 'Bolt 100%' })];
    await b.invoice(acme.id);
    await b.issue(await b.invoice(acme.id, { dueDate: day(-1) }));
    const paid = await b.issue(await b.invoice(bolt.id));
    await b.pay(paid.id);
    const find = async (query: string) =>
      (await b.browser.get(b.at(`/invoices?direction=sale&${query}`))).body;
    for (const [state, n] of Object.entries({ draft: 1, open: 1, overdue: 1, paid: 1, void: 0 }))
      expect((await find(`state=${state}`)).meta.total, state).toBe(n);
    expect((await find(`contactId=${acme.id}`)).meta.total).toBe(2);
    expect((await find('search=0002')).data[0].contactName).toBe('Bolt 100%');
    expect((await find(`search=${encodeURIComponent('100%')}`)).meta.total).toBe(1);
    const page = await find('pageSize=2&page=2');
    expect([page.data.length, page.meta.total]).toEqual([1, 3]);
  });

  it('sums up sales, purchases and tax, and shows due dates and reminders', async () => {
    const b = await business();
    const contact = await b.contact();
    await b.issue(await b.invoice(contact.id, { dueDate: day(-1) }));
    await b.invoice(contact.id); // a draft counts nowhere
    await b.invoice(contact.id, {
      direction: 'purchase',
      dueDate: day(2),
      lines: [line({ unitPrice: '10' })],
    });
    const dollars = await b.issue(await b.invoice(contact.id, { currency: 'USD' }));
    const summary = await b.get(`/business/summary?from=${day(-30)}&to=${today}`);
    expect(summary).toMatchObject({
      sales: { open: '123.00', overdue: '123.00', net: '100.00', tax: '23.00' },
      purchases: { open: '24.60', overdue: '0.00', net: '20.00', tax: '4.60' },
      taxDifference: '18.40',
      missingRates: ['USD'],
    });
    const { items } = await b.get('/notifications');
    expect(items.map((n: { type: string }) => n.type).sort()).toEqual([
      'invoice_overdue',
      'purchase_due',
    ]);
    const months = [...new Set([day(-1), day(2)].map((d) => d.slice(0, 7)))];
    const due = (
      await Promise.all(months.map(async (m) => (await b.get(`/calendar?month=${m}`)).invoices))
    )
      .flat()
      .filter((i: { invoiceId: string }) => i.invoiceId !== dollars.id);
    expect(due).toMatchObject([
      { direction: 'sale', amount: '123.00', overdue: true },
      { direction: 'purchase', amount: '24.60', overdue: false },
    ]);
  });
});

describe('access', () => {
  it('hides a business from other people and lets viewers only read', async () => {
    const [owner, other] = [await business(), await business()];
    const contact = await owner.contact();
    const draft = await owner.invoice(contact.id);
    const period = `from=${day(-1)}&to=${today}`;
    const reads = [
      '/business',
      `/business/summary?${period}`,
      '/contacts',
      '/invoices?direction=sale',
      `/invoices/${draft.id}`,
    ];
    const profile = await owner.get('/business');
    const change = owner.body(contact.id);
    const attempts = () => {
      const { browser } = other;
      const { at } = owner;
      return [
        browser.put(at('/business'), profile),
        browser.post(at('/contacts'), {
          name: 'X',
          isCustomer: true,
          isSupplier: false,
          email: null,
        }),
        browser.delete(at(`/contacts/${contact.id}?version=1`)),
        browser.post(at('/invoices'), owner.body(contact.id)),
        browser.put(at(`/invoices/${draft.id}`), { ...change, version: 1 }),
        browser.delete(at(`/invoices/${draft.id}?version=1`)),
        browser.post(at(`/invoices/${draft.id}/issue`), { version: 1 }),
        browser.post(at(`/invoices/${draft.id}/void`), { version: 1 }),
        browser.post(at(`/invoices/${draft.id}/payments`), { date: today, amount: '1' }),
        browser.delete(at(`/invoices/${draft.id}/payments/${randomUUID()}`)),
        browser.delete(at('')),
      ];
    };
    for (const path of reads)
      expect((await other.browser.get(owner.at(path))).status, path).toBe(404);
    for (const attempt of attempts()) expect((await attempt).status).toBe(404);
    // Records of one business cannot be reached through another.
    expect((await other.browser.get(other.at(`/invoices/${draft.id}`))).status).toBe(404);
    expect(
      fieldsOf(await other.browser.post(other.at('/invoices'), other.body(contact.id))),
    ).toEqual(['contactId']);

    await h.db
      .insert(workspaceMemberships)
      .values({ workspaceId: owner.businessId, userId: other.userId, role: 'viewer' });
    for (const path of reads)
      expect((await other.browser.get(owner.at(path))).status, path).toBe(200);
    for (const attempt of attempts()) expect((await attempt).status).toBe(403);
  });
});
