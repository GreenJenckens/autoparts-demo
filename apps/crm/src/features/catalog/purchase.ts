/**
 * Закупочная цена и наценка к закупке — только для роли с правом `catalog:price_purchase`.
 *
 * Сервер физически не отдаёт `purchasePriceKopecks`/`marginKopecks`/`marginPercentBp`
 * без права; UI дополнительно проверяет право и никогда не выводит значения из
 * розничной цены (никаких «примерных» закупок).
 *
 * Имена полей DTO (`margin*`) исторические: в проценке `marginPercentBp` — это
 * фактическая наценка к закупке ((розница − закупка) ÷ закупка), а не маржа от выручки.
 */

import type { OfferDto } from '../../lib/catalog-api'
import { can, type Role } from '../../lib/rbac'

// Форматтеры общие для каталога и заказов — в lib/money.ts.
export { formatMarginPercent, formatMarkupPercent, safeFormatRub } from '../../lib/money'

export interface PurchaseDetails {
  purchasePriceKopecks: number
  marginKopecks?: number
  marginPercentBp?: number
}

/** Возвращает детали закупки или `null`, если их нельзя/нечего показывать. */
export function purchaseDetailsFor(role: Role, offer: OfferDto): PurchaseDetails | null {
  if (!can(role, 'catalog:price_purchase')) {
    return null
  }

  const purchase = offer.purchasePriceKopecks
  if (typeof purchase !== 'number' || !Number.isSafeInteger(purchase) || purchase < 0) {
    return null
  }

  const details: PurchaseDetails = { purchasePriceKopecks: purchase }

  if (typeof offer.marginKopecks === 'number' && Number.isSafeInteger(offer.marginKopecks)) {
    details.marginKopecks = offer.marginKopecks
  }
  if (typeof offer.marginPercentBp === 'number' && Number.isSafeInteger(offer.marginPercentBp)) {
    details.marginPercentBp = offer.marginPercentBp
  }

  return details
}

/** Подпись сортировки/фильтра для бейджей. */
export function pluralOffers(count: number): string {
  const mod10 = count % 10
  const mod100 = count % 100
  if (mod10 === 1 && mod100 !== 11) return `${count} предложение`
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} предложения`
  return `${count} предложений`
}
