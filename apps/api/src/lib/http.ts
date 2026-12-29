import { errorSchema, pageMetaSchema } from '@finora/shared';
import { z } from 'zod';

/** Response schemas also act as an allow-list: fields that are not declared are never sent. */
export const ok = <T extends z.ZodType>(data: T) => ({
  200: z.object({ data }),
  '4xx': errorSchema,
});
export const accepted = {
  202: z.object({ data: z.object({ message: z.string() }) }),
  '4xx': errorSchema,
};
export const noContent = { 204: z.null().describe('Done'), '4xx': errorSchema };
export const created = <T extends z.ZodType>(data: T) => ({
  201: z.object({ data }),
  '4xx': errorSchema,
});
export const page = <T extends z.ZodType>(item: T) => ({
  200: z.object({ data: z.array(item), meta: pageMetaSchema }),
  '4xx': errorSchema,
});
export const inWorkspace = z.object({ workspaceId: z.uuid() });
export const itemInWorkspace = inWorkspace.extend({ id: z.uuid() });
