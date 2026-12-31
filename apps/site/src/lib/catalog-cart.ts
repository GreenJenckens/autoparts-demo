import type { CartItem } from './cart'
import { cleanOfferName } from './search-model'
import type { CatalogOffer } from './site-api'

/** Preserve binding of price, ETA and stock to this offer (never aggregate suppliers). */
export function cartItemForOffer(offer: Pick<CatalogOffer, 'article' | 'brand' | 'name' | 'retailPriceKopecks' | 'quantity' | 'deliveryDays'>): CartItem & { availableQuantity: number } {
  return {
    brand: offer.brand, article: offer.article, name: cleanOfferName(offer.name),
    priceKopecks: offer.retailPriceKopecks, deliveryDays: offer.deliveryDays,
    availableQuantity: offer.quantity, quantity: 1,
  }
}
