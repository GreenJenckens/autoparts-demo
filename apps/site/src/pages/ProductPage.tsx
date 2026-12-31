import { cartItemForOffer } from '../lib/catalog-cart'
import { useEffect, useState } from 'react'

import { Notice, SiteLink } from '../components/Form'
import { OfferSections } from '../components/OfferSections'
import {
  describeSiteError,
  formatSiteRub,
  getCatalogOffers,
  isUnauthorized,
  sitePhotoUrl,
  type CatalogResult,
} from '../lib/site-api'
import { availabilityNote, bestDeliveryOffer, bestPriceOffer, cleanOfferName, normalizeArticle, normalizeBrand } from '../lib/search-model'
import type { CartItem } from '../lib/cart'

export function ProductPage({
  brand,
  article,
  onNavigate,
  onUnauthorized,
  onAddToCart,
}: {
  brand: string
  article: string
  onNavigate: (to: string) => void
  onUnauthorized: () => void
  onAddToCart: (item: CartItem) => boolean | void
}) {
  const [result, setResult] = useState<CatalogResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [photoFailed, setPhotoFailed] = useState(false)
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set())
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    setPhotoFailed(false)
    setAdded(new Set())
    getCatalogOffers(brand, article)
      .then((value) => { if (active) setResult(value) })
      .catch((err: unknown) => {
        if (!active) return
        if (isUnauthorized(err)) { onUnauthorized(); return }
        setError(describeSiteError(err))
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [brand, article, onUnauthorized, reload])

  if (loading) return <p className="catalog-state" role="status">Загружаем карточку детали…</p>
  if (error) {
    return (
      <section className="catalog-result">
        <h1 className="auth__title">{brand} · {article}</h1>
        <Notice tone="error">{error}</Notice>
        <button type="button" className="button button--secondary" onClick={() => setReload((value) => value + 1)}>Повторить</button>
      </section>
    )
  }
  if (!result) return <Notice tone="error">Карточка детали не загружена.</Notice>

  const exactOffers = result.offers.filter(o => normalizeBrand(o.brand) === normalizeBrand(brand) && normalizeArticle(o.article) === normalizeArticle(article))
  const offerIds = new Map(result.offers.map((o, i) => [o, `product-offer-${i}`]))
  const cheapest = bestPriceOffer(exactOffers)
  const fastest = bestDeliveryOffer(exactOffers)
  const primaryOffer = fastest ?? exactOffers[0] ?? null

  function add(offer: CatalogResult['offers'][number], key: string): void {
    if (offer.quantity < 1 || added.has(key)) return
    const accepted = onAddToCart(cartItemForOffer(offer))
    if (accepted !== false) setAdded(current => new Set(current).add(key))
  }

  return (
    <article className="product" aria-labelledby="product-title">
      <nav className="breadcrumbs" aria-label="Хлебные крошки">
        <SiteLink href="/" onNavigate={onNavigate}>Главная</SiteLink>
        <span aria-hidden="true">/</span>
        <SiteLink href="/catalog" onNavigate={onNavigate}>Каталог</SiteLink>
        <span aria-hidden="true">/</span>
        <span>{brand} · {article}</span>
      </nav>

      <div className="product__head">
        <div>
          <p className="eyebrow"><span className="eyebrow__dot" aria-hidden="true" />Карточка детали</p>
          <h1 className="auth__title" id="product-title">{brand} · {article}</h1>
          {primaryOffer ? <p className="product__name">{cleanOfferName(primaryOffer.name)}</p> : null}
          <p className="auth__lead">{fastest ? 'Сроки указаны по данным поставщика. Самовывоз подтвердит магазин.' : 'Для этого артикула сейчас нет подтверждённого остатка.'}</p>
        </div>
        {cheapest ? <div className="product__quotes" aria-label="Цена и срок конкретного предложения">
          {[{ label: 'Лучшая цена', offer: cheapest }, ...(fastest && fastest !== cheapest ? [{ label: 'Быстрее всего', offer: fastest }] : [])].map(({ label, offer }) => (
            <button key={label} type="button" className="product__quote" onClick={() => {
              const row = document.getElementById(offerIds.get(offer) ?? '')
              row?.focus({ preventScroll: true }); row?.scrollIntoView?.({ block: 'center' })
            }}><small>{label} <span aria-hidden="true">↓</span></small><strong>{formatSiteRub(offer.retailPriceKopecks)}</strong><span>{availabilityNote(offer)}</span></button>
          ))}
        </div> : null}
      </div>

      <div className="product__grid">
        <div className={`product__media${!result.photo || photoFailed ? ' product__media--empty' : ''}`}>
          {result.photo && !photoFailed ? (
            <img src={sitePhotoUrl(result.photo.sha256)} alt={`Фото ${brand} ${article}`} width={280} height={280} onError={() => setPhotoFailed(true)} />
          ) : (
            <>
              <div className="product__no-photo">Фото пока нет</div>
              {result.yandexUrl ? (
                <a className="button button--secondary" href={result.yandexUrl} target="_blank" rel="noopener noreferrer">Искать фото в Яндексе</a>
              ) : null}
            </>
          )}
          <p className="muted-note">{result.photo && !photoFailed ? 'Фото из фотобиблиотеки магазина.' : null}</p>
        </div>

        <div className="product__info">
          <div className="catalog-offers__head">
            <h2 className="catalog-offers__title">Предложения</h2>
            <span className="muted-note">Сначала доступные, от ближайшего срока</span>
          </div>
          <OfferSections offerIds={offerIds} query={article} offers={result.offers} added={added} onAdd={add} />
          <div className="product__actions">
            <SiteLink href="/cart" onNavigate={onNavigate} className="button button--secondary">Перейти в корзину</SiteLink>
            {result.yandexUrl ? <a className="product__yandex" href={result.yandexUrl} target="_blank" rel="noopener noreferrer">Искать в Яндексе</a> : null}
          </div>
          {result.fetchedAt ? <p className="muted-note">Данные получены {new Date(result.fetchedAt).toLocaleString('ru-RU')}.</p> : null}
        </div>
      </div>
    </article>
  )
}
