import { updateWorkspaceSchema, workspaceSchema } from '@finora/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { workspaces } from '../db/schema';
import { audit } from '../lib/audit';
import { notFound } from '../lib/errors';
import { ok } from '../lib/http';
import { currentUser, requireAuth, requireWorkspace } from '../plugins/auth';
import { listWorkspaces, workspaceColumns } from './account-context';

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
