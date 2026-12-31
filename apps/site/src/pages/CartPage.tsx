import { Notice, SiteLink } from '../components/Form'
import { formatSiteRub } from '../lib/site-api'
import { cartCheckoutIssue, cartLineKey, cartQuantityLimit, offerEta, cartTotal, type CartItem, type RemovedCartLine } from '../lib/cart'

export function CartPage({
  items,
  onQuantity,
  onRemove,
  onRestore,
  removed,
  onNavigate,
}: {
  items: readonly CartItem[]
  onQuantity: (key: string, quantity: number) => void
  removed: RemovedCartLine | null
  onRestore: () => void
  onRemove: (key: string) => void
  onNavigate: (to: string) => void
}) {
  const total = cartTotal(items)
  const issue = cartCheckoutIssue(items)

  return (
    <section className="cart-page" aria-labelledby="cart-title">
      <nav className="breadcrumbs" aria-label="Хлебные крошки">
        <SiteLink href="/" onNavigate={onNavigate}>Главная</SiteLink>
        <span aria-hidden="true">/</span>
        <span>Корзина</span>
      </nav>

      <div className="cart-page__head">
        <h1 className="auth__title" id="cart-title">Корзина</h1>
        <p className="auth__lead">Проверьте состав и количество. При оформлении проверим именно выбранную цену, срок и остаток.</p>
        {issue && <Notice tone="warning">{issue}</Notice>}
      </div>

      {removed && <div className="cart-undo">
        <p role="status">Удалено: {removed.item.name} · {removed.item.quantity} шт.</p>
        <button type="button" onClick={onRestore}>Восстановить</button>
      </div>}

      {items.length === 0 ? (
        <div className="cart-empty">
          <div className="cart-empty__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" focusable="false">
              <path d="M3 4h2l2.2 10.4a2 2 0 0 0 2 1.6h7.4a2 2 0 0 0 1.9-1.4L21 8H6" />
              <circle cx="9.4" cy="19.6" r="1.1" />
              <circle cx="17.2" cy="19.6" r="1.1" />
            </svg>
          </div>
          <h2 className="cart-empty__title">Пока пусто</h2>
          <p className="cart-empty__text">Найдите деталь по точному артикулу и добавьте её в корзину.</p>
          <div className="auth__actions">
            <SiteLink href="/catalog" onNavigate={onNavigate} className="button button--primary">В каталог</SiteLink>
            <SiteLink href="/vehicle" onNavigate={onNavigate} className="button button--secondary">ИИ-подбор по VIN или фото СТС</SiteLink>
                       </div>
        </div>
      ) : (
        <div className="cart-layout">
          <div className="cart-list" aria-label="Товары в корзине">
            {items.map((item) => (
              <article className="cart-item" key={cartLineKey(item)}>
                <div className="cart-item__main">
                  <span className="cart-item__brand">{item.brand}</span>
                  <span className="cart-item__article">{item.article}</span>
                  <span className="cart-item__name">{item.name}</span>
                  <span className="cart-item__delivery">{offerEta(item.deliveryDays)}</span>
                  <span className="cart-item__stock">{item.availableQuantity === undefined ? 'Остаток проверим при оформлении' : `Остаток предложения: ${item.availableQuantity} шт.`}</span>
                </div>
                <div className="cart-item__qty" aria-label={`Количество ${item.brand} ${item.article}`}>
                  <button type="button" className="qty-button" disabled={item.quantity <= 1} onClick={() => onQuantity(cartLineKey(item), item.quantity - 1)} aria-label="Уменьшить количество">−</button>
                  <span className="qty-value">{item.quantity}</span>
                  <button type="button" className="qty-button" disabled={item.quantity >= cartQuantityLimit(item)} onClick={() => onQuantity(cartLineKey(item), item.quantity + 1)} aria-label="Увеличить количество">+</button>
                </div>
                <div className="cart-item__price">
                  <strong>{formatSiteRub(item.priceKopecks * item.quantity)}</strong>
                  <span>{formatSiteRub(item.priceKopecks)} / шт.</span>
                </div>
                <button type="button" className="cart-item__remove" onClick={() => onRemove(cartLineKey(item))} aria-label={`Удалить ${item.brand} ${item.article}`}>Удалить</button>
              </article>
            ))}
          </div>

          <aside className="cart-summary" aria-label="Итого">
            <h2 className="cart-summary__title">Итого</h2>
            <dl className="cart-summary__dl">
              <div><dt>Товаров</dt><dd>{items.reduce((sum, item) => sum + item.quantity, 0)}</dd></div>
              <div><dt>За товары</dt><dd>{formatSiteRub(total)}</dd></div>
            </dl>
            <p className="cart-summary__note">Самовывоз бесплатный. При доставке стоимость перевозки в сумму товаров не входит.</p>
            <p className="cart-summary__ai">
              <SiteLink href="/vehicle" onNavigate={onNavigate}>Не знаете артикул? ИИ-подбор по VIN или фото СТС</SiteLink>
            </p>
            {!issue && (
              <SiteLink href="/checkout" onNavigate={onNavigate} className="button button--primary cart-summary__checkout">Оформить заказ</SiteLink>
            )}
            <SiteLink href="/catalog" onNavigate={onNavigate} className="button button--secondary">Продолжить покупки</SiteLink>
          </aside>
        </div>
      )}
    </section>
  )
}
