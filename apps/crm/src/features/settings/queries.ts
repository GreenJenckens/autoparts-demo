/** TanStack Query-хуки настроек: компания, профиль, сессии, API-ключи, интеграции. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as companyApi from '../../lib/company-api'
import type { CompanyPatch } from '../../lib/company-model'
import * as integrationsApi from '../../lib/integrations-api'
import type { IntegrationSecretKind, SaveSecretInput } from '../../lib/integrations-api'
import { updateSessionCompany, updateSessionUser } from '../../lib/session'
import * as settingsApi from '../../lib/settings-api'
import type { ProfilePatch } from '../../lib/settings-api'

export const settingsKeys = {
  all: ['settings'] as const,
  company: ['settings', 'company'] as const,
  sessions: ['settings', 'sessions'] as const,
  apiKeys: ['settings', 'api-keys'] as const,
  integrations: ['settings', 'integrations'] as const,
}

export function useCompanyQuery(enabled = true) {
  return useQuery({
    queryKey: settingsKeys.company,
    queryFn: companyApi.getCompany,
    enabled,
    staleTime: 15_000,
    retry: 1,
  })
}

export function usePatchCompanyMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (patch: CompanyPatch) => companyApi.patchCompany(patch),
    onSuccess: (company) => {
      queryClient.setQueryData(settingsKeys.company, company)
      // Название компании показывается в оболочке — обновляем сессию точечно,
      // без полного перезапроса /auth/me (он размонтирует страницу и теряет уведомление).
      updateSessionCompany({ name: company.name, inn: company.inn })
    },
  })
}

export function useSessionsQuery(enabled = true) {
  return useQuery({
    queryKey: settingsKeys.sessions,
    queryFn: settingsApi.listSessions,
    enabled,
    staleTime: 10_000,
    retry: 1,
  })
}

export function useRevokeSessionMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => settingsApi.revokeSession(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.sessions })
    },
  })
}

export function useRevokeOtherSessionsMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => settingsApi.revokeOtherSessions(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.sessions })
    },
  })
}

export function useUpdateProfileMutation() {
  return useMutation({
    mutationFn: (patch: ProfilePatch) => settingsApi.updateProfile(patch),
    onSuccess: (user) => {
      // После смены email/имени обновляем сессию: оболочка показывает новые данные.
      updateSessionUser({ name: user.name, email: user.email })
    },
  })
}

export function useChangePasswordMutation() {
  return useMutation({
    mutationFn: (input: { currentPassword: string; newPassword: string }) =>
      settingsApi.changePassword(input.currentPassword, input.newPassword),
  })
}

export function useApiKeysQuery(enabled: boolean) {
  return useQuery({
    queryKey: settingsKeys.apiKeys,
    queryFn: settingsApi.listApiKeys,
    enabled,
    staleTime: 10_000,
    retry: 1,
  })
}

export function useCreateApiKeyMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (name: string) => settingsApi.createApiKey(name),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.apiKeys })
    },
  })
}

export function useRevokeApiKeyMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => settingsApi.revokeApiKey(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.apiKeys })
    },
  })
}

export function useIntegrationsQuery(enabled: boolean) {
  return useQuery({
    queryKey: settingsKeys.integrations,
    queryFn: settingsApi.loadIntegrations,
    enabled,
    staleTime: 30_000,
    retry: 1,
  })
}

/** PUT секрета интеграции; после успеха статусы поставщиков перезапрашиваются (secretConfigured). */
export function useSaveIntegrationSecretMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: SaveSecretInput) => integrationsApi.saveIntegrationSecret(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.integrations })
    },
  })
}

/** DELETE секрета интеграции; 404 — секрет уже удалён (показывается как есть). */
export function useDeleteIntegrationSecretMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { kind: IntegrationSecretKind; integrationId: string }) =>
      integrationsApi.deleteIntegrationSecret(input.kind, input.integrationId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.integrations })
    },
  })
}
