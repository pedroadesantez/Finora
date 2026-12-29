import { z } from 'zod';
import { periodSchema } from './business';

export const REPORT_KINDS = ['income', 'cash-flow', 'net-worth', 'tax'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
/** Longest period of a report, in years. */
export const MAX_REPORT_YEARS = 10;

export const reportQuerySchema = periodSchema.refine(
  (v) => Number(v.to.slice(0, 4)) - Number(v.from.slice(0, 4)) < MAX_REPORT_YEARS,
  { path: ['to'], message: `Choose at most ${MAX_REPORT_YEARS} calendar years` },
);

/** Every report has this form, so the page and the files show the same figures. */
export const reportSchema = z.object({
  kind: z.enum(REPORT_KINDS),
  currency: z.string(),
  from: z.string(),
  /** The last day that counts: the end of the period, or today when that comes first. */
  to: z.string(),
  /** The earlier period that figures are compared with, if any. */
  compared: z.object({ from: z.string(), to: z.string() }).nullable(),
  headline: z.object({ label: z.string(), amount: z.string() }),
  chart: z
    .object({
      type: z.enum(['flow', 'line']),
      points: z.array(
        z.object({
          /** YYYY-MM or YYYY. */
          month: z.string(),
          income: z.string().optional(),
          expenses: z.string().optional(),
          owned: z.string().optional(),
          owed: z.string().optional(),
          net: z.string(),
        }),
      ),
    })
    .nullable(),
  sections: z.array(
    z.object({
      title: z.string(),
      note: z.string().nullable(),
      columns: z.array(
        z.object({
          name: z.string(),
          /** money is in the currency of the report; a point is YYYY-MM or YYYY. */
          type: z.enum(['text', 'date', 'point', 'percent', 'money']),
        }),
      ),
      rows: z.array(z.object({ cells: z.array(z.string().nullable()), total: z.boolean() })),
    }),
  ),
  missingRates: z.array(z.string()),
});
export type Report = z.infer<typeof reportSchema>;
export type ReportSection = Report['sections'][number];
