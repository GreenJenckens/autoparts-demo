import { AppError, ForbiddenError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Role } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import {
  fiscalReceipts,
  fiscalSettings,
  issueItems,
  issues,
  lots,
  orderItems,
  orderStatusHistory,
  orders,
  payments,
  reservations,
  stockMovements,
} from '@autopartsdemo/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { invalidTransition } from '../lib/orders.js';
import { writeAudit } from './audit.js';
import { loadOrderBalance } from './balance.js';
import { getOrderDetail, type OrderDetailDto } from './orders.js';

export interface IssueRequestItem {
  readonly orderItemId: string;
  readonly qty: number;
}

export interface IssueDocDto {
  readonly id: string;
  readonly number: number;
  readonly status: string;
  readonly createdAt: string;
  readonly items: readonly { readonly orderItemId: string; readonly lotId: string; readonly qty: number }[];
}

async function toIssueDoc(
  db: Database,
  issue: typeof issues.$inferSelect,
): Promise<IssueDocDto> {
  const rows = await db.select().from(issueItems).where(eq(issueItems.issueId, issue.id));

  return {
    id: issue.id,
    number: issue.number,
    status: issue.status,
    createdAt: issue.createdAt.toISOString(),
    items: rows.map((row) => ({ orderItemId: row.orderItemId, lotId: row.lotId, qty: row.qty })),
  };
}

export async function listIssues(
  db: Database,
  companyId: string,
  orderId: string,
): Promise<IssueDocDto[]> {
  const orderRows = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.companyId, companyId)))
    .limit(1);

  if (orderRows.length === 0) {
    throw new NotFoundError('Заказ не найден');
  }

  const rows = await db
    .select()
    .from(issues)
    .where(eq(issues.orderId, orderId))
    .orderBy(asc(issues.createdAt));

  const result: IssueDocDto[] = [];

  for (const row of rows) {
    result.push(await toIssueDoc(db, row));
  }

  return result;
}

/** Выдача покупателю: списание резервов, движения issue_out, документ выдачи. */
export async function issueOrder(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly role: Role;
    readonly orderId: string;
    readonly items?: readonly IssueRequestItem[];
    readonly canSeePurchase: boolean;
    /** Явное разрешение владельца выдать заказ с задолженностью. */
    readonly allowDebt?: boolean;
    readonly reason?: string;
  },
): Promise<OrderDetailDto> {
  const created = await db.transaction(async (tx) => {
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

    // Срез 7: выдача разрешена после приёмки — из ready (всё получено) и из received (частичная
    // приёмка: выдаём то, что уже пришло). Полная выдача переводит заказ в issued.
    if (order.status !== 'ready' && order.status !== 'received') {
      throw invalidTransition(`Выдача доступна только после приёмки (ready/received), текущий «${order.status}»`);
    }

    // SWD-025: выдача при задолженности запрещена, кроме явного решения владельца.
    const balance = await loadOrderBalance(
      tx as unknown as Database,
      params.companyId,
      order.id,
      order.totalRetailKopecks,
    );
    let debtOverride = false;

    if (balance.balanceKopecks > 0) {
      if (params.allowDebt !== true) {
        throw new AppError(
          'ORDER_NOT_PAID',
          `Заказ не оплачен: баланс ${balance.balanceKopecks} коп. Оплатите заказ или оформите выдачу с задолженностью (только владелец)`,
          409,
        );
      }

      if (params.role !== 'owner') {
        throw new ForbiddenError('Только владелец может выдать заказ с задолженностью');
      }

      if (params.reason === undefined || params.reason.trim().length === 0) {
        throw new ValidationError('Укажите причину выдачи с задолженностью');
      }

      debtOverride = true;
    }

    // P0-2: если фискальный контур включён и заказ оплачен, выдача ждёт
    // подтверждённый чек продажи. Pending/queued/blocked не считаются фискализацией.
    const fiscalRows = await tx
      .select({ enabled: fiscalSettings.enabled })
      .from(fiscalSettings)
      .where(eq(fiscalSettings.companyId, params.companyId))
      .limit(1);
    if (fiscalRows[0]?.enabled === true && balance.balanceKopecks <= 0) {
      const paidRows = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(
          and(
            eq(payments.companyId, params.companyId),
            eq(payments.orderId, order.id),
            eq(payments.status, 'succeeded'),
          ),
        );
      if (paidRows.length > 0) {
        const receiptRows = await tx
          .select({ id: fiscalReceipts.id })
          .from(fiscalReceipts)
          .where(
            and(
              eq(fiscalReceipts.companyId, params.companyId),
              inArray(fiscalReceipts.paymentId, paidRows.map((row) => row.id)),
              eq(fiscalReceipts.kind, 'sale'),
              eq(fiscalReceipts.status, 'succeeded'),
            ),
          )
          .limit(1);
        if (receiptRows.length === 0) {
          throw new AppError(
            'FISCAL_RECEIPT_REQUIRED',
            'Оплата есть, но чек продажи ещё не подтверждён. Дождитесь фискализации/сверки чека',
            409,
          );
        }
      }
    }

    const itemRows = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    const itemById = new Map(itemRows.map((row) => [row.id, row]));

    const reservationRows =
      itemRows.length === 0
        ? []
        : await tx
            .select()
            .from(reservations)
            .where(
              and(
                eq(reservations.companyId, params.companyId),
                eq(reservations.status, 'active'),
                inArray(
                  reservations.orderItemId,
                  itemRows.map((row) => row.id),
                ),
              ),
            )
            .orderBy(asc(reservations.createdAt));

    if (reservationRows.length === 0) {
      throw new AppError('QTY_EXCEEDS_RESERVED', 'Нет активных резервов для выдачи', 409);
    }

    const requested = new Map<string, number>();

    if (params.items !== undefined) {
      for (const item of params.items) {
        if (!itemById.has(item.orderItemId)) {
          throw new ValidationError('Позиция не принадлежит заказу');
        }

        requested.set(item.orderItemId, (requested.get(item.orderItemId) ?? 0) + item.qty);
      }
    } else {
      for (const reservation of reservationRows) {
        requested.set(
          reservation.orderItemId,
          (requested.get(reservation.orderItemId) ?? 0) + reservation.qty,
        );
      }
    }

    // Проверка «выдача ≤ резерва» до изменений.
    for (const [orderItemId, qty] of requested) {
      const reserved = reservationRows
        .filter((row) => row.orderItemId === orderItemId)
        .reduce((sum, row) => sum + row.qty, 0);

      if (qty > reserved) {
        throw new AppError(
          'QTY_EXCEEDS_RESERVED',
          `Нельзя выдать ${qty}: в резерве ${reserved}`,
          409,
        );
      }
    }

    const issueRows = await tx
      .insert(issues)
      .values({
        companyId: params.companyId,
        orderId: order.id,
        status: 'issued',
        actorUserId: params.userId,
      })
      .returning();
    const issue = issueRows[0];

    if (issue === undefined) {
      throw new Error('Не удалось создать документ выдачи');
    }

    for (const [orderItemId, qty] of requested) {

      let remaining = qty;
      const itemReservations = reservationRows
        .filter((row) => row.orderItemId === orderItemId)
        .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());

      for (const reservation of itemReservations) {
        if (remaining === 0) break;

        const take = Math.min(reservation.qty, remaining);

        if (take <= 0) continue;

        const lotRows = await tx
          .select()
          .from(lots)
          .where(eq(lots.id, reservation.lotId))
          .for('update')
          .limit(1);
        const lot = lotRows[0];

        if (lot === undefined) {
          throw new AppError('QTY_EXCEEDS_RESERVED', 'Партия резерва не найдена', 409);
        }

        if (lot.qtyRemaining < take) {
          throw new AppError(
            'QTY_EXCEEDS_REMAINING',
            'Остаток партии меньше выдаваемого количества',
            409,
          );
        }

        await tx
          .update(lots)
          .set({ qtyRemaining: lot.qtyRemaining - take })
          .where(eq(lots.id, lot.id));

        if (take === reservation.qty) {
          await tx.update(reservations).set({ status: 'consumed' }).where(eq(reservations.id, reservation.id));
        } else {
          await tx
            .update(reservations)
            .set({ qty: reservation.qty - take })
            .where(eq(reservations.id, reservation.id));
        }

        await tx.insert(issueItems).values({
          issueId: issue.id,
          orderItemId,
          lotId: lot.id,
          qty: take,
        });

        await tx.insert(stockMovements).values({
          companyId: params.companyId,
          kind: 'issue_out',
          lotId: lot.id,
          orderId: order.id,
          orderItemId,
          qty: -take,
          actorUserId: params.userId,
          reason: 'Выдача покупателю',
        });

        remaining -= take;
      }

      if (remaining > 0) {
        throw new AppError('QTY_EXCEEDS_RESERVED', 'Недостаточно резерва для выдачи', 409);
      }
    }

    // Обновляем issued_qty; ограничение issued_qty <= qty проверяет БД.
    for (const [orderItemId, qty] of requested) {
      const updated = await tx
        .update(orderItems)
        .set({ issuedQty: sql`${orderItems.issuedQty} + ${qty}` })
        .where(eq(orderItems.id, orderItemId))
        .returning();
      const row = updated[0];

      if (row === undefined) {
        throw new NotFoundError('Позиция заказа не найдена');
      }

      if (row.issuedQty > row.qty) {
        throw new AppError('QTY_EXCEEDS_RESERVED', 'Выдано больше, чем в заказе', 409);
      }
    }

    const finalItems = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    const allIssued = finalItems.every((row) => row.issuedQty === row.qty);

    let status = order.status;
    let version = order.version;

    if (allIssued) {
      status = 'issued';
      version += 1;
      await tx
        .update(orders)
        .set({ status, version, updatedAt: new Date() })
        .where(eq(orders.id, order.id));
      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'issued',
        reason: 'Полная выдача заказа',
        actorUserId: params.userId,
      });
    } else if (order.status === 'received') {
      // Частичная выдача после частичной приёмки: заказ готов к дальнейшей выдаче.
      status = 'ready';
      version += 1;
      await tx
        .update(orders)
        .set({ status, version, updatedAt: new Date() })
        .where(eq(orders.id, order.id));
      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: 'received',
        toStatus: 'ready',
        reason: 'Частичная выдача: заказ готов к дальнейшей выдаче',
        actorUserId: params.userId,
      });
    }

    return { orderId: order.id, issueId: issue.id, issuedAll: allIssued, status, version, debtOverride };
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'issue.created',
    entity: 'issue',
    entityId: created.issueId,
    metadata: { orderId: created.orderId, full: created.issuedAll },
  });

  if (created.debtOverride) {
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'order.issued_with_debt',
      entity: 'order',
      entityId: created.orderId,
      metadata: { issueId: created.issueId, reason: params.reason ?? null },
    });
  }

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
