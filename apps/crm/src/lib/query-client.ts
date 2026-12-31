import { QueryClient, queryOptions } from '@tanstack/react-query'

import { apiFetch } from './api'

/** Один клиент кэша на всё приложение (создан вне React, чтобы guards могли им пользоваться). */
function makeClient() {
  return new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 10_000,
    },
  },
  })
}
export let queryClient = makeClient()

/** A late callback may still retain the old client: never reuse it for a new identity. */
export function rotateQueryClient(): void {
  queryClient.clear()
  queryClient = makeClient()
}

export interface SetupStatus {
  companyExists: boolean
}

/** Публичный статус первичной настройки: нужен ли экран /setup. */
export function setupStatusQueryOptions() {
  return queryOptions({
    queryKey: ['setup', 'status'],
    queryFn: () => apiFetch<SetupStatus>('/setup/status', { skipUnauthorizedHandler: true }),
    staleTime: 30_000,
    retry: 1,
  })
}

export interface HealthResponse {
  status: string
  db: 'ok' | 'down'
  version: string
}

/** Публичный health API: показываем реальное состояние, а не «всё хорошо». */
export function healthQueryOptions() {
  return queryOptions({
    queryKey: ['health'],
    queryFn: () => apiFetch<HealthResponse>('/health', { skipUnauthorizedHandler: true }),
    staleTime: 10_000,
    retry: 1,
    refetchInterval: 30_000,
  })
}
