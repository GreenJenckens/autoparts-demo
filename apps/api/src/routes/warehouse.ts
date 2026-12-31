import { RECEIPT_STATUSES } from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  getReceiptDetail,
  listLots,
  listMovements,
  listReceipts,
  receiveReceipt,
} from '../services/receiving.js';
import type { AppDeps } from '../types.js';

const receiptParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор приёмки'),
});

const queueQuerySchema = z
  .object({
    status: z.enum(RECEIPT_STATUSES).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

const stockQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .strict();

const movementsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const receiveItemSchema = z
  .object({
    receiptItemId: z.uuid('Некорректный идентификатор позиции приёмки'),
    qty: z.number().int('Количество должно быть целым').min(1, 'Количество должно быть больше нуля'),
  })
  .strict();

const receiveSchema = z
  .object({
    items: z.array(receiveItemSchema).min(1, 'Укажите хотя бы одну позицию приёмки'),
    expectedVersion: z.number().int().min(1),
  })
  .strict();

export async function warehouseRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/warehouse/receipts',
    { preHandler: requirePermission(deps, 'warehouse:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(queueQuerySchema, request.query);
      const items = await listReceipts(db, auth.company.id, query.status, query.limit);

      return reply.send({ items });
    },
  );

  app.get(
    '/warehouse/receipts/:id',
    { preHandler: requirePermission(deps, 'warehouse:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(receiptParamsSchema, request.params);

      return reply.send(await getReceiptDetail(db, auth.company.id, id));
    },
  );

  app.post(
    '/warehouse/receipts/:id/receive',
    { preHandler: requirePermission(deps, 'warehouse:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(receiptParamsSchema, request.params);
      const input = parseWithSchema(receiveSchema, request.body);

      const result = await receiveReceipt(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        receiptId: id,
        items: input.items,
        expectedVersion: input.expectedVersion,
      });

      return reply.send(result);
    },
  );

  app.get(
    '/warehouse/lots',
    { preHandler: requirePermission(deps, 'warehouse:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(stockQuerySchema, request.query);
      const items = await listLots(db, auth.company.id, query.limit);

      return reply.send({ items });
    },
  );

  app.get(
    '/warehouse/movements',
    { preHandler: requirePermission(deps, 'warehouse:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(movementsQuerySchema, request.query);
      const items = await listMovements(db, auth.company.id, query.limit);

      return reply.send({ items });
    },
  );
}
