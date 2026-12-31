/** TanStack Query-хуки закупочного учёта (10J2). */

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as purchasesApi from '../../lib/purchases-api'
import type {
  AllocationInput,
  PurchaseProfileInput,
  PurchaseQueryInput,
  VerificationInput,
} from '../../lib/purchases-api'

export const purchaseKeys = {
  all: ['purchases'] as const,
  context: (query: PurchaseQueryInput) => ['purchases', 'context', query] as const,
}

export function usePurchaseContextQuery(query: PurchaseQueryInput, enabled = true) {
  return useQuery({
    queryKey: purchaseKeys.context(query),
    queryFn: () => purchasesApi.getPurchaseAccountingContext(query),
    enabled,
    staleTime: 5_000,
    retry: 1,
    placeholderData: keepPreviousData,
  })
}

function useInvalidatePurchases() {
  const queryClient = useQueryClient()
  return () => void queryClient.invalidateQueries({ queryKey: purchaseKeys.all })
}

export function useSavePurchaseProfileMutation() {
  const invalidate = useInvalidatePurchases()
  return useMutation({
    mutationFn: (input: { version: number; draft: PurchaseProfileInput }) => purchasesApi.savePurchaseProfile(input),
    onSuccess: () => invalidate(),
  })
}

export function useSavePurchaseVerificationMutation() {
  const invalidate = useInvalidatePurchases()
  return useMutation({
    mutationFn: (input: VerificationInput) => purchasesApi.savePurchaseVerification(input),
    onSuccess: () => invalidate(),
  })
}

export function useAllocatePurchasePaymentMutation() {
  const invalidate = useInvalidatePurchases()
  return useMutation({
    mutationFn: (input: AllocationInput) => purchasesApi.allocatePurchasePayment(input),
    onSuccess: () => invalidate(),
  })
}

export function useReversePurchaseAllocationMutation() {
  const invalidate = useInvalidatePurchases()
  return useMutation({
    mutationFn: (input: { allocationId: string; requestId: string; reason: string }) =>
      purchasesApi.reversePurchaseAllocation(input.allocationId, { requestId: input.requestId, reason: input.reason }),
    onSuccess: () => invalidate(),
  })
}
