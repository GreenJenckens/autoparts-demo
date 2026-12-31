import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  buildAccountingPackage,
  downloadAccountingPackage,
  getAccountingContext,
  getAccountingPackage,
  getAccountingSettings,
  saveAccountingSettings,
} from '../services/accounting/index.js';
import type { AppDeps } from '../types.js';

const draftSchema = z
  .object({
    configuration: z.string().trim().min(1).max(200),
    targetName: z.string().trim().min(1).max(200),
    startDate: z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/u)]),
    bankSource: z.enum(['unselected', 'crm', 'one_c']),
    cashSource: z.enum(['unselected', 'crm', 'one_c']),
  })
  .strict();

const settingsSchema = z
  .object({ revision: z.number().int().min(0), draft: draftSchema })
  .strict();

const packageSchema = z
  .object({
    requestId: z.uuid('Некорректный requestId'),
    revision: z.number().int().min(0),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'Ожидается ГГГГ-ММ-ДД'),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'Ожидается ГГГГ-ММ-ДД'),
  })
  .strict();

const packageParamsSchema = z.object({ id: z.uuid('Некорректный идентификатор пакета') });

const OWNER_OPTIONS = { bodyLimit: 64 * 1024 } as const;

/**
 * Обмен с 1С (10H1): настройки, подготовка immutable-пакетов фактов, история и скачивание.
 * Реального подключения/импорта в 1С нет: compatibleOneCAdapter=null, importedIntoOneC=false.
 */
export async function accountingExchangeRoutes(
  app: FastifyInstance,
  deps: AppDeps,
): Promise<void> {
  const owner = () => ({ preHandler: requirePermission(deps, 'settings:manage'), ...OWNER_OPTIONS });

  app.get('/accounting/exchange', owner(), async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);

    return reply.send(await getAccountingContext(db, auth.company.id));
  });

  app.get('/accounting/exchange/settings', owner(), async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);

    return reply.send({ settings: await getAccountingSettings(db, auth.company.id) });
  });

  app.put('/accounting/exchange/settings', owner(), async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const body = parseWithSchema(settingsSchema, request.body);
    const settings = await saveAccountingSettings(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      input: { revision: body.revision, draft: body.draft },
    });

    return reply.send({ settings });
  });

  app.post('/accounting/exchange/packages', owner(), async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const body = parseWithSchema(packageSchema, request.body);
    const result = await buildAccountingPackage(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      input: {
        requestId: body.requestId,
        revision: body.revision,
        from: body.from,
        to: body.to,
      },
    });

    return reply.code(result.created ? 201 : 200).send({ package: result.package });
  });

  app.get('/accounting/exchange/packages/:id', owner(), async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(packageParamsSchema, request.params);

    return reply.send(await getAccountingPackage(db, auth.company.id, id));
  });

  app.get('/accounting/exchange/packages/:id/download', owner(), async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(packageParamsSchema, request.params);
    const download = await downloadAccountingPackage(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      packageId: id,
    });

    return reply
      .type('application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${download.filename}"`)
      .header('cache-control', 'no-store, max-age=0')
      .header('x-content-type-options', 'nosniff')
      .header('etag', `"${download.contentHash}"`)
      .send(download.content);
  });
}
