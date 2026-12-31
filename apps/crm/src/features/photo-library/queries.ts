/** TanStack Query-хуки фотобиблиотеки (T3 API, CONTRACT.md §6.2). */

import { useInfiniteQuery, useQuery } from '@tanstack/react-query'

import {
  fetchPhotoLibrary,
  fetchPhotoLibraryBrands,
  fetchPhotoLibraryStats,
  type PhotoLibraryQuery,
} from './api'
import { fetchAvitoPhotoProgress } from './avito-progress-api'

export const photoLibraryKeys = {
  all: ['photo-library'] as const,
  stats: ['photo-library', 'stats'] as const,
  brands: (q: string) => ['photo-library', 'brands', q] as const,
  browse: (query: { q: string; brand: string; sort: 'new' | 'brand' }) =>
    ['photo-library', 'browse', query] as const,
}

export function usePhotoLibraryStatsQuery() {
  return useQuery({
    queryKey: photoLibraryKeys.stats,
    queryFn: fetchPhotoLibraryStats,
    staleTime: 60_000,
    retry: 1,
  })
}

export function usePhotoLibraryBrandsQuery(q: string) {
  return useQuery({
    queryKey: photoLibraryKeys.brands(q.trim()),
    queryFn: () => fetchPhotoLibraryBrands(q),
    staleTime: 60_000,
    retry: 1,
  })
}

/**
 * Бесконечная сетка: сервер отдаёт nextCursor (base64url offset).
 * Старые страницы сохраняются при «Показать ещё», как требует UI.
 */
export function usePhotoLibraryBrowseQuery(query: {
  q: string
  brand: string
  sort: 'new' | 'brand'
  limit?: number
}) {
  const normalized = {
    q: query.q.trim(),
    brand: query.brand,
    sort: query.sort,
  }
  return useInfiniteQuery({
    queryKey: photoLibraryKeys.browse(normalized),
    queryFn: ({ pageParam }) =>
      fetchPhotoLibrary({
        q: normalized.q || undefined,
        brand: normalized.brand || undefined,
        sort: normalized.sort,
        limit: query.limit ?? 48,
        cursor: (pageParam as string | null | undefined) ?? undefined,
      } satisfies PhotoLibraryQuery),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    staleTime: 30_000,
    retry: 1,
  })
}

/** task-130: прогресс фонового фото-фолбэка для Авито; автообновление 15 с. */
export function useAvitoPhotoProgressQuery(enabled: boolean) {
  return useQuery({
    queryKey: ['photo-library', 'avito-progress'],
    queryFn: fetchAvitoPhotoProgress,
    enabled,
    staleTime: 10_000,
    retry: 1,
    refetchOnWindowFocus: false,
    refetchInterval: enabled ? 15_000 : false,
  })
}
