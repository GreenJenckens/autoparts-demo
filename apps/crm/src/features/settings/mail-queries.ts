import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as mailApi from '../../lib/mail-api'
import type { SaveMailSettingsInput } from '../../lib/mail-api'

export const mailKeys = {
  all: ['settings', 'mail'] as const,
  settings: ['settings', 'mail', 'settings'] as const,
}

export function useMailSettingsQuery(enabled = true) {
  return useQuery({
    queryKey: mailKeys.settings,
    queryFn: mailApi.getMailSettings,
    enabled,
    staleTime: 10_000,
    retry: 1,
  })
}

function useInvalidateMail() {
  const queryClient = useQueryClient()
  return () => void queryClient.invalidateQueries({ queryKey: mailKeys.all })
}

export function useSaveMailSettingsMutation() {
  const invalidate = useInvalidateMail()
  return useMutation({
    mutationFn: (input: SaveMailSettingsInput) => mailApi.saveMailSettings(input),
    onSuccess: () => invalidate(),
  })
}

export function useTestMailMutation() {
  return useMutation({
    mutationFn: (to?: string) => mailApi.sendTestMail(to),
  })
}

export function useDeleteMailSettingsMutation() {
  const invalidate = useInvalidateMail()
  return useMutation({
    mutationFn: () => mailApi.deleteMailSettings(),
    onSuccess: () => invalidate(),
  })
}
