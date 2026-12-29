import {
  budgetProgress,
  cashFlow,
  createConverter,
  firstDay,
  lastDay,
  sum,
  toMoney,
} from '@finora/finance';
import {
  budgetOverviewSchema,
  monthSchema,
  setBudgetSchema,
  type BudgetOverview,
} from '@finora/shared';
import { and, desc, eq, lte } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable } from '../db/client';
import { budgets, categories } from '../db/schema';
import { audit } from '../lib/audit';
import { inWorkspace, noContent, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { baseCurrency, postedFlows } from './dashboard';
import { listRates } from './exchange-rates';
import { checkCategory, checkPrecision, todayFor } from './ledger';

/** Budgets and spending of one month, in the main currency. */
export async function budgetOverview(
  db: Queryable,
  workspaceId: string,
  month: string,
  today: string,
): Promise<BudgetOverview> {
  const currency = await baseCurrency(db, workspaceId);
  const convert = createConverter(await listRates(db, workspaceId), currency);
  // The latest row up to this month decides each category's budget.
  const rows = await db
    .selectDistinctOn([budgets.categoryId], {
      categoryId: budgets.categoryId,
      amount: budgets.amount,
      currency: budgets.currency,
    })
    .from(budgets)
    .where(and(eq(budgets.workspaceId, workspaceId), lte(budgets.startsOn, firstDay(month))))
    .orderBy(budgets.categoryId, desc(budgets.startsOn));
  const names = new Map(
    (
      await db
        .select({ id: categories.id, name: categories.name })
        .from(categories)
        .where(eq(categories.workspaceId, workspaceId))
    ).map((c) => [c.id, c.name]),
  );
  const flow = cashFlow(
    await postedFlows(db, workspaceId, firstDay(month), lastDay(month)),
    [month],
    currency,
    convert,
  );
  const spending = flow.spendingIn(month);
  const spentOn = new Map(spending.map((s) => [s.categoryId, s.amount]));
  const missing = new Set(flow.missing);
  const rateDate = lastDay(month) < today ? lastDay(month) : today;
  const items: BudgetOverview['items'] = [];
  for (const row of rows) {
    if (!row.amount) continue;
    // Budgets keep the currency they were set in, in case the main currency changes later.
    const converted = convert(row.amount, row.currency, rateDate);
    if (!converted) {
      missing.add(row.currency);
      continue;
    }
    const amount = toMoney(converted, currency);
    const spent = spentOn.get(row.categoryId) ?? toMoney('0', currency);
    items.push({
      categoryId: row.categoryId,
      name: names.get(row.categoryId)!,
      amount,
      spent,
      ...budgetProgress(amount, spent, currency),
    });
  }
  items.sort((a, b) => b.used - a.used || a.name.localeCompare(b.name));
  const amount = toMoney(sum(items.map((i) => i.amount)), currency);
  const spent = toMoney(sum(items.map((i) => i.spent)), currency);
  const budgeted = new Set<string | null>(items.map((i) => i.categoryId));
  return {
    month,
    currency,
    items,
    total: { amount, spent, ...budgetProgress(amount, spent, currency) },
    unbudgeted: spending
      .filter((s) => !budgeted.has(s.categoryId))
      .map((s) => ({ ...s, name: s.categoryId ? (names.get(s.categoryId) ?? null) : null })),
    missingRates: [...missing].sort(),
  };
}

export const budgetRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);

  app.get(
    '/',
    {
      preHandler: requireWorkspace('records:read'),
      schema: {
        tags: ['budgets'],
        summary: 'Budgets and spending for a month',
        params: inWorkspace,
        querystring: z.object({ month: monthSchema.optional() }),
        response: ok(budgetOverviewSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      return {
        data: await budgetOverview(
          db,
          workspaceId,
          request.query.month ?? today.slice(0, 7),
          today,
        ),
      };
    },
  );

  app.put(
    '/',
    {
      preHandler: requireWorkspace('records:write'),
      schema: {
        tags: ['budgets'],
        summary: 'Set or end the budget of a category from a month on',
        params: inWorkspace,
        body: setBudgetSchema,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { categoryId, month, amount } = request.body;
      await db.transaction(async (tx) => {
        const currency = await baseCurrency(tx, workspaceId);
        if (amount) checkPrecision('amount', amount, currency);
        // An archived category may still end its budget, but not get a new one.
        await checkCategory(tx, workspaceId, categoryId, 'expense', amount ? null : categoryId);
        const [row] = await tx
          .insert(budgets)
          .values({ workspaceId, categoryId, startsOn: firstDay(month), amount, currency })
          .onConflictDoUpdate({
            target: [budgets.workspaceId, budgets.categoryId, budgets.startsOn],
            set: { amount, currency, updatedAt: new Date() },
          })
          .returning({ id: budgets.id });
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'budget.set',
          entityType: 'budget',
          entityId: row!.id,
          metadata: request.body,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
