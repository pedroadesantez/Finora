import {
  createConverter,
  dueDates,
  firstDay,
  isCashFlow,
  lastDay,
  sum,
  toMoney,
} from '@finora/finance';
import { calendarSchema, monthSchema, type Calendar } from '@finora/shared';
import { and, asc, eq, gte, isNull, lte } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { savingsGoals, transactions } from '../db/schema';
import { inWorkspace, ok } from '../lib/http';
import { currentWorkspace, requireAuth, requireWorkspace } from '../plugins/auth';
import { loadBills } from './bills';
import { baseCurrency, postedFlows } from './dashboard';
import { listRates } from './exchange-rates';
import { loadOpenInvoices } from './invoices';
import { todayFor } from './ledger';

export const calendarRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preParsing', requireAuth);

  app.get(
    '/',
    {
      preParsing: requireWorkspace('records:read'),
      schema: {
        tags: ['calendar'],
        summary: 'Bills, goals, pending entries and daily totals of a month',
        params: inWorkspace,
        querystring: z.object({ month: monthSchema.optional() }),
        response: ok(calendarSchema),
      },
    },
    async (request) => {
      const { workspaceId, userId } = currentWorkspace(request);
      const today = await todayFor(db, userId);
      const month = request.query.month ?? today.slice(0, 7);
      const [from, to] = [firstDay(month), lastDay(month)];
      const currency = await baseCurrency(db, workspaceId);
      const convert = createConverter(await listRates(db, workspaceId), currency);
      const missing = new Set<string>();

      const byDay = new Map<string, { income: string[]; expenses: string[] }>();
      for (const flow of await postedFlows(db, workspaceId, from, to)) {
        if (!isCashFlow(flow.kind)) continue;
        const amount = convert(flow.amount, flow.currency, flow.date);
        if (!amount) {
          missing.add(flow.currency);
          continue;
        }
        const day = byDay.get(flow.date) ?? { income: [], expenses: [] };
        if (flow.kind === 'income') day.income.push(amount.toFixed());
        else day.expenses.push(amount.negated().toFixed());
        byDay.set(flow.date, day);
      }

      const events: Calendar['bills'] = [];
      for (const bill of await loadBills(db, workspaceId)) {
        const event = (date: string, status: Calendar['bills'][number]['status']) =>
          events.push({
            billId: bill.id,
            name: bill.name,
            kind: bill.kind,
            date,
            status,
            amount: toMoney(bill.amount, bill.currency),
            currency: bill.currency,
          });
        for (const [date, status] of bill.done) if (date >= from && date <= to) event(date, status);
        if (bill.stoppedAt) continue;
        for (const date of dueDates(bill)) {
          if (date > to) break;
          if (date >= from && !bill.doneDates.has(date))
            event(date, date < today ? 'overdue' : 'due');
        }
      }

      const inMonth = and(gte(transactions.occurredOn, from), lte(transactions.occurredOn, to));
      const pending = await db
        .select({
          transactionId: transactions.id,
          description: transactions.description,
          date: transactions.occurredOn,
          amount: transactions.amount,
          currency: transactions.currency,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.workspaceId, workspaceId),
            eq(transactions.status, 'pending'),
            isNull(transactions.deletedAt),
            inMonth,
          ),
        )
        .orderBy(asc(transactions.occurredOn), asc(transactions.createdAt));
      const invoices = (await loadOpenInvoices(db, workspaceId)).flatMap((invoice) => {
        const open = sum([invoice.total]).minus(sum(invoice.payments.map((p) => p.amount)));
        if (open.isZero() || invoice.dueDate < from || invoice.dueDate > to) return [];
        return {
          invoiceId: invoice.id,
          direction: invoice.direction,
          name: invoice.contactName,
          date: invoice.dueDate,
          amount: toMoney(open, invoice.currency),
          currency: invoice.currency,
          overdue: invoice.dueDate < today,
        };
      });
      const goals = await db
        .select({ goalId: savingsGoals.id, name: savingsGoals.name, date: savingsGoals.targetDate })
        .from(savingsGoals)
        .where(
          and(
            eq(savingsGoals.workspaceId, workspaceId),
            isNull(savingsGoals.deletedAt),
            isNull(savingsGoals.archivedAt),
            gte(savingsGoals.targetDate, from),
            lte(savingsGoals.targetDate, to),
          ),
        );
      return {
        data: {
          month,
          currency,
          days: [...byDay]
            .map(([date, day]) => ({
              date,
              income: toMoney(sum(day.income), currency),
              expenses: toMoney(sum(day.expenses), currency),
            }))
            .sort((a, b) => a.date.localeCompare(b.date)),
          bills: events.sort(
            (a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name),
          ),
          goals: goals.map((goal) => ({ ...goal, date: goal.date! })),
          pending: pending.map((entry) => ({
            ...entry,
            amount: toMoney(entry.amount, entry.currency),
          })),
          invoices,
          missingRates: [...missing].sort(),
        },
      };
    },
  );
};
