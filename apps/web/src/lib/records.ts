import {
  can,
  type Account,
  type Category,
  type Dashboard,
  type ExchangeRate,
  type Transaction,
  type Transfer,
} from '@finora/shared';
import { keepPreviousData, queryOptions, useQueryClient } from '@tanstack/react-query';
import { api, apiPage } from './api';
import { useAccount } from './session';

/** The workspace on screen. Everyone has one until sharing is added. */
export function useWorkspace() {
  const { workspaces, settings } = useAccount();
  const workspace = workspaces[0];
  if (!workspace) throw new Error('This person has no workspace');
  return {
    workspace,
    settings,
    base: `/workspaces/${workspace.id}`,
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
