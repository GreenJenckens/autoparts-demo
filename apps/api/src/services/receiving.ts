import { AppError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Database, Order, Receipt, ReceiptItem } from '@autopartsdemo/db';
import {
  lots,
  orderItems,
  orderStatusHistory,
  orders,
  receiptItems,
  receipts,
  reservations,
  stockMovements,
  users,
} from '@autopartsdemo/db';
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';

import { invalidTransition, versionConflict } from '../lib/orders.js';
import { writeAudit } from './audit.js';
import { getOrderDetail, getOrderRow } from './orders.js';

export interface ReceiptQueueItemDto {
  readonly id: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly clientName: string;
  readonly status: string;
  readonly version: number;
  readonly itemCount: number;
  readonly qtyExpected: number;
  readonly qtyReceived: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ReceiptLineDto {
  readonly id: string;
  readonly orderItemId: string;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly qtyExpected: number;
  readonly qtyReceived: number;
}

export interface ReceiptDetailDto {
  readonly id: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly clientName: string;
  readonly status: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly items: readonly ReceiptLineDto[];
}

export interface ReceiveResult {
  readonly receipt: ReceiptDetailDto;
  readonly order: { readonly id: string; readonly status: string; readonly version: number };
}

export interface ReceiveItemInput {
  readonly receiptItemId: string;
  readonly qty: number;
}

export interface LotDto {
  readonly id: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly orderItemId: string;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly warehouseCode: string;
  readonly qtyReceived: number;
  readonly qtyRemaining: number;
  readonly createdAt: string;
}

export interface MovementDto {
  readonly id: string;
  readonly kind: string;
  readonly qty: number;
  readonly warehouseCode: string;
  readonly lotId: string | null;
  readonly orderId: string | null;
  readonly orderNumber: number | null;
  readonly orderItemId: string | null;
  readonly reason: string | null;
  readonly actor: { readonly id: string; readonly name: string } | null;
  readonly createdAt: string;
}

async function requireReceipt(
  db: Database,
  companyId: string,
  receiptId: string,
): Promise<Receipt> {
  const rows = await db
    .select()
    .from(receipts)
    .where(and(eq(receipts.id, receiptId), eq(receipts.companyId, companyId)))
    .limit(1);
  const receipt = rows[0];

  if (receipt === undefined) {
    throw new NotFoundError('Приёмка не найдена');
  }

  return receipt;
}

async function loadReceiptLines(db: Database, receiptId: string): Promise<ReceiptLineDto[]> {
  const rows = await db
    .select({ item: receiptItems, orderItem: orderItems })
    .from(receiptItems)
    .innerJoin(orderItems, eq(receiptItems.orderItemId, orderItems.id))
    .where(eq(receiptItems.receiptId, receiptId))
    .orderBy(asc(orderItems.position));

  return rows.map((row) => ({
    id: row.item.id,
    orderItemId: row.item.orderItemId,
    brand: row.orderItem.brand,
    article: row.orderItem.article,
    name: row.orderItem.name,
    qtyExpected: row.item.qtyExpected,
    qtyReceived: row.item.qtyReceived,
  }));
}

export async function toReceiptDetail(db: Database, receipt: Receipt): Promise<ReceiptDetailDto> {
  const orderRows = await db.select().from(orders).where(eq(orders.id, receipt.orderId)).limit(1);
  const order = orderRows[0];
  const items = await loadReceiptLines(db, receipt.id);

  return {
    id: receipt.id,
    orderId: receipt.orderId,
    orderNumber: order?.number ?? 0,
    clientName: order?.clientName ?? '',
    status: receipt.status,
    version: receipt.version,
    createdAt: receipt.createdAt.toISOString(),
    updatedAt: receipt.updatedAt.toISOString(),
    items,
  };
}

export async function listReceipts(
  db: Database,
  companyId: string,
  status: string | undefined,
  limit: number,
): Promise<ReceiptQueueItemDto[]> {
  const conditions = [eq(receipts.companyId, companyId)];

  if (status !== undefined) {
    conditions.push(eq(receipts.status, status));
  }

  const rows = await db
    .select({ receipt: receipts, order: orders })
    .from(receipts)
    .innerJoin(orders, eq(receipts.orderId, orders.id))
    .where(and(...conditions))
    .orderBy(asc(receipts.createdAt))
    .limit(limit);

  const result: ReceiptQueueItemDto[] = [];

  for (const row of rows) {
    const aggregate = await db
      .select({
        itemCount: sql<number>`count(*)::int`,
        qtyExpected: sql<number>`coalesce(sum(${receiptItems.qtyExpected}), 0)::int`,
        qtyReceived: sql<number>`coalesce(sum(${receiptItems.qtyReceived}), 0)::int`,
      })
      .from(receiptItems)
      .where(eq(receiptItems.receiptId, row.receipt.id));

    result.push({
      id: row.receipt.id,
      orderId: row.receipt.orderId,
      orderNumber: row.order.number,
      clientName: row.order.clientName,
      status: row.receipt.status,
      version: row.receipt.version,
      itemCount: aggregate[0]?.itemCount ?? 0,
      qtyExpected: aggregate[0]?.qtyExpected ?? 0,
      qtyReceived: aggregate[0]?.qtyReceived ?? 0,
      createdAt: row.receipt.createdAt.toISOString(),
      updatedAt: row.receipt.updatedAt.toISOString(),
    });
  }

  return result;
}

export async function getReceiptDetail(
  db: Database,
  companyId: string,
  receiptId: string,
): Promise<ReceiptDetailDto> {
  return toReceiptDetail(db, await requireReceipt(db, companyId, receiptId));
}

/**
 * Приёмка партии: qty ≤ expected−received; создаёт партию, резерв (=принятому)
 * и движение receipt_in; статусы приёмки и заказа обновляются в транзакции.
 */
export async function receiveReceipt(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly receiptId: string;
    readonly items: readonly ReceiveItemInput[];
    readonly expectedVersion: number;
  },
): Promise<ReceiveResult> {
  const result = await db.transaction(async (tx) => {
    const receiptRows = await tx
      .select()
      .from(receipts)
      .where(and(eq(receipts.id, params.receiptId), eq(receipts.companyId, params.companyId)))
      .for('update')
      .limit(1);
    const receipt = receiptRows[0];

    if (receipt === undefined) {
      throw new NotFoundError('Приёмка не найдена');
    }

    if (receipt.status === 'received' || receipt.status === 'cancelled') {
      throw invalidTransition(`Приёмка уже в статусе «${receipt.status}»`);
    }

    if (params.expectedVersion !== receipt.version) {
      throw versionConflict('Приёмка изменена другим пользователем: обновите данные');
    }

    const receiptItemRows = await tx
      .select()
      .from(receiptItems)
      .where(eq(receiptItems.receiptId, receipt.id));
    const byId = new Map(receiptItemRows.map((row) => [row.id, row]));

    const orderRows = await tx.select().from(orders).where(eq(orders.id, receipt.orderId)).limit(1);
    const order = orderRows[0];

    if (order === undefined) {
      throw new NotFoundError('Заказ не найден');
    }

    const now = new Date();
    const orderItemRows = await tx
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));
    const orderItemById = new Map(orderItemRows.map((row) => [row.id, row]));

    // Повтор одной позиции в одном запросе создал бы несколько партий/резервов/движений,
    // тогда как qtyReceived считается от одного исходного значения (A01). Отклоняем атомарно.
    const seenReceiptItemIds = new Set<string>();
    for (const input of params.items) {
      if (seenReceiptItemIds.has(input.receiptItemId)) {
        throw new ValidationError('Позиция приёмки указана в запросе несколько раз');
      }
      seenReceiptItemIds.add(input.receiptItemId);
    }

    for (const input of params.items) {
      const receiptItem = byId.get(input.receiptItemId);

      if (receiptItem === undefined) {
        throw new ValidationError('Позиция приёмки не найдена');
      }

      const remaining = receiptItem.qtyExpected - receiptItem.qtyReceived;

      if (input.qty > remaining) {
        throw new AppError(
          'QTY_EXCEEDS_EXPECTED',
          `Нельзя принять ${input.qty}: осталось принять ${remaining}`,
          409,
        );
      }

      const orderItem = orderItemById.get(receiptItem.orderItemId);

      if (orderItem === undefined) {
        throw new ValidationError('Позиция заказа не найдена');
      }

      const lotRows = await tx
        .insert(lots)
        .values({
          companyId: params.companyId,
          receiptItemId: receiptItem.id,
          orderItemId: receiptItem.orderItemId,
          qtyReceived: input.qty,
          qtyRemaining: input.qty,
          purchasePriceKopecks: receiptItem.purchasePriceKopecks,
        })
        .returning();
      const lot = lotRows[0];

      if (lot === undefined) {
        throw new Error('Не удалось создать партию');
      }

      await tx.insert(reservations).values({
        companyId: params.companyId,
        orderItemId: receiptItem.orderItemId,
        lotId: lot.id,
        qty: input.qty,
        status: 'active',
      });

      await tx.insert(stockMovements).values({
        companyId: params.companyId,
        kind: 'receipt_in',
        lotId: lot.id,
        orderId: order.id,
        orderItemId: receiptItem.orderItemId,
        qty: input.qty,
        warehouseCode: 'transit',
        actorUserId: params.userId,
        reason: 'Приёмка партии',
      });

      await tx
        .update(receiptItems)
        .set({ qtyReceived: receiptItem.qtyReceived + input.qty })
        .where(eq(receiptItems.id, receiptItem.id));
    }

    const updatedItems = await tx
      .select()
      .from(receiptItems)
      .where(eq(receiptItems.receiptId, receipt.id));
    const fullyReceived = updatedItems.every((row) => row.qtyReceived === row.qtyExpected);
    const anyReceived = updatedItems.some((row) => row.qtyReceived > 0);
    const receiptStatus = fullyReceived ? 'received' : anyReceived ? 'partially_received' : 'draft';

    const updatedReceiptRows = await tx
      .update(receipts)
      .set({ status: receiptStatus, version: receipt.version + 1, updatedAt: now })
      .where(eq(receipts.id, receipt.id))
      .returning();
    const updatedReceipt = updatedReceiptRows[0];

    if (updatedReceipt === undefined) {
      throw new Error('Не удалось обновить приёмку');
    }

    // supplier_ordered/confirmed → received при первой приёмке; received → ready, когда всё принято.
    // confirmed — заказ без закупки у поставщика (позиции введены вручную): приёмка на склад
    // всё равно должна двигать статус, иначе заказ навсегда остаётся «Подтверждён».
    let orderStatus = order.status;
    let orderVersion = order.version;

    if (orderStatus === 'supplier_ordered' || orderStatus === 'confirmed') {
      const fromStatus = orderStatus;
      orderStatus = 'received';
      orderVersion += 1;
      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus,
        toStatus: 'received',
        reason: fromStatus === 'confirmed' ? 'Приёмка по заказу без закупки' : 'Первая приёмка по заказу',
        actorUserId: params.userId,
      });
    }

    if (orderStatus === 'received' && fullyReceived) {
      orderStatus = 'ready';
      orderVersion += 1;
      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: 'received',
        toStatus: 'ready',
        reason: 'Все позиции приняты',
        actorUserId: params.userId,
      });
    }

    if (orderStatus !== order.status) {
      await tx
        .update(orders)
        .set({ status: orderStatus, version: orderVersion, updatedAt: now })
        .where(and(eq(orders.id, order.id), eq(orders.companyId, params.companyId)));
    }

    return { receipt: updatedReceipt, orderId: order.id, orderStatus, orderVersion };
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'receipt.received',
    entity: 'receipt',
    entityId: result.receipt.id,
    metadata: {
      orderId: result.orderId,
      items: params.items.length,
      receiptStatus: result.receipt.status,
      orderStatus: result.orderStatus,
    },
  });

  return {
    receipt: await toReceiptDetail(db, result.receipt),
    order: { id: result.orderId, status: result.orderStatus, version: result.orderVersion },
  };
}

/** Партии с остатком > 0 (транзитный склад). */
export async function listLots(
  db: Database,
  companyId: string,
  limit: number,
): Promise<LotDto[]> {
  const rows = await db
    .select({ lot: lots, orderItem: orderItems, order: orders })
    .from(lots)
    .innerJoin(orderItems, eq(lots.orderItemId, orderItems.id))
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .where(and(eq(lots.companyId, companyId), gt(lots.qtyRemaining, 0)))
    .orderBy(asc(lots.createdAt))
    .limit(limit);

  return rows.map((row) => ({
    id: row.lot.id,
    orderId: row.order.id,
    orderNumber: row.order.number,
    orderItemId: row.lot.orderItemId,
    brand: row.orderItem.brand,
    article: row.orderItem.article,
    name: row.orderItem.name,
    warehouseCode: row.lot.warehouseCode,
    qtyReceived: row.lot.qtyReceived,
    qtyRemaining: row.lot.qtyRemaining,
    createdAt: row.lot.createdAt.toISOString(),
  }));
}

/** Append-only журнал движений склада (новые сверху). */
export async function listMovements(
  db: Database,
  companyId: string,
  limit: number,
): Promise<MovementDto[]> {
  const rows = await db
    .select({
      movement: stockMovements,
      order: orders,
      actorId: users.id,
      actorName: users.name,
    })
    .from(stockMovements)
    .leftJoin(orders, eq(stockMovements.orderId, orders.id))
    .leftJoin(users, eq(stockMovements.actorUserId, users.id))
    .where(eq(stockMovements.companyId, companyId))
    .orderBy(desc(stockMovements.createdAt))
    .limit(limit);

  return rows.map((row) => ({
    id: row.movement.id,
    kind: row.movement.kind,
    qty: row.movement.qty,
    warehouseCode: row.movement.warehouseCode,
    lotId: row.movement.lotId,
    orderId: row.movement.orderId,
    orderNumber: row.order?.number ?? null,
    orderItemId: row.movement.orderItemId,
    reason: row.movement.reason,
    actor:
      row.actorId === null || row.actorName === null
        ? null
        : { id: row.actorId, name: row.actorName },
    createdAt: row.movement.createdAt.toISOString(),
  }));
}

/** Проверка существования заказа компании (для маршрутов выдачи/возврата). */
export async function requireOrder(db: Database, companyId: string, orderId: string): Promise<Order> {
  const order = await getOrderRow(db, companyId, orderId);

  if (order === undefined) {
    throw new NotFoundError('Заказ не найден');
  }

  return order;
}

/** Полная карточка после складской операции (общий ответ API). */
export async function orderDetailAfter(
  db: Database,
  params: { companyId: string; orderId: string; role: Parameters<typeof getOrderDetail>[1]['role']; canSeePurchase: boolean },
) {
  const detail = await getOrderDetail(db, params);

  if (detail === null) {
    throw new NotFoundError('Заказ не найден');
  }

  return detail;
}
