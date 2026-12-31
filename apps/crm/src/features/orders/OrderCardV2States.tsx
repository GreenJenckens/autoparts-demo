import { ArrowLeft, CircleAlert, Loader2, RefreshCw } from 'lucide-react'

/** Честная загрузка карточки заказа v2: без выдуманных сумм и статусов. */
export function OrderCardV2Loading({ onBack }: { onBack: () => void }) {
  return (
    <div className="oc2" data-screen="order-card" data-state="loading" aria-busy="true">
      <header className="oc2-hero">
        <div className="oc2-hero__main">
          <button type="button" className="oc2-back" onClick={onBack}>
            <ArrowLeft aria-hidden="true" />
            К заказам
          </button>
        </div>
      </header>

      <section className="oc2-sheet oc2-state oc2-state--loading" role="status" aria-live="polite">
        <span className="oc2-state__icon" aria-hidden="true">
          <Loader2 className="oc2-spin" />
        </span>
        <div className="oc2-state__body">
          <h1 className="oc2-state__title">Загружаем заказ…</h1>
          <p className="oc2-state__text">Позиции, история и доступные действия придут с сервера.</p>
          <div className="oc2-skeleton" aria-hidden="true">
            <span className="oc2-skeleton__bar oc2-skeleton__bar--title" />
            <span className="oc2-skeleton__bar" />
            <span className="oc2-skeleton__bar oc2-skeleton__bar--short" />
            <span className="oc2-skeleton__bar" />
          </div>
        </div>
      </section>
    </div>
  )
}

export interface OrderCardV2ErrorProps {
  description: string
  onRetry: () => void
  onBack: () => void
}

/** Ошибка/404/нет доступа к заказу: причина текстом, повтор и возврат к реестру. */
export function OrderCardV2Error({ description, onRetry, onBack }: OrderCardV2ErrorProps) {
  return (
    <div className="oc2" data-screen="order-card" data-state="error">
      <header className="oc2-hero">
        <div className="oc2-hero__main">
          <button type="button" className="oc2-back" onClick={onBack}>
            <ArrowLeft aria-hidden="true" />
            К заказам
          </button>
        </div>
      </header>

      <section className="oc2-state oc2-state--error" role="alert">
        <span className="oc2-state__icon" aria-hidden="true">
          <CircleAlert />
        </span>
        <div className="oc2-state__body">
          <h1 className="oc2-state__title">Не удалось открыть заказ</h1>
          <p className="oc2-state__text">{description}</p>
          <div className="oc2-state__actions">
            <button type="button" className="oc2-btn oc2-btn--secondary oc2-btn--sm" onClick={onRetry}>
              <RefreshCw aria-hidden="true" />
              Повторить
            </button>
            <button type="button" className="oc2-btn oc2-btn--ghost oc2-btn--sm" onClick={onBack}>
              <ArrowLeft aria-hidden="true" />
              К заказам
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
