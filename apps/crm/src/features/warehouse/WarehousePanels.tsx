import { Link } from '@tanstack/react-router'
import { Boxes, CircleAlert, History, Inbox, LoaderCircle, PackageCheck } from 'lucide-react'

import { formatShortDateTime } from '../../lib/format'
import { describeOrderError } from '../../lib/orders-api'
import type { Role } from '../../lib/rbac'
import { ReceiveDialog } from '../orders/OrderDialogs'
import {
  useLotsQuery,
  useMovementsQuery,
  useReceiptQuery,
  useReceiptsQuery,
  useReceiveReceiptMutation,
} from '../orders/queries'
import { WarehouseV2Chip, WarehouseV2Skeleton, WarehouseV2State } from './WarehouseV2Layout'
import {
  formatSignedQty,
  getOpenReceipts,
  movementKindLabel,
  movementTone,
  pluralRu,
  receiptProgressPercent,
  receiptStatusLabel,
  receiptTone,
  shortId,
} from './WarehouseV2Model'

// ── Приёмка ─────────────────────────────────────────────────────────────────

export interface ReceiptsQueueProps {
  role: Role
  selectedId: string | null
  dialogError: string | null
  onSelect: (receiptId: string | null) => void
  onDialogError: (message: string | null) => void
}

/**
 * Очередь приёмки v2 с частичной приёмкой (та же форма и мутация, что в карточке заказа).
 * Выбор приёмки поднят в маршрут: hero-кнопка «Принять № …» открывает ту же самую приёмку.
 */
export function ReceiptsQueue({ role, selectedId, dialogError, onSelect, onDialogError }: ReceiptsQueueProps) {
  void role
  const receiptsQuery = useReceiptsQuery()
  const receiveMutation = useReceiveReceiptMutation()
  const receiptQuery = useReceiptQuery(selectedId ?? undefined, selectedId !== null)

  const receipts = receiptsQuery.data ?? []
  const openReceipts = getOpenReceipts(receipts)
  const selectedSummary = selectedId === null ? null : (openReceipts.find((item) => item.id === selectedId) ?? null)
  const detailError =
    selectedId !== null && receiptQuery.isError && receiptQuery.data === undefined ? receiptQuery.error : null
  const detailOrderNumber = selectedSummary?.orderNumber ?? receiptQuery.data?.orderNumber ?? null

  function closeDialog(): void {
    onSelect(null)
    onDialogError(null)
  }

  const countLabel = receiptsQuery.isPending || receiptsQuery.isError ? '—' : `${openReceipts.length} в очереди`

  return (
    <section className="wh2-section" aria-labelledby="wh2-queue-title">
      <header className="wh2-section__head">
        <div className="wh2-section__heading">
          <h3 className="wh2-section__title" id="wh2-queue-title">
            Очередь приёмки
          </h3>
          <p className="wh2-section__lead">
            Транзитная модель: товар принимается в партии и резервируется под заказ. Частичная приёмка допустима:
            укажите фактически полученное количество по каждой позиции.
          </p>
        </div>
        <span className="wh2-count" aria-live="polite">
          {countLabel}
        </span>
      </header>

      {detailError ? (
        <WarehouseV2State
          kind="error"
          icon={<CircleAlert />}
          title={
            detailOrderNumber !== null
              ? `Не удалось открыть приёмку № ${detailOrderNumber}`
              : 'Не удалось открыть приёмку'
          }
          description={describeOrderError(detailError)}
          actions={
            <>
              <button
                type="button"
                className="wh2-btn wh2-btn--secondary wh2-btn--sm"
                onClick={() => void receiptQuery.refetch()}
                disabled={receiptQuery.isFetching}
                aria-busy={receiptQuery.isFetching || undefined}
              >
                Повторить
              </button>
              <button type="button" className="wh2-btn wh2-btn--ghost wh2-btn--sm" onClick={closeDialog}>
                Снять выбор
              </button>
            </>
          }
        />
      ) : null}

      {receiptsQuery.isPending ? (
        <WarehouseV2Skeleton label="Загружаем очередь приёмки…" rows={2} />
      ) : receiptsQuery.isError ? (
        <WarehouseV2State
          kind="error"
          icon={<CircleAlert />}
          title="Не удалось загрузить приёмки"
          description={describeOrderError(receiptsQuery.error)}
          actions={
            <button
              type="button"
              className="wh2-btn wh2-btn--secondary wh2-btn--sm"
              onClick={() => void receiptsQuery.refetch()}
            >
              Повторить
            </button>
          }
        />
      ) : openReceipts.length === 0 ? (
        <WarehouseV2State
          kind="empty"
          icon={<Inbox />}
          title="Очередь приёмки пуста"
          description="Приёмка создаётся при оформлении заказа и появится здесь, когда заказ будет заказан у поставщика."
          actions={
            <Link to="/orders" className="wh2-btn wh2-btn--secondary wh2-btn--sm">
              Перейти к заказам
            </Link>
          }
        />
      ) : (
        <ul role="list" aria-label="Очередь приёмки" className="wh2-queue">
          {openReceipts.map((receipt) => {
            const expected = Math.max(0, receipt.qtyExpected)
            const received = Math.max(0, receipt.qtyReceived)
            const remaining = Math.max(0, expected - received)
            const percent = receiptProgressPercent(receipt)
            const loading = selectedId === receipt.id && receiptQuery.isFetching
            const created = formatShortDateTime(receipt.createdAt)
            return (
              <li key={receipt.id}>
                <article className="wh2-qcard" data-status={receipt.status}>
                  <div className="wh2-qcard__icon" aria-hidden="true">
                    <PackageCheck className="wh2-ico" />
                  </div>
                  <div className="wh2-qcard__body">
                    <div className="wh2-qcard__head">
                      <h4 className="wh2-qcard__title">№ {receipt.orderNumber}</h4>
                      <WarehouseV2Chip tone={receiptTone(receipt.status)}>
                        {receiptStatusLabel(receipt.status)}
                      </WarehouseV2Chip>
                      <span className="wh2-qcard__client">{receipt.clientName || 'Клиент не указан'}</span>
                    </div>
                    <p className="wh2-qcard__meta">
                      <span>
                        {pluralRu(receipt.itemCount, 'позиция', 'позиции', 'позиций')}: {receipt.itemCount}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{created ? `создано ${created}` : 'дата создания не указана'}</span>
                    </p>
                    <div className="wh2-qcard__progress">
                      <div
                        className="wh2-meter"
                        role="progressbar"
                        aria-label={`Принято по приёмке № ${receipt.orderNumber}`}
                        aria-valuemin={0}
                        aria-valuemax={expected}
                        aria-valuenow={Math.min(received, expected)}
                        aria-valuetext={`Принято ${received} из ${expected} шт.`}
                      >
                        <span className="wh2-meter__fill" style={{ width: `${percent}%` }} />
                      </div>
                      <span className="wh2-qcard__qty">
                        принято <strong>{received}</strong> из <strong>{expected}</strong> шт.
                      </span>
                    </div>
                  </div>
                  <div className="wh2-qcard__side">
                    <span className="wh2-qcard__remain">
                      {remaining > 0 ? `осталось принять ${remaining} шт.` : 'принято полностью'}
                    </span>
                    <div className="wh2-qcard__actions">
                      <Link
                        to="/orders/$orderId"
                        params={{ orderId: receipt.orderId }}
                        className="wh2-btn wh2-btn--ghost wh2-btn--sm"
                      >
                        Карточка заказа
                      </Link>
                      <button
                        type="button"
                        className="wh2-btn wh2-btn--primary wh2-btn--sm"
                        onClick={() => {
                          onDialogError(null)
                          onSelect(receipt.id)
                        }}
                        disabled={loading}
                        aria-busy={loading || undefined}
                      >
                        {loading ? (
                          <LoaderCircle aria-hidden="true" className="wh2-spin" />
                        ) : (
                          <PackageCheck aria-hidden="true" />
                        )}
                        Принять
                        {loading ? <span className="wh2-sr-only"> — загружаем состав приёмки…</span> : null}
                      </button>
                    </div>
                  </div>
                </article>
              </li>
            )
          })}
        </ul>
      )}

      <p className="wh2-note">
        Каждая принятая позиция создаёт партию и резерв под заказ; приёмка закрывается только после полного
        получения. Количества ограничены остатком к приёмке по позиции.
      </p>

      <ReceiveDialog
        open={selectedId !== null && receiptQuery.data !== undefined}
        onOpenChange={(open) => {
          if (!open) closeDialog()
        }}
        receipt={receiptQuery.data ?? null}
        pending={receiveMutation.isPending}
        error={dialogError}
        onSubmit={(items, expectedVersion) => {
          if (!receiptQuery.data) return
          receiveMutation.mutate(
            { receiptId: receiptQuery.data.id, receive: { items, expectedVersion } },
            {
              onSuccess: () => closeDialog(),
              onError: (error) => onDialogError(describeOrderError(error)),
            },
          )
        }}
      />
    </section>
  )
}

// ── Остатки по партиям ──────────────────────────────────────────────────────

/** Партии с остатком > 0: список-реестр (на широких экранах — плотная таблица, на узких — карточки). */
export function LotsTable() {
  const lotsQuery = useLotsQuery()
  const lots = lotsQuery.data ?? []
  const countLabel = lotsQuery.isPending || lotsQuery.isError ? '—' : `${lots.length} ${pluralRu(lots.length, 'партия', 'партии', 'партий')}`

  return (
    <section className="wh2-section" aria-labelledby="wh2-lots-title">
      <header className="wh2-section__head">
        <div className="wh2-section__heading">
          <h3 className="wh2-section__title" id="wh2-lots-title">
            Остатки по партиям
          </h3>
          <p className="wh2-section__lead">
            Своего склада нет: показываются партии, принятые под заказы. В списке только партии с остатком больше
            нуля.
          </p>
        </div>
        <span className="wh2-count">{countLabel}</span>
      </header>

      {lotsQuery.isPending ? (
        <WarehouseV2Skeleton label="Загружаем партии…" rows={4} />
      ) : lotsQuery.isError ? (
        <WarehouseV2State
          kind="error"
          icon={<CircleAlert />}
          title="Не удалось загрузить партии"
          description={describeOrderError(lotsQuery.error)}
          actions={
            <button
              type="button"
              className="wh2-btn wh2-btn--secondary wh2-btn--sm"
              onClick={() => void lotsQuery.refetch()}
            >
              Повторить
            </button>
          }
        />
      ) : lots.length === 0 ? (
        <WarehouseV2State
          kind="empty"
          icon={<Boxes />}
          title="Партий нет"
          description="Остатки появятся после приёмки товара."
        />
      ) : (
        <ul role="list" aria-label="Партии" className="wh2-ledger wh2-ledger--lots">
          <li className="wh2-ledger__head" aria-hidden="true">
            <span>Товар</span>
            <span>Заказ / партия</span>
            <span>Склад</span>
            <span className="wh2-num">Остаток</span>
            <span>Создана</span>
          </li>
          {lots.map((lot) => {
            const created = formatShortDateTime(lot.createdAt)
            const lotShort = shortId(lot.id)
            return (
              <li key={lot.id} className="wh2-row wh2-row--lot">
                <div className="wh2-row__main">
                  <div className="wh2-row__brandline">
                    <span className="wh2-row__brand">{lot.brand || 'Бренд не указан'}</span>
                    <span className="wh2-article">{lot.article || '—'}</span>
                  </div>
                  <p className="wh2-row__name">{lot.name || 'Наименование не указано'}</p>
                </div>
                <div className="wh2-row__order">
                  {lot.orderId ? (
                    <Link
                      to="/orders/$orderId"
                      params={{ orderId: lot.orderId }}
                      className="wh2-order-link"
                    >
                      № {lot.orderNumber}
                    </Link>
                  ) : (
                    <span className="wh2-order-link">№ {lot.orderNumber}</span>
                  )}
                  <span className="wh2-row__sub wh2-mono">партия {lotShort ?? '—'}</span>
                </div>
                <div className="wh2-row__wh">
                  <span className="wh2-code" title="Код склада из партии">
                    {lot.warehouseCode || '—'}
                  </span>
                </div>
                <div className="wh2-row__qty">
                  <span className="wh2-row__qty-value">{lot.qtyRemaining} шт.</span>
                  <span className="wh2-row__qty-sub">принято {lot.qtyReceived} шт.</span>
                </div>
                <div className="wh2-row__date">{created ?? '—'}</div>
              </li>
            )
          })}
        </ul>
      )}

      <p className="wh2-note">
        Остаток — фактическое количество в партии по данным склада. Закупочные цены и стоимость партий в складских
        данных не показываются.
      </p>
    </section>
  )
}

// ── Журнал движений ─────────────────────────────────────────────────────────

/** Append-only журнал движений: новые сверху (как отдаёт API), с автором и основанием. */
export function MovementsTable() {
  const movementsQuery = useMovementsQuery(50)
  const movements = movementsQuery.data ?? []
  const countLabel =
    movementsQuery.isPending || movementsQuery.isError
      ? '—'
      : `${movements.length} ${pluralRu(movements.length, 'запись', 'записи', 'записей')}`

  return (
    <section className="wh2-section" aria-labelledby="wh2-movements-title">
      <header className="wh2-section__head">
        <div className="wh2-section__heading">
          <h3 className="wh2-section__title" id="wh2-movements-title">
            Движения склада
          </h3>
          <p className="wh2-section__lead">
            Приёмка, резерв, выдача и возвраты — отдельные события со своим автором и основанием. Новые записи
            сверху; показаны последние 50 движений.
          </p>
        </div>
        <span className="wh2-count">{countLabel}</span>
      </header>

      {movementsQuery.isPending ? (
        <WarehouseV2Skeleton label="Загружаем журнал движений…" rows={5} />
      ) : movementsQuery.isError ? (
        <WarehouseV2State
          kind="error"
          icon={<CircleAlert />}
          title="Не удалось загрузить журнал"
          description={describeOrderError(movementsQuery.error)}
          actions={
            <button
              type="button"
              className="wh2-btn wh2-btn--secondary wh2-btn--sm"
              onClick={() => void movementsQuery.refetch()}
            >
              Повторить
            </button>
          }
        />
      ) : movements.length === 0 ? (
        <WarehouseV2State
          kind="empty"
          icon={<History />}
          title="Движений нет"
          description="Журнал заполнится после первой приёмки."
        />
      ) : (
        <ul role="list" aria-label="Движения склада" className="wh2-ledger wh2-ledger--movements">
          <li className="wh2-ledger__head" aria-hidden="true">
            <span>Операция</span>
            <span className="wh2-num">Кол-во</span>
            <span>Заказ</span>
            <span>Автор</span>
            <span>Партия / склад</span>
            <span>Когда</span>
          </li>
          {movements.map((movement) => {
            const when = formatShortDateTime(movement.createdAt)
            const lotShort = shortId(movement.lotId)
            const direction = movement.qty > 0 ? 'in' : movement.qty < 0 ? 'out' : 'zero'
            return (
              <li key={movement.id} className="wh2-row wh2-row--mov" data-kind={movement.kind}>
                <div className="wh2-row__kind">
                  <WarehouseV2Chip tone={movementTone(movement.kind)}>
                    {movementKindLabel(movement.kind)}
                  </WarehouseV2Chip>
                  {movement.reason ? <p className="wh2-row__reason">{movement.reason}</p> : null}
                </div>
                <div className={`wh2-row__qty wh2-row__qty--${direction}`}>
                  <span className="wh2-row__qty-value">{formatSignedQty(movement.qty)}</span>
                  <span className="wh2-row__qty-unit">шт.</span>
                </div>
                <div className="wh2-row__order">
                  {movement.orderNumber ? (
                    movement.orderId ? (
                      <Link
                        to="/orders/$orderId"
                        params={{ orderId: movement.orderId }}
                        className="wh2-order-link"
                      >
                        № {movement.orderNumber}
                      </Link>
                    ) : (
                      <span className="wh2-order-link">№ {movement.orderNumber}</span>
                    )
                  ) : (
                    <span className="wh2-row__dash">—</span>
                  )}
                </div>
                <div className="wh2-row__actor">
                  {movement.actorName ? movement.actorName : <span className="wh2-row__muted">не указан</span>}
                </div>
                <div className="wh2-row__lot">
                  {lotShort ? (
                    <span className="wh2-row__sub wh2-mono">партия {lotShort}</span>
                  ) : (
                    <span className="wh2-row__sub">без партии</span>
                  )}
                  <span className="wh2-code">{movement.warehouseCode || '—'}</span>
                </div>
                <div className="wh2-row__date">{when ?? '—'}</div>
              </li>
            )
          })}
        </ul>
      )}

      <p className="wh2-note">
        Журнал append-only: записи не редактируются и не удаляются. Знак количества — из самого движения; сумма
        прихода и расхода по загруженным записям показывает нетто-изменение склада.
      </p>
    </section>
  )
}
