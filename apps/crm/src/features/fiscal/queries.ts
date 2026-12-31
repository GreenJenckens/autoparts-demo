/** TanStack Query-хуки КОМТЕТ: настройки, проверка, предпросмотр и фискальные чеки (10B2b). */

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as fiscalApi from '../../lib/fiscal-api'
import type {
  CreateFiscalReceiptInput,
  FiscalCheckResultDto,
  FiscalPreviewInput,
  FiscalPreviewResponseDto,
  FiscalReceiptsListParams,
  FiscalSettingsDto,
  FiscalSettingsSaveInput,
} from '../../lib/fiscal-api'

export const fiscalKeys = {
  all: ['fiscal'] as const,
  settings: ['fiscal', 'settings'] as const,
  receipts: (params: FiscalReceiptsListParams) => ['fiscal', 'receipts', params] as const,
  receipt: (id: string) => ['fiscal', 'receipt', id] as const,
}

export function useFiscalSettingsQuery(enabled = true) {
  return useQuery({
    queryKey: fiscalKeys.settings,
    queryFn: fiscalApi.getFiscalSettings,
    enabled,
    staleTime: 15_000,
    retry: 1,
  })
}

export function useSaveFiscalSettingsMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: FiscalSettingsSaveInput) => fiscalApi.saveFiscalSettings(input),
    onSuccess: (settings) => {
      queryClient.setQueryData<FiscalSettingsDto>(fiscalKeys.settings, settings)
    },
  })
}

/** Проверка доступа — read-only; результат обновляет lastCheckedAt/status на сервере. */
export function useCheckFiscalAccessMutation() {
  const queryClient = useQueryClient()
  return useMutation<FiscalCheckResultDto>({
    mutationFn: () => fiscalApi.checkFiscalAccess(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: fiscalKeys.settings })
    },
  })
}

/** Предпросмотр чека: ничего не отправляет и не пишет в fiscal_receipts. */
export function useFiscalPreviewMutation() {
  return useMutation<FiscalPreviewResponseDto, Error, FiscalPreviewInput>({
    mutationFn: (input) => fiscalApi.previewFiscalReceipt(input),
  })
}

export function useFiscalReceiptsQuery(params: FiscalReceiptsListParams, enabled = true) {
  return useQuery({
    queryKey: fiscalKeys.receipts(params),
    queryFn: () => fiscalApi.listFiscalReceipts(params),
    enabled,
    staleTime: 5_000,
    retry: 1,
    placeholderData: keepPreviousData,
  })
}

function useReceiptsInvalidator() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: fiscalKeys.all })
  }
}

/** POST /fiscal/receipts — создать чек по previewHash (идемпотентно по requestId). */
export function useCreateFiscalReceiptMutation() {
  const invalidate = useReceiptsInvalidator()
  return useMutation({
    mutationFn: (input: CreateFiscalReceiptInput) => fiscalApi.createFiscalReceipt(input),
    onSuccess: () => invalidate(),
  })
}

/** POST /fiscal/receipts/:id/send — отправка pending-чека (unknown не повторяется). */
export function useSendFiscalReceiptMutation() {
  const invalidate = useReceiptsInvalidator()
  return useMutation({
    mutationFn: (receiptId: string) => fiscalApi.sendFiscalReceipt(receiptId),
    onSuccess: () => invalidate(),
  })
}

/** POST /fiscal/receipts/:id/sync — сверка queued/unknown без отправки. */
export function useSyncFiscalReceiptMutation() {
  const invalidate = useReceiptsInvalidator()
  return useMutation({
    mutationFn: (receiptId: string) => fiscalApi.syncFiscalReceipt(receiptId),
    onSuccess: () => invalidate(),
  })
}
