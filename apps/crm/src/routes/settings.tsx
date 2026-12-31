import { useNavigate, useSearch } from '@tanstack/react-router'
import { RotateCw } from 'lucide-react'
import { useState } from 'react'

import { ApiKeysTab } from '../features/settings/ApiKeysTab'
import { CompanyTab } from '../features/settings/CompanyTab'
import { IntegrationsTab } from '../features/settings/IntegrationsTab'
import { ProfileTab } from '../features/settings/ProfileTab'
import { SecurityTab } from '../features/settings/SecurityTab'
import { SessionsTab } from '../features/settings/SessionsTab'
import { SettingsTabs } from '../features/settings/SettingsTabs'
import {
  Set2State,
  SettingsV2Board,
  SettingsV2Hero,
  type SettingsBoardInput,
} from '../features/settings/SettingsV2Layout'
import { AccountingExchangeTab } from '../features/settings/AccountingExchangeTab'
import { PhotoLibraryCard } from '../features/settings/PhotoLibraryCard'
import { MailSettingsCard } from '../features/settings/MailSettingsCard'
import { SupplierPricesTab } from '../features/settings/SupplierPricesTab'
import { SupplierRoutesTab } from '../features/settings/SupplierRoutesTab'
import {
  useCheckFiscalAccessMutation,
  useFiscalSettingsQuery,
  useSaveFiscalSettingsMutation,
} from '../features/fiscal/queries'
import {
  useCreateTerminalPairingMutation,
  useRevokeTerminalAgentMutation,
  useSaveTerminalSettingsMutation,
  useTerminalAgentsQuery,
  useTerminalSettingsQuery,
} from '../features/terminal/queries'
import {
  useApiKeysQuery,
  useChangePasswordMutation,
  useCompanyQuery,
  useCreateApiKeyMutation,
  useIntegrationsQuery,
  usePatchCompanyMutation,
  useRevokeApiKeyMutation,
  useRevokeOtherSessionsMutation,
  useRevokeSessionMutation,
  useSaveIntegrationSecretMutation,
  useDeleteIntegrationSecretMutation,
  useSessionsQuery,
  useUpdateProfileMutation,
} from '../features/settings/queries'
import { describeCompanyError, isVersionConflict } from '../lib/company-api'
import { can } from '../lib/rbac'
import { describeSettingsError, type CreatedApiKey } from '../lib/settings-api'
import {
  SETTINGS_TABS,
  parseSettingsTab,
  summarizeIntegrations,
  visibleSettingsTabs,
  type SettingsTabId,
} from '../lib/settings-model'
import { useSession } from '../lib/session'

/**
 * `/settings` — вкладки по правам: Компания (settings:manage), Профиль и Сессии
 * (свои, доступны всем), API-ключи (владелец), Интеграции (settings:manage, чтение).
 * Вкладка живёт в URL (`?tab=`), чтобы ссылку можно было сохранить.
 *
 * Экран v2: hero с реальными часами/ролью, тёмное табло из сводок запросов
 * (подключения, версия реквизитов, сессии, API-ключи, доступные разделы) и
 * underline-вкладки. Сводные запросы читаются сразу для табло; остальные
 * карточки интеграций грузятся только на своей вкладке, как и раньше.
 */
export function SettingsPage() {
  const session = useSession()
  const search = useSearch({ from: '/app/settings' })
  const navigate = useNavigate({ from: '/settings' })

  const [companyError, setCompanyError] = useState<unknown>(null)
  const [companyNotice, setCompanyNotice] = useState<string | null>(null)
  const [profileError, setProfileError] = useState<string | null>(null)
  const [profileNotice, setProfileNotice] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [passwordNotice, setPasswordNotice] = useState<string | null>(null)
  const [sessionsError, setSessionsError] = useState<string | null>(null)
  const [sessionsNotice, setSessionsNotice] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [createdKey, setCreatedKey] = useState<CreatedApiKey | null>(null)
  const [keyCreateError, setKeyCreateError] = useState<string | null>(null)
  const [keyRevokeError, setKeyRevokeError] = useState<string | null>(null)
  const [revokingKeyId, setRevokingKeyId] = useState<string | null>(null)

  const role = session.status === 'authenticated' ? session.user.role : null
  const active: SettingsTabId = role ? parseSettingsTab(search['tab'], role) : 'profile'
  const canManageSettings = role ? can(role, 'settings:manage') : false
  const isOwner = role === 'owner'

  const companyQuery = useCompanyQuery(canManageSettings)
  const sessionsQuery = useSessionsQuery(true)
  const apiKeysQuery = useApiKeysQuery(isOwner)
  const integrationsQuery = useIntegrationsQuery(canManageSettings)
  const fiscalQuery = useFiscalSettingsQuery(active === 'integrations' && canManageSettings)
  const terminalSettingsQuery = useTerminalSettingsQuery(active === 'integrations' && canManageSettings)
  const terminalAgentsQuery = useTerminalAgentsQuery(active === 'integrations' && canManageSettings)

  const patchCompany = usePatchCompanyMutation()
  const updateProfile = useUpdateProfileMutation()
  const changePassword = useChangePasswordMutation()
  const revokeSession = useRevokeSessionMutation()
  const revokeOthers = useRevokeOtherSessionsMutation()
  const createApiKey = useCreateApiKeyMutation()
  const revokeApiKey = useRevokeApiKeyMutation()
  const saveIntegrationSecret = useSaveIntegrationSecretMutation()
  const deleteIntegrationSecret = useDeleteIntegrationSecretMutation()
  const saveFiscalSettings = useSaveFiscalSettingsMutation()
  const checkFiscalAccess = useCheckFiscalAccessMutation()
  const saveTerminalSettings = useSaveTerminalSettingsMutation()
  const createTerminalPairing = useCreateTerminalPairingMutation()
  const revokeTerminalAgent = useRevokeTerminalAgentMutation()

  if (session.status !== 'authenticated' || role === null) {
    return null
  }

  const { user } = session
  const tabs = visibleSettingsTabs(role)
  const activeTabLabel = tabs.find((tab) => tab.id === active)?.label ?? ''

  function selectTab(tab: SettingsTabId): void {
    void navigate({ to: '/settings', search: { tab }, replace: true })
  }

  const boardInput: SettingsBoardInput = {
    role,
    canManage: canManageSettings,
    isOwner,
    tabsCount: tabs.length,
    tabsTotal: SETTINGS_TABS.length,
    company: companyQuery.data
      ? {
          version: companyQuery.data.version,
          updatedAt: companyQuery.data.updatedAt,
          timezone: companyQuery.data.timezone,
        }
      : null,
    companyFailed: companyQuery.isError,
    integrations: integrationsQuery.data
      ? summarizeIntegrations(integrationsQuery.data.views)
      : null,
    integrationsPending: integrationsQuery.isPending,
    integrationsFailed: integrationsQuery.isError,
    sessions: sessionsQuery.data
      ? {
          total: sessionsQuery.data.length,
          current: sessionsQuery.data.filter((item) => item.current).length,
        }
      : null,
    sessionsFailed: sessionsQuery.isError,
    apiKeys: apiKeysQuery.data
      ? {
          active: apiKeysQuery.data.filter((key) => key.revokedAt === null).length,
          revoked: apiKeysQuery.data.filter((key) => key.revokedAt !== null).length,
        }
      : null,
    apiKeysFailed: apiKeysQuery.isError,
  }

  return (
    <div className="set2" data-screen="settings">
      <SettingsV2Hero
        role={role}
        userName={user.name}
        companyName={session.company.name}
        canManage={canManageSettings}
        activeTabLabel={activeTabLabel}
        tabsCount={tabs.length}
        tabsTotal={SETTINGS_TABS.length}
      />

      <SettingsV2Board input={boardInput} />

      <SettingsTabs tabs={tabs} active={active} onChange={selectTab} />

      <section
        role="tabpanel"
        id={`settings-panel-${active}`}
        aria-labelledby={`settings-tab-${active}`}
        tabIndex={0}
        className="set2-panel"
      >
        {active === 'company' && canManageSettings ? (
          companyQuery.isPending && !companyQuery.data ? (
            <Set2State
              kind="loading"
              title="Загружаем реквизиты компании…"
              description="Форма появится после ответа сервера."
            />
          ) : companyQuery.error && !companyQuery.data ? (
            <Set2State
              kind="error"
              title="Реквизиты не загружены"
              description={describeCompanyError(companyQuery.error)}
              actions={
                <button
                  type="button"
                  className="set2-btn set2-btn--secondary set2-btn--sm"
                  onClick={() => void companyQuery.refetch()}
                  disabled={companyQuery.isFetching}
                >
                  <RotateCw aria-hidden="true" />
                  Повторить
                </button>
              }
            />
          ) : companyQuery.data ? (
            <CompanyTab
              company={companyQuery.data}
              saving={patchCompany.isPending}
              saveError={companyError ? describeCompanyError(companyError) : null}
              conflict={isVersionConflict(companyError)}
              reloading={companyQuery.isFetching}
              notice={companyNotice}
              onReload={() => {
                setCompanyError(null)
                setCompanyNotice(null)
                void companyQuery.refetch()
              }}
              onSave={(patch) => {
                setCompanyError(null)
                setCompanyNotice(null)
                patchCompany.mutate(patch, {
                  onSuccess: (company) => {
                    setCompanyNotice(
                      patch.changed.length > 0
                        ? `Реквизиты сохранены. Новая версия: ${company.version}.`
                        : 'Изменений нет — версия не менялась.',
                    )
                  },
                  onError: (error) => setCompanyError(error),
                })
              }}
            />
          ) : null
        ) : null}

        {active === 'profile' ? (
          <ProfileTab
            currentName={user.name}
            currentEmail={user.email}
            updatingProfile={updateProfile.isPending}
            profileError={profileError}
            profileNotice={profileNotice}
            changingPassword={changePassword.isPending}
            passwordError={passwordError}
            passwordNotice={passwordNotice}
            onUpdateProfile={(patch) => {
              setProfileError(null)
              setProfileNotice(null)
              updateProfile.mutate(patch, {
                onSuccess: () => {
                  setProfileNotice(
                    patch.email !== undefined
                      ? 'Профиль сохранён. Email изменён: остальные сессии завершены, текущая осталась.'
                      : 'Имя сохранено.',
                  )
                },
                onError: (error) => setProfileError(describeSettingsError(error)),
              })
            }}
            onChangePassword={(input) => {
              setPasswordError(null)
              setPasswordNotice(null)
              changePassword.mutate(input, {
                onSuccess: () => {
                  setPasswordNotice('Пароль изменён. Остальные сессии завершены, текущая осталась рабочей.')
                },
                onError: (error) => setPasswordError(describeSettingsError(error)),
              })
            }}
          />
        ) : null}

        {active === 'sessions' ? (
          <SessionsTab
            sessions={sessionsQuery.data ?? []}
            isPending={sessionsQuery.isPending}
            error={sessionsQuery.error}
            actionError={sessionsError}
            notice={sessionsNotice}
            revokingId={revokingId}
            revokingOthers={revokeOthers.isPending}
            onRetry={() => void sessionsQuery.refetch()}
            onRevoke={(sessionView) => {
              setSessionsError(null)
              setSessionsNotice(null)
              setRevokingId(sessionView.id)
              revokeSession.mutate(sessionView.id, {
                onSuccess: () => {
                  setSessionsNotice(`Сессия «${sessionView.browserLabel}» завершена.`)
                },
                onError: (error) => setSessionsError(describeSettingsError(error)),
                onSettled: () => setRevokingId(null),
              })
            }}
            onRevokeOthers={() => {
              setSessionsError(null)
              setSessionsNotice(null)
              revokeOthers.mutate(undefined, {
                onSuccess: (revoked) => {
                  setSessionsNotice(
                    revoked > 0
                      ? `Завершено сессий: ${revoked}. Текущая сессия осталась.`
                      : 'Других активных сессий не было.',
                  )
                },
                onError: (error) => setSessionsError(describeSettingsError(error)),
              })
            }}
          />
        ) : null}

        {active === 'security' ? <SecurityTab /> : null}

        {active === 'api-keys' && isOwner ? (
          <ApiKeysTab
            keys={apiKeysQuery.data ?? []}
            isPending={apiKeysQuery.isPending}
            error={apiKeysQuery.error}
            creating={createApiKey.isPending}
            createError={keyCreateError}
            created={createdKey}
            revokingId={revokingKeyId}
            revokeError={keyRevokeError}
            onRetry={() => void apiKeysQuery.refetch()}
            onCreate={(name) => {
              setKeyCreateError(null)
              createApiKey.mutate(name, {
                onSuccess: (created) => setCreatedKey(created),
                onError: (error) => setKeyCreateError(describeSettingsError(error)),
              })
            }}
            onDismissCreated={() => setCreatedKey(null)}
            onRevoke={(key) => {
              setKeyRevokeError(null)
              setRevokingKeyId(key.id)
              revokeApiKey.mutate(key.id, {
                onSuccess: () => setKeyRevokeError(null),
                onError: (error) => setKeyRevokeError(describeSettingsError(error)),
                onSettled: () => setRevokingKeyId(null),
              })
            }}
          />
        ) : null}

        {active === 'routes' && canManageSettings ? <SupplierRoutesTab /> : null}

        {active === 'prices' && canManageSettings ? <SupplierPricesTab /> : null}

        {active === 'accounting' && canManageSettings ? <AccountingExchangeTab /> : null}

        {active === 'integrations' && canManageSettings ? (
          <div className="set2-stack">
            <IntegrationsTab
              snapshot={integrationsQuery.data}
              isPending={integrationsQuery.isPending}
              isFetching={integrationsQuery.isFetching}
              error={integrationsQuery.error}
              onRetry={() => void integrationsQuery.refetch()}
              canManage={canManageSettings}
              onSaveSecret={(kind, integrationId, secret) =>
                saveIntegrationSecret.mutateAsync({ kind, integrationId, secret })
              }
              onDeleteSecret={(kind, integrationId) =>
                deleteIntegrationSecret.mutateAsync({ kind, integrationId })
              }
              komtet={{
                settings: fiscalQuery.data,
                isPending: fiscalQuery.isPending,
                loadError: fiscalQuery.error,
                canManage: canManageSettings,
                onReload: () => void fiscalQuery.refetch(),
                onSaveSettings: (input) => saveFiscalSettings.mutateAsync(input),
                onSaveSecret: (secret) =>
                  saveIntegrationSecret.mutateAsync({ kind: 'fiscal', integrationId: 'komtet', secret }),
                onDeleteSecret: () =>
                  deleteIntegrationSecret.mutateAsync({ kind: 'fiscal', integrationId: 'komtet' }),
                onCheck: () => checkFiscalAccess.mutateAsync(),
              }}
              terminal={{
                settings: terminalSettingsQuery.data,
                isPending: terminalSettingsQuery.isPending,
                loadError: terminalSettingsQuery.error,
                agents: terminalAgentsQuery.data ?? [],
                agentsPending: terminalAgentsQuery.isPending,
                agentsError: terminalAgentsQuery.error,
                canManage: canManageSettings,
                role,
                onReload: () => void terminalSettingsQuery.refetch(),
                onReloadAgents: () => void terminalAgentsQuery.refetch(),
                onSaveSettings: (input) => saveTerminalSettings.mutateAsync(input),
                onCreatePairing: () => createTerminalPairing.mutateAsync({}),
                onRevokeAgent: (agentId) => revokeTerminalAgent.mutateAsync(agentId),
              }}
            />
            <MailSettingsCard />
            <PhotoLibraryCard />
          </div>
        ) : null}
      </section>
    </div>
  )
}
