import { CATALOG_SUPPLIER_IDS, SUPPLIER_ORDER_STATUSES } from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { supplierRegistry } from '../lib/suppliers.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  createSupplierOrder,
  getSupplierOrderContact,
  listSupplierOrders,
  markSupplierOrderSent,
  preflightSupplierOrder,
  saveSupplierOrderContact,
  sendSupplierOrder,
} from '../services/supplier-orders.js';
import type { AppDeps } from '../types.js';

const supplierOrderParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор заказа поставщику'),
});

const orderParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор заказа'),
});

const queueQuerySchema = z
  .object({
    status: z.enum(SUPPLIER_ORDER_STATUSES).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const preflightQuerySchema = z
  .object({
    supplierId: z.enum(CATALOG_SUPPLIER_IDS),
    addressId: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
  .refine((input) => !input.addressId || input.supplierId === 'megaros', {
    message: 'Параметр адреса неприменим для этого поставщика',
  });

const supplierOrderItemsInputSchema = z
  .array(
    z
      .object({
        orderItemId: z.uuid('Некорректный идентификатор позиции'),
        qty: z.number().int().min(1, 'Количество должно быть положительным').max(100000),
        comment: z.string().trim().max(200).optional(),
      })
      .strict(),
  )
  .min(1)
  .optional();

const supplierOrderParamsInputSchema = z
  .object({
    paymentMethodId: z.string().trim().max(64).optional(),
    deliveryMethodId: z.string().trim().max(64).optional(),
    addressId: z.string().trim().max(64).optional(),
    organizationId: z.string().trim().max(64).optional(),
    shipmentOfficeId: z.string().trim().min(1).max(64).optional(),
    shipmentDate: z.string().trim().min(1).max(64).optional(),
    accountScope: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
    partialDelivery: z.boolean().optional(),
    contactName: z.string().trim().max(200),
    contactPhone: z.string().trim().max(32),
    comment: z.string().trim().max(500).optional(),
  })
  .strict();

const supplierOrderContactSchema = z
  .object({
    name: z.string().trim().min(1, 'Укажите имя').max(200),
    phone: z.string().trim().min(5, 'Укажите телефон').max(32),
  })
  .strict();

export const createSupplierOrderSchema = z
  .object({
    supplierId: z.enum(CATALOG_SUPPLIER_IDS),
    orderItemIds: z.array(z.uuid('Некорректный идентификатор позиции')).min(1).optional(),
    items: supplierOrderItemsInputSchema,
    params: supplierOrderParamsInputSchema.optional(),
  })
  .strict()
  .superRefine(({ supplierId, params }, ctx) => {
    if (!params) return;
    if (supplierId === 'megaros') {
      if (params.contactName || params.contactPhone)
        ctx.addIssue({ code: 'custom', path: ['params'], message: 'Контакты не требуются для Мегароса' });
      return;
    }
    if (params.shipmentOfficeId || params.shipmentDate || params.accountScope)
      ctx.addIssue({ code: 'custom', path: ['params'], message: 'Неприменимые параметры поставщика' });
    if (params.contactName.length < 1)
      ctx.addIssue({ code: 'custom', path: ['params', 'contactName'], message: 'Укажите контактное лицо' });
    if (params.contactPhone.length < 5)
      ctx.addIssue({ code: 'custom', path: ['params', 'contactPhone'], message: 'Укажите телефон' });
  });

export const sendMegarosDraftSchema = z.object({
  items: supplierOrderItemsInputSchema.unwrap(),
  params: supplierOrderParamsInputSchema.refine(
    (p) => !p.contactName && !p.contactPhone && Boolean(p.accountScope),
    { message: 'Нужны подтверждённые условия учётной записи, контакты не передаются' },
  ),
}).strict();

const markSentSchema = z
  .object({
    method: z.literal('manual'),
    note: z.string().trim().min(1, 'Укажите примечание').max(500),
    /** Номер закупки у поставщика (вводится вручную, виден бухгалтеру в карточке заказа). */
    purchaseNumber: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

function supplierTitles(deps: AppDeps): ReadonlyMap<string, string> {
  const registry = supplierRegistry(deps);

  return new Map(registry.list().map((adapter) => [adapter.id as string, adapter.title]));
}

export async function supplierOrdersRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/supplier-orders',
    { preHandler: requirePermission(deps, 'purchases:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(queueQuerySchema, request.query);
      const items = await listSupplierOrders(
        db,
        auth.company.id,
        query.status,
        query.limit,
        supplierTitles(deps),
      );

      return reply.send({ items });
    },
  );

  app.get(
    '/orders/:id/supplier-orders/preflight',
    { preHandler: requirePermission(deps, 'purchases:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(orderParamsSchema, request.params);
      const query = parseWithSchema(preflightQuerySchema, request.query);
      const preflight = await preflightSupplierOrder(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        userName: auth.user.name,
        orderId: id,
        supplierId: query.supplierId,
        ...(query.addressId === undefined ? {} : { addressId: query.addressId }),
        suppliers: supplierRegistry(deps),
      });

      return reply.send(preflight);
    },
  );

  app.post(
    '/orders/:id/supplier-orders',
    { preHandler: requirePermission(deps, 'purchases:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(orderParamsSchema, request.params);
      const input = parseWithSchema(createSupplierOrderSchema, request.body);
      const supplierOrder = await createSupplierOrder(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        orderId: id,
        supplierId: input.supplierId,
        orderItemIds: input.orderItemIds,
        items: input.items,
        params: input.params,
      });

      return reply.code(201).send({ supplierOrder });
    },
  );

  app.get(
    '/settings/supplier-order-contact',
    { preHandler: requirePermission(deps, 'purchases:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      return reply.send({ contact: await getSupplierOrderContact(db, auth.company.id, auth.user.id) });
    },
  );

  app.put(
    '/settings/supplier-order-contact',
    { preHandler: requirePermission(deps, 'purchases:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(supplierOrderContactSchema, request.body);
      const contact = await saveSupplierOrderContact(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        name: input.name,
        phone: input.phone,
      });

      return reply.send({ contact });
    },
  );

  app.post(
    '/supplier-orders/:id/send',
    { preHandler: requirePermission(deps, 'purchases:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(supplierOrderParamsSchema, request.params);
      const override = request.body === undefined ? undefined : parseWithSchema(sendMegarosDraftSchema, request.body);
      const result = await sendSupplierOrder(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        supplierOrderId: id,
        ...(override ? { items: override.items, orderParams: override.params } : {}),
        suppliers: supplierRegistry(deps),
      });

      // blocked_external/failed — это честный статус операции, не HTTP-ошибка.
      return reply.send(result);
    },
  );

  app.post(
    '/supplier-orders/:id/mark-sent',
    { preHandler: requirePermission(deps, 'purchases:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(supplierOrderParamsSchema, request.params);
      const input = parseWithSchema(markSentSchema, request.body);
      const supplierOrder = await markSupplierOrderSent(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        supplierOrderId: id,
        note: input.note,
        purchaseNumber: input.purchaseNumber,
      });

      return reply.send({ supplierOrder });
    },
  );
}
