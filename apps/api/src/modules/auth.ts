import {
  accountContextSchema,
  emailOnlySchema,
  resetPasswordSchema,
  signInSchema,
  signUpSchema,
  tokenOnlySchema,
} from '@finora/shared';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Queryable } from '../db/client';
import {
  authTokens,
  sessions,
  userSettings,
  users,
  workspaceMemberships,
  workspaces,
} from '../db/schema';
import { audit } from '../lib/audit';
import { hashPassword, newToken, sha256, verifyPassword } from '../lib/crypto';
import { AppError } from '../lib/errors';
import { accepted, noContent, ok } from '../lib/http';
import { clear, consume, type Limit } from '../lib/throttle';
import { clearSessionCookie, currentUser, requireAuth, startSession } from '../plugins/auth';
import { addDefaultCategories } from './categories';
import { getAccountContext } from './account-context';
import { codeLimits, countCode, recoveryCodesLeft, recoveryCodeUsed, useCode } from './two-step';

type Purpose = 'verify_email' | 'reset_password';
const LIFETIME: Record<Purpose, number> = {
  verify_email: 24 * 3_600_000,
  reset_password: 3_600_000,
};
const badLink = () =>
  new AppError(
    400,
    'INVALID_TOKEN',
    'This link has expired or was already used. Request a new one.',
  );

const wrongCredentials = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'The email or password is incorrect.');

/** So that someone whose account was taken over finds out. */
export const passwordChanged = (to: string, origin: string) => ({
  to,
  subject: 'Your Finora password was changed',
  text:
    'The password of your Finora account was just changed, and other devices were signed out.\n\n' +
    `If this was not you, choose a new password right away: ${origin}/forgot-password`,
});

async function issueToken(db: Queryable, userId: string, purpose: Purpose) {
  const token = newToken();
  await db.insert(authTokens).values({
    userId,
    purpose,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + LIFETIME[purpose]),
  });
  return token;
}

/** Marks the token used in the same statement that checks it, so it can only work once. */
async function redeemToken(db: Queryable, token: string, purpose: Purpose) {
  const [row] = await db
    .update(authTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(authTokens.tokenHash, sha256(token)),
        eq(authTokens.purpose, purpose),
        isNull(authTokens.usedAt),
        gt(authTokens.expiresAt, new Date()),
      ),
    )
    .returning({ userId: authTokens.userId });
  if (!row) throw badLink();
  return row.userId;
}

const retireTokens = (db: Queryable, userId: string) =>
  db
    .update(authTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(authTokens.userId, userId), isNull(authTokens.usedAt)));

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config } = app;
  const strict = { rateLimit: { max: 20, timeWindow: '1 minute' } };
  const deliver = (to: string, subject: string, text: string) => app.deliver({ to, subject, text });
  // Tokens travel in the URL fragment, which browsers never send to servers or in Referer headers.
  const link = (path: string, token: string) => `${config.APP_ORIGIN}${path}#token=${token}`;

  const sendVerification = async (user: { id: string; email: string }) => {
    const token = await issueToken(db, user.id, 'verify_email');
    deliver(
      user.email,
      'Confirm your email for Finora',
      `Confirm your email address to start using Finora:\n\n${link('/verify-email', token)}\n\n` +
        'The link works once and expires in 24 hours. If you did not create this account, ignore this email.',
    );
  };
  const sendReset = async (user: { id: string; email: string }) => {
    const token = await issueToken(db, user.id, 'reset_password');
    deliver(
      user.email,
      'Reset your Finora password',
      `Choose a new password:\n\n${link('/reset-password', token)}\n\n` +
        'The link works once and expires in 1 hour. If you did not ask for this, ignore this email.',
    );
  };
  const findUser = async (email: string) => {
    const [user] = await db
      .select()
      .from(users)
      .where(and(eq(users.email, email), isNull(users.deletedAt)));
    return user;
  };
  const emailLimit = (email: string): Limit[] => [{ key: `email:${email}`, max: 5, minutes: 60 }];

  app.post(
    '/sign-up',
    {
      config: strict,
      schema: {
        tags: ['auth'],
        summary: 'Create an account',
        body: signUpSchema,
        response: accepted,
      },
    },
    async (request, reply) => {
      const { email, password, displayName, baseCurrency, timezone } = request.body;
      await consume(db, emailLimit(email));
      const passwordHash = await hashPassword(password);
      const done = { data: { message: 'Check your email to finish signing up.' } };
      // The same answer as for everyone, so that nobody can find out which addresses are allowed.
      if (config.SIGN_UP_EMAILS.length > 0 && !config.SIGN_UP_EMAILS.includes(email)) {
        request.log.warn('Sign-up refused: the address is not in SIGN_UP_EMAILS');
        return reply.code(202).send(done);
      }
      const created = await db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({ email, passwordHash, displayName })
          .onConflictDoNothing({ target: users.email })
          .returning({ id: users.id, email: users.email });
        if (!user) return undefined;
        await tx.insert(userSettings).values({ userId: user.id, timezone });
        const [workspace] = await tx
          .insert(workspaces)
          .values({ name: 'Personal', kind: 'personal', baseCurrency, createdBy: user.id })
          .returning({ id: workspaces.id });
        await tx
          .insert(workspaceMemberships)
          .values({ workspaceId: workspace!.id, userId: user.id, role: 'owner' });
        await addDefaultCategories(tx, workspace!.id);
        await audit(tx, request, {
          userId: user.id,
          workspaceId: workspace!.id,
          action: 'user.signed_up',
          entityType: 'user',
          entityId: user.id,
        });
        return user;
      });
      if (created) {
        await sendVerification(created);
      } else {
        // Same answer either way; only the mailbox owner learns that an account exists.
        const existing = await findUser(email);
        if (existing?.emailVerifiedAt) {
          deliver(
            email,
            'You already have a Finora account',
            `Someone tried to sign up with this email. If it was you, sign in at ${config.APP_ORIGIN}/sign-in ` +
              `or reset your password at ${config.APP_ORIGIN}/forgot-password.`,
          );
        } else if (existing) {
          await sendVerification(existing);
        }
      }
      return reply.code(202).send(done);
    },
  );

  app.post(
    '/verify-email',
    {
      config: strict,
      schema: {
        tags: ['auth'],
        summary: 'Confirm an email address',
        body: tokenOnlySchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      await db.transaction(async (tx) => {
        const userId = await redeemToken(tx, request.body.token, 'verify_email');
        await tx
          .update(users)
          .set({ emailVerifiedAt: new Date() })
          .where(and(eq(users.id, userId), isNull(users.emailVerifiedAt)));
        await audit(tx, request, {
          userId,
          action: 'user.email_verified',
          entityType: 'user',
          entityId: userId,
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/resend-verification',
    {
      config: strict,
      schema: {
        tags: ['auth'],
        summary: 'Send another confirmation email',
        body: emailOnlySchema,
        response: accepted,
      },
    },
    async (request, reply) => {
      await consume(db, emailLimit(request.body.email));
      // The answer does not wait, or its timing would tell whether the account exists.
      app.inBackground('confirmation email', async () => {
        const user = await findUser(request.body.email);
        if (user && !user.emailVerifiedAt) await sendVerification(user);
      });
      return reply
        .code(202)
        .send({ data: { message: 'If that account needs confirming, an email is on its way.' } });
    },
  );

  app.post(
    '/sign-in',
    {
      config: strict,
      schema: {
        tags: ['auth'],
        summary: 'Start a session',
        body: signInSchema,
        response: ok(accountContextSchema),
      },
    },
    async (request, reply) => {
      const { email, password, code } = request.body;
      // The per-address limit is lower, so one attacker cannot easily lock the real owner out.
      const limits: Limit[] = [
        { key: `sign-in:${email}:${request.ip}`, max: 10, minutes: 15 },
        { key: `sign-in:${email}`, max: 50, minutes: 15 },
      ];
      await consume(db, limits);
      const user = await findUser(email);
      if (!(await verifyPassword(user?.passwordHash, password)) || !user) {
        throw wrongCredentials();
      }
      await clear(db, limits);
      if (!user.emailVerifiedAt) {
        throw new AppError(
          403,
          'EMAIL_NOT_VERIFIED',
          'Confirm your email address before signing in.',
        );
      }
      await countCode(db, user.id, code);
      const factor = await db.transaction(async (tx) => {
        // The password may have been changed while it was being checked.
        const [current] = await tx
          .select({ hash: users.passwordHash })
          .from(users)
          .where(and(eq(users.id, user.id), isNull(users.deletedAt)))
          .for('share');
        if (current?.hash !== user.passwordHash) throw wrongCredentials();
        const factor = await useCode(app, tx, user.id, code);
        const sessionId = await startSession(tx, request, reply, user.id);
        await audit(tx, request, {
          userId: user.id,
          action: 'session.started',
          entityType: 'session',
          entityId: sessionId,
          metadata: { secondStep: factor ?? 'none' },
        });
        return factor;
      });
      if (factor) await clear(db, codeLimits(user.id));
      if (factor === 'recovery') {
        app.deliver(recoveryCodeUsed(user.email, await recoveryCodesLeft(db, user.id)));
      }
      return { data: await getAccountContext(db, user.id) };
    },
  );

  app.post(
    '/sign-out',
    {
      preParsing: requireAuth,
      schema: { tags: ['auth'], summary: 'End this session', response: noContent },
    },
    async (request, reply) => {
      await db.delete(sessions).where(eq(sessions.id, currentUser(request).sessionId));
      clearSessionCookie(request, reply);
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/session',
    {
      preParsing: requireAuth,
      schema: { tags: ['auth'], summary: 'Who is signed in', response: ok(accountContextSchema) },
    },
    async (request) => ({ data: await getAccountContext(db, currentUser(request).userId) }),
  );

  app.post(
    '/forgot-password',
    {
      config: strict,
      schema: {
        tags: ['auth'],
        summary: 'Send a password reset email',
        body: emailOnlySchema,
        response: accepted,
      },
    },
    async (request, reply) => {
      await consume(db, emailLimit(request.body.email));
      app.inBackground('password reset email', async () => {
        const user = await findUser(request.body.email);
        if (user) await sendReset(user);
      });
      return reply
        .code(202)
        .send({ data: { message: 'If that account exists, a reset email is on its way.' } });
    },
  );

  app.post(
    '/reset-password',
    {
      config: strict,
      schema: {
        tags: ['auth'],
        summary: 'Set a new password',
        body: resetPasswordSchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const passwordHash = await hashPassword(request.body.password);
      const { userId, email } = await db.transaction(async (tx) => {
        const userId = await redeemToken(tx, request.body.token, 'reset_password');
        // Opening the link also proves that the person controls the mailbox.
        const [user] = await tx
          .select({ email: users.email, verified: users.emailVerifiedAt })
          .from(users)
          .where(eq(users.id, userId));
        await tx
          .update(users)
          .set({ passwordHash, emailVerifiedAt: user?.verified ?? new Date() })
          .where(eq(users.id, userId));
        await retireTokens(tx, userId);
        await tx.delete(sessions).where(eq(sessions.userId, userId));
        await audit(tx, request, {
          userId,
          action: 'user.password_reset',
          entityType: 'user',
          entityId: userId,
        });
        return { userId, email: user!.email };
      });
      // Someone who only knew the old password may have used up the attempts.
      await clear(db, codeLimits(userId));
      app.deliver(passwordChanged(email, config.APP_ORIGIN));
      clearSessionCookie(request, reply);
      return reply.code(204).send(null);
    },
  );
};
