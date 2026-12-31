import { useEffect, useState } from 'react'

import { Notice, SiteLink } from '../components/Form'
import { startOrderPayment } from '../lib/site-api'
import {
  describeSiteError,
  formatSiteRub,
  isUnauthorized,
  listSiteOrders,
  logoutCustomer,
  type Customer,
  type GarageVehicle,
  type SiteOrder,
} from '../lib/site-api'

function verificationView(customer: Customer): { label: string; tone: 'success' | 'warning' | 'neutral'; note: string } {
  if (customer.emailVerified === true) return { label: 'Email подтверждён', tone: 'success', note: 'Аккаунт активирован полностью.' }
  if (customer.emailVerified === false) return { label: 'Email не подтверждён', tone: 'warning', note: 'Проверьте почту и перейдите по ссылке из письма.' }
  return { label: 'Статус не сообщён сервером', tone: 'neutral', note: 'Мы не показываем вымышленный статус — уточните у поддержки, если письмо не пришло.' }
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  new: 'Принят',
  confirmed: 'Подтверждён',
  processing: 'В работе',
  ready: 'Готов к выдаче',
  completed: 'Выполнен',
  cancelled: 'Отменён',
}

function OrderPayButton({ orderId }: { orderId: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  return (
    <div className="order-card__pay">
      <button
        type="button"
        className="button button--primary"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          setError(null)
          startOrderPayment(orderId)
            .then(({ paymentUrl }) => window.location.assign(paymentUrl))
            .catch((cause: unknown) => {
              setError(describeSiteError(cause))
              setBusy(false)
            })
        }}
      >
        {busy ? 'Переходим к оплате…' : 'Оплатить онлайн'}
      </button>
      {error ? <p className="field__error" role="alert">{error}</p> : null}
    </div>
  )
}

export function AccountPage({
  customer,
  garage,
  onNavigate,
  onLoggedOut,
  onRemoveVehicle,
  onActivateVehicle,
}: {
  customer: Customer | null
  garage: readonly GarageVehicle[]
  onNavigate: (to: string) => void
  onLoggedOut: () => void
  onRemoveVehicle: (id: string) => Promise<void>
  onActivateVehicle: (id: string) => void
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [orders, setOrders] = useState<SiteOrder[]>([])
  const [ordersLoading, setOrdersLoading] = useState(false)
  const [ordersError, setOrdersError] = useState<string | null>(null)

  useEffect(() => {
    if (!customer) return
    let active = true
    setOrdersLoading(true)
    listSiteOrders()
      .then((value) => { if (active) setOrders(value) })
      .catch((err: unknown) => {
        if (!active) return
        if (isUnauthorized(err)) return
        setOrdersError(describeSiteError(err))
      })
      .finally(() => { if (active) setOrdersLoading(false) })
    return () => { active = false }
  }, [customer])

  if (!customer) {
    return (
      <section className="account account--empty" aria-labelledby="account-login-title">
        <h1 className="auth__title" id="account-login-title">Кабинет покупателя</h1>
        <p className="auth__lead">Войдите, чтобы увидеть данные аккаунта.</p>
        <div className="auth__actions">
          <SiteLink href="/login" onNavigate={onNavigate} className="button button--primary">Войти</SiteLink>
          <SiteLink href="/register" onNavigate={onNavigate} className="button button--secondary">Зарегистрироваться</SiteLink>
        </div>
      </section>
    )
  }

  const verification = verificationView(customer)

  function logout(): void {
    setPending(true)
    setError(null)
    logoutCustomer()
      .then(() => onLoggedOut())
      .catch((err: unknown) => setError(describeSiteError(err)))
      .finally(() => setPending(false))
  }

  async function removeVehicle(id: string): Promise<void> {
    setError(null)
    try {
      await onRemoveVehicle(id)
    } catch (err: unknown) {
      setError(describeSiteError(err))
    }
  }

  return (
    <section className="account" aria-labelledby="account-title">
      <div className="account__head">
        <p className="eyebrow"><span className="eyebrow__dot" aria-hidden="true" />Аккаунт покупателя</p>
        <h1 className="auth__title" id="account-title">Здравствуйте, {customer.firstName || 'покупатель'}</h1>
        <p className="auth__lead">Здесь ваши данные и заказы.</p>
      </div>

      {error ? <Notice tone="error">{error}</Notice> : null}

      <div className="account__grid">
        <article className="account__card" aria-labelledby="account-data-title">
          <h2 className="account__card-title" id="account-data-title">Данные аккаунта</h2>
          <dl className="account__dl">
            <div><dt>Имя</dt><dd>{[customer.firstName, customer.lastName].filter(Boolean).join(' ') || '—'}</dd></div>
            <div><dt>Email</dt><dd className="break-all">{customer.email}</dd></div>
            <div><dt>Телефон</dt><dd>{customer.phone || '—'}</dd></div>
          </dl>
          <p className={`account__status account__status--${verification.tone}`}>{verification.label}</p>
          <p className="account__note">{verification.note}</p>
        </article>

        <article className="account__card account__card--teaser" aria-labelledby="account-catalog-title">
          <h2 className="account__card-title" id="account-catalog-title">Каталог подбора</h2>
          <p className="account__note">Ищите запчасти по артикулу или названию детали.</p>
          <SiteLink href="/catalog" onNavigate={onNavigate} className="button button--primary">Открыть каталог</SiteLink>
        </article>
      </div>

      

      <section className="account-section" aria-labelledby="account-orders-title">
        <div className="account-section__head">
          <div>
            <h2 className="account-section__title" id="account-orders-title">Мои заказы</h2>
            <p className="muted-note">Заявки с сайта. Менеджер подтверждает наличие и оплату.</p>
          </div>
        </div>
        {ordersError ? <Notice tone="error">{ordersError}</Notice> : null}
        {ordersLoading ? <p className="catalog-state" role="status">Загружаем заказы…</p> : null}
        {!ordersLoading && orders.length === 0 ? (
          <p className="catalog-state">Заказов пока нет. <SiteLink href="/catalog" onNavigate={onNavigate}>Перейти в каталог</SiteLink>.</p>
        ) : null}
        {orders.length > 0 ? (
          <div className="orders-list">
            {orders.map((order) => (
              <article className="order-card" key={order.id}>
                <div className="order-card__head">
                  <div>
                    <h3 className="order-card__number">Заказ {order.number}</h3>
                    <p className="order-card__date">{new Date(order.createdAt).toLocaleString('ru-RU')}</p>
                  </div>
                  <span className={`pill pill--status-${order.status}`}>{STATUS_LABELS[order.status] ?? order.status}</span>
                </div>
                <ul className="order-card__items">
                  {order.items.map((item) => (
                    <li key={item.id}><span>{item.brand} · {item.article}</span><span>{item.quantity} × {formatSiteRub(item.priceKopecks)}</span></li>
                  ))}
                </ul>
                <div className="order-card__footer">
                  <span>{order.deliveryMethod === 'pickup' ? 'Самовывоз' : 'Доставка'}</span>
                  <strong>{formatSiteRub(order.totalKopecks)}</strong>
                </div>
                {order.status === 'new' || order.status === 'confirmed' ? (
                  <OrderPayButton orderId={order.id} />
                ) : null}
              </article>
            ))}
          </div>
        ) : null}
      </section>

      <div className="account__actions">
        <SiteLink href="/" onNavigate={onNavigate} className="button button--secondary">На главную</SiteLink>
        <button type="button" className="button button--secondary" onClick={logout} disabled={pending}>
          {pending ? 'Выходим…' : 'Выйти'}
        </button>
      </div>
    </section>
  )
}
