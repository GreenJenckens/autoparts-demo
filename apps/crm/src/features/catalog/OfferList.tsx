import {
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Clock,
  LoaderCircle,
  Package,
  RefreshCw,
  SearchX,
  ShieldCheck,
  ShoppingBasket,
  Store,
} from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'

import type { FapiSummaryDto, OfferDto } from '../../lib/catalog-api'
import type { Role } from '../../lib/rbac'
import { compareQuoteOffers } from '@autopartsdemo/core'
import { DEFAULT_SORT, type QuoteSort } from './filters'
import { isQuickStock } from './group-offers'
import { offerRatingView, type OfferRatingIcon } from './offer-rating'
import { OfferPhoto } from './OfferPhoto'
import { formatMarginPercent, pluralOffers, purchaseDetailsFor, safeFormatRub } from './purchase'

export interface OfferListProps {
  sort?: QuoteSort
  offers: readonly OfferDto[]
  /** Всего предложений до фильтров (из SearchDto.totalOffers). */
  totalOffers: number
  /** Роль влияет только на показ закупки/наценки; сервер — на сами данные. */
  role: Role
  /** Активны фильтры: пустой список значит «не подходит», а не «нет товара». */
  filtered: boolean
  pending?: boolean
  /** Автозапрос аналогов FAPI: статус и счётчики. */
  fapi?: FapiSummaryDto | null
  onResetFilters?: () => void
  /** Кнопка «В корзину» показывается только при праве orders:write. */
  canAddToCart?: boolean
  onAddToCart?: (offer: OfferDto) => void
  addingOfferId?: string | null
  /** Действие для пустого результата: «Добавить вручную» (право orders:write). */
  manualAction?: ReactNode
  /** Повторить текущий поиск, не создавая новый. */
  onRetrySearch?: () => void
  retrying?: boolean
}

function OfferSkeleton() {
  return (
    <div className="src2-skel-list" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <div key={index} className="src2-skel-row">
          <span className="src2-skel" style={{ flex: 'none', width: 44, height: 44 }} />
          <div className="src2-skel-row__body">
            <span className="src2-skel" style={{ width: '44%', height: 14 }} />
            <span className="src2-skel" style={{ width: '74%', height: 12 }} />
            <span className="src2-skel" style={{ width: '36%', height: 12 }} />
          </div>
          <span className="src2-skel" style={{ flex: 'none', width: 86, height: 32 }} />
        </div>
      ))}
    </div>
  )
}

function fapiSummaryLine(fapi: FapiSummaryDto | null | undefined): string | null {
  if (fapi === null || fapi === undefined) {
    return null
  }
  if (fapi.status === 'ready') {
    const matched = fapi.matchedCount > 0 ? `, подтверждено кроссов: ${fapi.matchedCount}` : ''
    return `FAPI: ${fapi.analogCount} аналогов${matched}`
  }
  if (fapi.status === 'blocked_external') {
    return 'FAPI: аналоги недоступны (нет ключа или доступа)'
  }
  return 'FAPI: не удалось получить аналоги — предложения поставщиков показаны как есть'
}

const OFFER_COLOR_PATTERN = /^#[0-9a-f]{6}$/iu

function offerTint(offer: OfferDto, allowColor: boolean): CSSProperties | undefined {
  if (!allowColor) return undefined
  const color = offer.presentation?.color
  if (!color || !OFFER_COLOR_PATTERN.test(color)) return undefined
  // Мягкий тинт поверх surface + цветная левая полоса: текст остаётся обычным
  // text-text (не на насыщенной заливке), поэтому контраст не зависит от цвета склада.
  return {
    borderLeft: `3px solid ${color}`,
    background: `color-mix(in srgb, ${color} 8%, var(--pulse-surface))`,
  }
}

function OfferRatingIconView({ icon }: { icon: OfferRatingIcon }) {
  const Icon = icon === 'shield' ? ShieldCheck : icon === 'check' ? CircleCheck : icon === 'alert' ? CircleAlert : CircleHelp
  return <Icon aria-hidden="true" className="size-3 shrink-0" />
}

function ratingChipClass(tone: 'success' | 'warning' | 'neutral'): string {
  return tone === 'success' ? 'src2-chip--ok' : tone === 'warning' ? 'src2-chip--warn' : 'src2-chip--neutral'
}

function OfferRow({
  offer,
  role,
  showPurchase,
  canAddToCart,
  onAddToCart,
  addingOfferId,
  allowColor,
}: {
  offer: OfferDto
  role: Role
  showPurchase: boolean
  canAddToCart: boolean
  onAddToCart?: (offer: OfferDto) => void
  addingOfferId: string | null
  allowColor: boolean
}) {
  const purchase = purchaseDetailsFor(role, offer)
  const presentation = allowColor ? offer.presentation : null
  const rating = !offer.isOriginal ? offerRatingView(offer.crossRating, offer.crossSource) : null
  const tint = offerTint(offer, allowColor)
  const deliveryLabel = offer.quantity <= 0 || offer.deliveryDays === null ? 'срок не подтверждён' : offer.deliveryDays === 0 ? 'сегодня' : `${offer.deliveryDays} дн.`
  const stockLabel = offer.quantity > 0 ? `у поставщика: ${offer.quantity} шт.` : 'нет подтверждённого остатка'
  const isAdding = addingOfferId === offer.id

  return (
    <li
      className={`src2-offer ${showPurchase ? 'src2-offer--buy' : 'src2-offer--plain'}`}
      style={tint}
    >
      <div className="src2-offer__main">
        <OfferPhoto brand={offer.brand} article={offer.article} size="compact" />
        <div className="src2-offer__info">
          <div className="src2-offer__title">
            <span className="src2-offer__brand" title={offer.brand}>
              {offer.brand}
            </span>
            <span className="src2-offer__sep" aria-hidden="true">
              ·
            </span>
            <span className="src2-offer__article">{offer.article}</span>
          </div>

          <p className="src2-offer__name" title={offer.name}>
            {offer.name}
          </p>

          <div className="src2-offer__tags">
            <span className={offer.isOriginal ? 'src2-chip src2-chip--ink' : 'src2-chip src2-chip--neutral'}>
              {offer.isOriginal ? 'оригинал' : 'аналог'}
            </span>
            {rating ? (
              <span
                className={`src2-chip ${ratingChipClass(rating.tone)}`}
                title={rating.detail}
                aria-label={rating.detail}
              >
                <OfferRatingIconView icon={rating.icon} />
                {rating.label}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="src2-offer__supplier">
        <span className="src2-offer__supplier-name" title={offer.supplierTitle}>
          <Store aria-hidden="true" />
          <span>{offer.supplierTitle}</span>
        </span>
        {presentation ? (
          <span className="src2-offer__presentation" title={presentation.displayName}>
            <span
              aria-hidden="true"
              className="src2-offer__swatch"
              style={{ backgroundColor: presentation.color ?? 'var(--pulse-border-strong)' }}
            />
            <span>{presentation.displayName}</span>
          </span>
        ) : null}
        <span className="src2-offer__facts">
          <span className="src2-offer__fact">
            <Clock aria-hidden="true" />
            <span>{deliveryLabel}</span>
          </span>
          <span className="src2-offer__fact">
            <Package aria-hidden="true" />
            <span className={offer.quantity > 0 ? 'src2-offer__stock--in' : undefined}>{stockLabel}</span>
          </span>
        </span>
      </div>

      <div className={`src2-offer__costs ${showPurchase ? 'src2-offer__costs--buy' : 'src2-offer__costs--plain'}`}>
        {showPurchase ? (
          <div className="src2-metric src2-metric--purchase">
            <span className="src2-metric__label">закупка</span>
            <span className="src2-metric__value">
              {purchase ? safeFormatRub(purchase.purchasePriceKopecks) : '—'}
            </span>
          </div>
        ) : null}

        <div className="src2-metric src2-metric--retail">
          <span className="src2-metric__label">розница</span>
          <span className="src2-metric__value">{safeFormatRub(offer.retailPriceKopecks)}</span>
        </div>

        {showPurchase ? (
          <div
            className="src2-metric src2-metric--margin"
            title="Наценка к закупке: (розница − закупка) ÷ закупка"
          >
            <span className="src2-metric__label">наценка к закупке</span>
            {purchase && purchase.marginKopecks !== undefined ? (
              <>
                <span className="src2-metric__value">{safeFormatRub(purchase.marginKopecks)}</span>
                {purchase.marginPercentBp !== undefined ? (
                  <span
                    className="src2-metric__sub"
                    title="Фактическая наценка к закупке с учётом округления розницы"
                  >
                    {formatMarginPercent(purchase.marginPercentBp)}
                  </span>
                ) : null}
              </>
            ) : (
              <span className="src2-metric__value">—</span>
            )}
          </div>
        ) : null}
      </div>

      {canAddToCart && onAddToCart ? (
        <div className="src2-offer__action">
          <button
            type="button"
            className="src2-btn src2-btn--primary src2-btn--sm"
            onClick={() => onAddToCart(offer)}
            disabled={isAdding || offer.quantity <= 0}
            aria-busy={isAdding || undefined}
            aria-label={`В корзину: ${offer.brand} ${offer.article}`}
            title={offer.quantity <= 0 ? 'Нет подтверждённого остатка у поставщика' : undefined}
          >
            {isAdding ? (
              <LoaderCircle aria-hidden="true" className="src2-spin" />
            ) : (
              <ShoppingBasket aria-hidden="true" />
            )}
            В корзину
          </button>
        </div>
      ) : null}
    </li>
  )
}

interface SectionProps {
  readonly title: string
  readonly description: string
  readonly offers: readonly OfferDto[]
  readonly emptyText: string
  readonly role: Role
  readonly canAddToCart: boolean
  readonly onAddToCart?: (offer: OfferDto) => void
  readonly addingOfferId: string | null
  readonly allowColor: boolean
}

function OfferSection({
  title,
  description,
  offers,
  emptyText,
  role,
  canAddToCart,
  onAddToCart,
  addingOfferId,
  allowColor,
}: SectionProps) {
  const showPurchase = offers.some((offer) => purchaseDetailsFor(role, offer) !== null)

  return (
    <section className="src2-offergroup" aria-label={title}>
      <div className="src2-offergroup__head">
        <div>
          <h3 className="src2-offergroup__title">{title}</h3>
          <p className="src2-offergroup__desc">{description}</p>
        </div>
        <span className={`src2-countpill${offers.length > 0 ? ' src2-countpill--ok' : ''}`}>
          <span className="src2-countpill__dot" aria-hidden="true" />
          {pluralOffers(offers.length)}
        </span>
      </div>

      {offers.length === 0 ? (
        <p className="src2-offergroup__empty">{emptyText}</p>
      ) : (
        <>
          <div
            className={`src2-offercols ${showPurchase ? 'src2-offercols--buy' : 'src2-offercols--plain'}`}
            aria-hidden="true"
          >
            <span>Предложение</span>
            <span>Поставщик · срок · наличие</span>
            <div className={`src2-offercols__costs ${showPurchase ? 'src2-offercols__costs--buy' : 'src2-offercols__costs--plain'}`}>
              {showPurchase ? <span>Закупка, ₽</span> : null}
              <span>Розница, ₽</span>
              {showPurchase ? <span>Наценка, ₽</span> : null}
            </div>
            <span className="src2-offercols__action">В корзину</span>
          </div>
          <ul className="src2-offerlist" aria-live="polite">
            {offers.map((offer) => (
              <OfferRow
                key={offer.id}
                offer={offer}
                role={role}
                showPurchase={showPurchase}
                canAddToCart={canAddToCart}
                {...(onAddToCart === undefined ? {} : { onAddToCart })}
                addingOfferId={addingOfferId}
                allowColor={allowColor && isQuickStock(offer)}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

/**
 * Единый список: тип детали отмечается в строке, но не меняет выбранный порядок.
 *
 * v2: плотные строки-регистр на широком десктопе (колонки «Закупка / Розница /
 * Наценка, ₽» только при праве catalog:price_purchase) и record-карточки на мобильном.
 * В проценке «Наценка, ₽» — это наценка к закупке ((розница − закупка) ÷ закупка),
 * а не маржа от выручки; значения приходят с сервера, UI их не пересчитывает.
 */
export function OfferList({
  offers,
  sort = DEFAULT_SORT,
  totalOffers,
  role,
  filtered,
  pending = false,
  fapi = null,
  onResetFilters,
  canAddToCart = false,
  onAddToCart,
  addingOfferId = null,
  manualAction,
  onRetrySearch,
  retrying = false,
}: OfferListProps) {
  const shown = offers.length
  const ordered = [...offers].sort((a, b) => compareQuoteOffers(a, b, sort))
  const summary = fapiSummaryLine(fapi)

  return (
    <section className="src2-sheet src2-offers" aria-labelledby="src2-offers-title">
      <div className="src2-sheet__head">
        <h2 className="src2-sheet__title" id="src2-offers-title">
          Предложения
        </h2>
        {pending && shown === 0 ? null : (
          <span className={`src2-countpill${shown > 0 ? ' src2-countpill--ok' : ''}`}>
            <span className="src2-countpill__dot" aria-hidden="true" />
            {filtered && totalOffers > 0 ? `показано ${shown} из ${totalOffers}` : pluralOffers(totalOffers)}
          </span>
        )}
      </div>
      {summary ? <p className="src2-offers__fapi">{summary}</p> : null}
      {filtered && totalOffers > 0 ? (
        <p className="src2-offers__note">Список сужен фильтрами; «всего» — количество до фильтров.</p>
      ) : null}

      {pending && shown === 0 ? (
        <OfferSkeleton />
      ) : shown === 0 ? (
        <div className="src2-state" role="status">
          <span className="src2-state__icon">
            <SearchX aria-hidden="true" />
          </span>
          <p className="src2-state__title">{filtered ? 'Ничего не найдено по фильтрам' : 'Предложений нет'}</p>
          <p className="src2-state__text">
            {filtered
              ? 'Под выбранные условия не подошло ни одно предложение. Сбросьте фильтры или расширьте диапазон цены/срока.'
              : 'Ни один источник не вернул предложений по этому артикулу и бренду. Пустой список — честный результат: цены не выдумываются. Позицию можно ввести вручную.'}
          </p>
          <div className="src2-state__actions">
            {filtered && onResetFilters ? (
              <button type="button" className="src2-btn src2-btn--secondary src2-btn--sm" onClick={onResetFilters}>
                Сбросить фильтры
              </button>
            ) : (
              <>
                {onRetrySearch ? (
                  <button
                    type="button"
                    className="src2-btn src2-btn--secondary src2-btn--sm"
                    onClick={onRetrySearch}
                    disabled={retrying}
                    aria-busy={retrying || undefined}
                  >
                    {retrying ? (
                      <LoaderCircle aria-hidden="true" className="src2-spin" />
                    ) : (
                      <RefreshCw aria-hidden="true" />
                    )}
                    Повторить поиск
                  </button>
                ) : null}
                {manualAction}
              </>
            )}
          </div>
        </div>
      ) : (
        <OfferSection
          title="Варианты поставки"
          description={sort === 'delivery_asc' ? 'Сначала ближайшая поставка; при равном сроке раньше показана меньшая цена. Оригиналы и аналоги отмечены в строках.' : 'Оригиналы и аналоги показаны в выбранном порядке и отмечены в строках.'}
          offers={ordered}
          emptyText="Нет подходящих предложений."
          role={role}
          allowColor
          canAddToCart={canAddToCart}
          {...(onAddToCart === undefined ? {} : { onAddToCart })}
          addingOfferId={addingOfferId}
        />
      )}
    </section>
  )
}
