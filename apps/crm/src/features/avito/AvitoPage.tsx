import * as Dialog from '@radix-ui/react-dialog'
import {
  Check,
  CircleAlert,
  CircleCheck,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Store,
  Trash2,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import type {
  AvitoFeedTokenResultDto,
  AvitoGenerationDto,
  AvitoProfileDto,
} from '../../lib/avito-api'
import { describeAvitoError, downloadAvitoGenerationXml, downloadPrivateAvitoFeed, saveDownloadedFile } from '../../lib/avito-api'
import {
  AVITO_HONEST_LIMITS,
  avitoCapabilityReason,
  avitoFormatLabel,
  canActivateGeneration,
  diffSummary,
  formatAvitoBytes,
  generationFailureText,
  generationStatusMeta,
  guardLabel,
  issueText,
  previewAvailabilityLabel,
  previewConditionLabel,
  reasonLabel,
  reportIssuesPreview,
  validateAvitoProfileForm,
  type AvitoPriceProfileOption,
  type AvitoProfileForm,
  type AvitoSourceOption,
  type BadgeTone,
} from '../../lib/avito-model'
import { copyTextToClipboard } from '../../lib/clipboard'
import { formatShortDateTime } from '../../lib/format'
import { useSession } from '../../lib/session'
import { usePriceProfilesQuery } from '../catalog/queries'
import { usePriceSourcesQuery } from '../settings/prices-queries'
import { AvitoV2Modal } from './AvitoV2Dialog'
import {
  AvitoV2Board,
  AvitoV2Capabilities,
  AvitoV2Chip,
  AvitoV2Hero,
  AvitoV2Skeleton,
  AvitoV2State,
  type AvitoV2ChipTone,
} from './AvitoV2Layout'
import { buildAvitoV2BoardCells } from './AvitoV2Model'
import { AvitoV2ProfileDialog } from './AvitoV2ProfileDialog'
import {
  useActivateAvitoGenerationMutation,
  useAvitoCapabilitiesQuery,
  useAvitoFeedTokenQuery,
  useAvitoGenerationsQuery,
  useAvitoProfilesQuery,
  useChangeAvitoFeedTokenMutation,
  useCopyAvitoProfileMutation,
  useCreateAvitoGenerationMutation,
  useCreateAvitoProfileMutation,
  useDeleteAvitoProfileMutation,
  useEnableAvitoProfileMutation,
  useUpdateAvitoProfileMutation,
} from './queries'

import './avito-v2.css'

/** Тона BadgeTone старой модели → тона чипов v2. */
function v2Tone(tone: BadgeTone): AvitoV2ChipTone {
  switch (tone) {
    case 'success':
      return 'ok'
    case 'warning':
      return 'warn'
    case 'outline':
      return 'outline'
    default:
      return tone
  }
}

function RetryButton({
  onClick,
  busy,
  label = 'Повторить',
}: {
  onClick: () => void
  busy?: boolean
  label?: string
}) {
  return (
    <button
      type="button"
      className="av2-btn av2-btn--secondary av2-btn--sm"
      onClick={onClick}
      disabled={busy}
      aria-busy={busy || undefined}
    >
      <RefreshCw aria-hidden="true" className={busy ? 'av2-spin' : undefined} />
      {label}
    </button>
  )
}

// ── page ───────────────────────────────────────────────────────────────────

export function AvitoPage() {
  const session = useSession()
  const role = session.status === 'authenticated' ? session.user.role : null
  const capabilitiesQuery = useAvitoCapabilitiesQuery()
  const profilesQuery = useAvitoProfilesQuery()
  const sourcesQuery = usePriceSourcesQuery()
  const priceProfilesQuery = usePriceProfilesQuery()

  const createProfile = useCreateAvitoProfileMutation()
  const updateProfile = useUpdateAvitoProfileMutation()
  const enableProfile = useEnableAvitoProfileMutation()
  const copyProfile = useCopyAvitoProfileMutation()
  const deleteProfile = useDeleteAvitoProfileMutation()
  const createGeneration = useCreateAvitoGenerationMutation()
  const activateGeneration = useActivateAvitoGenerationMutation()
  const changeFeedToken = useChangeAvitoFeedTokenMutation()

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [profileDialog, setProfileDialog] = useState<{ open: boolean; profile: AvitoProfileDto | null }>({ open: false, profile: null })
  const [copyTarget, setCopyTarget] = useState<AvitoProfileDto | null>(null)
  const [copyName, setCopyName] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<AvitoProfileDto | null>(null)
  const [activateTarget, setActivateTarget] = useState<AvitoGenerationDto | null>(null)
  const [selectedGenerationId, setSelectedGenerationId] = useState<string | null>(null)
  const [feedResult, setFeedResult] = useState<AvitoFeedTokenResultDto | null>(null)
  const [feedDisableOpen, setFeedDisableOpen] = useState(false)
  const [feedRotateOpen, setFeedRotateOpen] = useState(false)
  const [privateToken, setPrivateToken] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dialogError, setDialogError] = useState<string | null>(null)
  // Ошибки подтверждающих модалок: фон под оверлеем inert, поэтому показываем их
  // локально внутри активного диалога, а не в общем page-баннере.
  const [copyError, setCopyError] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [activateError, setActivateError] = useState<string | null>(null)
  const [feedRotateError, setFeedRotateError] = useState<string | null>(null)
  const [feedDisableError, setFeedDisableError] = useState<string | null>(null)
  const [busyProfileId, setBusyProfileId] = useState<string | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)

  const profiles = profilesQuery.data ?? []
  const selectedProfile = profiles.find((profile) => profile.id === selectedId) ?? profiles[0] ?? null
  const selectedProfileId = selectedProfile?.id ?? null
  const generationsQuery = useAvitoGenerationsQuery(selectedProfileId)
  const feedTokenQuery = useAvitoFeedTokenQuery(selectedProfileId)
  const generations = generationsQuery.data ?? []
  const selectedGeneration = generations.find((generation) => generation.id === selectedGenerationId) ?? generations[0] ?? null
  const activation = canActivateGeneration(selectedGeneration)

  const sources: AvitoSourceOption[] = useMemo(
    () => (sourcesQuery.data ?? []).map((source) => ({ id: source.id, name: source.name, activeVersionId: source.activeVersionId, enabled: source.enabled })),
    [sourcesQuery.data],
  )
  const priceProfiles: AvitoPriceProfileOption[] = useMemo(
    () => (priceProfilesQuery.data ?? []).map((profile) => ({ id: profile.id, name: profile.name, version: profile.version ?? 1, markupBp: profile.markupBp, fixedKopecks: profile.fixedKopecks, rounding: profile.rounding })),
    [priceProfilesQuery.data],
  )

  useEffect(() => {
    if (selectedProfileId !== null && selectedId !== selectedProfileId) setSelectedId(selectedProfileId)
  }, [selectedId, selectedProfileId])

  useEffect(() => {
    setSelectedGenerationId(null)
    setFeedResult(null)
    setPrivateToken(null)
  }, [selectedProfileId])

  if (!session.status || role === null) return null
  if (role !== 'owner') {
    return (
      <div className="av2">
        <header className="av2-hero">
          <div className="av2-hero__main">
            <p className="av2-hero__kicker">
              <span className="av2-hero__tick" aria-hidden="true" />
              Витрина · XML-выгрузка
            </p>
            <div className="av2-hero__title-row">
              <h1 className="av2-hero__title">Авито</h1>
              <span className="av2-chip av2-chip--warn">Только для владельца</span>
            </div>
            <p className="av2-hero__lede">Выгрузка XML для автозагрузки Авито.</p>
          </div>
        </header>
        <AvitoV2State
          kind="warning"
          icon={<ShieldAlert />}
          title="Раздел доступен только владельцу"
          description="Профили содержат закупочные цены, контакты и настройки выгрузки. Доступ есть только у владельца: сотрудники с другими ролями получают отказ (403) и не видят раздел."
        />
      </div>
    )
  }

  function openCreate(): void {
    setDialogError(null)
    setProfileDialog({ open: true, profile: null })
  }

  function openEdit(profile: AvitoProfileDto): void {
    setDialogError(null)
    setProfileDialog({ open: true, profile })
  }

  function submitProfile(form: AvitoProfileForm): void {
    setDialogError(null)
    const validation = validateAvitoProfileForm(form)
    if (!validation.ok || !validation.draft) return
    const mutate = profileDialog.profile
      ? updateProfile
          .mutateAsync({
            profileId: profileDialog.profile.id,
            version: profileDialog.profile.version,
            draft: { name: validation.draft.name, definition: validation.draft.definition },
          })
          .then(() => {
            setNotice('Профиль сохранён; версия увеличена. Старые кандидаты устареют.')
            setProfileDialog({ open: false, profile: null })
          })
      : createProfile
          .mutateAsync({ requestId: crypto.randomUUID(), draft: validation.draft })
          .then((created) => {
            setNotice('Профиль создан (версия 1, выключен). Включите его и сформируйте XML.')
            setSelectedId(created.id)
            setProfileDialog({ open: false, profile: null })
          })
    mutate.catch((mutateError: unknown) => setDialogError(describeAvitoError(mutateError)))
  }

  function toggleEnabled(profile: AvitoProfileDto): void {
    setBusyProfileId(profile.id)
    setError(null)
    enableProfile
      .mutateAsync({ profileId: profile.id, version: profile.version, enabled: !profile.enabled })
      .then(() =>
        setNotice(
          profile.enabled
            ? 'Профиль выключен: ссылка автозагрузки и скачивание перестанут отдавать XML.'
            : 'Профиль включён.',
        ),
      )
      .catch((mutateError: unknown) => setError(describeAvitoError(mutateError)))
      .finally(() => setBusyProfileId(null))
  }

  function submitCopy(): void {
    if (!copyTarget) return
    setCopyError(null)
    setError(null)
    copyProfile
      .mutateAsync({ profileId: copyTarget.id, requestId: crypto.randomUUID(), name: copyName.trim() })
      .then((created) => {
        setNotice('Копия создана без генераций, токена автозагрузки и привязки объявлений; включите её отдельно.')
        setSelectedId(created.id)
        setCopyTarget(null)
      })
      .catch((mutateError: unknown) => setCopyError(describeAvitoError(mutateError)))
  }

  function submitDelete(): void {
    if (!deleteTarget) return
    setDeleteError(null)
    setBusyProfileId(deleteTarget.id)
    deleteProfile
      .mutateAsync(deleteTarget.id)
      .then(() => {
        setNotice('Профиль удалён; XML-файлы остаются на диске до фоновой очистки.')
        setDeleteTarget(null)
      })
      .catch((mutateError: unknown) => setDeleteError(describeAvitoError(mutateError)))
      .finally(() => setBusyProfileId(null))
  }

  function generate(): void {
    if (!selectedProfile) return
    setError(null)
    setNotice(null)
    createGeneration
      .mutateAsync({ profileId: selectedProfile.id, version: selectedProfile.version, requestId: crypto.randomUUID() })
      .then((generation) => {
        setSelectedGenerationId(generation.id)
        setNotice(
          generation.status === 'failed'
            ? `Генерация завершилась ошибкой: ${generationFailureText(generation.failureMessage)}`
            : `Кандидат сформирован: ${generation.report?.generated ?? 0} объявлений, запретов активации ${generation.guards.length}. Активация — отдельно.`,
        )
        void generationsQuery.refetch()
      })
      .catch((mutateError: unknown) => setError(describeAvitoError(mutateError)))
  }

  function activate(): void {
    if (!selectedProfile || !activateTarget) return
    setActivateError(null)
    activateGeneration
      .mutateAsync({ profileId: selectedProfile.id, generationId: activateTarget.id })
      .then(() => {
        setNotice('Генерация активирована; предыдущая активная переведена в архив. Ссылка автозагрузки отдаёт новый XML.')
        setActivateTarget(null)
        void generationsQuery.refetch()
      })
      .catch((mutateError: unknown) => setActivateError(describeAvitoError(mutateError)))
  }

  const isStockProfile = selectedProfile?.format === 'stock'
  const feedUrl = feedTokenQuery.data?.url ?? feedResult?.url ?? null
  const feedTokenLegacy = feedTokenQuery.data !== undefined
    && feedTokenQuery.data.url === undefined
    && feedTokenQuery.data.permanent === undefined
  const feedPermanent = isStockProfile || feedTokenQuery.data?.permanent === true

  async function copyFeedUrl(): Promise<void> {
    if (!feedUrl) return
    setError(null)
    const ok = await copyTextToClipboard(feedUrl)
    setNotice(ok ? 'Скопировано' : 'Не удалось скопировать автоматически: выделите ссылку вручную.')
  }

  function feedAction(action: 'create' | 'rotate' | 'disable'): void {
    if (!selectedProfile) return
    if (action === 'rotate' && isStockProfile) return
    if (action === 'rotate') setFeedRotateError(null)
    else if (action === 'disable') setFeedDisableError(null)
    setError(null)
    changeFeedToken
      .mutateAsync({ profileId: selectedProfile.id, version: selectedProfile.version, action })
      .then((result) => {
        setFeedResult(result)
        setPrivateToken(result.action === 'disable' ? null : extractTokenFromUrl(result.url ?? null))
        setNotice(
          result.action === 'disable'
            ? 'Токен автозагрузки отключён: старая ссылка сразу перестанет работать (404/401).'
            : 'Токен создан. Ссылка показана один раз — скопируйте её сейчас; повторно сервер её не отдаёт.',
        )
        if (action === 'rotate') setFeedRotateOpen(false)
        if (action === 'disable') setFeedDisableOpen(false)
        void feedTokenQuery.refetch()
      })
      .catch((mutateError: unknown) => {
        const message = describeAvitoError(mutateError)
        if (action === 'rotate') setFeedRotateError(message)
        else if (action === 'disable') setFeedDisableError(message)
        else setError(message)
      })
  }

  function downloadGeneration(generation: AvitoGenerationDto): void {
    if (!selectedProfile) return
    setDownloadingId(generation.id)
    setError(null)
    downloadAvitoGenerationXml(selectedProfile.id, generation.id)
      .then((file) => saveDownloadedFile(file, `avito-${selectedProfile.id}-${generation.id}.xml`))
      .catch((mutateError: unknown) => setError(describeAvitoError(mutateError)))
      .finally(() => setDownloadingId(null))
  }

  function downloadPrivate(): void {
    if (!selectedProfile || !privateToken) return
    setError(null)
    downloadPrivateAvitoFeed(selectedProfile.id, privateToken)
      .then((file) => saveDownloadedFile(file, `avito-feed-${selectedProfile.id}.xml`))
      .catch((mutateError: unknown) => setError(describeAvitoError(mutateError)))
  }

  const boardCells = buildAvitoV2BoardCells({
    profiles: profilesQuery,
    generations: generationsQuery,
    selectedProfile,
    selectedGeneration,
  })
  const boardLoading = Boolean(profilesQuery.isPending || (selectedProfile && generationsQuery.isPending))
  const isRefreshing = Boolean(capabilitiesQuery.isFetching || profilesQuery.isFetching)

  const profilesCountLabel = profilesQuery.isPending
    ? 'загружаем…'
    : profilesQuery.error
      ? 'недоступны'
      : profiles.length === 0
        ? '0 профилей'
        : `${profiles.length} ${plural(profiles.length, 'профиль', 'профиля', 'профилей')} · включено ${profiles.filter((profile) => profile.enabled).length}`

  const feedStatusChip = feedTokenQuery.isPending ? (
    <AvitoV2Chip tone="neutral" dot>
      загружаем…
    </AvitoV2Chip>
  ) : feedTokenQuery.error ? (
    <AvitoV2Chip tone="danger">статус недоступен</AvitoV2Chip>
  ) : (
    <AvitoV2Chip tone={feedTokenQuery.data?.enabled ? 'ok' : 'neutral'} dot>
      {feedTokenQuery.data?.enabled ? `включена · версия ${feedTokenQuery.data.tokenVersion ?? '—'}` : 'токена нет'}
    </AvitoV2Chip>
  )

  const generateDisabled = selectedProfile !== null && selectedProfile.format === 'stock' && selectedProfile.baseProfileId === null

  return (
    <div className="av2">
      <AvitoV2Hero
        role={role}
        profiles={profilesQuery}
        isRefreshing={isRefreshing}
        onRefresh={() => {
          void capabilitiesQuery.refetch()
          void profilesQuery.refetch()
        }}
        onCreate={openCreate}
      />

      <AvitoV2Capabilities
        capabilities={capabilitiesQuery.data ?? null}
        pending={Boolean(capabilitiesQuery.isPending)}
        error={capabilitiesQuery.error ?? null}
        onRetry={() => {
          void capabilitiesQuery.refetch()
        }}
        retrying={Boolean(capabilitiesQuery.isFetching)}
      />

      {notice ? (
        <p role="status" className="av2-notice av2-notice--success">
          <span className="av2-notice__icon" aria-hidden="true">
            <CircleCheck />
          </span>
          <span className="av2-notice__text">{notice}</span>
        </p>
      ) : null}
      {error ? (
        <div role="alert" className="av2-notice av2-notice--danger">
          <span className="av2-notice__icon" aria-hidden="true">
            <CircleAlert />
          </span>
          <div className="av2-notice__body">
            <p className="av2-notice__title">Действие не выполнено</p>
            <p className="av2-notice__text">{error}</p>
          </div>
        </div>
      ) : null}

      <AvitoV2Board cells={boardCells} loading={boardLoading} />

      <div className="av2-layout">
        <div className="av2-layout__main">
          {/* ── Профили выгрузки ─────────────────────────────────────────── */}
          <section className="av2-sheet" aria-labelledby="av2-profiles-title">
            <div className="av2-sheet__head">
              <div className="av2-sheet__heading">
                <h2 className="av2-sheet__title" id="av2-profiles-title">
                  Профили выгрузки
                </h2>
                <p className="av2-sheet__lead">
                  Формат (объявления или остатки), включённость, активная генерация и версия. Профили не меняют
                  проценку.
                </p>
              </div>
              <span className="av2-sheet__meta">{profilesCountLabel}</span>
            </div>
            <div className="av2-sheet__body">
              {profilesQuery.isPending ? (
                <AvitoV2Skeleton label="Загружаем профили…" rows={3} />
              ) : profilesQuery.error ? (
                <AvitoV2State
                  kind="error"
                  icon={<CircleAlert />}
                  title="Профили не загружены"
                  description={describeAvitoError(profilesQuery.error)}
                  actions={
                    <RetryButton
                      busy={Boolean(profilesQuery.isFetching)}
                      onClick={() => {
                        void profilesQuery.refetch()
                      }}
                    />
                  }
                />
              ) : profiles.length === 0 ? (
                <AvitoV2State
                  kind="empty"
                  icon={<Store />}
                  title="Профилей Авито нет"
                  description="Создайте первый профиль: источники от 1 до 20, ценовой профиль, фильтры и контент. Без активной генерации ссылка автозагрузки недоступна."
                  actions={
                    <button type="button" className="av2-btn av2-btn--secondary av2-btn--sm" onClick={openCreate}>
                      <Plus aria-hidden="true" />
                      Создать первый профиль
                    </button>
                  }
                />
              ) : (
                <ul className="av2-profiles" aria-label="Профили Авито">
                  {profiles.map((profile) => {
                    const active = profile.id === selectedProfileId
                    const toggling = busyProfileId === profile.id
                    return (
                      <li key={profile.id} className={`av2-profile${active ? ' av2-profile--active' : ''}`}>
                        <button
                          type="button"
                          className="av2-profile__select"
                          onClick={() => setSelectedId(profile.id)}
                          aria-label={`Выбрать профиль ${profile.name}`}
                          aria-pressed={active}
                        >
                          <span className="av2-profile__top">
                            <span className="av2-profile__name">{profile.name}</span>
                            <span className="av2-profile__chips">
                              <AvitoV2Chip tone="outline">{avitoFormatLabel(profile.format)}</AvitoV2Chip>
                              <AvitoV2Chip tone={profile.enabled ? 'ok' : 'neutral'} dot>
                                {profile.enabled ? 'включён' : 'выключен'}
                              </AvitoV2Chip>
                              <AvitoV2Chip tone="neutral">версия {profile.version}</AvitoV2Chip>
                              <AvitoV2Chip tone={profile.activeGenerationId ? 'ok' : 'warn'}>
                                {profile.activeGenerationId ? 'Активен (XML)' : 'Нет активного XML'}
                              </AvitoV2Chip>
                            </span>
                          </span>
                          <span className="av2-profile__meta">
                            источников {profile.sourceIds.length} · обновлён {formatShortDateTime(profile.updatedAt)}
                            {profile.baseProfileId ? ' · на основе профиля объявлений' : ''}
                          </span>
                        </button>
                        <div className="av2-profile__actions">
                          <button
                            type="button"
                            className="av2-btn av2-btn--ghost av2-btn--sm"
                            onClick={() => openEdit(profile)}
                            aria-label={`Изменить профиль ${profile.name}`}
                          >
                            <Pencil aria-hidden="true" />
                            Изменить
                          </button>
                          <button
                            type="button"
                            className="av2-btn av2-btn--ghost av2-btn--sm"
                            onClick={() => {
                              setCopyError(null)
                              setCopyTarget(profile)
                              setCopyName(`${profile.name} (копия)`)
                            }}
                            aria-label={`Копировать профиль ${profile.name}`}
                          >
                            <Copy aria-hidden="true" />
                            Копия
                          </button>
                          <button
                            type="button"
                            className="av2-btn av2-btn--ghost av2-btn--sm"
                            onClick={() => toggleEnabled(profile)}
                            disabled={toggling}
                            aria-busy={toggling || undefined}
                            aria-label={profile.enabled ? `Выключить профиль ${profile.name}` : `Включить профиль ${profile.name}`}
                          >
                            {toggling ? <RefreshCw aria-hidden="true" className="av2-spin" /> : null}
                            {profile.enabled ? 'Выключить' : 'Включить'}
                          </button>
                          <button
                            type="button"
                            className="av2-btn av2-btn--ghost av2-btn--sm av2-btn--quiet-danger"
                            onClick={() => {
                              setDeleteError(null)
                              setDeleteTarget(profile)
                            }}
                            aria-label={`Удалить профиль ${profile.name}`}
                          >
                            <Trash2 aria-hidden="true" />
                            Удалить
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </section>

          {/* ── Генерация выбранного профиля ─────────────────────────────── */}
          {!selectedProfile ? (
            <section className="av2-sheet" aria-labelledby="av2-generation-title">
              <div className="av2-sheet__head">
                <div className="av2-sheet__heading">
                  <h2 className="av2-sheet__title" id="av2-generation-title">
                    Генерация XML
                  </h2>
                </div>
              </div>
              <AvitoV2State
                kind="info"
                icon={<FileCode2 />}
                title="Профиль не выбран"
                description="Выберите профиль слева или создайте новый, чтобы сформировать XML-черновик. Генерация запускается вручную; публикация на Авито не выполняется."
              />
            </section>
          ) : (
            <section className="av2-sheet" aria-labelledby="av2-generation-title">
              <div className="av2-sheet__head">
                <div className="av2-sheet__heading">
                  <p className="av2-sheet__kicker">
                    Генерация · {selectedProfile.format === 'stock' ? 'остатки' : 'объявления'} · {selectedProfile.name}
                  </p>
                  <h2 className="av2-sheet__title" id="av2-generation-title">
                    Генерация: {selectedProfile.name}
                  </h2>
                  <p className="av2-sheet__lead">
                    «Сформировать» создаёт неизменяемого кандидата с отчётом, предпросмотром, сравнением изменений и
                    запретами активации. Активация — отдельное действие; запреты и пустой результат блокируют её.
                  </p>
                </div>
                <div className="av2-sheet__actions">
                  <button
                    type="button"
                    className="av2-btn av2-btn--primary"
                    onClick={generate}
                    disabled={generateDisabled || Boolean(createGeneration.isPending)}
                    aria-busy={createGeneration.isPending || undefined}
                    title={
                      generateDisabled
                        ? 'Профилю остатков нужен базовый профиль объявлений'
                        : 'Сформировать XML-черновик по текущим правилам профиля'
                    }
                  >
                    {createGeneration.isPending ? (
                      <RefreshCw aria-hidden="true" className="av2-spin" />
                    ) : (
                      <Play aria-hidden="true" />
                    )}
                    {createGeneration.isPending ? 'Формируем XML' : 'Сформировать'}
                  </button>
                </div>
              </div>
              <div className="av2-sheet__body">
                {!selectedProfile.enabled ? (
                  <p className="av2-callout av2-callout--warn">
                    Профиль выключен: генерация возможна, но ссылка автозагрузки, скачивание и публикация XML недоступны
                    до включения.
                  </p>
                ) : null}

                {generationsQuery.isPending ? (
                  <AvitoV2Skeleton label="Загружаем генерации…" rows={2} />
                ) : generationsQuery.error ? (
                  <AvitoV2State
                    kind="error"
                    icon={<CircleAlert />}
                    title="Генерации не загружены"
                    description={describeAvitoError(generationsQuery.error)}
                    actions={
                      <RetryButton
                        busy={Boolean(generationsQuery.isFetching)}
                        onClick={() => {
                          void generationsQuery.refetch()
                        }}
                      />
                    }
                  />
                ) : generations.length === 0 ? (
                  <AvitoV2State
                    kind="empty"
                    icon={<FileCode2 />}
                    title="Генераций ещё нет"
                    description="Нажмите «Сформировать», чтобы создать кандидата. Автоматического расписания нет — только ручной запуск."
                  />
                ) : (
                  <>
                    <div className="av2-gentabs" role="group" aria-label="Последние генерации">
                      {generations.slice(0, 10).map((generation) => {
                        const meta = generationStatusMeta(generation.status)
                        const active = generation.id === selectedGeneration?.id
                        return (
                          <button
                            key={generation.id}
                            type="button"
                            onClick={() => setSelectedGenerationId(generation.id)}
                            className={`av2-gentab${active ? ' av2-gentab--active' : ''}`}
                            aria-label={`Показать генерацию от ${formatShortDateTime(generation.createdAt)} — ${meta.label}`}
                            aria-pressed={active}
                          >
                            <span className={`av2-dot av2-dot--${v2Tone(meta.tone)}`} aria-hidden="true" />
                            <span className="av2-gentab__status">{meta.label}</span>
                            <span className="av2-gentab__time av2-mono">{formatShortDateTime(generation.createdAt)}</span>
                          </button>
                        )
                      })}
                    </div>

                    {selectedGeneration ? (
                      <article className="av2-gen" aria-label="Сведения о выбранной генерации">
                        <div className="av2-gen__head">
                          <div className="av2-gen__titlewrap">
                            <div className="av2-gen__chips">
                              <AvitoV2Chip tone={v2Tone(generationStatusMeta(selectedGeneration.status).tone)} dot>
                                {generationStatusMeta(selectedGeneration.status).label}
                              </AvitoV2Chip>
                              <AvitoV2Chip tone="neutral">версия профиля {selectedGeneration.profileVersion}</AvitoV2Chip>
                              <AvitoV2Chip tone="outline">{avitoFormatLabel(selectedGeneration.format)}</AvitoV2Chip>
                            </div>
                            <p className="av2-gen__meta">
                              <span className="av2-mono">{formatShortDateTime(selectedGeneration.createdAt)}</span>
                              <span aria-hidden="true" className="av2-gen__sep">
                                ·
                              </span>
                              <span>XML {formatAvitoBytes(selectedGeneration.xmlSizeBytes)}</span>
                              {selectedGeneration.xmlSha256 ? (
                                <>
                                  <span aria-hidden="true" className="av2-gen__sep">
                                    ·
                                  </span>
                                  <span
                                    className="av2-mono av2-gen__sha"
                                    title={`Контрольная сумма XML (SHA-256): ${selectedGeneration.xmlSha256}`}
                                  >
                                    SHA-256: {selectedGeneration.xmlSha256.slice(0, 16)}…
                                  </span>
                                </>
                              ) : null}
                            </p>
                          </div>
                          <button
                            type="button"
                            className="av2-btn av2-btn--secondary av2-btn--sm"
                            onClick={() => downloadGeneration(selectedGeneration)}
                            disabled={downloadingId === selectedGeneration.id || selectedGeneration.status === 'failed'}
                            aria-busy={downloadingId === selectedGeneration.id || undefined}
                            title={
                              selectedGeneration.status === 'failed'
                                ? 'У генерации с ошибкой нет XML'
                                : 'Скачать XML-черновик'
                            }
                          >
                            {downloadingId === selectedGeneration.id ? (
                              <RefreshCw aria-hidden="true" className="av2-spin" />
                            ) : (
                              <Download aria-hidden="true" />
                            )}
                            {downloadingId === selectedGeneration.id ? 'Скачиваем' : 'XML'}
                          </button>
                        </div>

                        {selectedGeneration.failureMessage ? (
                          <AvitoV2State
                            kind="error"
                            icon={<CircleAlert />}
                            title="Генерация завершилась ошибкой"
                            description={generationFailureText(selectedGeneration.failureMessage)}
                          />
                        ) : null}

                        {selectedGeneration.report ? (
                          <>
                            <div className="av2-facts" aria-label="Сводка отчёта генерации">
                              {(
                                [
                                  ['прочитано', selectedGeneration.report.read],
                                  ['допущено', selectedGeneration.report.eligible],
                                  ['исключено', selectedGeneration.report.excluded],
                                  ['некорректных', selectedGeneration.report.invalid],
                                  ['дубликатов', selectedGeneration.report.duplicates],
                                  ['в XML', selectedGeneration.report.generated],
                                ] as const
                              ).map(([label, value]) => (
                                <span
                                  key={label}
                                  className={`av2-fact${label === 'в XML' ? ' av2-fact--signal' : ''}`}
                                >
                                  {label}: {value}
                                </span>
                              ))}
                            </div>
                            <p className="av2-gen__meta av2-gen__diff">{diffSummary(selectedGeneration.report.diff)}</p>

                            {Object.keys(selectedGeneration.report.reasons).length > 0 ? (
                              <p className="av2-reasons" aria-label="Причины исключения">
                                {Object.entries(selectedGeneration.report.reasons).map(([code, count]) => (
                                  <span key={code} className="av2-reason">
                                    {reasonLabel(code)}: {count}
                                  </span>
                                ))}
                              </p>
                            ) : null}

                            {selectedGeneration.report.photoCounters ? (
                              <div className="av2-photo-counters" aria-label="Счётчики фото отчёта">
                                <AvitoV2Chip tone="ok">С фото: {selectedGeneration.report.photoCounters.withPhotos}</AvitoV2Chip>
                                <AvitoV2Chip tone="warn">Без фото: {selectedGeneration.report.photoCounters.photoMissing}</AvitoV2Chip>
                                <AvitoV2Chip tone="warn">
                                  Неоднозначные фото: {selectedGeneration.report.photoCounters.photoAmbiguous}
                                </AvitoV2Chip>
                                <AvitoV2Chip tone="danger">
                                  Ошибка фотосервера: {selectedGeneration.report.photoCounters.photoServerError}
                                </AvitoV2Chip>
                              </div>
                            ) : selectedGeneration.format === 'ads' ? (
                              <p className="av2-note">
                                Счётчики фото в отчёте отсутствуют: сервер пока их не присылает. Это честное отсутствие
                                данных, а не 0 фото.
                              </p>
                            ) : null}

                            {selectedGeneration.guards.length > 0 ? (
                              <div className="av2-guards" role="alert">
                                <p className="av2-guards__title">
                                  <ShieldAlert aria-hidden="true" />
                                  Активация запрещена
                                </p>
                                <ul className="av2-guards__list">
                                  {selectedGeneration.guards.map((guard) => (
                                    <li key={guard.code}>{guardLabel(guard)}</li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}

                            {selectedGeneration.report.issues.length > 0 ? (
                              <details className="av2-issues">
                                <summary className="av2-issues__summary">
                                  Ошибки строк: {selectedGeneration.report.issues.length} (первые{' '}
                                  {reportIssuesPreview(selectedGeneration.report, 20).length})
                                </summary>
                                <ul className="av2-issues__list">
                                  {reportIssuesPreview(selectedGeneration.report, 20).map((issue, index) => (
                                    <li key={`${issue.code}-${index}`}>
                                      {issue.rowId ? `Строка ${issue.rowId}: ` : ''}
                                      {issueText(issue)}
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            ) : null}

                            {selectedGeneration.report.preview.length > 0 ? (
                              <>
                                <div
                                  className="av2-preview"
                                  role="region"
                                  aria-label="Предпросмотр объявлений Авито"
                                  tabIndex={0}
                                >
                                  <table className="av2-table">
                                    <caption className="av2-sr-only">
                                      Предпросмотр объявлений Авито: идентификатор объявления, заголовок, цена, состояние,
                                      наличие
                                    </caption>
                                    <thead>
                                      <tr>
                                        <th scope="col">ID объявления</th>
                                        <th scope="col">Заголовок</th>
                                        <th scope="col" className="av2-table__num">
                                          Цена
                                        </th>
                                        <th scope="col">Состояние</th>
                                        <th scope="col">Наличие</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {selectedGeneration.report.preview.map((item) => (
                                        <tr key={item.adId}>
                                          <td className="av2-table__id av2-mono">{item.adId}</td>
                                          <td>{item.title ?? '—'}</td>
                                          <td className="av2-table__num av2-mono">{item.price}</td>
                                          <td>{previewConditionLabel(item.condition)}</td>
                                          <td>{previewAvailabilityLabel(item.availability)}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                                <p className="av2-note">
                                  Предпросмотр — из отчёта выбранной генерации: {selectedGeneration.report.preview.length}{' '}
                                  из {selectedGeneration.report.generated} объявлений. Цена в объявлении рекомендательная и
                                  не меняет цену в заказе; публикация на Авито не выполняется.
                                </p>
                              </>
                            ) : null}

                            <div className="av2-activate">
                              <button
                                type="button"
                                className="av2-btn av2-btn--secondary"
                                onClick={() => {
                                  setActivateError(null)
                                  setActivateTarget(selectedGeneration)
                                }}
                                disabled={!activation.allowed}
                                title={activation.reason ?? 'Активировать кандидата (заменит активную генерацию)'}
                              >
                                <Check aria-hidden="true" />
                                Активировать
                              </button>
                              <span className="av2-activate__reason">
                                {activation.allowed
                                  ? 'Явная активация заменит активный XML; старая генерация уйдёт в архив.'
                                  : activation.reason}
                              </span>
                            </div>
                          </>
                        ) : (
                          <p className="av2-note">Отчёт отсутствует (генерация завершилась ошибкой или ещё не завершена).</p>
                        )}
                      </article>
                    ) : null}

                    <div className="av2-versions">
                      <p className="av2-versions__title">Версии (до 50)</p>
                      <ul className="av2-versions__list" aria-label="Генерации Авито">
                        {generations.slice(0, 20).map((generation) => {
                          const meta = generationStatusMeta(generation.status)
                          const active = generation.id === selectedGeneration?.id
                          const downloading = downloadingId === generation.id
                          return (
                            <li key={generation.id} className={`av2-version${active ? ' av2-version--active' : ''}`}>
                              <span className="av2-version__main">
                                <AvitoV2Chip tone={v2Tone(meta.tone)} dot>
                                  {meta.label}
                                </AvitoV2Chip>
                                <span className="av2-version__meta">
                                  {formatShortDateTime(generation.createdAt)} · версия {generation.profileVersion} ·
                                  запретов {generation.guards.length}
                                </span>
                              </span>
                              <span className="av2-version__actions">
                                <button
                                  type="button"
                                  className="av2-btn av2-btn--ghost av2-btn--sm"
                                  onClick={() => setSelectedGenerationId(generation.id)}
                                  aria-pressed={active}
                                >
                                  Отчёт
                                </button>
                                <button
                                  type="button"
                                  className="av2-btn av2-btn--ghost av2-btn--sm"
                                  onClick={() => downloadGeneration(generation)}
                                  disabled={downloading || generation.status === 'failed'}
                                  aria-busy={downloading || undefined}
                                  title={
                                    generation.status === 'failed'
                                      ? 'У генерации с ошибкой нет XML'
                                      : 'Скачать XML-черновик'
                                  }
                                >
                                  {downloading ? (
                                    <RefreshCw aria-hidden="true" className="av2-spin" />
                                  ) : (
                                    <Download aria-hidden="true" />
                                  )}
                                  {downloading ? 'Скачиваем' : 'XML'}
                                </button>
                              </span>
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  </>
                )}
              </div>
            </section>
          )}
        </div>

        <aside className="av2-layout__aside" aria-label="Ссылка автозагрузки и ограничения">
          {selectedProfile ? (
            <section className="av2-sheet av2-feed" aria-labelledby="av2-feed-title">
              <div className="av2-sheet__head">
                <div className="av2-sheet__heading">
                  <h2 className="av2-sheet__title" id="av2-feed-title">
                    Ссылка автозагрузки
                  </h2>
                  <p className="av2-sheet__lead">
                    Постоянная публичная ссылка для автозагрузки Авито. Для остатков ссылка не меняется и обновляется
                    автоматически раз в сутки (03:00 МСК); для объявлений перевыпуск заменяет старую ссылку.
                  </p>
                </div>
                <div className="av2-feed__status">
                  {feedPermanent ? <AvitoV2Chip tone="ok">Постоянная</AvitoV2Chip> : null}
                  {feedStatusChip}
                </div>
              </div>
              <div className="av2-sheet__body">
                {capabilitiesQuery.data && !capabilitiesQuery.data.publicFeed.ready ? (
                  <p className="av2-callout av2-callout--warn">
                    Публичная лента не готова:{' '}
                    {avitoCapabilityReason('publicFeed', capabilitiesQuery.data.publicFeed.reason).replace(/\.$/u, '')}.
                    Создание ссылки вернёт ошибку 503.
                  </p>
                ) : null}

                {feedTokenQuery.error ? (
                  <AvitoV2State
                    kind="error"
                    icon={<CircleAlert />}
                    title="Ссылка не загружена"
                    description={describeAvitoError(feedTokenQuery.error)}
                    actions={
                      <RetryButton
                        busy={Boolean(feedTokenQuery.isFetching)}
                        onClick={() => {
                          void feedTokenQuery.refetch()
                        }}
                      />
                    }
                  />
                ) : feedTokenQuery.isPending ? (
                  <AvitoV2Skeleton label="Загружаем ссылку автозагрузки…" rows={2} />
                ) : (
                  <>
                    <label className="av2-field">
                      <span className="av2-field__label">Ссылка автозагрузки</span>
                      <span className="av2-feed__row">
                        <input
                          type="text"
                          readOnly
                          className="av2-input av2-feed__input av2-mono"
                          value={feedUrl ?? ''}
                          placeholder={
                            feedTokenLegacy ? 'Ссылка появится после обновления сервера' : 'Ссылка пока не создана'
                          }
                          aria-label="Ссылка автозагрузки Авито"
                          onFocus={(event) => event.currentTarget.select()}
                        />
                        <button
                          type="button"
                          className="av2-btn av2-btn--secondary av2-btn--sm"
                          onClick={() => void copyFeedUrl()}
                          disabled={!feedUrl}
                          title={feedUrl ? 'Копировать ссылку' : 'Ссылки пока нет'}
                        >
                          <Copy aria-hidden="true" />
                          Копировать
                        </button>
                      </span>
                    </label>
                    {feedUrl && !feedTokenLegacy ? (
                      <div className="av2-feed__actions">
                        <button
                          type="button"
                          className="av2-btn av2-btn--ghost av2-btn--sm"
                          onClick={() => window.open(feedUrl, '_blank', 'noopener,noreferrer')}
                        >
                          <ExternalLink aria-hidden="true" />
                          Открыть XML
                        </button>
                        {!feedPermanent ? (
                          <button
                            type="button"
                            className="av2-btn av2-btn--secondary av2-btn--sm"
                            onClick={() => {
                              setFeedRotateError(null)
                              setFeedRotateOpen(true)
                            }}
                          >
                            <RotateCcw aria-hidden="true" />
                            Перевыпустить ссылку
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                    {!feedUrl && !feedTokenLegacy ? (
                      <p className="av2-callout av2-callout--warn">
                        Ссылка недоступна: пересоздайте токен.
                        {feedTokenQuery.data?.reason
                          ? ` Причина: ${avitoCapabilityReason('publicFeed', feedTokenQuery.data.reason)}`
                          : ''}
                      </p>
                    ) : null}
                    {feedPermanent ? (
                      <p className="av2-note">
                        Обновляется автоматически раз в сутки (03:00 МСК). Перевыпуск не требуется.
                      </p>
                    ) : (
                      <p className="av2-note">
                        Для объявлений перевыпуск создаст новую ссылку; старая сразу перестанет работать.
                      </p>
                    )}
                    <div className="av2-feed__actions">
                      {!feedTokenQuery.data?.enabled || !feedUrl ? (
                        <button
                          type="button"
                          className="av2-btn av2-btn--primary av2-btn--sm"
                          onClick={() => feedAction('create')}
                          disabled={
                            changeFeedToken.isPending || !selectedProfile.enabled || !selectedProfile.activeGenerationId
                          }
                          aria-busy={changeFeedToken.isPending || undefined}
                        >
                          {changeFeedToken.isPending ? (
                            <RefreshCw aria-hidden="true" className="av2-spin" />
                          ) : (
                            <Plus aria-hidden="true" />
                          )}
                          {changeFeedToken.isPending ? 'Создаём токен' : 'Создать ссылку'}
                        </button>
                      ) : feedPermanent ? null : (
                        <button
                          type="button"
                          className="av2-btn av2-btn--ghost av2-btn--sm"
                          onClick={() => {
                            setFeedDisableError(null)
                            setFeedDisableOpen(true)
                          }}
                        >
                          Отключить
                        </button>
                      )}
                      <button
                        type="button"
                        className="av2-btn av2-btn--ghost av2-btn--sm"
                        onClick={downloadPrivate}
                        disabled={!privateToken}
                        title={
                          privateToken
                            ? 'Приватный XML по токену автозагрузки'
                            : 'Приватный XML доступен только сразу после создания или перевыпуска: токен повторно не хранится'
                        }
                      >
                        <Download aria-hidden="true" />
                        Приватный XML
                      </button>
                    </div>
                    <p className="av2-note">
                      {feedTokenLegacy
                        ? 'Сервер ещё не отдаёт постоянную ссылку. Создание или перевыпуск покажет ссылку один раз, как раньше.'
                        : 'Ссылка публичная; не публикуйте её в открытых каналах. Приватный XML доступен только сразу после создания/перевыпуска.'}
                    </p>
                  </>
                )}
              </div>
            </section>
          ) : null}

          <section className="av2-sheet av2-limits" aria-labelledby="av2-what-not-title">
            <div className="av2-sheet__head">
              <div className="av2-sheet__heading">
                <h2 className="av2-sheet__title" id="av2-what-not-title">
                  Что не выполняется
                </h2>
              </div>
            </div>
            <ul className="av2-limits__list">
              <li>Публикация и модерация объявлений на Авито.</li>
              <li>Расписание и автообновление выгрузки: планировщик не реализован, запуск только ручной.</li>
              <li>Активация черновика — только активация XML-версии, не публикация.</li>
              <li>Пока контракт не подтверждён, XML остаётся черновиком.</li>
              <li>Доступ к разделу — только у владельца.</li>
            </ul>
          </section>
        </aside>
      </div>

      {/* ── Подтверждения ─────────────────────────────────────────────────── */}
      <AvitoV2Modal
        open={feedRotateOpen}
        onOpenChange={(open) => {
          if (!open) setFeedRotateError(null)
          setFeedRotateOpen(open)
        }}
        kicker="Авито · ссылка автозагрузки"
        title="Перевыпустить ссылку автозагрузки?"
        description="Старая ссылка сразу перестанет работать, Авито потребуется новая. Для профиля остатков ссылка постоянная — ротация не предусмотрена."
        error={feedRotateError}
        footer={
          <>
            <Dialog.Close asChild>
              <button type="button" className="av2-btn av2-btn--ghost">
                Отмена
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="av2-btn av2-btn--danger"
              onClick={() => feedAction('rotate')}
              disabled={changeFeedToken.isPending}
              aria-busy={changeFeedToken.isPending || undefined}
            >
              {changeFeedToken.isPending ? (
                <RefreshCw aria-hidden="true" className="av2-spin" />
              ) : (
                <RotateCcw aria-hidden="true" />
              )}
              {changeFeedToken.isPending ? 'Перевыпускаем' : 'Перевыпустить'}
            </button>
          </>
        }
      >
        <p className="av2-dialog__text">
          Действие затронет только выбранный профиль. Текущие объявления и генерации не изменятся.
        </p>
      </AvitoV2Modal>

      <AvitoV2Modal
        open={feedDisableOpen}
        onOpenChange={(open) => {
          if (!open) setFeedDisableError(null)
          setFeedDisableOpen(open)
        }}
        kicker="Авито · ссылка автозагрузки"
        title="Отключить токен автозагрузки?"
        description="Старая публичная ссылка сразу перестанет работать (ошибка 404/401). Новую ссылку можно будет создать только новым токеном; восстановить старую не получится."
        error={feedDisableError}
        footer={
          <>
            <Dialog.Close asChild>
              <button type="button" className="av2-btn av2-btn--ghost">
                Отмена
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="av2-btn av2-btn--danger"
              onClick={() => feedAction('disable')}
              disabled={changeFeedToken.isPending}
              aria-busy={changeFeedToken.isPending || undefined}
            >
              {changeFeedToken.isPending ? <RefreshCw aria-hidden="true" className="av2-spin" /> : null}
              {changeFeedToken.isPending ? 'Отключаем' : 'Отключить токен'}
            </button>
          </>
        }
      >
        <p className="av2-dialog__text">
          Профиль и активная генерация не меняются; выгрузка по ссылке просто перестаёт отдавать XML.
        </p>
      </AvitoV2Modal>

      <AvitoV2Modal
        open={copyTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setCopyTarget(null)
            setCopyError(null)
          }
        }}
        kicker="Авито · профиль выгрузки"
        title="Копировать профиль Авито?"
        description="Копия получит настройки профиля, но без генераций, токена автозагрузки и привязки объявлений. Потребуется новое уникальное имя; включать и активировать нужно отдельно."
        error={copyError}
        footer={
          <>
            <Dialog.Close asChild>
              <button type="button" className="av2-btn av2-btn--ghost">
                Отмена
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="av2-btn av2-btn--primary"
              onClick={submitCopy}
              disabled={copyProfile.isPending}
              aria-busy={copyProfile.isPending || undefined}
            >
              <Copy aria-hidden="true" />
              {copyProfile.isPending ? 'Копируем' : 'Создать копию'}
            </button>
          </>
        }
      >
        <label className="av2-field">
          <span className="av2-field__label">Имя копии</span>
          <input
            className="av2-input"
            value={copyName}
            onChange={(event) => setCopyName(event.target.value)}
            aria-label="Имя копии профиля Авито"
          />
        </label>
      </AvitoV2Modal>

      <AvitoV2Modal
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null)
            setDeleteError(null)
          }
        }}
        kicker="Авито · профиль выгрузки"
        title="Удалить профиль Авито?"
        description="Удаляются профиль, его генерации, токены автозагрузки и привязки объявлений. Сами XML-файлы остаются на диске до фоновой очистки. Профиль, который является базовым для профиля остатков, удалить нельзя (код ошибки 409)."
        error={deleteError}
        footer={
          <>
            <Dialog.Close asChild>
              <button type="button" className="av2-btn av2-btn--ghost">
                Отмена
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="av2-btn av2-btn--danger"
              onClick={submitDelete}
              disabled={busyProfileId === deleteTarget?.id}
              aria-busy={busyProfileId === deleteTarget?.id || undefined}
            >
              <Trash2 aria-hidden="true" />
              {busyProfileId === deleteTarget?.id ? 'Удаляем' : 'Удалить профиль'}
            </button>
          </>
        }
      >
        <p className="av2-dialog__text av2-dialog__text--strong">{deleteTarget?.name}</p>
      </AvitoV2Modal>

      <AvitoV2Modal
        open={activateTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setActivateTarget(null)
            setActivateError(null)
          }
        }}
        kicker="Авито · активация черновика"
        title="Активировать генерацию?"
        description="Активация заменит активный XML профиля; предыдущая активная генерация уйдёт в архив. Ссылка автозагрузки и скачивание начнут отдавать новый XML. Один активный кандидат на профиль."
        error={activateError}
        footer={
          <>
            <Dialog.Close asChild>
              <button type="button" className="av2-btn av2-btn--ghost">
                Отмена
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="av2-btn av2-btn--primary"
              onClick={activate}
              disabled={activateGeneration.isPending}
              aria-busy={activateGeneration.isPending || undefined}
            >
              {activateGeneration.isPending ? <RefreshCw aria-hidden="true" className="av2-spin" /> : null}
              {activateGeneration.isPending ? 'Активируем' : 'Активировать (заменит активную)'}
            </button>
          </>
        }
      >
        <p className="av2-dialog__text av2-dialog__text--strong">
          Кандидат от {activateTarget ? formatShortDateTime(activateTarget.createdAt) : '—'}
        </p>
        <p className="av2-dialog__text">
          Запретов активации: {activateTarget?.guards.length ?? 0} · объявлений: {activateTarget?.report?.generated ?? 0}
        </p>
        <p className="av2-callout av2-callout--info">
          Это активация XML-версии, а не публикация на Авито: объявления не отправляются и не модерируются.
        </p>
      </AvitoV2Modal>

      <AvitoV2ProfileDialog
        open={profileDialog.open}
        onOpenChange={(open) => {
          if (!open) setDialogError(null)
          setProfileDialog({ open, profile: open ? profileDialog.profile : null })
        }}
        profile={profileDialog.profile}
        profiles={profiles}
        sources={sources}
        priceProfiles={priceProfiles}
        pending={createProfile.isPending || updateProfile.isPending}
        serverError={dialogError}
        onSubmit={submitProfile}
      />
    </div>
  )
}

function plural(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10
  const mod100 = count % 100
  if (mod10 === 1 && mod100 !== 11) return one
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few
  return many
}

function extractTokenFromUrl(url: string | null): string | null {
  if (!url) return null
  const match = /\/([0-9a-f]{64})\/feed\.xml(?:$|[?#])/u.exec(url)
  return match?.[1] ?? null
}
