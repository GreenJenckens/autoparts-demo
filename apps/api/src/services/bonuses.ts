import { AppError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import { bonusTransactions } from '@autopartsdemo/db';
import { and, eq, sql } from 'drizzle-orm';

/** Ставка начисления: 10% от покупки без списанных бонусов. */
export const BONUS_ACCRUAL_BP = 1000;
/** Максимум списания: 30% суммы заказа. */
export const BONUS_MAX_SPEND_BP = 3000;

/** Телефон — общий ключ покупателя на сайте и в магазине: только цифры, 10 последних. */
export function normalizeBonusPhone(value: string): string {
  const digits = value.replace(/\D+/gu, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/** 10% от суммы, целые копейки, без float-накопления. */
export function calcBonusAccrualKopecks(paidKopecks: number): number {
  if (!Number.isSafeInteger(paidKopecks) || paidKopecks <= 0) {
    return 0;
  }
  return Math.floor((paidKopecks * BONUS_ACCRUAL_BP) / 10_000);
}

/** Лимит списания: 30% суммы заказа, целые копейки. */
export function calcBonusMaxSpendKopecks(orderTotalKopecks: number): number {
  if (!Number.isSafeInteger(orderTotalKopecks) || orderTotalKopecks <= 0) {
    return 0;
  }
  return Math.floor((orderTotalKopecks * BONUS_MAX_SPEND_BP) / 10_000);
}

/** Сколько бонусов реально можно списать: не больше баланса и не больше 30%. */
export function calcApplyKopecks(
  requestedKopecks: number,
  balanceKopecks: number,
  orderTotalKopecks: number,
): number {
  if (!Number.isSafeInteger(requestedKopecks) || requestedKopecks <= 0) {
    return 0;
  }
  const limit = Math.min(
    Math.max(balanceKopecks, 0),
    calcBonusMaxSpendKopecks(orderTotalKopecks),
  );
  return Math.min(requestedKopecks, limit);
}

export async function getBonusBalance(
  db: Database,
  companyId: string,
  phone: string,
): Promise<number> {
  const normalized = normalizeBonusPhone(phone);
  if (normalized.length === 0) {
    return 0;
  }
  const rows = await db
    .select({ total: sql<number>`coalesce(sum(${bonusTransactions.amountKopecks}), 0)::bigint` })
    .from(bonusTransactions)
    .where(
      and(eq(bonusTransactions.companyId, companyId), eq(bonusTransactions.phone, normalized)),
    );
  const total = rows[0]?.total ?? 0;
  return Number(total);
}

export interface AccrueBonusParams {
  readonly companyId: string;
  readonly phone: string;
  readonly orderKind: 'site_order' | 'crm_order';
  readonly orderId: string;
  /** Фактически оплаченная сумма заказа, копейки. */
  readonly paidKopecks: number;
  /** Были ли списаны бонусы в этой покупке: если да — 10% не начисляются. */
  readonly usedBonusesKopecks: number;
  readonly siteCustomerId?: string | null;
  readonly clientId?: string | null;
  readonly actorUserId?: string | null;
}

/**
 * Начисляет 10% за покупку без использованных бонусов.
 * Идемпотентно: повторный вызов по тому же заказу ничего не добавит.
 */
export async function accrueBonusForOrder(
  db: Database,
  params: AccrueBonusParams,
): Promise<number> {
  if (params.usedBonusesKopecks > 0) {
    return 0;
  }
  const amount = calcBonusAccrualKopecks(params.paidKopecks);
  if (amount <= 0) {
    return 0;
  }
  const phone = normalizeBonusPhone(params.phone);
  if (phone.length === 0) {
    throw new AppError('BONUS_PHONE_REQUIRED', 'Для начисления бонусов нужен телефон покупателя', 400);
  }

  const inserted = await db
    .insert(bonusTransactions)
    .values({
      companyId: params.companyId,
      phone,
      siteCustomerId: params.siteCustomerId ?? null,
      clientId: params.clientId ?? null,
      orderKind: params.orderKind,
      orderId: params.orderId,
      kind: 'accrual',
      amountKopecks: amount,
      reason: '10% за покупку',
      actorUserId: params.actorUserId ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: bonusTransactions.id });

  return inserted[0] === undefined ? 0 : amount;
}

export interface SpendBonusParams {
  readonly companyId: string;
  readonly phone: string;
  readonly orderKind: 'site_order' | 'crm_order';
  readonly orderId: string;
  readonly orderTotalKopecks: number;
  readonly requestedKopecks: number;
  readonly siteCustomerId?: string | null;
  readonly clientId?: string | null;
  readonly actorUserId?: string | null;
  readonly reason?: string;
}

/** Списывает бонусы с лимитом 30% и остатком баланса. Возвращает списанную сумму. */
export async function spendBonusForOrder(
  db: Database,
  params: SpendBonusParams,
): Promise<number> {
  const phone = normalizeBonusPhone(params.phone);
  if (phone.length === 0) {
    throw new AppError('BONUS_PHONE_REQUIRED', 'Для списания бонусов нужен телефон покупателя', 400);
  }

  const balance = await getBonusBalance(db, params.companyId, phone);
  const applied = calcApplyKopecks(params.requestedKopecks, balance, params.orderTotalKopecks);

  if (applied <= 0) {
    return 0;
  }

  await db.insert(bonusTransactions).values({
    companyId: params.companyId,
    phone,
    siteCustomerId: params.siteCustomerId ?? null,
    clientId: params.clientId ?? null,
    orderKind: params.orderKind,
    orderId: params.orderId,
    kind: 'spend',
    amountKopecks: -applied,
    reason: params.reason ?? 'Оплата бонусами',
    actorUserId: params.actorUserId ?? null,
  });

  return applied;
}
