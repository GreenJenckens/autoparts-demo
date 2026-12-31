import { NotFoundError } from '@autopartsdemo/core';
import { PAYMENT_METHODS } from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  cancelPayment,
  fiscalStatus,
  getOrderPayments,
  recordPayment,
  refundPayment,
  terminalStatus,
} from '../services/payments.js';
import type { AppDeps } from '../types.js';

const orderParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор заказа'),
});

const paymentParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор платежа'),
});

const createPaymentSchema = z
  .object({
    method: z.enum(PAYMENT_METHODS),
    amountKopecks: z
      .number()
      .int('Сумма должна быть целым числом копеек')
      .min(1, 'Сумма должна быть больше нуля'),
    requestId: z.uuid('requestId должен быть UUID'),
    comment: z.string().trim().max(500).nullish(),
  })
  .strict();

const refundSchema = z
  .object({
    amountKopecks: z
      .number()
      .int('Сумма должна быть целым числом копеек')
      .min(1, 'Сумма должна быть больше нуля'),
    requestId: z.uuid('requestId должен быть UUID'),
    reason: z.string().trim().min(1, 'Укажите причину возврата').max(1_000),
  })
  .strict();

export async function paymentsRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/orders/:id/payments',
    { preHandler: requirePermission(deps, 'orders:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(orderParamsSchema, request.params);
      const result = await getOrderPayments(db, auth.company.id, id);

      if (result === null) {
        throw new NotFoundError('Заказ не найден');
      }

      return reply.send(result);
    },
  );

  app.post(
    '/orders/:id/payments',
    { preHandler: requirePermission(deps, 'orders:payment') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(orderParamsSchema, request.params);
      const input = parseWithSchema(createPaymentSchema, request.body);
      const payment = await recordPayment(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        orderId: id,
        method: input.method,
        amountKopecks: input.amountKopecks,
        requestId: input.requestId,
        comment: input.comment ?? undefined,
      });

      return reply.code(201).send({ payment });
    },
  );

  app.post(
    '/payments/:id/refunds',
    { preHandler: requirePermission(deps, 'orders:payment') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(paymentParamsSchema, request.params);
      const input = parseWithSchema(refundSchema, request.body);
      const refund = await refundPayment(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        paymentId: id,
        amountKopecks: input.amountKopecks,
        requestId: input.requestId,
        reason: input.reason,
      });

      return reply.code(201).send({ refund });
    },
  );

  app.post(
    '/payments/:id/cancel',
    { preHandler: requirePermission(deps, 'orders:payment') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(paymentParamsSchema, request.params);
      const payment = await cancelPayment(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        paymentId: id,
      });

      return reply.send({ payment });
    },
  );

  app.get(
    '/terminal/status',
    { preHandler: requirePermission(deps, 'orders:payment') },
    async (_request, reply) => reply.send(terminalStatus()),
  );

  app.get(
    '/fiscal/status',
    { preHandler: requirePermission(deps, 'finance:read') },
    async (_request, reply) => reply.send(fiscalStatus()),
  );
}
