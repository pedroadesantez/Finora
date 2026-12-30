import {
  codeOnlySchema,
  passwordAndCodeSchema,
  passwordOnlySchema,
  recoveryCodesSchema,
  twoStepSchema,
  twoStepSetupSchema,
} from '@finora/shared';
import { and, eq, isNotNull, isNull, lt, ne, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { randomBytes } from 'node:crypto';
import type { Database, Queryable } from '../db/client';
import { recoveryCodes, sessions, twoStep, users } from '../db/schema';
import { audit } from '../lib/audit';
import { keyedHash, seal, unseal, verifyPassword } from '../lib/crypto';
import { AppError } from '../lib/errors';
import { noContent, ok } from '../lib/http';
import { clear, consume, type Limit } from '../lib/throttle';
import { matchingStep, newSecret, setupLink, toBase32 } from '../lib/totp';
import { currentUser, requireAuth } from '../plugins/auth';

const RECOVERY_CODES = 10;

/** Six digits are few, so guesses are also counted over a whole day. */
export const codeLimits = (userId: string): Limit[] => [
  { key: `two-step:${userId}`, max: 10, minutes: 15 },
  { key: `two-step-day:${userId}`, max: 30, minutes: 24 * 60 },
];

const wrongCode = () =>
  new AppError(400, 'WRONG_CODE', 'This code is wrong or was already used.', {
    code: 'This code is wrong or was already used. Wait for the next one, then try again.',
  });
const codeNeeded = () =>
  new AppError(401, 'TWO_STEP_REQUIRED', 'Enter the code from your authenticator app.', {
    code: 'Enter the code from your authenticator app',
  });
const notOn = () => new AppError(409, 'TWO_STEP_OFF', 'Two-step sign-in is not on.');

export async function hasTwoStep(db: Queryable, userId: string) {
  return (
    (await db.$count(twoStep, and(eq(twoStep.userId, userId), isNotNull(twoStep.confirmedAt)))) > 0
  );
}
export const recoveryCodesLeft = (db: Queryable, userId: string) =>
  db.$count(recoveryCodes, and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));

/** Counts the attempt. Does nothing for someone without two-step sign-in. */
export async function countCode(db: Database, userId: string, code: string | undefined) {
  if (!(await hasTwoStep(db, userId))) return;
  if (!code) throw codeNeeded();
  await consume(db, codeLimits(userId));
}

/**
 * Checks a code of the app or a recovery code, and uses it up in the same statement, so that it
 * works only once. Says which it was, or nothing when two-step sign-in is off. Call countCode first.
 */
export async function useCode(app: FastifyInstance, tx: Queryable, userId: string, code?: string) {
  if (!(await hasTwoStep(tx, userId))) return undefined;
  if (!code) throw codeNeeded();
  const { SECRET_KEY } = app.config;
  const [row] = await tx.select().from(twoStep).where(eq(twoStep.userId, userId));
  const step = matchingStep(unseal(SECRET_KEY, row!.secret, userId), code);
  if (step !== undefined) {
    const used = await tx
      .update(twoStep)
      .set({ lastStep: step })
      .where(
        and(eq(twoStep.userId, userId), or(isNull(twoStep.lastStep), lt(twoStep.lastStep, step))),
      )
      .returning({ userId: twoStep.userId });
    if (used.length) return 'app' as const;
  }
  const spent = await tx
    .update(recoveryCodes)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(recoveryCodes.userId, userId),
        eq(recoveryCodes.codeHash, keyedHash(SECRET_KEY, code)),
        isNull(recoveryCodes.usedAt),
      ),
    )
    .returning({ id: recoveryCodes.id });
  if (spent.length) return 'recovery' as const;
  throw wrongCode();
}

export const recoveryCodeUsed = (to: string, left: number) => ({
  to,
  subject: 'A recovery code was used to sign in to Finora',
  text:
    `Someone signed in to your Finora account with a recovery code. You have ${left} left.\n\n` +
    'If you lost your phone, turn two-step sign-in off and on again in Settings, Security. ' +
    'If this was not you, change your password right away.',
});

/** Asks a signed-in person for their password again. Returns their email. */
export async function confirmPassword(
  db: Database,
  userId: string,
  password: string,
  field = 'password',
) {
  const limits = [{ key: `password:${userId}`, max: 10, minutes: 15 }];
  await consume(db, limits);
  const [user] = await db
    .select({ hash: users.passwordHash, email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  if (!(await verifyPassword(user?.hash, password))) {
    throw new AppError(400, 'WRONG_PASSWORD', 'Your current password is incorrect.', {
      [field]: 'This password is incorrect',
    });
  }
  await clear(db, limits);
  return user!.email;
}

export const twoStepRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config } = app;
  app.addHook('preParsing', requireAuth);
  /** Changes to these settings of one person wait for each other. */
  const lock = (tx: Queryable, userId: string) =>
    tx.select({ email: users.email }).from(users).where(eq(users.id, userId)).for('update');

  /** Replaces all earlier codes. They can be read only now. */
  const newCodes = async (tx: Queryable, userId: string) => {
    const codes = Array.from({ length: RECOVERY_CODES }, () =>
      toBase32(randomBytes(7)).slice(0, 10),
    );
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    await tx
      .insert(recoveryCodes)
      .values(codes.map((code) => ({ userId, codeHash: keyedHash(config.SECRET_KEY, code) })));
    return { recoveryCodes: codes.map((code) => `${code.slice(0, 5)}-${code.slice(5)}`) };
  };

  app.get(
    '/',
    {
      schema: {
        tags: ['users'],
        summary: 'Whether two-step sign-in is on',
        response: ok(twoStepSchema),
      },
    },
    async (request) => {
      const { userId } = currentUser(request);
      const enabled = await hasTwoStep(db, userId);
      return {
        data: { enabled, recoveryCodesLeft: enabled ? await recoveryCodesLeft(db, userId) : 0 },
      };
    },
  );

  app.post(
    '/setup',
    {
      schema: {
        tags: ['users'],
        summary: 'Get a key for an authenticator app. Nothing changes until a code is confirmed',
        body: passwordOnlySchema,
        response: ok(twoStepSetupSchema),
      },
    },
    async (request) => {
      const { userId } = currentUser(request);
      const email = await confirmPassword(db, userId, request.body.password);
      const secret = newSecret();
      await db.transaction(async (tx) => {
        await lock(tx, userId);
        if (await hasTwoStep(tx, userId)) {
          throw new AppError(409, 'TWO_STEP_ON', 'Two-step sign-in is already on.');
        }
        const sealed = seal(config.SECRET_KEY, secret, userId);
        await tx
          .insert(twoStep)
          .values({ userId, secret: sealed })
          .onConflictDoUpdate({
            target: twoStep.userId,
            set: { secret: sealed, createdAt: new Date() },
          });
      });
      return { data: { secret, link: setupLink(secret, email) } };
    },
  );

  app.post(
    '/confirm',
    {
      schema: {
        tags: ['users'],
        summary: 'Turn two-step sign-in on with a first code',
        body: codeOnlySchema,
        response: ok(recoveryCodesSchema),
      },
    },
    async (request) => {
      const { userId, sessionId } = currentUser(request);
      await consume(db, codeLimits(userId));
      const { email, codes } = await db.transaction(async (tx) => {
        const [user] = await lock(tx, userId);
        const [row] = await tx
          .select()
          .from(twoStep)
          .where(and(eq(twoStep.userId, userId), isNull(twoStep.confirmedAt)));
        if (!row) {
          throw new AppError(409, 'TWO_STEP_NOT_STARTED', 'Start again to get a new key.');
        }
        const step = matchingStep(unseal(config.SECRET_KEY, row.secret, userId), request.body.code);
        if (step === undefined) throw wrongCode();
        await tx
          .update(twoStep)
          .set({ confirmedAt: new Date(), lastStep: step })
          .where(eq(twoStep.userId, userId));
        // The others signed in with only a password.
        await tx
          .delete(sessions)
          .where(and(eq(sessions.userId, userId), ne(sessions.id, sessionId)));
        await audit(tx, request, {
          userId,
          action: 'user.two_step_enabled',
          entityType: 'user',
          entityId: userId,
        });
        return { email: user!.email, codes: await newCodes(tx, userId) };
      });
      await clear(db, codeLimits(userId));
      app.deliver({
        to: email,
        subject: 'Two-step sign-in is on for Finora',
        text:
          'Signing in to your Finora account now also needs a code from your authenticator app. ' +
          'Keep your recovery codes somewhere safe, in case you lose your phone.\n\n' +
          `If this was not you, choose a new password right away: ${config.APP_ORIGIN}/forgot-password`,
      });
      return { data: codes };
    },
  );

  app.post(
    '/recovery-codes',
    {
      schema: {
        tags: ['users'],
        summary: 'Replace your recovery codes',
        body: passwordAndCodeSchema,
        response: ok(recoveryCodesSchema),
      },
    },
    async (request) => {
      const { userId } = currentUser(request);
      const { password, code } = request.body;
      await confirmPassword(db, userId, password);
      await countCode(db, userId, code);
      const codes = await db.transaction(async (tx) => {
        await lock(tx, userId);
        if (!(await useCode(app, tx, userId, code))) throw notOn();
        await audit(tx, request, {
          userId,
          action: 'user.recovery_codes_replaced',
          entityType: 'user',
          entityId: userId,
        });
        return newCodes(tx, userId);
      });
      await clear(db, codeLimits(userId));
      return { data: codes };
    },
  );

  app.post(
    '/disable',
    {
      schema: {
        tags: ['users'],
        summary: 'Turn two-step sign-in off',
        body: passwordAndCodeSchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { userId } = currentUser(request);
      const { password, code } = request.body;
      const email = await confirmPassword(db, userId, password);
      await countCode(db, userId, code);
      await db.transaction(async (tx) => {
        await lock(tx, userId);
        if (!(await useCode(app, tx, userId, code))) throw notOn();
        await tx.delete(twoStep).where(eq(twoStep.userId, userId));
        await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
        await audit(tx, request, {
          userId,
          action: 'user.two_step_disabled',
          entityType: 'user',
          entityId: userId,
        });
      });
      await clear(db, codeLimits(userId));
      app.deliver({
        to: email,
        subject: 'Two-step sign-in is off for Finora',
        text:
          'Signing in to your Finora account now needs only your password.\n\n' +
          `If this was not you, choose a new password right away: ${config.APP_ORIGIN}/forgot-password`,
      });
      return reply.code(204).send(null);
    },
  );
};
