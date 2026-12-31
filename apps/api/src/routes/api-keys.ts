import { NotFoundError } from '@autopartsdemo/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { uuidParamsSchema } from '../lib/schemas.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { writeAudit } from '../services/audit.js';
import { createApiKey, listApiKeys, revokeApiKey } from '../services/api-keys.js';
import type { AppDeps } from '../types.js';

const createApiKeySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Укажите название ключа')
      .max(100, 'Название ключа слишком длинное'),
  })
  .strict();

export async function apiKeysRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/settings/api-keys',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const items = await listApiKeys(db, auth.company.id);

      return reply.send({ items });
    },
  );

  app.post(
    '/settings/api-keys',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(createApiKeySchema, request.body);
      const { apiKey, rawKey } = await createApiKey(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        name: input.name,
      });

      // Аудит без секрета: ни сырой ключ, ни его хэш в metadata не попадают.
      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'api_key.created',
        entity: 'api_key',
        entityId: apiKey.id,
        metadata: { name: apiKey.name, prefix: apiKey.prefix },
      });

      return reply.code(201).send({ key: rawKey, apiKey });
    },
  );

  app.delete(
    '/settings/api-keys/:id',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(uuidParamsSchema, request.params);
      const revoked = await revokeApiKey(db, auth.company.id, id);

      if (revoked === undefined) {
        throw new NotFoundError('API-ключ не найден');
      }

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'api_key.revoked',
        entity: 'api_key',
        entityId: revoked.id,
        metadata: { name: revoked.name, prefix: revoked.prefix },
      });

      return reply.code(204).send();
    },
  );
}
