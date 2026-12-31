import { AppError, NotFoundError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import { bonusTransactions, siteOrders, sitePayments } from '@autopartsdemo/db';
import { createAlfaAcquiringClient, createHttpTransport } from '@autopartsdemo/integrations';
import { and, desc, eq } from 'drizzle-orm';

import { accrueBonusForOrder, spendBonusForOrder } from './bonuses.js';

export interface SitePaymentConfig {
  readonly baseUrl: string;
  readonly userName: string;
  readonly password: string;
  readonly currency: string;
  readonly siteOrigin: string;
}

export function readSitePaymentConfig(env: NodeJS.ProcessEnv = process.env): SitePaymentConfig | null {
  const baseUrl = env['ALFA_ACQUIRING_BASE_URL']?.trim();
  const userName = env['ALFA_ACQUIRING_LOGIN']?.trim();
  const password = env['ALFA_ACQUIRING_PASSWORD'];
  if (!baseUrl || !userName || !password) return null;
  return {
    baseUrl,
    userName,
    password,
    currency: env['ALFA_ACQUIRING_CURRENCY']?.trim() || '810',
    siteOrigin: (env['SITE_ORIGIN'] ?? 'https://autoparts-demo.invalid').replace(/\/+$/u, ''),
  };
}

function clientFor(config: SitePaymentConfig) {
  return createAlfaAcquiringClient(
    { baseUrl: config.baseUrl, userName: config.userName, password: config.password, currency: config.currency },
    createHttpTransport(),
  );
}

export interface CreateSitePaymentParams {
  readonly companyId: string;
  readonly customerId: string;
  readonly orderId: string;
}

/** Создаёт платёж Альфа-Банка для заказа сайта и возвращает ссылку на форму. */
export async function createSitePayment(
  db: Database,
  params: CreateSitePaymentParams,
): Promise<{ readonly paymentUrl: string; readonly paymentId: string }> {
  const config = readSitePaymentConfig();
  if (config === null) {
    throw new AppError('PAYMENT_NOT_CONFIGURED', 'Онлайн-оплата ещё не настроена', 409);
  }

  const orders = await db
    .select()
    .from(siteOrders)
    .where(
      and(
        eq(siteOrders.id, params.orderId),
        eq(siteOrders.companyId, params.companyId),
        eq(siteOrders.customerId, params.customerId),
      ),
    )
    .limit(1);
  const order = orders[0];

  if (order === undefined) {
    throw new NotFoundError('Заказ не найден');
  }

  if (order.status !== 'new' && order.status !== 'confirmed') {
    throw new AppError('ORDER_NOT_PAYABLE', `Заказ в статусе «${order.status}» нельзя оплатить`, 409);
  }

  const existing = await db
    .select()
    .from(sitePayments)
    .where(and(eq(sitePayments.orderId, order.id), eq(sitePayments.status, 'paid')))
    .limit(1);

  if (existing[0] !== undefined) {
    throw new AppError('ORDER_ALREADY_PAID', 'Заказ уже оплачен', 409);
  }

  const registered = await clientFor(config).register({
    orderNumber: order.number,
    amountKopecks: order.totalKopecks,
    returnUrl: `${config.siteOrigin}/payment/return?orderId=${encodeURIComponent(order.id)}`,
    failUrl: `${config.siteOrigin}/payment/fail?orderId=${encodeURIComponent(order.id)}`,
    description: `Заказ ${order.number}`,
  });

  const inserted = await db
    .insert(sitePayments)
    .values({
      companyId: params.companyId,
      orderId: order.id,
      provider: 'alfa',
      providerOrderId: registered.providerOrderId,
      orderNumber: order.number,
      amountKopecks: order.totalKopecks,
      status: 'created',
      formUrl: registered.formUrl,
      updatedAt: new Date(),
    })
    .returning({ id: sitePayments.id });

  const payment = inserted[0];
  if (payment === undefined) {
    throw new Error('Не удалось сохранить платёж');
  }

  return { paymentUrl: registered.formUrl, paymentId: payment.id };
}

/** Сверяет статус платежа с банком и обновляет заказ при успехе. */
export async function syncSitePayment(
  db: Database,
  params: { readonly companyId: string; readonly customerId: string; readonly orderId: string },
): Promise<{ readonly status: string; readonly paid: boolean }> {
  const config = readSitePaymentConfig();
  if (config === null) {
    throw new AppError('PAYMENT_NOT_CONFIGURED', 'Онлайн-оплата ещё не настроена', 409);
  }

  const rows = await db
    .select({ payment: sitePayments, order: siteOrders })
    .from(sitePayments)
    .innerJoin(siteOrders, eq(siteOrders.id, sitePayments.orderId))
    .where(
      and(
        eq(sitePayments.orderId, params.orderId),
        eq(sitePayments.companyId, params.companyId),
        eq(siteOrders.customerId, params.customerId),
      ),
    )
    .orderBy(desc(sitePayments.createdAt))
    .limit(1);
  const row = rows[0];

  if (row === undefined) {
    throw new NotFoundError('Платёж не найден');
  }

  if (row.payment.providerOrderId === null) {
    return { status: row.payment.status, paid: row.payment.status === 'paid' };
  }

  if (row.payment.status === 'paid') {
    return { status: 'paid', paid: true };
  }

  const remote = await clientFor(config).status(row.payment.providerOrderId);
  const now = new Date();

  await db
    .update(sitePayments)
    .set({
      status: remote.status === 'paid' ? 'paid' : remote.status === 'failed' ? 'failed' : 'created',
      paidAt: remote.status === 'paid' ? now : row.payment.paidAt,
      updatedAt: now,
    })
    .where(eq(sitePayments.id, row.payment.id));

  if (remote.status === 'paid') {
    if (row.order.status === 'new') {
      await db
        .update(siteOrders)
        .set({ status: 'confirmed', updatedAt: now })
        .where(eq(siteOrders.id, row.order.id));
    }

    const existingSpend = await db
      .select({ id: bonusTransactions.id })
      .from(bonusTransactions)
      .where(
        and(
          eq(bonusTransactions.orderKind, 'site_order'),
          eq(bonusTransactions.orderId, row.order.id),
          eq(bonusTransactions.kind, 'spend'),
        ),
      )
      .limit(1);

    if (row.order.bonusSpentKopecks > 0 && existingSpend[0] === undefined) {
      await spendBonusForOrder(db, {
        companyId: params.companyId,
        phone: row.order.phone,
        orderKind: 'site_order',
        orderId: row.order.id,
        orderTotalKopecks: row.order.totalKopecks + row.order.bonusSpentKopecks,
        requestedKopecks: row.order.bonusSpentKopecks,
        reason: 'Оплата бонусами (сайт)',
      });
    } else if (row.order.bonusSpentKopecks === 0) {
      const accrued = await accrueBonusForOrder(db, {
        companyId: params.companyId,
        phone: row.order.phone,
        orderKind: 'site_order',
        orderId: row.order.id,
        paidKopecks: row.order.totalKopecks,
        usedBonusesKopecks: 0,
        siteCustomerId: row.order.customerId,
      });
      if (accrued > 0) {
        await db
          .update(siteOrders)
          .set({ bonusAccruedKopecks: accrued, updatedAt: now })
          .where(eq(siteOrders.id, row.order.id));
      }
    }
  }

  return { status: remote.status, paid: remote.status === 'paid' };
}
