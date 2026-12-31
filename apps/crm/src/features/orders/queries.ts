/**
 * TanStack Query-хуки заказов/корзины/склада.
 * Все мутации инвалидируют пространство `orders` (включая складские запросы),
 * чтобы UI показывал фактическое состояние сервера, а не оптимистичную догадку.
 */

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as financeApi from '../../lib/finance-api'
import type { CreatePaymentInput, CreateRefundInput, OrderPaymentsDto } from '../../lib/finance-api'
import * as ordersApi from '../../lib/orders-api'
import type {
  AddCartItemInput,
  CartDto,
  ChangeOrderStatusInput,
  ClientInput,
  CreateOrderInput,
  IssueInput,
  OrderDetailDto,
  OrderListParams,
  OrderStatus,
  ReceiveInput,
  ReceiptStatus,
  ReturnInput,
  SupplierOrderStatus,
  UpdateCartItemInput,
} from '../../lib/orders-api'

export const orderKeys = {
  all: ['orders'] as const,
  cart: ['orders', 'cart'] as const,
  clients: (search: string) => ['orders', 'clients', { search }] as const,
  list: (params: OrderListParams) => ['orders', 'list', params] as const,
  detail: (id: string) => ['orders', 'detail', id] as const,
  supplierOrders: (status?: SupplierOrderStatus) => ['orders', 'supplier-orders', status ?? 'all'] as const,
  receipts: (status?: ReceiptStatus) => ['orders', 'receipts', status ?? 'all'] as const,
  receipt: (id: string) => ['orders', 'receipt', id] as const,
  lots: ['orders', 'lots'] as const,
  movements: (limit: number) => ['orders', 'movements', { limit }] as const,
  payments: (orderId: string) => ['orders', 'payments', orderId] as const,
}

export function useOrderPaymentsQuery(orderId: string | undefined) {
  return useQuery({
    queryKey: orderKeys.payments(orderId ?? 'none'),
    queryFn: () => financeApi.getOrderPayments(orderId as string),
    enabled: Boolean(orderId),
    staleTime: 5_000,
    retry: 1,
  })
}

/** Оплата/возврат/отмена: инвалидируем заказ, оплаты и финансовый журнал. */
function useMoneyMutationInvalidator() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: orderKeys.all })
    void queryClient.invalidateQueries({ queryKey: ['finance'] })
  }
}

export function useCreatePaymentMutation() {
  const invalidate = useMoneyMutationInvalidator()
  return useMutation({
    mutationFn: (input: { orderId: string; payment: CreatePaymentInput }) =>
      financeApi.createPayment(input.orderId, input.payment),
    onSuccess: () => invalidate(),
  })
}

export function useRefundPaymentMutation() {
  const invalidate = useMoneyMutationInvalidator()
  return useMutation({
    mutationFn: (input: { paymentId: string; refund: CreateRefundInput }) =>
      financeApi.refundPayment(input.paymentId, input.refund),
    onSuccess: () => invalidate(),
  })
}

export function useCancelPaymentMutation() {
  const invalidate = useMoneyMutationInvalidator()
  return useMutation({
    mutationFn: (paymentId: string) => financeApi.cancelPayment(paymentId),
    onSuccess: () => invalidate(),
  })
}

export type { OrderPaymentsDto }


export function useCartQuery() {
  return useQuery({ queryKey: orderKeys.cart, queryFn: ordersApi.getCart, staleTime: 10_000, retry: 1 })
}

export function useClientsQuery(search: string, enabled = true) {
  return useQuery({
    queryKey: orderKeys.clients(search.trim()),
    queryFn: () => ordersApi.searchClients(search),
    enabled,
    staleTime: 20_000,
    retry: 1,
    placeholderData: keepPreviousData,
  })
}

export function useOrdersQuery(params: OrderListParams) {
  return useQuery({
    queryKey: orderKeys.list(params),
    queryFn: () => ordersApi.listOrders(params),
    staleTime: 10_000,
    retry: 1,
    placeholderData: keepPreviousData,
  })
}

export function useOrderQuery(id: string | undefined) {
  return useQuery({
    queryKey: orderKeys.detail(id ?? 'none'),
    queryFn: () => ordersApi.getOrder(id as string),
    enabled: Boolean(id),
    retry: 1,
  })
}

export function useSupplierOrdersQuery(status?: SupplierOrderStatus) {
  return useQuery({
    queryKey: orderKeys.supplierOrders(status),
    queryFn: () => ordersApi.listSupplierOrders(status),
    staleTime: 10_000,
    retry: 1,
  })
}

export function useReceiptsQuery(status?: ReceiptStatus) {
  return useQuery({
    queryKey: orderKeys.receipts(status),
    queryFn: () => ordersApi.listReceipts(status),
    staleTime: 10_000,
    retry: 1,
  })
}

export function useReceiptQuery(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: orderKeys.receipt(id ?? 'none'),
    queryFn: () => ordersApi.getReceipt(id as string),
    enabled: Boolean(id) && enabled,
    retry: 1,
  })
}

export function useLotsQuery() {
  return useQuery({ queryKey: orderKeys.lots, queryFn: ordersApi.listLots, staleTime: 10_000, retry: 1 })
}

export function useMovementsQuery(limit = 50) {
  return useQuery({
    queryKey: orderKeys.movements(limit),
    queryFn: () => ordersApi.listMovements(limit),
    staleTime: 10_000,
    retry: 1,
  })
}

function useOrdersInvalidator() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: orderKeys.all })
  }
}

export function useAddCartItemMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: AddCartItemInput) => ordersApi.addCartItem(input),
    onSuccess: (cart: CartDto) => {
      queryClient.setQueryData(orderKeys.cart, cart)
      void queryClient.invalidateQueries({ queryKey: orderKeys.cart })
    },
  })
}

export function useUpdateCartItemMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; patch: UpdateCartItemInput }) => ordersApi.updateCartItem(input.id, input.patch),
    onSuccess: (cart: CartDto) => {
      queryClient.setQueryData(orderKeys.cart, cart)
      void queryClient.invalidateQueries({ queryKey: orderKeys.cart })
    },
  })
}

export function useRemoveCartItemMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => ordersApi.removeCartItem(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: orderKeys.cart })
    },
  })
}

export function useClearCartMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => ordersApi.clearCart(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: orderKeys.cart })
    },
  })
}

export function useCreateClientMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: ClientInput) => ordersApi.createClient(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['orders', 'clients'] })
    },
  })
}

export function useCreateOrderMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: CreateOrderInput) => ordersApi.createOrder(input),
    onSuccess: (order: OrderDetailDto) => {
      invalidate()
      return order
    },
  })
}

export function useChangeOrderStatusMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: { orderId: string; change: ChangeOrderStatusInput }) =>
      ordersApi.changeOrderStatus(input.orderId, input.change),
    onSuccess: () => invalidate(),
  })
}

export function useCancelOrderMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: { orderId: string; reason: string; expectedVersion: number }) =>
      ordersApi.cancelOrder(input.orderId, input.reason, input.expectedVersion),
    onSuccess: () => invalidate(),
  })
}

export function useUpdateOrderItemMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: {
      orderId: string
      itemId: string
      qty?: number
      retailPriceKopecks?: number
      expectedVersion: number
      reason?: string
    }) =>
      ordersApi.updateOrderItem(input.orderId, input.itemId, {
        ...(input.qty === undefined ? {} : { qty: input.qty }),
        ...(input.retailPriceKopecks === undefined ? {} : { retailPriceKopecks: input.retailPriceKopecks }),
        expectedVersion: input.expectedVersion,
        ...(input.reason ? { reason: input.reason } : {}),
      }),
    onSuccess: () => invalidate(),
  })
}

export function useAddOrderItemMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: { orderId: string; item: ordersApi.OrderLineInput; expectedVersion: number }) =>
      ordersApi.addOrderItem(input.orderId, { item: input.item, expectedVersion: input.expectedVersion }),
    onSuccess: () => invalidate(),
  })
}

export function useRemoveOrderItemMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: { orderId: string; itemId: string; expectedVersion: number }) =>
      ordersApi.removeOrderItem(input.orderId, input.itemId, input.expectedVersion),
    onSuccess: () => invalidate(),
  })
}

export function useReceiveReceiptMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: { receiptId: string; receive: ReceiveInput }) =>
      ordersApi.receiveReceipt(input.receiptId, input.receive),
    onSuccess: () => invalidate(),
  })
}

export function useIssueOrderMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: { orderId: string; issue: IssueInput }) => ordersApi.issueOrder(input.orderId, input.issue),
    onSuccess: () => invalidate(),
  })
}

export function useCreateCustomerReturnMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: { orderId: string; ret: ReturnInput }) =>
      ordersApi.createCustomerReturn(input.orderId, input.ret),
    onSuccess: () => invalidate(),
  })
}

export function useCreateSupplierOrderMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: {
      orderId: string
      supplierId: string
      orderItemIds?: string[]
      items?: ordersApi.SupplierOrderItemPayload[]
      params?: ordersApi.SupplierOrderParamsPayload
    }) =>
      ordersApi.createSupplierOrder(input.orderId, {
        supplierId: input.supplierId,
        ...(input.orderItemIds ? { orderItemIds: input.orderItemIds } : {}),
        ...(input.items ? { items: input.items } : {}),
        ...(input.params ? { params: input.params } : {}),
      }),
    onSuccess: () => invalidate(),
  })
}

export function useSendSupplierOrderMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (id: string) => ordersApi.sendSupplierOrder(id),
    onSuccess: () => invalidate(),
  })
}

export function useMarkSupplierOrderSentMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: { id: string; note: string }) => ordersApi.markSupplierOrderSent(input.id, input.note),
    onSuccess: () => invalidate(),
  })
}

/** Статусы, доступные для фильтра реестра. */
export const ORDER_FILTER_STATUSES: readonly OrderStatus[] = [
  'draft',
  'confirmed',
  'supplier_ordered',
  'received',
  'ready',
  'issued',
  'cancelled',
]

/** Дескриптор окна заказа поставщику: справочники только из API поставщика. */
export function useSupplierOrderPreflightQuery(
  orderId: string,
  supplierId: string | null,
  enabled: boolean,
  addressId?: string,
) {
  return useQuery({
    queryKey: ['orders', orderId, 'supplier-order-preflight', supplierId, addressId ?? ''],
    queryFn: () => ordersApi.getSupplierOrderPreflight(orderId, supplierId ?? '', addressId),
    enabled: enabled && supplierId !== null && supplierId.length > 0,
    staleTime: supplierId === 'megaros' ? 0 : 30_000,
  })
}

export function useSendSupplierOrderRawMutation() {
  const invalidate = useOrdersInvalidator()
  return useMutation({
    mutationFn: (input: string | { id: string; override: ordersApi.MegarosDraftOverride }) =>
      typeof input === 'string' ? ordersApi.sendSupplierOrderRaw(input) : ordersApi.sendSupplierOrderRaw(input.id, input.override),
    onSuccess: () => invalidate(),
  })
}

export function useSaveSupplierOrderContactMutation() {
  return useMutation({
    mutationFn: (input: { name: string; phone: string }) => ordersApi.saveSupplierOrderContact(input),
  })
}