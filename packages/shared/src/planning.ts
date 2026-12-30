import { z } from 'zod';
import {
  dateSchema,
  monthSchema,
  nameSchema,
  optionalText,
  positiveAmountSchema,
  versionSchema,
} from './money';
import { currencySchema } from './schemas';

/* Budgets */
export const setBudgetSchema = z.object({
  categoryId: z.uuid('Choose a category'),
  /** The amount applies from this month until it is changed. */
  month: monthSchema,
  /** In the main currency. Null ends the budget from this month on. */
  amount: positiveAmountSchema.nullable(),
});
const budgetItem = z.object({
  categoryId: z.uuid(),
  name: z.string(),
  amount: z.string(),
  spent: z.string(),
  remaining: z.string(),
  used: z.number(),
});
export const budgetOverviewSchema = z.object({
  month: z.string(),
  currency: z.string(),
  items: z.array(budgetItem),
  total: budgetItem.omit({ categoryId: true, name: true }),
  /** Spending in categories without a budget. */
  unbudgeted: z.array(
    z.object({ categoryId: z.uuid().nullable(), name: z.string().nullable(), amount: z.string() }),
  ),
  missingRates: z.array(z.string()),
});

/* Savings goals */
export const createGoalSchema = z.object({
  name: nameSchema(),
  target: positiveAmountSchema,
  currency: currencySchema,
  targetDate: dateSchema.nullable().default(null),
});
export const updateGoalSchema = createGoalSchema
  .omit({ currency: true })
  .extend({ targetDate: dateSchema.nullable(), archived: z.boolean() })
  .partial()
  .extend({ version: versionSchema });
export const goalSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  target: z.string(),
  currency: z.string(),
  targetDate: z.string().nullable(),
  archived: z.boolean(),
  saved: z.string(),
  remaining: z.string(),
  progress: z.number(),
  reached: z.boolean(),
  /** What to save each month to arrive in time. */
  monthly: z.string().nullable(),
  version: z.number(),
});
export const createContributionSchema = z.object({
  direction: z.enum(['add', 'take']),
  amount: positiveAmountSchema,
  date: dateSchema,
  note: optionalText(140).default(null),
});
export const contributionSchema = z.object({
  id: z.uuid(),
  /** Signed: money taken back out is negative. */
  amount: z.string(),
  date: z.string(),
  note: z.string().nullable(),
});

/* Bills and subscriptions */
export const BILL_KINDS = ['bill', 'subscription'] as const;
export const REPEAT_UNITS = ['once', 'week', 'month', 'year'] as const;
const billFields = z.object({
  kind: z.enum(BILL_KINDS),
  name: nameSchema(),
  /** The expected amount. The payment records what was really paid. */
  amount: positiveAmountSchema,
  currency: currencySchema,
  accountId: z.uuid('Choose an account').nullable().default(null),
  categoryId: z.uuid('Choose a category').nullable().default(null),
  unit: z.enum(REPEAT_UNITS),
  every: z.number().int().min(1, 'Use 1 or more').max(52, 'Use at most 52').default(1),
  nextDue: dateSchema,
  endsOn: dateSchema.nullable().default(null),
  remindDays: z.number().int().min(0, 'Use 0 or more').max(60, 'Use at most 60').default(3),
  notes: optionalText(1000).default(null),
});
const billRules = <
  T extends z.ZodType<{ nextDue: string; endsOn: string | null; kind: string; unit: string }>,
>(
  schema: T,
) =>
  schema
    .refine((b) => !b.endsOn || b.endsOn >= b.nextDue, {
      path: ['endsOn'],
      message: 'The end date is before the next due date',
    })
    .refine((b) => b.kind !== 'subscription' || b.unit !== 'once', {
      path: ['unit'],
      message: 'A subscription repeats',
    });
export const createBillSchema = billRules(billFields);
export const updateBillSchema = billRules(billFields.extend({ version: versionSchema }));
export const billActiveSchema = z.object({ active: z.boolean(), version: versionSchema });
export const billSchema = z.object({
  id: z.uuid(),
  kind: z.enum(BILL_KINDS),
  name: z.string(),
  amount: z.string(),
  currency: z.string(),
  accountId: z.uuid().nullable(),
  categoryId: z.uuid().nullable(),
  categoryName: z.string().nullable(),
  unit: z.enum(REPEAT_UNITS),
  every: z.number(),
  endsOn: z.string().nullable(),
  remindDays: z.number(),
  notes: z.string().nullable(),
  active: z.boolean(),
  /** The earliest date nobody has paid or skipped. Null when nothing is left. */
  nextDue: z.string().nullable(),
  overdueCount: z.number(),
  version: z.number(),
});
export const billOverviewSchema = z.object({
  items: z.array(billSchema),
  currency: z.string(),
  /** Average per month of active ones, in the main currency. */
  monthlyCost: z.object({ bill: z.string(), subscription: z.string() }),
  missingRates: z.array(z.string()),
});
export const payBillSchema = z.object({
  dueDate: dateSchema,
  accountId: z.uuid('Choose an account'),
  /** What was really paid, in the currency of the account. */
  amount: positiveAmountSchema,
  date: dateSchema,
});
/** For a payment that is already among the transactions, or a date without a payment. */
export const settleBillSchema = z.object({
  dueDate: dateSchema,
  status: z.enum(['paid', 'skipped']),
});
export const billPaymentSchema = z.object({
  id: z.uuid(),
  dueDate: z.string(),
  status: z.enum(['paid', 'skipped']),
  transactionId: z.uuid().nullable(),
  amount: z.string().nullable(),
  currency: z.string().nullable(),
  paidOn: z.string().nullable(),
});

/* Calendar */
export const calendarSchema = z.object({
  month: z.string(),
  currency: z.string(),
  days: z.array(z.object({ date: z.string(), income: z.string(), expenses: z.string() })),
  bills: z.array(
    z.object({
      billId: z.uuid(),
      name: z.string(),
      kind: z.enum(BILL_KINDS),
      date: z.string(),
      amount: z.string(),
      currency: z.string(),
      status: z.enum(['due', 'overdue', 'paid', 'skipped']),
    }),
  ),
  goals: z.array(z.object({ goalId: z.uuid(), name: z.string(), date: z.string() })),
  pending: z.array(
    z.object({
      transactionId: z.uuid(),
      description: z.string(),
      date: z.string(),
      amount: z.string(),
      currency: z.string(),
    }),
  ),
  /** Due dates of unpaid invoices. */
  invoices: z.array(
    z.object({
      invoiceId: z.uuid(),
      direction: z.enum(['sale', 'purchase']),
      name: z.string(),
      date: z.string(),
      amount: z.string(),
      currency: z.string(),
      overdue: z.boolean(),
    }),
  ),
  missingRates: z.array(z.string()),
});

/* Notifications */
export const NOTIFICATION_TYPES = [
  'bill_due',
  'bill_overdue',
  'budget_near',
  'budget_over',
  'goal_reached',
  'invoice_overdue',
  'purchase_due',
  'spending_high',
  'large_expense',
  'possible_duplicate',
  'balance_low',
] as const;
export const notificationSchema = z.object({
  id: z.uuid(),
  type: z.enum(NOTIFICATION_TYPES),
  /** Facts for the message. The app writes the text, in the reader's formats. */
  data: z.object({
    name: z.string(),
    date: z.string().nullable(),
    amount: z.string().nullable(),
    currency: z.string().nullable(),
  }),
  read: z.boolean(),
  createdAt: z.iso.datetime(),
});
export const notificationListSchema = z.object({
  items: z.array(notificationSchema),
  unread: z.number(),
});
export const markReadSchema = z.object({
  /** Leave out to mark all of them. */
  ids: z.array(z.uuid()).max(100).optional(),
});

export type BudgetOverview = z.infer<typeof budgetOverviewSchema>;
export type Goal = z.infer<typeof goalSchema>;
export type Contribution = z.infer<typeof contributionSchema>;
export type Bill = z.infer<typeof billSchema>;
export type BillOverview = z.infer<typeof billOverviewSchema>;
export type BillPayment = z.infer<typeof billPaymentSchema>;
export type Calendar = z.infer<typeof calendarSchema>;
export type Notification = z.infer<typeof notificationSchema>;
export type NotificationList = z.infer<typeof notificationListSchema>;
