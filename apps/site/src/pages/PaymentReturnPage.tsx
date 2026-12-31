import { useEffect, useState } from 'react'

import { SiteLink } from '../components/Form'
import { getOrderPayment, describeSiteError } from '../lib/site-api'

export interface PaymentReturnPageProps {
  orderId: string | null
  failed?: boolean
  onNavigate: (to: string) => void
}

type State = 'checking' | 'paid' | 'pending' | 'failed'

/** Возврат с платёжной формы: подтверждаем статус у банка, не доверяя только редиректу. */
export function PaymentReturnPage({ orderId, failed = false, onNavigate }: PaymentReturnPageProps) {
  const [state, setState] = useState<State>(failed ? 'failed' : 'checking')
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (orderId === null || failed) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    async function check(): Promise<void> {
      try {
        const result = await getOrderPayment(orderId as string)
        if (cancelled) return
        if (result.paid) {
          setState('paid')
          return
        }
        if (result.status === 'failed') {
          setState('failed')
          return
        }
        setState('pending')
        if (attempt < 5) {
          timer = setTimeout(() => setAttempt((value) => value + 1), 2000)
        }
      } catch (cause) {
        if (!cancelled) setError(describeSiteError(cause))
      }
    }

    void check()
    return () => {
      cancelled = true
      if (timer !== null) clearTimeout(timer)
    }
  }, [orderId, failed, attempt])

  const title = state === 'paid'
    ? 'Оплата прошла'
    : state === 'failed'
      ? 'Оплата не завершена'
      : state === 'pending'
        ? 'Проверяем оплату'
        : 'Проверяем статус платежа'

  return (
    <section className="checkout-page" aria-labelledby="payment-return-title">
      <div className="checkout-success">
        <div className="checkout-success__mark" aria-hidden="true">{state === 'paid' ? '✓' : '…'}</div>
        <p className="eyebrow"><span className="eyebrow__dot" aria-hidden="true" />Оплата</p>
        <h1 className="auth__title" id="payment-return-title">{title}</h1>
        {state === 'paid' ? (
          <p className="auth__lead">Платёж подтверждён банком. Заказ принят — позвоним для подтверждения наличия.</p>
        ) : state === 'failed' ? (
          <p className="auth__lead">Платёж не прошёл или отменён. Можно оплатить при получении в магазине или попробовать снова из «Моих заказов».</p>
        ) : (
          <p className="auth__lead">Банк ещё подтверждает платёж. Обновите страницу через минуту — статус сохранится в заказе.</p>
        )}
        {error ? <p className="field__error" role="alert">{error}</p> : null}
        <div className="auth__actions">
          <SiteLink href="/account" onNavigate={onNavigate} className="button button--primary">Мои заказы</SiteLink>
          <SiteLink href="/catalog" onNavigate={onNavigate} className="button button--secondary">В каталог</SiteLink>
        </div>
      </div>
    </section>
  )
}
