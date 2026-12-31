import { Link } from '@tanstack/react-router'
import { ArrowRight, CheckCircle2, CircleAlert, Loader2, Plus, RotateCw, ShoppingCart } from 'lucide-react'

import { safeFormatRub } from '../../lib/money'
import type { CartDto, CartItemDto } from '../../lib/orders-api'
import type { Role } from '../../lib/rbac'
import { selectedCartItemIds } from './cart-selection'
import { CartPanel } from './CartPanel'
import { CartV2Hero } from './CartV2Hero'
import { CheckoutPanel } from './CheckoutPanel'

import './cart-v2.css'

export interface CartV2ScreenProps {
  role: Role
  cart: CartDto | undefined
  isPending: boolean
  error: unknown
  /** Идёт любая мутация корзины — блокирует изменение позиций и старт очистки. */
  busy: boolean
  clearing: boolean
  pendingItemId: string | null
  confirmClear: boolean
  manualNotice: string | null
  onAddManual: () => void
  onStartClear: () => void
  onCancelClear: () => void
  onConfirmClear: () => void
  onUpdateQty: (item: CartItemDto, qty: number) => void
  onRemove: (item: CartItemDto) => void
  /** Отмеченные позиции корзины для частичного оформления заказа. */
  selectedIds: ReadonlySet<string>
  onToggleSelected: (id: string) => void
  onRetry: () => void
  onCreated: (orderId: string) => void
}

/**
 * Экран корзины v2 «Сигнальный лист»: hero, честные состояния и две колонки
 * (позиции/смета + липкая панель итогов и оформления). Вся логика — в маршруте
 * и панелях; здесь только презентационная композиция и действие «очистить».
 */
export function CartV2Screen({
  role,
  cart,
  isPending,
  error,
  busy,
  clearing,
  pendingItemId,
  confirmClear,
  manualNotice,
  onAddManual,
  onStartClear,
  onCancelClear,
  onConfirmClear,
  onUpdateQty,
  onRemove,
  selectedIds,
  onToggleSelected,
  onRetry,
  onCreated,
}: CartV2ScreenProps) {
  const hasItems = Boolean(cart && cart.items.length > 0)
  const heroState = isPending ? 'loading' : error ? 'error' : hasItems ? 'ready' : 'empty'
  const selectedItemIds = selectedCartItemIds(cart, selectedIds)
  const selectedItems = cart ? cart.items.filter((item) => selectedIds.has(item.id)) : []
  const selectedCount = selectedItems.length
  const selectedQty = selectedItems.reduce((sum, item) => sum + item.qty, 0)
  const selectedRetailKopecks = selectedItems.reduce((sum, item) => sum + item.lineRetailKopecks, 0)
  const allSelected = cart !== undefined && cart.items.length > 0 && selectedCount === cart.items.length
  const noneSelected = selectedCount === 0

  return (
    <div className="cv2" data-screen="cart">
      <CartV2Hero
        state={heroState}
        itemCount={cart?.totals.itemCount}
        totalQty={cart?.totals.totalQty}
        retailTotalKopecks={cart?.totals.retailTotalKopecks}
        actions={
          <>
            <Link to="/procenka" className="cv2-btn cv2-btn--secondary">
              <ShoppingCart aria-hidden="true" />
              В проценку
            </Link>
            {hasItems ? (
              <>
                <button type="button" className="cv2-btn cv2-btn--primary" onClick={onAddManual}>
                  <Plus aria-hidden="true" />
                  Добавить вручную
                </button>
                {confirmClear ? (
                  <span className="cv2-confirm" role="group" aria-label="Подтверждение очистки корзины">
                    <button
                      type="button"
                      className="cv2-btn cv2-btn--danger"
                      onClick={onConfirmClear}
                      disabled={clearing}
                      aria-busy={clearing || undefined}
                    >
                      {clearing ? <Loader2 aria-hidden="true" className="cv2-spin" /> : null}
                      Точно очистить
                      {clearing ? <span className="cv2-sr-only">Очищаем</span> : null}
                    </button>
                    <button
                      type="button"
                      className="cv2-btn cv2-btn--ghost"
                      onClick={onCancelClear}
                      disabled={clearing}
                    >
                      Отмена
                    </button>
                  </span>
                ) : (
                  <button type="button" className="cv2-btn cv2-btn--ghost" onClick={onStartClear} disabled={busy}>
                    Очистить корзину
                  </button>
                )}
              </>
            ) : null}
          </>
        }
      />

      {manualNotice ? (
        <div className="cv2-notice cv2-notice--ok" role="status">
          <CheckCircle2 aria-hidden="true" />
          <p>{manualNotice}</p>
        </div>
      ) : null}

      {isPending ? (
        <section className="cv2-sheet cv2-state cv2-state--loading" role="status" aria-live="polite" aria-busy="true">
          <span className="cv2-state__icon" aria-hidden="true">
            <Loader2 className="cv2-spin" />
          </span>
          <div className="cv2-state__body">
            <h2 className="cv2-state__title">Загружаем корзину…</h2>
            <p className="cv2-state__text">Позиции и итоги подтянутся с сервера.</p>
            <div className="cv2-skeleton" aria-hidden="true">
              <span className="cv2-skeleton__line" />
              <span className="cv2-skeleton__line cv2-skeleton__line--short" />
              <span className="cv2-skeleton__line" />
            </div>
          </div>
        </section>
      ) : error ? (
        <section className="cv2-state cv2-state--error" role="alert">
          <span className="cv2-state__icon" aria-hidden="true">
            <CircleAlert />
          </span>
          <div className="cv2-state__body">
            <h2 className="cv2-state__title">Не удалось загрузить корзину</h2>
            <p className="cv2-state__text">
              Проверьте соединение с сервером и повторите попытку. Пустая корзина вместо ошибки не показывается.
            </p>
            <div className="cv2-state__actions">
              <button type="button" className="cv2-btn cv2-btn--secondary cv2-btn--sm" onClick={onRetry}>
                <RotateCw aria-hidden="true" />
                Повторить
              </button>
            </div>
          </div>
        </section>
      ) : !cart || cart.items.length === 0 ? (
        <section className="cv2-sheet cv2-empty" aria-labelledby="cv2-empty-title">
          <span className="cv2-empty__mark" aria-hidden="true">
            <ShoppingCart />
          </span>
          <div className="cv2-empty__body">
            <p className="cv2-sheet__eyebrow">Смета</p>
            <h2 id="cv2-empty-title" className="cv2-empty__title">
              Корзина пуста
            </h2>
            <p className="cv2-empty__text">
              Добавьте предложения из проценки кнопкой «В корзину» — или введите позицию вручную, если поставщики не
              подключены. Заказ оформляется из корзины.
            </p>
            <div className="cv2-empty__actions">
              <Link to="/procenka" className="cv2-btn cv2-btn--primary">
                Перейти в проценку
                <ArrowRight aria-hidden="true" />
              </Link>
              <button type="button" className="cv2-btn cv2-btn--secondary" onClick={onAddManual}>
                <Plus aria-hidden="true" />
                Добавить вручную
              </button>
            </div>
          </div>
        </section>
      ) : (
        <>
          <div className="cv2-grid">
            <div className="cv2-col">
              <CartPanel
                cart={cart}
                role={role}
                pendingItemId={pendingItemId}
                disabled={busy}
                onUpdateQty={onUpdateQty}
                onRemove={onRemove}
                selectedIds={selectedIds}
                onToggleSelected={onToggleSelected}
              />
              <p className="cv2-footnote">
                Количество меняется точечно, итоги пересчитывает сервер. Закупочные цены и маржа видны владельцу и
                менеджеру.
              </p>
            </div>

            <CheckoutPanel cartUpdating={busy} cart={cart} role={role} selectedItemIds={selectedItemIds} onCreated={onCreated} />
          </div>

          <div
            className="cv2-mobilebar"
            role="region"
            aria-label="Итог выбранных позиций и переход к оформлению"
          >
            <div className="cv2-mobilebar__inner">
              <div className="cv2-mobilebar__sum">
                <span className="cv2-mobilebar__label">
                  {allSelected
                    ? `Итог корзины · ${cart.totals.itemCount} поз. · ${cart.totals.totalQty} шт.`
                    : noneSelected
                      ? 'Выберите позиции · 0 шт.'
                      : `Выбрано ${selectedCount} из ${cart.items.length} · ${selectedQty} шт.`}
                </span>
                <strong className="cv2-mobilebar__value">{safeFormatRub(selectedRetailKopecks)}</strong>
              </div>
              {noneSelected ? (
                <button type="button" className="cv2-btn cv2-btn--primary cv2-mobilebar__cta" disabled>
                  Оформить заказ
                </button>
              ) : (
                <a href="#cv2-checkout" className="cv2-btn cv2-btn--primary cv2-mobilebar__cta">
                  Оформить заказ
                </a>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
