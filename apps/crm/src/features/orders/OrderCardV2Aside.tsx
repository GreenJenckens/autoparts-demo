import { Loader2, PackageCheck, Send } from 'lucide-react'

import { formatShortDateTime } from '../../lib/format'
import { safeFormatRub } from '../../lib/money'
import { RECEIPT_STATUS_META, SUPPLIER_ORDER_STATUS_META, availableSupplierOrderActions } from '../../lib/order-model'
import type {
  IssueDto,
  OrderDetailDto,
  OrderHistoryEntryDto,
  OrderReceiptDto,
  ReturnDto,
  SupplierOrderDto,
} from '../../lib/orders-api'
import type { Role } from '../../lib/rbac'
import { HistoryTimeline } from './status'
import { chipToneClass } from './OrderCardV2Model'

// ── Закупки у поставщиков ───────────────────────────────────────────────────

export interface SupplierOrdersV2Props {
  supplierOrders: readonly SupplierOrderDto[]
  role: Role
  sending: boolean
  onSend: (supplierOrder: SupplierOrderDto) => void
  onMarkSent: (supplierOrder: SupplierOrderDto) => void
}

/** Закупки у поставщиков v2: статусы, причины ошибок и ручная отметка отправки. */
export function SupplierOrdersV2({ supplierOrders, role, sending, onSend, onMarkSent }: SupplierOrdersV2Props) {
  return (
    <section className="oc2-sheet oc2-supply" aria-labelledby="oc2-supply-title">
      <div className="oc2-sheet__head">
        <h2 className="oc2-sheet__title" id="oc2-supply-title">
          Закупки у поставщиков
        </h2>
        <span className="oc2-sheet__meta">{supplierOrders.length} док.</span>
      </div>
      <p className="oc2-sheet__lead">
        Если у поставщика нет автоматической отправки, отметьте отправку вручную — факт сохранится отдельно.
      </p>

      {supplierOrders.length === 0 ? (
        <p className="oc2-emptyline">Закупки ещё не созданы.</p>
      ) : (
        <ul className="oc2-sup-list" aria-label="Закупки заказа">
          {supplierOrders.map((supplierOrder) => {
            const meta = SUPPLIER_ORDER_STATUS_META[supplierOrder.status]
            const supplierActions = availableSupplierOrderActions(supplierOrder, role)
            return (
              <li key={supplierOrder.id} className="oc2-sup">
                <div className="oc2-sup__head">
                  <div className="oc2-sup__ident">
                    <span className="oc2-sup__supplier oc2-mono">{supplierOrder.supplierId}</span>
                    <span className={`oc2-chip ${chipToneClass(meta.tone)}`}>{meta.label}</span>
                  </div>
                  {supplierActions.length > 0 ? (
                    <div className="oc2-sup__actions">
                      {supplierActions.includes('send') ? (
                        <button
                          type="button"
                          className="oc2-btn oc2-btn--secondary oc2-btn--sm"
                          onClick={() => onSend(supplierOrder)}
                          disabled={sending}
                          aria-busy={sending || undefined}
                        >
                          {sending ? (
                            <Loader2 aria-hidden="true" className="oc2-spin" />
                          ) : (
                            <Send aria-hidden="true" />
                          )}
                          {supplierOrder.supplierId === 'megaros' ? 'Проверить условия' : 'Отправить'}
                          {sending ? <span className="oc2-sr-only">Отправляем</span> : null}
                        </button>
                      ) : null}
                      {supplierActions.includes('mark_sent') ? (
                        <button
                          type="button"
                          className="oc2-btn oc2-btn--ghost oc2-btn--sm"
                          onClick={() => onMarkSent(supplierOrder)}
                        >
                          Отметить вручную
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {supplierOrder.externalOrderId ? (
                  <p className="oc2-sup__line">
                    Заказ поставщика: <span className="oc2-mono">{supplierOrder.externalOrderId}</span>
                  </p>
                ) : null}
                {supplierOrder.sendMethod ? (
                  <p className="oc2-sup__line">Способ отправки: {supplierOrder.sendMethod}</p>
                ) : null}
                {supplierOrder.errorMessage ? (
                  <p className="oc2-sup__error" role="note">
                    {supplierOrder.errorMessage}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

// ── Приёмка ─────────────────────────────────────────────────────────────────

export interface ReceiptV2Props {
  receipt: OrderReceiptDto | null
  /** Действие «receive» доступно роли и статусу (до оплаты). */
  canReceive: boolean
  busy: boolean
  onReceive: () => void
}

/** Приёмка v2: статус, принято/ожидается из строк приёмки, кнопка «Принять на склад». */
export function ReceiptV2({ receipt, canReceive, busy, onReceive }: ReceiptV2Props) {
  const meta = receipt ? RECEIPT_STATUS_META[receipt.status] : null
  const received = receipt ? receipt.items.reduce((sum, item) => sum + item.qtyReceived, 0) : 0
  const expected = receipt ? receipt.items.reduce((sum, item) => sum + item.qtyExpected, 0) : 0

  return (
    <section className="oc2-sheet oc2-receipt" aria-labelledby="oc2-receipt-title">
      <div className="oc2-sheet__head">
        <h2 className="oc2-sheet__title" id="oc2-receipt-title">
          Приёмка
        </h2>
        {meta ? <span className={`oc2-chip ${chipToneClass(meta.tone)}`}>{meta.label}</span> : <span className="oc2-sheet__meta">не оформлена</span>}
      </div>

      {!receipt ? (
        <p className="oc2-emptyline">Приёмка появится здесь после оформления заказа.</p>
      ) : (
        <div className="oc2-receipt__body">
          <p className="oc2-receipt__sum">
            Принято <strong>{received}</strong> из <strong>{expected}</strong> шт.
          </p>
          <p className="oc2-receipt__note">Позиции: {receipt.items.length}. Частичная приёмка допустима.</p>
          {canReceive ? (
            <button type="button" className="oc2-btn oc2-btn--secondary oc2-btn--sm" onClick={onReceive} disabled={busy}>
              <PackageCheck aria-hidden="true" />
              Принять на склад
            </button>
          ) : null}
        </div>
      )}
    </section>
  )
}

// ── Выдачи и возвраты ───────────────────────────────────────────────────────

export interface IssuesReturnsV2Props {
  issues: readonly IssueDto[]
  returns: readonly ReturnDto[]
}

/** Выдачи и возвраты v2: только реальные записи заказа. */
export function IssuesReturnsV2({ issues, returns }: IssuesReturnsV2Props) {
  return (
    <section className="oc2-sheet oc2-moves" aria-labelledby="oc2-moves-title">
      <div className="oc2-sheet__head">
        <h2 className="oc2-sheet__title" id="oc2-moves-title">
          Выдачи и возвраты
        </h2>
        <span className="oc2-sheet__meta">
          выдач: {issues.length} · возвратов: {returns.length}
        </span>
      </div>

      {issues.length > 0 ? (
        <div className="oc2-moves__group">
          <h3 className="oc2-subtitle">Выдачи</h3>
          <ul className="oc2-moves__list" aria-label="Выдачи по заказу">
            {issues.map((issue) => (
              <li key={issue.id} className="oc2-moves__row">
                <span className="oc2-moves__num oc2-mono">№ {issue.number}</span>
                <span className="oc2-moves__meta">{formatShortDateTime(issue.createdAt) ?? ''}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {returns.length > 0 ? (
        <div className="oc2-moves__group">
          <h3 className="oc2-subtitle">Возвраты</h3>
          <ul className="oc2-moves__list" aria-label="Возвраты заказа">
            {returns.map((entry) => (
              <li key={entry.id} className="oc2-moves__row">
                <span className="oc2-moves__num">
                  № {entry.number}
                  {entry.reason ? <span className="oc2-moves__reason"> · {entry.reason}</span> : null}
                </span>
                {entry.amountKopecks !== undefined ? (
                  <span className="oc2-moves__amount oc2-mono">{safeFormatRub(entry.amountKopecks)}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

// ── Клиент ──────────────────────────────────────────────────────────────────

/** Клиент v2: имя, телефон, email, заметка и версия карточки — только реальные поля. */
export function ClientV2({ order }: { order: OrderDetailDto }) {
  const client = order.client
  return (
    <section className="oc2-sheet oc2-client" aria-labelledby="oc2-client-title">
      <div className="oc2-sheet__head">
        <h2 className="oc2-sheet__title" id="oc2-client-title">
          Клиент
        </h2>
        {client ? <span className="oc2-sheet__meta">карточка клиента</span> : <span className="oc2-sheet__meta">без карточки</span>}
      </div>

      <p className="oc2-client__name">{order.clientName || 'не указан'}</p>

      <dl className="oc2-kv">
        {order.clientPhone ? (
          <>
            <dt>Телефон</dt>
            <dd className="oc2-mono">{order.clientPhone}</dd>
          </>
        ) : null}
        {order.clientEmail ? (
          <>
            <dt>Email</dt>
            <dd>{order.clientEmail}</dd>
          </>
        ) : null}
        {client?.note ? (
          <>
            <dt>Заметка</dt>
            <dd>{client.note}</dd>
          </>
        ) : null}
        {client ? (
          <>
            <dt>Карточка</dt>
            <dd>
              версия <span className="oc2-mono">{client.version}</span>
            </dd>
          </>
        ) : null}
      </dl>
    </section>
  )
}

// ── История ─────────────────────────────────────────────────────────────────

/** История v2: реальные переходы (автор, время, основание) через HistoryTimeline. */
export function HistoryV2({ history }: { history: readonly OrderHistoryEntryDto[] }) {
  return (
    <section className="oc2-sheet oc2-history" aria-labelledby="oc2-history-title">
      <div className="oc2-sheet__head">
        <h2 className="oc2-sheet__title" id="oc2-history-title">
          История
        </h2>
        <span className="oc2-sheet__meta">кто / когда / основание</span>
      </div>
      <p className="oc2-sheet__lead">Автор, время и основание каждого перехода.</p>
      <HistoryTimeline history={history} />
    </section>
  )
}
