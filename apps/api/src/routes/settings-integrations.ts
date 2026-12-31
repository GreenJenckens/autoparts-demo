import { NotFoundError } from '@autopartsdemo/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { invalidateFapiRuntime } from '../lib/fapi-runtime.js';
import { INTEGRATION_SECRET_KINDS } from '../lib/secrets.js';
import { invalidateSupplierRuntime } from '../lib/supplier-runtime.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { deleteSecret, saveSecret } from '../services/integration-secrets.js';
import type { AppDeps } from '../types.js';

const paramsSchema = z.object({
  kind: z.enum(INTEGRATION_SECRET_KINDS),
  id: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9_-]{0,63}$/,
      'Идентификатор интеграции: латиница в нижнем регистре, цифры, «-» и «_», до 64 символов',
    ),
});

const saveBodySchema = z
  .object({
    secret: z.record(z.string(), z.unknown()),
  })
  .strict();

/**
 * Секреты интеграций: PUT/DELETE только при settings:manage.
 * Наружу не отдаются значения — только 204 и факт наличия в GET /catalog/suppliers.
 */
export async function settingsIntegrationsRoutes(
  app: FastifyInstance,
  deps: AppDeps,
): Promise<void> {
  app.put(
    '/settings/integrations/:kind/:id/secret',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { kind, id } = parseWithSchema(paramsSchema, request.params);
      const body = parseWithSchema(saveBodySchema, request.body);

      await saveSecret(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        kind,
        integrationId: id,
        secret: body.secret,
      });

      // Секрет сохранён/заменён — следующий запрос соберёт реестр компании
      // заново без рестарта процесса (10A2). FAPI-рантайм кэшируется отдельно.
      invalidateSupplierRuntime(auth.company.id);
      if (kind === 'fapi') invalidateFapiRuntime(auth.company.id);

      return reply.code(204).send();
    },
  );

  app.delete(
    '/settings/integrations/:kind/:id/secret',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { kind, id } = parseWithSchema(paramsSchema, request.params);

      const deleted = await deleteSecret(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        kind,
        integrationId: id,
      });

      if (!deleted) {
        throw new NotFoundError('Секрет интеграции не найден');
      }

      // Секрет удалён — источник снова blocked_external без рестарта.
      invalidateSupplierRuntime(auth.company.id);
      if (kind === 'fapi') invalidateFapiRuntime(auth.company.id);

      return reply.code(204).send();
    },
  );
}
