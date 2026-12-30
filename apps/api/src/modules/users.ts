import {
  changePasswordSchema,
  sessionSchema,
  settingsSchema,
  updateProfileSchema,
  updateSettingsSchema,
  userSchema,
  type Settings,
} from '@finora/shared';
import { and, desc, eq, gt, isNull, ne } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authTokens, sessions, userSettings, users } from '../db/schema';
import { audit } from '../lib/audit';
import { hashPassword, verifyPassword } from '../lib/crypto';
import { AppError, notFound } from '../lib/errors';
import { noContent, ok } from '../lib/http';
import { clear, consume } from '../lib/throttle';
import { currentUser, IDLE_LIFETIME, requireAuth } from '../plugins/auth';
import { passwordChanged } from './auth';
import { settingsColumns } from './account-context';

export const userRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);

  app.patch(
    '/me',
    {
      schema: {
        tags: ['users'],
        summary: 'Update your profile',
        body: updateProfileSchema,
        response: ok(userSchema),
      },
    },
    async (request) => {
      const { userId } = currentUser(request);
      const user = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(users)
          .set(request.body)
          .where(eq(users.id, userId))
          .returning({
            id: users.id,
            email: users.email,
            displayName: users.displayName,
            createdAt: users.createdAt,
          });
        await audit(tx, request, {
          userId,
          action: 'user.updated',
          entityType: 'user',
          entityId: userId,
          metadata: { fields: Object.keys(request.body) },
        });
        return row!;
      });
      return { data: { ...user, createdAt: user.createdAt.toISOString() } };
    },
  );

  app.patch(
    '/me/settings',
    {
      schema: {
        tags: ['users'],
        summary: 'Update your preferences',
        body: updateSettingsSchema,
        response: ok(settingsSchema),
      },
    },
    async (request) => {
      const [row] = await db
        .update(userSettings)
        .set(request.body)
        .where(eq(userSettings.userId, currentUser(request).userId))
        .returning(settingsColumns);
      return { data: row as Settings };
    },
  );

  app.post(
    '/me/password',
    {
      schema: {
        tags: ['users'],
        summary: 'Change your password and end other sessions',
        body: changePasswordSchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { userId, sessionId } = currentUser(request);
      const { currentPassword, newPassword } = request.body;
      const limits = [{ key: `password:${userId}`, max: 10, minutes: 15 }];
      await consume(db, limits);
      const [user] = await db
        .select({ hash: users.passwordHash, email: users.email })
        .from(users)
        .where(eq(users.id, userId));
      if (!(await verifyPassword(user?.hash, currentPassword))) {
        throw new AppError(400, 'WRONG_PASSWORD', 'Your current password is incorrect.', {
          currentPassword: 'This password is incorrect',
        });
      }
      await clear(db, limits);
      const passwordHash = await hashPassword(newPassword);
      await db.transaction(async (tx) => {
        await tx.update(users).set({ passwordHash }).where(eq(users.id, userId));
        await tx
          .update(authTokens)
          .set({ usedAt: new Date() })
          .where(and(eq(authTokens.userId, userId), isNull(authTokens.usedAt)));
        await tx
          .delete(sessions)
          .where(and(eq(sessions.userId, userId), ne(sessions.id, sessionId)));
        await audit(tx, request, {
          userId,
          action: 'user.password_changed',
          entityType: 'user',
          entityId: userId,
        });
      });
      app.deliver(passwordChanged(user!.email, app.config.APP_ORIGIN));
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/me/sessions',
    {
      schema: {
        tags: ['users'],
        summary: 'List your active sessions',
        response: ok(z.array(sessionSchema)),
      },
    },
    async (request) => {
      const { userId, sessionId } = currentUser(request);
      const rows = await db
        .select({
          id: sessions.id,
          userAgent: sessions.userAgent,
          ip: sessions.ip,
          createdAt: sessions.createdAt,
          lastSeenAt: sessions.lastSeenAt,
        })
        .from(sessions)
        .where(
          and(
            eq(sessions.userId, userId),
            gt(sessions.expiresAt, new Date()),
            gt(sessions.lastSeenAt, new Date(Date.now() - IDLE_LIFETIME)),
          ),
        )
        .orderBy(desc(sessions.lastSeenAt));
      return {
        data: rows.map((row) => ({
          ...row,
          createdAt: row.createdAt.toISOString(),
          lastSeenAt: row.lastSeenAt.toISOString(),
          current: row.id === sessionId,
        })),
      };
    },
  );

  app.delete(
    '/me/sessions/:sessionId',
    {
      schema: {
        tags: ['users'],
        summary: 'End one of your sessions',
        params: z.object({ sessionId: z.uuid() }),
        response: noContent,
      },
    },
    async (request, reply) => {
      const { userId } = currentUser(request);
      await db.transaction(async (tx) => {
        const [row] = await tx
          .delete(sessions)
          .where(and(eq(sessions.id, request.params.sessionId), eq(sessions.userId, userId)))
          .returning({ id: sessions.id });
        if (!row) throw notFound();
        await audit(tx, request, {
          userId,
          action: 'session.revoked',
          entityType: 'session',
          entityId: row.id,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
