import { CATALOG_SUPPLIER_IDS } from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { canSeePurchasePrice } from '../lib/orders.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  addItemFromQuote,
  addManualItem,
  clearCart,
  deleteCartItem,
  getCartDto,
  getOrCreateCart,
  updateCartItem,
} from '../services/cart.js';
import type { AppDeps } from '../types.js';

const itemIdParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор позиции корзины'),
});

const qtySchema = z.number().int('Количество должно быть целым').min(1, 'Количество должно быть больше нуля').max(1000, 'Количество не больше 1000');

const quoteItemSchema = z
  .object({
    quoteOfferId: z.uuid('Некорректный идентификатор предложения'),
    qty: qtySchema,
  })
  .strict();

export const manualSnapshotSchema = z
  .object({
    supplierId: z.enum(CATALOG_SUPPLIER_IDS).nullish(),
    brand: z.string().trim().min(1, 'Укажите бренд').max(200),
    article: z.string().trim().min(1, 'Укажите артикул').max(256),
    name: z.string().trim().min(1, 'Укажите название').max(1_000),
    retailPriceKopecks: z.number().int().min(0, 'Розничная цена не может быть отрицательной'),
    purchasePriceKopecks: z.number().int().min(0).optional(),
    deliveryDays: z.number().int().min(0).max(365).optional(),
    isOriginal: z.boolean().optional(),
  })
  .strict();

export const addItemSchema = z.union([
  quoteItemSchema,
  z.object({ qty: qtySchema, snapshot: manualSnapshotSchema }).strict(),
]);

const updateItemSchema = z
  .object({
    qty: qtySchema.optional(),
    retailPriceKopecks: z.number().int().min(0, 'Розничная цена не может быть отрицательной').optional(),
  })
  .strict()
  .refine(
    (value) => value.qty !== undefined || value.retailPriceKopecks !== undefined,
    'Укажите qty и/или retailPriceKopecks',
  );

export async function cartRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/cart', { preHandler: requirePermission(deps, 'orders:write') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const cart = await getOrCreateCart(db, auth.company.id, auth.user.id);
    const dto = await getCartDto(db, cart, canSeePurchasePrice(auth.user.role));

    return reply.send(dto);
  });

  app.post('/cart/items', { preHandler: requirePermission(deps, 'orders:write') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const input = parseWithSchema(addItemSchema, request.body);
    const cart = await getOrCreateCart(db, auth.company.id, auth.user.id);

    if ('quoteOfferId' in input) {
      await addItemFromQuote(db, auth.company.id, cart, input.quoteOfferId, input.qty);
    } else {
      await addManualItem(db, cart, input.snapshot, input.qty);
    }

    const dto = await getCartDto(db, cart, canSeePurchasePrice(auth.user.role));

    return reply.code(201).send(dto);
  });

  app.patch('/cart/items/:id', { preHandler: requirePermission(deps, 'orders:write') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(itemIdParamsSchema, request.params);
    const input = parseWithSchema(updateItemSchema, request.body);
    const cart = await getOrCreateCart(db, auth.company.id, auth.user.id);
    const updated = await updateCartItem(db, cart, id, input);

    if (!updated) {
      return reply.code(404).send({
        error: {
          code: 'NOT_FOUND',
          message: 'Позиция корзины не найдена',
          requestId: request.id,
        },
      });
    }

    const dto = await getCartDto(db, cart, canSeePurchasePrice(auth.user.role));

    return reply.send(dto);
  });

  app.delete('/cart/items/:id', { preHandler: requirePermission(deps, 'orders:write') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(itemIdParamsSchema, request.params);
    const cart = await getOrCreateCart(db, auth.company.id, auth.user.id);
    const deleted = await deleteCartItem(db, cart, id);

    if (!deleted) {
      return reply.code(404).send({
        error: {
          code: 'NOT_FOUND',
          message: 'Позиция корзины не найдена',
          requestId: request.id,
        },
      });
    }

    return reply.code(204).send();
  });

  app.post('/cart/clear', { preHandler: requirePermission(deps, 'orders:write') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const cart = await getOrCreateCart(db, auth.company.id, auth.user.id);
    await clearCart(db, cart);

    return reply.code(204).send();
  });
}
