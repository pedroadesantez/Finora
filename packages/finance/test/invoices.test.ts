import { describe, expect, it } from 'vitest';
import { invoiceNumber, invoiceState, invoiceTotals, isCashFlow, sum } from '../src';

const line = (quantity: string, unitPrice: string, taxRate = '0') => ({
  quantity,
  unitPrice,
  taxRate,
});

describe('invoices', () => {
  it('works out tax once per rate, on rounded lines', () => {
    const totals = invoiceTotals(
      [line('3', '0.335', '23'), line('1', '10', '6'), line('2', '5', '23.00')],
      'EUR',
    );
    expect(totals).toEqual({
      nets: ['1.01', '10.00', '10.00'],
      taxes: [
        { rate: '6', base: '10.00', amount: '0.60' },
        { rate: '23', base: '11.01', amount: '2.53' },
      ],
      net: '21.01',
      tax: '3.13',
      total: '24.14',
    });
  });
  it('does not pile up rounding over many small lines', () => {
    const totals = invoiceTotals(
      Array.from({ length: 100 }, () => line('1', '0.10', '5')),
      'EUR',
    );
    // Rounding the tax of each line would give 1.00.
    expect(totals).toMatchObject({ net: '10.00', tax: '0.50', total: '10.50' });
  });
  it('takes discounts as negative lines and follows the currency', () => {
    expect(invoiceTotals([line('1', '100', '10'), line('1', '-20', '10')], 'EUR').total).toBe(
      '88.00',
    );
    expect(invoiceTotals([line('1.5', '333', '10')], 'JPY')).toMatchObject({
      net: '500',
      tax: '50',
      total: '550',
    });
  });
  it('always adds up as shown', () => {
    for (let i = 1; i < 300; i++) {
      const { nets, taxes, net, tax, total } = invoiceTotals(
        [line(`${i}.37`, `0.${i}`, '23'), line('1', `${i}.99`, '6.5')],
        'EUR',
      );
      expect(sum(nets).toFixed(2)).toBe(net);
      expect(sum([...nets, ...taxes.map((t) => t.amount)]).toFixed(2)).toBe(total);
      expect(sum([net, tax]).toFixed(2)).toBe(total);
    }
  });
  it('knows where an invoice stands', () => {
    const invoice = { status: 'issued' as const, total: '10', paid: '0', dueDate: '2026-03-10' };
    expect(invoiceState(invoice, '2026-03-10')).toBe('unpaid');
    expect(invoiceState(invoice, '2026-03-11')).toBe('overdue');
    expect(invoiceState({ ...invoice, paid: '9.99' }, '2026-03-11')).toBe('overdue');
    expect(invoiceState({ ...invoice, paid: '10.00' }, '2026-03-11')).toBe('paid');
    expect(invoiceState({ ...invoice, status: 'void' }, '2026-03-11')).toBe('void');
    expect(invoiceNumber('INV-', 42)).toBe('INV-0042');
  });
  it('keeps the owner’s own money out of cash flow', () => {
    expect((['contribution', 'withdrawal', 'income'] as const).map(isCashFlow)).toEqual([
      false,
      false,
      true,
    ]);
  });
});
