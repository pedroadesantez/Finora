import {
  can,
  type Account,
  type AssetOverview,
  type BusinessProfile,
  type BusinessSummary,
  type Contact,
  type Invoice,
  type InvoiceSummary,
  type InvestmentEntry,
  type InvestmentOverview,
  type InvestmentPrice,
  type LoanEntry,
  type LoanOverview,
  type NetWorth,
  type Valuation,
  type BillOverview,
  type BillPayment,
  type BudgetOverview,
  type Calendar,
  type Category,
  type Dashboard,
  type Contribution,
  type ExchangeRate,
  type Goal,
  type NotificationList,
  type Report,
  type ReportKind,
  type Transaction,
  type Transfer,
  type Workbook,
  type CategoryRule,
  type Forecast,
  type Habits,
  type Insights,
  type Party,
  type RuleMatch,
  type RuleSuggestion,
} from '@finora/shared';
import { keepPreviousData, queryOptions, useQueryClient } from '@tanstack/react-query';
import { api, apiPage } from './api';
import { useAccount } from './session';
import { useOpenWorkspaceId } from './workspace';

/** The workspace on screen: the one chosen last, or else the personal one. */
export function useWorkspace() {
  const { workspaces, settings } = useAccount();
  const openId = useOpenWorkspaceId();
  const workspace = workspaces.find((item) => item.id === openId) ?? workspaces[0];
  if (!workspace) throw new Error('This person has no workspace');
  return {
    workspace,
    settings,
    base: `/workspaces/${workspace.id}`,
    isBusiness: workspace.kind === 'business',
    canWrite: can(workspace.role, 'records:write'),
  };
}

const list = <T>(id: string, name: string) =>
  queryOptions({
    queryKey: ['records', id, name],
    queryFn: () => api<T[]>(`/workspaces/${id}/${name}`),
  });
export const accountsQuery = (id: string) => list<Account>(id, 'accounts');
export const categoriesQuery = (id: string) => list<Category>(id, 'categories');
export const ratesQuery = (id: string) => list<ExchangeRate>(id, 'exchange-rates');

export const transactionsQuery = (id: string, search: string) =>
  queryOptions({
    queryKey: ['records', id, 'transactions', search],
    queryFn: () => apiPage<Transaction>(`/workspaces/${id}/transactions?${search}`),
    placeholderData: keepPreviousData,
  });
export const transferQuery = (id: string, transferId: string) =>
  queryOptions({
    queryKey: ['records', id, 'transfers', transferId],
    queryFn: () => api<Transfer>(`/workspaces/${id}/transfers/${transferId}`),
    // An edit must start from the current version.
    gcTime: 0,
  });
export const dashboardQuery = (id: string, month: string) =>
  queryOptions({
    queryKey: ['records', id, 'dashboard', month],
    queryFn: () => api<Dashboard>(`/workspaces/${id}/dashboard?month=${month}`),
    placeholderData: keepPreviousData,
  });

const one = <T>(id: string, ...path: string[]) =>
  queryOptions({
    queryKey: ['records', id, ...path],
    queryFn: () => api<T>(`/workspaces/${id}/${path.join('/')}`),
  });
export const goalsQuery = (id: string) => list<Goal>(id, 'goals');
export const contributionsQuery = (id: string, goalId: string) =>
  one<Contribution[]>(id, 'goals', goalId, 'contributions');
export const billsQuery = (id: string) => one<BillOverview>(id, 'bills');
export const billPaymentsQuery = (id: string, billId: string) =>
  one<BillPayment[]>(id, 'bills', billId, 'payments');
export const investmentsQuery = (id: string) => one<InvestmentOverview>(id, 'investments');
export const investmentEntriesQuery = (id: string, investmentId: string) =>
  one<InvestmentEntry[]>(id, 'investments', investmentId, 'entries');
export const pricesQuery = (id: string, investmentId: string) =>
  one<InvestmentPrice[]>(id, 'investments', investmentId, 'prices');
export const assetsQuery = (id: string) => one<AssetOverview>(id, 'assets');
export const valuationsQuery = (id: string, assetId: string) =>
  one<Valuation[]>(id, 'assets', assetId, 'valuations');
export const loansQuery = (id: string) => one<LoanOverview>(id, 'loans');
export const loanEntriesQuery = (id: string, loanId: string) =>
  one<LoanEntry[]>(id, 'loans', loanId, 'entries');
export const businessQuery = (id: string) => one<BusinessProfile>(id, 'business');
export const businessSummaryQuery = (id: string, from: string, to: string) =>
  queryOptions({
    queryKey: ['records', id, 'business', 'summary', from, to],
    queryFn: () => api<BusinessSummary>(`/workspaces/${id}/business/summary?from=${from}&to=${to}`),
    placeholderData: keepPreviousData,
  });
export const contactsQuery = (id: string) => list<Contact>(id, 'contacts');
export const invoicesQuery = (id: string, search: string) =>
  queryOptions({
    queryKey: ['records', id, 'invoices', 'list', search],
    queryFn: () => apiPage<InvoiceSummary>(`/workspaces/${id}/invoices?${search}`),
    placeholderData: keepPreviousData,
  });
export const invoiceQuery = (id: string, invoiceId: string) =>
  one<Invoice>(id, 'invoices', invoiceId);
export const workbooksQuery = (id: string) => list<Workbook>(id, 'workbooks');
export const reportQuery = (id: string, kind: ReportKind, from: string, to: string) =>
  queryOptions({
    queryKey: ['records', id, 'reports', kind, from, to],
    queryFn: () => api<Report>(`/workspaces/${id}/reports/${kind}?from=${from}&to=${to}`),
  });
export const insightsQuery = (id: string) => one<Insights>(id, 'insights');
export const habitsQuery = (id: string, month: string) =>
  queryOptions({
    queryKey: ['records', id, 'insights', 'habits', month],
    queryFn: () => api<Habits>(`/workspaces/${id}/insights/habits?month=${month}`),
    placeholderData: keepPreviousData,
  });
export const partiesQuery = (id: string) => one<Party[]>(id, 'transactions', 'parties');
export const forecastQuery = (id: string, days: number) =>
  queryOptions({
    queryKey: ['records', id, 'insights', 'forecast', days],
    queryFn: () => api<Forecast>(`/workspaces/${id}/insights/forecast?days=${days}`),
    placeholderData: keepPreviousData,
  });
export const categoryRulesQuery = (id: string) => one<CategoryRule[]>(id, 'category-rules');
export const ruleSuggestionsQuery = (id: string) =>
  one<RuleSuggestion[]>(id, 'category-rules', 'suggestions');
export const ruleMatchesQuery = (id: string) => one<RuleMatch[]>(id, 'category-rules', 'matches');
export const netWorthQuery = (id: string) => one<NetWorth>(id, 'net-worth');
export const notificationsQuery = (id: string) =>
  queryOptions({ ...one<NotificationList>(id, 'notifications'), refetchInterval: 5 * 60_000 });
export const budgetsQuery = (id: string, month: string) =>
  queryOptions({
    queryKey: ['records', id, 'budgets', month],
    queryFn: () => api<BudgetOverview>(`/workspaces/${id}/budgets?month=${month}`),
    placeholderData: keepPreviousData,
  });
export const calendarQuery = (id: string, month: string) =>
  queryOptions({
    queryKey: ['records', id, 'calendar', month],
    queryFn: () => api<Calendar>(`/workspaces/${id}/calendar?month=${month}`),
    placeholderData: keepPreviousData,
  });

/** Any change can move balances and totals, so everything on screen is loaded again. */
export function useRefreshRecords() {
  const client = useQueryClient();
  return () =>
    client.invalidateQueries({
      queryKey: ['records'],
      // Only an open form uses this one, and the record may just have been deleted.
      predicate: (query) => query.queryKey[2] !== 'transfers',
    });
}
