/** TanStack Query-хуки отчётов: продажи и прибыль (прибыль — только владельцу). */

import { useQuery } from '@tanstack/react-query'

import { getProfitReport, getSalesReport, type SalesGroupBy } from '../../lib/reports-api'

export const reportsKeys = {
  all: ['reports'] as const,
  sales: (params: { from: string; to: string; groupBy: SalesGroupBy }) => ['reports', 'sales', params] as const,
  profit: (params: { from: string; to: string }) => ['reports', 'profit', params] as const,
}

export function useSalesReportQuery(params: { from: string; to: string; groupBy: SalesGroupBy }, enabled = true) {
  return useQuery({
    queryKey: reportsKeys.sales(params),
    queryFn: () => getSalesReport(params),
    enabled,
    staleTime: 15_000,
    retry: 1,
  })
}

export function useProfitReportQuery(params: { from: string; to: string }, enabled = true) {
  return useQuery({
    queryKey: reportsKeys.profit(params),
    queryFn: () => getProfitReport(params),
    enabled,
    staleTime: 15_000,
    retry: 1,
  })
}
