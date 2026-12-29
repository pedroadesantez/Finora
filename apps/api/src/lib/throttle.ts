import { inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/client';
import { authThrottles } from '../db/schema';
import { sha256 } from './crypto';
import { AppError } from './errors';

export interface Limit {
  key: string;
  max: number;
  minutes: number;
}

/** Counts the attempt first, atomically, so parallel requests cannot slip past the limit. */
export async function consume(db: Database, limits: Limit[]) {
  for (const { key, max, minutes } of limits) {
    const next = sql`now() + make_interval(mins => ${minutes})`;
    const [row] = await db
      .insert(authThrottles)
      .values({ key: sha256(key), resetsAt: next })
      .onConflictDoUpdate({
        target: authThrottles.key,
        set: {
          attempts: sql`case when ${authThrottles.resetsAt} <= now() then 1 else ${authThrottles.attempts} + 1 end`,
          resetsAt: sql`case when ${authThrottles.resetsAt} <= now() then ${next} else ${authThrottles.resetsAt} end`,
        },
      })
      .returning({ attempts: authThrottles.attempts });
    if (row && row.attempts > max) {
      throw new AppError(429, 'RATE_LIMITED', 'Too many attempts. Wait a while, then try again.');
    }
  }
}

export async function clear(db: Database, limits: Limit[]) {
  await db.delete(authThrottles).where(
    inArray(
      authThrottles.key,
      limits.map((limit) => sha256(limit.key)),
    ),
  );
}
