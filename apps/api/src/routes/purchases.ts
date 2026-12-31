import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  allocatePurchasePayment,
  getPurchaseAccountingContext,
  getPurchaseExpenses,
  reversePurchaseAllocation,
  savePurchaseProfile,
  verifyPurchaseDocument,
} from '../services/purchases/index.js';
import type { AppDeps } from '../types.js';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'Ожидается ГГГГ-ММ-ДД');
const contextQuerySchema = z
  .object({
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    query: z.string().trim().max(200).optional(),
  })
  .strict();
const profileSchema = z
  .object({
    version: z.number().int().min(0),
    draft: z
      .object({
        regime: z.enum(['ausn_income', 'usn_income_expenses']),
        method: z.literal('unit_cost'),
        vatCostBasis: z.enum(['included_nonrecoverable', 'excluded_recoverable']),
        effectiveFrom: dateSchema,
        confirmed: z.literal(true),
      })
      .strict(),
  })
  .strict();
const verificationSchema = z
  .object({
    receiptId: z.uuid('Некорректный идентификатор поступления'),
    version: z.number().int().min(0),
    confirmed: z.boolean(),
    reason: z.string().trim().min(2).max(500),
    supplierDocumentNumber: z.string().trim().max(160).nullish(),
    supplierDocumentDate: dateSchema.nullish(),
  })
  .strict();
const allocationSchema = z
  .object({
    requestId: z.uuid('Некорректный requestId'),
    expenseEntryId: z.uuid('Некорректный идентификатор расхода'),
    lotId: z.uuid('Некорректный идентификатор партии'),
    amount: z.string().trim().min(1).max(20),
    occurredAt: dateSchema.nullish(),
    reason: z.string().trim().min(2).max(500),
  })
  .strict();
const reverseParamsSchema = z.object({ id: z.uuid('Некорректный идентификатор распределения') });
const reverseSchema = z
  .object({ requestId: z.uuid('Некорректный requestId'), reason: z.string().trim().min(2).max(500) })
  .strict();

const OWNER_OPTIONS = { bodyLimit: 64 * 1024 } as const;

/** 10J2 — закупочный учёт: профиль, проверки первички, распределение оплат. Owner-only. */
export async function purchasesRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const owner = { preHandler: requirePermission(deps, 'settings:manage'), ...OWNER_OPTIONS };

  app.get('/finance/purchases', owner, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const query = parseWithSchema(contextQuerySchema, request.query);

    return reply.send(await getPurchaseAccountingContext(db, auth.company.id, query));
  });

  app.put('/finance/purchases/profile', owner, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const body = parseWithSchema(profileSchema, request.body);
    const profile = await savePurchaseProfile(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      version: body.version,
      draft: body.draft,
    });

    return reply.send({ profile });
  });

  app.post('/finance/purchases/verifications', owner, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const body = parseWithSchema(verificationSchema, request.body);
    const verification = await verifyPurchaseDocument(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      input: {
        receiptId: body.receiptId,
        version: body.version,
        confirmed: body.confirmed,
        reason: body.reason,
        supplierDocumentNumber: body.supplierDocumentNumber ?? null,
        supplierDocumentDate: body.supplierDocumentDate ?? null,
      },
    });

    return reply.send({ verification });
  });

  app.post('/finance/purchases/allocations', owner, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const body = parseWithSchema(allocationSchema, request.body);
    const result = await allocatePurchasePayment(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      input: {
        requestId: body.requestId,
        expenseEntryId: body.expenseEntryId,
        lotId: body.lotId,
        amountRub: body.amount,
        occurredAt: body.occurredAt ?? null,
        reason: body.reason,
      },
    });

    return reply.code(result.replayed ? 200 : 201).send(result);
  });

  app.post('/finance/purchases/allocations/:id/reverse', owner, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(reverseParamsSchema, request.params);
    const body = parseWithSchema(reverseSchema, request.body);
    const result = await reversePurchaseAllocation(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      allocationId: id,
      requestId: body.requestId,
      reason: body.reason,
    });

    return reply.code(result.replayed ? 200 : 201).send(result);
  });

  app.get('/finance/purchases/expenses', owner, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);

    return reply.send({ expenses: await getPurchaseExpenses(db, auth.company.id) });
  });
}
