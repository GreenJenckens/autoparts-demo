/** TanStack Query-хуки фото-сервера (10I1). */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as photoApi from '../../lib/photo-library-api'
import type { SavePhotoSettingsInput } from '../../lib/photo-library-api'

export const photoKeys = {
  all: ['photo-library'] as const,
  settings: ['photo-library', 'settings'] as const,
}

export function usePhotoSettingsQuery(enabled = true) {
  return useQuery({
    queryKey: photoKeys.settings,
    queryFn: photoApi.getPhotoSettings,
    enabled,
    staleTime: 10_000,
    retry: 1,
  })
}

function useInvalidatePhoto() {
  const queryClient = useQueryClient()
  return () => void queryClient.invalidateQueries({ queryKey: photoKeys.all })
}

export function useSavePhotoSettingsMutation() {
  const invalidate = useInvalidatePhoto()
  return useMutation({
    mutationFn: (input: SavePhotoSettingsInput) => photoApi.savePhotoSettings(input),
    onSuccess: () => invalidate(),
  })
}

export function useDeletePhotoApiKeyMutation() {
  const invalidate = useInvalidatePhoto()
  return useMutation({
    mutationFn: () => photoApi.deletePhotoApiKey(),
    onSuccess: () => invalidate(),
  })
}

export function useCheckPhotoSettingsMutation() {
  const invalidate = useInvalidatePhoto()
  return useMutation({
    mutationFn: () => photoApi.checkPhotoSettings(),
    onSuccess: () => invalidate(),
  })
}
