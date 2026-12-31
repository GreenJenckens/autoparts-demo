import { Clock3 } from 'lucide-react'
import type { ReactNode } from 'react'

import { formatShellClock, useMinuteClock } from '../../components/shell-clock'
import { safeFormatRub } from '../../lib/money'

export type CartV2HeroState = 'loading' | 'error' | 'ready' | 'empty'

export interface CartV2HeroProps {
  /** Честное состояние сметы: загрузка, ошибка, пусто или есть позиции. */
  state: CartV2HeroState
  /** Серверные итоги `GET /cart`; при загрузке/ошибке не показываются. */
  itemCount?: number
  totalQty?: number
  retailTotalKopecks?: number
  /** Кнопки действий маршрута («В проценку», «Добавить вручную», очистка). */
  actions?: ReactNode
}

/**
 * Hero корзины v2: один H1 «Корзина», лид и чип с реальными итогами сметы.
 * Пустая/загружаемая/ошибочная смета не маскируется нулями — чип говорит,
 * что именно сейчас известно.
 */
export function CartV2Hero({
  state,
  itemCount = 0,
  totalQty = 0,
  retailTotalKopecks = 0,
  actions,
}: CartV2HeroProps) {
  const now = useMinuteClock()
  const clock = formatShellClock(now)

  const chipState = state === 'loading' ? 'pending' : state === 'error' ? 'error' : 'ready'
  const chipLabel =
    state === 'loading'
      ? 'загружаем смету…'
      : state === 'error'
        ? 'смета недоступна'
        : state === 'empty'
          ? 'корзина пуста'
          : `${itemCount} поз. · ${totalQty} шт. · ${safeFormatRub(retailTotalKopecks)}`

  return (
    <header className="cv2-hero">
      <div className="cv2-hero__main">
        <div className="cv2-hero__title-row">
          <h1 className="cv2-hero__title">Корзина</h1>
          <span className="cv2-hero__chip" data-state={chipState}>
            {chipLabel}
          </span>
          <span className="cv2-hero__day">
            <span className="cv2-hero__tick" aria-hidden="true" />
            Рабочий день
          </span>
        </div>
        <p className="cv2-hero__lead">
          Смета на заказ: позиции из проценки и ручного ввода, количества и итоги. Оформление создаёт заказ одной
          операцией — состав, цены и клиент сохранятся снимком.
        </p>
        <p className="cv2-hero__meta">
          <Clock3 aria-hidden="true" className="cv2-ico" />
          <time className="cv2-mono" dateTime={now.toISOString()}>
            {clock.time}, {clock.fullDate}
          </time>
          <span aria-hidden="true" className="cv2-hero__dot">
            ·
          </span>
          <span>местное время, {clock.timeZone}</span>
        </p>
      </div>
      {actions ? <div className="cv2-hero__actions">{actions}</div> : null}
    </header>
  )
}
