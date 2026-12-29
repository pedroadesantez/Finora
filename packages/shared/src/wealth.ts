import { z } from 'zod';
import {
  dateSchema,
  nameSchema,
  optionalText,
  positiveAmountSchema,
  valueSchema,
  versionSchema,
} from './money';
import { currencySchema } from './schemas';

const enumOf = <T extends { code: string }>(list: readonly T[]) =>
  z.enum(list.map((item) => item.code) as [T['code'], ...T['code'][]]);
const noteSchema = optionalText(140).default(null);
/** The account the money moved through. Null when it moved outside the accounts in Finora. */
const throughAccount = {
  accountId: z.uuid('Choose an account').nullable().default(null),
  /** What left or reached that account, in its currency. Needed only when the currencies differ. */
  accountAmount: positiveAmountSchema.nullable().default(null),
};

/* Investments */
export const INVESTMENT_TYPES = [
  { code: 'stock', name: 'Stock' },
  { code: 'fund', name: 'Fund or ETF' },
  { code: 'bond', name: 'Bond' },
  { code: 'crypto', name: 'Crypto' },
  { code: 'pension', name: 'Pension' },
  { code: 'other', name: 'Other' },
] as const;
export const INVESTMENT_ENTRY_KINDS = ['buy', 'sell', 'dividend', 'split'] as const;
const quantitySchema = z
  .string({ error: 'Enter a number of units' })
  .regex(/^\d{1,12}(\.\d{1,10})?$/, 'Enter a valid number of units')
  .refine((value) => /[1-9]/.test(value), 'Enter more than zero units');
const priceSchema = z
  .string({ error: 'Enter a price' })
  .regex(/^\d{1,11}(\.\d{1,8})?$/, 'Enter a valid price');

export const createInvestmentSchema = z.object({
  name: nameSchema(),
  symbol: optionalText(20).default(null),
  type: enumOf(INVESTMENT_TYPES),
  currency: currencySchema,
  notes: optionalText(1000).default(null),
});
export const updateInvestmentSchema = createInvestmentSchema
  .omit({ currency: true })
  .extend({ symbol: optionalText(20), notes: optionalText(1000) })
  .partial()
  .extend({ version: versionSchema });
export const investmentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  symbol: z.string().nullable(),
  type: enumOf(INVESTMENT_TYPES),
  currency: z.string(),
  notes: z.string().nullable(),
  quantity: z.string(),
  /** Latest price of one unit, entered by hand or taken from the last purchase or sale. */
  price: z.string().nullable(),
  priceDate: z.string().nullable(),
  value: z.string(),
  /** What the units still held cost, fees included. */
  cost: z.string(),
  /** On paper: value minus cost. */
  unrealizedGain: z.string(),
  /** From units already sold. */
  realizedGain: z.string(),
  dividends: z.string(),
  entryCount: z.number(),
  version: z.number(),
});
export const investmentOverviewSchema = z.object({
  items: z.array(investmentSchema),
  currency: z.string(),
  /** In the main currency, all at today's exchange rates. */
  total: z.object({
    value: z.string(),
    cost: z.string(),
    unrealizedGain: z.string(),
    realizedGain: z.string(),
    dividends: z.string(),
  }),
  missingRates: z.array(z.string()),
});
export const createInvestmentEntrySchema = z
  .object({
    kind: z.enum(INVESTMENT_ENTRY_KINDS),
    date: dateSchema,
    quantity: quantitySchema.nullable().default(null),
    /** The total before fees, in the investment's currency. */
    amount: positiveAmountSchema.nullable().default(null),
    /** Fees, and tax withheld from a sale or dividend. */
    fees: valueSchema.default('0'),
    ...throughAccount,
    /** For dividends paid into an account. */
    categoryId: z.uuid('Choose a category').nullable().default(null),
    note: noteSchema,
  })
  .refine((v) => v.kind === 'dividend' || v.quantity, {
    path: ['quantity'],
    message: 'Enter a number of units',
  })
  .refine((v) => v.kind === 'split' || v.amount, { path: ['amount'], message: 'Enter an amount' });
export const investmentEntrySchema = z.object({
  id: z.uuid(),
  kind: z.enum(INVESTMENT_ENTRY_KINDS),
  date: z.string(),
  quantity: z.string().nullable(),
  amount: z.string().nullable(),
  fees: z.string(),
  accountName: z.string().nullable(),
  note: z.string().nullable(),
});
export const setPriceSchema = z.object({ date: dateSchema, price: priceSchema });
export const priceViewSchema = z.object({ id: z.uuid(), date: z.string(), price: z.string() });

/* Assets */
export const ASSET_TYPES = [
  { code: 'property', name: 'Property' },
  { code: 'vehicle', name: 'Vehicle' },
  { code: 'electronics', name: 'Electronics' },
  { code: 'jewelry', name: 'Jewelry' },
  { code: 'collectible', name: 'Collectible' },
  { code: 'other', name: 'Other' },
] as const;
export const createAssetSchema = z.object({
  name: nameSchema(),
  type: enumOf(ASSET_TYPES),
  currency: currencySchema,
  acquiredOn: dateSchema,
  /** What it cost. */
  cost: positiveAmountSchema,
  accountId: throughAccount.accountId,
  /** What was paid from the account. Can be less than the cost, for example with a loan. */
  accountAmount: throughAccount.accountAmount,
  notes: optionalText(1000).default(null),
});
export const updateAssetSchema = createAssetSchema
  .pick({ name: true, type: true })
  .extend({ notes: optionalText(1000) })
  .partial()
  .extend({ version: versionSchema });
export const assetSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: enumOf(ASSET_TYPES),
  currency: z.string(),
  acquiredOn: z.string(),
  cost: z.string(),
  notes: z.string().nullable(),
  /** The latest valuation, or the cost. Zero once sold. */
  value: z.string(),
  valuedOn: z.string().nullable(),
  soldOn: z.string().nullable(),
  salePrice: z.string().nullable(),
  /** Value minus cost while owned; sale price minus cost once sold. */
  gain: z.string(),
  version: z.number(),
});
export const assetOverviewSchema = z.object({
  items: z.array(assetSchema),
  currency: z.string(),
  total: z.string(),
  missingRates: z.array(z.string()),
});
export const setValuationSchema = z.object({ date: dateSchema, value: valueSchema });
export const valuationSchema = z.object({ id: z.uuid(), date: z.string(), value: z.string() });
export const sellAssetSchema = z.object({
  date: dateSchema,
  /** What you received after costs. */
  price: positiveAmountSchema,
  ...throughAccount,
});

/* Loans */
export const LOAN_TYPES = [
  { code: 'mortgage', name: 'Mortgage' },
  { code: 'car', name: 'Car loan' },
  { code: 'student', name: 'Student loan' },
  { code: 'personal', name: 'Personal loan' },
  { code: 'other', name: 'Other debt' },
] as const;
const yearlyRateSchema = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,4})?$/, 'Enter a valid rate')
  .refine((value) => Number(value) <= 100, 'Enter a rate up to 100');
export const createLoanSchema = z.object({
  name: nameSchema(),
  type: enumOf(LOAN_TYPES),
  lender: optionalText(80).default(null),
  currency: currencySchema,
  /** What was owed on startsOn. */
  amount: positiveAmountSchema,
  startsOn: dateSchema,
  yearlyRate: yearlyRateSchema.nullable().default(null),
  monthlyPayment: positiveAmountSchema.nullable().default(null),
  /** Only when the borrowed money was paid into an account that day. */
  ...throughAccount,
  notes: optionalText(1000).default(null),
});
export const updateLoanSchema = createLoanSchema
  .pick({ name: true, type: true })
  .extend({
    lender: optionalText(80),
    yearlyRate: yearlyRateSchema.nullable(),
    monthlyPayment: positiveAmountSchema.nullable(),
    notes: optionalText(1000),
  })
  .partial()
  .extend({ version: versionSchema });
export const loanSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: enumOf(LOAN_TYPES),
  lender: z.string().nullable(),
  currency: z.string(),
  startsOn: z.string(),
  /** What was owed at the start. */
  amount: z.string(),
  owed: z.string(),
  repaid: z.number(),
  interestPaid: z.string(),
  yearlyRate: z.string().nullable(),
  monthlyPayment: z.string().nullable(),
  /** One month of interest on what is owed now, to prefill a payment. */
  nextInterest: z.string().nullable(),
  /** With the fixed payment. Null when unknown or when the payment does not cover the interest. */
  projection: z.object({ months: z.number(), interest: z.string() }).nullable(),
  notes: z.string().nullable(),
  entryCount: z.number(),
  version: z.number(),
});
export const loanOverviewSchema = z.object({
  items: z.array(loanSchema),
  currency: z.string(),
  total: z.string(),
  missingRates: z.array(z.string()),
});
export const LOAN_ENTRY_KINDS = ['payment', 'borrow', 'correction'] as const;
export const createLoanEntrySchema = z.object({
  kind: z.enum(LOAN_ENTRY_KINDS),
  date: dateSchema,
  /** The part repaid, the extra amount borrowed or, for a correction, what is really owed. */
  amount: valueSchema,
  /** Interest and fees of a payment. They are an expense; the repaid part is not. */
  interest: valueSchema.default('0'),
  ...throughAccount,
  categoryId: z.uuid('Choose a category').nullable().default(null),
  note: noteSchema,
});
export const loanEntrySchema = z.object({
  id: z.uuid(),
  kind: z.enum(LOAN_ENTRY_KINDS),
  date: z.string(),
  /** Effect on what is owed. */
  principal: z.string(),
  interest: z.string(),
  accountName: z.string().nullable(),
  note: z.string().nullable(),
});

/* Net worth */
const netWorthFigures = z.object({
  cash: z.string(),
  investments: z.string(),
  assets: z.string(),
  /** Unpaid invoices to customers. Businesses only. */
  receivables: z.string(),
  cards: z.string(),
  loans: z.string(),
  /** Unpaid invoices from suppliers. */
  payables: z.string(),
  owned: z.string(),
  owed: z.string(),
  net: z.string(),
});
export const netWorthSchema = z.object({
  currency: z.string(),
  today: netWorthFigures,
  /** At the end of each month; the last one is today. */
  history: z.array(
    z.object({ month: z.string(), owned: z.string(), owed: z.string(), net: z.string() }),
  ),
  missingRates: z.array(z.string()),
});

export type Investment = z.infer<typeof investmentSchema>;
export type InvestmentOverview = z.infer<typeof investmentOverviewSchema>;
export type InvestmentEntry = z.infer<typeof investmentEntrySchema>;
export type InvestmentPrice = z.infer<typeof priceViewSchema>;
export type Asset = z.infer<typeof assetSchema>;
export type AssetOverview = z.infer<typeof assetOverviewSchema>;
export type Valuation = z.infer<typeof valuationSchema>;
export type Loan = z.infer<typeof loanSchema>;
export type LoanOverview = z.infer<typeof loanOverviewSchema>;
export type LoanEntry = z.infer<typeof loanEntrySchema>;
export type NetWorth = z.infer<typeof netWorthSchema>;
