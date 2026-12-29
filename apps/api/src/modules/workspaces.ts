import {
  BUSINESS_CATEGORIES,
  createBusinessSchema,
  updateWorkspaceSchema,
  workspaceSchema,
} from '@finora/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { businesses, users, workspaceMemberships, workspaces } from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, noContent, ok } from '../lib/http';
import { currentUser, requireAuth, requireWorkspace } from '../plugins/auth';
import { listWorkspaces, workspaceColumns } from './account-context';
import { addDefaultCategories } from './categories';

const MAX_BUSINESSES = 20;

const params = z.object({ workspaceId: z.uuid() });

export const workspaceRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);

  app.get(
    '/',
    {
      schema: {
        tags: ['workspaces'],
        summary: 'List your workspaces',
        response: ok(z.array(workspaceSchema)),
      },
    },
    async (request) => ({ data: await listWorkspaces(db, currentUser(request).userId) }),
  );

  app.post(
    '/',
    {
      schema: {
        tags: ['workspaces'],
        summary: 'Create a business, with its own accounts and records',
        body: createBusinessSchema,
        response: created(workspaceSchema),
      },
    },
    async (request, reply) => {
      const { userId } = currentUser(request);
      const row = await db.transaction(async (tx) => {
        // Waits for other requests of this person, so the limit holds.
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
        const owned = await tx.$count(
          workspaces,
          and(
            eq(workspaces.createdBy, userId),
            eq(workspaces.kind, 'business'),
            isNull(workspaces.deletedAt),
          ),
        );
        if (owned >= MAX_BUSINESSES) {
          throw new AppError(409, 'TOO_MANY', `You can have up to ${MAX_BUSINESSES} businesses.`);
        }
        const [workspace] = await tx
          .insert(workspaces)
          .values({ ...request.body, kind: 'business', createdBy: userId })
          .returning(workspaceColumns);
        const { id: workspaceId, name } = workspace!;
        await tx.insert(workspaceMemberships).values({ workspaceId, userId, role: 'owner' });
        await tx.insert(businesses).values({ workspaceId, legalName: name });
        await addDefaultCategories(tx, workspaceId, BUSINESS_CATEGORIES);
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'workspace.created',
          entityType: 'workspace',
          entityId: workspaceId,
          metadata: request.body,
        });
        return workspace!;
      });
      return reply.code(201).send({ data: { ...row, role: 'owner' as const } });
    },
  );

  app.delete(
    '/:workspaceId',
    {
      preHandler: requireWorkspace('workspace:delete'),
      schema: { tags: ['workspaces'], summary: 'Delete a business', params, response: noContent },
    },
    async (request, reply) => {
      const { workspaceId, kind } = request.membership!;
      if (kind === 'personal') {
        throw new AppError(409, 'PERSONAL_WORKSPACE', 'Your personal workspace cannot be deleted.');
      }
      await db.transaction(async (tx) => {
        await tx
          .update(workspaces)
          .set({ deletedAt: new Date() })
          .where(eq(workspaces.id, workspaceId));
        await audit(tx, request, {
          userId: currentUser(request).userId,
          workspaceId,
          action: 'workspace.deleted',
          entityType: 'workspace',
          entityId: workspaceId,
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/:workspaceId',
    {
      preHandler: requireWorkspace('workspace:read'),
      schema: {
        tags: ['workspaces'],
        summary: 'Get a workspace',
        params,
        response: ok(workspaceSchema),
      },
    },
    async (request) => {
      const { workspaceId, role } = request.membership!;
      const [row] = await db
        .select(workspaceColumns)
        .from(workspaces)
        .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt)));
      if (!row) throw notFound();
      return { data: { ...row, role } };
    },
  );

  app.patch(
    '/:workspaceId',
    {
      preHandler: requireWorkspace('workspace:update'),
      schema: {
        tags: ['workspaces'],
        summary: 'Update a workspace',
        params,
        body: updateWorkspaceSchema,
        response: ok(workspaceSchema),
      },
    },
    async (request) => {
      const { workspaceId, role } = request.membership!;
      const row = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(workspaces)
          .set(request.body)
          .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt)))
          .returning(workspaceColumns);
        if (!updated) throw notFound();
        await audit(tx, request, {
          userId: currentUser(request).userId,
          workspaceId,
          action: 'workspace.updated',
          entityType: 'workspace',
          entityId: workspaceId,
          metadata: { changes: request.body },
        });
        return updated;
      });
      return { data: { ...row, role } };
    },
  );
};
