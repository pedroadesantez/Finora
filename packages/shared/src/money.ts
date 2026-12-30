import { z } from 'zod';
import { currencySchema } from './schemas';

/** Every type belongs to a class: what you have (asset) or what you owe (liability). Seeded in account_types. */
export const ACCOUNT_TYPES = [
  { code: 'checking', name: 'Checking account', class: 'asset' },
  { code: 'savings', name: 'Savings account', class: 'asset' },
  { code: 'cash', name: 'Cash', class: 'asset' },
  { code: 'e_wallet', name: 'Digital wallet', class: 'asset' },
  { code: 'credit_card', name: 'Credit card', class: 'liability' },
] as const;
export type AccountTypeCode = (typeof ACCOUNT_TYPES)[number]['code'];
const typeCodes = ACCOUNT_TYPES.map((type) => type.code) as [AccountTypeCode, ...AccountTypeCode[]];
export const accountType = (code: AccountTypeCode) => ACCOUNT_TYPES.find((t) => t.code === code)!;

/** `capital` is money put into or taken out of an investment, an asset or a loan. */
export const ENTRY_KINDS = [
  'expense',
  'income',
  'refund',
  'transfer',
  'capital',
  'contribution',
  'withdrawal',
] as const;
/** The owner's own money going into or out of a business. Neither income nor an expense. */
export const OWNER_KINDS = ['contribution', 'withdrawal'] as const;
export const ENTRY_SOURCES = ['investment', 'asset', 'loan', 'invoice'] as const;
export const STATUSES = ['posted', 'pending'] as const;
export const CATEGORY_KINDS = ['expense', 'income'] as const;
/** What spending in a category is for: an essential, an extra, or the person's future. */
export const PURPOSES = ['need', 'want', 'future'] as const;

/** Starting categories for a new workspace. People can rename, archive or delete them. */
export const DEFAULT_CATEGORIES = {
  expense: [
    'Housing',
    'Groceries',
    'Eating out',
    'Transport',
    'Utilities',
    'Health',
    'Shopping',
    'Entertainment',
    'Education',
    'Travel',
    'Fees and taxes',
  ],
  income: ['Salary', 'Self-employment', 'Interest', 'Gifts'],
} as const;

/** A first guess for the categories above. People change it for themselves. */
export const DEFAULT_PURPOSES: Record<string, (typeof PURPOSES)[number]> = {
  Housing: 'need',
  Groceries: 'need',
  Transport: 'need',
  Utilities: 'need',
  Health: 'need',
  Education: 'need',
  'Fees and taxes': 'need',
  'Eating out': 'want',
  Shopping: 'want',
  Entertainment: 'want',
  Travel: 'want',
};

/** The same for a new business. */
export const BUSINESS_CATEGORIES = {
  expense: [
    'Goods and materials',
    'Rent and utilities',
    'Salaries',
    'Services',
    'Software',
    'Equipment',
    'Marketing',
    'Travel',
    'Insurance',
    'Bank fees',
    'Taxes',
  ],
  income: ['Sales', 'Services', 'Interest', 'Other income'],
} as const;

export const nameSchema = (max = 80) =>
  z.string().trim().min(1, 'Enter a name').max(max, `Use at most ${max} characters`);
export const optionalText = (max: number) =>
  z.string().trim().max(max, `Use at most ${max} characters`).nullable();
/** Decimal text, never a JSON number: numbers would pass through floating point. */
const decimal = z
  .string({ error: 'Enter an amount' })
  .regex(/^-?\d{1,13}(\.\d{1,4})?$/, 'Enter a valid amount');
/** For values that can drop to nothing. */
export const valueSchema = decimal.refine((value) => !value.startsWith('-'), 'Enter zero or more');
export const positiveAmountSchema = decimal.refine(
  (value) => !value.startsWith('-') && /[1-9]/.test(value),
  'Enter an amount above zero',
);
export const dateSchema = z.iso
  .date('Choose a date')
  .refine((value) => value >= '1970-01-01' && value <= '2100-12-31', 'Choose a date after 1969');
export const monthSchema = z
  .string()
  .regex(/^(19[7-9]\d|20\d\d)-(0[1-9]|1[0-2])$/, 'Choose a month');
export const versionSchema = z.number().int().positive();

export const createAccountSchema = z.object({
  name: nameSchema(),
  type: z.enum(typeCodes),
  currency: currencySchema,
  institution: optionalText(80).default(null),
  /** Signed: money owed on a credit card is negative. */
  openingBalance: decimal,
  openingDate: dateSchema,
});
/** Type class and currency are fixed, because recorded amounts depend on them. */
export const updateAccountSchema = createAccountSchema
  .pick({ name: true, institution: true, openingBalance: true, openingDate: true })
  .extend({ archived: z.boolean() })
  .partial()
  .extend({ version: versionSchema });
export const accountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.enum(typeCodes),
  class: z.enum(['asset', 'liability']),
  currency: z.string(),
  institution: z.string().nullable(),
  openingBalance: z.string(),
  openingDate: z.string(),
  archived: z.boolean(),
  /** Opening balance plus posted entries. */
  balance: z.string(),
  /** Net effect of pending entries, not part of balance. */
  pending: z.string(),
  entryCount: z.number(),
  version: z.number(),
});

export const createCategorySchema = z.object({
  name: nameSchema(60),
  kind: z.enum(CATEGORY_KINDS),
  /** Only for expenses. */
  purpose: z.enum(PURPOSES).nullable().default(null),
});
export const updateCategorySchema = z
  .object({
    name: nameSchema(60),
    archived: z.boolean(),
    purpose: z.enum(PURPOSES).nullable(),
  })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field');
export const categorySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: z.enum(CATEGORY_KINDS),
  purpose: z.enum(PURPOSES).nullable(),
  archived: z.boolean(),
  entryCount: z.number(),
});

const entryFields = {
  date: dateSchema,
  status: z.enum(STATUSES).default('posted'),
  description: nameSchema(140),
  notes: optionalText(1000).default(null),
};
export const createTransactionSchema = z.object({
  ...entryFields,
  /** Contributions and withdrawals exist only in a business. */
  kind: z.enum(['expense', 'income', 'refund', ...OWNER_KINDS]),
  accountId: z.uuid('Choose an account'),
  categoryId: z.uuid('Choose a category').nullable().default(null),
  /** Who was paid, or who paid. */
  party: optionalText(80)
    .default(null)
    .transform((v) => v || null),
  /** Always positive; the kind decides the direction. */
  amount: positiveAmountSchema,
});
export const updateTransactionSchema = createTransactionSchema.extend({ version: versionSchema });

export const createTransferSchema = z.object({
  ...entryFields,
  fromAccountId: z.uuid('Choose an account'),
  toAccountId: z.uuid('Choose an account'),
  /** What leaves the first account, in its currency. */
  amount: positiveAmountSchema,
  /** What arrives, in the second account's currency. Needed only when the currencies differ. */
  receivedAmount: positiveAmountSchema.nullable().default(null),
});
export const updateTransferSchema = createTransferSchema.extend({ version: versionSchema });
export const versionQuerySchema = z.object({ version: z.coerce.number().int().positive() });

export const transactionSchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  accountName: z.string(),
  accountArchived: z.boolean(),
  categoryId: z.uuid().nullable(),
  categoryName: z.string().nullable(),
  transferId: z.uuid().nullable(),
  /** The other account of a transfer. */
  counterpartName: z.string().nullable(),
  /** The investment, asset or loan this entry belongs to. It can only be changed there. */
  source: z.object({ type: z.enum(ENTRY_SOURCES), id: z.uuid() }).nullable(),
  kind: z.enum(ENTRY_KINDS),
  status: z.enum(STATUSES),
  date: z.string(),
  /** Signed effect on the account, in the account's currency. */
  amount: z.string(),
  currency: z.string(),
  description: z.string(),
  party: z.string().nullable(),
  notes: z.string().nullable(),
  version: z.number(),
});
/** Someone paid or received from before, with the category of the last time. */
export const partySchema = z.object({
  name: z.string(),
  income: z.boolean(),
  categoryId: z.uuid().nullable(),
});
export const transferSchema = z.object({
  id: z.uuid(),
  fromAccountId: z.uuid(),
  toAccountId: z.uuid(),
  amount: z.string(),
  receivedAmount: z.string(),
  status: z.enum(STATUSES),
  date: z.string(),
  description: z.string(),
  notes: z.string().nullable(),
  version: z.number(),
});

export const listTransactionsSchema = z
  .object({
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
    accountId: z.uuid().optional(),
    /** `none` finds entries without a category. */
    categoryId: z.union([z.uuid(), z.literal('none')]).optional(),
    kind: z.enum(ENTRY_KINDS).optional(),
    status: z.enum(STATUSES).optional(),
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    search: z.string().trim().max(100).optional(),
    sort: z.enum(['date', 'amount']).default('date'),
    order: z.enum(['asc', 'desc']).default('desc'),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    path: ['to'],
    message: 'The end date is before the start date',
  });
export const pageMetaSchema = z.object({
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});

export const exchangeRateInputSchema = z
  .object({
    fromCurrency: currencySchema,
    toCurrency: currencySchema,
    rate: z
      .string()
      .regex(/^\d{1,9}(\.\d{1,10})?$/, 'Enter a valid rate')
      .refine((value) => /[1-9]/.test(value), 'Enter a rate above zero'),
    date: dateSchema,
  })
  .refine((v) => v.fromCurrency !== v.toCurrency, {
    path: ['toCurrency'],
    message: 'Choose two different currencies',
  });
export const exchangeRateSchema = z.object({
  id: z.uuid(),
  fromCurrency: z.string(),
  toCurrency: z.string(),
  rate: z.string(),
  date: z.string(),
});

const monthFlow = z.object({
  month: z.string(),
  income: z.string(),
  expenses: z.string(),
  net: z.string(),
});
export const dashboardSchema = z.object({
  currency: z.string(),
  month: z.string(),
  /** Balances are as of today, whichever month is shown. */
  balances: z.object({ held: z.string(), owed: z.string() }),
  flow: monthFlow,
  trend: z.array(monthFlow),
  spending: z.array(
    z.object({ categoryId: z.uuid().nullable(), name: z.string().nullable(), amount: z.string() }),
  ),
  pendingCount: z.number(),
  /** Currencies left out of a total because no exchange rate covers them. */
  missingRates: z.array(z.string()),
});

export type Account = z.infer<typeof accountSchema>;
export type Category = z.infer<typeof categorySchema>;
export type Transaction = z.infer<typeof transactionSchema>;
export type Party = z.infer<typeof partySchema>;
export type Transfer = z.infer<typeof transferSchema>;
export type ExchangeRate = z.infer<typeof exchangeRateSchema>;
export type Dashboard = z.infer<typeof dashboardSchema>;
export type PageMeta = z.infer<typeof pageMetaSchema>;
