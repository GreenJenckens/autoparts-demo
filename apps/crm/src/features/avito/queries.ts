/** TanStack Query-хуки Avito-выгрузки (10G1). */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as avitoApi from '../../lib/avito-api'
import type { AvitoProfileDraftInput } from '../../lib/avito-api'

export const avitoKeys = {
  all: ['avito'] as const,
  capabilities: ['avito', 'capabilities'] as const,
  profiles: ['avito', 'profiles'] as const,
  profile: (id: string) => ['avito', 'profile', id] as const,
  generations: (profileId: string) => ['avito', 'generations', profileId] as const,
  feedToken: (profileId: string) => ['avito', 'feed-token', profileId] as const,
}

export function useAvitoCapabilitiesQuery() {
  return useQuery({ queryKey: avitoKeys.capabilities, queryFn: avitoApi.getAvitoCapabilities, staleTime: 30_000, retry: 1 })
}

export function useAvitoProfilesQuery() {
  return useQuery({ queryKey: avitoKeys.profiles, queryFn: avitoApi.listAvitoProfiles, staleTime: 10_000, retry: 1 })
}

export function useAvitoGenerationsQuery(profileId: string | null, enabled = true) {
  return useQuery({
    queryKey: avitoKeys.generations(profileId ?? 'none'),
    queryFn: () => avitoApi.listAvitoGenerations(profileId as string),
    enabled: enabled && profileId !== null,
    staleTime: 5_000,
    retry: 1,
  })
}

export function useAvitoFeedTokenQuery(profileId: string | null, enabled = true) {
  return useQuery({
    queryKey: avitoKeys.feedToken(profileId ?? 'none'),
    queryFn: () => avitoApi.getAvitoFeedToken(profileId as string),
    enabled: enabled && profileId !== null,
    staleTime: 5_000,
    retry: 1,
  })
}

function useInvalidateAvito() {
  const queryClient = useQueryClient()
  return (profileId?: string | null) => {
    void queryClient.invalidateQueries({ queryKey: avitoKeys.all })
    if (profileId) void queryClient.invalidateQueries({ queryKey: avitoKeys.profile(profileId) })
  }
}

export function useCreateAvitoProfileMutation() {
  const invalidate = useInvalidateAvito()
  return useMutation({
    mutationFn: (input: { requestId: string; draft: AvitoProfileDraftInput }) => avitoApi.createAvitoProfile(input),
    onSuccess: () => invalidate(),
  })
}

export function useUpdateAvitoProfileMutation() {
  const invalidate = useInvalidateAvito()
  return useMutation({
    mutationFn: (input: { profileId: string; version: number; draft: Partial<AvitoProfileDraftInput> }) =>
      avitoApi.updateAvitoProfile(input.profileId, { version: input.version, draft: input.draft }),
    onSuccess: () => invalidate(),
  })
}

export function useEnableAvitoProfileMutation() {
  const invalidate = useInvalidateAvito()
  return useMutation({
    mutationFn: (input: { profileId: string; version: number; enabled: boolean }) =>
      avitoApi.setAvitoProfileEnabled(input.profileId, { version: input.version, enabled: input.enabled }),
    onSuccess: () => invalidate(),
  })
}

export function useCopyAvitoProfileMutation() {
  const invalidate = useInvalidateAvito()
  return useMutation({
    mutationFn: (input: { profileId: string; requestId: string; name: string }) =>
      avitoApi.copyAvitoProfile(input.profileId, { requestId: input.requestId, name: input.name }),
    onSuccess: () => invalidate(),
  })
}

export function useDeleteAvitoProfileMutation() {
  const invalidate = useInvalidateAvito()
  return useMutation({
    mutationFn: (profileId: string) => avitoApi.deleteAvitoProfile(profileId),
    onSuccess: () => invalidate(),
  })
}

export function useCreateAvitoGenerationMutation() {
  const invalidate = useInvalidateAvito()
  return useMutation({
    mutationFn: (input: { profileId: string; version: number; requestId: string }) =>
      avitoApi.createAvitoGeneration(input.profileId, { version: input.version, requestId: input.requestId }),
    onSuccess: (_generation, input) => invalidate(input.profileId),
  })
}

export function useActivateAvitoGenerationMutation() {
  const invalidate = useInvalidateAvito()
  return useMutation({
    mutationFn: (input: { profileId: string; generationId: string }) => avitoApi.activateAvitoGeneration(input.profileId, input.generationId),
    onSuccess: (_profile, input) => invalidate(input.profileId),
  })
}

export function useChangeAvitoFeedTokenMutation() {
  const invalidate = useInvalidateAvito()
  return useMutation({
    mutationFn: (input: { profileId: string; version: number; action: 'create' | 'rotate' | 'disable' }) =>
      avitoApi.changeAvitoFeedToken(input.profileId, { version: input.version, action: input.action }),
    onSuccess: (_result, input) => invalidate(input.profileId),
  })
}
