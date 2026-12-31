import type { FastifyInstance } from 'fastify';
import { PAYMENT_METHODS } from '@autopartsdemo/db';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  backfillFinanceFees,
  confirmFinanceFee,
  getFinanceFeeSettings,
  listFinanceFees,
  saveFinanceFeeSettings,
} from '../services/finance-fees/index.js';
import type { AppDeps } from '../types.js';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'Ожидается ГГГГ-ММ-ДД');
const settingsPutSchema = z
  .object({ revision: z.number().int().min(0), draft: z.unknown() })
  .strict();
const listQuerySchema = z
  .object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    method: z.enum(PAYMENT_METHODS).optional(),
    status: z.enum(['unknown', 'estimated', 'confirmed']).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
const backfillSchema = z
  .object({
    from: dateSchema,
    to: dateSchema,
    limit: z.number().int().min(1).max(5_000).optional(),
  })
  .strict();
const assessmentParamsSchema = z.object({ id: z.uuid('Некорректный идентификатор комиссии') });
const confirmSchema = z
  .object({
    version: z.number().int().min(1),
    amount: z.string().trim().min(1).max(20),
    occurredAt: dateSchema.nullish(),
    reason: z.string().trim().min(2).max(500),
  })
  .strict();

const OWNER_OPTIONS = { bodyLimit: 64 * 1024 } as const;

/**
 * 10J1 — комиссии эквайринга: тарифы (owner), оценки, ручное подтверждение и
 * привязка ровно одной расходной проводки. Без реальных банковских вызовов.
 */
export async function financeFeesRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/finance/fees/settings',
    { preHandler: requirePermission(deps, 'settings:manage'), ...OWNER_OPTIONS },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);

      return reply.send({ settings: await getFinanceFeeSettings(db, auth.company.id) });
    },
  );

  app.put(
    '/finance/fees/settings',
    { preHandler: requirePermission(deps, 'settings:manage'), ...OWNER_OPTIONS },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const body = parseWithSchema(settingsPutSchema, request.body);
      const settings = await saveFinanceFeeSettings(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        revision: body.revision,
        draft: body.draft,
      });

      return reply.send({ settings });
    },
  );

  app.get(
    '/finance/fees',
    { preHandler: requirePermission(deps, 'finance:read'), ...OWNER_OPTIONS },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(listQuerySchema, request.query);

      return reply.send(await listFinanceFees(db, auth.company.id, query));
    },
  );

  app.post(
    '/finance/fees/backfill',
    { preHandler: requirePermission(deps, 'settings:manage'), ...OWNER_OPTIONS },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const body = parseWithSchema(backfillSchema, request.body);

      return reply.send(
        await backfillFinanceFees(db, {
          companyId: auth.company.id,
          userId: auth.user.id,
          from: body.from,
          to: body.to,
          limit: body.limit,
        }),
      );
    },
  );

  app.post(
    '/finance/fees/:id/confirm',
    { preHandler: requirePermission(deps, 'settings:manage'), ...OWNER_OPTIONS },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(assessmentParamsSchema, request.params);
      const body = parseWithSchema(confirmSchema, request.body);

      return reply.send({
        assessment: await confirmFinanceFee(db, {
          companyId: auth.company.id,
          userId: auth.user.id,
          assessmentId: id,
          version: body.version,
          amountRub: body.amount,
          occurredAt: body.occurredAt ?? null,
          reason: body.reason,
        }),
      });
    },
  );
}
