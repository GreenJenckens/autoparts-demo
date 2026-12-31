import { AppError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Role } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import {
  issueItems,
  issues,
  lots,
  orderItems,
  orders,
  returnItems,
  returns,
  stockMovements,
} from '@autopartsdemo/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { invalidTransition } from '../lib/orders.js';
import { writeAudit } from './audit.js';
import { getOrderDetail, type OrderDetailDto } from './orders.js';

export interface ReturnRequestItem {
  readonly orderItemId: string;
  readonly qty: number;
}

export interface ReturnDocDto {
  readonly id: string;
  readonly number: number;
  readonly kind: 'customer' | 'supplier';
  readonly status: string;
  readonly reason: string;
  readonly amountKopecks: number | null;
  readonly supplierId: string | null;
  readonly createdAt: string;
  readonly items: readonly {
    readonly orderItemId: string;
    readonly lotId: string | null;
    readonly qty: number;
  }[];
}

async function toReturnDoc(
  db: Database,
  row: typeof returns.$inferSelect,
): Promise<ReturnDocDto> {
  const items = await db.select().from(returnItems).where(eq(returnItems.returnId, row.id));

  return {
    id: row.id,
    number: row.number,
    kind: row.kind as 'customer' | 'supplier',
    status: row.status,
    reason: row.reason,
    amountKopecks: row.amountKopecks,
    supplierId: row.supplierId,
    createdAt: row.createdAt.toISOString(),
    items: items.map((item) => ({
      orderItemId: item.orderItemId,
      lotId: item.lotId,
      qty: item.qty,
    })),
  };
}

export async function listReturns(
  db: Database,
  companyId: string,
  orderId: string,
): Promise<ReturnDocDto[]> {
  const orderRows = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.companyId, companyId)))
    .limit(1);

  if (orderRows.length === 0) {
    throw new NotFoundError('Заказ не найден');
  }

  const rows = await db.select().from(returns).where(eq(returns.orderId, orderId)).orderBy(asc(returns.createdAt));

  const result: ReturnDocDto[] = [];

  for (const row of rows) {
    result.push(await toReturnDoc(db, row));
  }

  return result;
}

/** Возврат покупателя: только выданное и ещё не возвращённое количество. */
export async function returnToCustomer(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly role: Role;
    readonly orderId: string;
    readonly items: readonly ReturnRequestItem[];
    readonly reason: string;
    readonly canSeePurchase: boolean;
  },
): Promise<OrderDetailDto> {
  const returnId = await db.transaction(async (tx) => {
    const orderRows = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, params.orderId), eq(orders.companyId, params.companyId)))
      .for('update')
      .limit(1);
    const order = orderRows[0];

    if (order === undefined) {
      throw new NotFoundError('Заказ не найден');
    }

    if (order.status !== 'issued' && order.status !== 'ready') {
      throw invalidTransition('Возврат покупателя доступен только после выдачи');
    }

    const itemRows = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    const itemById = new Map(itemRows.map((row) => [row.id, row]));

    for (const item of params.items) {
      const orderItem = itemById.get(item.orderItemId);

      if (orderItem === undefined) {
        throw new ValidationError('Позиция не принадлежит заказу');
      }

      const returnable = orderItem.issuedQty - orderItem.returnedQty;

      if (item.qty > returnable) {
        throw new AppError(
          'QTY_EXCEEDS_ISSUED',
          `Нельзя вернуть ${item.qty}: выдано и не возвращено ${returnable}`,
          409,
        );
      }
    }

    // Резервируем количество по партиям из документов выдачи.
    const issueRows = await tx.select().from(issues).where(eq(issues.orderId, order.id));
    const issueIds = issueRows.map((row) => row.id);
    const issuedItems =
      issueIds.length === 0
        ? []
        : await tx.select().from(issueItems).where(inArray(issueItems.issueId, issueIds));
    // Для возврата покупателя учитываем только покупательские возвраты (A02):
    // возврат поставщику не должен уменьшать количество, доступное покупателю.
    const existingReturnRows = await tx
      .select({ id: returns.id })
      .from(returns)
      .where(and(eq(returns.orderId, order.id), eq(returns.kind, 'customer')));
    const existingReturnIds = existingReturnRows.map((row) => row.id);
    const alreadyReturnedByLot =
      existingReturnIds.length === 0
        ? []
        : await tx
            .select({ lotId: returnItems.lotId, qty: returnItems.qty })
            .from(returnItems)
            .where(inArray(returnItems.returnId, existingReturnIds));

    const returnedByLot = new Map<string, number>();
    for (const row of alreadyReturnedByLot) {
      if (row.lotId === null) continue;
      returnedByLot.set(row.lotId, (returnedByLot.get(row.lotId) ?? 0) + row.qty);
    }

    const returnRows = await tx
      .insert(returns)
      .values({
        companyId: params.companyId,
        orderId: order.id,
        kind: 'customer',
        status: 'completed',
        reason: params.reason,
        amountKopecks: 0,
        supplierId: null,
        actorUserId: params.userId,
      })
      .returning();
    const returnDoc = returnRows[0];

    if (returnDoc === undefined) {
      throw new Error('Не удалось создать возврат');
    }

    let amountKopecks = 0;

    for (const item of params.items) {
      const orderItem = itemById.get(item.orderItemId);
      if (orderItem === undefined) continue;

      let remaining = item.qty;
      // Агрегируем выданное по партиям: несколько документов выдачи могут
      // ссылаться на одну партию, возвращать нужно по суммарному количеству.
      const issuedByLot = new Map<string, number>();

      for (const row of issuedItems.filter((entry) => entry.orderItemId === item.orderItemId)) {
        issuedByLot.set(row.lotId, (issuedByLot.get(row.lotId) ?? 0) + row.qty);
      }

      for (const [lotId, issuedQty] of [...issuedByLot.entries()].sort((left, right) =>
        left[0].localeCompare(right[0]),
      )) {
        if (remaining === 0) break;

        const already = returnedByLot.get(lotId) ?? 0;
        const available = issuedQty - already;
        if (available <= 0) continue;

        const take = Math.min(available, remaining);
        const lotRows = await tx.select().from(lots).where(eq(lots.id, lotId)).for('update').limit(1);
        const lot = lotRows[0];

        if (lot === undefined) {
          throw new AppError('QTY_EXCEEDS_REMAINING', 'Партия не найдена', 409);
        }

        if (lot.qtyRemaining + take > lot.qtyReceived) {
          throw new AppError(
            'QTY_EXCEEDS_REMAINING',
            'Возврат превышает принятое в партию количество',
            409,
          );
        }

        await tx
          .update(lots)
          .set({ qtyRemaining: lot.qtyRemaining + take })
          .where(eq(lots.id, lot.id));
        await tx.insert(returnItems).values({
          returnId: returnDoc.id,
          orderItemId: item.orderItemId,
          lotId: lot.id,
          qty: take,
          purchasePriceKopecks: lot.purchasePriceKopecks,
        });
        await tx.insert(stockMovements).values({
          companyId: params.companyId,
          kind: 'return_in',
          lotId: lot.id,
          orderId: order.id,
          orderItemId: item.orderItemId,
          qty: take,
          actorUserId: params.userId,
          reason: `Возврат покупателя: ${params.reason}`,
        });

        amountKopecks += take * orderItem.retailPriceKopecks;
        returnedByLot.set(lot.id, already + take);
        remaining -= take;
      }

      if (remaining > 0) {
        throw new AppError(
          'QTY_EXCEEDS_ISSUED',
          'Недостаточно выданного количества для возврата',
          409,
        );
      }

      await tx
        .update(orderItems)
        .set({ returnedQty: sql`${orderItems.returnedQty} + ${item.qty}` })
        .where(eq(orderItems.id, item.orderItemId));
    }

    await tx
      .update(returns)
      .set({ amountKopecks })
      .where(eq(returns.id, returnDoc.id));
    await tx
      .update(orders)
      .set({ version: order.version + 1, updatedAt: new Date() })
      .where(eq(orders.id, order.id));

    return returnDoc.id;
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'return.created',
    entity: 'return',
    entityId: returnId,
    metadata: { orderId: params.orderId, kind: 'customer', reason: params.reason },
  });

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

/** Возврат поставщику из остатка партии (транзитный склад). */
export async function returnToSupplier(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly role: Role;
    readonly orderId: string;
    readonly supplierId: string;
    readonly items: readonly ReturnRequestItem[];
    readonly reason: string;
    readonly canSeePurchase: boolean;
  },
): Promise<OrderDetailDto> {
  const returnId = await db.transaction(async (tx) => {
    const orderRows = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, params.orderId), eq(orders.companyId, params.companyId)))
      .for('update')
      .limit(1);
    const order = orderRows[0];

    if (order === undefined) {
      throw new NotFoundError('Заказ не найден');
    }

    if (!['received', 'ready', 'issued'].includes(order.status)) {
      throw invalidTransition('Возврат поставщику доступен после приёмки');
    }

    const itemRows = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    const itemById = new Map(itemRows.map((row) => [row.id, row]));

    for (const item of params.items) {
      const orderItem = itemById.get(item.orderItemId);

      if (orderItem === undefined) {
        throw new ValidationError('Позиция не принадлежит заказу');
      }

      if (orderItem.supplierId !== params.supplierId) {
        throw new ValidationError('Позиция относится к другому поставщику');
      }
    }

    const returnRows = await tx
      .insert(returns)
      .values({
        companyId: params.companyId,
        orderId: order.id,
        kind: 'supplier',
        status: 'completed',
        reason: params.reason,
        amountKopecks: 0,
        supplierId: params.supplierId,
        actorUserId: params.userId,
      })
      .returning();
    const returnDoc = returnRows[0];

    if (returnDoc === undefined) {
      throw new Error('Не удалось создать возврат поставщику');
    }

    let amountKopecks = 0;

    for (const item of params.items) {
      let remaining = item.qty;
      const lotRows = await tx
        .select()
        .from(lots)
        .where(and(eq(lots.orderItemId, item.orderItemId), sql`${lots.qtyRemaining} > 0`))
        .orderBy(asc(lots.createdAt));

      for (const lot of lotRows) {
        if (remaining === 0) break;

        const take = Math.min(lot.qtyRemaining, remaining);

        await tx
          .update(lots)
          .set({ qtyRemaining: lot.qtyRemaining - take })
          .where(eq(lots.id, lot.id));
        await tx.insert(returnItems).values({
          returnId: returnDoc.id,
          orderItemId: item.orderItemId,
          lotId: lot.id,
          qty: take,
          purchasePriceKopecks: lot.purchasePriceKopecks,
        });
        await tx.insert(stockMovements).values({
          companyId: params.companyId,
          kind: 'supplier_return_out',
          lotId: lot.id,
          orderId: order.id,
          orderItemId: item.orderItemId,
          qty: -take,
          actorUserId: params.userId,
          reason: `Возврат поставщику: ${params.reason}`,
        });

        amountKopecks += take * lot.purchasePriceKopecks;
        remaining -= take;
      }

      if (remaining > 0) {
        throw new AppError(
          'QTY_EXCEEDS_REMAINING',
          'Возврат превышает остаток партий',
          409,
        );
      }
    }

    await tx
      .update(returns)
      .set({ amountKopecks })
      .where(eq(returns.id, returnDoc.id));
    await tx
      .update(orders)
      .set({ version: order.version + 1, updatedAt: new Date() })
      .where(eq(orders.id, order.id));

    return returnDoc.id;
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'supplier_return.created',
    entity: 'return',
    entityId: returnId,
    metadata: { orderId: params.orderId, kind: 'supplier', supplierId: params.supplierId, reason: params.reason },
  });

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
