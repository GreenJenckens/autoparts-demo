import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  activatePriceImportVersion,
  createPriceImportVersion,
  createPriceSource,
  deletePriceSource,
  listPriceImportVersions,
  listPriceSources,
  listPriceVersionOffers,
  previewPriceFile,
  savePriceFile,
  updatePriceSource,
} from '../services/price-import/index.js';
import type { PriceMapping } from '../services/price-import/mapping.js';
import { checkSourceMail, getSourceMailLast } from '../services/price-mail/index.js';
import { createImapMailDriver } from '../services/price-mail/driver.js';
import { AVITO_REFRESH_JOB_KIND } from '../services/avito-auto-refresh.js';
import { enqueueJob } from '../services/jobs.js';
import type { AppDeps } from '../types.js';

const sourceParamsSchema = z.object({ id: z.uuid('Некорректный идентификатор источника') });
const fileParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор источника'),
  fileId: z.uuid('Некорректный идентификатор файла'),
});
const versionParamsSchema = z.object({ id: z.uuid('Некорректный идентификатор версии') });

const columnRefSchema = z
  .object({
    index: z.number().int().min(0).max(63).optional(),
    name: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .refine((value) => (value.index === undefined) !== (value.name === undefined), {
    message: 'Укажите либо index колонки, либо её имя',
  });

const mappingSchema = z
  .object({
    format: z.enum(['auto', 'csv', 'xml', 'html', 'xlsx']).optional(),
    encoding: z.enum(['auto', 'utf-8', 'cp1251', 'utf-16le']).optional(),
    delimiter: z.enum(['auto', ',', ';', '\t', '|']).optional(),
    sheet: z.string().trim().max(100).nullish(),
    xmlPath: z.string().trim().max(300).nullish(),
    htmlTable: z.number().int().min(1).max(50).nullish(),
    headerRow: z.number().int().min(0).max(10).nullish(),
    article: columnRefSchema,
    brand: columnRefSchema.optional(),
    fixedBrand: z.string().trim().max(200).nullish(),
    price: columnRefSchema,
    name: columnRefSchema.optional(),
    deliveryDays: columnRefSchema.optional(),
    quantity: columnRefSchema.optional(),
  })
  .strict();

const sourceCreateSchema = z
  .object({
    supplierId: z.string().trim().min(1).max(40),
    name: z.string().trim().min(1).max(200),
    kind: z.enum(['manual', 'url']),
    channel: z.enum(['manual', 'url', 'mail']).optional(),
    automaticImport: z.boolean().optional(),
    mailSenders: z.array(z.string().trim().min(1).max(254)).max(50).nullish(),
    mailSubjectFilter: z.string().trim().max(500).nullish(),
    mailFilenameFilter: z.string().trim().max(500).nullish(),
    url: z.string().trim().max(2_000).nullish(),
    enabled: z.boolean().optional(),
    mapping: z.record(z.string(), z.unknown()).nullish(),
  })
  .strict();

const sourcePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    kind: z.enum(['manual', 'url']).optional(),
    channel: z.enum(['manual', 'url', 'mail']).optional(),
    automaticImport: z.boolean().optional(),
    mailSenders: z.array(z.string().trim().min(1).max(254)).max(50).nullish(),
    mailSubjectFilter: z.string().trim().max(500).nullish(),
    mailFilenameFilter: z.string().trim().max(500).nullish(),
    url: z.string().trim().max(2_000).nullish(),
    enabled: z.boolean().optional(),
    mapping: z.record(z.string(), z.unknown()).nullish(),
  })
  .strict();

const sourceListQuerySchema = z
  .object({ supplierId: z.string().trim().min(1).max(40).optional() })
  .strict();

const fileUploadSchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    contentBase64: z.string().min(4).max(14_000_000),
  })
  .strict();

const previewSchema = z.object({ mapping: mappingSchema }).strict();
const versionCreateSchema = z
  .object({ fileId: z.uuid('Некорректный идентификатор файла'), mapping: mappingSchema })
  .strict();

const offersQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

/**
 * Импорт прайсов поставщиков (10F1): источники, файлы, preview, версии, активация.
 * Не меняет текущую проценку/каталог автоматически; без почты (10F2) и UI.
 */
export async function supplierPricesRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/supplier-prices/sources',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(sourceListQuerySchema, request.query);

      return reply.send({ items: await listPriceSources(db, auth.company.id, query.supplierId) });
    },
  );

  app.post(
    '/supplier-prices/sources',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(sourceCreateSchema, request.body);
      const source = await createPriceSource(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        input: {
          supplierId: input.supplierId,
          name: input.name,
          kind: input.kind,
          channel: input.channel,
          automaticImport: input.automaticImport,
          mailSenders: input.mailSenders,
          mailSubjectFilter: input.mailSubjectFilter,
          mailFilenameFilter: input.mailFilenameFilter,
          url: input.url ?? null,
          enabled: input.enabled,
          mapping: input.mapping ?? null,
        },
      });

      return reply.code(201).send({ source });
    },
  );

  app.patch(
    '/supplier-prices/sources/:id',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(sourceParamsSchema, request.params);
      const input = parseWithSchema(sourcePatchSchema, request.body);
      const source = await updatePriceSource(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        sourceId: id,
        patch: input,
      });

      return reply.send({ source });
    },
  );

  app.post(
    '/supplier-prices/sources/:id/mail/check',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(sourceParamsSchema, request.params);
      const result = await checkSourceMail(db, {
        companyId: auth.company.id,
        sourceId: id,
        driver: deps.mailDriver ?? createImapMailDriver(),
      });

      return reply.send(result);
    },
  );

  app.get(
    '/supplier-prices/sources/:id/mail/last',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(sourceParamsSchema, request.params);
      const result = await getSourceMailLast(db, { companyId: auth.company.id, sourceId: id });

      return reply.send(result);
    },
  );

  app.delete(
    '/supplier-prices/sources/:id',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(sourceParamsSchema, request.params);
      await deletePriceSource(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        sourceId: id,
      });

      return reply.code(204).send();
    },
  );

  app.post(
    '/supplier-prices/sources/:id/files',
    {
      preHandler: requirePermission(deps, 'settings:manage'),
      bodyLimit: 16 * 1024 * 1024,
    },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(sourceParamsSchema, request.params);
      const input = parseWithSchema(fileUploadSchema, request.body);
      const file = await savePriceFile(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        sourceId: id,
        fileName: input.fileName,
        contentBase64: input.contentBase64,
      });

      return reply.code(201).send({ file });
    },
  );

  app.post(
    '/supplier-prices/sources/:id/files/:fileId/preview',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id, fileId } = parseWithSchema(fileParamsSchema, request.params);
      const input = parseWithSchema(previewSchema, request.body);
      const preview = await previewPriceFile(db, {
        companyId: auth.company.id,
        sourceId: id,
        fileId,
        mapping: input.mapping as PriceMapping,
      });

      return reply.send({ preview });
    },
  );

  app.post(
    '/supplier-prices/sources/:id/versions',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(sourceParamsSchema, request.params);
      const input = parseWithSchema(versionCreateSchema, request.body);
      const version = await createPriceImportVersion(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        sourceId: id,
        fileId: input.fileId,
        mapping: input.mapping as PriceMapping,
      });

      return reply.code(201).send({ version });
    },
  );

  app.post(
    '/supplier-prices/versions/:id/activate',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(versionParamsSchema, request.params);
      const version = await activatePriceImportVersion(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        versionId: id,
      });

      // Активация может быть ручной; фид должен обновиться так же, как после
      // авто-импорта. Ошибка постановки job не отменяет уже применённую активацию.
      try {
        await enqueueJob(db, {
          kind: AVITO_REFRESH_JOB_KIND,
          companyId: auth.company.id,
          payload: {
            sourceId: version.sourceId,
            versionId: version.id,
            rowCount: version.rowCount,
            reason: 'manual_version_activated',
          },
          idempotencyKey: `avito.refresh:${auth.company.id}:${version.sourceId}:${version.id}`,
          maxAttempts: 1,
        });
      } catch {
        // Активация уже совершена; повторный/manual refresh можно запустить отдельно.
      }

      return reply.send({ version });
    },
  );

  app.get(
    '/supplier-prices/sources/:id/versions',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(sourceParamsSchema, request.params);

      return reply.send({ items: await listPriceImportVersions(db, auth.company.id, id) });
    },
  );

  app.get(
    '/supplier-prices/versions/:id/offers',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(versionParamsSchema, request.params);
      const query = parseWithSchema(offersQuerySchema, request.query);
      const result = await listPriceVersionOffers(db, auth.company.id, id, query);

      return reply.send(result);
    },
  );
}
