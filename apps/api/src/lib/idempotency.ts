import { and, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Transaction } from '../db/client';
import { idempotencyKeys } from '../db/schema';
import { sha256 } from './crypto';
import { AppError } from './errors';

export const idempotencyHeader = z.looseObject({
  'idempotency-key': z.uuid('Send a unique Idempotency-Key header'),
});

/**
 * Runs `create` once per key and returns the id of what it made. A repeat, even a simultaneous
 * one, waits for the first and gets the same id. A failed attempt rolls back and frees the key.
 */
export async function once(
  tx: Transaction,
  request: FastifyRequest,
  workspaceId: string,
  create: () => Promise<string>,
) {
  const key = request.headers['idempotency-key'] as string;
  const requestHash = sha256(`${request.routeOptions.url}:${JSON.stringify(request.body)}`);
  const mine = and(eq(idempotencyKeys.workspaceId, workspaceId), eq(idempotencyKeys.key, key));
  const inserted = await tx
    .insert(idempotencyKeys)
    .values({ workspaceId, key, requestHash })
    .onConflictDoNothing()
    .returning({ key: idempotencyKeys.key });
  if (inserted.length === 0) {
    const [previous] = await tx.select().from(idempotencyKeys).where(mine);
    if (previous?.requestHash !== requestHash || !previous.resourceId) {
      throw new AppError(
        409,
        'ALREADY_SAVED',
        'This entry was already saved with different details. Close the form and check your records.',
      );
    }
    return previous.resourceId;
  }
  const resourceId = await create();
  await tx.update(idempotencyKeys).set({ resourceId }).where(mine);
  return resourceId;
}
