/** TanStack Query-хуки комиссий эквайринга (10J1). */

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as feesApi from '../../lib/finance-fees-api'
import type {
  ConfirmFinanceFeeInput,
  FinanceFeeListQuery,
  FinanceFeeTariffDto,
  PaymentMethod,
} from '../../lib/finance-fees-api'

export const feeKeys = {
  all: ['finance-fees'] as const,
  settings: ['finance-fees', 'settings'] as const,
  list: (query: FinanceFeeListQuery) => ['finance-fees', 'list', query] as const,
}

export function useFinanceFeeSettingsQuery(enabled: boolean) {
  return useQuery({
    queryKey: feeKeys.settings,
    queryFn: feesApi.getFinanceFeeSettings,
    enabled,
    staleTime: 10_000,
    retry: 1,
  })
}

export function useFinanceFeesQuery(query: FinanceFeeListQuery, enabled = true) {
  return useQuery({
    queryKey: feeKeys.list(query),
    queryFn: () => feesApi.listFinanceFees(query),
    enabled,
    staleTime: 5_000,
    retry: 1,
    placeholderData: keepPreviousData,
  })
}

function useInvalidateFees() {
  const queryClient = useQueryClient()
  return () => void queryClient.invalidateQueries({ queryKey: feeKeys.all })
}

export function useSaveFinanceFeeSettingsMutation() {
  const invalidate = useInvalidateFees()
  return useMutation({
    mutationFn: (input: { revision: number; draft: { effectiveFrom: string; tariffs: Record<PaymentMethod, FinanceFeeTariffDto> } }) =>
      feesApi.saveFinanceFeeSettings(input),
    onSuccess: () => invalidate(),
  })
}

export function useBackfillFinanceFeesMutation() {
  const invalidate = useInvalidateFees()
  return useMutation({
    mutationFn: (input: { from: string; to: string; limit?: number }) => feesApi.backfillFinanceFees(input),
    onSuccess: () => invalidate(),
  })
}

export function useConfirmFinanceFeeMutation() {
  const invalidate = useInvalidateFees()
  return useMutation({
    mutationFn: (input: ConfirmFinanceFeeInput & { assessmentId: string }) => {
      const { assessmentId, ...rest } = input
      return feesApi.confirmFinanceFee(assessmentId, rest)
    },
    onSuccess: () => invalidate(),
  })
}
