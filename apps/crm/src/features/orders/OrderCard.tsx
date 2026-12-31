import { Link } from '@tanstack/react-router'
import { useState, useMemo } from 'react'

import { issueMoneyGate, resolveOrderBalance } from '../../lib/finance-model'
import {
  availableOrderActions,
  canSeePurchasePrices,
  orderPurchaseSummary,
  type OrderAction,
} from '../../lib/order-model'
import {
  describeOrderError,
  isVersionConflict,
  type OrderDetailDto,
  type OrderItemDto,
  type ReceiptDetailDto,
  type SupplierOrderDto,
} from '../../lib/orders-api'
import { can, type Role } from '../../lib/rbac'
import {
  useAddOrderItemMutation,
  useCancelOrderMutation,
  useChangeOrderStatusMutation,
  useRemoveOrderItemMutation,
  useUpdateOrderItemMutation,
  useCreateCustomerReturnMutation,
  useCreateSupplierOrderMutation,
  useIssueOrderMutation,
  useMarkSupplierOrderSentMutation,
  useOrderPaymentsQuery,
  useReceiveReceiptMutation,
  useSendSupplierOrderMutation,
} from './queries'
import { ManualItemDialog } from './ManualItem'
import {
  CancelOrderDialog,
  EditOrderItemDialog,
  IssueDialog,
  MarkSentDialog,
  ReceiveDialog,
  ReturnDialog,
  SupplierOrderDialog,
} from './OrderDialogs'
import { PaymentPanel } from './PaymentPanel'
import { FiscalReceiptPanel } from './FiscalReceiptPanel'
import { TerminalPaymentBlock } from './TerminalPaymentBlock'
import { DocumentsPanel } from '../documents/DocumentsPanel'
import { OrderCardV2Hero, OrderCardV2ActionError } from './OrderCardV2Hero'
import { OrderCardV2Board, OrderCardV2Route } from './OrderCardV2Board'
import { OrderCardV2Positions } from './OrderCardV2Positions'
import { ClientV2, HistoryV2, IssuesReturnsV2, ReceiptV2, SupplierOrdersV2 } from './OrderCardV2Aside'
import { buildBoardFigures, editReason, type MoneyState } from './OrderCardV2Model'

import './order-card-v2.css'

type DialogKind = 'receive' | 'issue' | 'return' | 'cancel' | 'supplier_order' | 'mark_sent' | null

function receiptDetailFor(order: OrderDetailDto): ReceiptDetailDto | null {
  const receipt = order.receipt
  if (!receipt) {
    return null
  }
  const orderItems = new Map(order.items.map((item) => [item.id, item]))
  const items = receipt.items.map((item) => {
    const orderItem = orderItems.get(item.orderItemId)
    return {
      id: item.id,
      orderItemId: item.orderItemId,
      brand: orderItem?.brand ?? '',
      article: orderItem?.article ?? '',
      name: orderItem?.name ?? '',
      qtyExpected: item.qtyExpected,
      qtyReceived: item.qtyReceived,
    }
  })
  return {
    id: receipt.id,
    orderId: order.id,
    orderNumber: order.number,
    clientName: order.clientName,
    status: receipt.status,
    version: receipt.version,
    itemCount: items.length,
    qtyExpected: items.reduce((sum, item) => sum + item.qtyExpected, 0),
    qtyReceived: items.reduce((sum, item) => sum + item.qtyReceived, 0),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    items,
  }
}

export interface OrderCardViewProps {
  order: OrderDetailDto
  role: Role
  onBack: () => void
  /** Идёт фоновое обновление карточки (refetch) — показываем честно, без подмены данных. */
  isFetching?: boolean
}

/**
 * Карточка заказа v2 «Сигнальный лист»: hero с номером/клиентом/статусами и
 * действиями по правам, тёмное табло реальных сумм, маршрут, плотные листы
 * позиций/оплаты/терминала/чеков/документов/закупок/приёмки, справа — клиент и
 * история. Вся бизнес-логика (запросы, мутации, права, идемпотентность,
 * expectedVersion, подтверждения опасных действий, диалоги) осталась прежней.
 * Конфликты версий показываются честно с кнопкой «Обновить данные», без
 * повторной отправки вслепую.
 */
export function OrderCardView({ order, role, onBack, isFetching = false }: OrderCardViewProps) {
  const [dialog, setDialog] = useState<DialogKind>(null)
  const [procurementSupplier, setProcurementSupplier] = useState('')
  const [markSentTarget, setMarkSentTarget] = useState<SupplierOrderDto | null>(null)
  const [editTarget, setEditTarget] = useState<OrderItemDto | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [actionError, setActionError] = useState<{ message: string; conflict: boolean } | null>(null)

  const statusMutation = useChangeOrderStatusMutation()
  const updateItemMutation = useUpdateOrderItemMutation()
  const addItemMutation = useAddOrderItemMutation()
  const removeItemMutation = useRemoveOrderItemMutation()
  const cancelMutation = useCancelOrderMutation()
  const receiveMutation = useReceiveReceiptMutation()
  const issueMutation = useIssueOrderMutation()
  const returnMutation = useCreateCustomerReturnMutation()
  const supplierOrderMutation = useCreateSupplierOrderMutation()
  const sendMutation = useSendSupplierOrderMutation()
  const markSentMutation = useMarkSupplierOrderSentMutation()

  const busy =
    statusMutation.isPending ||
    updateItemMutation.isPending ||
    addItemMutation.isPending ||
    removeItemMutation.isPending ||
    cancelMutation.isPending ||
    receiveMutation.isPending ||
    issueMutation.isPending ||
    returnMutation.isPending ||
    supplierOrderMutation.isPending ||
    sendMutation.isPending ||
    markSentMutation.isPending

  const actions = availableOrderActions(order, role, order.availableActions)
  const purchaseSummary = orderPurchaseSummary(order, role)
  // Контроль оплаты перед выдачей: обычная выдача скрывается при долге,
  // пояснение и override владельца живут в блоке «Оплата».
  const paymentsQuery = useOrderPaymentsQuery(order.id)
  const balance = resolveOrderBalance(order.totalRetailKopecks, paymentsQuery.data)
  const moneyGate = issueMoneyGate(balance, role)
  const moneyGateKnown = !paymentsQuery.isPending && !paymentsQuery.error
  const moneyState: MoneyState = paymentsQuery.isPending ? 'pending' : paymentsQuery.error ? 'error' : 'known'
  const issueAllowed = !moneyGateKnown || moneyGate.kind === 'allowed'
  const displayActions = actions.filter((action) => action !== 'issue' || issueAllowed)
  const canIssuePermission = can(role, 'warehouse:write')
  // Состав правим до оплаты/возврата и до приёмки — те же инварианты, что и на сервере.
  const orderEditable =
    can(role, 'orders:write') &&
    ['draft', 'confirmed', 'supplier_ordered'].includes(order.status) &&
    moneyGateKnown &&
    balance.paidKopecks === 0 &&
    balance.refundedKopecks === 0
  // После приёмки состав зафиксирован, но розницу ещё можно поправить до выдачи.
  const priceEditable =
    !orderEditable &&
    can(role, 'orders:write') &&
    ['received', 'ready'].includes(order.status) &&
    moneyGateKnown &&
    balance.paidKopecks === 0 &&
    balance.refundedKopecks === 0
  // Стабильная ссылка на приёмку: иначе ReceiveDialog перезапускает эффект на каждом рендере
  // и получает «Maximum update depth exceeded».
  const receipt = useMemo(() => receiptDetailFor(order), [order])

  const boardFigures = buildBoardFigures(order, purchaseSummary, {
    state: moneyState,
    balance,
    payments: paymentsQuery.data?.payments ?? [],
  })
  const editReasonText = editReason({
    canWrite: can(role, 'orders:write'),
    status: order.status,
    moneyKnown: moneyGateKnown,
    paidKopecks: balance.paidKopecks,
    refundedKopecks: balance.refundedKopecks,
    editable: orderEditable,
    priceOnly: priceEditable,
  })

  function handleError(error: unknown): void {
    setActionError({ message: describeOrderError(error), conflict: isVersionConflict(error) })
  }

  function openDialog(kind: DialogKind): void {
    setActionError(null)
    setDialog(kind)
  }

  function handleConfirm(): void {
    setActionError(null)
    statusMutation.mutate(
      { orderId: order.id, change: { to: 'confirmed', expectedVersion: order.version } },
      { onError: handleError },
    )
  }

  function handleAction(action: OrderAction): void {
    if (action === 'confirm') {
      handleConfirm()
      return
    }
    if (action === 'create_supplier_order') {
      setProcurementSupplier('')
      openDialog('supplier_order')
      return
    }
    if (action === 'receive') {
      openDialog('receive')
      return
    }
    if (action === 'issue') {
      openDialog('issue')
      return
    }
    if (action === 'return_customer') {
      openDialog('return')
      return
    }
    openDialog('cancel')
  }

  return (
    <div className="oc2" data-screen="order-card" aria-busy={isFetching || undefined}>
      <OrderCardV2Hero
        order={order}
        role={role}
        retailTotalKopecks={purchaseSummary.retailTotalKopecks}
        balance={balance}
        moneyState={moneyState}
        moneyGate={moneyGate}
        actions={actions}
        displayActions={displayActions}
        busy={busy}
        isFetching={isFetching}
        onBack={onBack}
        onAction={handleAction}
      />

      <OrderCardV2Board
        figures={boardFigures}
        paymentStatus={moneyState === 'known' ? balance.paymentStatus : undefined}
      />

      {actionError ? (
        <OrderCardV2ActionError
          message={actionError.message}
          conflict={actionError.conflict}
          onReload={() => window.location.reload()}
          onDismiss={() => setActionError(null)}
        />
      ) : null}

      <div className="oc2-grid">
        <div className="oc2-col">
          <OrderCardV2Route status={order.status} />

          <OrderCardV2Positions
            order={order}
            purchaseSummary={purchaseSummary}
            showPurchase={canSeePurchasePrices(role)}
            orderEditable={orderEditable}
            priceEditable={priceEditable}
            editReasonText={editReasonText}
            onAdd={() => {
              setActionError(null)
              setAddOpen(true)
            }}
            onEdit={(item) => {
              setActionError(null)
              setEditTarget(item)
            }}
          />

          <PaymentPanel
            orderId={order.id}
            orderTotalKopecks={order.totalRetailKopecks}
            orderStatus={order.status}
            role={role}
            canIssuePermission={canIssuePermission}
          />

          <TerminalPaymentBlock order={order} role={role} />

          <FiscalReceiptPanel order={order} role={role} />

          <DocumentsPanel order={order} role={role} />

          <SupplierOrdersV2
            supplierOrders={order.supplierOrders}
            role={role}
            sending={sendMutation.isPending}
            onSend={(supplierOrder) => {
              setActionError(null)
              if (supplierOrder.supplierId === 'megaros') {
                setProcurementSupplier('megaros')
                openDialog('supplier_order')
                return
              }
              sendMutation.mutate(supplierOrder.id, { onError: handleError })
            }}
            onMarkSent={(supplierOrder) => {
              setMarkSentTarget(supplierOrder)
              openDialog('mark_sent')
            }}
          />

          <ReceiptV2
            receipt={order.receipt}
            canReceive={actions.includes('receive')}
            busy={receiveMutation.isPending}
            onReceive={() => openDialog('receive')}
          />

          {order.issues.length > 0 || order.returns.length > 0 ? (
            <IssuesReturnsV2 issues={order.issues} returns={order.returns} />
          ) : null}
        </div>

        <aside className="oc2-aside" aria-label="Клиент, история и служебная информация">
          <ClientV2 order={order} />
          <HistoryV2 history={order.history} />
          <p className="oc2-footnote">
            Закупочные цены и маржа видны владельцу и менеджеру.
            {can(role, 'warehouse:write') ? (
              <Link to="/warehouse" className="oc2-link">
                Рабочее место склада
              </Link>
            ) : null}
          </p>
        </aside>
      </div>

      <ReceiveDialog
        open={dialog === 'receive'}
        onOpenChange={(open) => setDialog(open ? 'receive' : null)}
        receipt={receipt}
        orderItems={order.items}
        pending={receiveMutation.isPending}
        error={dialog === 'receive' ? actionError?.message ?? null : null}
        onSubmit={(items, expectedVersion) => {
          if (!receipt) return
          receiveMutation.mutate(
            { receiptId: receipt.id, receive: { items, expectedVersion } },
            {
              onSuccess: () => setDialog(null),
              onError: handleError,
            },
          )
        }}
      />

      <IssueDialog
        open={dialog === 'issue'}
        onOpenChange={(open) => setDialog(open ? 'issue' : null)}
        order={order}
        pending={issueMutation.isPending}
        error={dialog === 'issue' ? actionError?.message ?? null : null}
        onSubmit={(items) => {
          issueMutation.mutate(
            { orderId: order.id, issue: { items } },
            {
              onSuccess: () => setDialog(null),
              onError: handleError,
            },
          )
        }}
      />

      <ReturnDialog
        open={dialog === 'return'}
        onOpenChange={(open) => setDialog(open ? 'return' : null)}
        order={order}
        pending={returnMutation.isPending}
        error={dialog === 'return' ? actionError?.message ?? null : null}
        onSubmit={(items, reason) => {
          returnMutation.mutate(
            { orderId: order.id, ret: { items, reason } },
            {
              onSuccess: () => setDialog(null),
              onError: handleError,
            },
          )
        }}
      />

      <CancelOrderDialog
        open={dialog === 'cancel'}
        onOpenChange={(open) => setDialog(open ? 'cancel' : null)}
        pending={cancelMutation.isPending}
        error={dialog === 'cancel' ? actionError?.message ?? null : null}
        onSubmit={(reason) => {
          cancelMutation.mutate(
            { orderId: order.id, reason, expectedVersion: order.version },
            {
              onSuccess: () => setDialog(null),
              onError: handleError,
            },
          )
        }}
      />

      <EditOrderItemDialog
        open={editTarget !== null}
        onOpenChange={(open) => {
          if (!open) setEditTarget(null)
        }}
        item={editTarget}
        totalRetailKopecks={order.totalRetailKopecks}
        canRemove={orderEditable && order.items.length > 1}
        priceOnly={!orderEditable}
        pending={updateItemMutation.isPending}
        removing={removeItemMutation.isPending}
        error={editTarget !== null ? actionError?.message ?? null : null}
        onSubmit={(input, reason) => {
          if (editTarget === null) return
          setActionError(null)
          updateItemMutation.mutate(
            {
              orderId: order.id,
              itemId: editTarget.id,
              ...(input.qty === undefined ? {} : { qty: input.qty }),
              retailPriceKopecks: input.retailPriceKopecks,
              expectedVersion: order.version,
              ...(reason === undefined ? {} : { reason }),
            },
            {
              onSuccess: () => setEditTarget(null),
              onError: handleError,
            },
          )
        }}
        onRemove={() => {
          if (editTarget === null) return
          setActionError(null)
          removeItemMutation.mutate(
            { orderId: order.id, itemId: editTarget.id, expectedVersion: order.version },
            {
              onSuccess: () => setEditTarget(null),
              onError: handleError,
            },
          )
        }}
      />

      <ManualItemDialog
        open={addOpen}
        onOpenChange={(open) => {
          setAddOpen(open)
          if (!open) setActionError(null)
        }}
        role={role}
        context="order"
        pending={addItemMutation.isPending}
        error={addOpen ? actionError?.message ?? null : null}
        onSubmit={(draft) => {
          setActionError(null)
          addItemMutation.mutate(
            {
              orderId: order.id,
              expectedVersion: order.version,
              item: {
                brand: draft.snapshot.brand,
                article: draft.snapshot.article,
                name: draft.snapshot.name,
                qty: draft.qty,
                retailPriceKopecks: draft.snapshot.retailPriceKopecks,
                ...(draft.snapshot.purchasePriceKopecks === undefined
                  ? {}
                  : { purchasePriceKopecks: draft.snapshot.purchasePriceKopecks }),
                deliveryDays: draft.snapshot.deliveryDays,
              },
            },
            {
              onSuccess: () => setAddOpen(false),
              onError: handleError,
            },
          )
        }}
      />

      <SupplierOrderDialog
        initialSupplierId={procurementSupplier}
        open={dialog === 'supplier_order'}
        onOpenChange={(open) => setDialog(open ? 'supplier_order' : null)}
        order={order}
        onDone={() => setDialog(null)}
      />

      {markSentTarget ? (
        <MarkSentDialog
          open={dialog === 'mark_sent'}
          onOpenChange={(open) => setDialog(open ? 'mark_sent' : null)}
          pending={markSentMutation.isPending}
          error={dialog === 'mark_sent' ? actionError?.message ?? null : null}
          onSubmit={(note) => {
            markSentMutation.mutate(
              { id: markSentTarget.id, note },
              {
                onSuccess: () => {
                  setDialog(null)
                  setMarkSentTarget(null)
                },
                onError: handleError,
              },
            )
          }}
        />
      ) : null}
    </div>
  )
}
