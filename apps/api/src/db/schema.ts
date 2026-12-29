import { sql } from 'drizzle-orm';
import {
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => at('created_at').notNull().defaultNow();
const updatedAt = () =>
  at('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const themeEnum = pgEnum('theme', ['system', 'light', 'dark']);
export const tokenPurposeEnum = pgEnum('token_purpose', ['verify_email', 'reset_password']);
export const workspaceKindEnum = pgEnum('workspace_kind', ['personal', 'shared']);
export const roleEnum = pgEnum('workspace_role', ['owner', 'admin', 'editor', 'viewer']);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    displayName: text('display_name').notNull(),
    emailVerifiedAt: at('email_verified_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    uniqueIndex('users_email_key').on(t.email),
    check('users_email_lowercase', sql`${t.email} = lower(${t.email})`),
  ],
);

export const userSettings = pgTable(
  'user_settings',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull().default('en-US'),
    timezone: text('timezone').notNull().default('UTC'),
    theme: themeEnum('theme').notNull().default('system'),
    weekStartsOn: smallint('week_starts_on').notNull().default(1),
    updatedAt: updatedAt(),
  },
  (t) => [check('user_settings_week_start', sql`${t.weekStartsOn} in (0, 1, 6)`)],
);

/** Only a SHA-256 of the cookie value is stored, so a database leak does not leak live sessions. */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    userAgent: text('user_agent'),
    ip: text('ip'),
    createdAt: createdAt(),
    lastSeenAt: at('last_seen_at').notNull().defaultNow(),
    expiresAt: at('expires_at').notNull(),
  },
  (t) => [
    uniqueIndex('sessions_token_hash_key').on(t.tokenHash),
    index('sessions_user_id_idx').on(t.userId),
    index('sessions_expires_at_idx').on(t.expiresAt),
  ],
);

/** Single-use links sent by email. */
export const authTokens = pgTable(
  'auth_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: tokenPurposeEnum('purpose').notNull(),
    tokenHash: text('token_hash').notNull(),
    createdAt: createdAt(),
    expiresAt: at('expires_at').notNull(),
    usedAt: at('used_at'),
  },
  (t) => [
    uniqueIndex('auth_tokens_token_hash_key').on(t.tokenHash),
    index('auth_tokens_user_purpose_idx').on(t.userId, t.purpose),
  ],
);

/** Attempt counters shared by every API instance. Keys are hashed. */
export const authThrottles = pgTable('auth_throttles', {
  key: text('key').primaryKey(),
  attempts: integer('attempts').notNull().default(1),
  resetsAt: at('resets_at').notNull(),
});

export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    kind: workspaceKindEnum('kind').notNull(),
    baseCurrency: char('base_currency', { length: 3 }).notNull(),
    country: char('country', { length: 2 }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    uniqueIndex('workspaces_one_personal_per_user')
      .on(t.createdBy)
      .where(sql`${t.kind} = 'personal' and ${t.deletedAt} is null`),
    check('workspaces_base_currency_format', sql`${t.baseCurrency} ~ '^[A-Z]{3}$'`),
  ],
);

export const workspaceMemberships = pgTable(
  'workspace_memberships',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: roleEnum('role').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index('workspace_memberships_user_id_idx').on(t.userId),
    uniqueIndex('workspace_memberships_one_owner')
      .on(t.workspaceId)
      .where(sql`${t.role} = 'owner'`),
  ],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    ip: text('ip'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_logs_workspace_created_idx').on(t.workspaceId, t.createdAt),
    index('audit_logs_user_created_idx').on(t.userId, t.createdAt),
  ],
);

const workspaceId = () =>
  uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'restrict' });
const createdBy = () => uuid('created_by').references(() => users.id, { onDelete: 'set null' });
const money = (name: string) => numeric(name, { precision: 19, scale: 4 });
/** Raised by every edit. An edit that names an old version is refused. */
const version = () => integer('version').notNull().default(1);

export const accountClassEnum = pgEnum('account_class', ['asset', 'liability']);
export const categoryKindEnum = pgEnum('category_kind', ['expense', 'income']);
export const entryKindEnum = pgEnum('entry_kind', ['expense', 'income', 'refund', 'transfer']);
export const entryStatusEnum = pgEnum('entry_status', ['posted', 'pending']);

/** Reference data, filled by migrations. */
export const accountTypes = pgTable('account_types', {
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  class: accountClassEnum('class').notNull(),
});

/** Balances are never stored: they are the opening balance plus posted transactions. */
export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    type: text('type_code')
      .notNull()
      .references(() => accountTypes.code),
    name: text('name').notNull(),
    institution: text('institution'),
    currency: char('currency', { length: 3 }).notNull(),
    openingBalance: money('opening_balance').notNull(),
    openingDate: date('opening_date').notNull(),
    version: version(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: at('archived_at'),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    index('accounts_workspace_idx').on(t.workspaceId),
    // Lets transactions prove that their workspace and currency match the account.
    unique('accounts_identity').on(t.id, t.workspaceId, t.currency),
    unique('accounts_workspace_identity').on(t.id, t.workspaceId),
    check('accounts_currency_format', sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export const categories = pgTable(
  'categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    kind: categoryKindEnum('kind').notNull(),
    name: text('name').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: at('archived_at'),
  },
  (t) => [
    unique('categories_identity').on(t.id, t.workspaceId),
    uniqueIndex('categories_name_key').on(t.workspaceId, t.kind, sql`lower(${t.name})`),
  ],
);

/** Ties the two entries of a transfer together. Amounts and dates live on the entries. */
export const transfers = pgTable(
  'transfers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    version: version(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    index('transfers_workspace_idx').on(t.workspaceId),
    unique('transfers_identity').on(t.id, t.workspaceId),
  ],
);

export const transactions = pgTable(
  'transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    accountId: uuid('account_id').notNull(),
    categoryId: uuid('category_id'),
    transferId: uuid('transfer_id'),
    kind: entryKindEnum('kind').notNull(),
    status: entryStatusEnum('status').notNull(),
    occurredOn: date('occurred_on').notNull(),
    /** Signed effect on the account balance. */
    amount: money('amount').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    description: text('description').notNull(),
    notes: text('notes'),
    version: version(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    foreignKey({
      name: 'transactions_account_fk',
      columns: [t.accountId, t.workspaceId, t.currency],
      foreignColumns: [accounts.id, accounts.workspaceId, accounts.currency],
    }),
    foreignKey({
      name: 'transactions_category_fk',
      columns: [t.categoryId, t.workspaceId],
      foreignColumns: [categories.id, categories.workspaceId],
    }),
    foreignKey({
      name: 'transactions_transfer_fk',
      columns: [t.transferId, t.workspaceId],
      foreignColumns: [transfers.id, transfers.workspaceId],
    }),
    check(
      'transactions_amount_direction',
      sql`case ${t.kind} when 'expense' then ${t.amount} < 0 when 'transfer' then ${t.amount} <> 0 else ${t.amount} > 0 end`,
    ),
    check(
      'transactions_transfer_link',
      sql`(${t.kind} = 'transfer') = (${t.transferId} is not null)`,
    ),
    check(
      'transactions_transfer_category',
      sql`${t.transferId} is null or ${t.categoryId} is null`,
    ),
    index('transactions_workspace_date_idx')
      .on(t.workspaceId, t.occurredOn, t.id)
      .where(sql`${t.deletedAt} is null`),
    index('transactions_account_date_idx')
      .on(t.accountId, t.occurredOn)
      .where(sql`${t.deletedAt} is null`),
    index('transactions_category_idx').on(t.categoryId),
    unique('transactions_identity').on(t.id, t.workspaceId),
    // At most one entry out and one entry in per transfer.
    uniqueIndex('transactions_transfer_out')
      .on(t.transferId)
      .where(sql`${t.amount} < 0`),
    uniqueIndex('transactions_transfer_in')
      .on(t.transferId)
      .where(sql`${t.amount} > 0`),
  ],
);

export const exchangeRates = pgTable(
  'exchange_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    fromCurrency: char('from_currency', { length: 3 }).notNull(),
    toCurrency: char('to_currency', { length: 3 }).notNull(),
    rate: numeric('rate', { precision: 20, scale: 10 }).notNull(),
    date: date('rate_date').notNull(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('exchange_rates_day_key').on(t.workspaceId, t.fromCurrency, t.toCurrency, t.date),
    check('exchange_rates_positive', sql`${t.rate} > 0`),
    check('exchange_rates_different', sql`${t.fromCurrency} <> ${t.toCurrency}`),
  ],
);

/** Remembers create requests for a week, so a repeated submission cannot record money twice. */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    key: uuid('key').notNull(),
    requestHash: text('request_hash').notNull(),
    resourceId: uuid('resource_id'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.key] }),
    index('idempotency_keys_created_idx').on(t.createdAt),
  ],
);

export const billKindEnum = pgEnum('bill_kind', ['bill', 'subscription']);
export const repeatUnitEnum = pgEnum('repeat_unit', ['once', 'week', 'month', 'year']);
export const billPaymentStatusEnum = pgEnum('bill_payment_status', ['paid', 'skipped']);
export const notificationTypeEnum = pgEnum('notification_type', [
  'bill_due',
  'bill_overdue',
  'budget_near',
  'budget_over',
  'goal_reached',
]);

/** A row sets the amount from its month on, until a later row. Past months keep their budgets. */
export const budgets = pgTable(
  'budgets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    categoryId: uuid('category_id').notNull(),
    /** First day of the month. */
    startsOn: date('starts_on').notNull(),
    /** Null ends the budget. */
    amount: money('amount'),
    currency: char('currency', { length: 3 }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: 'budgets_category_fk',
      columns: [t.categoryId, t.workspaceId],
      foreignColumns: [categories.id, categories.workspaceId],
    }),
    unique('budgets_month_key').on(t.workspaceId, t.categoryId, t.startsOn),
    check('budgets_amount_positive', sql`${t.amount} > 0`),
    check('budgets_first_of_month', sql`extract(day from ${t.startsOn}) = 1`),
  ],
);

export const savingsGoals = pgTable(
  'savings_goals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    target: money('target').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    targetDate: date('target_date'),
    version: version(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: at('archived_at'),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    index('savings_goals_workspace_idx').on(t.workspaceId),
    unique('savings_goals_identity').on(t.id, t.workspaceId),
    check('savings_goals_target_positive', sql`${t.target} > 0`),
  ],
);

/** Money set aside for a goal. It earmarks money and never moves an account balance. */
export const goalContributions = pgTable(
  'goal_contributions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    goalId: uuid('goal_id').notNull(),
    /** Negative when money is taken back out. */
    amount: money('amount').notNull(),
    occurredOn: date('occurred_on').notNull(),
    note: text('note'),
    createdBy: createdBy(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'goal_contributions_goal_fk',
      columns: [t.goalId, t.workspaceId],
      foreignColumns: [savingsGoals.id, savingsGoals.workspaceId],
    }),
    index('goal_contributions_goal_idx').on(t.goalId, t.occurredOn),
    check('goal_contributions_not_zero', sql`${t.amount} <> 0`),
  ],
);

/** Bills and subscriptions: expected payments. Money is recorded only when someone confirms one. */
export const bills = pgTable(
  'bills',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    kind: billKindEnum('kind').notNull(),
    name: text('name').notNull(),
    amount: money('amount').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    /** The usual account, offered when paying. */
    accountId: uuid('account_id'),
    categoryId: uuid('category_id'),
    /** Due dates are counted from here. */
    firstDue: date('first_due').notNull(),
    unit: repeatUnitEnum('repeat_unit').notNull(),
    every: smallint('repeat_every').notNull().default(1),
    endsOn: date('ends_on'),
    remindDays: smallint('remind_days').notNull().default(3),
    notes: text('notes'),
    version: version(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    stoppedAt: at('stopped_at'),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    index('bills_workspace_idx').on(t.workspaceId),
    unique('bills_identity').on(t.id, t.workspaceId),
    foreignKey({
      name: 'bills_account_fk',
      columns: [t.accountId, t.workspaceId],
      foreignColumns: [accounts.id, accounts.workspaceId],
    }),
    foreignKey({
      name: 'bills_category_fk',
      columns: [t.categoryId, t.workspaceId],
      foreignColumns: [categories.id, categories.workspaceId],
    }),
    check('bills_amount_positive', sql`${t.amount} > 0`),
    check(
      'bills_repeat_range',
      sql`${t.every} between 1 and 52 and ${t.remindDays} between 0 and 60`,
    ),
    check('bills_end_after_start', sql`${t.endsOn} >= ${t.firstDue}`),
    check('bills_subscription_repeats', sql`${t.kind} <> 'subscription' or ${t.unit} <> 'once'`),
  ],
);

/** A due date that was paid or skipped. At most one row per bill and date, so none is paid twice. */
export const billPayments = pgTable(
  'bill_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    billId: uuid('bill_id').notNull(),
    dueDate: date('due_date').notNull(),
    status: billPaymentStatusEnum('status').notNull(),
    transactionId: uuid('transaction_id'),
    createdBy: createdBy(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'bill_payments_bill_fk',
      columns: [t.billId, t.workspaceId],
      foreignColumns: [bills.id, bills.workspaceId],
    }),
    foreignKey({
      name: 'bill_payments_transaction_fk',
      columns: [t.transactionId, t.workspaceId],
      foreignColumns: [transactions.id, transactions.workspaceId],
    }),
    unique('bill_payments_due_key').on(t.billId, t.dueDate),
    uniqueIndex('bill_payments_transaction_key').on(t.transactionId),
    check(
      'bill_payments_skipped_without_money',
      sql`${t.status} = 'paid' or ${t.transactionId} is null`,
    ),
  ],
);

export interface NotificationData {
  name: string;
  date: string | null;
  amount: string | null;
  currency: string | null;
}
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: notificationTypeEnum('type').notNull(),
    /** Names the event, so nobody hears about the same one twice. */
    eventKey: text('event_key').notNull(),
    data: jsonb('data').$type<NotificationData>().notNull(),
    readAt: at('read_at'),
    createdAt: createdAt(),
  },
  (t) => [unique('notifications_event_key').on(t.userId, t.workspaceId, t.eventKey)],
);
