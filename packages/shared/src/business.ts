import { z } from 'zod';
import {
  dateSchema,
  nameSchema,
  optionalText,
  pageMetaSchema,
  positiveAmountSchema,
  versionSchema,
} from './money';
import { countrySchema, currencySchema, emailSchema, workspaceNameSchema } from './schemas';

export const createBusinessSchema = z.object({
  name: workspaceNameSchema,
  baseCurrency: currencySchema,
  country: countrySchema.nullable().default(null),
});

/** Printed on invoices. */
const party = {
  address: optionalText(400).default(null),
  taxId: optionalText(40).default(null),
  email: emailSchema.nullable().default(null),
  phone: optionalText(40).default(null),
};
export const businessProfileInputSchema = z.object({
  legalName: nameSchema(120),
  ...party,
  /** How customers pay, such as an IBAN. */
  paymentDetails: optionalText(400),
  footer: optionalText(400),
  invoicePrefix: z.string().trim().max(12, 'Use at most 12 characters'),
  nextNumber: z
    .number({ error: 'Enter a number' })
    .int('Enter a whole number')
    .min(1, 'Use 1 or more')
    .max(99_999_999, 'This number is too high'),
  paymentDays: z
    .number({ error: 'Enter a number' })
    .int('Enter a whole number')
    .min(0, 'Use 0 or more')
    .max(365, 'Use at most 365'),
  version: versionSchema,
});
export const businessProfileSchema = z.object({
  legalName: z.string(),
  address: z.string().nullable(),
  taxId: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  paymentDetails: z.string().nullable(),
  footer: z.string().nullable(),
  invoicePrefix: z.string(),
  nextNumber: z.number(),
  paymentDays: z.number(),
  version: z.number(),
});

/* Contacts */
const contactFields = z.object({
  name: nameSchema(120),
  isCustomer: z.boolean(),
  isSupplier: z.boolean(),
  ...party,
  notes: optionalText(1000).default(null),
});
const hasRole = { path: ['isCustomer'], message: 'Choose customer, supplier or both' };
export const createContactSchema = contactFields.refine(
  (v) => v.isCustomer || v.isSupplier,
  hasRole,
);
export const updateContactSchema = contactFields
  .extend({ archived: z.boolean(), version: versionSchema })
  .refine((v) => v.isCustomer || v.isSupplier, hasRole);
export const contactSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  isCustomer: z.boolean(),
  isSupplier: z.boolean(),
  address: z.string().nullable(),
  taxId: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  notes: z.string().nullable(),
  archived: z.boolean(),
  invoiceCount: z.number(),
  version: z.number(),
});

/* Invoices */
export const INVOICE_DIRECTIONS = ['sale', 'purchase'] as const;
export const INVOICE_FILTERS = ['draft', 'open', 'overdue', 'paid', 'void'] as const;
const invoiceLineInput = z.object({
  description: nameSchema(200),
  quantity: z
    .string()
    .regex(/^\d{1,7}(\.\d{1,4})?$/, 'Enter a valid quantity')
    .refine((v) => /[1-9]/.test(v), 'Enter more than zero'),
  /** Before tax. Negative for a discount. */
  unitPrice: z.string().regex(/^-?\d{1,11}(\.\d{1,4})?$/, 'Enter a valid price'),
  taxRate: z
    .string()
    .regex(/^\d{1,3}(\.\d{1,3})?$/, 'Enter a valid rate')
    .refine((v) => Number(v) <= 100, 'Enter a rate up to 100'),
});
const invoiceFields = z.object({
  contactId: z.uuid('Choose a contact'),
  currency: currencySchema,
  issueDate: dateSchema,
  dueDate: dateSchema,
  /** The supplier's own number. Your invoices get theirs when they are issued. */
  number: optionalText(40).default(null),
  /** For the income or expense recorded with each payment. */
  categoryId: z.uuid('Choose a category').nullable().default(null),
  notes: optionalText(1000).default(null),
  lines: z
    .array(invoiceLineInput)
    .min(1, 'Add at least one line')
    .max(100, 'Use at most 100 lines'),
});
const dueAfterIssue = { path: ['dueDate'], message: 'The due date is before the invoice date' };
export const createInvoiceSchema = invoiceFields
  .extend({ direction: z.enum(INVOICE_DIRECTIONS) })
  .refine((v) => v.dueDate >= v.issueDate, dueAfterIssue);
export const updateInvoiceSchema = invoiceFields
  .extend({ version: versionSchema })
  .refine((v) => v.dueDate >= v.issueDate, dueAfterIssue);
const partySchema = z.object({
  name: z.string(),
  address: z.string().nullable(),
  taxId: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
});
const invoiceSummary = z.object({
  id: z.uuid(),
  direction: z.enum(INVOICE_DIRECTIONS),
  number: z.string().nullable(),
  contactId: z.uuid(),
  contactName: z.string(),
  state: z.enum(['draft', 'unpaid', 'overdue', 'paid', 'void']),
  issueDate: z.string(),
  dueDate: z.string(),
  currency: z.string(),
  total: z.string(),
  paid: z.string(),
  /** Still to be paid. Zero for drafts and void invoices. */
  open: z.string(),
  version: z.number(),
});
export const invoicePageSchema = z.object({ data: z.array(invoiceSummary), meta: pageMetaSchema });
export const invoiceSummarySchema = invoiceSummary;
export const invoiceSchema = invoiceSummary.extend({
  categoryId: z.uuid().nullable(),
  notes: z.string().nullable(),
  /** As they were when the invoice was issued. */
  customer: partySchema,
  seller: partySchema.extend({
    paymentDetails: z.string().nullable(),
    footer: z.string().nullable(),
  }),
  lines: z.array(
    z.object({
      description: z.string(),
      quantity: z.string(),
      unitPrice: z.string(),
      taxRate: z.string(),
      net: z.string(),
    }),
  ),
  net: z.string(),
  tax: z.string(),
  taxes: z.array(z.object({ rate: z.string(), base: z.string(), amount: z.string() })),
  payments: z.array(
    z.object({
      id: z.uuid(),
      date: z.string(),
      amount: z.string(),
      accountName: z.string().nullable(),
    }),
  ),
});
export const listInvoicesSchema = z.object({
  direction: z.enum(INVOICE_DIRECTIONS),
  state: z.enum(INVOICE_FILTERS).optional(),
  contactId: z.uuid().optional(),
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export const invoiceVersionSchema = z.object({ version: versionSchema });
export const payInvoiceSchema = z.object({
  date: dateSchema,
  /** In the invoice's currency. */
  amount: positiveAmountSchema,
  accountId: z.uuid('Choose an account').nullable().default(null),
  accountAmount: positiveAmountSchema.nullable().default(null),
});

const side = z.object({
  /** Not paid yet, whatever the period. */
  open: z.string(),
  overdue: z.string(),
  /** Invoiced in the period, before tax. */
  net: z.string(),
  tax: z.string(),
});
export const businessSummarySchema = z.object({
  currency: z.string(),
  from: z.string(),
  to: z.string(),
  sales: side,
  purchases: side,
  /** Tax on sales minus tax on purchases. */
  taxDifference: z.string(),
  missingRates: z.array(z.string()),
});
export const periodSchema = z
  .object({ from: dateSchema, to: dateSchema })
  .refine((v) => v.from <= v.to, {
    path: ['to'],
    message: 'The end date is before the start date',
  });

export type BusinessProfile = z.infer<typeof businessProfileSchema>;
export type Contact = z.infer<typeof contactSchema>;
export type Invoice = z.infer<typeof invoiceSchema>;
export type InvoiceSummary = z.infer<typeof invoiceSummarySchema>;
export type InvoiceDirection = (typeof INVOICE_DIRECTIONS)[number];
export type BusinessSummary = z.infer<typeof businessSummarySchema>;
