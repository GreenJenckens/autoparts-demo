/** Заказы покупателей сайта: создание заявки, список и карточка. */
import { AppError } from '@autopartsdemo/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireSiteCustomer, siteCompanyId } from '../plugins/site-auth.js';
import {
  SiteOrderError,
  createSiteOrder,
  getSiteOrder,
  listSiteOrders,
} from '../services/site-orders.js';
import type { AppDeps } from '../types.js';

const orderItemSchema = z
  .object({
    brand: z.string().trim().min(1).max(120),
    article: z.string().trim().min(1).max(240),
    name: z.string().trim().max(240).optional(),
    quantity: z.number().int().min(1).max(99),
    expectedPriceKopecks: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    expectedDeliveryDays: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict();

const createOrderSchema = z
  .object({
    customerName: z.string().trim().min(1).max(200),
    phone: z.string().trim().min(5).max(40).regex(/^[0-9+()\-\s]+$/u, 'Некорректный телефон'),
    email: z.string().trim().email('Некорректный email').max(320),
    deliveryMethod: z.enum(['pickup', 'delivery']),
    address: z.string().trim().max(500).optional(),
    comment: z.string().trim().max(1000).optional(),
    useBonusesKopecks: z.number().int().min(0).max(10_000_000).optional(),
    items: z.array(orderItemSchema).min(1, 'Корзина пуста').max(20, 'Слишком много позиций'),
  })
  .strict();

const orderParamsSchema = z.object({ id: z.string().uuid('Некорректный id заказа') });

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

export async function siteOrderRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post('/orders', { config: { rateLimit: rateLimit(5) } }, async (request, reply) => {
    const customer = requireSiteCustomer(request);
    const db = requireDb(deps);
    const companyId = siteCompanyId(deps);
    const body = parseWithSchema(createOrderSchema, request.body);

    try {
      const order = await createSiteOrder({
        db,
        companyId,
        customerId: customer.id,
        customerName: body.customerName,
        phone: body.phone,
        email: body.email,
        deliveryMethod: body.deliveryMethod,
        ...(body.address === undefined ? {} : { address: body.address }),
        ...(body.comment === undefined ? {} : { comment: body.comment }),
        items: body.items,
        ...(deps.suppliers === undefined ? {} : { suppliers: deps.suppliers }),
        ...(deps.photoLibraryTransport === undefined
          ? {}
          : { photoLibraryTransport: deps.photoLibraryTransport }),
      });

      return reply.code(201).send({ order });
    } catch (error) {
      if (error instanceof SiteOrderError) {
        throw new AppError(error.code, error.message, error.statusCode);
      }
      throw error;
    }
  });

  app.get('/orders', { config: { rateLimit: rateLimit(30) } }, async (request, reply) => {
    const customer = requireSiteCustomer(request);
    const db = requireDb(deps);
    const companyId = siteCompanyId(deps);
    const items = await listSiteOrders(db, companyId, customer.id);

    return reply.send({ items });
  });

  app.get('/orders/:id', { config: { rateLimit: rateLimit(30) } }, async (request, reply) => {
    const customer = requireSiteCustomer(request);
    const db = requireDb(deps);
    const companyId = siteCompanyId(deps);
    const params = parseWithSchema(orderParamsSchema, request.params);
    const order = await getSiteOrder(db, companyId, customer.id, params.id);
    if (order === null) throw new AppError('ORDER_NOT_FOUND', 'Заказ не найден', 404);

    return reply.send({ order });
  });
}
