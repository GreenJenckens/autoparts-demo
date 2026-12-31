export type QuoteOfferSort = 'price_asc' | 'price_desc' | 'delivery_asc' | 'delivery_desc' | 'brand_asc';
interface SortableQuoteOffer {
  id: string; quantity: number; deliveryDays: number | null; retailPriceKopecks: number; brand: string;
}
function etaRank(offer: SortableQuoteOffer): number {
  if (offer.quantity <= 0) return 2;
  return offer.deliveryDays !== null && Number.isSafeInteger(offer.deliveryDays) && offer.deliveryDays >= 0 ? 0 : 1;
}
/** One ordering across originals and alternatives. Never interpret a missing ETA as zero. */
export function compareQuoteOffers(a: SortableQuoteOffer, b: SortableQuoteOffer, sort: QuoteOfferSort): number {
  const price = a.retailPriceKopecks - b.retailPriceKopecks;
  const rank = etaRank(a) - etaRank(b);
  const eta = rank === 0 && etaRank(a) === 0 && a.deliveryDays !== null && b.deliveryDays !== null
    ? a.deliveryDays - b.deliveryDays : 0;
  const tie = a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  if (sort === 'price_asc' || sort === 'price_desc') return (sort === 'price_asc' ? price : -price) || rank || eta || tie;
  if (sort === 'brand_asc') return a.brand.localeCompare(b.brand, 'ru') || rank || eta || price || tie;
  return rank || (sort === 'delivery_desc' ? -eta : eta) || price || tie;
}
