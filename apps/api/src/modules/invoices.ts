import {
  compare,
  invoiceNumber,
  invoiceState,
  invoiceTotals,
  plain,
  sum,
  toMoney,
} from '@finora/finance';
import {
  createInvoiceSchema,
  invoicePageSchema,
  invoiceSchema,
  invoiceVersionSchema,
  listInvoicesSchema,
  payInvoiceSchema,
  updateInvoiceSchema,
  versionQuerySchema,
  type Invoice,
  type InvoiceDirection,
  type InvoiceSummary,
} from '@finora/shared';
import { and, asc, count, desc, eq, ilike, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import {
  accounts,
  businesses,
  categories,
  contacts,
  invoiceLines,
  invoicePayments,
  invoices,
  transactions,
  type InvoiceParty,
  type InvoiceSnapshot,
} from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { idempotencyHeader, once } from '../lib/idempotency';
import { currentWorkspace, requireAuth, requireBusiness, requireWorkspace } from '../plugins/auth';
import { getProfile } from './business';
import { checkCategory, checkPrecision, invalid, outdated, todayFor } from './ledger';
import { addLinked, removeLinked } from './linked-entries';

const paidSum = sql<string>`coalesce((select sum(p.amount) from invoice_payments p where p.invoice_id = ${invoices.id}), 0)`;
const live = (workspaceId: string) =>
  and(eq(invoices.workspaceId, workspaceId), isNull(invoices.deletedAt));

/** Issued invoices with their payments, for net worth, the calendar and reminders. */
/** Issued invoices with their payments. Those paid in full are only needed for the past. */
export async function loadOpenInvoices(db: Queryable, workspaceId: string, unpaidOnly = true) {
  const rows = await db
    .select({
      id: invoices.id,
      direction: invoices.direction,
      currency: invoices.currency,
      issueDate: invoices.issueDate,
      dueDate: invoices.dueDate,
      total: invoices.total,
      contactName: contacts.name,
    })
    .from(invoices)
    .innerJoin(contacts, eq(contacts.id, invoices.contactId))
    .where(
      and(
        live(workspaceId),
        eq(invoices.status, 'issued'),
        unpaidOnly ? sql`${paidSum} < ${invoices.total}` : undefined,
      ),
    )
    .orderBy(asc(invoices.dueDate), asc(invoices.createdAt));
  if (rows.length === 0) return [];
  const payments = await db
    .select({
      invoiceId: invoicePayments.invoiceId,
      date: invoicePayments.paidOn,
      amount: invoicePayments.amount,
    })
    .from(invoicePayments)
    .where(eq(invoicePayments.workspaceId, workspaceId));
  const byInvoice = new Map<string, typeof payments>();
  for (const payment of payments) {
    const list = byInvoice.get(payment.invoiceId);
    if (list) list.push(payment);
    else byInvoice.set(payment.invoiceId, [payment]);
  }
  return rows.map((row) => ({ ...row, payments: byInvoice.get(row.id) ?? [] }));
}

const select = (db: Queryable, where: SQL | undefined) =>
  db
    .select({ invoice: invoices, contact: contacts, paid: paidSum })
    .from(invoices)
    .innerJoin(contacts, eq(contacts.id, invoices.contactId))
    .where(where)
    .$dynamic();
type Row = Awaited<ReturnType<typeof select>>[number];

function presentSummary({ invoice, contact, paid }: Row, today: string): InvoiceSummary {
  const money = (amount: string) => toMoney(amount, invoice.currency);
  return {
    id: invoice.id,
    direction: invoice.direction,
    number: invoice.number,
    contactId: contact.id,
    contactName: invoice.parties?.customer.name ?? contact.name,
    state: invoiceState({ ...invoice, paid }, today),
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    currency: invoice.currency,
    total: money(invoice.total),
    paid: money(paid),
    open: money(invoice.status === 'issued' ? sum([invoice.total]).minus(paid).toFixed() : '0'),
    version: invoice.version,
  };
}

const partyOf = ({ name, address, taxId, email, phone }: InvoiceParty): InvoiceParty => ({
  name,
  address,
  taxId,
  email,
  phone,
});
async function currentParties(
  db: Queryable,
  workspaceId: string,
  direction: InvoiceDirection,
  contact: InvoiceParty,
): Promise<InvoiceSnapshot> {
  const profile = await getProfile(db, workspaceId);
  const us = partyOf({ ...profile, name: profile.legalName });
  const them = partyOf(contact);
  return direction === 'sale'
    ? {
        customer: them,
        seller: { ...us, paymentDetails: profile.paymentDetails, footer: profile.footer },
      }
    : { customer: us, seller: { ...them, paymentDetails: null, footer: null } };
}

async function getOne(
  db: Queryable,
  workspaceId: string,
  id: string,
  today: string,
): Promise<Invoice> {
  const [row] = await select(db, and(live(workspaceId), eq(invoices.id, id)));
  if (!row) throw notFound();
  const { invoice, contact } = row;
  const lines = await db
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, id))
    .orderBy(asc(invoiceLines.position));
  const payments = await db
    .select({
      id: invoicePayments.id,
      date: invoicePayments.paidOn,
      amount: invoicePayments.amount,
      accountName: accounts.name,
    })
    .from(invoicePayments)
    .leftJoin(transactions, eq(transactions.id, invoicePayments.transactionId))
    .leftJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(eq(invoicePayments.invoiceId, id))
    .orderBy(asc(invoicePayments.paidOn), asc(invoicePayments.createdAt));
  const { nets, taxes, net, tax } = invoiceTotals(lines, invoice.currency);
  return {
    ...presentSummary(row, today),
    ...(invoice.parties ?? (await currentParties(db, workspaceId, invoice.direction, contact))),
    categoryId: invoice.categoryId,
    notes: invoice.notes,
    lines: lines.map((line, i) => ({
      description: line.description,
      quantity: plain(line.quantity),
      unitPrice: plain(line.unitPrice),
      taxRate: plain(line.taxRate),
      net: nets[i]!,
    })),
    net,
    tax,
    taxes,
    payments: payments.map((p) => ({ ...p, amount: toMoney(p.amount, invoice.currency) })),
  };
}

async function lock(tx: Transaction, workspaceId: string, id: string, version?: number) {
  const [row] = await tx
    .select()
    .from(invoices)
    .where(and(live(workspaceId), eq(invoices.id, id)))
    .for('update');
  if (!row) throw notFound();
  if (version !== undefined && row.version !== version) throw outdated();
  return row;
}
const hasPayments = async (tx: Transaction, id: string) =>
  (await tx.$count(invoicePayments, eq(invoicePayments.invoiceId, id))) > 0;

type Body = z.output<typeof updateInvoiceSchema> | z.output<typeof createInvoiceSchema>;
/** Applies every rule and returns the columns and lines to store. */
async function prepare(
  tx: Transaction,
  workspaceId: string,
  direction: InvoiceDirection,
  body: Body,
  today: string,
  previous?: { id: string; contactId: string; categoryId: string | null },
) {
  // One at a time per contact, so the same supplier number cannot slip in twice.
  const [contact] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, body.contactId), eq(contacts.workspaceId, workspaceId)))
    .for('update');
  if (!contact) throw invalid('contactId', 'Choose a contact from the list');
  if (contact.id !== previous?.contactId) {
    if (contact.archivedAt) throw invalid('contactId', `“${contact.name}” is archived`);
    if (direction === 'sale' && !contact.isCustomer)
      throw invalid('contactId', `“${contact.name}” is not a customer`);
    if (direction === 'purchase' && !contact.isSupplier)
      throw invalid('contactId', `“${contact.name}” is not a supplier`);
  }
  if (body.categoryId)
    await checkCategory(
      tx,
      workspaceId,
      body.categoryId,
      direction === 'sale' ? 'income' : 'expense',
      previous?.categoryId,
    );
  const { net, tax, total } = invoiceTotals(body.lines, body.currency);
  if (compare(total, '0') <= 0) throw invalid('lines', 'The total has to be above zero');
  if (compare(total, '10000000000000') >= 0) throw invalid('lines', 'This total is too high');
  if (direction === 'purchase') {
    if (body.issueDate > today) throw invalid('issueDate', 'Choose today or an earlier date');
    if (body.number) {
      const [twin] = await tx
        .select({ id: invoices.id })
        .from(invoices)
        .where(
          and(
            live(workspaceId),
            eq(invoices.direction, 'purchase'),
            eq(invoices.contactId, contact.id),
            sql`lower(${invoices.number}) = lower(${body.number})`,
          ),
        );
      if (twin && twin.id !== previous?.id)
        throw invalid('number', `You already have invoice ${body.number} from ${contact.name}`);
    }
  }
  const { contactId, currency, issueDate, dueDate, categoryId, notes, number } = body;
  return {
    values: {
      contactId,
      currency,
      issueDate,
      dueDate,
      categoryId,
      notes,
      net,
      tax,
      total,
      number: direction === 'purchase' ? number : null,
    },
    lines: (invoiceId: string) =>
      body.lines.map((line, position) => ({ ...line, invoiceId, position })),
  };
}

export const invoiceRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  const read = [requireWorkspace('records:read'), requireBusiness];
  const write = [requireWorkspace('records:write'), requireBusiness];
  const tags = ['invoices'];

  app.get(
    '/',
    {
      preParsing: read,
      schema: {
        tags,
        summary: 'Find invoices, newest first',
        params: inWorkspace,
        querystring: listInvoicesSchema,
        response: { 200: invoicePageSchema },
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { direction, state, contactId, search, page, pageSize } = request.query;
      const today = await todayFor(db, userId);
      const unpaid = and(eq(invoices.status, 'issued'), sql`${paidSum} < ${invoices.total}`);
      const states = {
        draft: eq(invoices.status, 'draft'),
        open: unpaid,
        overdue: and(unpaid, lt(invoices.dueDate, today)),
        paid: and(eq(invoices.status, 'issued'), sql`${paidSum} >= ${invoices.total}`),
        void: eq(invoices.status, 'void'),
      };
      const like = search && `%${search.replace(/[\\%_]/g, '\\$&')}%`;
      const where = and(
        live(workspaceId),
        eq(invoices.direction, direction),
        state && states[state],
        contactId ? eq(invoices.contactId, contactId) : undefined,
        like
          ? or(
              ilike(invoices.number, like),
              ilike(contacts.name, like),
              sql`${invoices.parties}->'customer'->>'name' ilike ${like}`,
            )
          : undefined,
      );
      const rows = await select(db, where)
        .orderBy(desc(invoices.issueDate), desc(invoices.createdAt), desc(invoices.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);
      const [total] = await db
        .select({ n: count() })
        .from(invoices)
        .innerJoin(contacts, eq(contacts.id, invoices.contactId))
        .where(where);
      return {
        data: rows.map((row) => presentSummary(row, today)),
        meta: { page, pageSize, total: total!.n },
      };
    },
  );

  app.get(
    '/:id',
    {
      preParsing: read,
      schema: {
        tags,
        summary: 'Get an invoice',
        params: itemInWorkspace,
        response: ok(invoiceSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      return { data: await getOne(db, workspaceId, request.params.id, await todayFor(db, userId)) };
    },
  );

  app.post(
    '/',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Add a draft for a customer, or an invoice from a supplier',
        params: inWorkspace,
        headers: idempotencyHeader,
        body: createInvoiceSchema,
        response: created(invoiceSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { direction } = request.body;
      const today = await todayFor(db, userId);
      const id = await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          const { values, lines } = await prepare(tx, workspaceId, direction, request.body, today);
          const [row] = await tx
            .insert(invoices)
            .values({
              ...values,
              direction,
              status: direction === 'sale' ? 'draft' : 'issued',
              workspaceId,
              createdBy: userId,
            })
            .returning({ id: invoices.id });
          await tx.insert(invoiceLines).values(lines(row!.id));
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'invoice.created',
            entityType: 'invoice',
            entityId: row!.id,
            metadata: request.body,
          });
          return row!.id;
        }),
      );
      return reply.code(201).send({ data: await getOne(db, workspaceId, id, today) });
    },
  );

  app.put(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Edit a draft, or a supplier invoice without payments',
        params: itemInWorkspace,
        body: updateInvoiceSchema,
        response: ok(invoiceSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const today = await todayFor(db, userId);
      await db.transaction(async (tx) => {
        const before = await lock(tx, workspaceId, id, request.body.version);
        if (before.direction === 'sale' && before.status !== 'draft') {
          throw new AppError(
            409,
            'INVOICE_ISSUED',
            'An issued invoice cannot change. Void it and make a new one.',
          );
        }
        if (await hasPayments(tx, id))
          throw new AppError(409, 'HAS_PAYMENTS', 'Remove its payments first.');
        const { values, lines } = await prepare(
          tx,
          workspaceId,
          before.direction,
          request.body,
          today,
          before,
        );
        await tx
          .update(invoices)
          .set({ ...values, version: before.version + 1 })
          .where(eq(invoices.id, id));
        await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, id));
        await tx.insert(invoiceLines).values(lines(id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'invoice.updated',
          entityType: 'invoice',
          entityId: id,
          metadata: request.body,
        });
      });
      return { data: await getOne(db, workspaceId, id, today) };
    },
  );

  app.delete(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Delete a draft, or a supplier invoice without payments',
        params: itemInWorkspace,
        querystring: versionQuerySchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      await db.transaction(async (tx) => {
        const row = await lock(tx, workspaceId, id, request.query.version);
        if (row.direction === 'sale' && row.status !== 'draft') {
          throw new AppError(
            409,
            'INVOICE_ISSUED',
            'An issued invoice keeps its number, so it cannot be deleted. Void it instead.',
          );
        }
        if (await hasPayments(tx, id))
          throw new AppError(409, 'HAS_PAYMENTS', 'Remove its payments first.');
        await tx
          .update(invoices)
          .set({ deletedAt: new Date(), version: row.version + 1 })
          .where(eq(invoices.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'invoice.deleted',
          entityType: 'invoice',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/:id/issue',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Give a draft its number and make it final',
        params: itemInWorkspace,
        body: invoiceVersionSchema,
        response: ok(invoiceSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const today = await todayFor(db, userId);
      await db.transaction(async (tx) => {
        const invoice = await lock(tx, workspaceId, id, request.body.version);
        if (invoice.status !== 'draft')
          throw new AppError(409, 'INVOICE_ISSUED', 'This invoice was already issued.');
        if (invoice.issueDate > today)
          throw invalid('issueDate', 'The invoice date is in the future. Change it first.');
        // This lock hands out numbers one at a time. A failure rolls the number back, so there are no gaps.
        const [profile] = await tx
          .select()
          .from(businesses)
          .where(eq(businesses.workspaceId, workspaceId))
          .for('update');
        const number = invoiceNumber(profile!.invoicePrefix, profile!.nextNumber);
        const taken = await tx.$count(
          invoices,
          and(
            eq(invoices.workspaceId, workspaceId),
            eq(invoices.direction, 'sale'),
            eq(invoices.number, number),
          ),
        );
        if (taken)
          throw new AppError(
            409,
            'NUMBER_TAKEN',
            `${number} is already used. Change the next number in the business settings.`,
          );
        const [contact] = await tx
          .select()
          .from(contacts)
          .where(eq(contacts.id, invoice.contactId));
        await tx
          .update(invoices)
          .set({
            status: 'issued',
            number,
            parties: await currentParties(tx, workspaceId, 'sale', contact!),
            version: invoice.version + 1,
          })
          .where(eq(invoices.id, id));
        await tx
          .update(businesses)
          .set({ nextNumber: profile!.nextNumber + 1, version: profile!.version + 1 })
          .where(eq(businesses.workspaceId, workspaceId));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'invoice.issued',
          entityType: 'invoice',
          entityId: id,
          metadata: { number },
        });
      });
      return { data: await getOne(db, workspaceId, id, today) };
    },
  );

  app.post(
    '/:id/void',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Cancel an issued invoice, keeping its number',
        params: itemInWorkspace,
        body: invoiceVersionSchema,
        response: ok(invoiceSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const today = await todayFor(db, userId);
      await db.transaction(async (tx) => {
        const invoice = await lock(tx, workspaceId, id, request.body.version);
        if (invoice.direction !== 'sale' || invoice.status !== 'issued') {
          throw new AppError(
            409,
            'NOT_ISSUED',
            'Only an issued invoice to a customer can be made void.',
          );
        }
        if (await hasPayments(tx, id))
          throw new AppError(409, 'HAS_PAYMENTS', 'Remove its payments first.');
        await tx
          .update(invoices)
          .set({ status: 'void', voidedOn: today, version: invoice.version + 1 })
          .where(eq(invoices.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'invoice.voided',
          entityType: 'invoice',
          entityId: id,
        });
      });
      return { data: await getOne(db, workspaceId, id, today) };
    },
  );

  app.post(
    '/:id/payments',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Record a payment, in full or in part',
        params: itemInWorkspace,
        headers: idempotencyHeader,
        body: payInvoiceSchema,
        response: created(invoiceSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { date, amount, accountId, accountAmount } = request.body;
      const today = await todayFor(db, userId);
      await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          const invoice = await lock(tx, workspaceId, id);
          if (invoice.status !== 'issued')
            throw new AppError(409, 'NOT_ISSUED', 'Issue this invoice first.');
          checkPrecision('amount', amount, invoice.currency);
          if (date > today) throw invalid('date', 'Choose today or an earlier date');
          if (date < invoice.issueDate) throw invalid('date', 'This is before the invoice date');
          const paid = await tx
            .select({ amount: invoicePayments.amount })
            .from(invoicePayments)
            .where(eq(invoicePayments.invoiceId, id));
          const open = sum([invoice.total]).minus(sum(paid.map((p) => p.amount)));
          if (compare(amount, open) > 0) {
            throw invalid(
              'amount',
              open.isZero()
                ? 'This invoice is already paid'
                : `Only ${toMoney(open, invoice.currency)} is left to pay`,
            );
          }
          let transactionId: string | null = null;
          if (accountId) {
            const sale = invoice.direction === 'sale';
            const [contact] = await tx
              .select({ name: contacts.name })
              .from(contacts)
              .where(eq(contacts.id, invoice.contactId));
            const [category] = invoice.categoryId
              ? await tx.select().from(categories).where(eq(categories.id, invoice.categoryId))
              : [];
            [transactionId = null] = await addLinked(tx, request, today, {
              source: { type: 'invoice', id },
              direction: sale ? 'in' : 'out',
              accountId,
              accountAmount,
              currency: invoice.currency,
              parts: [
                {
                  kind: sale ? 'income' : 'expense',
                  amount,
                  categoryId: category && !category.archivedAt ? category.id : null,
                },
              ],
              date,
              description: [invoice.parties?.customer.name ?? contact!.name, invoice.number]
                .filter(Boolean)
                .join(', '),
            });
          }
          const [row] = await tx
            .insert(invoicePayments)
            .values({
              workspaceId,
              invoiceId: id,
              paidOn: date,
              amount,
              transactionId,
              createdBy: userId,
            })
            .returning({ id: invoicePayments.id });
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'invoice.paid',
            entityType: 'invoice',
            entityId: id,
            metadata: { ...request.body, transactionId },
          });
          return row!.id;
        }),
      );
      return reply.code(201).send({ data: await getOne(db, workspaceId, id, today) });
    },
  );

  app.delete(
    '/:id/payments/:paymentId',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Remove a payment and its account entry',
        params: itemInWorkspace.extend({ paymentId: z.uuid() }),
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id, paymentId } = request.params;
      await db.transaction(async (tx) => {
        await lock(tx, workspaceId, id);
        const [row] = await tx
          .delete(invoicePayments)
          .where(and(eq(invoicePayments.id, paymentId), eq(invoicePayments.invoiceId, id)))
          .returning();
        if (!row) throw notFound();
        await removeLinked(tx, request, [row.transactionId]);
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'invoice.payment_removed',
          entityType: 'invoice',
          entityId: id,
          metadata: row,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
