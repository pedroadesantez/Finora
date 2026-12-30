import type { FastifyRequest } from 'fastify';
import type { Queryable } from '../db/client';
import { auditLogs } from '../db/schema';

interface Entry {
  userId: string;
  action: string;
  entityType:
    | 'user'
    | 'session'
    | 'workspace'
    | 'account'
    | 'category'
    | 'category_rule'
    | 'transaction'
    | 'transfer'
    | 'exchange_rate'
    | 'budget'
    | 'goal'
    | 'bill'
    | 'investment'
    | 'asset'
    | 'loan'
    | 'business'
    | 'contact'
    | 'invoice'
    | 'workbook';
  entityId?: string;
  workspaceId?: string;
  /** Names of changed fields and similar context. Never put secrets here. */
  metadata?: Record<string, unknown>;
}

/** Pass the transaction that makes the change, so the change and its record commit together. */
export async function audit(db: Queryable, request: FastifyRequest, entry: Entry) {
  await db.insert(auditLogs).values({ ...entry, ip: request.ip });
}
