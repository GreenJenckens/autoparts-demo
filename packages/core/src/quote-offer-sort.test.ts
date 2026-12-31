import { describe, expect, it } from 'vitest';
import { compareQuoteOffers, type QuoteOfferSort } from './quote-offer-sort.js';
const offers = [
  { id: 'slow', brand: 'B', quantity: 1, deliveryDays: 8, retailPriceKopecks: 10 },
  { id: 'quick', brand: 'C', quantity: 2, deliveryDays: 2, retailPriceKopecks: 20 },
  { id: 'unknown', brand: 'Z', quantity: 2, deliveryDays: null, retailPriceKopecks: 1 },
  { id: 'today', brand: 'A', quantity: 2, deliveryDays: 0, retailPriceKopecks: 98 },
  { id: 'empty', brand: 'D', quantity: 0, deliveryDays: 0, retailPriceKopecks: 0 },
  { id: 'quick-cheap', brand: 'F', quantity: 1, deliveryDays: 2, retailPriceKopecks: 15 },
];
describe('catalogue global offer order', () => {
  it.each<[QuoteOfferSort, string[]]>([
    ['delivery_asc', ['today','quick-cheap','quick','slow','unknown','empty']],
    ['delivery_desc', ['slow','quick-cheap','quick','today','unknown','empty']],
    ['price_asc', ['empty','unknown','slow','quick-cheap','quick','today']],
    ['price_desc', ['today','quick','quick-cheap','slow','unknown','empty']],
    ['brand_asc', ['today','slow','quick','empty','quick-cheap','unknown']],
  ])('%s', (mode, ids) => expect([...offers].sort((a,b) => compareQuoteOffers(a,b,mode)).map(x=>x.id)).toEqual(ids));
});
