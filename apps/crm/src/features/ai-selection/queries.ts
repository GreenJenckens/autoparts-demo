/** TanStack Query-хук статуса ИИ-подбора (доступность и лимиты из API). */

import { useQuery } from '@tanstack/react-query'

import { getCrmAiSelectionStatus } from '../../lib/ai-selection-api'

export const aiSelectionKeys = {
  all: ['ai-selection'] as const,
  status: () => ['ai-selection', 'status'] as const,
}

export function useAiSelectionStatusQuery() {
  return useQuery({
    queryKey: aiSelectionKeys.status(),
    queryFn: ({ signal }) => getCrmAiSelectionStatus({ signal }),
    staleTime: 30_000,
    retry: 1,
  })
}
