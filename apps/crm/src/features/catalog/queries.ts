/**
 * TanStack Query-хуки каталога проценки.
 *
 * Ключи кэша привязаны к id поиска и строке фильтров, поэтому экран можно
 * шарить ссылкой: одинаковые фильтры = одинаковый запрос без дублей.
 */

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import {
  createQuote,
  getQuote,
  getQuoteAnalogs,
  listPriceProfiles,
  listQuoteHistory,
  listSuppliers,
  type CreateQuoteInput,
} from '../../lib/catalog-api'
import { EMPTY_FILTERS, toApiQuery, type QuoteFilters } from './filters'

export const catalogKeys = {
  all: ['catalog'] as const,
  suppliers: () => ['catalog', 'suppliers'] as const,
  history: (limit: number) => ['catalog', 'history', { limit }] as const,
  quote: (id: string, query: string) => ['catalog', 'quote', id, query] as const,
  analogs: (id: string) => ['catalog', 'analogs', id] as const,
  profiles: () => ['catalog', 'price-profiles'] as const,
}

export function useSuppliersQuery() {
  return useQuery({
    queryKey: catalogKeys.suppliers(),
    queryFn: listSuppliers,
    staleTime: 60_000,
    retry: 1,
  })
}

export function useQuoteHistoryQuery(limit = 20) {
  return useQuery({
    queryKey: catalogKeys.history(limit),
    queryFn: () => listQuoteHistory(limit),
    staleTime: 10_000,
    retry: 1,
  })
}

export function useQuoteQuery(id: string | undefined, filters: QuoteFilters) {
  const query = toApiQuery(filters)
  return useQuery({
    queryKey: catalogKeys.quote(id ?? 'none', query),
    queryFn: () => getQuote(id as string, query),
    enabled: Boolean(id),
    // Смена фильтров не должна «мигать» пустым экраном: показываем предыдущие данные.
    placeholderData: keepPreviousData,
    retry: 1,
  })
}

export function useQuoteAnalogsQuery(id: string | null, enabled: boolean) {
  return useQuery({
    queryKey: catalogKeys.analogs(id ?? 'none'),
    queryFn: () => getQuoteAnalogs(id as string),
    enabled: Boolean(id) && enabled,
    retry: 0,
    staleTime: 60_000,
  })
}

export function usePriceProfilesQuery() {
  return useQuery({
    queryKey: catalogKeys.profiles(),
    queryFn: listPriceProfiles,
    staleTime: 60_000,
  })
}

/** Поиск с сохранением результата в кэш и обновлением истории. */
export function useCreateQuoteMutation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: (input: CreateQuoteInput) => createQuote(input),
    onSuccess: (dto) => {
      // Сразу кладём ответ POST в кэш под ключ «без фильтров», чтобы после
      // обновления URL не делать лишний GET и не мигать экраном.
      queryClient.setQueryData(catalogKeys.quote(dto.id, toApiQuery(EMPTY_FILTERS)), dto)
      void queryClient.invalidateQueries({ queryKey: catalogKeys.history(20) })
    },
  })
}
