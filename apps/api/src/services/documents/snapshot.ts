import { NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Database, DocumentEntityType } from '@autopartsdemo/db';
import {
  companies,
  issueItems,
  issues,
  orderItems,
  orders,
  payments,
  receiptItems,
  receipts,
  refunds,
} from '@autopartsdemo/db';
import { and, asc, eq, gte, lt } from 'drizzle-orm';

import { loadOrderBalance } from '../balance.js';

export interface BuildSnapshotParams {
  readonly companyId: string;
  readonly templateCode: string;
  readonly templateName: string;
  readonly templateBase: string;
  readonly entityType: DocumentEntityType;
  readonly entityId?: string;
  readonly params?: Record<string, unknown>;
  readonly canSeePurchase: boolean;
}

export interface BuiltSnapshot {
  readonly entityId: string | null;
  readonly snapshot: Record<string, unknown>;
}

const DEMO_CITY_OFFSET = '+06:00';

function isoDateDemoCity(value: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Etc/GMT-6',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(value);
}

async function loadCompany(
  db: Database,
  companyId: string,
): Promise<{ name: string; inn: string | null }> {
  const rows = await db
    .select({ name: companies.name, inn: companies.inn })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  const company = rows[0];

  if (company === undefined) {
    throw new NotFoundError('Компания не найдена');
  }

  return company;
}

function lineSum(qty: unknown, price: unknown): number {
  const quantity = typeof qty === 'number' ? qty : Number(qty);
  const priceKopecks = typeof price === 'number' ? price : Number(price);

  return quantity * priceKopecks;
}

async function requireOrder(db: Database, companyId: string, orderId: string) {
  const rows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.companyId, companyId)))
    .limit(1);
  const order = rows[0];

  if (order === undefined) {
    throw new NotFoundError('Заказ не найден');
  }

  return order;
}

async function buildOrderSnapshot(
  db: Database,
  companyId: string,
  entityId: string,
): Promise<{ entityId: string; order: Record<string, unknown> }> {
  const order = await requireOrder(db, companyId, entityId);
  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id))
    .orderBy(asc(orderItems.position));
  const balance = await loadOrderBalance(db, companyId, order.id, order.totalRetailKopecks);

  return {
    entityId: order.id,
    order: {
      number: order.number,
      status: order.status,
      createdAt: order.createdAt.toISOString(),
      client: { name: order.clientName, phone: order.clientPhone, email: order.clientEmail },
      items: items.map((item) => ({
        brand: item.brand,
        article: item.article,
        name: item.name,
        qty: item.qty,
        retailPriceKopecks: item.retailPriceKopecks,
        sumKopecks: lineSum(item.qty, item.retailPriceKopecks),
      })),
      totalRetailKopecks: order.totalRetailKopecks,
      payment: {
        paid: balance.paidKopecks,
        refunded: balance.refundedKopecks,
        balance: balance.balanceKopecks,
        status: balance.paymentStatus,
      },
    },
  };
}

async function buildReceiptSnapshot(
  db: Database,
  companyId: string,
  entityId: string,
  canSeePurchase: boolean,
): Promise<{ entityId: string; receipt: Record<string, unknown>; order: Record<string, unknown> }> {
  const rows = await db
    .select()
    .from(receipts)
    .where(and(eq(receipts.id, entityId), eq(receipts.companyId, companyId)))
    .limit(1);
  const receipt = rows[0];

  if (receipt === undefined) {
    throw new NotFoundError('Приёмка не найдена');
  }

  const orderRows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, receipt.orderId), eq(orders.companyId, companyId)))
    .limit(1);
  const order = orderRows[0];

  if (order === undefined) {
    throw new NotFoundError('Заказ приёмки не найден');
  }

  const items = await db
    .select({ item: receiptItems, orderItem: orderItems })
    .from(receiptItems)
    .innerJoin(orderItems, eq(receiptItems.orderItemId, orderItems.id))
    .where(eq(receiptItems.receiptId, receipt.id))
    .orderBy(asc(orderItems.position));

  return {
    entityId: receipt.id,
    order: { number: order.number },
    receipt: {
      status: receipt.status,
      items: items.map(({ item, orderItem }) => ({
        brand: orderItem.brand,
        article: orderItem.article,
        name: orderItem.name,
        qtyExpected: item.qtyExpected,
        qtyReceived: item.qtyReceived,
        ...(canSeePurchase ? { purchasePriceKopecks: item.purchasePriceKopecks } : {}),
      })),
    },
  };
}

async function buildIssueSnapshot(
  db: Database,
  companyId: string,
  entityId: string,
): Promise<{ entityId: string; issue: Record<string, unknown>; order: Record<string, unknown> }> {
  const rows = await db
    .select()
    .from(issues)
    .where(and(eq(issues.id, entityId), eq(issues.companyId, companyId)))
    .limit(1);
  const issue = rows[0];

  if (issue === undefined) {
    throw new NotFoundError('Выдача не найдена');
  }

  const order = await requireOrder(db, companyId, issue.orderId);
  const items = await db
    .select({ item: issueItems, orderItem: orderItems })
    .from(issueItems)
    .innerJoin(orderItems, eq(issueItems.orderItemId, orderItems.id))
    .where(eq(issueItems.issueId, issue.id));

  return {
    entityId: issue.id,
    order: { number: order.number },
    issue: {
      number: issue.number,
      createdAt: issue.createdAt.toISOString(),
      items: items.map(({ item, orderItem }) => ({
        brand: orderItem.brand,
        article: orderItem.article,
        name: orderItem.name,
        qty: item.qty,
        retailPriceKopecks: orderItem.retailPriceKopecks,
        sumKopecks: lineSum(item.qty, orderItem.retailPriceKopecks),
      })),
    },
  };
}

async function buildRefundSnapshot(
  db: Database,
  companyId: string,
  entityId: string,
): Promise<{ entityId: string; refund: Record<string, unknown>; order: Record<string, unknown> }> {
  const rows = await db
    .select()
    .from(refunds)
    .where(and(eq(refunds.id, entityId), eq(refunds.companyId, companyId)))
    .limit(1);
  const refund = rows[0];

  if (refund === undefined) {
    throw new NotFoundError('Возврат не найден');
  }

  const order = await requireOrder(db, companyId, refund.orderId);
  const paymentRows = await db
    .select({ method: payments.method })
    .from(payments)
    .where(and(eq(payments.id, refund.paymentId), eq(payments.companyId, companyId)))
    .limit(1);

  return {
    entityId: refund.id,
    order: { number: order.number },
    refund: {
      number: refund.id.slice(0, 8),
      createdAt: refund.createdAt.toISOString(),
      amountKopecks: refund.amountKopecks,
      reason: refund.reason,
      paymentMethod: paymentRows[0]?.method ?? refund.method,
    },
  };
}

function dateRangeDemoCity(from: string, to: string): { start: Date; end: Date } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    throw new ValidationError('Даты отчёта должны быть в формате YYYY-MM-DD');
  }

  const start = new Date(`${from}T00:00:00${DEMO_CITY_OFFSET}`);
  const end = new Date(`${to}T00:00:00${DEMO_CITY_OFFSET}`);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) {
    throw new ValidationError('Некорректный период отчёта');
  }

  return { start, end };
}

async function buildReportSalesSnapshot(
  db: Database,
  companyId: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const from = params.from;
  const to = params.to;

  if (typeof from !== 'string' || typeof to !== 'string') {
    throw new ValidationError('Для отчёта о продажах укажите параметры from и to (YYYY-MM-DD)');
  }

  const { start, end } = dateRangeDemoCity(from, to);

  const rows = await db
    .select({ issue: issues, item: issueItems, orderItem: orderItems, order: orders })
    .from(issues)
    .innerJoin(orders, eq(issues.orderId, orders.id))
    .innerJoin(issueItems, eq(issueItems.issueId, issues.id))
    .innerJoin(orderItems, eq(issueItems.orderItemId, orderItems.id))
    .where(
      and(
        eq(issues.companyId, companyId),
        gte(issues.createdAt, start),
        lt(issues.createdAt, end),
      ),
    )
    .orderBy(asc(issues.createdAt), asc(orders.number));

  const reportRows = rows.map((row) => ({
    date: isoDateDemoCity(row.issue.createdAt),
    orderNumber: row.order.number,
    brand: row.orderItem.brand,
    article: row.orderItem.article,
    name: row.orderItem.name,
    qty: row.item.qty,
    retailPriceKopecks: row.orderItem.retailPriceKopecks,
    sumKopecks: lineSum(row.item.qty, row.orderItem.retailPriceKopecks),
  }));

  return {
    period: { from, to },
    rows: reportRows,
    totals: {
      qty: reportRows.reduce((sum, row) => sum + row.qty, 0),
      sumKopecks: reportRows.reduce((sum, row) => sum + row.sumKopecks, 0),
    },
  };
}

/** Строит неизменяемый снимок документа по типу сущности. */
export async function buildDocumentSnapshot(
  db: Database,
  params: BuildSnapshotParams,
): Promise<BuiltSnapshot> {
  const company = await loadCompany(db, params.companyId);
  const common = {
    company,
    generatedAt: new Date().toISOString(),
    documentNumber: null,
    template: {
      code: params.templateCode,
      name: params.templateName,
      base: params.templateBase,
    },
  };

  if (params.entityType === 'report_sales') {
    const report = await buildReportSalesSnapshot(db, params.companyId, params.params);

    return { entityId: null, snapshot: { ...common, ...report } };
  }

  if (params.entityId === undefined) {
    throw new ValidationError('Для формы нужен идентификатор сущности');
  }

  if (params.entityType === 'order') {
    const { entityId, order } = await buildOrderSnapshot(db, params.companyId, params.entityId);

    return { entityId, snapshot: { ...common, order } };
  }

  if (params.entityType === 'receipt') {
    const result = await buildReceiptSnapshot(
      db,
      params.companyId,
      params.entityId,
      params.canSeePurchase,
    );

    return {
      entityId: result.entityId,
      snapshot: { ...common, order: result.order, receipt: result.receipt },
    };
  }

  if (params.entityType === 'issue') {
    const result = await buildIssueSnapshot(db, params.companyId, params.entityId);

    return {
      entityId: result.entityId,
      snapshot: { ...common, order: result.order, issue: result.issue },
    };
  }

  const result = await buildRefundSnapshot(db, params.companyId, params.entityId);

  return {
    entityId: result.entityId,
    snapshot: { ...common, order: result.order, refund: result.refund },
  };
}
