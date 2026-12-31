import type { OfferDto } from '../../lib/catalog-api'

/** Tint only confirmed stock that can arrive today or tomorrow; not a shop inventory claim. */
export function isQuickStock(offer: OfferDto): boolean {
  return offer.quantity > 0 && offer.deliveryDays !== null && offer.deliveryDays >= 0 && offer.deliveryDays <= 1
}

export interface CrossBadge {
  readonly label: string
  readonly hint: string
}

/** Подпись происхождения кросса для аналога; у оригинала — null. */
export function crossBadgeFor(offer: OfferDto): CrossBadge | null {
  if (offer.isOriginal) {
    return null
  }
  if (offer.crossSource === 'fapi') {
    return {
      label: 'кросс FAPI',
      hint: 'Связь подтверждена каталогом FAPI — основной источник достоверных кроссов.',
    }
  }
  if (offer.crossSource === 'supplier') {
    return {
      label: 'кросс поставщика',
      hint: 'Кросс предложил сам поставщик; в каталоге FAPI этой связи нет.',
    }
  }
  return null
}
