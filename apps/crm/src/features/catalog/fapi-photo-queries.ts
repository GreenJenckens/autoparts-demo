import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { getCachedFapiPhoto, requestFapiPhoto, type FapiPhotoCacheDto } from './fapi-photo-api'

export const fapiPhotoKeys = {
  photo: (brand: string, article: string) =>
    ['catalog', 'fapi-photo', brand.trim().toUpperCase(), article.trim().toUpperCase()] as const,
}

/** GET кеша FAPI только после того, как пользователь открыл FAPI-действие. */
export function useFapiPhotoCacheQuery(brand: string, article: string, enabled: boolean) {
  return useQuery<FapiPhotoCacheDto>({
    queryKey: fapiPhotoKeys.photo(brand, article),
    queryFn: () => getCachedFapiPhoto(brand, article),
    enabled: enabled && brand.trim().length > 0 && article.trim().length > 0,
    staleTime: 30 * 60_000,
    gcTime: 60 * 60_000,
    retry: 0,
    refetchOnWindowFocus: false,
  })
}

/** POST платного фото; после успеха кладём object URL/URL в кеш react-query. */
export function useRequestFapiPhotoMutation(brand: string, article: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => requestFapiPhoto(brand, article),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: fapiPhotoKeys.photo(brand, article) })
    },
  })
}
