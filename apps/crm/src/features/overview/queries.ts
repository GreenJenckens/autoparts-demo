/** TanStack Query-хуки обзора компании. */

import { useQuery } from '@tanstack/react-query'

import { getOverview } from '../../lib/overview-api'

export const overviewKeys = {
  all: ['overview'] as const,
  detail: ['overview', 'detail'] as const,
}

export function useOverviewQuery() {
  return useQuery({
    queryKey: overviewKeys.detail,
    queryFn: getOverview,
    staleTime: 15_000,
    retry: 1,
  })
}
