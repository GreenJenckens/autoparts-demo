/** TanStack Query-хуки обмена с 1С (10H1). */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as accountingApi from '../../lib/accounting-api'
import type { AccountingDraftDto } from '../../lib/accounting-api'

export const accountingKeys = {
  all: ['accounting-exchange'] as const,
  context: ['accounting-exchange', 'context'] as const,
}

export function useAccountingContextQuery() {
  return useQuery({
    queryKey: accountingKeys.context,
    queryFn: accountingApi.getAccountingContext,
    staleTime: 10_000,
    retry: 1,
  })
}

function useInvalidateAccounting() {
  const queryClient = useQueryClient()
  return () => void queryClient.invalidateQueries({ queryKey: accountingKeys.all })
}

export function useSaveAccountingSettingsMutation() {
  const invalidate = useInvalidateAccounting()
  return useMutation({
    mutationFn: (input: { revision: number; draft: AccountingDraftDto }) => accountingApi.saveAccountingSettings(input),
    onSuccess: () => invalidate(),
  })
}

export function useCreateAccountingPackageMutation() {
  const invalidate = useInvalidateAccounting()
  return useMutation({
    mutationFn: (input: { requestId: string; revision: number; from: string; to: string }) => accountingApi.createAccountingPackage(input),
    onSuccess: () => invalidate(),
  })
}

export function useDownloadAccountingPackageMutation() {
  return useMutation({
    mutationFn: (packageId: string) => accountingApi.saveAccountingPackageFile(packageId),
  })
}
