import type { CatalogOffer } from './site-api'

/** R4 exposes visible terms only, not a supplier or warehouse ID. Identical
 * visible terms represent one comparison option, never a purchasable identity. */
export function comparisonKey(o: CatalogOffer): string {
  return JSON.stringify([o.brand, o.article, o.name, o.retailPriceKopecks, o.quantity, o.deliveryDays, o.isOriginal])
}
export function readVisibleComparison(entry: unknown, scope: string): string[] {
  if (!entry || typeof entry !== 'object' || !('pulseCompareScope' in entry) || entry.pulseCompareScope !== scope
    || !('pulseCompare' in entry) || !Array.isArray(entry.pulseCompare)) return []
  return Array.from(new Set(entry.pulseCompare.filter((key): key is string => typeof key === 'string'))).slice(0, 2)
}
