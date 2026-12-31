import { safeFormatRub } from '../../lib/money'
import type { OrdersV2Summary } from './OrdersV2Model'

/**
 * Тёмное табло v2. Все значения — честные счётчики по загруженной выборке:
 * «В работе» = подтверждён / заказан у поставщика / принят / готов к выдаче.
 * Это не итоги по всей базе и не бухгалтерские «оплачено / долг».
 */
export function OrdersV2Board({ summary }: { summary: OrdersV2Summary | null }) {
  const money =
    summary === null || summary.retailTotalKopecks === null ? '—' : safeFormatRub(summary.retailTotalKopecks)

  return (
    <section className="ov-board-wrap" aria-busy={summary === null || undefined} aria-label="Счётчики по загруженной выборке заказов">
      <dl className="ov-board">
        <div className="ov-board__cell ov-board__cell--signal">
          <dt className="ov-board__label">В работе</dt>
          <dd className="ov-board__value">{summary?.inProgress ?? '—'}</dd>
          <dd className="ov-board__note">подтверждён · закупка · приёмка · готов</dd>
        </div>
        <div className="ov-board__cell ov-board__cell--ok">
          <dt className="ov-board__label">Выдано</dt>
          <dd className="ov-board__value">{summary?.issued ?? '—'}</dd>
          <dd className="ov-board__note">заказ завершён выдачей</dd>
        </div>
        <div className="ov-board__cell">
          <dt className="ov-board__label">Черновики</dt>
          <dd className="ov-board__value">{summary?.draft ?? '—'}</dd>
          <dd className="ov-board__note">ещё не подтверждены</dd>
        </div>
        <div className="ov-board__cell ov-board__cell--muted">
          <dt className="ov-board__label">Отменено</dt>
          <dd className="ov-board__value">{summary?.cancelled ?? '—'}</dd>
          <dd className="ov-board__note">не входят в сумму выборки</dd>
        </div>
        <div className="ov-board__cell ov-board__cell--money">
          <dt className="ov-board__label">Розница выборки</dt>
          <dd className="ov-board__value ov-board__value--money">{money}</dd>
          <dd className="ov-board__note">сумма загруженных, кроме отменённых</dd>
        </div>
      </dl>
    </section>
  )
}
