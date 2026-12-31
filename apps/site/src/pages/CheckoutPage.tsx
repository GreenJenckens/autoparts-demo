import { useEffect, useRef, useState } from 'react'

import { Field, Notice, SiteLink } from '../components/Form'
import {
  createSiteOrder,
  describeSiteError,
  formatSiteRub,
  getBonuses,
  isUnauthorized,
  SiteApiError,
  startOrderPayment,
  type Customer,
  type SiteOrder,
} from '../lib/site-api'
import { cartCheckoutIssue, cartLineKey, cartTotal, offerEta, type CartItem } from '../lib/cart'

function parseRubles(value: string): number | null {
  const normalized = value.trim().replace(/\s/g, '').replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null
  const [whole = '0', fraction = ''] = normalized.split('.')
  const kopecks = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return Number.isSafeInteger(kopecks) ? kopecks : null
}

export function CheckoutPage({
  customer,
  items,
  onNavigate,
  onUnauthorized,
  onOrderCreated,
}: {
  customer: Customer
  items: readonly CartItem[]
  onNavigate: (to: string) => void
  onUnauthorized: () => void
  onOrderCreated: () => void
}) {
  const [customerName, setCustomerName] = useState(`${customer.firstName} ${customer.lastName}`.trim())
  const [phone, setPhone] = useState(customer.phone)
  const [email, setEmail] = useState(customer.email)
  const [deliveryMethod, setDeliveryMethod] = useState<'pickup' | 'delivery'>('pickup')
  const [address, setAddress] = useState('')
  const [comment, setComment] = useState('')
  const submitting = useRef(false)
  const [pending, setPending] = useState(false)
  const [recoverOffers, setRecoverOffers] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [order, setOrder] = useState<SiteOrder | null>(null)
  useEffect(() => {
    getBonuses()
      .then((summary) => setBonusBalance(summary.balanceKopecks))
      .catch(() => undefined)
  }, [])
  const [paying, setPaying] = useState(false)
  const [payError, setPayError] = useState<string | null>(null)
  const [bonusBalance, setBonusBalance] = useState(0)
  const [bonusInput, setBonusInput] = useState('')

  const total = cartTotal(items)
  const parsedBonus = parseRubles(bonusInput)
  const bonusKopecks = Math.min(
    typeof parsedBonus === 'number' ? parsedBonus : 0,
    Math.floor((total * 30) / 100),
    bonusBalance,
  )

  function submit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    if (submitting.current) return
    if (items.length === 0) {
      setError('Корзина пуста')
      return
    }
    const issue = cartCheckoutIssue(items)
    if (issue) {
      setError(issue)
      return
    }
    if (customerName.trim().length === 0 || phone.trim().length < 5 || email.trim().length < 3) {
      setError('Заполните имя, телефон и email')
      return
    }
    if (deliveryMethod === 'delivery' && address.trim().length < 5) {
      setError('Укажите адрес доставки')
      return
    }
    submitting.current = true
    setPending(true)
    setError(null)
    setRecoverOffers(false)
    createSiteOrder({
      customerName: customerName.trim(),
      phone: phone.trim(),
      email: email.trim(),
      deliveryMethod,
      ...(deliveryMethod === 'delivery' ? { address: address.trim() } : {}),
      ...(comment.trim().length > 0 ? { comment: comment.trim() } : {}),
      ...(bonusKopecks > 0 ? { useBonusesKopecks: bonusKopecks } : {}),
      items: items.map((item) => ({
        brand: item.brand,
        article: item.article,
        name: item.name,
        quantity: item.quantity,
        expectedPriceKopecks: item.priceKopecks,
        expectedDeliveryDays: item.deliveryDays,
      })),
    })
      .then((created) => {
        setOrder(created)
        onOrderCreated()
      })
      .catch((err: unknown) => {
        if (isUnauthorized(err)) {
          onUnauthorized()
          return
        }
        if (err instanceof SiteApiError && err.status === 400 && err.code === 'VALIDATION_ERROR') {
          // An older server rejects the terms fields. Never retry without them.
          setRecoverOffers(true)
          setError(describeSiteError(err) + ' Проверьте данные. Если данные верны, обновите страницу и выберите предложение заново. Корзина сохранена.')
          return
        }
        if (err instanceof SiteApiError && err.status === 409) setRecoverOffers(true)
        setError(describeSiteError(err))
      })
      .finally(() => {
        submitting.current = false
        setPending(false)
      })
  }

  if (order) {
    return (
      <section className="checkout-page" aria-labelledby="checkout-success-title">
        <div className="checkout-success">
          <div className="checkout-success__mark" aria-hidden="true">✓</div>
          <p className="eyebrow"><span className="eyebrow__dot" aria-hidden="true" />Заказ принят</p>
          <h1 className="auth__title" id="checkout-success-title">Заказ {order.number}</h1>
          <p className="auth__lead">
            Сумма: <strong>{formatSiteRub(order.totalKopecks)}</strong>. Менеджер проверит наличие и свяжется с вами
            по телефону {order.phone}. Оплатить можно онлайн картой или при получении в магазине.
          </p>
          {payError ? <Notice tone="warning">{payError}</Notice> : null}
          <div className="checkout-success__items">
            {order.items.map((item) => (
              <div key={item.id} className="checkout-success__item">
                <span>{item.brand} · {item.article} · {offerEta(item.deliveryDays)}</span>
                <span>{item.quantity} × {formatSiteRub(item.priceKopecks)}</span>
              </div>
            ))}
          </div>
          <div className="auth__actions">
            <button
              type="button"
              className="button button--primary"
              disabled={paying}
              onClick={() => {
                setPaying(true)
                setPayError(null)
                startOrderPayment(order.id)
                  .then(({ paymentUrl }) => window.location.assign(paymentUrl))
                  .catch((error: unknown) => {
                    setPayError(describeSiteError(error))
                    setPaying(false)
                  })
              }}
            >
              {paying ? 'Переходим к оплате…' : 'Оплатить онлайн'}
            </button>
            <SiteLink href="/account" onNavigate={onNavigate} className="button button--secondary">Мои заказы</SiteLink>
            <SiteLink href="/catalog" onNavigate={onNavigate} className="button button--secondary">В каталог</SiteLink>
          </div>
        </div>
      </section>
    )
  }

  if (items.length === 0) {
    return (
      <section className="checkout-page">
        <h1 className="auth__title">Оформление заказа</h1>
        <Notice tone="info">Корзина пуста. Добавьте детали в каталоге.</Notice>
        <SiteLink href="/catalog" onNavigate={onNavigate} className="button button--primary">В каталог</SiteLink>
      </section>
    )
  }

  return (
    <section className="checkout-page" aria-labelledby="checkout-title">
      <nav className="breadcrumbs" aria-label="Хлебные крошки">
        <SiteLink href="/" onNavigate={onNavigate}>Главная</SiteLink>
        <span aria-hidden="true">/</span>
        <SiteLink href="/cart" onNavigate={onNavigate}>Корзина</SiteLink>
        <span aria-hidden="true">/</span>
        <span>Оформление</span>
      </nav>
      <div className="checkout-page__head">
        <p className="eyebrow"><span className="eyebrow__dot" aria-hidden="true" />Оформление</p>
        <h1 className="auth__title" id="checkout-title">Куда и как доставить</h1>
        <p className="auth__lead">Проверим наличие по актуальным предложениям и перезвоним для подтверждения.</p>
      </div>

      {error ? <Notice tone="error">{error}</Notice> : null}
      {recoverOffers ? <SiteLink href="/catalog" onNavigate={onNavigate} className="button button--secondary">Проверить предложения</SiteLink> : null}

      <div className="checkout-layout">
        <form className="checkout-form" onSubmit={submit} noValidate>
          <div className="checkout-form__grid">
            <Field label="Имя и фамилия" id="checkout-name" required>
              <input id="checkout-name" className="input" value={customerName} onChange={(event) => setCustomerName(event.target.value)} autoComplete="name" />
            </Field>
            <Field label="Телефон" id="checkout-phone" required>
              <input id="checkout-phone" className="input" value={phone} onChange={(event) => setPhone(event.target.value)} autoComplete="tel" />
            </Field>
            <Field label="Email" id="checkout-email" required>
              <input id="checkout-email" className="input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" />
            </Field>
          </div>

          <fieldset className="checkout-delivery">
            <legend className="field__label">Способ получения</legend>
            <label className="radio-card">
              <input type="radio" name="delivery" checked={deliveryMethod === 'pickup'} onChange={() => setDeliveryMethod('pickup')} />
              <span><strong>Самовывоз</strong><small>Примероград · Демо-магазин · бесплатно</small></span>
            </label>
            <label className="radio-card">
              <input type="radio" name="delivery" checked={deliveryMethod === 'delivery'} onChange={() => setDeliveryMethod('delivery')} />
              <span><strong>Доставка по Примероград</strong><small>Стоимость и срок подтвердит менеджер</small></span>
            </label>
          </fieldset>

          {deliveryMethod === 'delivery' ? (
            <Field label="Адрес доставки" id="checkout-address" required>
              <input id="checkout-address" className="input" value={address} onChange={(event) => setAddress(event.target.value)} autoComplete="street-address" />
            </Field>
          ) : null}

          {bonusBalance > 0 ? (
            <Field
              label="Запросить списание бонусов, ₽"
              id="checkout-bonuses"
              hint={`Доступно ${formatSiteRub(bonusBalance)} · не более 30% суммы заказа; списание пока не подтверждено`}
            >
              <input
                id="checkout-bonuses"
                className="input"
                inputMode="decimal"
                value={bonusInput}
                onChange={(event) => setBonusInput(event.target.value)}
                placeholder="0"
              />
            </Field>
          ) : null}

          <Field label="Комментарий" id="checkout-comment" hint="Например, как удобнее связаться или уточнение по детали">
            <textarea id="checkout-comment" className="input input--textarea" value={comment} onChange={(event) => setComment(event.target.value)} rows={3} />
          </Field>

          <button type="submit" className="button button--primary form__submit" disabled={pending}>
            {pending ? 'Оформляем…' : `Оформить заказ · ориентир ${formatSiteRub(total - bonusKopecks)}`}
          </button>
          <p className="muted-note">Условия предложения проверим при отправке. Итоговую сумму покажем в принятом заказе.</p>
        </form>

        <aside className="checkout-summary" aria-label="Состав заказа">
          <h2 className="cart-summary__title">Состав заказа</h2>
          <ul className="checkout-summary__list">
            {items.map((item) => (
              <li key={cartLineKey(item)}>
                <span>{item.brand} · {item.article} · {offerEta(item.deliveryDays)}</span>
                <span>{item.quantity} × {formatSiteRub(item.priceKopecks)}</span>
              </li>
            ))}
          </ul>
          <p className="checkout-summary__total">{formatSiteRub(total)}</p>
          <p className="muted-note">Цены розничные. Доступные способы оплаты будут показаны после оформления.</p>
        </aside>
      </div>
    </section>
  )
}
