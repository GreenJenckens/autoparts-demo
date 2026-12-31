/** TanStack Query-хуки почты прайсов (10F2). */

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as mailApi from '../../lib/price-mail-api'
import type { MailEventsQuery, SaveMailboxSettingsInput } from '../../lib/price-mail-api'

export const priceMailKeys = {
  all: ['price-mail'] as const,
  settings: ['price-mail', 'settings'] as const,
  events: (query: MailEventsQuery) => ['price-mail', 'events', query] as const,
}

export function useMailboxSettingsQuery() {
  return useQuery({
    queryKey: priceMailKeys.settings,
    queryFn: mailApi.getMailboxSettings,
    staleTime: 10_000,
    retry: 1,
  })
}

export function useMailEventsQuery(query: MailEventsQuery) {
  return useQuery({
    queryKey: priceMailKeys.events(query),
    queryFn: () => mailApi.listMailEvents(query),
    staleTime: 10_000,
    retry: 1,
    placeholderData: keepPreviousData,
  })
}

function useMailInvalidator() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: priceMailKeys.all })
  }
}

export function useSaveMailboxSettingsMutation() {
  const invalidate = useMailInvalidator()
  return useMutation({
    mutationFn: (input: SaveMailboxSettingsInput) => mailApi.saveMailboxSettings(input),
    onSuccess: () => invalidate(),
  })
}

export function useDeleteMailboxPasswordMutation() {
  const invalidate = useMailInvalidator()
  return useMutation({
    mutationFn: () => mailApi.deleteMailboxPassword(),
    onSuccess: () => invalidate(),
  })
}

export function useCheckMailboxMutation() {
  const invalidate = useMailInvalidator()
  return useMutation({
    mutationFn: () => mailApi.checkMailbox(),
    onSuccess: () => invalidate(),
  })
}

export function usePollMailboxMutation() {
  const invalidate = useMailInvalidator()
  return useMutation({
    mutationFn: (limit?: number) => mailApi.pollMailbox(limit),
    onSuccess: () => invalidate(),
  })
}
