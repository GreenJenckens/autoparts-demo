import { AppError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import { can, type Role } from '@autopartsdemo/core';
import type {
  Client,
  Database,
  Order,
  OrderItem,
  Receipt,
  ReceiptItem,
  SupplierOrder,
} from '@autopartsdemo/db';
import {
  cartItems,
  carts,
  clients,
  issueItems,
  issues,
  orderItems,
  orderStatusHistory,
  orders,
  receipts,
  receiptItems,
  returnItems,
  returns,
  supplierOrders,
  users,
} from '@autopartsdemo/db';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../lib/db.js';
import {
  versionConflict,
  invalidTransition,
  requestIdConflict,
  lineKopecks,
  sumKopecksSafe,
} from '../lib/orders.js';
import { writeAudit } from './audit.js';
import { loadOrderBalance } from './balance.js';

/** Транзакционный клиент Drizzle: тот же набор таблиц, что и у `Database`. */
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface OrderItemDto {
  readonly id: string;
  readonly position: number;
  readonly supplierId: string | null;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly qty: number;
  readonly issuedQty: number;
  readonly returnedQty: number;
  readonly retailPriceKopecks: number;
  readonly purchasePriceKopecks?: number;
  readonly marginKopecks?: number;
  readonly deliveryDays: number;
  readonly isOriginal: boolean;
  readonly quoteOfferId: string | null;
  /** manual — ручная позиция без предложения поставщика (срез 7). */
  readonly origin: 'manual' | 'supplier';
}

export interface OrderHistoryDto {
  readonly id: string;
  readonly fromStatus: string | null;
  readonly toStatus: string;
  readonly reason: string | null;
  readonly actor: { readonly id: string; readonly name: string } | null;
  readonly createdAt: string;
}

export interface ReceiptItemDto {
  readonly id: string;
  readonly orderItemId: string;
  readonly qtyExpected: number;
  readonly qtyReceived: number;
}

export interface ReceiptDto {
  readonly id: string;
  readonly status: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly items: readonly ReceiptItemDto[];
}

export interface SupplierOrderBriefDto {
  readonly id: string;
  readonly orderId: string;
  readonly supplierId: string;
  readonly status: string;
  readonly externalOrderId: string | null;
  readonly sendMethod: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly sentAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly availableActions: readonly string[];
}

export interface IssueItemDto {
  readonly id: string;
  readonly orderItemId: string;
  readonly lotId: string;
  readonly qty: number;
}

export interface IssueDto {
  readonly id: string;
  readonly number: number;
  readonly status: string;
  readonly createdAt: string;
  readonly actor: { readonly id: string; readonly name: string } | null;
  readonly items: readonly IssueItemDto[];
}

export interface ReturnItemDto {
  readonly id: string;
  readonly orderItemId: string;
  readonly lotId: string | null;
  readonly qty: number;
  readonly purchasePriceKopecks?: number;
}

export interface ReturnDto {
  readonly id: string;
  readonly number: number;
  readonly kind: 'customer' | 'supplier';
  readonly status: string;
  readonly reason: string;
  readonly amountKopecks: number | null;
  readonly supplierId: string | null;
  readonly createdAt: string;
  readonly actor: { readonly id: string; readonly name: string } | null;
  readonly items: readonly ReturnItemDto[];
}

export interface OrderDetailDto {
  readonly id: string;
  readonly number: number;
  readonly clientId: string | null;
  readonly client: {
    readonly id: string;
    readonly name: string;
    readonly phone: string;
    readonly email: string | null;
  } | null;
  readonly clientName: string;
  readonly clientPhone: string;
  readonly clientEmail: string | null;
  readonly status: string;
  readonly version: number;
  readonly currency: string;
  readonly comment: string | null;
  readonly cancelReason: string | null;
  readonly totalRetailKopecks: number;
  readonly totalPurchaseKopecks?: number;
  /** Баланс и статус оплаты (только succeeded-события). */
  readonly payment: {
    readonly paidKopecks: number;
    readonly refundedKopecks: number;
    readonly balanceKopecks: number;
    readonly paymentStatus: 'unpaid' | 'partial' | 'paid' | 'overpaid';
  };
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly items: readonly OrderItemDto[];
  readonly supplierOrders: readonly SupplierOrderBriefDto[];
  readonly receipt: ReceiptDto | null;
  readonly issues: readonly IssueDto[];
  readonly returns: readonly ReturnDto[];
  readonly history: readonly OrderHistoryDto[];
  readonly availableActions: readonly string[];
}

export interface OrderSummaryDto {
  readonly id: string;
  readonly number: number;
  readonly clientId: string | null;
  readonly clientName: string;
  readonly clientPhone: string;
  readonly status: string;
  readonly totalRetailKopecks: number;
  readonly totalPurchaseKopecks?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly version: number;
}

/**
 * Действия, доступные пользователю по текущему статусу (коды для UI).
 * `hasReturnable` — есть хотя бы одна позиция с issuedQty > returnedQty:
 * возврат покупателя возможен и при частичной выдаче, когда заказ остаётся ready.
 */
export function availableOrderActions(
  role: Role,
  status: string,
  hasReturnable = false,
  balanceKopecks = 0,
): readonly string[] {
  const actions: string[] = [];

  if (can(role, 'orders:write') && status === 'draft') actions.push('confirm');
  if (can(role, 'purchases:write') && status === 'confirmed') actions.push('create_supplier_order');
  if (
    can(role, 'warehouse:write') &&
    (status === 'supplier_ordered' || status === 'received' || status === 'confirmed')
  ) {
    // confirmed — заказ без закупки: принять товар на склад можно напрямую.
    actions.push('receive');
  }
  if (can(role, 'warehouse:write') && status === 'ready') {
    // SWD-025: выдача при долге — только явный override владельца (код issue_with_debt).
    if (balanceKopecks <= 0) {
      actions.push('issue');
    } else if (role === 'owner') {
      actions.push('issue_with_debt');
    }
  }
  if (
    can(role, 'orders:write') &&
    (status === 'issued' || status === 'ready') &&
    hasReturnable
  ) {
    actions.push('return_customer');
  }
  if (
    can(role, 'orders:write') &&
    (status === 'draft' || status === 'confirmed' || status === 'supplier_ordered')
  ) {
    actions.push('cancel');
  }

  return actions;
}

export async function getOrderRow(
  db: Database,
  companyId: string,
  orderId: string,
): Promise<Order | undefined> {
  const rows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.companyId, companyId)))
    .limit(1);

  return rows[0];
}

export async function getOrderItems(db: Database, orderId: string): Promise<OrderItem[]> {
  return db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .orderBy(asc(orderItems.position));
}

async function loadActorMap(
  db: Database,
  ids: readonly (string | null)[],
): Promise<Map<string, { id: string; name: string }>> {
  const uniqueIds = [...new Set(ids.filter((id): id is string => id !== null))];

  if (uniqueIds.length === 0) {
    return new Map();
  }

  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, uniqueIds));

  return new Map(rows.map((row) => [row.id, row]));
}

function toOrderItemDto(row: OrderItem, canSeePurchase: boolean): OrderItemDto {
  const base: OrderItemDto = {
    id: row.id,
    position: row.position,
    supplierId: row.supplierId,
    brand: row.brand,
    article: row.article,
    name: row.name,
    qty: row.qty,
    issuedQty: row.issuedQty,
    returnedQty: row.returnedQty,
    retailPriceKopecks: row.retailPriceKopecks,
    deliveryDays: row.deliveryDays,
    isOriginal: row.isOriginal,
    quoteOfferId: row.quoteOfferId,
    origin: (row.quoteOfferId === null ? 'manual' : 'supplier') as 'manual' | 'supplier',
  };

  if (!canSeePurchase || row.purchasePriceKopecks === null) {
    return base;
  }

  return {
    ...base,
    purchasePriceKopecks: row.purchasePriceKopecks,
    marginKopecks: row.retailPriceKopecks - row.purchasePriceKopecks,
  };
}

export function toSupplierOrderBrief(row: SupplierOrder, role: Role): SupplierOrderBriefDto {
  const actions =
    can(role, 'purchases:write') &&
    (row.status === 'draft' || row.status === 'blocked_external' || row.status === 'failed')
      ? ['send', 'mark_sent']
      : [];

  return {
    id: row.id,
    orderId: row.orderId,
    supplierId: row.supplierId,
    status: row.status,
    externalOrderId: row.externalOrderId,
    sendMethod: row.sendMethod,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    sentAt: row.sentAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    availableActions: actions,
  };
}

/** Полная карточка заказа: позиции, закупки, приёмка, выдачи, возвраты, история. */
export async function getOrderDetail(
  db: Database,
  params: {
    readonly companyId: string;
    readonly orderId: string;
    readonly role: Role;
    readonly canSeePurchase: boolean;
  },
): Promise<OrderDetailDto | null> {
  const order = await getOrderRow(db, params.companyId, params.orderId);

  if (order === undefined) {
    return null;
  }

  const items = await getOrderItems(db, order.id);

  const clientRows =
    order.clientId === null
      ? []
      : await db
          .select()
          .from(clients)
          .where(and(eq(clients.id, order.clientId), eq(clients.companyId, params.companyId)))
          .limit(1);
  const client: Client | null = clientRows[0] ?? null;

  const supplierOrderRows = await db
    .select()
    .from(supplierOrders)
    .where(eq(supplierOrders.orderId, order.id))
    .orderBy(asc(supplierOrders.createdAt));

  const receiptRows = await db.select().from(receipts).where(eq(receipts.orderId, order.id)).limit(1);
  const receipt: Receipt | undefined = receiptRows[0];

  let receiptDto: ReceiptDto | null = null;

  if (receipt !== undefined) {
    const receiptItemRows = await db
      .select({ item: receiptItems })
      .from(receiptItems)
      .innerJoin(orderItems, eq(receiptItems.orderItemId, orderItems.id))
      .where(eq(receiptItems.receiptId, receipt.id))
      .orderBy(asc(orderItems.position));

    receiptDto = {
      id: receipt.id,
      status: receipt.status,
      version: receipt.version,
      createdAt: receipt.createdAt.toISOString(),
      updatedAt: receipt.updatedAt.toISOString(),
      items: receiptItemRows.map(({ item }) => ({
        id: item.id,
        orderItemId: item.orderItemId,
        qtyExpected: item.qtyExpected,
        qtyReceived: item.qtyReceived,
      })),
    };
  }

  const issueRows = await db
    .select()
    .from(issues)
    .where(eq(issues.orderId, order.id))
    .orderBy(asc(issues.createdAt));
  const issueIds = issueRows.map((row) => row.id);
  const issueItemRows =
    issueIds.length === 0 ? [] : await db.select().from(issueItems).where(inArray(issueItems.issueId, issueIds));
  const issueActors = await loadActorMap(
    db,
    issueRows.map((row) => row.actorUserId),
  );

  const returnRows = await db
    .select()
    .from(returns)
    .where(eq(returns.orderId, order.id))
    .orderBy(asc(returns.createdAt));
  const returnIds = returnRows.map((row) => row.id);
  const returnItemRows =
    returnIds.length === 0
      ? []
      : await db.select().from(returnItems).where(inArray(returnItems.returnId, returnIds));
  const returnActors = await loadActorMap(
    db,
    returnRows.map((row) => row.actorUserId),
  );

  const historyRows = await db
    .select()
    .from(orderStatusHistory)
    .where(eq(orderStatusHistory.orderId, order.id))
    .orderBy(asc(orderStatusHistory.createdAt));
  const historyActors = await loadActorMap(
    db,
    historyRows.map((row) => row.actorUserId),
  );

  const payment = await loadOrderBalance(db, params.companyId, order.id, order.totalRetailKopecks);

  return {
    id: order.id,
    number: order.number,
    clientId: order.clientId,
    client:
      client === null
        ? null
        : { id: client.id, name: client.name, phone: client.phone, email: client.email },
    clientName: order.clientName,
    clientPhone: order.clientPhone,
    clientEmail: order.clientEmail,
    status: order.status,
    version: order.version,
    currency: order.currency,
    comment: order.comment,
    cancelReason: order.cancelReason,
    totalRetailKopecks: order.totalRetailKopecks,
    ...(params.canSeePurchase && order.totalPurchaseKopecks !== null
      ? { totalPurchaseKopecks: order.totalPurchaseKopecks }
      : {}),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    items: items.map((item) => toOrderItemDto(item, params.canSeePurchase)),
    supplierOrders: supplierOrderRows.map((row) => toSupplierOrderBrief(row, params.role)),
    receipt: receiptDto,
    issues: issueRows.map((row) => ({
      id: row.id,
      number: row.number,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      actor: row.actorUserId === null ? null : issueActors.get(row.actorUserId) ?? null,
      items: issueItemRows
        .filter((item) => item.issueId === row.id)
        .map((item) => ({ id: item.id, orderItemId: item.orderItemId, lotId: item.lotId, qty: item.qty })),
    })),
    returns: returnRows.map((row) => ({
      id: row.id,
      number: row.number,
      kind: row.kind as 'customer' | 'supplier',
      status: row.status,
      reason: row.reason,
      amountKopecks: row.amountKopecks,
      supplierId: row.supplierId,
      createdAt: row.createdAt.toISOString(),
      actor: row.actorUserId === null ? null : returnActors.get(row.actorUserId) ?? null,
      items: returnItemRows
        .filter((item) => item.returnId === row.id)
        .map((item) => ({
          id: item.id,
          orderItemId: item.orderItemId,
          lotId: item.lotId,
          qty: item.qty,
          ...(params.canSeePurchase && item.purchasePriceKopecks !== null
            ? { purchasePriceKopecks: item.purchasePriceKopecks }
            : {}),
        })),
    })),
    history: historyRows.map((row) => ({
      id: row.id,
      fromStatus: row.fromStatus,
      toStatus: row.toStatus,
      reason: row.reason,
      actor: row.actorUserId === null ? null : historyActors.get(row.actorUserId) ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
    payment,
    availableActions: availableOrderActions(
      params.role,
      order.status,
      items.some((item) => item.issuedQty > item.returnedQty),
      payment.balanceKopecks,
    ),
  };
}

export interface CreateOrderParams {
  readonly companyId: string;
  readonly userId: string;
  readonly role: Role;
  readonly clientId: string;
  readonly requestId: string;
  readonly comment?: string;
  /** Выбранные позиции корзины; пусто — весь корзина. */
  readonly cartItemIds?: readonly string[];
  readonly canSeePurchase: boolean;
}

/** Атомарно: заказ + позиции-снимок + приёмка draft + очистка корзины. */
export async function createOrderFromCart(
  db: Database,
  params: CreateOrderParams,
): Promise<OrderDetailDto> {
  const created = await db.transaction(async (tx) => {
    // Сериализуем создание заказов компании: гоночный requestId обрабатывается
    // последовательно (второй видит существующий заказ).
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`orders:${params.companyId}`}))`);

    const existingRows = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.companyId, params.companyId), eq(orders.requestId, params.requestId)))
      .limit(1);
    const existing = existingRows[0];

    if (existing !== undefined) {
      if (existing.clientId !== params.clientId) {
        throw requestIdConflict('requestId уже использован для другого состава заказа');
      }

      return { orderId: existing.id, wasCreated: false };
    }

    const cartRows = await tx
      .select()
      .from(carts)
      .where(and(eq(carts.companyId, params.companyId), eq(carts.userId, params.userId)))
      .limit(1);
    let cart = cartRows[0];

    if (cart === undefined) {
      const createdCarts = await tx.insert(carts).values({ companyId: params.companyId, userId: params.userId }).returning();
      cart = createdCarts[0];

      if (cart === undefined) {
        throw new Error('Не удалось создать корзину');
      }
    }

    const cartRowsItems = await tx
      .select()
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id))
      .orderBy(asc(cartItems.position));

    if (cartRowsItems.length === 0) {
      throw new AppError('CART_EMPTY', 'Корзина пуста: добавьте позиции перед оформлением', 400);
    }

    let selectedRows = cartRowsItems;
    if (params.cartItemIds !== undefined) {
      const wanted = new Set(params.cartItemIds);
      if (wanted.size === 0) {
        throw new ValidationError('Выберите хотя бы одну позицию корзины');
      }
      selectedRows = cartRowsItems.filter((row) => wanted.has(row.id));
      if (selectedRows.length !== wanted.size) {
        throw new ValidationError('Часть выбранных позиций уже отсутствует в корзине');
      }
    }

    const clientRows = await tx
      .select()
      .from(clients)
      .where(and(eq(clients.id, params.clientId), eq(clients.companyId, params.companyId)))
      .limit(1);
    const client = clientRows[0];

    if (client === undefined) {
      throw new NotFoundError('Клиент не найден');
    }

    const snapshots = selectedRows.map((row, index) => {
      const retailLine = lineKopecks(row.qty, row.retailPriceKopecks);
      const purchaseLine =
        row.purchasePriceKopecks === null ? null : lineKopecks(row.qty, row.purchasePriceKopecks);

      return {
        position: index + 1,
        supplierId: row.supplierId,
        brand: row.brand,
        article: row.article,
        name: row.name,
        qty: row.qty,
        purchasePriceKopecks: row.purchasePriceKopecks,
        retailPriceKopecks: row.retailPriceKopecks,
        marginKopecks:
          row.purchasePriceKopecks === null ? null : row.retailPriceKopecks - row.purchasePriceKopecks,
        deliveryDays: row.deliveryDays,
        isOriginal: row.isOriginal,
        quoteOfferId: row.quoteOfferId,
        retailLine,
        purchaseLine,
      };
    });

    const totalRetail = sumKopecksSafe(snapshots.map((item) => item.retailLine));
    const allPurchaseKnown = snapshots.every((item) => item.purchaseLine !== null);
    const totalPurchase = allPurchaseKnown
      ? sumKopecksSafe(snapshots.map((item) => item.purchaseLine ?? 0))
      : null;

    const orderRows = await tx
      .insert(orders)
      .values({
        companyId: params.companyId,
        clientId: client.id,
        clientName: client.name,
        clientPhone: client.phone,
        clientEmail: client.email,
        status: 'draft',
        totalRetailKopecks: totalRetail,
        totalPurchaseKopecks: totalPurchase,
        comment: params.comment ?? null,
        requestId: params.requestId,
      })
      .returning();
    const order = orderRows[0];

    if (order === undefined) {
      throw new Error('Не удалось создать заказ');
    }

    const itemRows = await tx
      .insert(orderItems)
      .values(
        snapshots.map((item) => ({
          orderId: order.id,
          position: item.position,
          supplierId: item.supplierId,
          brand: item.brand,
          article: item.article,
          name: item.name,
          qty: item.qty,
          purchasePriceKopecks: item.purchasePriceKopecks,
          retailPriceKopecks: item.retailPriceKopecks,
          marginKopecks: item.marginKopecks,
          deliveryDays: item.deliveryDays,
          isOriginal: item.isOriginal,
          quoteOfferId: item.quoteOfferId,
        })),
      )
      .returning();

    const receiptRows = await tx
      .insert(receipts)
      .values({ companyId: params.companyId, orderId: order.id, status: 'draft' })
      .returning();
    const receipt = receiptRows[0];

    if (receipt === undefined) {
      throw new Error('Не удалось создать черновик приёмки');
    }

    // RETURNING не гарантирует порядок, а приёмка должна идти по позициям заказа.
    const orderedItemRows = [...itemRows].sort((left, right) => left.position - right.position);

    await tx.insert(receiptItems).values(
      orderedItemRows.map((item) => ({
        receiptId: receipt.id,
        orderItemId: item.id,
        qtyExpected: item.qty,
        qtyReceived: 0,
        purchasePriceKopecks: item.purchasePriceKopecks ?? 0,
      })),
    );

    await tx.insert(orderStatusHistory).values({
      orderId: order.id,
      fromStatus: null,
      toStatus: 'draft',
      reason: 'Заказ создан из корзины',
      actorUserId: params.userId,
    });

    if (params.cartItemIds === undefined) {
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    } else {
      await tx.delete(cartItems).where(inArray(cartItems.id, selectedRows.map((row) => row.id)));
    }
    await tx.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cart.id));

    return { orderId: order.id, wasCreated: true };
  });

  const detail = await getOrderDetail(db, {
    companyId: params.companyId,
    orderId: created.orderId,
    role: params.role,
    canSeePurchase: params.canSeePurchase,
  });

  if (detail === null) {
    throw new NotFoundError('Заказ не найден после создания');
  }

  if (created.wasCreated) {
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'order.created',
      entity: 'order',
      entityId: detail.id,
      metadata: {
        number: detail.number,
        totalRetailKopecks: detail.totalRetailKopecks,
        items: detail.items.length,
        requestId: params.requestId,
      },
    });
  }

  return detail;
}

export interface ListOrdersParams {
  readonly status?: string;
  readonly search?: string;
  readonly limit: number;
}

export async function listOrders(
  db: Database,
  companyId: string,
  params: ListOrdersParams,
  canSeePurchase: boolean,
): Promise<OrderSummaryDto[]> {
  const conditions: ReturnType<typeof eq>[] = [eq(orders.companyId, companyId)];

  if (params.status !== undefined) {
    conditions.push(eq(orders.status, params.status));
  }

  const search = params.search?.trim();

  if (search !== undefined && search.length > 0) {
    const pattern = `%${search.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    conditions.push(
      sql`(${orders.number}::text ilike ${pattern} or ${orders.clientName} ilike ${pattern} or ${orders.clientPhone} ilike ${pattern})` as ReturnType<typeof eq>,
    );
  }

  const rows = await db
    .select()
    .from(orders)
    .where(and(...conditions))
    .orderBy(desc(orders.createdAt))
    .limit(params.limit);

  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    clientId: row.clientId,
    clientName: row.clientName,
    clientPhone: row.clientPhone,
    status: row.status,
    totalRetailKopecks: row.totalRetailKopecks,
    ...(canSeePurchase && row.totalPurchaseKopecks !== null
      ? { totalPurchaseKopecks: row.totalPurchaseKopecks }
      : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    version: row.version,
  }));
}

export interface ChangeOrderStatusParams {
  readonly companyId: string;
  readonly userId: string;
  readonly role: Role;
  readonly orderId: string;
  readonly to: string;
  readonly reason?: string;
  readonly expectedVersion?: number;
  readonly canSeePurchase: boolean;
}

export async function changeOrderStatus(
  db: Database,
  params: ChangeOrderStatusParams,
): Promise<OrderDetailDto> {
  const order = await getOrderRow(db, params.companyId, params.orderId);

  if (order === undefined) {
    throw new NotFoundError('Заказ не найден');
  }

  if (params.expectedVersion !== undefined && params.expectedVersion !== order.version) {
    throw versionConflict('Заказ изменён другим пользователем: обновите карточку');
  }

  if (params.to === 'supplier_ordered') {
    throw invalidTransition(
      'Переход в supplier_ordered выполняется созданием заказа поставщику (POST /orders/:id/supplier-orders)',
    );
  }

  if (params.to === 'received' || params.to === 'ready' || params.to === 'issued') {
    throw invalidTransition('Этот переход выполняется складскими операциями (приёмка/выдача)');
  }

  if (params.to === 'cancelled') {
    if (!['draft', 'confirmed', 'supplier_ordered'].includes(order.status)) {
      throw invalidTransition(`Из статуса «${order.status}» отмена недоступна`);
    }

    if (params.reason === undefined || params.reason.trim().length === 0) {
      throw new ValidationError('Укажите причину отмены');
    }
  } else if (params.to === 'confirmed') {
    if (order.status !== 'draft') {
      throw invalidTransition(`Подтвердить можно только черновик, текущий статус «${order.status}»`);
    }
  } else if (params.to !== order.status) {
    throw invalidTransition(`Переход «${order.status}» → «${params.to}» недопустим`);
  }

  const updated = await db.transaction(async (tx) => {
    const rows = await tx
      .update(orders)
      .set({
        status: params.to,
        cancelReason: params.to === 'cancelled' ? params.reason ?? null : order.cancelReason,
        version: order.version + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(orders.id, order.id),
          eq(orders.companyId, params.companyId),
          eq(orders.version, order.version),
        ),
      )
      .returning();
    const next = rows[0];

    if (next === undefined) {
      throw versionConflict('Заказ уже изменён: обновите карточку');
    }

    await tx.insert(orderStatusHistory).values({
      orderId: order.id,
      fromStatus: order.status,
      toStatus: params.to,
      reason: params.reason ?? null,
      actorUserId: params.userId,
    });

    return next;
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: params.to === 'cancelled' ? 'order.cancelled' : 'order.status_changed',
    entity: 'order',
    entityId: order.id,
    metadata: { from: order.status, to: updated.status, reason: params.reason ?? null },
  });

  const detail = await getOrderDetail(db, {
    companyId: params.companyId,
    orderId: order.id,
    role: params.role,
    canSeePurchase: params.canSeePurchase,
  });

  if (detail === null) {
    throw new NotFoundError('Заказ не найден');
  }

  return detail;
}

export async function cancelOrder(
  db: Database,
  params: Omit<ChangeOrderStatusParams, 'to'> & { readonly reason: string },
): Promise<OrderDetailDto> {
  return changeOrderStatus(db, { ...params, to: 'cancelled' });
}

/** Состав заказа редактируется до приёмки, цена — до выдачи; оплат/возвратов быть не должно. */
export const ORDER_EDITABLE_STATUSES = ['draft', 'confirmed', 'supplier_ordered'] as const;
/** Цену можно править и после приёмки — до выдачи и до оплаты. */
export const ORDER_PRICE_EDITABLE_STATUSES = [
  'draft',
  'confirmed',
  'supplier_ordered',
  'received',
  'ready',
] as const;

export interface OrderLineInput {
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly qty: number;
  readonly retailPriceKopecks: number;
  readonly purchasePriceKopecks?: number | null;
  readonly deliveryDays?: number;
  readonly isOriginal?: boolean;
}

export interface OrderEditParams {
  readonly companyId: string;
  readonly userId: string;
  readonly role: Role;
  readonly orderId: string;
  readonly expectedVersion: number;
  readonly canSeePurchase: boolean;
}

/**
 * Загружает заказ и проверяет, что правка допустима.
 * `price` — только розница: разрешена и после приёмки; `composition` — количество/состав.
 */
async function loadOrderForEdit(
  db: Database,
  params: Pick<OrderEditParams, 'companyId' | 'orderId' | 'expectedVersion'>,
  mode: 'composition' | 'price',
): Promise<Order> {
  const order = await getOrderRow(db, params.companyId, params.orderId);

  if (order === undefined) {
    throw new NotFoundError('Заказ не найден');
  }

  if (params.expectedVersion !== order.version) {
    throw versionConflict('Заказ изменён другим пользователем: обновите карточку');
  }

  const allowed: readonly string[] = mode === 'price' ? ORDER_PRICE_EDITABLE_STATUSES : ORDER_EDITABLE_STATUSES;

  if (!allowed.includes(order.status)) {
    throw invalidTransition(
      mode === 'price'
        ? `Цену можно менять до выдачи заказа, текущий статус «${order.status}»`
        : `Состав заказа меняется до приёмки товара, текущий статус «${order.status}»`,
    );
  }

  if (mode === 'composition') {
    const receivedReceiptRows = await db
      .select({ id: receipts.id })
      .from(receipts)
      .where(and(eq(receipts.orderId, order.id), eq(receipts.status, 'received')))
      .limit(1);

    if (receivedReceiptRows[0] !== undefined) {
      throw invalidTransition('Товар уже принят на склад: количество и состав заказа не меняются');
    }
  }

  const balance = await loadOrderBalance(db, params.companyId, order.id, order.totalRetailKopecks);

  if (balance.paidKopecks > 0 || balance.refundedKopecks > 0) {
    throw invalidTransition('По заказу есть оплата или возврат: сначала отмените платёж, затем меняйте заказ');
  }

  return order;
}

/** Пересчитывает суммы заказа по позициям и поднимает версию. */
async function recalculateOrderTotals(
  tx: Tx,
  order: Order,
  companyId: string,
): Promise<{ readonly totalRetailKopecks: number; readonly totalPurchaseKopecks: number | null }> {
  const rows = await tx
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id))
    .orderBy(asc(orderItems.position));

  const totalRetailKopecks = sumKopecksSafe(
    rows.map((row) => lineKopecks(row.qty, row.retailPriceKopecks)),
  );
  const allPurchaseKnown = rows.every((row) => row.purchasePriceKopecks !== null);
  const totalPurchaseKopecks = allPurchaseKnown
    ? sumKopecksSafe(rows.map((row) => lineKopecks(row.qty, row.purchasePriceKopecks ?? 0)))
    : null;

  const updated = await tx
    .update(orders)
    .set({
      totalRetailKopecks,
      totalPurchaseKopecks,
      version: order.version + 1,
      updatedAt: new Date(),
    })
    .where(and(eq(orders.id, order.id), eq(orders.companyId, companyId), eq(orders.version, order.version)))
    .returning();

  if (updated[0] === undefined) {
    throw versionConflict('Заказ уже изменён: обновите карточку');
  }

  return { totalRetailKopecks, totalPurchaseKopecks };
}

async function loadOrderDetailOrThrow(
  db: Database,
  params: Pick<OrderEditParams, 'companyId' | 'orderId' | 'role' | 'canSeePurchase'>,
): Promise<OrderDetailDto> {
  const detail = await getOrderDetail(db, {
    companyId: params.companyId,
    orderId: params.orderId,
    role: params.role,
    canSeePurchase: params.canSeePurchase,
  });

  if (detail === null) {
    throw new NotFoundError('Заказ не найден');
  }

  return detail;
}

export interface UpdateOrderItemParams extends OrderEditParams {
  readonly itemId: string;
  /** Новое количество; не передано — не меняется. */
  readonly qty?: number;
  /** Новая розница за единицу; не передано — не меняется. */
  readonly retailPriceKopecks?: number;
  readonly reason?: string;
}

/** Меняет количество и/или розничную цену позиции, синхронизируя приёмку. */
export async function updateOrderItem(
  db: Database,
  params: UpdateOrderItemParams,
): Promise<OrderDetailDto> {
  if (params.qty === undefined && params.retailPriceKopecks === undefined) {
    throw new ValidationError('Укажите количество и/или розничную цену');
  }

  if (params.qty !== undefined && (!Number.isInteger(params.qty) || params.qty < 1 || params.qty > 1_000)) {
    throw new ValidationError('Количество — целое число от 1 до 1000');
  }

  if (
    params.retailPriceKopecks !== undefined &&
    (!Number.isSafeInteger(params.retailPriceKopecks) || params.retailPriceKopecks < 0)
  ) {
    throw new ValidationError('Цена должна быть целым числом копеек не меньше нуля');
  }

  const order = await loadOrderForEdit(db, params, params.qty === undefined ? 'price' : 'composition');
  const items = await getOrderItems(db, order.id);
  const item = items.find((row) => row.id === params.itemId);

  if (item === undefined) {
    throw new NotFoundError('Позиция заказа не найдена');
  }

  const nextQty = params.qty ?? item.qty;
  const nextPrice = params.retailPriceKopecks ?? item.retailPriceKopecks;
  const nextMargin = item.purchasePriceKopecks === null ? null : nextPrice - item.purchasePriceKopecks;

  const totals = await db.transaction(async (tx) => {
    const updated = await tx
      .update(orderItems)
      .set({ qty: nextQty, retailPriceKopecks: nextPrice, marginKopecks: nextMargin })
      .where(and(eq(orderItems.id, item.id), eq(orderItems.orderId, order.id)))
      .returning();

    if (updated[0] === undefined) {
      throw new NotFoundError('Позиция заказа не найдена');
    }

    if (nextQty !== item.qty) {
      // Приёмка ещё черновик: ожидаемое количество следует за заказом.
      await tx
        .update(receiptItems)
        .set({ qtyExpected: nextQty })
        .where(and(eq(receiptItems.orderItemId, item.id), sql`${receiptItems.qtyReceived} = 0`));
    }

    return recalculateOrderTotals(tx, order, params.companyId);
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'order.item_changed',
    entity: 'order',
    entityId: order.id,
    metadata: {
      number: order.number,
      itemId: item.id,
      brand: item.brand,
      article: item.article,
      fromQty: item.qty,
      toQty: nextQty,
      fromPriceKopecks: item.retailPriceKopecks,
      toPriceKopecks: nextPrice,
      fromTotalKopecks: order.totalRetailKopecks,
      toTotalKopecks: totals.totalRetailKopecks,
      reason: params.reason ?? null,
    },
  });

  return loadOrderDetailOrThrow(db, params);
}

export interface AddOrderItemParams extends OrderEditParams {
  readonly input: OrderLineInput;
}

/** Добавляет ручную позицию в существующий заказ (до приёмки и оплаты). */
export async function addOrderItem(
  db: Database,
  params: AddOrderItemParams,
): Promise<OrderDetailDto> {
  const input = params.input;
  const brand = input.brand.trim();
  const article = input.article.trim();
  const name = input.name.trim();

  if (brand.length === 0 || brand.length > 200) {
    throw new ValidationError('Бренд — от 1 до 200 символов');
  }

  if (article.length === 0 || article.length > 256) {
    throw new ValidationError('Артикул — от 1 до 256 символов');
  }

  if (name.length === 0 || name.length > 1_000) {
    throw new ValidationError('Название — от 1 до 1000 символов');
  }

  if (!Number.isInteger(input.qty) || input.qty < 1 || input.qty > 1_000) {
    throw new ValidationError('Количество — целое число от 1 до 1000');
  }

  if (!Number.isSafeInteger(input.retailPriceKopecks) || input.retailPriceKopecks < 0) {
    throw new ValidationError('Цена должна быть целым числом копеек не меньше нуля');
  }

  const purchasePriceKopecks = input.purchasePriceKopecks ?? null;

  if (purchasePriceKopecks !== null && (!Number.isSafeInteger(purchasePriceKopecks) || purchasePriceKopecks < 0)) {
    throw new ValidationError('Закупочная цена — целое число копеек не меньше нуля');
  }

  const deliveryDays = input.deliveryDays ?? 0;

  if (!Number.isInteger(deliveryDays) || deliveryDays < 0 || deliveryDays > 365) {
    throw new ValidationError('Срок поставки — целое число дней от 0 до 365');
  }

  const order = await loadOrderForEdit(db, params, 'composition');
  const marginKopecks =
    purchasePriceKopecks === null ? null : input.retailPriceKopecks - purchasePriceKopecks;

  const totals = await db.transaction(async (tx) => {
    const positions = await tx
      .select({ maxPosition: sql<number>`coalesce(max(${orderItems.position}), 0)::int` })
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));
    const nextPosition = (positions[0]?.maxPosition ?? 0) + 1;

    const inserted = await tx
      .insert(orderItems)
      .values({
        orderId: order.id,
        position: nextPosition,
        supplierId: null,
        brand,
        article,
        name,
        qty: input.qty,
        purchasePriceKopecks,
        retailPriceKopecks: input.retailPriceKopecks,
        marginKopecks,
        deliveryDays,
        isOriginal: input.isOriginal ?? false,
        quoteOfferId: null,
      })
      .returning();
    const item = inserted[0];

    if (item === undefined) {
      throw new Error('Не удалось добавить позицию');
    }

    const receiptRows = await tx
      .select()
      .from(receipts)
      .where(and(eq(receipts.orderId, order.id), eq(receipts.companyId, params.companyId)))
      .limit(1);
    const receipt = receiptRows[0];

    if (receipt !== undefined) {
      await tx.insert(receiptItems).values({
        receiptId: receipt.id,
        orderItemId: item.id,
        qtyExpected: input.qty,
        qtyReceived: 0,
        purchasePriceKopecks: purchasePriceKopecks ?? 0,
      });
    }

    return { item, ...(await recalculateOrderTotals(tx, order, params.companyId)) };
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'order.item_added',
    entity: 'order',
    entityId: order.id,
    metadata: {
      number: order.number,
      itemId: totals.item.id,
      brand,
      article,
      qty: input.qty,
      retailPriceKopecks: input.retailPriceKopecks,
      fromTotalKopecks: order.totalRetailKopecks,
      toTotalKopecks: totals.totalRetailKopecks,
    },
  });

  return loadOrderDetailOrThrow(db, params);
}

export interface RemoveOrderItemParams extends OrderEditParams {
  readonly itemId: string;
  readonly reason?: string;
}

/** Удаляет позицию из заказа (последнюю позицию удалить нельзя). */
export async function removeOrderItem(
  db: Database,
  params: RemoveOrderItemParams,
): Promise<OrderDetailDto> {
  const order = await loadOrderForEdit(db, params, 'composition');
  const items = await getOrderItems(db, order.id);
  const item = items.find((row) => row.id === params.itemId);

  if (item === undefined) {
    throw new NotFoundError('Позиция заказа не найдена');
  }

  if (items.length <= 1) {
    throw new ValidationError('В заказе должна остаться хотя бы одна позиция');
  }

  const totals = await db.transaction(async (tx) => {
    await tx.delete(receiptItems).where(eq(receiptItems.orderItemId, item.id));
    const deleted = await tx
      .delete(orderItems)
      .where(and(eq(orderItems.id, item.id), eq(orderItems.orderId, order.id)))
      .returning();

    if (deleted[0] === undefined) {
      throw new NotFoundError('Позиция заказа не найдена');
    }

    return recalculateOrderTotals(tx, order, params.companyId);
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'order.item_removed',
    entity: 'order',
    entityId: order.id,
    metadata: {
      number: order.number,
      itemId: item.id,
      brand: item.brand,
      article: item.article,
      qty: item.qty,
      retailPriceKopecks: item.retailPriceKopecks,
      fromTotalKopecks: order.totalRetailKopecks,
      toTotalKopecks: totals.totalRetailKopecks,
      reason: params.reason ?? null,
    },
  });

  return loadOrderDetailOrThrow(db, params);
}

/** Ошибка уникальности requestId при гонке (на случай обхода advisory lock). */
export function isRequestIdRace(error: unknown): boolean {
  return isUniqueViolation(error);
}
