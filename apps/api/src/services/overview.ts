import { can, type Role } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import {
  clients,
  financialEntries,
  lots,
  orders,
  payments,
  printDocuments,
  receipts,
  refunds,
} from '@autopartsdemo/db';
import { and, eq, gte, inArray, ne, sql } from 'drizzle-orm';

import { todayDemoCity } from '../lib/local-date.js';
import { supplierRegistryFor } from '../lib/supplier-runtime.js';
import { computedSupplierStatus } from '../lib/suppliers.js';
import { listSupplierConnections } from './catalog-settings.js';
import type { AppDeps } from '../types.js';

export interface OverviewDto {
  readonly generatedAt: string;
  readonly timezone: 'Etc/GMT-6';
  readonly orders: {
    readonly total: number;
    readonly byStatus: Record<string, number>;
    readonly active: number;
  };
  readonly clients: { readonly total: number };
  readonly warehouse: { readonly lotsWithStock: number; readonly remainingQty: number };
  readonly receipts: { readonly awaiting: number };
  readonly documents: { readonly last7Days: number };
  readonly finance: {
    readonly todayIncomeKopecks: number;
    readonly todayExpenseKopecks: number;
    readonly todayRefundKopecks: number;
    /** Сумма сторно за сегодня со знаком: отмена дохода < 0, отмена расхода/возврата > 0. */
    readonly todayReversalKopecks: number;
    readonly ordersWithDebt: number;
  } | null;
  readonly suppliers: {
    readonly ready: number;
    readonly blockedExternal: number;
    readonly error: number;
  };
}

const DOCUMENTS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const AWAITING_RECEIPT_STATUSES = ['draft', 'partially_received'] as const;

export interface TodayFinanceTotals {
  readonly todayIncomeKopecks: number;
  readonly todayExpenseKopecks: number;
  readonly todayRefundKopecks: number;
  readonly todayReversalKopecks: number;
}

export interface FinanceKindTotalRow {
  readonly kind: string;
  readonly total: number | string;
}

/**
 * Сводит суммы дня по видам записей. Знак сторно задан в finance.reverseEntry:
 * сторно дохода — отрицательное, сторно расхода или возврата — положительное.
 * Итог дня = income − expense − refund + reversal (как в finance.getSummary).
 */
export function todayFinanceTotals(rows: readonly FinanceKindTotalRow[]): TodayFinanceTotals {
  const byKind = new Map(rows.map((row) => [row.kind, Number(row.total)]));

  return {
    todayIncomeKopecks: byKind.get('income') ?? 0,
    todayExpenseKopecks: byKind.get('expense') ?? 0,
    todayRefundKopecks: byKind.get('refund') ?? 0,
    todayReversalKopecks: byKind.get('reversal') ?? 0,
  };
}

interface FinanceCounters extends TodayFinanceTotals {
  readonly ordersWithDebt: number;
}

async function loadFinanceCounters(db: Database, companyId: string): Promise<FinanceCounters> {
  const today = todayDemoCity();

  const [todayRows, openOrders, paidRows, refundedRows] = await Promise.all([
    db
      .select({
        kind: financialEntries.kind,
        total: sql<number>`coalesce(sum(${financialEntries.amountKopecks}), 0)::bigint`,
      })
      .from(financialEntries)
      .where(
        and(eq(financialEntries.companyId, companyId), eq(financialEntries.occurredAt, today)),
      )
      .groupBy(financialEntries.kind),
    db
      .select({ id: orders.id, totalRetailKopecks: orders.totalRetailKopecks })
      .from(orders)
      .where(and(eq(orders.companyId, companyId), ne(orders.status, 'cancelled'))),
    db
      .select({
        orderId: payments.orderId,
        total: sql<number>`coalesce(sum(${payments.amountKopecks}), 0)::bigint`,
      })
      .from(payments)
      .where(and(eq(payments.companyId, companyId), eq(payments.status, 'succeeded')))
      .groupBy(payments.orderId),
    db
      .select({
        orderId: refunds.orderId,
        total: sql<number>`coalesce(sum(${refunds.amountKopecks}), 0)::bigint`,
      })
      .from(refunds)
      .where(and(eq(refunds.companyId, companyId), eq(refunds.status, 'succeeded')))
      .groupBy(refunds.orderId),
  ]);

  const paidByOrder = new Map(paidRows.map((row) => [row.orderId, Number(row.total)]));
  const refundedByOrder = new Map(refundedRows.map((row) => [row.orderId, Number(row.total)]));

  let ordersWithDebt = 0;

  for (const order of openOrders) {
    const paid = paidByOrder.get(order.id) ?? 0;
    const refunded = refundedByOrder.get(order.id) ?? 0;

    if (order.totalRetailKopecks - paid + refunded > 0) {
      ordersWithDebt += 1;
    }
  }

  return {
    ...todayFinanceTotals(todayRows),
    ordersWithDebt,
  };
}

async function loadSupplierCounters(
  db: Database,
  deps: AppDeps,
  companyId: string,
): Promise<OverviewDto['suppliers']> {
  // Per-company реестр из секретов (10A2), иначе env/live fallback.
  const registry = await supplierRegistryFor(deps, companyId);
  const connections = await listSupplierConnections(db, companyId);
  const counters = { ready: 0, blockedExternal: 0, error: 0 };

  for (const adapter of registry.list()) {
    const enabled = connections.get(adapter.id)?.enabled ?? true;
    const status = computedSupplierStatus(enabled, adapter.status());

    if (status === 'ready') {
      counters.ready += 1;
    } else if (status === 'error') {
      counters.error += 1;
    } else {
      counters.blockedExternal += 1;
    }
  }

  return counters;
}

/**
 * Реальные счётчики компании по контракту среза 5 §3.6.
 * Ноль — это ноль: пустые данные не подменяются «примерами».
 */
export async function buildOverview(
  db: Database,
  deps: AppDeps,
  params: { readonly companyId: string; readonly role: Role },
): Promise<OverviewDto> {
  const { companyId, role } = params;
  const documentsSince = new Date(Date.now() - DOCUMENTS_WINDOW_MS);

  const [statusRows, clientRows, lotCountRows, lotQtyRows, receiptRows, documentRows] =
    await Promise.all([
      db
        .select({ status: orders.status, count: sql<number>`count(*)::int` })
        .from(orders)
        .where(eq(orders.companyId, companyId))
        .groupBy(orders.status),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(clients)
        .where(eq(clients.companyId, companyId)),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(lots)
        .where(and(eq(lots.companyId, companyId), sql`${lots.qtyRemaining} > 0`)),
      db
        .select({ total: sql<number>`coalesce(sum(${lots.qtyRemaining}), 0)::int` })
        .from(lots)
        .where(eq(lots.companyId, companyId)),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(receipts)
        .where(
          and(
            eq(receipts.companyId, companyId),
            inArray(receipts.status, [...AWAITING_RECEIPT_STATUSES]),
          ),
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(printDocuments)
        .where(
          and(eq(printDocuments.companyId, companyId), gte(printDocuments.createdAt, documentsSince)),
        ),
    ]);

  const byStatus: Record<string, number> = {};
  let ordersTotal = 0;

  for (const row of statusRows) {
    if (row.count > 0) {
      byStatus[row.status] = row.count;
      ordersTotal += row.count;
    }
  }

  const issued = byStatus['issued'] ?? 0;
  const cancelled = byStatus['cancelled'] ?? 0;

  const [finance, suppliers] = await Promise.all([
    can(role, 'finance:read') ? loadFinanceCounters(db, companyId) : Promise.resolve(null),
    loadSupplierCounters(db, deps, companyId),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    timezone: 'Etc/GMT-6',
    orders: {
      total: ordersTotal,
      byStatus,
      active: ordersTotal - issued - cancelled,
    },
    clients: { total: clientRows[0]?.count ?? 0 },
    warehouse: {
      lotsWithStock: lotCountRows[0]?.count ?? 0,
      remainingQty: lotQtyRows[0]?.total ?? 0,
    },
    receipts: { awaiting: receiptRows[0]?.count ?? 0 },
    documents: { last7Days: documentRows[0]?.count ?? 0 },
    finance,
    suppliers,
  };
}
