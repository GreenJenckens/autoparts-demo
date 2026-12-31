import { useQuery } from '@tanstack/react-query'

import { healthQueryOptions } from './query-client'

export type ApiAvailability = 'checking' | 'online' | 'degraded' | 'offline'

export interface HealthStatus {
  availability: ApiAvailability
  /** Человеческий статус API. */
  apiLabel: string
  /** Человеческий статус базы данных. */
  dbLabel: string
  version: string | null
  isFetching: boolean
  refetch: () => void
  updatedAt: number | null
}

/**
 * Реальное состояние API: никакой «зелёной галочки по умолчанию».
 * `degraded` — сервер ответил, но база данных недоступна.
 */
export function useHealth(): HealthStatus {
  const query = useQuery(healthQueryOptions())

  const availability: ApiAvailability = query.isPending
    ? 'checking'
    : query.isError
      ? 'offline'
      : query.data?.db === 'down'
        ? 'degraded'
        : 'online'

  const apiLabel =
    availability === 'checking'
      ? 'API: проверяем…'
      : availability === 'online'
        ? 'API: доступен'
        : availability === 'degraded'
          ? 'API: доступен, БД недоступна'
          : 'API: нет связи'

  const dbLabel =
    availability === 'online' ? 'доступна' : availability === 'degraded' ? 'недоступна' : 'нет данных'

  return {
    availability,
    apiLabel,
    dbLabel,
    version: query.data?.version ?? null,
    isFetching: query.isFetching,
    refetch: () => {
      void query.refetch()
    },
    updatedAt: query.dataUpdatedAt > 0 ? query.dataUpdatedAt : null,
  }
}
