import { KOMTET_SNO_VALUES, KOMTET_VAT_RATES } from '@autopartsdemo/integrations';
import { NotFoundError } from '@autopartsdemo/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  buildFiscalPreview,
  checkFiscalAccess,
  getFiscalSettings,
  saveFiscalSettings,
} from '../services/fiscal-settings.js';
import {
  createReceipt,
  getReceipt,
  listReceipts,
  sendReceipt,
  syncReceipt,
} from '../services/fiscal-receipts.js';
import type { AppDeps } from '../types.js';

const FISCAL_SETTINGS_PATH = '/settings/fiscal/komtet';

const RECEIPT_STATUSES = [
  'pending',
  'queued',
  'succeeded',
  'failed',
  'unknown',
  'blocked_external',
] as const;

const receiptParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор фискального чека'),
});

const receiptCreateSchema = z
  .object({
    orderId: z.uuid('Некорректный идентификатор заказа'),
    requestId: z.uuid('requestId должен быть UUID'),
    previewHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/u, 'previewHash должен быть SHA-256 в hex'),
    kind: z.enum(['sale', 'refund']).optional(),
    intent: z.enum(['sell', 'sellReturn']).optional(),
    sourceReceiptId: z.uuid('Некорректный идентификатор исходного чека').optional(),
    purpose: z.enum(['payment', 'settlement']).optional(),
    paymentMethod: z.enum(['full_payment', 'pre_payment_full', 'pre_payment_part']).optional(),
    allocations: z
      .array(
        z
          .object({
            orderLineId: z.uuid('Некорректный идентификатор позиции'),
            amountKopecks: z.number().int().min(1),
          })
          .strict(),
      )
      .optional(),
    recipient: z
      .object({
        email: z.email('Некорректный email получателя').nullish(),
        phone: z.string().trim().max(50).nullish(),
      })
      .strict()
      .optional(),
    print: z.boolean().optional(),
    vat: z.enum(KOMTET_VAT_RATES).optional(),
    paymentId: z.uuid('Некорректный идентификатор платежа').optional(),
    refundId: z.uuid('Некорректный идентификатор возврата').optional(),
  })
  .strict();

const receiptListQuerySchema = z
  .object({
    orderId: z.uuid('Некорректный идентификатор заказа').optional(),
    status: z.enum(RECEIPT_STATUSES).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

const secretSchema = z
  .object({
    shopId: z.string().trim().min(1, 'Укажите shopId КОМТЕТ').max(200),
    secretKey: z.string().trim().min(1, 'Укажите секретный ключ КОМТЕТ').max(200),
    queueId: z.string().trim().min(1, 'Укажите queueId КОМТЕТ').max(200),
  })
  .strict();

const saveSettingsSchema = z
  .object({
    expectedVersion: z.number().int().min(0),
    enabled: z.boolean().optional(),
    paymentAddress: z.string().trim().max(500).nullish(),
    companyInn: z.string().trim().regex(/^(?:\d{10}|\d{12})$/u, 'ИНН: 10 или 12 цифр').nullish(),
    sno: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(4), z.literal(5)]).nullish(),
    defaultVat: z.enum(KOMTET_VAT_RATES).nullish(),
    fiscalResponsibility: z.enum(['unset', 'crm', 'external']).optional(),
    secret: secretSchema.optional(),
  })
  .strict();

const previewSchema = z
  .object({
    orderId: z.uuid('Некорректный идентификатор заказа'),
    kind: z.enum(['sale', 'refund']).optional(),
    intent: z.enum(['sell', 'sellReturn']).optional(),
    refundId: z.uuid('Некорректный идентификатор возврата').optional(),
    sourceReceiptId: z.uuid('Некорректный идентификатор исходного чека').optional(),
    purpose: z.enum(['payment', 'settlement']).optional(),
    paymentMethod: z.enum(['full_payment', 'pre_payment_full', 'pre_payment_part']).optional(),
    allocations: z
      .array(
        z
          .object({
            orderLineId: z.uuid('Некорректный идентификатор позиции'),
            amountKopecks: z.number().int().min(1, 'Сумма распределения должна быть больше нуля'),
          })
          .strict(),
      )
      .optional(),
    recipient: z
      .object({
        email: z.email('Некорректный email получателя').nullish(),
        phone: z.string().trim().max(50).nullish(),
      })
      .strict()
      .optional(),
    print: z.boolean().optional(),
    vat: z.enum(KOMTET_VAT_RATES).optional(),
  })
  .strict();

/**
 * КОМТЕТ: настройки фискального контура, read-only проверка доступа и
 * предпросмотр чека. Отправка чеков (10B2b) здесь не выполняется.
 */
export async function fiscalRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    FISCAL_SETTINGS_PATH,
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const settings = await getFiscalSettings(db, auth.company.id);

      return reply.send({ settings });
    },
  );

  app.put(
    FISCAL_SETTINGS_PATH,
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(saveSettingsSchema, request.body);
      const settings = await saveFiscalSettings(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        input: {
          expectedVersion: input.expectedVersion,
          enabled: input.enabled,
          paymentAddress: input.paymentAddress,
          companyInn: input.companyInn,
          sno: input.sno,
          defaultVat: input.defaultVat,
          fiscalResponsibility: input.fiscalResponsibility,
          secret: input.secret,
        },
      });

      return reply.send({ settings });
    },
  );

  app.post(
    '/settings/fiscal/check',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const result = await checkFiscalAccess(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        transport: deps.fiscalTransport,
      });

      return reply.send(result);
    },
  );

  app.post(
    '/fiscal/preview',
    { preHandler: requirePermission(deps, 'orders:payment') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const body = parseWithSchema(previewSchema, request.body);
      const { preview } = await buildFiscalPreview(db, {
        companyId: auth.company.id,
        request: {
          orderId: body.orderId,
          ...(body.kind === undefined ? {} : { kind: body.kind }),
          ...(body.intent === undefined ? {} : { intent: body.intent }),
          ...(body.refundId === undefined ? {} : { refundId: body.refundId }),
          ...(body.sourceReceiptId === undefined ? {} : { sourceReceiptId: body.sourceReceiptId }),
          ...(body.purpose === undefined ? {} : { purpose: body.purpose }),
          ...(body.paymentMethod === undefined ? {} : { paymentMethod: body.paymentMethod }),
          allocations: body.allocations,
          recipient: body.recipient ?? undefined,
          print: body.print ?? true,
          vat: body.vat,
        },
      });

      return reply.send({
        preview,
        previewHash: preview.previewHash,
        canSend: preview.canSend,
        issues: preview.issues,
        warnings: preview.warnings,
      });
    },
  );

  app.get(
    '/fiscal/receipts',
    { preHandler: requirePermission(deps, 'finance:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(receiptListQuerySchema, request.query);
      const result = await listReceipts(db, auth.company.id, query);

      return reply.send(result);
    },
  );

  app.get(
    '/fiscal/receipts/:id',
    { preHandler: requirePermission(deps, 'finance:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(receiptParamsSchema, request.params);
      const receipt = await getReceipt(db, auth.company.id, id);

      if (receipt === null) {
        throw new NotFoundError('Фискальный чек не найден');
      }

      return reply.send({ receipt });
    },
  );

  app.post(
    '/fiscal/receipts',
    { preHandler: requirePermission(deps, 'orders:payment') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(receiptCreateSchema, request.body);

      const receipt = await createReceipt(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        input: {
          orderId: input.orderId,
          requestId: input.requestId,
          previewHash: input.previewHash,
          kind: input.kind,
          intent: input.intent,
          sourceReceiptId: input.sourceReceiptId,
          purpose: input.purpose,
          paymentMethod: input.paymentMethod,
          allocations: input.allocations,
          recipient: input.recipient ?? undefined,
          print: input.print ?? true,
          vat: input.vat,
          paymentId: input.paymentId,
          refundId: input.refundId,
        },
      });

      return reply.code(201).send({ receipt });
    },
  );

  app.post(
    '/fiscal/receipts/:id/send',
    { preHandler: requirePermission(deps, 'orders:payment') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(receiptParamsSchema, request.params);
      const result = await sendReceipt(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        receiptId: id,
        transport: deps.fiscalTransport,
      });

      return reply.send(result);
    },
  );

  app.post(
    '/fiscal/receipts/:id/sync',
    { preHandler: requirePermission(deps, 'orders:payment') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(receiptParamsSchema, request.params);
      const result = await syncReceipt(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        receiptId: id,
        transport: deps.fiscalTransport,
      });

      return reply.send(result);
    },
  );
}
