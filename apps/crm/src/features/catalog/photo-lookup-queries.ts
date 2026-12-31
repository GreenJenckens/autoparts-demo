import { useQuery } from '@tanstack/react-query'

import { lookupOfferPhoto, type OfferPhotoLookupDto } from './photo-lookup-api'

export const photoLookupKeys = {
  offer: (brand: string, article: string) => ['catalog', 'offer-photo', brand.trim().toLowerCase(), article.trim()] as const,
}

/**
 * Кэш по (brand, article) в памяти react-query: одинаковые пары в выдаче
 * не создают повторных запросов, staleTime 10 минут и без refocus-спама.
 */
export function useOfferPhotoLookupQuery(brand: string, article: string, enabled = true) {
  const normalizedBrand = brand.trim()
  const normalizedArticle = article.trim()
  return useQuery<OfferPhotoLookupDto>({
    queryKey: photoLookupKeys.offer(normalizedBrand, normalizedArticle),
    queryFn: () => lookupOfferPhoto({ brand: normalizedBrand, article: normalizedArticle, limit: 2 }),
    enabled: enabled && normalizedBrand.length > 0 && normalizedArticle.length > 0,
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    retry: 0,
    refetchOnWindowFocus: false,
  })
}
