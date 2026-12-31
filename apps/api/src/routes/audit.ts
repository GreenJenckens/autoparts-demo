import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { isRealIsoDate } from '../lib/local-date.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { queryAuditLog } from '../services/audit-query.js';
import type { AppDeps } from '../types.js';

/** Дата фильтра: календарный день YYYY-MM-DD (Etc/GMT-6) или ISO-datetime. */
const dateBoundSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(
    (value) => isRealIsoDate(value) || !Number.isNaN(new Date(value).getTime()),
    'Некорректная дата периода',
  );

const auditQuerySchema = z
  .object({
    action: z.string().trim().min(1).max(200).optional(),
    entity: z.string().trim().min(1).max(100).optional(),
    entityId: z.string().trim().min(1).max(200).optional(),
    actorUserId: z.uuid('Некорректный идентификатор сотрудника').optional(),
    from: dateBoundSchema.optional(),
    to: dateBoundSchema.optional(),
    cursor: z.string().trim().min(1).max(500).optional(),
    limit: z.coerce
      .number('Лимит должен быть числом')
      .int('Лимит должен быть целым числом')
      .min(1, 'Лимит должен быть от 1 до 200')
      .max(200, 'Лимит должен быть от 1 до 200')
      .default(50),
  })
  .strict();

export async function auditRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/audit',
    { preHandler: requirePermission(deps, 'audit:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(auditQuerySchema, request.query);
      const page = await queryAuditLog(db, {
        companyId: auth.company.id,
        action: query.action,
        entity: query.entity,
        entityId: query.entityId,
        actorUserId: query.actorUserId,
        from: query.from,
        to: query.to,
        cursor: query.cursor,
        limit: query.limit,
      });

      return reply.send(page);
    },
  );
}
