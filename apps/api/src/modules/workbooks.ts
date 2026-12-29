import {
  createWorkbookSchema,
  MAX_WORKBOOK_BYTES,
  recordTableSchema,
  recordTablesQuerySchema,
  restoreVersionSchema,
  saveVersionSchema,
  updateWorkbookSchema,
  versionQuerySchema,
  workbookFileSchema,
  workbookSchema,
  workbookVersionSchema,
} from '@finora/shared';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import { users, workbooks, workbookVersions } from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { idempotencyHeader, once } from '../lib/idempotency';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { invalid, outdated, todayFor } from './ledger';
import { recordTables } from './record-tables';

const MAX_WORKBOOKS = 200;
const MAX_NAMED_VERSIONS = 100;
const MAX_AUTOMATIC_VERSIONS = 50;
const MAX_WORKSPACE_BYTES = 500 * 1024 * 1024;
/** While someone is working, Finora keeps a copy this often. */
export const VERSION_INTERVAL = 10 * 60_000;
/** Base64 needs four characters for three bytes. */
const bodyLimit = Math.ceil(MAX_WORKBOOK_BYTES / 3) * 4 + 10_000;

const live = (workspaceId: string) =>
  and(eq(workbooks.workspaceId, workspaceId), isNull(workbooks.deletedAt));

async function list(db: Queryable, workspaceId: string, id?: string) {
  const rows = await db
    .select({
      id: workbooks.id,
      name: workbooks.name,
      size: workbooks.size,
      updatedAt: workbooks.updatedAt,
      updatedBy: users.displayName,
      version: workbooks.version,
    })
    .from(workbooks)
    .leftJoin(users, eq(users.id, workbooks.updatedBy))
    .where(and(live(workspaceId), id ? eq(workbooks.id, id) : undefined))
    .orderBy(desc(workbooks.updatedAt), workbooks.id);
  return rows.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() }));
}
async function getOne(db: Queryable, workspaceId: string, id: string) {
  const [row] = await list(db, workspaceId, id);
  if (!row) throw notFound();
  return row;
}

/** Checks that this is an Excel file. What is in it is only ever read by the browser of a member. */
function decode(content: string) {
  const bytes = Buffer.from(content, 'base64');
  if (bytes.length > MAX_WORKBOOK_BYTES)
    throw invalid('content', 'This workbook is larger than 5 MB');
  if (
    bytes.subarray(0, 4).toString('latin1') !== 'PK\u0003\u0004' ||
    !bytes.includes('xl/workbook.xml')
  ) {
    throw invalid('content', 'This is not an Excel workbook (.xlsx)');
  }
  return bytes;
}

async function lock(tx: Transaction, workspaceId: string, id: string, version?: number) {
  const [row] = await tx
    .select()
    .from(workbooks)
    .where(and(live(workspaceId), eq(workbooks.id, id)))
    .for('update');
  if (!row) throw notFound();
  if (version !== undefined && row.version !== version) throw outdated();
  return row;
}
type Row = Awaited<ReturnType<typeof lock>>;

async function checkSpace(tx: Transaction, workspaceId: string, added: number) {
  const { rows } = await tx.execute<{ used: string }>(sql`select
    coalesce((select sum(size) from workbooks where workspace_id = ${workspaceId} and deleted_at is null), 0) +
    coalesce((select sum(v.size) from workbook_versions v join workbooks w on w.id = v.workbook_id
      where v.workspace_id = ${workspaceId} and w.deleted_at is null), 0) as used`);
  if (Number(rows[0]!.used) + added > MAX_WORKSPACE_BYTES) {
    throw new AppError(
      409,
      'STORAGE_FULL',
      'Your workbooks use all 500 MB. Delete one you no longer need.',
    );
  }
}

/** Keeps the present content as a version. Automatic copies push out the oldest automatic ones. */
async function keep(tx: Transaction, row: Row, name: string | null) {
  await tx.insert(workbookVersions).values({
    workspaceId: row.workspaceId,
    workbookId: row.id,
    name,
    content: row.content,
    size: row.size,
    savedAt: row.contentAt,
    savedBy: row.updatedBy,
  });
  if (name) return;
  const old = tx
    .select({ id: workbookVersions.id })
    .from(workbookVersions)
    .where(and(eq(workbookVersions.workbookId, row.id), isNull(workbookVersions.name)))
    .orderBy(desc(workbookVersions.createdAt))
    .offset(MAX_AUTOMATIC_VERSIONS);
  await tx.delete(workbookVersions).where(inArray(workbookVersions.id, old));
}

export const workbookRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);
  const read = requireWorkspace('records:read');
  const write = requireWorkspace('records:write');
  const tags = ['workbooks'];

  app.get(
    '/',
    {
      preHandler: read,
      schema: {
        tags,
        summary: 'List workbooks',
        params: inWorkspace,
        response: ok(z.array(workbookSchema)),
      },
    },
    async (request) => ({ data: await list(db, currentWorkspace(request).workspaceId) }),
  );

  app.get(
    '/records',
    {
      preHandler: read,
      schema: {
        tags,
        summary: 'Records as tables, for sheets that read them',
        params: inWorkspace,
        querystring: recordTablesQuerySchema,
        response: ok(z.array(recordTableSchema)),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      return {
        data: await recordTables(db, workspaceId, await todayFor(db, userId), request.query.tables),
      };
    },
  );

  app.get(
    '/:id',
    {
      preHandler: read,
      schema: {
        tags,
        summary: 'Open a workbook',
        params: itemInWorkspace,
        response: ok(workbookFileSchema),
      },
    },
    async (request) => {
      const { workspaceId } = currentWorkspace(request);
      const { id } = request.params;
      // One statement for content and version, so a save never starts from a newer number than its content.
      const [row] = await db
        .select({ workbook: workbooks, updatedBy: users.displayName })
        .from(workbooks)
        .leftJoin(users, eq(users.id, workbooks.updatedBy))
        .where(and(live(workspaceId), eq(workbooks.id, id)));
      if (!row) throw notFound();
      const { workbook, updatedBy } = row;
      return {
        data: {
          id,
          name: workbook.name,
          size: workbook.size,
          version: workbook.version,
          updatedBy,
          updatedAt: workbook.updatedAt.toISOString(),
          content: workbook.content.toString('base64'),
        },
      };
    },
  );

  app.post(
    '/',
    {
      bodyLimit,
      preHandler: write,
      schema: {
        tags,
        summary: 'Add a workbook',
        params: inWorkspace,
        headers: idempotencyHeader,
        body: createWorkbookSchema,
        response: created(workbookSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { name } = request.body;
      const content = decode(request.body.content);
      const id = await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          if ((await tx.$count(workbooks, live(workspaceId))) >= MAX_WORKBOOKS) {
            throw new AppError(409, 'TOO_MANY', `You can have up to ${MAX_WORKBOOKS} workbooks.`);
          }
          await checkSpace(tx, workspaceId, content.length);
          const [row] = await tx
            .insert(workbooks)
            .values({
              workspaceId,
              name,
              content,
              size: content.length,
              createdBy: userId,
              updatedBy: userId,
            })
            .returning({ id: workbooks.id });
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'workbook.created',
            entityType: 'workbook',
            entityId: row!.id,
            metadata: { name, size: content.length },
          });
          return row!.id;
        }),
      );
      return reply.code(201).send({ data: await getOne(db, workspaceId, id) });
    },
  );

  app.patch(
    '/:id',
    {
      bodyLimit,
      preHandler: write,
      schema: {
        tags,
        summary: 'Rename a workbook or save its content',
        params: itemInWorkspace,
        body: updateWorkbookSchema,
        response: ok(workbookSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { name, version } = request.body;
      const content = request.body.content === undefined ? undefined : decode(request.body.content);
      await db.transaction(async (tx) => {
        const row = await lock(tx, workspaceId, id, version);
        if (content) {
          await checkSpace(tx, workspaceId, content.length);
          const [last] = await tx
            .select({ createdAt: workbookVersions.createdAt })
            .from(workbookVersions)
            .where(eq(workbookVersions.workbookId, id))
            .orderBy(desc(workbookVersions.createdAt))
            .limit(1);
          const since = (last?.createdAt ?? row.createdAt).getTime();
          if (Date.now() - since >= VERSION_INTERVAL) await keep(tx, row, null);
        }
        await tx
          .update(workbooks)
          .set({
            ...(name && { name }),
            ...(content && { content, size: content.length, contentAt: new Date() }),
            updatedBy: userId,
            version: version + 1,
          })
          .where(eq(workbooks.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'workbook.updated',
          entityType: 'workbook',
          entityId: id,
          metadata: { name, size: content?.length },
        });
      });
      return { data: await getOne(db, workspaceId, id) };
    },
  );

  app.delete(
    '/:id',
    {
      preHandler: write,
      schema: {
        tags,
        summary: 'Delete a workbook',
        params: itemInWorkspace,
        querystring: versionQuerySchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      await db.transaction(async (tx) => {
        await lock(tx, workspaceId, id, request.query.version);
        await tx.update(workbooks).set({ deletedAt: new Date() }).where(eq(workbooks.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'workbook.deleted',
          entityType: 'workbook',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/:id/versions',
    {
      preHandler: read,
      schema: {
        tags,
        summary: 'Earlier versions, newest first',
        params: itemInWorkspace,
        response: ok(z.array(workbookVersionSchema)),
      },
    },
    async (request) => {
      const { workspaceId } = currentWorkspace(request);
      await getOne(db, workspaceId, request.params.id);
      const rows = await db
        .select({
          id: workbookVersions.id,
          name: workbookVersions.name,
          savedAt: workbookVersions.savedAt,
          savedBy: users.displayName,
          size: workbookVersions.size,
        })
        .from(workbookVersions)
        .leftJoin(users, eq(users.id, workbookVersions.savedBy))
        .where(eq(workbookVersions.workbookId, request.params.id))
        .orderBy(desc(workbookVersions.createdAt));
      return { data: rows.map((row) => ({ ...row, savedAt: row.savedAt.toISOString() })) };
    },
  );

  app.post(
    '/:id/versions',
    {
      preHandler: write,
      schema: {
        tags,
        summary: 'Keep the saved content as a named version',
        params: itemInWorkspace,
        headers: idempotencyHeader,
        body: saveVersionSchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { name } = request.body;
      await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          const row = await lock(tx, workspaceId, id);
          const named = await tx.$count(
            workbookVersions,
            and(eq(workbookVersions.workbookId, id), sql`${workbookVersions.name} is not null`),
          );
          if (named >= MAX_NAMED_VERSIONS) {
            throw new AppError(
              409,
              'TOO_MANY',
              `A workbook can have up to ${MAX_NAMED_VERSIONS} named versions.`,
            );
          }
          await checkSpace(tx, workspaceId, row.size);
          await keep(tx, row, name);
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'workbook.version_saved',
            entityType: 'workbook',
            entityId: id,
            metadata: { name },
          });
          return id;
        }),
      );
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/:id/restore',
    {
      preHandler: write,
      schema: {
        tags,
        summary: 'Go back to an earlier version. The present one is kept first',
        params: itemInWorkspace,
        body: restoreVersionSchema,
        response: ok(workbookSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { versionId, version } = request.body;
      await db.transaction(async (tx) => {
        const row = await lock(tx, workspaceId, id, version);
        const [old] = await tx
          .select()
          .from(workbookVersions)
          .where(and(eq(workbookVersions.id, versionId), eq(workbookVersions.workbookId, id)));
        if (!old) throw notFound();
        await checkSpace(tx, workspaceId, old.size);
        await keep(tx, row, null);
        await tx
          .update(workbooks)
          .set({
            content: old.content,
            size: old.size,
            contentAt: new Date(),
            updatedBy: userId,
            version: version + 1,
          })
          .where(eq(workbooks.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'workbook.restored',
          entityType: 'workbook',
          entityId: id,
          metadata: { versionId },
        });
      });
      return { data: await getOne(db, workspaceId, id) };
    },
  );
};
