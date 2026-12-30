import { createConverter, invoiceState, plain, toMoney } from '@finora/finance';
import {
  ACCOUNT_TYPES,
  ASSET_TYPES,
  INVESTMENT_TYPES,
  LOAN_TYPES,
  type RecordTable,
  type RecordTableKey,
} from '@finora/shared';
import { and, asc, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Queryable } from '../db/client';
import {
  accounts,
  categories,
  contacts,
  invoicePayments,
  invoices,
  transactions,
} from '../db/schema';
import { listAccounts } from './accounts';
import { loadAssets, present as presentAsset } from './assets';
import { baseCurrency } from './dashboard';
import { listRates } from './exchange-rates';
import { loadInvestments, present as presentInvestment } from './investments';
import { loadLoans, present as presentLoan } from './loans';

/** Oldest rows are left out beyond this, so that a sheet stays quick. */
export const MAX_ROWS = 20_000;

type Cell = string | null;
type Table = Pick<RecordTable, 'columns' | 'rows' | 'truncated'>;
const text = (name: string) => ({ name, type: 'text' as const });
const date = (name: string) => ({ name, type: 'date' as const });
const number = (name: string) => ({ name, type: 'number' as const });
const nameOf = (list: readonly { code: string; name: string }[], code: string) =>
  list.find((item) => item.code === code)?.name ?? code;
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
/** The newest rows were read first; a sheet shows the oldest first, so new ones are added below. */
function newestFirst(rows: Cell[][]): Pick<Table, 'rows' | 'truncated'> {
  return { rows: rows.slice(0, MAX_ROWS).reverse(), truncated: rows.length > MAX_ROWS };
}

async function transactionTable(db: Queryable, workspaceId: string): Promise<Table> {
  const currency = await baseCurrency(db, workspaceId);
  const convert = createConverter(await listRates(db, workspaceId), currency);
  const otherLeg = alias(transactions, 'other_leg');
  const otherAccount = alias(accounts, 'other_account');
  const rows = await db
    .select({
      entry: transactions,
      account: accounts.name,
      category: categories.name,
      other: otherAccount.name,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .leftJoin(
      otherLeg,
      and(eq(otherLeg.transferId, transactions.transferId), ne(otherLeg.id, transactions.id)),
    )
    .leftJoin(otherAccount, eq(otherAccount.id, otherLeg.accountId))
    .where(and(eq(transactions.workspaceId, workspaceId), isNull(transactions.deletedAt)))
    .orderBy(desc(transactions.occurredOn), desc(transactions.createdAt), desc(transactions.id))
    .limit(MAX_ROWS + 1);
  return {
    columns: [
      date('Date'),
      text('Description'),
      text('Type'),
      text('Category'),
      text('Account'),
      text('Other account'),
      number('Amount'),
      text('Currency'),
      number(`Amount in ${currency}`),
      text('Status'),
      text('Notes'),
      // Last, so that formulas on the columns before it keep working.
      text('Paid to or received from'),
    ],
    ...newestFirst(
      rows.map(({ entry, account, category, other }) => {
        // Without an exchange rate the cell stays empty. It is never zero or 1:1.
        const converted = convert(entry.amount, entry.currency, entry.occurredOn);
        return [
          entry.occurredOn,
          entry.description,
          capital(entry.kind),
          category,
          account,
          other,
          toMoney(entry.amount, entry.currency),
          entry.currency,
          converted && toMoney(converted, currency),
          capital(entry.status),
          entry.notes,
          entry.party,
        ];
      }),
    ),
  };
}

async function invoiceTable(db: Queryable, workspaceId: string, today: string): Promise<Table> {
  const rows = await db
    .select({
      invoice: invoices,
      contact: contacts.name,
      paid: sql<string>`coalesce((select sum(${invoicePayments.amount}) from ${invoicePayments} where ${invoicePayments.invoiceId} = ${invoices.id}), 0)`,
    })
    .from(invoices)
    .innerJoin(contacts, eq(contacts.id, invoices.contactId))
    .where(and(eq(invoices.workspaceId, workspaceId), isNull(invoices.deletedAt)))
    .orderBy(desc(invoices.issueDate), desc(invoices.createdAt), asc(invoices.id))
    .limit(MAX_ROWS + 1);
  return {
    columns: [
      text('Kind'),
      text('Number'),
      text('Contact'),
      date('Invoice date'),
      date('Due date'),
      text('Status'),
      number('Before tax'),
      number('Tax'),
      number('Total'),
      number('Paid'),
      text('Currency'),
    ],
    ...newestFirst(
      rows.map(({ invoice, contact, paid }) => {
        const money = (amount: string) => toMoney(amount, invoice.currency);
        return [
          invoice.direction === 'sale' ? 'Sale' : 'Purchase',
          invoice.number,
          invoice.parties?.customer.name ?? contact,
          invoice.issueDate,
          invoice.dueDate,
          capital(invoiceState({ ...invoice, paid }, today)),
          money(invoice.net),
          money(invoice.tax),
          money(invoice.total),
          money(paid),
          invoice.currency,
        ];
      }),
    ),
  };
}

const tables: Record<
  RecordTableKey,
  (db: Queryable, workspaceId: string, today: string) => Promise<Table>
> = {
  transactions: transactionTable,
  invoices: invoiceTable,
  accounts: async (db, workspaceId) => ({
    columns: [
      text('Name'),
      text('Type'),
      text('Currency'),
      number('Balance'),
      date('Opened'),
      text('Archived'),
    ],
    rows: (await listAccounts(db, workspaceId)).map((a) => [
      a.name,
      nameOf(ACCOUNT_TYPES, a.type),
      a.currency,
      a.balance,
      a.openingDate,
      a.archived ? 'Yes' : 'No',
    ]),
    truncated: false,
  }),
  investments: async (db, workspaceId) => ({
    columns: [
      text('Name'),
      text('Symbol'),
      text('Type'),
      text('Currency'),
      number('Units'),
      number('Price'),
      number('Value'),
      number('Cost'),
      number('Gain on paper'),
      number('Gain from sales'),
      number('Dividends'),
    ],
    rows: (await loadInvestments(db, workspaceId))
      .map(presentInvestment)
      .map((i) => [
        i.name,
        i.symbol,
        nameOf(INVESTMENT_TYPES, i.type),
        i.currency,
        i.quantity,
        i.price,
        i.value,
        i.cost,
        i.unrealizedGain,
        i.realizedGain,
        i.dividends,
      ]),
    truncated: false,
  }),
  assets: async (db, workspaceId) => ({
    columns: [
      text('Name'),
      text('Type'),
      text('Currency'),
      date('Bought'),
      number('Cost'),
      number('Value'),
      date('Sold'),
      number('Sale price'),
    ],
    rows: (await loadAssets(db, workspaceId)).map((row) => {
      const a = presentAsset(row);
      return [
        a.name,
        nameOf(ASSET_TYPES, a.type),
        a.currency,
        a.acquiredOn,
        a.cost,
        // Something sold is not yours any more.
        row.soldOn ? '0' : a.value,
        row.soldOn,
        row.salePrice && toMoney(row.salePrice, a.currency),
      ];
    }),
    truncated: false,
  }),
  loans: async (db, workspaceId) => ({
    columns: [
      text('Name'),
      text('Type'),
      text('Lender'),
      text('Currency'),
      date('Started'),
      number('Amount'),
      number('Owed'),
      number('Interest paid'),
      number('Yearly rate (%)'),
      number('Monthly payment'),
    ],
    rows: (await loadLoans(db, workspaceId))
      .map(presentLoan)
      .map((l) => [
        l.name,
        nameOf(LOAN_TYPES, l.type),
        l.lender,
        l.currency,
        l.startsOn,
        l.amount,
        l.owed,
        l.interestPaid,
        l.yearlyRate && plain(l.yearlyRate),
        l.monthlyPayment,
      ]),
    truncated: false,
  }),
};

export async function recordTables(
  db: Queryable,
  workspaceId: string,
  today: string,
  keys: RecordTableKey[],
) {
  // One snapshot, so sheets agree with each other.
  return db.transaction(
    async (tx) => {
      const result: RecordTable[] = [];
      for (const key of keys) result.push({ key, ...(await tables[key](tx, workspaceId, today)) });
      return result;
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
