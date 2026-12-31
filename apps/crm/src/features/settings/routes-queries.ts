/** TanStack Query-хуки маршрутов поставщиков (10E). */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as routesApi from '../../lib/supplier-routes-api'
import type {
  CopyRouteInput,
  SupplierRouteDraftInput,
  SupplierRouteDto,
  SupplierRoutePatchInput,
} from '../../lib/supplier-routes-api'

export const supplierRouteKeys = {
  all: ['supplier-routes'] as const,
  list: (supplierId: string) => ['supplier-routes', supplierId] as const,
}

export function useSupplierRoutesQuery(supplierId: string | null, enabled = true) {
  return useQuery({
    queryKey: supplierRouteKeys.list(supplierId ?? 'none'),
    queryFn: () => routesApi.listSupplierRoutes(supplierId as string),
    enabled: enabled && supplierId !== null,
    staleTime: 5_000,
    retry: 1,
  })
}

function useInvalidateRoutes(supplierId: string | null) {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: supplierRouteKeys.all })
    if (supplierId) void queryClient.invalidateQueries({ queryKey: supplierRouteKeys.list(supplierId) })
  }
}

export function useCreateSupplierRouteMutation(supplierId: string | null) {
  const invalidate = useInvalidateRoutes(supplierId)
  return useMutation({
    mutationFn: (input: SupplierRouteDraftInput) => routesApi.createSupplierRoute(supplierId as string, input),
    onSuccess: () => invalidate(),
  })
}

export function usePatchSupplierRouteMutation(supplierId: string | null) {
  const invalidate = useInvalidateRoutes(supplierId)
  return useMutation({
    mutationFn: (input: SupplierRoutePatchInput & { routeId: string }) =>
      routesApi.patchSupplierRoute(input.routeId, input),
    onSuccess: () => invalidate(),
  })
}

export function useCopySupplierRouteMutation(supplierId: string | null) {
  const invalidate = useInvalidateRoutes(supplierId)
  return useMutation({
    mutationFn: (input: CopyRouteInput & { routeId: string }) => routesApi.copySupplierRoute(input.routeId, input),
    onSuccess: () => invalidate(),
  })
}

export function useArchiveSupplierRouteMutation(supplierId: string | null) {
  const invalidate = useInvalidateRoutes(supplierId)
  return useMutation({
    mutationFn: (input: { routeId: string; archived: boolean; expectedVersion: number }) =>
      routesApi.archiveSupplierRoute(input.routeId, { archived: input.archived, expectedVersion: input.expectedVersion }),
    onSuccess: () => invalidate(),
  })
}

export function useDeleteSupplierRouteMutation(supplierId: string | null) {
  const invalidate = useInvalidateRoutes(supplierId)
  return useMutation({
    mutationFn: (routeId: string) => routesApi.deleteSupplierRoute(routeId),
    onSuccess: () => invalidate(),
  })
}

export function useBulkCreateSupplierRoutesMutation(supplierId: string | null) {
  const invalidate = useInvalidateRoutes(supplierId)
  return useMutation({
    mutationFn: (items: SupplierRouteDraftInput[]) => routesApi.bulkCreateSupplierRoutes(supplierId as string, items),
    onSuccess: () => invalidate(),
  })
}

export type { SupplierRouteDto }
