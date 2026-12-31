import { formatSiteRub, type CatalogOffer } from '../lib/site-api'

import { availabilityNote, buildVisibleSections, defaultSearchFilters, deliveryBadge, isRequestedArticle } from '../lib/search-model'
import { cartLineKey } from '../lib/cart'

export function OfferSections({
  offers,
  added,
  offerIds,
  query,
  onAdd,
}: {
  offers: readonly CatalogOffer[]
  added: ReadonlySet<string>
  offerIds: ReadonlyMap<CatalogOffer, string>
  query: string
  onAdd: (offer: CatalogOffer, key: string) => void
}) {
  const groups = buildVisibleSections(offers, defaultSearchFilters(), offers.length).sections
  if (groups.length === 0) {
    return <p className="catalog-state">Предложений нет.</p>
  }

  return (
    <div className="offer-groups" aria-live="polite">
      {groups.map((group) => (
        <section key={group.meta.key} className="offer-group" aria-labelledby={`offer-group-${group.meta.key}`}>
          <div className="offer-group__head">
            <h3 className="offer-group__title" id={`offer-group-${group.meta.key}`}>{group.meta.title}</h3>
            <span className="offer-group__count">{group.items.length}</span>
          </div>
          <ul className="offer-table" aria-label={`Предложения: ${group.meta.title}`}>
            {group.items.map((offer, index) => {
              const key = cartLineKey({ ...offer, priceKopecks: offer.retailPriceKopecks })
              const inStock = offer.quantity > 0 && offer.deliveryDays === 0
              return (
                <li key={`${key}:${index}`} className="offer-row" id={offerIds.get(offer)} tabIndex={-1}>
                  <div className="offer-row__content">
                    <div className="offer-row__title">
                      <span className="offer-row__brand">{offer.brand}</span>
                      <span className="offer-row__article">{offer.article}</span>
                      <span className={`pill pill--${offer.isOriginal ? 'oem' : 'aftermarket'}`}>
                        {isRequestedArticle(offer, query) ? 'По артикулу' : 'Аналог'}
                      </span>
                    </div>
                    <p className="offer-row__name" title={offer.name}>{offer.name}</p>
                    <div className="offer-row__meta">
                      <span className={`offer-stock ${inStock ? 'offer-stock--in' : 'offer-stock--order'}`}>
                        <span className="offer-stock__dot" aria-hidden="true" />
                        {offer.quantity > 0 ? `У поставщика: ${offer.quantity} шт.` : 'Нет остатка'}
                      </span>
                      <span className="offer-row__delivery">
                        {offer.quantity > 0 ? `Поставка: ${deliveryBadge(offer).label.toLowerCase()}` : 'Заказ недоступен'}
                      </span>
                    </div>
                  </div>
                  <div className="offer-row__aside">
                    <span className="offer-row__price">{formatSiteRub(offer.retailPriceKopecks)}</span>
                    <button
                      type="button"
                      className="button button--primary button--compact"
                      disabled={offer.quantity < 1 || added.has(key)}
                      aria-label={`${offer.quantity < 1 ? 'Нет в наличии' : added.has(key) ? 'В корзине' : 'В корзину'}: ${offer.brand} ${offer.article}, ${formatSiteRub(offer.retailPriceKopecks)}, ${availabilityNote(offer)}`}
                      onClick={() => onAdd(offer, key)}
                    >
                      {offer.quantity < 1 ? 'Нет в наличии' : added.has(key) ? 'В корзине' : 'В корзину'}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
