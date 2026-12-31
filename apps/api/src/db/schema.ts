import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  customType,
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
export const workspaceKindEnum = pgEnum('workspace_kind', ['personal', 'shared', 'business']);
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
    emailReminders: boolean('email_reminders').notNull().default(false),
    /** The last day, by their own calendar, on which was checked what to remind them of. */
    remindedOn: date('reminded_on'),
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

/** Two-step sign-in. It is on once a first code was confirmed. */
export const twoStep = pgTable('two_step', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** Encrypted with SECRET_KEY, because the server needs it to check codes. */
  secret: text('secret').notNull(),
  confirmedAt: at('confirmed_at'),
  /** The 30 seconds of the last code used. Neither it nor an earlier one works again. */
  lastStep: integer('last_step'),
  createdAt: createdAt(),
});

/** For signing in without the phone. Each works once, and only a keyed hash is stored. */
export const recoveryCodes = pgTable(
  'recovery_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: at('used_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('recovery_codes_user_code_key').on(t.userId, t.codeHash)],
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
export const entryKindEnum = pgEnum('entry_kind', [
  'expense',
  'income',
  'refund',
  'transfer',
  'capital',
  'contribution',
  'withdrawal',
]);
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
    /** What spending in it is for. Empty until someone decides. */
    purpose: text('purpose', { enum: ['need', 'want', 'future'] }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: at('archived_at'),
  },
  (t) => [
    check(
      'categories_purpose',
      sql`${t.purpose} is null or (${t.kind} = 'expense' and ${t.purpose} in ('need', 'want', 'future'))`,
    ),
    unique('categories_identity').on(t.id, t.workspaceId),
    uniqueIndex('categories_name_key').on(t.workspaceId, t.kind, sql`lower(${t.name})`),
  ],
);

/** Chooses a category from words in a description. Its kind is that of its category. */
export const categoryRules = pgTable(
  'category_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    match: text('match').notNull(),
    /** Without capitals and accents, for comparing. */
    matchKey: text('match_key').notNull(),
    kind: categoryKindEnum('kind').notNull(),
    categoryId: uuid('category_id').notNull(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: 'category_rules_category_fk',
      columns: [t.categoryId, t.workspaceId],
      foreignColumns: [categories.id, categories.workspaceId],
    }).onDelete('cascade'),
    uniqueIndex('category_rules_match_key').on(t.workspaceId, t.kind, t.matchKey),
  ],
);

export const investmentTypeEnum = pgEnum('investment_type', [
  'stock',
  'fund',
  'bond',
  'crypto',
  'pension',
  'other',
]);
export const investmentEntryKindEnum = pgEnum('investment_entry_kind', [
  'buy',
  'sell',
  'dividend',
  'split',
]);
export const assetTypeEnum = pgEnum('asset_type', [
  'property',
  'vehicle',
  'electronics',
  'jewelry',
  'collectible',
  'other',
]);
export const loanTypeEnum = pgEnum('loan_type', [
  'mortgage',
  'car',
  'student',
  'personal',
  'other',
]);
export const loanEntryKindEnum = pgEnum('loan_entry_kind', ['payment', 'borrow', 'correction']);

/** Units, cost, value and gains are calculated from its transactions and prices, never stored. */
export const investments = pgTable(
  'investments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    symbol: text('symbol'),
    type: investmentTypeEnum('type').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    notes: text('notes'),
    version: version(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    index('investments_workspace_idx').on(t.workspaceId),
    unique('investments_identity').on(t.id, t.workspaceId),
  ],
);

/** Things you own, such as a home or a car. */
export const assets = pgTable(
  'assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    type: assetTypeEnum('type').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    acquiredOn: date('acquired_on').notNull(),
    cost: money('cost').notNull(),
    soldOn: date('sold_on'),
    salePrice: money('sale_price'),
    notes: text('notes'),
    version: version(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    index('assets_workspace_idx').on(t.workspaceId),
    unique('assets_identity').on(t.id, t.workspaceId),
    check('assets_cost_positive', sql`${t.cost} > 0`),
    check('assets_sale_complete', sql`(${t.soldOn} is null) = (${t.salePrice} is null)`),
    check('assets_sale_after_purchase', sql`${t.soldOn} >= ${t.acquiredOn}`),
  ],
);

/** Money you owe. What is still owed is the opening amount plus the principal of its entries. */
export const loans = pgTable(
  'loans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    type: loanTypeEnum('type').notNull(),
    lender: text('lender'),
    currency: char('currency', { length: 3 }).notNull(),
    amount: money('amount').notNull(),
    startsOn: date('starts_on').notNull(),
    yearlyRate: numeric('yearly_rate', { precision: 7, scale: 4 }),
    monthlyPayment: money('monthly_payment'),
    notes: text('notes'),
    version: version(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    index('loans_workspace_idx').on(t.workspaceId),
    unique('loans_identity').on(t.id, t.workspaceId),
    check('loans_amounts_positive', sql`${t.amount} > 0 and ${t.monthlyPayment} > 0`),
    check('loans_rate_range', sql`${t.yearlyRate} between 0 and 100`),
  ],
);

export const invoiceDirectionEnum = pgEnum('invoice_direction', ['sale', 'purchase']);
export const invoiceStatusEnum = pgEnum('invoice_status', ['draft', 'issued', 'void']);

/** What a business prints on its invoices. One row per business workspace. */
export const businesses = pgTable(
  'businesses',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => workspaces.id, { onDelete: 'restrict' }),
    legalName: text('legal_name').notNull(),
    address: text('address'),
    taxId: text('tax_id'),
    email: text('email'),
    phone: text('phone'),
    paymentDetails: text('payment_details'),
    footer: text('footer'),
    invoicePrefix: text('invoice_prefix').notNull().default('INV-'),
    nextNumber: integer('next_number').notNull().default(1),
    paymentDays: smallint('payment_days').notNull().default(30),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('businesses_numbers', sql`${t.nextNumber} > 0 and ${t.paymentDays} between 0 and 365`),
  ],
);

/** Customers and suppliers. One company can be both. */
export const contacts = pgTable(
  'contacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    isCustomer: boolean('is_customer').notNull(),
    isSupplier: boolean('is_supplier').notNull(),
    address: text('address'),
    taxId: text('tax_id'),
    email: text('email'),
    phone: text('phone'),
    notes: text('notes'),
    version: version(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: at('archived_at'),
  },
  (t) => [
    index('contacts_workspace_idx').on(t.workspaceId),
    unique('contacts_identity').on(t.id, t.workspaceId),
    check('contacts_role', sql`${t.isCustomer} or ${t.isSupplier}`),
  ],
);

export interface InvoiceParty {
  name: string;
  address: string | null;
  taxId: string | null;
  email: string | null;
  phone: string | null;
}
export interface InvoiceSnapshot {
  customer: InvoiceParty;
  seller: InvoiceParty & { paymentDetails: string | null; footer: string | null };
}
/** Invoices to customers (sale) and from suppliers (purchase). */
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    direction: invoiceDirectionEnum('direction').notNull(),
    status: invoiceStatusEnum('status').notNull(),
    contactId: uuid('contact_id').notNull(),
    /** Given when a sale is issued, or copied from the supplier. */
    number: text('number'),
    currency: char('currency', { length: 3 }).notNull(),
    issueDate: date('issue_date').notNull(),
    dueDate: date('due_date').notNull(),
    categoryId: uuid('category_id'),
    notes: text('notes'),
    /** Written together with the lines they are calculated from, so lists can filter on them. */
    net: money('net').notNull(),
    tax: money('tax').notNull(),
    total: money('total').notNull(),
    /** Both parties as they were on the day a sale was issued. */
    parties: jsonb('parties').$type<InvoiceSnapshot>(),
    version: version(),
    createdBy: createdBy(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    voidedOn: date('voided_on'),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    unique('invoices_identity').on(t.id, t.workspaceId),
    index('invoices_workspace_date_idx').on(t.workspaceId, t.direction, t.issueDate),
    index('invoices_contact_idx').on(t.contactId),
    foreignKey({
      name: 'invoices_contact_fk',
      columns: [t.contactId, t.workspaceId],
      foreignColumns: [contacts.id, contacts.workspaceId],
    }),
    foreignKey({
      name: 'invoices_category_fk',
      columns: [t.categoryId, t.workspaceId],
      foreignColumns: [categories.id, categories.workspaceId],
    }),
    // A number is never used twice, not even after an invoice is void.
    uniqueIndex('invoices_sale_number_key')
      .on(t.workspaceId, t.number)
      .where(sql`${t.direction} = 'sale'`),
    uniqueIndex('invoices_purchase_number_key')
      .on(t.contactId, sql`lower(${t.number})`)
      .where(sql`${t.direction} = 'purchase' and ${t.deletedAt} is null`),
    check('invoices_amounts', sql`${t.total} > 0 and ${t.total} = ${t.net} + ${t.tax}`),
    check('invoices_dates', sql`${t.dueDate} >= ${t.issueDate}`),
    check(
      'invoices_sale_complete',
      sql`${t.direction} <> 'sale' or (${t.status} = 'draft') = (${t.number} is null) and (${t.status} = 'draft') = (${t.parties} is null)`,
    ),
    check(
      'invoices_sale_kept',
      sql`${t.deletedAt} is null or ${t.direction} = 'purchase' or ${t.status} = 'draft'`,
    ),
    check('invoices_void_date', sql`(${t.status} = 'void') = (${t.voidedOn} is not null)`),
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
    /** The investment, asset, loan or invoice that owns this entry. */
    investmentId: uuid('investment_id'),
    assetId: uuid('asset_id'),
    loanId: uuid('loan_id'),
    invoiceId: uuid('invoice_id'),
    kind: entryKindEnum('kind').notNull(),
    status: entryStatusEnum('status').notNull(),
    occurredOn: date('occurred_on').notNull(),
    /** Signed effect on the account balance. */
    amount: money('amount').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    description: text('description').notNull(),
    /** Who was paid, or who paid. */
    party: text('party'),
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
      sql`case ${t.kind}::text when 'expense' then ${t.amount} < 0 when 'withdrawal' then ${t.amount} < 0 when 'transfer' then ${t.amount} <> 0 when 'capital' then ${t.amount} <> 0 else ${t.amount} > 0 end`,
    ),
    check(
      'transactions_transfer_link',
      sql`(${t.kind} = 'transfer') = (${t.transferId} is not null)`,
    ),
    check(
      'transactions_transfer_category',
      sql`${t.transferId} is null or ${t.categoryId} is null`,
    ),
    // The order of the transaction list.
    index('transactions_workspace_day_idx')
      .on(t.workspaceId, t.occurredOn, t.createdAt, t.id)
      .where(sql`${t.deletedAt} is null`),
    index('transactions_pending_idx')
      .on(t.workspaceId, t.occurredOn)
      .where(sql`${t.deletedAt} is null and ${t.status} = 'pending'`),
    index('transactions_account_date_idx')
      .on(t.accountId, t.occurredOn)
      .where(sql`${t.deletedAt} is null`),
    index('transactions_category_idx').on(t.categoryId),
    // Few entries have these. Without an index, erasing one of the others reads every entry.
    index('transactions_investment_idx')
      .on(t.investmentId)
      .where(sql`${t.investmentId} is not null`),
    index('transactions_asset_idx')
      .on(t.assetId)
      .where(sql`${t.assetId} is not null`),
    index('transactions_loan_idx')
      .on(t.loanId)
      .where(sql`${t.loanId} is not null`),
    index('transactions_invoice_idx')
      .on(t.invoiceId)
      .where(sql`${t.invoiceId} is not null`),
    foreignKey({
      name: 'transactions_investment_fk',
      columns: [t.investmentId, t.workspaceId],
      foreignColumns: [investments.id, investments.workspaceId],
    }),
    foreignKey({
      name: 'transactions_asset_fk',
      columns: [t.assetId, t.workspaceId],
      foreignColumns: [assets.id, assets.workspaceId],
    }),
    foreignKey({
      name: 'transactions_loan_fk',
      columns: [t.loanId, t.workspaceId],
      foreignColumns: [loans.id, loans.workspaceId],
    }),
    foreignKey({
      name: 'transactions_invoice_fk',
      columns: [t.invoiceId, t.workspaceId],
      foreignColumns: [invoices.id, invoices.workspaceId],
    }),
    check(
      'transactions_owner_money',
      sql`${t.kind}::text not in ('contribution', 'withdrawal') or (${t.categoryId} is null and num_nonnulls(${t.investmentId}, ${t.assetId}, ${t.loanId}, ${t.invoiceId}) = 0)`,
    ),
    // The kind is compared as text, because a migration cannot use a new enum value right away.
    check(
      'transactions_source',
      sql`num_nonnulls(${t.investmentId}, ${t.assetId}, ${t.loanId}, ${t.invoiceId}, ${t.transferId}) <= 1 and (${t.kind}::text <> 'capital' or num_nonnulls(${t.investmentId}, ${t.assetId}, ${t.loanId}) = 1)`,
    ),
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
  'invoice_overdue',
  'purchase_due',
  'spending_high',
  'large_expense',
  'possible_duplicate',
  'balance_low',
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
    emailedAt: at('emailed_at'),
    createdAt: createdAt(),
  },
  (t) => [unique('notifications_event_key').on(t.userId, t.workspaceId, t.eventKey)],
);

export const investmentTransactions = pgTable(
  'investment_transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    investmentId: uuid('investment_id').notNull(),
    kind: investmentEntryKindEnum('kind').notNull(),
    occurredOn: date('occurred_on').notNull(),
    quantity: numeric('quantity', { precision: 24, scale: 10 }),
    /** The total before fees, in the investment's currency. */
    amount: money('amount'),
    fees: money('fees').notNull().default('0'),
    note: text('note'),
    /** The account entry, when the money moved through an account. */
    transactionId: uuid('transaction_id'),
    createdBy: createdBy(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'investment_transactions_investment_fk',
      columns: [t.investmentId, t.workspaceId],
      foreignColumns: [investments.id, investments.workspaceId],
    }),
    foreignKey({
      name: 'investment_transactions_transaction_fk',
      columns: [t.transactionId, t.workspaceId],
      foreignColumns: [transactions.id, transactions.workspaceId],
    }),
    index('investment_transactions_investment_idx').on(t.investmentId, t.occurredOn),
    uniqueIndex('investment_transactions_transaction_key').on(t.transactionId),
    check(
      'investment_transactions_complete',
      sql`(${t.kind} = 'dividend') = (${t.quantity} is null) and (${t.kind} = 'split') = (${t.amount} is null)`,
    ),
    check(
      'investment_transactions_positive',
      sql`${t.quantity} > 0 and ${t.amount} > 0 and ${t.fees} >= 0`,
    ),
  ],
);

export const investmentPrices = pgTable(
  'investment_prices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    investmentId: uuid('investment_id').notNull(),
    date: date('price_date').notNull(),
    price: numeric('price', { precision: 20, scale: 8 }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: 'investment_prices_investment_fk',
      columns: [t.investmentId, t.workspaceId],
      foreignColumns: [investments.id, investments.workspaceId],
    }),
    unique('investment_prices_day_key').on(t.investmentId, t.date),
    check('investment_prices_not_negative', sql`${t.price} >= 0`),
  ],
);

export const assetValuations = pgTable(
  'asset_valuations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    assetId: uuid('asset_id').notNull(),
    date: date('valued_on').notNull(),
    value: money('value').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      name: 'asset_valuations_asset_fk',
      columns: [t.assetId, t.workspaceId],
      foreignColumns: [assets.id, assets.workspaceId],
    }),
    unique('asset_valuations_day_key').on(t.assetId, t.date),
    check('asset_valuations_not_negative', sql`${t.value} >= 0`),
  ],
);

export const loanEntries = pgTable(
  'loan_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    loanId: uuid('loan_id').notNull(),
    kind: loanEntryKindEnum('kind').notNull(),
    occurredOn: date('occurred_on').notNull(),
    /** Effect on what is owed: negative for a repayment. */
    principal: money('principal').notNull(),
    interest: money('interest').notNull().default('0'),
    note: text('note'),
    /** The account entries. Interest is an expense, so it has its own. */
    principalTransactionId: uuid('principal_transaction_id'),
    interestTransactionId: uuid('interest_transaction_id'),
    createdBy: createdBy(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'loan_entries_loan_fk',
      columns: [t.loanId, t.workspaceId],
      foreignColumns: [loans.id, loans.workspaceId],
    }),
    foreignKey({
      name: 'loan_entries_principal_fk',
      columns: [t.principalTransactionId, t.workspaceId],
      foreignColumns: [transactions.id, transactions.workspaceId],
    }),
    foreignKey({
      name: 'loan_entries_interest_fk',
      columns: [t.interestTransactionId, t.workspaceId],
      foreignColumns: [transactions.id, transactions.workspaceId],
    }),
    index('loan_entries_loan_idx').on(t.loanId, t.occurredOn),
    index('loan_entries_principal_idx')
      .on(t.principalTransactionId)
      .where(sql`${t.principalTransactionId} is not null`),
    index('loan_entries_interest_idx')
      .on(t.interestTransactionId)
      .where(sql`${t.interestTransactionId} is not null`),
    check(
      'loan_entries_direction',
      sql`case ${t.kind} when 'payment' then ${t.principal} <= 0 and ${t.interest} >= 0 and ${t.principal} <> ${t.interest} when 'borrow' then ${t.principal} > 0 and ${t.interest} = 0 else ${t.principal} <> 0 and ${t.interest} = 0 end`,
    ),
  ],
);

export const invoiceLines = pgTable(
  'invoice_lines',
  {
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull(),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 11, scale: 4 }).notNull(),
    /** Before tax. Negative for a discount. */
    unitPrice: numeric('unit_price', { precision: 15, scale: 4 }).notNull(),
    taxRate: numeric('tax_rate', { precision: 6, scale: 3 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.invoiceId, t.position] }),
    check('invoice_lines_ranges', sql`${t.quantity} > 0 and ${t.taxRate} between 0 and 100`),
  ],
);

export const invoicePayments = pgTable(
  'invoice_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    invoiceId: uuid('invoice_id').notNull(),
    paidOn: date('paid_on').notNull(),
    /** In the invoice's currency. */
    amount: money('amount').notNull(),
    transactionId: uuid('transaction_id'),
    createdBy: createdBy(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'invoice_payments_invoice_fk',
      columns: [t.invoiceId, t.workspaceId],
      foreignColumns: [invoices.id, invoices.workspaceId],
    }),
    foreignKey({
      name: 'invoice_payments_transaction_fk',
      columns: [t.transactionId, t.workspaceId],
      foreignColumns: [transactions.id, transactions.workspaceId],
    }),
    index('invoice_payments_invoice_idx').on(t.invoiceId),
    uniqueIndex('invoice_payments_transaction_key').on(t.transactionId),
    check('invoice_payments_positive', sql`${t.amount} > 0`),
  ],
);

const bytes = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
/** Spreadsheets. The content is a standard Excel file, so it does not depend on one library. */
export const workbooks = pgTable(
  'workbooks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    content: bytes('content').notNull(),
    size: integer('size').notNull(),
    version: version(),
    createdBy: createdBy(),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    /** Last change of the content. */
    contentAt: at('content_at').notNull().defaultNow(),
    updatedAt: updatedAt(),
    deletedAt: at('deleted_at'),
  },
  (t) => [
    unique('workbooks_identity').on(t.id, t.workspaceId),
    index('workbooks_workspace_idx').on(t.workspaceId),
    check('workbooks_size', sql`${t.size} = octet_length(${t.content}) and ${t.size} <= 5242880`),
  ],
);

/** Earlier states of a workbook. */
export const workbookVersions = pgTable(
  'workbook_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: workspaceId(),
    workbookId: uuid('workbook_id').notNull(),
    /** Null when Finora kept this copy by itself. */
    name: text('name'),
    content: bytes('content').notNull(),
    size: integer('size').notNull(),
    /** When and by whom this content was written. */
    savedAt: at('saved_at').notNull(),
    savedBy: uuid('saved_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'workbook_versions_workbook_fk',
      columns: [t.workbookId, t.workspaceId],
      foreignColumns: [workbooks.id, workbooks.workspaceId],
    }),
    index('workbook_versions_workbook_idx').on(t.workbookId, t.savedAt),
    index('workbook_versions_workspace_idx').on(t.workspaceId),
    check('workbook_versions_size', sql`${t.size} = octet_length(${t.content})`),
  ],
);
