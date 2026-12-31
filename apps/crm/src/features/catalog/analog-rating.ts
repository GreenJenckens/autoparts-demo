import type { FapiAnalogDto, FapiAnalogRatingLevel } from '../../lib/catalog-api'

export interface AnalogRatingMeta {
  readonly label: string
  readonly tone: 'success' | 'warning' | 'neutral'
  readonly icon: 'shield' | 'check' | 'alert' | 'help'
  readonly legend: string
}

export const ANALOG_RATING_META: Record<FapiAnalogRatingLevel, AnalogRatingMeta> = {
  manufacturer: {
    label: 'Подтверждено производителем',
    tone: 'success',
    icon: 'shield',
    legend: 'Взаимозаменяемость подтверждает сам производитель детали.',
  },
  suitable: {
    label: 'Подойдут',
    tone: 'success',
    icon: 'check',
    legend: 'Подтверждают два и более источника, и никто не возражает.',
  },
  consultation: {
    label: 'Только с консультацией специалиста',
    tone: 'warning',
    icon: 'alert',
    legend: 'Подтверждает один источник или есть возражения. Перед покупкой проверьте по VIN у специалиста.',
  },
}

/** Нейтральный бейдж, когда FAPI не вернул рейтинг (старый кэш/битые данные). */
export const ANALOG_RATING_UNKNOWN: AnalogRatingMeta = {
  label: 'Рейтинг недоступен',
  tone: 'neutral',
  icon: 'help',
  legend: 'FAPI не вернул оценку взаимозаменяемости — ориентируйтесь на артикул и проверку специалистом.',
}

export interface AnalogRatingView {
  readonly known: boolean
  readonly label: string
  readonly tone: AnalogRatingMeta['tone']
  readonly icon: AnalogRatingMeta['icon']
  readonly detail: string
}

/**
 * Текст бейджа и доступная расшифровка. Счётчики показываем в title/aria:
 * цвет и иконка не единственный носитель смысла (WCAG).
 */
export function analogRatingView(rating: FapiAnalogDto['rating'] | null | undefined): AnalogRatingView {
  if (!rating) {
    return {
      known: false,
      label: ANALOG_RATING_UNKNOWN.label,
      tone: ANALOG_RATING_UNKNOWN.tone,
      icon: ANALOG_RATING_UNKNOWN.icon,
      detail: 'Рейтинг недоступен: FAPI не вернул оценку взаимозаменяемости.',
    }
  }
  const meta = ANALOG_RATING_META[rating.level]
  return {
    known: true,
    label: meta.label,
    tone: meta.tone,
    icon: meta.icon,
    detail: `${meta.label}. Подтверждают: ${rating.positive} · Возражают: ${rating.negative}`,
  }
}

/** «Подтверждают: N · Возражают: M» — ровно эта формулировка в расшифровке/легенде. */
export function analogRatingCounts(rating: FapiAnalogDto['rating'] | null | undefined): string | null {
  if (!rating) return null
  return `Подтверждают: ${rating.positive} · Возражают: ${rating.negative}`
}
