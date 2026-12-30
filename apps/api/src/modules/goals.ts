import { compare, goalProgress, negate, toMoney } from '@finora/finance';
import {
  contributionSchema,
  createContributionSchema,
  createGoalSchema,
  goalSchema,
  updateGoalSchema,
  versionQuerySchema,
  type Goal,
} from '@finora/shared';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Queryable, Transaction } from '../db/client';
import { goalContributions, savingsGoals } from '../db/schema';
import { audit } from '../lib/audit';
import { AppError, notFound } from '../lib/errors';
import { created, inWorkspace, itemInWorkspace, noContent, ok } from '../lib/http';
import { idempotencyHeader, once } from '../lib/idempotency';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { checkPrecision, invalid, outdated, todayFor } from './ledger';

export async function listGoals(
  db: Queryable,
  workspaceId: string,
  today: string,
  id?: string,
): Promise<Goal[]> {
  const rows = await db
    .select({
      goal: savingsGoals,
      saved: sql<string>`coalesce(sum(${goalContributions.amount}), 0)`,
    })
    .from(savingsGoals)
    .leftJoin(goalContributions, eq(goalContributions.goalId, savingsGoals.id))
    .where(
      and(
        eq(savingsGoals.workspaceId, workspaceId),
        isNull(savingsGoals.deletedAt),
        id ? eq(savingsGoals.id, id) : undefined,
      ),
    )
    .groupBy(savingsGoals.id)
    .orderBy(sql`${savingsGoals.targetDate} asc nulls last`, asc(savingsGoals.createdAt));
  return rows.map(({ goal, saved }) => ({
    id: goal.id,
    name: goal.name,
    target: toMoney(goal.target, goal.currency),
    currency: goal.currency,
    targetDate: goal.targetDate,
    archived: goal.archivedAt !== null,
    saved: toMoney(saved, goal.currency),
    ...goalProgress(
      { target: goal.target, saved, currency: goal.currency, targetDate: goal.targetDate },
      today,
    ),
    version: goal.version,
  }));
}

/** Changes to one goal wait for each other, so its savings can never drop below zero. */
async function lockGoal(tx: Transaction, workspaceId: string, id: string) {
  const [goal] = await tx
    .select()
    .from(savingsGoals)
    .where(
      and(
        eq(savingsGoals.id, id),
        eq(savingsGoals.workspaceId, workspaceId),
        isNull(savingsGoals.deletedAt),
      ),
    )
    .for('update');
  if (!goal) throw notFound();
  return goal;
}

async function savedFor(tx: Transaction, goalId: string) {
  const [row] = await tx
    .select({ saved: sql<string>`coalesce(sum(${goalContributions.amount}), 0)` })
    .from(goalContributions)
    .where(eq(goalContributions.goalId, goalId));
  return row!.saved;
}

export const goalRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);
  const read = requireWorkspace('records:read');
  const write = requireWorkspace('records:write');

  app.get(
    '/',
    {
      preParsing: read,
      schema: {
        tags: ['goals'],
        summary: 'List savings goals',
        params: inWorkspace,
        response: ok(z.array(goalSchema)),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      return { data: await listGoals(db, workspaceId, await todayFor(db, userId)) };
    },
  );

  app.post(
    '/',
    {
      preParsing: write,
      schema: {
        tags: ['goals'],
        summary: 'Add a savings goal',
        params: inWorkspace,
        body: createGoalSchema,
        response: created(goalSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { body } = request;
      const today = await todayFor(db, userId);
      checkPrecision('target', body.target, body.currency);
      if (body.targetDate && body.targetDate <= today)
        throw invalid('targetDate', 'Choose a date after today');
      const id = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(savingsGoals)
          .values({ ...body, workspaceId, createdBy: userId })
          .returning({ id: savingsGoals.id });
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'goal.created',
          entityType: 'goal',
          entityId: row!.id,
          metadata: body,
        });
        return row!.id;
      });
      const [goal] = await listGoals(db, workspaceId, today, id);
      return reply.code(201).send({ data: goal! });
    },
  );

  app.patch(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['goals'],
        summary: 'Edit, archive or restore a goal',
        params: itemInWorkspace,
        body: updateGoalSchema,
        response: ok(goalSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { version, archived, ...changes } = request.body;
      const today = await todayFor(db, userId);
      await db.transaction(async (tx) => {
        const goal = await lockGoal(tx, workspaceId, id);
        if (goal.version !== version) throw outdated();
        if (changes.target) checkPrecision('target', changes.target, goal.currency);
        if (
          changes.targetDate &&
          changes.targetDate !== goal.targetDate &&
          changes.targetDate <= today
        ) {
          throw invalid('targetDate', 'Choose a date after today');
        }
        await tx
          .update(savingsGoals)
          .set({
            ...changes,
            ...(archived !== undefined && { archivedAt: archived ? new Date() : null }),
            version: version + 1,
          })
          .where(eq(savingsGoals.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'goal.updated',
          entityType: 'goal',
          entityId: id,
          metadata: { ...changes, archived },
        });
      });
      const [goal] = await listGoals(db, workspaceId, today, id);
      if (!goal) throw notFound();
      return { data: goal };
    },
  );

  app.delete(
    '/:id',
    {
      preParsing: write,
      schema: {
        tags: ['goals'],
        summary: 'Delete a goal',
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
        const goal = await lockGoal(tx, workspaceId, id);
        if (goal.version !== version) throw outdated();
        await tx
          .update(savingsGoals)
          .set({ deletedAt: new Date(), version: version + 1 })
          .where(eq(savingsGoals.id, id));
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'goal.deleted',
          entityType: 'goal',
          entityId: id,
        });
      });
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/:id/contributions',
    {
      preParsing: read,
      schema: {
        tags: ['goals'],
        summary: 'List what was set aside for a goal',
        params: itemInWorkspace,
        response: ok(z.array(contributionSchema)),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const [goal] = await listGoals(db, workspaceId, await todayFor(db, userId), id);
      if (!goal) throw notFound();
      const rows = await db
        .select({
          id: goalContributions.id,
          amount: goalContributions.amount,
          date: goalContributions.occurredOn,
          note: goalContributions.note,
        })
        .from(goalContributions)
        .where(eq(goalContributions.goalId, id))
        .orderBy(desc(goalContributions.occurredOn), desc(goalContributions.createdAt));
      return { data: rows.map((row) => ({ ...row, amount: toMoney(row.amount, goal.currency) })) };
    },
  );

  app.post(
    '/:id/contributions',
    {
      preParsing: write,
      schema: {
        tags: ['goals'],
        summary: 'Set money aside for a goal, or take it back',
        params: itemInWorkspace,
        headers: idempotencyHeader,
        body: createContributionSchema,
        response: created(goalSchema),
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id } = request.params;
      const { direction, amount, date, note } = request.body;
      const today = await todayFor(db, userId);
      if (date > today) throw invalid('date', 'Choose today or an earlier date');
      await db.transaction((tx) =>
        once(tx, request, workspaceId, async () => {
          const goal = await lockGoal(tx, workspaceId, id);
          if (goal.archivedAt)
            throw new AppError(409, 'GOAL_ARCHIVED', `Restore the goal “${goal.name}” first.`);
          checkPrecision('amount', amount, goal.currency);
          if (direction === 'take' && compare(amount, await savedFor(tx, id)) > 0) {
            throw invalid('amount', 'This is more than you have set aside');
          }
          const [row] = await tx
            .insert(goalContributions)
            .values({
              workspaceId,
              goalId: id,
              occurredOn: date,
              note,
              createdBy: userId,
              amount: direction === 'take' ? negate(amount) : amount,
            })
            .returning({ id: goalContributions.id });
          await audit(tx, request, {
            userId,
            workspaceId,
            action: 'goal.contributed',
            entityType: 'goal',
            entityId: id,
            metadata: request.body,
          });
          return row!.id;
        }),
      );
      const [goal] = await listGoals(db, workspaceId, today, id);
      if (!goal) throw notFound();
      return reply.code(201).send({ data: goal });
    },
  );

  app.delete(
    '/:id/contributions/:contributionId',
    {
      preParsing: write,
      schema: {
        tags: ['goals'],
        summary: 'Remove a contribution entered by mistake',
        params: itemInWorkspace.extend({ contributionId: z.uuid() }),
        response: noContent,
      },
    },
    async (request, reply) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const { id, contributionId } = request.params;
      await db.transaction(async (tx) => {
        await lockGoal(tx, workspaceId, id);
        const [row] = await tx
          .delete(goalContributions)
          .where(and(eq(goalContributions.id, contributionId), eq(goalContributions.goalId, id)))
          .returning({ amount: goalContributions.amount, date: goalContributions.occurredOn });
        if (!row) throw notFound();
        if (compare(await savedFor(tx, id), '0') < 0) {
          throw new AppError(
            409,
            'NEGATIVE_SAVINGS',
            'Money was taken out after this, so removing it would leave less than zero.',
          );
        }
        await audit(tx, request, {
          userId,
          workspaceId,
          action: 'goal.contribution_removed',
          entityType: 'goal',
          entityId: id,
          metadata: row,
        });
      });
      return reply.code(204).send(null);
    },
  );
};
