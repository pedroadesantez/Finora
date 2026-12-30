import { matchRule, normalize, suggestRules, toMoney } from '@finora/finance';
import {
  appliedRulesSchema,
  applyRulesSchema,
  categoryRuleInputSchema,
  categoryRuleSchema,
  MAX_RULE_MATCHES,
  MAX_RULES,
  ruleMatchSchema,
  ruleSuggestionSchema,
} from '@finora/shared';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import { accounts, categories, categoryRules, transactions } from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { invalid, lockAccounts } from './ledger';

/** Entries to learn from. Older habits say little about today. */
const LEARN_FROM = 2000;
const MAX_SUGGESTIONS = 5;

const list = (db: Queryable, workspaceId: string, id?: string) =>
  db
    .select({
      id: categoryRules.id,
      match: categoryRules.match,
      kind: categoryRules.kind,
      categoryId: categoryRules.categoryId,
      categoryName: categories.name,
      categoryArchived: sql<boolean>`${categories.archivedAt} is not null`,
    })
    .from(categoryRules)
    .innerJoin(categories, eq(categories.id, categoryRules.categoryId))
    .where(
      and(eq(categoryRules.workspaceId, workspaceId), id ? eq(categoryRules.id, id) : undefined),
    )
    .orderBy(categoryRules.matchKey, categoryRules.kind);
const active = async (db: Queryable, workspaceId: string) =>
  (await list(db, workspaceId)).filter((rule) => !rule.categoryArchived);
const sideOf = (kind: string) => (kind === 'income' ? 'income' : 'expense');

/** Entries without a category that people can edit themselves, in accounts that are in use. */
const uncategorized = (workspaceId: string) =>
  and(
    eq(transactions.workspaceId, workspaceId),
    isNull(transactions.deletedAt),
    isNull(transactions.categoryId),
    inArray(transactions.kind, ['income', 'expense', 'refund']),
    isNull(transactions.investmentId),
    isNull(transactions.assetId),
    isNull(transactions.loanId),
    isNull(transactions.invoiceId),
  );

async function uniqueMatch<T>(work: Promise<T>) {
  try {
    return await work;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string } }).cause;
    if (cause?.constraint !== 'category_rules_match_key') throw error;
    throw new AppError(409, 'RULE_EXISTS', 'You already have a rule for this text.', {
      match: 'You already have a rule for this text',
    });
  }
}
async function valuesFor(
  tx: Transaction,
  workspaceId: string,
  body: z.output<typeof categoryRuleInputSchema>,
) {
  const [category] = await tx
    .select()
    .from(categories)
    .where(and(eq(categories.id, body.categoryId), eq(categories.workspaceId, workspaceId)))
    .for('share');
  if (!category || category.archivedAt) {
    throw invalid('categoryId', 'Choose a category from the list');
  }
  const matchKey = normalize(body.match);
  if (matchKey.length < 2) throw invalid('match', 'Enter at least 2 characters');
  return { ...body, matchKey, kind: category.kind };
}

export const categoryRuleRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  const read = requireWorkspace('records:read');
  const write = requireWorkspace('records:write');
  const tags = ['category rules'];

  app.get(
    '/',
    {
      preParsing: read,
      schema: {
        tags,
        summary: 'List the rules that choose categories',
        params: inWorkspace,
        response: ok(z.array(categoryRuleSchema)),
      },
    },
    async (request) => ({ data: await list(db, currentWorkspace(request).workspaceId) }),
  );

  app.get(
    '/suggestions',
    {
      preParsing: read,
      schema: {
        tags,
        summary: 'Rules worth adding, found in your own entries',
        params: inWorkspace,
        response: ok(z.array(ruleSuggestionSchema)),
      },
    },
    async (request) => {
      const { workspaceId } = currentWorkspace(request);
      const entries = await db
        .select({
          description: transactions.description,
          kind: transactions.kind,
          categoryId: transactions.categoryId,
          categoryName: categories.name,
        })
        .from(transactions)
        .innerJoin(categories, eq(categories.id, transactions.categoryId))
        .where(
          and(
            eq(transactions.workspaceId, workspaceId),
            isNull(transactions.deletedAt),
            isNotNull(transactions.categoryId),
            isNull(categories.archivedAt),
          ),
        )
        .orderBy(desc(transactions.occurredOn), desc(transactions.createdAt))
        .limit(LEARN_FROM);
      const names = new Map(entries.map((e) => [e.categoryId!, e.categoryName]));
      const found = suggestRules(
        entries.map((e) => ({ ...e, kind: sideOf(e.kind), categoryId: e.categoryId! })),
        await list(db, workspaceId),
      );
      return {
        data: found
          .filter((s) => s.match.length <= 80)
          .slice(0, MAX_SUGGESTIONS)
          .map((s) => ({ ...s, categoryName: names.get(s.categoryId)! })),
      };
    },
  );

  app.get(
    '/matches',
    {
      preParsing: read,
      schema: {
        tags,
        summary: 'Entries without a category that a rule applies to',
        params: inWorkspace,
        response: ok(z.array(ruleMatchSchema)),
      },
    },
    async (request) => {
      const { workspaceId } = currentWorkspace(request);
      const rules = await active(db, workspaceId);
      if (rules.length === 0) return { data: [] };
      const rows = await db
        .select({
          id: transactions.id,
          date: transactions.occurredOn,
          description: transactions.description,
          kind: transactions.kind,
          accountName: accounts.name,
          amount: transactions.amount,
          currency: transactions.currency,
        })
        .from(transactions)
        .innerJoin(accounts, eq(accounts.id, transactions.accountId))
        .where(and(uncategorized(workspaceId), isNull(accounts.archivedAt)))
        .orderBy(desc(transactions.occurredOn), desc(transactions.createdAt), transactions.id);
      return {
        data: rows
          .flatMap(({ kind, ...row }) => {
            const rule = matchRule(rules, row.description, sideOf(kind));
            return rule
              ? {
                  ...row,
                  amount: toMoney(row.amount, row.currency),
                  categoryId: rule.categoryId,
                  categoryName: rule.categoryName,
                }
              : [];
          })
          .slice(0, MAX_RULE_MATCHES),
      };
    },
  );

  app.post(
    '/apply',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Give entries the category of their rule. Entries that changed since are skipped',
        params: inWorkspace,
        body: applyRulesSchema,
        response: ok(appliedRulesSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const wanted = new Map(request.body.entries.map((e) => [e.id, e.categoryId]));
      const changed = await db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(transactions)
          .where(and(uncategorized(workspaceId), inArray(transactions.id, [...wanted.keys()])))
          // Always in the same order, so two requests cannot wait for each other.
          .orderBy(transactions.id)
          .for('update');
        if (rows.length === 0) return 0;
        const use = await lockAccounts(
          tx,
          workspaceId,
          rows.map((row) => row.accountId),
        );
        rows.forEach((row) => use(row.accountId, 'accountId'));
        const rules = await active(tx, workspaceId);
        let count = 0;
        for (const row of rows) {
          const rule = matchRule(rules, row.description, sideOf(row.kind));
          // Only what the person was shown. A rule may have changed in another window.
          if (!rule || rule.categoryId !== wanted.get(row.id)) continue;
          await tx
            .update(transactions)
            .set({ categoryId: rule.categoryId, version: row.version + 1 })
            .where(eq(transactions.id, row.id));
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'transaction.categorized',
            entityType: 'transaction',
            entityId: row.id,
            metadata: { categoryId: rule.categoryId, ruleId: rule.id, match: rule.match },
          });
          count++;
        }
        return count;
      });
      return { data: { changed } };
    },
  );

  app.post(
    '/',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Add a rule',
        params: inWorkspace,
        body: categoryRuleInputSchema,
        response: created(categoryRuleSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const id = await uniqueMatch(
        db.transaction(async (tx) => {
          if (
            (await tx.$count(categoryRules, eq(categoryRules.workspaceId, workspaceId))) >=
            MAX_RULES
          ) {
            throw new AppError(409, 'TOO_MANY', `You can have up to ${MAX_RULES} rules.`);
          }
          const values = await valuesFor(tx, workspaceId, request.body);
          const [row] = await tx
            .insert(categoryRules)
            .values({ ...values, workspaceId, createdBy: userId })
            .returning({ id: categoryRules.id });
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'category_rule.created',
            entityType: 'category_rule',
            entityId: row!.id,
            metadata: request.body,
          });
          return row!.id;
        }),
      );
      const [rule] = await list(db, workspaceId, id);
      return reply.code(201).send({ data: rule! });
    },
  );

  app.put(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Change a rule. Entries keep the category they have',
        params: itemInWorkspace,
        body: categoryRuleInputSchema,
        response: ok(categoryRuleSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      await uniqueMatch(
        db.transaction(async (tx) => {
          const values = await valuesFor(tx, workspaceId, request.body);
          const [row] = await tx
            .update(categoryRules)
            .set(values)
            .where(and(eq(categoryRules.id, id), eq(categoryRules.workspaceId, workspaceId)))
            .returning({ id: categoryRules.id });
          if (!row) throw notFound();
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'category_rule.updated',
            entityType: 'category_rule',
            entityId: id,
            metadata: request.body,
          });
        }),
      );
      const [rule] = await list(db, workspaceId, id);
      return { data: rule! };
    },
  );

  app.delete(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags,
        summary: 'Delete a rule. Entries keep the category they have',
        params: itemInWorkspace,
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      await db.transaction(async (tx) => {
        const [row] = await tx
          .delete(categoryRules)
          .where(and(eq(categoryRules.id, id), eq(categoryRules.workspaceId, workspaceId)))
          .returning({ match: categoryRules.match });
        if (!row) throw notFound();
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'category_rule.deleted',
          entityType: 'category_rule',
          entityId: id,
          metadata: row,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
