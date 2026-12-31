/** TanStack Query-хуки импорта прайсов поставщиков (10F1). */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as pricesApi from '../../lib/price-import-api'
import type {
  CreatePriceSourceInput,
  PriceMappingDto,
  PriceSourceDto,
  UpdatePriceSourceInput,
  UploadPriceFileInput,
} from '../../lib/price-import-api'

export const priceKeys = {
  all: ['supplier-prices'] as const,
  sources: (supplierId?: string) => ['supplier-prices', 'sources', supplierId ?? 'all'] as const,
  versions: (sourceId: string) => ['supplier-prices', 'versions', sourceId] as const,
  offers: (versionId: string) => ['supplier-prices', 'offers', versionId] as const,
}

export function usePriceSourcesQuery(supplierId?: string) {
  return useQuery({
    queryKey: priceKeys.sources(supplierId),
    queryFn: () => pricesApi.listPriceSources(supplierId),
    staleTime: 5_000,
    retry: 1,
  })
}

function useInvalidatePrices() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: priceKeys.all })
  }
}

export function useCreatePriceSourceMutation() {
  const invalidate = useInvalidatePrices()
  return useMutation({
    mutationFn: (input: CreatePriceSourceInput) => pricesApi.createPriceSource(input),
    onSuccess: () => invalidate(),
  })
}

export function useUpdatePriceSourceMutation() {
  const invalidate = useInvalidatePrices()
  return useMutation({
    mutationFn: (input: { sourceId: string; patch: UpdatePriceSourceInput }) =>
      pricesApi.updatePriceSource(input.sourceId, input.patch),
    onSuccess: () => invalidate(),
  })
}

export function useCheckSourceMailMutation() {
  return useMutation({
    mutationFn: (sourceId: string) => pricesApi.checkSourceMail(sourceId),
  })
}

export function useDeletePriceSourceMutation() {
  const invalidate = useInvalidatePrices()
  return useMutation({
    mutationFn: (sourceId: string) => pricesApi.deletePriceSource(sourceId),
    onSuccess: () => invalidate(),
  })
}

export function useUploadPriceFileMutation() {
  return useMutation({
    mutationFn: (input: { sourceId: string; file: UploadPriceFileInput }) =>
      pricesApi.uploadPriceFile(input.sourceId, input.file),
  })
}

export function usePreviewPriceFileMutation() {
  return useMutation({
    mutationFn: (input: { sourceId: string; fileId: string; mapping: PriceMappingDto }) =>
      pricesApi.previewPriceFile(input.sourceId, input.fileId, input.mapping),
  })
}

export function useCreatePriceVersionMutation() {
  const invalidate = useInvalidatePrices()
  return useMutation({
    mutationFn: (input: { sourceId: string; fileId: string; mapping: PriceMappingDto }) =>
      pricesApi.createPriceVersion(input.sourceId, input),
    onSuccess: () => invalidate(),
  })
}

export function useActivatePriceVersionMutation() {
  const invalidate = useInvalidatePrices()
  return useMutation({
    mutationFn: (versionId: string) => pricesApi.activatePriceVersion(versionId),
    onSuccess: () => invalidate(),
  })
}

export function usePriceVersionsQuery(sourceId: string | null, enabled = true) {
  return useQuery({
    queryKey: priceKeys.versions(sourceId ?? 'none'),
    queryFn: () => pricesApi.listPriceVersions(sourceId as string),
    enabled: enabled && sourceId !== null,
    staleTime: 5_000,
    retry: 1,
  })
}

export function usePriceVersionOffersQuery(versionId: string | null, offset: number, enabled = true) {
  return useQuery({
    queryKey: priceKeys.offers(versionId ?? 'none'),
    queryFn: () => pricesApi.listPriceVersionOffers(versionId as string, { limit: 20, offset }),
    enabled: enabled && versionId !== null,
    staleTime: 10_000,
    retry: 1,
    placeholderData: (previous) => previous,
  })
}

export type { PriceSourceDto }
