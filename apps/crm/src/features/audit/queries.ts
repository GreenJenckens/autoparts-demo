/** TanStack Query-хуки журнала аудита: бесконечная страница по курсору. */

import { useInfiniteQuery } from '@tanstack/react-query'

import { listAuditPage } from '../../lib/audit-api'
import type { AuditFilters } from '../../lib/audit-model'

export const auditKeys = {
  all: ['audit'] as const,
  list: (filters: AuditFilters) => ['audit', 'list', filters] as const,
}

/** Страницы аудита: следующая грузится по непрозрачному курсору. */
export function useAuditQuery(filters: AuditFilters, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: auditKeys.list(filters),
    queryFn: ({ pageParam }) => listAuditPage({ filters, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled,
    staleTime: 10_000,
    retry: 1,
  })
}
