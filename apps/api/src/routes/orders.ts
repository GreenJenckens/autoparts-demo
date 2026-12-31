import { NotFoundError } from '@autopartsdemo/core';
import { ORDER_STATUSES } from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { canSeePurchasePrice, ORDER_LIST_LIMIT_MAX } from '../lib/orders.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  addOrderItem,
  cancelOrder,
  changeOrderStatus,
  createOrderFromCart,
  getOrderDetail,
  listOrders,
  removeOrderItem,
  updateOrderItem,
} from '../services/orders.js';
import { listIncomingSiteOrders } from '../services/site-orders.js';
import type { AppDeps } from '../types.js';

const orderParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор заказа'),
});

const orderItemParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор заказа'),
  itemId: z.uuid('Некорректный идентификатор позиции'),
});

const listQuerySchema = z
  .object({
    status: z.enum(ORDER_STATUSES).optional(),
    search: z.string().trim().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(ORDER_LIST_LIMIT_MAX).default(20),
  })
  .strict();

const createOrderSchema = z
  .object({
    clientId: z.uuid('Некорректный идентификатор клиента'),
    requestId: z.uuid('requestId должен быть UUID'),
    comment: z.string().trim().max(2_000).nullish(),
    cartItemIds: z.array(z.uuid('Некорректная позиция корзины')).min(1).max(100).optional(),
  })
  .strict();

const changeStatusSchema = z
  .object({
    to: z.enum(ORDER_STATUSES),
    reason: z.string().trim().max(1_000).nullish(),
    expectedVersion: z.number().int().min(1),
  })
  .strict();

/**
 * Отмена заказа. `expectedVersion` необязателен: новый фронт передаёт версию карточки
 * и получает 409 `VERSION_CONFLICT` при устаревших данных; старый закэшированный фронт
 * без поля продолжает работать (в транзакции всё равно проверяется актуальная версия).
 */
export const cancelSchema = z
  .object({
    reason: z.string().trim().min(1, 'Укажите причину отмены').max(1_000),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();

const priceKopecksSchema = z
  .number()
  .int('Цена должна быть целым числом копеек')
  .min(0, 'Цена не может быть отрицательной')
  .max(1_000_000_000, 'Слишком большая цена');

const updateOrderItemSchema = z
  .object({
    qty: z
      .number()
      .int('Количество должно быть целым')
      .min(1, 'Количество должно быть больше нуля')
      .max(1_000, 'Количество не больше 1000')
      .optional(),
    retailPriceKopecks: priceKopecksSchema.optional(),
    expectedVersion: z.number().int().min(1),
    reason: z.string().trim().max(500).nullish(),
  })
  .strict()
  .refine(
    (value) => value.qty !== undefined || value.retailPriceKopecks !== undefined,
    'Укажите количество и/или розничную цену',
  );

const orderLineSchema = z
  .object({
    brand: z.string().trim().min(1, 'Укажите бренд').max(200, 'Бренд — не больше 200 символов'),
    article: z.string().trim().min(1, 'Укажите артикул').max(256, 'Артикул — не больше 256 символов'),
    name: z.string().trim().min(1, 'Укажите название').max(1_000, 'Название — не больше 1000 символов'),
    qty: z.number().int().min(1, 'Количество должно быть больше нуля').max(1_000, 'Количество не больше 1000'),
    retailPriceKopecks: priceKopecksSchema,
    purchasePriceKopecks: priceKopecksSchema.nullish(),
    deliveryDays: z.number().int().min(0).max(365).optional(),
    isOriginal: z.boolean().optional(),
  })
  .strict();

const addOrderItemSchema = z
  .object({
    item: orderLineSchema,
    expectedVersion: z.number().int().min(1),
    reason: z.string().trim().max(500).nullish(),
  })
  .strict();

const removeOrderItemQuerySchema = z
  .object({
    expectedVersion: z.coerce.number().int().min(1),
  })
  .strict();

export async function ordersRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/incoming-site-orders', { preHandler: requirePermission(deps, 'orders:read') }, async (request) => {
    const { offset, limit } = parseWithSchema(z.object({ offset: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(50).default(20) }), request.query);
    return listIncomingSiteOrders(requireDb(deps), requireAuth(request).company.id, offset, limit);
  });
  app.get('/orders', { preHandler: requirePermission(deps, 'orders:read') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const query = parseWithSchema(listQuerySchema, request.query);
    const items = await listOrders(
      db,
      auth.company.id,
      { status: query.status, search: query.search, limit: query.limit },
      canSeePurchasePrice(auth.user.role),
    );

    return reply.send({ items });
  });

  app.post('/orders', { preHandler: requirePermission(deps, 'orders:write') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const input = parseWithSchema(createOrderSchema, request.body);
    const detail = await createOrderFromCart(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      role: auth.user.role,
      clientId: input.clientId,
      requestId: input.requestId,
      comment: input.comment ?? undefined,
      cartItemIds: input.cartItemIds,
      canSeePurchase: canSeePurchasePrice(auth.user.role),
    });

    return reply.code(201).send(detail);
  });

  app.get('/orders/:id', { preHandler: requirePermission(deps, 'orders:read') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(orderParamsSchema, request.params);
    const detail = await getOrderDetail(db, {
      companyId: auth.company.id,
      orderId: id,
      role: auth.user.role,
      canSeePurchase: canSeePurchasePrice(auth.user.role),
    });

    if (detail === null) {
      throw new NotFoundError('Заказ не найден');
    }

    return reply.send(detail);
  });

  app.patch(
    '/orders/:id/status',
    { preHandler: requirePermission(deps, 'orders:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(orderParamsSchema, request.params);
      const input = parseWithSchema(changeStatusSchema, request.body);
      const detail = await changeOrderStatus(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        role: auth.user.role,
        orderId: id,
        to: input.to,
        reason: input.reason ?? undefined,
        expectedVersion: input.expectedVersion,
        canSeePurchase: canSeePurchasePrice(auth.user.role),
      });

      return reply.send(detail);
    },
  );

  app.patch(
    '/orders/:id/items/:itemId',
    { preHandler: requirePermission(deps, 'orders:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const params = parseWithSchema(orderItemParamsSchema, request.params);
      const input = parseWithSchema(updateOrderItemSchema, request.body);
      const detail = await updateOrderItem(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        role: auth.user.role,
        orderId: params.id,
        itemId: params.itemId,
        qty: input.qty,
        retailPriceKopecks: input.retailPriceKopecks,
        expectedVersion: input.expectedVersion,
        reason: input.reason ?? undefined,
        canSeePurchase: canSeePurchasePrice(auth.user.role),
      });

      return reply.send(detail);
    },
  );

  app.post(
    '/orders/:id/items',
    { preHandler: requirePermission(deps, 'orders:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const params = parseWithSchema(orderParamsSchema, request.params);
      const input = parseWithSchema(addOrderItemSchema, request.body);
      const detail = await addOrderItem(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        role: auth.user.role,
        orderId: params.id,
        input: {
          brand: input.item.brand,
          article: input.item.article,
          name: input.item.name,
          qty: input.item.qty,
          retailPriceKopecks: input.item.retailPriceKopecks,
          purchasePriceKopecks: input.item.purchasePriceKopecks ?? null,
          deliveryDays: input.item.deliveryDays,
          isOriginal: input.item.isOriginal,
        },
        expectedVersion: input.expectedVersion,
        canSeePurchase: canSeePurchasePrice(auth.user.role),
      });

      return reply.code(201).send(detail);
    },
  );

  app.delete(
    '/orders/:id/items/:itemId',
    { preHandler: requirePermission(deps, 'orders:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const params = parseWithSchema(orderItemParamsSchema, request.params);
      const query = parseWithSchema(removeOrderItemQuerySchema, request.query);
      const detail = await removeOrderItem(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        role: auth.user.role,
        orderId: params.id,
        itemId: params.itemId,
        expectedVersion: query.expectedVersion,
        canSeePurchase: canSeePurchasePrice(auth.user.role),
      });

      return reply.send(detail);
    },
  );

  app.post(
    '/orders/:id/cancel',
    { preHandler: requirePermission(deps, 'orders:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(orderParamsSchema, request.params);
      const input = parseWithSchema(cancelSchema, request.body);
      const detail = await cancelOrder(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        role: auth.user.role,
        orderId: id,
        reason: input.reason,
        ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
        canSeePurchase: canSeePurchasePrice(auth.user.role),
      });

      return reply.send(detail);
    },
  );
}
