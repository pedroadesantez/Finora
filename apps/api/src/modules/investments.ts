import {
  createConverter,
  followInvestment,
  plain,
  sum,
  toMoney,
  type InvestmentEvent,
} from '@finora/finance';
import {
  createInvestmentEntrySchema,
  createInvestmentSchema,
  investmentEntrySchema,
  investmentOverviewSchema,
  investmentSchema,
  priceViewSchema,
  setPriceSchema,
  updateInvestmentSchema,
  versionQuerySchema,
  type Investment,
} from '@finora/shared';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import {
  accounts,
  investmentPrices,
  investments,
  investmentTransactions,
  transactions,
} from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { idempotencyHeader, once } from '../lib/idempotency';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { baseCurrency } from './dashboard';
import { listRates } from './exchange-rates';
import { checkPrecision, invalid, outdated, todayFor } from './ledger';
import { addLinked, removeLinked } from './linked-entries';

/** Investments with everything that happened to them, ready for followInvestment. */
export async function loadInvestments(db: Queryable, workspaceId: string, id?: string) {
  const rows = await db
    .select()
    .from(investments)
    .where(
      and(
        eq(investments.workspaceId, workspaceId),
        isNull(investments.deletedAt),
        id ? eq(investments.id, id) : undefined,
      ),
    )
    .orderBy(sql`lower(${investments.name})`, investments.id);
  const events = new Map<string, InvestmentEvent[]>(rows.map((row) => [row.id, []]));
  const entryCount = new Map<string, number>();
  if (rows.length > 0) {
    const ids = [...events.keys()];
    const entries = await db
      .select()
      .from(investmentTransactions)
      .where(inArray(investmentTransactions.investmentId, ids))
      .orderBy(asc(investmentTransactions.createdAt));
    for (const { investmentId, occurredOn, ...entry } of entries) {
      events.get(investmentId)!.push({ ...entry, date: occurredOn });
      entryCount.set(investmentId, (entryCount.get(investmentId) ?? 0) + 1);
    }
    const prices = await db
      .select({
        investmentId: investmentPrices.investmentId,
        date: investmentPrices.date,
        price: investmentPrices.price,
      })
      .from(investmentPrices)
      .where(inArray(investmentPrices.investmentId, ids));
    for (const { investmentId, date, price } of prices) {
      events.get(investmentId)!.push({ kind: 'price', date, amount: price });
    }
  }
  return rows.map((row) => ({
    ...row,
    events: events.get(row.id)!,
    entryCount: entryCount.get(row.id) ?? 0,
  }));
}
/** Saved entries were checked when they were written, so a null here is a broken invariant. */
export function follow(investment: { id: string; events: InvestmentEvent[] }, until?: string) {
  const result = followInvestment(investment.events, until);
  if (!result) throw new Error(`Investment ${investment.id} sells more than it holds`);
  return result;
}

export function present(row: Awaited<ReturnType<typeof loadInvestments>>[number]): Investment {
  const state = follow(row);
  const value = toMoney(state.value, row.currency);
  const cost = toMoney(state.cost, row.currency);
  return {
    id: row.id,
    name: row.name,
    symbol: row.symbol,
    type: row.type,
    currency: row.currency,
    notes: row.notes,
    quantity: plain(state.quantity),
    price: state.price && plain(state.price.toDecimalPlaces(8)),
    priceDate: state.priceDate,
    value,
    cost,
    // From the rounded figures, so what people see adds up.
    unrealizedGain: toMoney(sum([value]).minus(cost), row.currency),
    realizedGain: toMoney(state.realized, row.currency),
    dividends: toMoney(state.dividends, row.currency),
    entryCount: row.entryCount,
    version: row.version,
  };
}

async function getOne(db: Queryable, workspaceId: string, id: string) {
  const [row] = await loadInvestments(db, workspaceId, id);
  if (!row) throw notFound();
  return present(row);
}
/** Changes to one investment wait for each other, so units can never be sold twice. */
async function lock(tx: Transaction, workspaceId: string, id: string) {
  const [row] = await tx
    .select()
    .from(investments)
    .where(
      and(
        eq(investments.id, id),
        eq(investments.workspaceId, workspaceId),
        isNull(investments.deletedAt),
      ),
    )
    .for('update');
  if (!row) throw notFound();
  return row;
}
const soldTooMuch = (events: InvestmentEvent[]) => followInvestment(events) === null;

export const investmentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  const read = requireWorkspace('records:read');
  const write = requireWorkspace('records:write');
  const tags = ['investments'];

  app.get(
    '/',
    {
      preParsing: read,
      schema: {
        tags,
        summary: 'List investments with value and gains',
        params: inWorkspace,
        response: ok(investmentOverviewSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      const currency = await baseCurrency(db, workspaceId);
      const convert = createConverter(await listRates(db, workspaceId), currency);
      const items = (await loadInvestments(db, workspaceId)).map(present);
      const missing = new Set<string>();
      const total = (key: 'value' | 'cost' | 'realizedGain' | 'dividends') =>
        toMoney(
          sum(
            items.flatMap((item) => {
              const amount = convert(item[key], item.currency, today);
              if (!amount) missing.add(item.currency);
              return amount ?? [];
            }),
          ),
          currency,
        );
      const [value, cost] = [total('value'), total('cost')];
      return {
        data: {
          items,
          currency,
          total: {
            value,
            cost,
            unrealizedGain: toMoney(sum([value]).minus(cost), currency),
            realizedGain: total('realizedGain'),
            dividends: total('dividends'),
          },
          missingRates: [...missing].sort(),
        },
      };
    },
  );

  app.post(
    '/',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Add an investment',
        params: inWorkspace,
        body: createInvestmentSchema,
        response: created(investmentSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const id = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(investments)
          .values({ ...request.body, workspaceId, createdBy: userId })
          .returning({ id: investments.id });
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'investment.created',
          entityType: 'investment',
          entityId: row!.id,
          metadata: request.body,
        });
        return row!.id;
      });
      return reply.code(201).send({ data: await getOne(db, workspaceId, id) });
    },
  );

  app.patch(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Edit an investment',
        params: itemInWorkspace,
        body: updateInvestmentSchema,
        response: ok(investmentSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { version, ...changes } = request.body;
      await db.transaction(async (tx) => {
        if ((await lock(tx, workspaceId, id)).version !== version) throw outdated();
        await tx
          .update(investments)
          .set({ ...changes, version: version + 1 })
          .where(eq(investments.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'investment.updated',
          entityType: 'investment',
          entityId: id,
          metadata: changes,
        });
      });
      return { data: await getOne(db, workspaceId, id) };
    },
  );

  app.delete(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Delete an investment without entries',
        params: itemInWorkspace,
        querystring: versionQuerySchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { version } = request.query;
      await db.transaction(async (tx) => {
        if ((await lock(tx, workspaceId, id)).version !== version) throw outdated();
        const [used] = await tx
          .select({ id: investmentTransactions.id })
          .from(investmentTransactions)
          .where(eq(investmentTransactions.investmentId, id))
          .limit(1);
        if (used)
          throw new AppError(
            409,
            'HAS_ENTRIES',
            'Delete its purchases, sales and dividends first.',
          );
        await tx
          .update(investments)
          .set({ deletedAt: new Date(), version: version + 1 })
          .where(eq(investments.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'investment.deleted',
          entityType: 'investment',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/:id/entries',
    {
      preParsing: read,
      schema: {
        tags,
        summary: 'List purchases, sales, dividends and splits',
        params: itemInWorkspace,
        response: ok(z.array(investmentEntrySchema)),
      },
    },
    async (request) => {
      const { workspaceId } = currentWorkspace(request);
      const { currency } = await getOne(db, workspaceId, request.params.id);
      const rows = await db
        .select({ entry: investmentTransactions, accountName: accounts.name })
        .from(investmentTransactions)
        .leftJoin(transactions, eq(transactions.id, investmentTransactions.transactionId))
        .leftJoin(accounts, eq(accounts.id, transactions.accountId))
        .where(eq(investmentTransactions.investmentId, request.params.id))
        .orderBy(desc(investmentTransactions.occurredOn), desc(investmentTransactions.createdAt));
      return {
        data: rows.map(({ entry, accountName }) => ({
          id: entry.id,
          kind: entry.kind,
          date: entry.occurredOn,
          quantity: entry.quantity && plain(entry.quantity),
          amount: entry.amount && toMoney(entry.amount, currency),
          fees: toMoney(entry.fees, currency),
          accountName,
          note: entry.note,
        })),
      };
    },
  );

  app.post(
    '/:id/entries',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Record a purchase, sale, dividend or split',
        params: itemInWorkspace,
        headers: idempotencyHeader,
        body: createInvestmentEntrySchema,
        response: created(investmentSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { body } = request;
      const today = await todayFor(db, userId);
      if (body.date > today) throw invalid('date', 'Choose today or an earlier date');
      const kind = body.kind;
      // Fields that do not belong to this kind are ignored.
      const amount = kind === 'split' ? null : body.amount!;
      const fees = kind === 'split' ? '0' : body.fees;
      const quantity = kind === 'dividend' ? null : body.quantity;
      await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          const investment = await lock(tx, workspaceId, id);
          checkPrecision('fees', fees, investment.currency);
          if (amount) checkPrecision('amount', amount, investment.currency);
          const [loaded] = await loadInvestments(tx, workspaceId, id);
          if (soldTooMuch([...loaded!.events, { kind, date: body.date, quantity, amount, fees }])) {
            throw invalid(
              'quantity',
              kind === 'split'
                ? 'You had no units on that date'
                : 'You did not have this many units on that date',
            );
          }
          let transactionId: string | null = null;
          if (amount && body.accountId) {
            const total = kind === 'buy' ? sum([amount, fees]) : sum([amount]).minus(fees);
            if (!total.greaterThan(0)) throw invalid('fees', 'Fees take up the whole amount');
            [transactionId = null] = await addLinked(tx, request, today, {
              source: { type: 'investment', id },
              direction: kind === 'buy' ? 'out' : 'in',
              accountId: body.accountId,
              currency: investment.currency,
              accountAmount: body.accountAmount,
              // A dividend is income. The proceeds of a sale are your own money coming back.
              parts: [
                {
                  kind: kind === 'dividend' ? 'income' : 'capital',
                  amount: total.toFixed(),
                  categoryId: body.categoryId,
                },
              ],
              date: body.date,
              description: `${{ buy: 'Bought', sell: 'Sold', dividend: 'Dividend from' }[kind as 'buy']} ${investment.name}`,
            });
          }
          const [row] = await tx
            .insert(investmentTransactions)
            .values({
              workspaceId,
              investmentId: id,
              kind,
              occurredOn: body.date,
              quantity,
              amount,
              fees,
              note: body.note,
              transactionId,
              createdBy: userId,
            })
            .returning({ id: investmentTransactions.id });
          await audit(tx, request, {
            userId,
            workspaceId,
            action: `investment.${kind}`,
            entityType: 'investment',
            entityId: id,
            metadata: { ...body, transactionId },
          });
          return row!.id;
        }),
      );
      return reply.code(201).send({ data: await getOne(db, workspaceId, id) });
    },
  );

  app.delete(
    '/:id/entries/:entryId',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Delete an entry and its account side',
        params: itemInWorkspace.extend({ entryId: z.uuid() }),
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id, entryId } = request.params;
      await db.transaction(async (tx) => {
        await lock(tx, workspaceId, id);
        const [row] = await tx
          .delete(investmentTransactions)
          .where(
            and(
              eq(investmentTransactions.id, entryId),
              eq(investmentTransactions.investmentId, id),
            ),
          )
          .returning();
        if (!row) throw notFound();
        const [rest] = await loadInvestments(tx, workspaceId, id);
        if (soldTooMuch(rest!.events)) {
          throw new AppError(
            409,
            'UNITS_USED',
            'Units from this entry were sold or split later. Delete those entries first.',
          );
        }
        await removeLinked(tx, request, [row.transactionId]);
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'investment.entry_deleted',
          entityType: 'investment',
          entityId: id,
          metadata: row,
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/:id/prices',
    {
      preParsing: read,
      schema: {
        tags,
        summary: 'List prices entered by hand',
        params: itemInWorkspace,
        response: ok(z.array(priceViewSchema)),
      },
    },
    async (request) => {
      const { workspaceId } = currentWorkspace(request);
      await getOne(db, workspaceId, request.params.id);
      const rows = await db
        .select()
        .from(investmentPrices)
        .where(eq(investmentPrices.investmentId, request.params.id))
        .orderBy(desc(investmentPrices.date));
      return { data: rows.map(({ id, date, price }) => ({ id, date, price: plain(price) })) };
    },
  );

  app.put(
    '/:id/prices',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Set the price of one unit on a date',
        params: itemInWorkspace,
        body: setPriceSchema,
        response: ok(investmentSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { date, price } = request.body;
      if (date > (await todayFor(db, userId)))
        throw invalid('date', 'Choose today or an earlier date');
      await db.transaction(async (tx) => {
        await lock(tx, workspaceId, id);
        await tx
          .insert(investmentPrices)
          .values({ workspaceId, investmentId: id, date, price })
          .onConflictDoUpdate({
            target: [investmentPrices.investmentId, investmentPrices.date],
            set: { price, updatedAt: new Date() },
          });
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'investment.priced',
          entityType: 'investment',
          entityId: id,
          metadata: request.body,
        });
      });
      return { data: await getOne(db, workspaceId, id) };
    },
  );

  app.delete(
    '/:id/prices/:priceId',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Delete a price',
        params: itemInWorkspace.extend({ priceId: z.uuid() }),
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id, priceId } = request.params;
      await db.transaction(async (tx) => {
        await lock(tx, workspaceId, id);
        const [row] = await tx
          .delete(investmentPrices)
          .where(and(eq(investmentPrices.id, priceId), eq(investmentPrices.investmentId, id)))
          .returning({ date: investmentPrices.date, price: investmentPrices.price });
        if (!row) throw notFound();
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'investment.price_deleted',
          entityType: 'investment',
          entityId: id,
          metadata: row,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
