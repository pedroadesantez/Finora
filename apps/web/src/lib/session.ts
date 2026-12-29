import type { AccountContext } from '@finora/shared';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';

export const sessionQuery = queryOptions({
  queryKey: ['session'],
  queryFn: async (): Promise<AccountContext | null> => {
    try {
      return await api<AccountContext>('/auth/session');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
  staleTime: 60_000,
});

/** The signed-in account. Only for pages inside the signed-in layout. */
export function useAccount() {
  const { data } = useQuery(sessionQuery);
  if (!data) throw new Error('useAccount needs a signed-in person');
  return data;
}

export function useUpdateAccount() {
  const client = useQueryClient();
  return (change: (current: AccountContext) => AccountContext) =>
    client.setQueryData(sessionQuery.queryKey, (current) => current && change(current));
}
