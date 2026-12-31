/** TanStack Query-хуки терминала Альфа-Банка (10C1/10C-UI). */

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as terminalApi from '../../lib/terminal-api'
import type {
  CreateTerminalCommandInput,
  ManualResolutionInput,
  PreviewTerminalCommandInput,
  SaveTerminalSettingsInput,
  TerminalCommandsParams,
} from '../../lib/terminal-api'
import { commandsNeedPolling } from '../../lib/terminal-model'

export const terminalKeys = {
  all: ['terminal'] as const,
  settings: ['terminal', 'settings'] as const,
  agents: ['terminal', 'agents'] as const,
  commands: (params: TerminalCommandsParams) => ['terminal', 'commands', params] as const,
}

export function useTerminalSettingsQuery(enabled = true) {
  return useQuery({
    queryKey: terminalKeys.settings,
    queryFn: terminalApi.getTerminalSettings,
    enabled,
    staleTime: 10_000,
    retry: 1,
  })
}

export function useSaveTerminalSettingsMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: SaveTerminalSettingsInput) => terminalApi.saveTerminalSettings(input),
    onSuccess: (settings) => {
      queryClient.setQueryData(terminalKeys.settings, settings)
    },
  })
}

export function useCreateTerminalPairingMutation() {
  return useMutation({
    mutationFn: (input: { installationNonce?: string; workstation?: string }) => terminalApi.createTerminalPairing(input),
  })
}

export function useTerminalAgentsQuery(enabled = true) {
  return useQuery({
    queryKey: terminalKeys.agents,
    queryFn: terminalApi.listTerminalAgents,
    enabled,
    staleTime: 5_000,
    retry: 1,
  })
}

export function useRevokeTerminalAgentMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (agentId: string) => terminalApi.revokeTerminalAgent(agentId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: terminalKeys.agents })
    },
  })
}

export function useTerminalCommandsQuery(params: TerminalCommandsParams, enabled = true) {
  return useQuery({
    queryKey: terminalKeys.commands(params),
    queryFn: () => terminalApi.listTerminalCommands(params),
    enabled,
    staleTime: 2_000,
    retry: 1,
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (commandsNeedPolling(query.state.data?.items ?? []) ? 2_000 : false),
  })
}

export function usePreviewTerminalCommandMutation() {
  return useMutation({
    mutationFn: (input: PreviewTerminalCommandInput) => terminalApi.previewTerminalCommand(input),
  })
}

export function useCreateTerminalCommandMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateTerminalCommandInput) => terminalApi.createTerminalCommand(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: terminalKeys.all })
    },
  })
}

export function useCancelTerminalCommandMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (commandId: string) => terminalApi.cancelTerminalCommand(commandId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: terminalKeys.all })
    },
  })
}

export function useManualResolutionMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { commandId: string; resolution: ManualResolutionInput }) =>
      terminalApi.resolveTerminalCommandManually(input.commandId, input.resolution),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: terminalKeys.all })
    },
  })
}
