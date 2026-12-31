import type { FapiAnalogRatingDto } from '../../lib/catalog-api'

export type OfferRatingIcon = 'shield' | 'check' | 'alert' | 'help'

export interface OfferRatingView {
  readonly label: string
  readonly tone: 'success' | 'warning' | 'neutral'
  readonly icon: OfferRatingIcon
  readonly detail: string
}

export const OFFER_CROSS_RATING_META: Record<FapiAnalogRatingDto['level'], Omit<OfferRatingView, 'detail'>> = {
  manufacturer: { label: 'Подтверждено производителем', tone: 'success', icon: 'shield' },
  suitable: { label: 'Подойдёт', tone: 'success', icon: 'check' },
  consultation: { label: 'Нужна консультация', tone: 'warning', icon: 'alert' },
}

/**
 * Рейтинг FAPI в плотной строке оффера: показываем только у аналогов.
 * Нет crossRating/null → нейтральное «Кросс не подтверждён» без выдуманных чисел.
 */
export function offerRatingView(
  rating: FapiAnalogRatingDto | null | undefined,
  crossSource: 'fapi' | 'supplier' | null,
): OfferRatingView {
  const sourceLabel = crossSource === 'fapi' ? 'FAPI' : crossSource === 'supplier' ? 'поставщик' : null
  const suffix = sourceLabel ? ` · источник: ${sourceLabel}` : ''
  if (!rating) {
    return {
      label: 'Кросс не подтверждён',
      tone: 'neutral',
      icon: 'help',
      detail: `Кросс не подтверждён FAPI${suffix}`,
    }
  }
  const meta = OFFER_CROSS_RATING_META[rating.level]
  return {
    ...meta,
    detail: `${meta.label}. Подтверждают: ${rating.positive} · Возражают: ${rating.negative}${suffix}`,
  }
}
