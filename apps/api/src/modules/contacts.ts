import {
  contactSchema,
  createContactSchema,
  updateContactSchema,
  versionQuerySchema,
} from '@finora/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import { contacts, invoices } from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireBusiness, requireWorkspace } from '../plugins/auth';
import { outdated } from './ledger';

async function listContacts(db: Queryable, workspaceId: string, id?: string) {
  const rows = await db
    .select({ contact: contacts, invoiceCount: sql<number>`count(${invoices.id})::int` })
    .from(contacts)
    .leftJoin(invoices, and(eq(invoices.contactId, contacts.id), isNull(invoices.deletedAt)))
    .where(and(eq(contacts.workspaceId, workspaceId), id ? eq(contacts.id, id) : undefined))
    .groupBy(contacts.id)
    .orderBy(sql`lower(${contacts.name})`, contacts.id);
  return rows.map(({ contact, invoiceCount }) => ({
    ...contact,
    archived: contact.archivedAt !== null,
    invoiceCount,
  }));
}
async function lock(tx: Transaction, workspaceId: string, id: string, version: number) {
  const [row] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.workspaceId, workspaceId)))
    .for('update');
  if (!row) throw notFound();
  if (row.version !== version) throw outdated();
}

export const contactRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  const write = [requireWorkspace('records:write'), requireBusiness];
  const tags = ['contacts'];

  app.get(
    '/',
    {
      preParsing: [requireWorkspace('records:read'), requireBusiness],
      schema: {
        tags,
        summary: 'List customers and suppliers',
        params: inWorkspace,
        response: ok(z.array(contactSchema)),
      },
    },
    async (request) => ({ data: await listContacts(db, currentWorkspace(request).workspaceId) }),
  );

  app.post(
    '/',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Add a customer or supplier',
        params: inWorkspace,
        body: createContactSchema,
        response: created(contactSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const id = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(contacts)
          .values({ ...request.body, workspaceId, createdBy: userId })
          .returning({ id: contacts.id });
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'contact.created',
          entityType: 'contact',
          entityId: row!.id,
          metadata: request.body,
        });
        return row!.id;
      });
      return reply.code(201).send({ data: (await listContacts(db, workspaceId, id))[0]! });
    },
  );

  app.put(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Edit, archive or restore a contact',
        params: itemInWorkspace,
        body: updateContactSchema,
        response: ok(contactSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { version, archived, ...values } = request.body;
      await db.transaction(async (tx) => {
        await lock(tx, workspaceId, id, version);
        await tx
          .update(contacts)
          .set({ ...values, archivedAt: archived ? new Date() : null, version: version + 1 })
          .where(eq(contacts.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'contact.updated',
          entityType: 'contact',
          entityId: id,
          metadata: request.body,
        });
      });
      const [contact] = await listContacts(db, workspaceId, id);
      if (!contact) throw notFound();
      return { data: contact };
    },
  );

  app.delete(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Delete a contact without invoices',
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
        // Deleted invoices still point at their contact.
        if ((await tx.$count(invoices, eq(invoices.contactId, id))) > 0) {
          throw new AppError(
            409,
            'CONTACT_IN_USE',
            'This contact has had invoices. Archive it instead.',
          );
        }
        await tx.delete(contacts).where(eq(contacts.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'contact.deleted',
          entityType: 'contact',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
