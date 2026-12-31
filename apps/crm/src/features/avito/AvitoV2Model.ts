/**
 * AvitoV2Model — чистые агрегаты и честные состояния экрана «Авито» (/avito) в v2.
 *
 * Здесь нет запросов и фиктивных значений: каждое число табло считается из
 * реальных DTO (`AvitoProfileDto`, `AvitoGenerationDto`). Если срез ещё грузится
 * или упал, ячейка получает `undefined` (скелет) или `null` («—»), а не ноль.
 */

import type { AvitoGenerationDto, AvitoProfileDto } from '../../lib/avito-api'
import { generationStatusMeta } from '../../lib/avito-model'

/** Минимальный срез результата TanStack Query, нужный презентации v2. */
export interface AvitoV2QuerySlice<T> {
  data: T | undefined
  isPending: boolean
  error: unknown
}

export type AvitoV2SliceState = 'loading' | 'error' | 'ready'

/** Ошибка важнее pending; отсутствие данных без pending — тоже недоступность, а не ноль. */
export function avitoSliceState<T>(slice: AvitoV2QuerySlice<T>): AvitoV2SliceState {
  if (slice.error) return 'error'
  if (slice.isPending) return 'loading'
  return slice.data === undefined ? 'error' : 'ready'
}

export interface AvitoV2ProfileSummary {
  total: number
  enabled: number
  disabled: number
  withActiveXml: number
}

export function summarizeAvitoProfiles(profiles: readonly AvitoProfileDto[]): AvitoV2ProfileSummary {
  let enabled = 0
  let withActiveXml = 0
  for (const profile of profiles) {
    if (profile.enabled) enabled += 1
    if (profile.activeGenerationId) withActiveXml += 1
  }
  return {
    total: profiles.length,
    enabled,
    disabled: profiles.length - enabled,
    withActiveXml,
  }
}

export interface AvitoV2GenerationSummary {
  total: number
  candidate: number
  active: number
  archived: number
  failed: number
  guardsTotal: number
}

export function summarizeAvitoGenerations(generations: readonly AvitoGenerationDto[]): AvitoV2GenerationSummary {
  const summary: AvitoV2GenerationSummary = {
    total: generations.length,
    candidate: 0,
    active: 0,
    archived: 0,
    failed: 0,
    guardsTotal: 0,
  }
  for (const generation of generations) {
    summary[generation.status] += 1
    summary.guardsTotal += generation.guards.length
  }
  return summary
}

export type AvitoV2BoardTone = 'signal' | 'ok' | 'warn' | 'danger'

export interface AvitoV2BoardCell {
  key: string
  label: string
  /** undefined — ещё грузим (скелет); null — данных нет («—»); число — реальный агрегат. */
  value: number | null | undefined
  note: string
  tone?: AvitoV2BoardTone
}

export interface AvitoV2BoardInput {
  profiles: AvitoV2QuerySlice<AvitoProfileDto[]>
  generations: AvitoV2QuerySlice<AvitoGenerationDto[]>
  selectedProfile: AvitoProfileDto | null
  selectedGeneration: AvitoGenerationDto | null
}

/**
 * Пять ячеек тёмного табло:
 * профили → включено → есть активный XML → генерации выбранного профиля → объявлений в XML.
 * Ошибка одного запроса не обнуляет остальные и не прячет причину.
 */
export function buildAvitoV2BoardCells({
  profiles,
  generations,
  selectedProfile,
  selectedGeneration,
}: AvitoV2BoardInput): AvitoV2BoardCell[] {
  const profileState = avitoSliceState(profiles)
  const profileSummary = profileState === 'ready' ? summarizeAvitoProfiles(profiles.data ?? []) : null

  const profileCells = (
    key: string,
    label: string,
    value: (summary: AvitoV2ProfileSummary) => number,
    readyNote: (summary: AvitoV2ProfileSummary) => string,
    tone: (summary: AvitoV2ProfileSummary) => AvitoV2BoardTone | undefined,
  ): AvitoV2BoardCell => {
    if (profileState === 'loading') {
      return { key, label, value: undefined, note: 'загружаем профили…' }
    }
    if (profileState === 'error' || profileSummary === null) {
      return { key, label, value: null, note: 'профили недоступны' }
    }
    return { key, label, value: value(profileSummary), note: readyNote(profileSummary), tone: tone(profileSummary) }
  }

  const hasProfile = selectedProfile !== null
  const generationState: AvitoV2SliceState = hasProfile ? avitoSliceState(generations) : 'ready'
  const generationSummary = hasProfile && generationState === 'ready' ? summarizeAvitoGenerations(generations.data ?? []) : null

  let generationsCell: AvitoV2BoardCell
  if (!hasProfile) {
    generationsCell = { key: 'generations', label: 'Генерации', value: null, note: 'профиль не выбран' }
  } else if (generationState === 'loading') {
    generationsCell = { key: 'generations', label: 'Генерации', value: undefined, note: 'загружаем генерации…' }
  } else if (generationState === 'error' || generationSummary === null) {
    generationsCell = { key: 'generations', label: 'Генерации', value: null, note: 'генерации недоступны' }
  } else {
    const { total, candidate, active, archived, failed } = generationSummary
    generationsCell = {
      key: 'generations',
      label: 'Генерации',
      value: total,
      note:
        total === 0
          ? 'генераций пока нет'
          : `кандидатов ${candidate} · активных ${active} · архив ${archived}${failed > 0 ? ` · ошибок ${failed}` : ''}`,
      tone: failed > 0 ? 'warn' : active > 0 ? 'ok' : undefined,
    }
  }

  let xmlCell: AvitoV2BoardCell
  if (!hasProfile) {
    xmlCell = { key: 'xml', label: 'Объявлений в XML', value: null, note: 'профиль не выбран' }
  } else if (generationState === 'loading') {
    xmlCell = { key: 'xml', label: 'Объявлений в XML', value: undefined, note: 'загружаем генерации…' }
  } else if (generationState === 'error') {
    xmlCell = { key: 'xml', label: 'Объявлений в XML', value: null, note: 'генерации недоступны' }
  } else if (!selectedGeneration) {
    xmlCell = { key: 'xml', label: 'Объявлений в XML', value: null, note: 'генераций нет' }
  } else if (!selectedGeneration.report) {
    xmlCell = {
      key: 'xml',
      label: 'Объявлений в XML',
      value: null,
      note: `отчёт отсутствует · ${generationStatusMeta(selectedGeneration.status).noteLabel}`,
    }
  } else {
    const generated = selectedGeneration.report.generated
    const guards = selectedGeneration.guards.length
    const photos = selectedGeneration.report.photoCounters
    xmlCell = {
      key: 'xml',
      label: 'Объявлений в XML',
      value: generated,
      note: `выбранная генерация · запретов ${guards}${photos ? ` · с фото ${photos.withPhotos}` : ''}`,
      tone: generated <= 0 ? 'danger' : guards > 0 ? 'warn' : 'signal',
    }
  }

  return [
    profileCells(
      'profiles',
      'Профили',
      (summary) => summary.total,
      (summary) => (summary.total === 0 ? 'профилей пока нет' : `включено ${summary.enabled} · выключено ${summary.disabled}`),
      (summary) => (summary.enabled > 0 ? 'ok' : undefined),
    ),
    profileCells(
      'enabled',
      'Включено',
      (summary) => summary.enabled,
      (summary) => `профилей всего ${summary.total}`,
      (summary) => (summary.total > 0 && summary.enabled === summary.total ? 'ok' : undefined),
    ),
    profileCells(
      'active',
      'С активным XML',
      (summary) => summary.withActiveXml,
      (summary) => `активная генерация у ${summary.withActiveXml} из ${summary.total}`,
      (summary) => (summary.withActiveXml > 0 ? 'signal' : undefined),
    ),
    generationsCell,
    xmlCell,
  ]
}
