import { can, type Permission, type Role, type Workspace } from '@finora/shared';
import { and, eq, gt, isNull, lt, or } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { z } from 'zod';
import type { Config } from '../config';
import type { Database, Queryable } from '../db/client';
import {
  authThrottles,
  authTokens,
  sessions,
  users,
  workspaceMemberships,
  workspaces,
  idempotencyKeys,
} from '../db/schema';
import { newToken, sha256 } from '../lib/crypto';
import { AppError, forbidden, notFound, unauthenticated } from '../lib/errors';

const DAY = 86_400_000;
export const ABSOLUTE_LIFETIME = 30 * DAY;
export const IDLE_LIFETIME = 7 * DAY;
const TOUCH_INTERVAL = 5 * 60_000;

declare module 'fastify' {
  interface FastifyInstance {
    db: Database;
    config: Config;
  }
  interface FastifyRequest {
    auth: { userId: string; sessionId: string } | null;
    membership: { workspaceId: string; role: Role; kind: Workspace['kind'] } | null;
  }
}

/** For handlers behind requireAuth. */
export function currentUser(request: FastifyRequest) {
  if (!request.auth) throw unauthenticated();
  return request.auth;
}

export const cookieName = (config: Config) =>
  config.APP_ORIGIN.startsWith('https://') ? '__Host-finora_session' : 'finora_session';

const cookieOptions = (config: Config) => ({
  path: '/',
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: config.APP_ORIGIN.startsWith('https://'),
});

export async function startSession(
  db: Queryable,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
) {
  const { config } = request.server;
  const token = newToken();
  await db
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, new Date())));
  const [session] = await db
    .insert(sessions)
    .values({
      userId,
      tokenHash: sha256(token),
      userAgent: request.headers['user-agent']?.slice(0, 400),
      ip: request.ip,
      expiresAt: new Date(Date.now() + ABSOLUTE_LIFETIME),
    })
    .returning({ id: sessions.id });
  reply.setCookie(cookieName(config), token, {
    ...cookieOptions(config),
    maxAge: ABSOLUTE_LIFETIME / 1000,
  });
  return session!.id;
}

export function clearSessionCookie(request: FastifyRequest, reply: FastifyReply) {
  const { config } = request.server;
  reply.clearCookie(cookieName(config), cookieOptions(config));
}

/**
 * Runs before the body is read, so strangers cannot make the server receive and check large ones.
 */
export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  const { db, config } = request.server;
  const token = request.cookies[cookieName(config)];
  if (!token) throw unauthenticated();
  const now = Date.now();
  const [session] = await db
    .select({ id: sessions.id, userId: sessions.userId, lastSeenAt: sessions.lastSeenAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, sha256(token)),
        gt(sessions.expiresAt, new Date(now)),
        gt(sessions.lastSeenAt, new Date(now - IDLE_LIFETIME)),
        isNull(users.deletedAt),
      ),
    );
  if (!session) {
    clearSessionCookie(request, reply);
    throw unauthenticated();
  }
  if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL) {
    await db
      .update(sessions)
      .set({ lastSeenAt: new Date(now) })
      .where(eq(sessions.id, session.id));
  }
  request.auth = { userId: session.userId, sessionId: session.id };
}

/**
 * Guards routes with a :workspaceId parameter. Runs after requireAuth.
 * Non-members get 404, so the response does not confirm that a workspace exists.
 */
export const requireWorkspace = (permission: Permission) =>
  async function (request: FastifyRequest) {
    const { userId } = currentUser(request);
    const { workspaceId } = request.params as { workspaceId: string };
    // Parameters are not validated yet at this point.
    if (!z.uuid().safeParse(workspaceId).success) throw notFound();
    const [membership] = await request.server.db
      .select({
        workspaceId: workspaces.id,
        role: workspaceMemberships.role,
        kind: workspaces.kind,
      })
      .from(workspaceMemberships)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
      .where(
        and(
          eq(workspaceMemberships.userId, userId),
          eq(workspaces.id, workspaceId),
          isNull(workspaces.deletedAt),
        ),
      );
    if (!membership) throw notFound();
    if (!can(membership.role, permission)) throw forbidden();
    request.membership = membership;
  };

/** For routes that make sense only in a business. Runs after requireWorkspace. */
export async function requireBusiness(request: FastifyRequest) {
  if (request.membership?.kind !== 'business') {
    throw new AppError(409, 'NOT_A_BUSINESS', 'This is only available in a business.');
  }
}

/** Removes sign-in data and request keys that can no longer be used. Called on a timer by the server. */
export async function purgeExpired(db: Database) {
  const now = new Date();
  await db
    .delete(sessions)
    .where(
      or(
        lt(sessions.expiresAt, now),
        lt(sessions.lastSeenAt, new Date(now.getTime() - IDLE_LIFETIME)),
      ),
    );
  await db.delete(authTokens).where(lt(authTokens.expiresAt, now));
  await db
    .delete(idempotencyKeys)
    .where(lt(idempotencyKeys.createdAt, new Date(now.getTime() - 7 * DAY)));
  await db.delete(authThrottles).where(lt(authThrottles.resetsAt, now));
}

export const authPlugin = fp(async (app) => {
  app.decorateRequest('auth', null);
  app.decorateRequest('membership', null);
});

/** For handlers behind requireWorkspace. */
export function currentWorkspace(request: FastifyRequest) {
  if (!request.membership) throw notFound();
  return { ...request.membership, ...currentUser(request) };
}
