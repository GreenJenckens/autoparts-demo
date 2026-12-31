import type { Database } from '@autopartsdemo/db';
import { payments, refunds } from '@autopartsdemo/db';
import { and, eq, sql } from 'drizzle-orm';

/** Статус оплаты заказа по контракту finance-contract. */
export type OrderPaymentStatus = 'unpaid' | 'partial' | 'paid' | 'overpaid';

export interface OrderBalance {
  readonly paidKopecks: number;
  readonly refundedKopecks: number;
  /** totalRetail − paid + refunded; отрицательный — переплата. */
  readonly balanceKopecks: number;
  readonly paymentStatus: OrderPaymentStatus;
}

/**
 * Баланс заказа: учитываются только `succeeded` платежи и возвраты.
 * Баланс ≤ 0 — долга нет (0 ровно оплачено, <0 переплата).
 */
export function calculateOrderBalance(
  totalRetailKopecks: number,
  paidKopecks: readonly number[],
  refundedKopecks: readonly number[],
): OrderBalance {
  const paid = paidKopecks.reduce((sum, amount) => sum + amount, 0);
  const refunded = refundedKopecks.reduce((sum, amount) => sum + amount, 0);
  const balanceKopecks = totalRetailKopecks - paid + refunded;
  const netPaid = paid - refunded;

  let paymentStatus: OrderPaymentStatus;

  if (netPaid <= 0) {
    paymentStatus = 'unpaid';
  } else if (netPaid < totalRetailKopecks) {
    paymentStatus = 'partial';
  } else if (netPaid === totalRetailKopecks) {
    paymentStatus = 'paid';
  } else {
    paymentStatus = 'overpaid';
  }

  return { paidKopecks: paid, refundedKopecks: refunded, balanceKopecks, paymentStatus };
}

/** Загружает succeeded-платежи/возвраты заказа и считает баланс. */
export async function loadOrderBalance(
  db: Database,
  companyId: string,
  orderId: string,
  totalRetailKopecks: number,
): Promise<OrderBalance> {
  const paidRows = await db
    .select({ total: sql<number>`coalesce(sum(${payments.amountKopecks}), 0)::int` })
    .from(payments)
    .where(
      and(
        eq(payments.companyId, companyId),
        eq(payments.orderId, orderId),
        eq(payments.status, 'succeeded'),
      ),
    );

  const refundedRows = await db
    .select({ total: sql<number>`coalesce(sum(${refunds.amountKopecks}), 0)::int` })
    .from(refunds)
    .where(
      and(
        eq(refunds.companyId, companyId),
        eq(refunds.orderId, orderId),
        eq(refunds.status, 'succeeded'),
      ),
    );

  const paid = paidRows[0]?.total ?? 0;
  const refunded = refundedRows[0]?.total ?? 0;

  return calculateOrderBalance(totalRetailKopecks, [paid], [refunded]);
}

/** Сумма успешных возвратов конкретного платежа (для лимита возврата). */
export async function sumSucceededRefundsForPayment(
  db: Database,
  companyId: string,
  paymentId: string,
): Promise<number> {
  const rows = await db
    .select({ total: sql<number>`coalesce(sum(${refunds.amountKopecks}), 0)::int` })
    .from(refunds)
    .where(
      and(
        eq(refunds.companyId, companyId),
        eq(refunds.paymentId, paymentId),
        eq(refunds.status, 'succeeded'),
      ),
    );

  return rows[0]?.total ?? 0;
}
