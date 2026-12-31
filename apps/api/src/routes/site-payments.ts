/** Онлайн-оплата заказов сайта через интернет-эквайринг Альфа-Банка. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireSiteCustomer, siteCompanyId } from '../plugins/site-auth.js';
import { createSitePayment, syncSitePayment } from '../services/site-payments.js';
import { getBonusBalance } from '../services/bonuses.js';
import { bonusTransactions } from '@autopartsdemo/db';
import { and, desc, eq } from 'drizzle-orm';
import type { AppDeps } from '../types.js';

const orderParamsSchema = z.object({ id: z.uuid('Некорректный id заказа') });

function rateLimit(max: number): {
  max: number;
  timeWindow: string;
  keyGenerator: (request: FastifyRequest) => string;
} {
  return {
    max,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.siteCustomer?.id ?? request.ip,
  };
}

export async function sitePaymentRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post('/orders/:id/payment', { config: { rateLimit: rateLimit(10) } }, async (request, reply) => {
    const customer = requireSiteCustomer(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(orderParamsSchema, request.params);

    const result = await createSitePayment(db, {
      companyId: siteCompanyId(deps),
      customerId: customer.id,
      orderId: id,
    });

    return reply.code(201).send(result);
  });

  app.get('/orders/:id/payment', { config: { rateLimit: rateLimit(30) } }, async (request) => {
    const customer = requireSiteCustomer(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(orderParamsSchema, request.params);

    const status = await syncSitePayment(db, {
      companyId: siteCompanyId(deps),
      customerId: customer.id,
      orderId: id,
    });

    return status;
  });

  app.get('/bonuses', { config: { rateLimit: rateLimit(30) } }, async (request) => {
    const customer = requireSiteCustomer(request);
    const db = requireDb(deps);
    const companyId = siteCompanyId(deps);
    const balanceKopecks = await getBonusBalance(db, companyId, customer.phone);
    const rows = await db
      .select({
        id: bonusTransactions.id,
        kind: bonusTransactions.kind,
        amountKopecks: bonusTransactions.amountKopecks,
        reason: bonusTransactions.reason,
        createdAt: bonusTransactions.createdAt,
      })
      .from(bonusTransactions)
      .where(
        and(
          eq(bonusTransactions.companyId, companyId),
          eq(bonusTransactions.phone, customer.phone.replace(/\D+/gu, '').slice(-10)),
        ),
      )
      .orderBy(desc(bonusTransactions.createdAt))
      .limit(20);

    return {
      balanceKopecks,
      maxSpendPercent: 30,
      items: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
    };
  });
}
