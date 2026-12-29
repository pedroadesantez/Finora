import { addDays, addMonths, lastDay, monthsEnding, todayIn } from '@finora/finance';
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

async function person() {
  const l = await h.ledger();
  const { browser, at } = l;
  const get = async (path: string) => (await browser.get(at(path))).body.data;
  const investment = (change: object = {}) =>
    l.must(
      browser.post(at('/investments'), {
        name: 'World fund',
        type: 'fund',
        currency: 'EUR',
        ...change,
      }),
    );
  const trade = (id: string, change: object = {}, headers?: Record<string, string>) =>
    browser.post(
      at(`/investments/${id}/entries`),
      { kind: 'buy', date: today, quantity: '1', amount: '10', ...change },
      headers,
    );
  const asset = (change: object = {}) =>
    l.must(
      browser.post(at('/assets'), {
        name: 'Car',
        type: 'vehicle',
        currency: 'EUR',
        acquiredOn: day(-10),
        cost: '900',
        ...change,
      }),
    );
  const loan = (change: object = {}) =>
    l.must(
      browser.post(at('/loans'), {
        name: 'Car loan',
        type: 'car',
        currency: 'EUR',
        amount: '1000',
        startsOn: day(-10),
        ...change,
      }),
    );
  const pay = (id: string, change: object = {}) =>
    browser.post(at(`/loans/${id}/entries`), {
      kind: 'payment',
      date: today,
      amount: '100',
      ...change,
    });
  const flow = async () => (await get('/dashboard')).flow;
  const worth = async () => (await get('/net-worth')).today;
  return { ...l, get, investment, trade, asset, loan, pay, flow, worth };
}
const fieldsOf = (result: { body: { error: { fields?: object } } }) =>
  Object.keys(result.body.error.fields ?? {});

describe('investments', () => {
  it('moves money from the account into the investment without calling it an expense', async () => {
    const p = await person();
    const account = await p.account({ openingBalance: '1000' });
    const { id } = await p.investment();
    const bought = await p.trade(id, {
      quantity: '10',
      amount: '500',
      fees: '5',
      accountId: account.id,
    });
    expect(bought.body.data).toMatchObject({
      quantity: '10',
      price: '50',
      value: '500.00',
      cost: '505.00',
      unrealizedGain: '-5.00',
    });
    expect(await p.balance(account.id)).toBe('495.00');
    expect(await p.flow()).toMatchObject({ income: '0.00', expenses: '0.00' });
    expect(await p.worth()).toMatchObject({ cash: '495.00', investments: '500.00', net: '995.00' });

    const sold = await p.trade(id, {
      kind: 'sell',
      quantity: '4',
      amount: '240',
      fees: '2',
      accountId: account.id,
    });
    // 505 / 10 * 4 = 202 of cost; 238 received.
    expect(sold.body.data).toMatchObject({
      quantity: '6',
      cost: '303.00',
      value: '360.00',
      realizedGain: '36.00',
      unrealizedGain: '57.00',
    });
    expect(await p.balance(account.id)).toBe('733.00');
    expect(await p.flow()).toMatchObject({ income: '0.00', expenses: '0.00' });
  });

  it('counts a dividend as income, once', async () => {
    const p = await person();
    const account = await p.account();
    const { id } = await p.investment();
    await p.trade(id, { quantity: '10', amount: '100' });
    const dividend = {
      kind: 'dividend',
      quantity: null,
      amount: '8',
      fees: '2',
      accountId: account.id,
      categoryId: await p.category('Interest'),
    };
    const headers = { 'idempotency-key': randomUUID() };
    expect((await p.trade(id, dividend, headers)).status).toBe(201);
    expect((await p.trade(id, dividend, headers)).body.data.dividends).toBe('6.00');
    expect(await p.flow()).toMatchObject({ income: '6.00' });
    expect(await p.balance(account.id)).toBe('106.00');
  });

  it('never sells units twice, even at the same moment', async () => {
    const p = await person();
    const { id } = await p.investment();
    await p.trade(id, { quantity: '1.5', amount: '100' });
    const sell = { kind: 'sell', quantity: '1', amount: '70' };
    const results = await Promise.all([p.trade(id, sell), p.trade(id, sell)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(fieldsOf(await p.trade(id, { ...sell, quantity: '0.1', date: day(-1) }))).toEqual([
      'quantity',
    ]);
    const buy = (await p.get(`/investments/${id}/entries`)).find(
      (e: { kind: string }) => e.kind === 'buy',
    );
    const removal = await p.browser.delete(p.at(`/investments/${id}/entries/${buy.id}`));
    expect(removal.body.error.code).toBe('UNITS_USED');
  });

  it('follows prices entered by hand, and splits', async () => {
    const p = await person();
    const { id } = await p.investment();
    await p.trade(id, { quantity: '10', amount: '100', date: day(-5) });
    const price = (date: string, value: string) =>
      p.browser.put(p.at(`/investments/${id}/prices`), { date, price: value });
    expect((await price(day(-1), '12.3456')).body.data).toMatchObject({
      value: '123.46',
      priceDate: day(-1),
    });
    expect((await price(day(-1), '12')).body.data.value).toBe('120.00');
    expect(fieldsOf(await price(day(1), '12'))).toEqual(['date']);
    const split = await p.trade(id, { kind: 'split', quantity: '10', amount: null });
    expect(split.body.data).toMatchObject({
      quantity: '20',
      price: '6',
      value: '120.00',
      cost: '100.00',
    });
    const [saved] = await p.get(`/investments/${id}/prices`);
    expect((await p.browser.delete(p.at(`/investments/${id}/prices/${saved.id}`))).status).toBe(
      204,
    );
    expect((await p.get('/investments')).items[0].value).toBe('100.00');
  });

  it('uses the amount that really moved when the account has another currency', async () => {
    const p = await person();
    const account = await p.account();
    const { id } = await p.investment({ currency: 'USD' });
    const trade = (change: object) =>
      p.trade(id, { quantity: '2', amount: '50', accountId: account.id, ...change });
    expect(fieldsOf(await trade({}))).toEqual(['accountAmount']);
    expect((await trade({ accountAmount: '46.10' })).status).toBe(201);
    expect(await p.balance(account.id)).toBe('53.90');
    expect(await p.get('/investments')).toMatchObject({
      total: { value: '0.00' },
      missingRates: ['USD'],
    });
    await p.browser.put(p.at('/exchange-rates'), {
      fromCurrency: 'USD',
      toCurrency: 'EUR',
      rate: '0.9',
      date: today,
    });
    expect((await p.get('/investments')).total.value).toBe('45.00');
    const euro = await p.investment();
    expect(fieldsOf(await p.trade(euro.id, { accountId: account.id, accountAmount: '9' }))).toEqual(
      ['accountAmount'],
    );
  });

  it.each([
    [{ quantity: null }, 'quantity'],
    [{ amount: null }, 'amount'],
    [{ amount: '1.001' }, 'amount'],
    [{ fees: '-1' }, 'fees'],
    [{ date: day(1) }, 'date'],
    [{ kind: 'split' }, 'quantity'],
    [{ accountId: randomUUID() }, 'accountId'],
  ])('refuses %j', async (change, field) => {
    const p = await person();
    const { id } = await p.investment();
    const result = await p.trade(id, change);
    expect([result.status, fieldsOf(result)]).toEqual([422, [field]]);
  });
});

describe('linked entries', () => {
  it('can only be changed from the record they belong to', async () => {
    const p = await person();
    const account = await p.account();
    const { id, version } = await p.investment();
    await p.trade(id, { accountId: account.id });
    const [entry] = await p.get('/transactions?kind=capital');
    expect(entry).toMatchObject({
      amount: '-10.00',
      description: 'Bought World fund',
      source: { type: 'investment', id },
    });
    const url = p.at(`/transactions/${entry.id}`);
    expect((await p.browser.delete(`${url}?version=1`)).body.error.code).toBe('PART_OF_RECORD');
    expect((await p.browser.put(url, { ...p.entry(account.id), version: 1 })).body.error.code).toBe(
      'PART_OF_RECORD',
    );
    expect(
      (await p.browser.post(p.at('/transactions'), p.entry(account.id, { kind: 'capital' })))
        .status,
    ).toBe(422);
    expect(
      (await p.browser.delete(p.at(`/investments/${id}?version=${version}`))).body.error.code,
    ).toBe('HAS_ENTRIES');

    const [trade] = await p.get(`/investments/${id}/entries`);
    expect(trade.accountName).toBe('Main');
    expect((await p.browser.delete(p.at(`/investments/${id}/entries/${trade.id}`))).status).toBe(
      204,
    );
    expect(await p.balance(account.id)).toBe('100.00');
    expect((await p.browser.delete(p.at(`/investments/${id}?version=${version}`))).status).toBe(
      204,
    );
    expect((await p.get('/investments')).items).toEqual([]);
  });

  it('respects the opening date and archived accounts', async () => {
    const p = await person();
    const account = await p.account({ openingBalance: '10', openingDate: day(-3) });
    const { id } = await p.investment();
    expect(fieldsOf(await p.trade(id, { accountId: account.id, date: day(-4) }))).toEqual(['date']);
    await p.trade(id, { accountId: account.id });
    expect(
      (await p.browser.patch(p.at(`/accounts/${account.id}`), { archived: true, version: 1 }))
        .status,
    ).toBe(200);
    const [trade] = await p.get(`/investments/${id}/entries`);
    const removal = await p.browser.delete(p.at(`/investments/${id}/entries/${trade.id}`));
    expect(removal.body.error.code).toBe('ACCOUNT_ARCHIVED');
    expect(await p.get(`/investments/${id}/entries`)).toHaveLength(1);
  });
});

describe('assets', () => {
  it('swaps money for the asset, follows its value and gives money back on sale', async () => {
    const p = await person();
    const account = await p.account({ openingBalance: '1000' });
    const car = await p.asset({ accountId: account.id });
    expect(car).toMatchObject({ value: '900.00', gain: '0.00' });
    expect(await p.worth()).toMatchObject({ cash: '100.00', assets: '900.00', net: '1000.00' });
    const value = (date: string, amount: string) =>
      p.browser.put(p.at(`/assets/${car.id}/valuations`), { date, value: amount });
    expect((await value(day(-1), '700')).body.data).toMatchObject({
      value: '700.00',
      gain: '-200.00',
    });
    expect(fieldsOf(await value(day(-20), '1'))).toEqual(['date']);

    const sell = () =>
      p.browser.post(p.at(`/assets/${car.id}/sale`), {
        date: today,
        price: '750',
        accountId: account.id,
      });
    const [first, second] = await Promise.all([sell(), sell()]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    expect(await p.worth()).toMatchObject({ cash: '850.00', assets: '0.00' });
    expect(await p.flow()).toMatchObject({ income: '0.00', expenses: '0.00' });
    expect((await p.get('/assets')).items[0]).toMatchObject({
      soldOn: today,
      salePrice: '750.00',
      gain: '-150.00',
      value: '0.00',
    });

    expect((await p.browser.delete(p.at(`/assets/${car.id}/sale`))).status).toBe(204);
    expect(await p.worth()).toMatchObject({ cash: '100.00', assets: '700.00' });
    const { version } = (await p.get('/assets')).items[0];
    expect((await p.browser.delete(p.at(`/assets/${car.id}?version=${version}`))).status).toBe(204);
    expect(await p.balance(account.id)).toBe('1000.00');
  });

  it('can be paid partly by a loan', async () => {
    const p = await person();
    const account = await p.account({ openingBalance: '1000' });
    const base = {
      name: 'Home',
      type: 'property',
      currency: 'EUR',
      acquiredOn: today,
      cost: '5000',
      accountId: account.id,
    };
    expect(
      fieldsOf(await p.browser.post(p.at('/assets'), { ...base, accountAmount: '5000.01' })),
    ).toEqual(['accountAmount']);
    await p.asset({ ...base, accountAmount: '800' });
    await p.loan({ amount: '4200', startsOn: today });
    expect(await p.worth()).toEqual(
      expect.objectContaining({
        cash: '200.00',
        assets: '5000.00',
        loans: '4200.00',
        net: '1000.00',
      }),
    );
  });
});

describe('loans', () => {
  it('splits a payment into repayment and interest', async () => {
    const p = await person();
    const account = await p.account({ openingBalance: '500' });
    const loan = await p.loan({ accountId: account.id, yearlyRate: '12', monthlyPayment: '505' });
    expect(loan).toMatchObject({
      owed: '1000.00',
      nextInterest: '10.00',
      projection: { months: 3, interest: '15.10' },
    });
    expect(await p.worth()).toMatchObject({ cash: '1500.00', loans: '1000.00', net: '500.00' });
    const paid = await p.pay(loan.id, {
      amount: '250',
      interest: '10',
      accountId: account.id,
      categoryId: await p.category('Fees and taxes'),
    });
    expect(paid.body.data).toMatchObject({ owed: '750.00', repaid: 0.25, interestPaid: '10.00' });
    // Only the interest makes you poorer.
    expect(await p.worth()).toMatchObject({ cash: '1240.00', loans: '750.00', net: '490.00' });
    expect(await p.flow()).toMatchObject({ income: '0.00', expenses: '10.00' });
    const entries = await p.get(`/loans/${loan.id}/entries`);
    expect(entries).toMatchObject([
      { kind: 'payment', principal: '-250.00', interest: '10.00', accountName: 'Main' },
    ]);

    expect((await p.browser.delete(p.at(`/loans/${loan.id}?version=1`))).body.error.code).toBe(
      'HAS_ENTRIES',
    );
    expect(
      (await p.browser.delete(p.at(`/loans/${loan.id}/entries/${entries[0].id}`))).status,
    ).toBe(204);
    expect(await p.balance(account.id)).toBe('1500.00');
    expect((await p.browser.delete(p.at(`/loans/${loan.id}?version=1`))).status).toBe(204);
    expect(await p.balance(account.id)).toBe('500.00');
  });

  it('never repays more than is owed, even at the same moment', async () => {
    const p = await person();
    const loan = await p.loan();
    const results = await Promise.all([
      p.pay(loan.id, { amount: '600' }),
      p.pay(loan.id, { amount: '600' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect((await p.pay(loan.id, { amount: '400' })).body.data).toMatchObject({
      owed: '0.00',
      repaid: 1,
    });
    expect((await p.pay(loan.id, { amount: '0' })).status).toBe(422);
    expect(fieldsOf(await p.pay(loan.id, { date: day(-11) }))).toEqual(['date']);
  });

  it('borrows more and corrects what is owed', async () => {
    const p = await person();
    const loan = await p.loan();
    expect(
      (await p.pay(loan.id, { kind: 'borrow', amount: '200', date: day(-5) })).body.data.owed,
    ).toBe('1200.00');
    expect((await p.pay(loan.id, { kind: 'correction', amount: '1150' })).body.data).toMatchObject({
      owed: '1150.00',
      repaid: 0,
    });
    expect(fieldsOf(await p.pay(loan.id, { kind: 'correction', amount: '1150' }))).toEqual([
      'amount',
    ]);
    await p.pay(loan.id, { amount: '1150' });
    const borrow = (await p.get(`/loans/${loan.id}/entries`)).find(
      (e: { kind: string }) => e.kind === 'borrow',
    );
    expect(
      (await p.browser.delete(p.at(`/loans/${loan.id}/entries/${borrow.id}`))).body.error.code,
    ).toBe('REPAID_LATER');
  });

  it('divides an amount in another currency between repayment and interest', async () => {
    const p = await person();
    const account = await p.account();
    const loan = await p.loan({ currency: 'USD' });
    await p.pay(loan.id, {
      amount: '20',
      interest: '10',
      accountId: account.id,
      accountAmount: '25',
    });
    const amounts = (await p.get('/transactions'))
      .map((t: { kind: string; amount: string }) => [t.kind, t.amount])
      .sort();
    expect(amounts).toEqual([
      ['capital', '-16.67'],
      ['expense', '-8.33'],
    ]);
    expect(await p.balance(account.id)).toBe('75.00');
    expect(await p.get(`/loans/${loan.id}/entries`)).toHaveLength(1);
  });
});

describe('net worth', () => {
  it('shows each month as it was', async () => {
    const p = await person();
    const months = monthsEnding(today.slice(0, 7), 3) as [string, string, string];
    const [start, bought] = [`${months[0]}-01`, `${months[1]}-01`];
    const account = await p.account({ openingBalance: '1000', openingDate: start });
    const { id } = await p.investment();
    await p.trade(id, { quantity: '10', amount: '400', date: bought, accountId: account.id });
    await p.browser.put(p.at(`/investments/${id}/prices`), { date: today, price: '55' });
    const { history, today: now } = await p.get('/net-worth');
    expect(history).toHaveLength(12);
    expect(history.slice(-4).map((m: { net: string }) => m.net)).toEqual([
      '0.00',
      '1000.00',
      '1000.00',
      '1150.00',
    ]);
    expect(now).toMatchObject({ cash: '600.00', investments: '550.00' });
    expect(lastDay(months[0]) < bought && addMonths(start, 1) === bought).toBe(true);
  });

  it('keeps cards and loans apart from what you own', async () => {
    const p = await person();
    await p.account();
    await p.account({ name: 'Visa', type: 'credit_card', openingBalance: '-30' });
    await p.loan();
    expect(await p.worth()).toMatchObject({
      cash: '100.00',
      cards: '30.00',
      loans: '1000.00',
      owned: '100.00',
      owed: '1030.00',
      net: '-930.00',
    });
  });
});

describe('access', () => {
  it('hides wealth from other people and lets viewers only read', async () => {
    const [owner, other] = [await person(), await person()];
    const [investment, asset, loan] = [
      await owner.investment(),
      await owner.asset(),
      await owner.loan(),
    ];
    const reads = [
      '/investments',
      `/investments/${investment.id}/entries`,
      `/investments/${investment.id}/prices`,
      '/assets',
      `/assets/${asset.id}/valuations`,
      '/loans',
      `/loans/${loan.id}/entries`,
      '/net-worth',
    ];
    const attempts = () => [
      other.browser.post(owner.at('/investments'), { name: 'X', type: 'fund', currency: 'EUR' }),
      other.browser.post(owner.at(`/investments/${investment.id}/entries`), {
        kind: 'buy',
        date: today,
        quantity: '1',
        amount: '1',
      }),
      other.browser.put(owner.at(`/investments/${investment.id}/prices`), {
        date: today,
        price: '1',
      }),
      other.browser.post(owner.at(`/assets/${asset.id}/sale`), { date: today, price: '1' }),
      other.browser.put(owner.at(`/assets/${asset.id}/valuations`), { date: today, value: '1' }),
      other.browser.post(owner.at(`/loans/${loan.id}/entries`), {
        kind: 'payment',
        date: today,
        amount: '1',
      }),
      other.browser.delete(owner.at(`/loans/${loan.id}?version=1`)),
    ];
    for (const path of reads)
      expect((await other.browser.get(owner.at(path))).status, path).toBe(404);
    for (const attempt of attempts()) expect((await attempt).status).toBe(404);
    // Someone else's record or account cannot be reached through your own workspace either.
    expect((await other.trade(investment.id)).status).toBe(404);
    expect((await other.pay(loan.id)).status).toBe(404);
    expect((await other.browser.get(other.at(`/assets/${asset.id}/valuations`))).status).toBe(404);
    const theirs = await owner.account();
    const mine = await other.investment();
    expect(fieldsOf(await other.trade(mine.id, { accountId: theirs.id }))).toEqual(['accountId']);

    await h.db
      .insert(workspaceMemberships)
      .values({ workspaceId: owner.workspaceId, userId: other.userId, role: 'viewer' });
    for (const path of reads)
      expect((await other.browser.get(owner.at(path))).status, path).toBe(200);
    for (const attempt of attempts()) expect((await attempt).status).toBe(403);
  });
});
