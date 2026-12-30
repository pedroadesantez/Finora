import { z } from 'zod';
import { CATEGORY_KINDS, monthSchema, nameSchema } from './money';

/* Rules that choose a category */
export const MAX_RULES = 500;
export const categoryRuleInputSchema = z.object({
  match: nameSchema(80).min(2, 'Enter at least 2 characters'),
  categoryId: z.uuid('Choose a category'),
});
export const categoryRuleSchema = z.object({
  id: z.uuid(),
  match: z.string(),
  kind: z.enum(CATEGORY_KINDS),
  categoryId: z.uuid(),
  categoryName: z.string(),
  categoryArchived: z.boolean(),
});
export const ruleSuggestionSchema = z.object({
  match: z.string(),
  kind: z.enum(CATEGORY_KINDS),
  categoryId: z.uuid(),
  categoryName: z.string(),
  uses: z.number(),
});
/** An entry without a category that a rule applies to. */
export const ruleMatchSchema = z.object({
  id: z.uuid(),
  date: z.string(),
  description: z.string(),
  accountName: z.string(),
  amount: z.string(),
  currency: z.string(),
  categoryId: z.uuid(),
  categoryName: z.string(),
});
export const MAX_RULE_MATCHES = 200;
export const applyRulesSchema = z.object({
  /** Entries with the category the person saw, so nothing else is changed. */
  entries: z
    .array(z.object({ id: z.uuid(), categoryId: z.uuid() }))
    .min(1)
    .max(MAX_RULE_MATCHES),
});
export const appliedRulesSchema = z.object({ changed: z.number() });

/* Insights */
export const INSIGHT_TYPES = [
  /** Spending this month so far, against the same days of last month. */
  'pace',
  /** What was left of last month's income: `amount` of `compare`. */
  'saved',
  /** The category that rose or fell most from the month before last to last month. */
  'category_up',
  'category_down',
  /** Subscriptions per month and, in `compare`, per year. */
  'subscriptions',
] as const;
export const UNUSUAL_TYPES = ['spending_high', 'large_expense', 'possible_duplicate'] as const;
export const insightsSchema = z.object({
  currency: z.string(),
  insights: z.array(
    z.object({
      type: z.enum(INSIGHT_TYPES),
      name: z.string().nullable(),
      amount: z.string(),
      compare: z.string(),
    }),
  ),
  /** Amounts in the main currency. `usual` is missing for a possible duplicate. */
  unusual: z.array(
    z.object({
      type: z.enum(UNUSUAL_TYPES),
      /** The category or, for one entry, its description. */
      name: z.string(),
      transactionId: z.uuid().nullable(),
      categoryId: z.uuid().nullable(),
      date: z.string().nullable(),
      amount: z.string(),
      usual: z.string().nullable(),
    }),
  ),
  /** Not enough full months yet to say what is usual. */
  learning: z.boolean(),
  missingRates: z.array(z.string()),
});

/* How a month's money was used */
export const VERDICTS = [
  'empty',
  'no_income',
  'overspent',
  'extras_high',
  'little_left',
  'steady',
  'investing',
  'wise',
] as const;
export const SUGGESTION_TYPES = [
  'record_income',
  'sort',
  'close_gap',
  'cut_extras',
  'trim',
  'check_essentials',
  'save_first',
  'cushion',
  'invest',
] as const;
const people = z.array(z.object({ name: z.string(), amount: z.string() }));
export const habitsQuerySchema = z.object({ month: monthSchema.optional() });
export const habitsSchema = z.object({
  currency: z.string(),
  month: z.string(),
  /** False while the month is still running. */
  finished: z.boolean(),
  verdict: z.enum(VERDICTS),
  income: z.string(),
  spent: z.string(),
  needs: z.string(),
  wants: z.string(),
  /** Spending in categories without a purpose, or without a category. */
  unsorted: z.string(),
  /** Investments, loans paid off and spending for the future. */
  forward: z.string(),
  /** Income minus spending. */
  kept: z.string(),
  suggestions: z.array(
    z.object({
      type: z.enum(SUGGESTION_TYPES),
      name: z.string().nullable(),
      amount: z.string(),
      compare: z.string().nullable(),
    }),
  ),
  paidTo: people,
  receivedFrom: people,
  missingRates: z.array(z.string()),
});

/* Forecast */
export const FORECAST_DAYS = [30, 60, 90] as const;
export const forecastQuerySchema = z.object({
  days: z.coerce
    .number()
    .refine((n) => (FORECAST_DAYS as readonly number[]).includes(n), 'Choose 30, 60 or 90')
    .default(30),
});
export const forecastSchema = z.object({
  currency: z.string(),
  /** In all accounts together today, with cards as negative. */
  start: z.string(),
  end: z.string(),
  lowest: z.object({ date: z.string(), balance: z.string() }),
  points: z.array(z.object({ date: z.string(), balance: z.string() })),
  /** What the forecast counts on, by date. Amounts are signed, in the main currency. */
  items: z.array(
    z.object({
      kind: z.enum(['bill', 'invoice', 'purchase', 'pending', 'income']),
      name: z.string(),
      date: z.string(),
      amount: z.string(),
    }),
  ),
  /** Estimated everyday spending per day. Null while there is too little history. */
  dailySpending: z.string().nullable(),
  /** Overdue customer invoices, which are not counted on. */
  leftOut: z.string(),
  missingRates: z.array(z.string()),
});
export type CategoryRule = z.infer<typeof categoryRuleSchema>;
export type RuleSuggestion = z.infer<typeof ruleSuggestionSchema>;
export type RuleMatch = z.infer<typeof ruleMatchSchema>;
export type Insights = z.infer<typeof insightsSchema>;
export type Habits = z.infer<typeof habitsSchema>;
export type Forecast = z.infer<typeof forecastSchema>;
