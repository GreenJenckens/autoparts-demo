import { ForbiddenError, ValidationError, can } from '@autopartsdemo/core';
import {
  DOCUMENT_FORMATS,
  DOCUMENT_ENTITY_TYPES,
  isDocumentEntityType,
  isDocumentFormat,
  type DocumentEntityType,
  type DocumentFormat,
} from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  createPrintDocument,
  getPrintDocument,
  listDocumentTemplates,
  listPrintDocuments,
  readPrintDocumentFile,
  reprintPrintDocument,
} from '../services/documents/index.js';
import type { AppDeps } from '../types.js';

const idParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор документа'),
});

const createDocumentSchema = z
  .object({
    templateCode: z.string().regex(/^\d{2}$/, 'Код формы: две цифры'),
    entityType: z.enum(DOCUMENT_ENTITY_TYPES),
    entityId: z.uuid('Некорректный идентификатор основания').optional(),
    format: z.enum(DOCUMENT_FORMATS),
    params: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const listQuerySchema = z.object({
  entityType: z.string().optional(),
  entityId: z.uuid('Некорректный идентификатор основания').optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export async function documentsRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/documents/templates',
    { preHandler: requirePermission(deps, 'documents:read') },
    async () => {
      const db = requireDb(deps);
      const items = await listDocumentTemplates(db);

      return {
        items: items.map((template) => ({
          code: template.code,
          name: template.name,
          base: template.base,
          formats: template.formats,
          status: template.status,
          version: template.version,
        })),
      };
    },
  );

  app.post(
    '/documents',
    { preHandler: requirePermission(deps, 'documents:write') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const body = parseWithSchema(createDocumentSchema, request.body);

      if (!isDocumentFormat(body.format)) {
        throw new ValidationError('Некорректный формат документа');
      }

      if (!isDocumentEntityType(body.entityType)) {
        throw new ValidationError('Некорректный тип основания');
      }

      const document = await createPrintDocument(
        db,
        {
          companyId: auth.company.id,
          userId: auth.user.id,
          canSeePurchase: auth.permissions.includes('catalog:price_purchase'),
        },
        {
          templateCode: body.templateCode,
          entityType: body.entityType as DocumentEntityType,
          ...(body.entityId === undefined ? {} : { entityId: body.entityId }),
          format: body.format as DocumentFormat,
          ...(body.params === undefined ? {} : { params: body.params }),
        },
        deps.documentsRenderer,
      );

      return reply.code(201).send(document);
    },
  );

  app.get(
    '/documents',
    { preHandler: requirePermission(deps, 'documents:read') },
    async (request) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(listQuerySchema, request.query);
      const entityType = query.entityType;

      if (entityType !== undefined && !isDocumentEntityType(entityType)) {
        throw new ValidationError('Некорректный тип основания');
      }

      const items = await listPrintDocuments(db, auth.company.id, {
        ...(entityType === undefined ? {} : { entityType: entityType as DocumentEntityType }),
        ...(query.entityId === undefined ? {} : { entityId: query.entityId }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
      });

      return { items };
    },
  );

  app.get(
    '/documents/:id',
    { preHandler: requirePermission(deps, 'documents:read') },
    async (request) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(idParamsSchema, request.params);

      return getPrintDocument(db, auth.company.id, id);
    },
  );

  app.get(
    '/documents/:id/file',
    { preHandler: requirePermission(deps, 'documents:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(idParamsSchema, request.params);

      // Форма 21 содержит закупочные цены; скачивать её может только роль
      // с правом catalog:price_purchase, а не любой носитель documents:read.
      const document = await getPrintDocument(db, auth.company.id, id);

      if (document.templateCode === '21' && !can(auth.user.role, 'catalog:price_purchase')) {
        throw new ForbiddenError('Недостаточно прав для документа с закупочными ценами');
      }

      const file = await readPrintDocumentFile(db, auth.company.id, id);

      return reply
        .header('content-type', file.contentType)
        .header('content-disposition', `attachment; filename="${file.fileName}"`)
        .header('cache-control', 'private, no-store')
        .send(file.buffer);
    },
  );

  app.post(
    '/documents/:id/reprint',
    { preHandler: requirePermission(deps, 'documents:read') },
    async (request) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(idParamsSchema, request.params);

      return reprintPrintDocument(db, auth.company.id, id, auth.user.id);
    },
  );
}
