import { Decimal } from 'decimal.js';
import { compare, plain, sum, toMoney } from './index';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export interface InvoiceLine {
  quantity: string;
  /** Before tax. A negative price is a discount. */
  unitPrice: string;
  /** In percent. */
  taxRate: string;
}
/**
 * Adds up an invoice. Every line is rounded, then tax is worked out once per rate on the sum of its
 * lines, so the printed figures always add up.
 */
export function invoiceTotals(lines: InvoiceLine[], currency: string) {
  const nets = lines.map((line) => toMoney(new D(line.quantity).times(line.unitPrice), currency));
  const rates = [...new Set(lines.map((line) => plain(line.taxRate)))].sort(compare);
  const taxes = rates.map((rate) => {
    const base = sum(nets.filter((_, i) => plain(lines[i]!.taxRate) === rate));
    return {
      rate,
      base: toMoney(base, currency),
      amount: toMoney(new D(base).times(rate).div(100), currency),
    };
  });
  const net = toMoney(sum(nets), currency);
  const tax = toMoney(sum(taxes.map((t) => t.amount)), currency);
  return { nets, taxes, net, tax, total: toMoney(sum([net, tax]), currency) };
}

export const INVOICE_STATES = ['draft', 'unpaid', 'overdue', 'paid', 'void'] as const;
export type InvoiceState = (typeof INVOICE_STATES)[number];
/** An invoice is overdue from the day after its due date. */
export function invoiceState(
  invoice: { status: 'draft' | 'issued' | 'void'; total: string; paid: string; dueDate: string },
  today: string,
): InvoiceState {
  if (invoice.status !== 'issued') return invoice.status;
  if (compare(invoice.paid, invoice.total) >= 0) return 'paid';
  return invoice.dueDate < today ? 'overdue' : 'unpaid';
}

/** INV-0042 */
export const invoiceNumber = (prefix: string, next: number) =>
  `${prefix}${String(next).padStart(4, '0')}`;
