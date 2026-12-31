import { randomUUID } from 'node:crypto';

import type { Database } from '@autopartsdemo/db';
import {
  auditLog,
  clients,
  financialEntries,
  issueItems,
  issues,
  lots,
  orderItems,
  orders,
  printDocuments,
  receiptItems,
  receipts,
  returnItems,
  returns,
} from '@autopartsdemo/db';

/**
 * Фикстуры для тестов среза 5: синтетические заказы/выдачи/возвраты/проводки.
 * Создают полную цепочку receipt → lot → issue → return напрямую в БД, чтобы
 * проверять даты событий (Etc/GMT-6) независимо от «сейчас».
 */

export interface SeedOrderOptions {
  readonly companyId: string;
  readonly userId: string;
  readonly clientId?: string | null;
  readonly clientName?: string | null;
  readonly brand?: string;
  readonly article?: string;
  readonly name?: string;
  readonly qty?: number;
  readonly retailPriceKopecks?: number;
  readonly purchasePriceKopecks?: number | null;
  readonly status?: string;
  /** Дата выдачи YYYY-MM-DD (Etc/GMT-6) или null — выдачи нет. */
  readonly issueDate?: string | null;
  /** Дата возврата покупателя YYYY-MM-DD или null — возврата нет. */
  readonly returnDate?: string | null;
  readonly returnQty?: number;
  readonly orderCreatedAt?: Date;
}

export interface SeededOrder {
  readonly orderId: string;
  readonly orderItemId: string;
  readonly lotId: string;
  readonly clientId: string | null;
  readonly issueId: string | null;
  readonly returnId: string | null;
  readonly totalRetailKopecks: number;
}

function demoCityNoon(date: string): Date {
  return new Date(`${date}T12:00:00+06:00`);
}

/** Клиент для группировки отчёта по клиенту. */
export async function seedClient(
  db: Database,
  companyId: string,
  name: string,
  phone = '+7 000 000-00-02',
): Promise<string> {
  const rows = await db
    .insert(clients)
    .values({ companyId, name, phone })
    .returning({ id: clients.id });
  const client = rows[0];

  if (client === undefined) {
    throw new Error('Не удалось создать клиента');
  }

  return client.id;
}

export async function seedOrder(db: Database, options: SeedOrderOptions): Promise<SeededOrder> {
  const {
    companyId,
    userId,
    qty = 1,
    retailPriceKopecks = 100_000,
    purchasePriceKopecks = 60_000,
  } = options;
  const brand = options.brand ?? 'BOSCH';
  const article = options.article ?? `ART-${randomUUID().slice(0, 8)}`;
  const name = options.name ?? 'Деталь';
  const status = options.status ?? (options.issueDate != null ? 'issued' : 'ready');
  const issueDate = options.issueDate ?? null;
  const returnDate = options.returnDate ?? null;
  const returnQty = options.returnQty ?? qty;
  const totalRetailKopecks = retailPriceKopecks * qty;
  const totalPurchaseKopecks =
    purchasePriceKopecks === null ? null : purchasePriceKopecks * qty;

  let clientId = options.clientId ?? null;

  if (clientId === null && options.clientName != null) {
    clientId = await seedClient(db, companyId, options.clientName);
  }

  const orderRows = await db
    .insert(orders)
    .values({
      companyId,
      clientId,
      clientName: options.clientName ?? 'Без клиента',
      clientPhone: '+7 000 000-00-01',
      status,
      totalRetailKopecks,
      totalPurchaseKopecks,
      requestId: randomUUID(),
      createdAt: options.orderCreatedAt ?? new Date(),
    })
    .returning({ id: orders.id });
  const order = orderRows[0];

  if (order === undefined) {
    throw new Error('Не удалось создать заказ');
  }

  const orderItemRows = await db
    .insert(orderItems)
    .values({
      orderId: order.id,
      position: 1,
      supplierId: 'rossko',
      brand,
      article,
      name,
      qty,
      issuedQty: issueDate === null ? 0 : qty,
      returnedQty: returnDate === null ? 0 : returnQty,
      purchasePriceKopecks,
      retailPriceKopecks,
      marginKopecks:
        purchasePriceKopecks === null ? null : (retailPriceKopecks - purchasePriceKopecks) * qty,
      deliveryDays: 1,
      isOriginal: true,
    })
    .returning({ id: orderItems.id });
  const orderItem = orderItemRows[0];

  if (orderItem === undefined) {
    throw new Error('Не удалось создать позицию заказа');
  }

  const receiptRows = await db
    .insert(receipts)
    .values({ companyId, orderId: order.id, status: 'received' })
    .returning({ id: receipts.id });
  const receipt = receiptRows[0];

  if (receipt === undefined) {
    throw new Error('Не удалось создать приёмку');
  }

  const receiptItemRows = await db
    .insert(receiptItems)
    .values({
      receiptId: receipt.id,
      orderItemId: orderItem.id,
      qtyExpected: qty,
      qtyReceived: qty,
      purchasePriceKopecks: purchasePriceKopecks ?? 0,
    })
    .returning({ id: receiptItems.id });
  const receiptItem = receiptItemRows[0];

  if (receiptItem === undefined) {
    throw new Error('Не удалось создать позицию приёмки');
  }

  const lotRows = await db
    .insert(lots)
    .values({
      companyId,
      receiptItemId: receiptItem.id,
      orderItemId: orderItem.id,
      qtyReceived: qty,
      qtyRemaining: issueDate === null ? qty : 0,
      purchasePriceKopecks: purchasePriceKopecks ?? 0,
    })
    .returning({ id: lots.id });
  const lot = lotRows[0];

  if (lot === undefined) {
    throw new Error('Не удалось создать партию');
  }

  let issueId: string | null = null;

  if (issueDate !== null) {
    const issueRows = await db
      .insert(issues)
      .values({
        companyId,
        orderId: order.id,
        status: 'issued',
        actorUserId: userId,
        createdAt: demoCityNoon(issueDate),
      })
      .returning({ id: issues.id });
    const issue = issueRows[0];

    if (issue === undefined) {
      throw new Error('Не удалось создать выдачу');
    }

    issueId = issue.id;

    await db.insert(issueItems).values({
      issueId: issue.id,
      orderItemId: orderItem.id,
      lotId: lot.id,
      qty,
    });
  }

  let returnId: string | null = null;

  if (returnDate !== null) {
    const returnRows = await db
      .insert(returns)
      .values({
        companyId,
        orderId: order.id,
        kind: 'customer',
        status: 'completed',
        reason: 'Возврат покупателя',
        amountKopecks: retailPriceKopecks * returnQty,
        actorUserId: userId,
        createdAt: demoCityNoon(returnDate),
      })
      .returning({ id: returns.id });
    const customerReturn = returnRows[0];

    if (customerReturn === undefined) {
      throw new Error('Не удалось создать возврат');
    }

    returnId = customerReturn.id;

    await db.insert(returnItems).values({
      returnId: customerReturn.id,
      orderItemId: orderItem.id,
      lotId: lot.id,
      qty: returnQty,
      purchasePriceKopecks,
    });
  }

  return {
    orderId: order.id,
    orderItemId: orderItem.id,
    lotId: lot.id,
    clientId,
    issueId,
    returnId,
    totalRetailKopecks,
  };
}

/** Одна запись финансового журнала (ДДС) на дату YYYY-MM-DD. */
export async function seedFinancialEntry(
  db: Database,
  options: {
    readonly companyId: string;
    readonly userId: string;
    readonly kind: 'income' | 'expense' | 'refund';
    readonly amountKopecks: number;
    readonly occurredAt: string;
  },
): Promise<string> {
  const rows = await db
    .insert(financialEntries)
    .values({
      companyId: options.companyId,
      kind: options.kind,
      categoryId: null,
      account: 'cash',
      amountKopecks: options.amountKopecks,
      occurredAt: options.occurredAt,
      comment: null,
      source: 'manual',
      orderId: null,
      paymentId: null,
      refundId: null,
      reversalOfId: null,
      createdBy: options.userId,
    })
    .returning({ id: financialEntries.id });
  const entry = rows[0];

  if (entry === undefined) {
    throw new Error('Не удалось создать финансовую запись');
  }

  return entry.id;
}

/** Одна запись аудита с заданным временем (для тестов фильтров/курсора). */
export async function seedAuditEntry(
  db: Database,
  options: {
    readonly companyId: string;
    readonly actorUserId?: string | null;
    readonly action: string;
    readonly entity: string;
    readonly entityId?: string | null;
    readonly metadata?: Record<string, unknown>;
    readonly createdAt: Date;
  },
): Promise<string> {
  const rows = await db
    .insert(auditLog)
    .values({
      companyId: options.companyId,
      actorUserId: options.actorUserId ?? null,
      action: options.action,
      entity: options.entity,
      entityId: options.entityId ?? null,
      metadata: options.metadata ?? {},
      createdAt: options.createdAt,
    })
    .returning({ id: auditLog.id });
  const entry = rows[0];

  if (entry === undefined) {
    throw new Error('Не удалось создать запись аудита');
  }

  return entry.id;
}

/** Выпущенный печатный документ (для счётчика «документы за 7 дней»). */
export async function seedPrintDocument(
  db: Database,
  options: {
    readonly companyId: string;
    readonly userId: string;
    readonly createdAt?: Date;
  },
): Promise<string> {
  const rows = await db
    .insert(printDocuments)
    .values({
      companyId: options.companyId,
      templateCode: '02',
      entityType: 'order',
      entityId: null,
      format: 'pdf',
      status: 'ready',
      snapshot: {},
      filePath: 'var/test/document.pdf',
      fileSha256: 'a'.repeat(64),
      fileSize: 10,
      createdBy: options.userId,
      createdAt: options.createdAt ?? new Date(),
    })
    .returning({ id: printDocuments.id });
  const document = rows[0];

  if (document === undefined) {
    throw new Error('Не удалось создать печатный документ');
  }

  return document.id;
}

/**
 * Много брендов в одном заказе/выдаче — для проверки лимита строк (`truncated`).
 * Один заказ, одна приёмка, один issue с `count` позициями разных брендов.
 */
export async function seedManyBrands(
  db: Database,
  options: {
    readonly companyId: string;
    readonly userId: string;
    readonly count: number;
    readonly issueDate: string;
    readonly retailPriceKopecks?: number;
  },
): Promise<string> {
  const { count, companyId, userId } = options;
  const retail = options.retailPriceKopecks ?? 100_000;
  const issueDate = demoCityNoon(options.issueDate);

  const orderRows = await db
    .insert(orders)
    .values({
      companyId,
      clientId: null,
      clientName: 'Без клиента',
      clientPhone: '+7 000 000-00-01',
      status: 'issued',
      totalRetailKopecks: retail * count,
      totalPurchaseKopecks: 0,
      requestId: randomUUID(),
    })
    .returning({ id: orders.id });
  const order = orderRows[0];

  if (order === undefined) {
    throw new Error('Не удалось создать заказ');
  }

  const itemRows = await db
    .insert(orderItems)
    .values(
      Array.from({ length: count }, (_value, index) => ({
        orderId: order.id,
        position: index + 1,
        supplierId: 'rossko',
        brand: `BRAND-${String(index + 1).padStart(4, '0')}`,
        article: `ART-${index + 1}`,
        name: 'Деталь',
        qty: 1,
        issuedQty: 1,
        returnedQty: 0,
        purchasePriceKopecks: 50_000,
        retailPriceKopecks: retail,
        marginKopecks: retail - 50_000,
        deliveryDays: 0,
        isOriginal: false,
      })),
    )
    .returning({ id: orderItems.id });

  const receiptRows = await db
    .insert(receipts)
    .values({ companyId, orderId: order.id, status: 'received' })
    .returning({ id: receipts.id });
  const receipt = receiptRows[0];

  if (receipt === undefined) {
    throw new Error('Не удалось создать приёмку');
  }

  const receiptItemRows = await db
    .insert(receiptItems)
    .values(
      itemRows.map((item) => ({
        receiptId: receipt.id,
        orderItemId: item.id,
        qtyExpected: 1,
        qtyReceived: 1,
        purchasePriceKopecks: 50_000,
      })),
    )
    .returning({ id: receiptItems.id });

  const lotRows = await db
    .insert(lots)
    .values(
      itemRows.map((item, index) => ({
        companyId,
        receiptItemId: receiptItemRows[index]?.id ?? '',
        orderItemId: item.id,
        qtyReceived: 1,
        qtyRemaining: 0,
        purchasePriceKopecks: 50_000,
      })),
    )
    .returning({ id: lots.id });

  const issueRows = await db
    .insert(issues)
    .values({ companyId, orderId: order.id, status: 'issued', actorUserId: userId, createdAt: issueDate })
    .returning({ id: issues.id });
  const issue = issueRows[0];

  if (issue === undefined) {
    throw new Error('Не удалось создать выдачу');
  }

  await db.insert(issueItems).values(
    itemRows.map((item, index) => ({
      issueId: issue.id,
      orderItemId: item.id,
      lotId: lotRows[index]?.id ?? '',
      qty: 1,
    })),
  );

  return order.id;
}
