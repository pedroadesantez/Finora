import { z } from 'zod';
import { nameSchema, versionSchema } from './money';

/** Largest workbook file. */
export const MAX_WORKBOOK_BYTES = 5 * 1024 * 1024;
/** An Excel file (.xlsx) as base64 text. */
const contentSchema = z
  .base64('This is not a workbook')
  .min(1, 'This is not a workbook')
  .max(Math.ceil(MAX_WORKBOOK_BYTES / 3) * 4, 'This workbook is larger than 5 MB');

export const createWorkbookSchema = z.object({ name: nameSchema(80), content: contentSchema });
export const updateWorkbookSchema = z
  .object({ name: nameSchema(80), content: contentSchema })
  .partial()
  .extend({ version: versionSchema })
  .refine((v) => v.name !== undefined || v.content !== undefined, 'Provide a name or content');
export const workbookSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** In bytes. */
  size: z.number(),
  updatedAt: z.iso.datetime(),
  updatedBy: z.string().nullable(),
  version: z.number(),
});
export const workbookFileSchema = workbookSchema.extend({ content: z.string() });

export const saveVersionSchema = z.object({ name: nameSchema(80) });
export const restoreVersionSchema = z.object({ versionId: z.uuid(), version: versionSchema });
export const workbookVersionSchema = z.object({
  id: z.uuid(),
  /** Null for the ones Finora keeps by itself. */
  name: z.string().nullable(),
  /** When the workbook was last changed before this copy was made. */
  savedAt: z.iso.datetime(),
  savedBy: z.string().nullable(),
  size: z.number(),
});

/* Records that sheets can read */
export const RECORD_TABLES = [
  'accounts',
  'transactions',
  'investments',
  'assets',
  'loans',
  'invoices',
] as const;
export type RecordTableKey = (typeof RECORD_TABLES)[number];
export const recordTablesQuerySchema = z.object({
  tables: z
    .string()
    .transform((text) => [...new Set(text.split(','))])
    .pipe(z.array(z.enum(RECORD_TABLES)).min(1)),
});
export const recordTableSchema = z.object({
  key: z.enum(RECORD_TABLES),
  columns: z.array(z.object({ name: z.string(), type: z.enum(['text', 'date', 'number']) })),
  /** Numbers are decimal text, dates are YYYY-MM-DD. Null is an empty cell. */
  rows: z.array(z.array(z.string().nullable())),
  /** Older rows were left out. */
  truncated: z.boolean(),
});

export type Workbook = z.infer<typeof workbookSchema>;
export type WorkbookFile = z.infer<typeof workbookFileSchema>;
export type WorkbookVersion = z.infer<typeof workbookVersionSchema>;
export type RecordTable = z.infer<typeof recordTableSchema>;
