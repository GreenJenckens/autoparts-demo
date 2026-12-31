/** TanStack Query-хуки финансового журнала. */

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as financeApi from '../../lib/finance-api'
import type {
  CreateFinanceEntryInput,
  FinanceEntriesParams,
  FinanceEntryDto,
} from '../../lib/finance-api'
import type { JournalFilters } from '../../lib/finance-model'

export const financeKeys = {
  all: ['finance'] as const,
  entries: (filters: JournalFilters) => ['finance', 'entries', filters] as const,
  summary: (filters: Pick<JournalFilters, 'from' | 'to'>) => ['finance', 'summary', filters] as const,
  categories: ['finance', 'categories'] as const,
}

function toEntriesParams(filters: JournalFilters): FinanceEntriesParams {
  return {
    ...(filters.from ? { from: filters.from } : {}),
    ...(filters.to ? { to: filters.to } : {}),
    ...(filters.kind ? { kind: filters.kind } : {}),
    limit: 100,
  }
}

export function useFinanceEntriesQuery(filters: JournalFilters) {
  return useQuery({
    queryKey: financeKeys.entries(filters),
    queryFn: () => financeApi.listFinanceEntries(toEntriesParams(filters)),
    staleTime: 10_000,
    retry: 1,
    placeholderData: keepPreviousData,
  })
}

export function useFinanceSummaryQuery(filters: Pick<JournalFilters, 'from' | 'to'>) {
  return useQuery({
    queryKey: financeKeys.summary(filters),
    queryFn: () => financeApi.getFinanceSummary(filters),
    staleTime: 10_000,
    retry: 1,
  })
}

export function useFinanceCategoriesQuery() {
  return useQuery({
    queryKey: financeKeys.categories,
    queryFn: financeApi.listFinanceCategories,
    staleTime: 60_000,
    retry: 1,
  })
}

function useFinanceInvalidator() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: financeKeys.all })
  }
}

export function useCreateFinanceEntryMutation() {
  const invalidate = useFinanceInvalidator()
  return useMutation({
    mutationFn: (input: CreateFinanceEntryInput) => financeApi.createFinanceEntry(input),
    onSuccess: () => invalidate(),
  })
}

export function useReverseFinanceEntryMutation() {
  const invalidate = useFinanceInvalidator()
  return useMutation({
    mutationFn: (input: { entryId: string; reason: string }) =>
      financeApi.reverseFinanceEntry(input.entryId, input.reason),
    onSuccess: () => invalidate(),
  })
}

export function useCreateFinanceCategoryMutation() {
  const invalidate = useFinanceInvalidator()
  return useMutation({
    mutationFn: (input: { kind: 'income' | 'expense'; name: string }) => financeApi.createFinanceCategory(input),
    onSuccess: () => invalidate(),
  })
}

export function useUpdateFinanceCategoryMutation() {
  const invalidate = useFinanceInvalidator()
  return useMutation({
    mutationFn: (input: { id: string; patch: { name?: string; active?: boolean } }) =>
      financeApi.updateFinanceCategory(input.id, input.patch),
    onSuccess: () => invalidate(),
  })
}

export type { FinanceEntryDto }
