import { useNavigate, useSearch } from '@tanstack/react-router'
import { useState } from 'react'

import { RequirePermission } from '../components/RequirePermission'
import type { WarehouseTab } from '../features/orders/registry-search'
import { useLotsQuery, useMovementsQuery, useReceiptsQuery } from '../features/orders/queries'
import { WarehouseV2Board, WarehouseV2Hero, WarehouseV2Tabs } from '../features/warehouse/WarehouseV2Layout'
import {
  firstOpenReceipt,
  lotsWord,
  movementsWord,
  receiptsWord,
  summarizeLots,
  summarizeMovements,
  summarizeReceipts,
} from '../features/warehouse/WarehouseV2Model'
import { LotsTable, MovementsTable, ReceiptsQueue } from '../features/warehouse/WarehousePanels'
import type { ReceiptSummaryDto } from '../lib/orders-api'
import { useSession } from '../lib/session'

/**
 * `/warehouse` — станция «Поставки», экран «Склад» в визуальном языке v2.
 *
 * Данные и логика прежние: `GET /warehouse/receipts`, `GET /warehouse/lots`,
 * `GET /warehouse/movements?limit=50`, `GET /warehouse/receipts/:id` и приёмка
 * через `ReceiveDialog` + `POST /warehouse/receipts/:id/receive`. Сводки табло —
 * только по реально загруженным DTO; ничего не досчитывается «по всей базе».
 */
function WarehouseScreen() {
  const session = useSession()
  const search = useSearch({ from: '/app/warehouse' })
  const navigate = useNavigate({ from: '/warehouse' })
  const role = session.status === 'authenticated' ? session.user.role : null
  const activeTab: WarehouseTab = search.tab ?? 'receipts'

  const receiptsQuery = useReceiptsQuery()
  const lotsQuery = useLotsQuery()
  const movementsQuery = useMovementsQuery(50)

  // Выбор приёмки поднят сюда, чтобы hero-кнопка «Принять № …» и строка очереди
  // открывали один и тот же диалог приёмки.
  const [selectedReceiptId, setSelectedReceiptId] = useState<string | null>(null)
  const [receiveDialogError, setReceiveDialogError] = useState<string | null>(null)

  if (role === null) {
    return null
  }

  const isRefreshing = receiptsQuery.isFetching || lotsQuery.isFetching || movementsQuery.isFetching
  const initialLoading = receiptsQuery.isPending && lotsQuery.isPending && movementsQuery.isPending

  const receiptsSummary =
    receiptsQuery.isError || receiptsQuery.data === undefined ? null : summarizeReceipts(receiptsQuery.data)
  const lotsSummary = lotsQuery.isError || lotsQuery.data === undefined ? null : summarizeLots(lotsQuery.data)
  const movementsSummary =
    movementsQuery.isError || movementsQuery.data === undefined ? null : summarizeMovements(movementsQuery.data)

  const nextReceipt = receiptsQuery.isError ? null : firstOpenReceipt(receiptsQuery.data ?? [])

  const counts: Partial<Record<WarehouseTab, number>> = {}
  if (receiptsSummary) counts.receipts = receiptsSummary.open
  if (lotsSummary) counts.lots = lotsSummary.count
  if (movementsSummary) counts.movements = movementsSummary.count

  const countParts: string[] = []
  if (receiptsSummary) countParts.push(`${receiptsSummary.total} ${receiptsWord(receiptsSummary.total)}`)
  if (lotsSummary) countParts.push(`${lotsSummary.count} ${lotsWord(lotsSummary.count)}`)
  if (movementsSummary) countParts.push(`${movementsSummary.count} ${movementsWord(movementsSummary.count)}`)
  const countsLabel =
    countParts.length > 0
      ? countParts.join(' · ')
      : isRefreshing
        ? 'загружаем данные склада…'
        : 'данные склада недоступны'

  function refreshAll(): void {
    void receiptsQuery.refetch()
    void lotsQuery.refetch()
    void movementsQuery.refetch()
  }

  function selectReceipt(receiptId: string | null): void {
    setReceiveDialogError(null)
    setSelectedReceiptId(receiptId)
  }

  function changeTab(next: WarehouseTab): void {
    if (next === activeTab) return
    setSelectedReceiptId(null)
    setReceiveDialogError(null)
    void navigate({
      to: '/warehouse',
      search: next === 'receipts' ? {} : { tab: next },
      replace: true,
    })
  }

  function acceptNext(receipt: ReceiptSummaryDto): void {
    setReceiveDialogError(null)
    setSelectedReceiptId(receipt.id)
    if (activeTab !== 'receipts') {
      void navigate({ to: '/warehouse', search: {}, replace: true })
    }
  }

  return (
    <div className="wh2">
      <WarehouseV2Hero
        role={role}
        receipts={receiptsQuery}
        lots={lotsQuery}
        movements={movementsQuery}
        isRefreshing={isRefreshing}
        onRefresh={refreshAll}
        nextReceipt={nextReceipt}
        onAcceptNext={acceptNext}
      />

      <WarehouseV2Board receipts={receiptsQuery} lots={lotsQuery} movements={movementsQuery} />

      <section className="wh2-sheet" aria-labelledby="wh2-sheet-title">
        <header className="wh2-sheet__head">
          <div className="wh2-sheet__heading">
            <h2 id="wh2-sheet-title" className="wh2-sheet__title">
              Приёмка, партии и движения
            </h2>
            <p className="wh2-sheet__lead">
              Одна история склада: что ждёт приёмки, что уже лежит в партиях под заказ и какие движения произошли.
              Все значения — из складского API.
            </p>
          </div>
          <div className="wh2-sheet__meta">
            <span className="wh2-sheet__counts" aria-live="polite">
              {countsLabel}
            </span>
            {isRefreshing && !initialLoading ? (
              <span className="wh2-sheet__fetching" role="status">
                обновляем…
              </span>
            ) : null}
          </div>
        </header>

        <WarehouseV2Tabs activeTab={activeTab} counts={counts} onChange={changeTab} />

        <div
          role="tabpanel"
          id={`warehouse-panel-${activeTab}`}
          aria-labelledby={`warehouse-tab-${activeTab}`}
          tabIndex={0}
          className="wh2-panel"
        >
          {activeTab === 'receipts' ? (
            <ReceiptsQueue
              role={role}
              selectedId={selectedReceiptId}
              dialogError={receiveDialogError}
              onSelect={selectReceipt}
              onDialogError={setReceiveDialogError}
            />
          ) : null}
          {activeTab === 'lots' ? <LotsTable /> : null}
          {activeTab === 'movements' ? <MovementsTable /> : null}
        </div>

        <p className="wh2-sheet__foot">
          Доступ к складу — по праву warehouse:write: приёмка, выдача и возвраты доступны владельцу и менеджеру.
          Закупочные цены в складских данных не показываются.
        </p>
      </section>
    </div>
  )
}

/** /warehouse — рабочее место склада (warehouse:write). */
export function WarehousePage() {
  return (
    <RequirePermission permission="warehouse:write">
      <WarehouseScreen />
    </RequirePermission>
  )
}
