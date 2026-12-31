import { CATALOG_SUPPLIER_IDS } from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { canSeePurchasePrice } from '../lib/orders.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { issueOrder, listIssues } from '../services/issues.js';
import { listReturns, returnToCustomer, returnToSupplier } from '../services/returns.js';
import type { AppDeps } from '../types.js';

const orderParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор заказа'),
});

const issueItemSchema = z
  .object({
    orderItemId: z.uuid('Некорректный идентификатор позиции'),
    qty: z.number().int('Количество должно быть целым').min(1, 'Количество должно быть больше нуля'),
  })
  .strict();

const issueSchema = z
  .object({
    items: z.array(issueItemSchema).min(1).optional(),
    allowDebt: z.boolean().optional(),
    reason: z.string().trim().max(1_000).optional(),
  })
  .strict();

const returnItemSchema = z
  .object({
    orderItemId: z.uuid('Некорректный идентификатор позиции'),
    qty: z.number().int('Количество должно быть целым').min(1, 'Количество должно быть больше нуля'),
  })
  .strict();

const customerReturnSchema = z
  .object({
    items: z.array(returnItemSchema).min(1, 'Укажите позиции возврата'),
    reason: z.string().trim().min(1, 'Укажите причину возврата').max(1_000),
  })
  .strict();

export const supplierReturnSchema = z
  .object({
    supplierId: z.enum(CATALOG_SUPPLIER_IDS),
    items: z.array(returnItemSchema).min(1, 'Укажите позиции возврата'),
    reason: z.string().trim().min(1, 'Укажите причину возврата').max(1_000),
  })
  .strict();

export async function orderDocumentsRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post(
    '/orders/:id/issue',
    { preHandler: requirePermission(deps, 'warehouse:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(orderParamsSchema, request.params);
      const input = parseWithSchema(issueSchema, request.body);

      const detail = await issueOrder(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        role: auth.user.role,
        orderId: id,
        items: input.items,
        allowDebt: input.allowDebt,
        reason: input.reason,
        canSeePurchase: canSeePurchasePrice(auth.user.role),
      });

      return reply.send(detail);
    },
  );

  app.get(
    '/orders/:id/issues',
    { preHandler: requirePermission(deps, 'orders:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(orderParamsSchema, request.params);
      const items = await listIssues(db, auth.company.id, id);

      return reply.send({ items });
    },
  );

  app.get(
    '/orders/:id/returns',
    { preHandler: requirePermission(deps, 'orders:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(orderParamsSchema, request.params);
      const items = await listReturns(db, auth.company.id, id);

      return reply.send({ items });
    },
  );

  app.post(
    '/orders/:id/returns',
    { preHandler: requirePermission(deps, 'orders:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(orderParamsSchema, request.params);
      const input = parseWithSchema(customerReturnSchema, request.body);

      const detail = await returnToCustomer(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        role: auth.user.role,
        orderId: id,
        items: input.items,
        reason: input.reason,
        canSeePurchase: canSeePurchasePrice(auth.user.role),
      });

      return reply.send(detail);
    },
  );

  app.post(
    '/orders/:id/supplier-returns',
    { preHandler: requirePermission(deps, 'warehouse:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(orderParamsSchema, request.params);
      const input = parseWithSchema(supplierReturnSchema, request.body);

      const detail = await returnToSupplier(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        role: auth.user.role,
        orderId: id,
        supplierId: input.supplierId,
        items: input.items,
        reason: input.reason,
        canSeePurchase: canSeePurchasePrice(auth.user.role),
      });

      return reply.send(detail);
    },
  );
}
