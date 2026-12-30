import {
  categorySchema,
  createCategorySchema,
  DEFAULT_CATEGORIES,
  DEFAULT_PURPOSES,
  updateCategorySchema,
} from '@finora/shared';
import { and, count, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable } from '../db/client';
import { bills, budgets, categories, invoices, transactions } from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';

export const addDefaultCategories = (
  db: Queryable,
  workspaceId: string,
  defaults: Record<'expense' | 'income', readonly string[]> = DEFAULT_CATEGORIES,
) =>
  db.insert(categories).values(
    (['expense', 'income'] as const).flatMap((kind) =>
      defaults[kind].map((name) => ({
        workspaceId,
        kind,
        name,
        // Essentials and extras are about a person's own spending.
        purpose:
          kind === 'expense' && defaults === DEFAULT_CATEGORIES ? DEFAULT_PURPOSES[name] : null,
      })),
    ),
  );

const list = (db: Queryable, workspaceId: string, id?: string) =>
  db
    .select({
      id: categories.id,
      name: categories.name,
      kind: categories.kind,
      purpose: categories.purpose,
      archived: sql<boolean>`${categories.archivedAt} is not null`,
      entryCount: count(transactions.id),
    })
    .from(categories)
    .leftJoin(
      transactions,
      and(eq(transactions.categoryId, categories.id), isNull(transactions.deletedAt)),
    )
    .where(and(eq(categories.workspaceId, workspaceId), id ? eq(categories.id, id) : undefined))
    .groupBy(categories.id)
    .orderBy(categories.kind, sql`lower(${categories.name})`);

/** Turns the unique index violation into a message for the name field. */
async function uniqueName<T>(work: Promise<T>) {
  try {
    return await work;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string } }).cause;
    if (cause?.constraint !== 'categories_name_key') throw error;
    throw new AppError(409, 'NAME_TAKEN', 'You already have a category with this name.', {
      name: 'You already have a category with this name',
    });
  }
}

export const categoryRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  const read = requireWorkspace('records:read');
  const write = requireWorkspace('records:write');

  app.get(
    '/',
    {
      preParsing: read,
      schema: {
        tags: ['categories'],
        summary: 'List categories',
        params: inWorkspace,
        response: ok(z.array(categorySchema)),
      },
    },
    async (request) => ({ data: await list(db, currentWorkspace(request).workspaceId) }),
  );

  app.post(
    '/',
    {
      preParsing: write,
      schema: {
        tags: ['categories'],
        summary: 'Add a category',
        params: inWorkspace,
        body: createCategorySchema,
        response: created(categorySchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const id = await uniqueName(
        db.transaction(async (tx) => {
          const [row] = await tx
            .insert(categories)
            .values({
              ...request.body,
              purpose: request.body.kind === 'expense' ? request.body.purpose : null,
              workspaceId,
            })
            .returning({ id: categories.id });
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'category.created',
            entityType: 'category',
            entityId: row!.id,
            metadata: request.body,
          });
          return row!.id;
        }),
      );
      const [category] = await list(db, workspaceId, id);
      return reply.code(201).send({ data: category! });
    },
  );

  app.patch(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['categories'],
        summary: 'Rename, archive or restore a category',
        params: itemInWorkspace,
        body: updateCategorySchema,
        response: ok(categorySchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { name, archived, purpose } = request.body;
      await uniqueName(
        db.transaction(async (tx) => {
          const [row] = await tx
            .update(categories)
            .set({
              name,
              ...(purpose !== undefined && {
                purpose: sql`case when ${categories.kind} = 'expense' then ${purpose}::text end`,
              }),
              ...(archived !== undefined && { archivedAt: archived ? new Date() : null }),
            })
            .where(and(eq(categories.id, id), eq(categories.workspaceId, workspaceId)))
            .returning({ id: categories.id });
          if (!row) throw notFound();
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'category.updated',
            entityType: 'category',
            entityId: id,
            metadata: request.body,
          });
        }),
      );
      const [category] = await list(db, workspaceId, id);
      return { data: category! };
    },
  );

  app.delete(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['categories'],
        summary: 'Delete an unused category',
        params: itemInWorkspace,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ name: categories.name })
          .from(categories)
          .where(and(eq(categories.id, id), eq(categories.workspaceId, workspaceId)))
          .for('update');
        if (!row) throw notFound();
        const [used] = await tx
          .select({ n: count() })
          .from(transactions)
          .where(and(eq(transactions.categoryId, id), isNull(transactions.deletedAt)));
        if (used!.n > 0) {
          throw new AppError(409, 'IN_USE', 'This category has entries. Archive it instead.');
        }
        await tx
          .update(transactions)
          .set({ categoryId: null })
          .where(and(eq(transactions.categoryId, id), isNotNull(transactions.deletedAt)));
        await tx.delete(budgets).where(eq(budgets.categoryId, id));
        await tx.update(invoices).set({ categoryId: null }).where(eq(invoices.categoryId, id));
        await tx.update(bills).set({ categoryId: null }).where(eq(bills.categoryId, id));
        await tx.delete(categories).where(eq(categories.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'category.deleted',
          entityType: 'category',
          entityId: id,
          metadata: { name: row.name },
        });
      });
      return reply.code(204).send(null);
    },
  );
};
