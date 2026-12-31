import { ForbiddenError, can, type Permission } from '@autopartsdemo/core';
import type { preHandlerHookHandler } from 'fastify';

import { writeAudit } from '../services/audit.js';
import type { AppDeps } from '../types.js';
import { requireAuth } from './auth.js';

/**
 * Серверная проверка права. При отказе пишет в аудит `authz.denied`
 * и отвечает 403 FORBIDDEN (не 500 и не «пустой успех»).
 */
export function requirePermission(deps: AppDeps, permission: Permission): preHandlerHookHandler {
  return async (request) => {
    const auth = requireAuth(request);

    if (can(auth.user.role, permission)) {
      return;
    }

    if (deps.db !== undefined) {
      await writeAudit(deps.db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'authz.denied',
        entity: 'permission',
        entityId: permission,
        metadata: {
          permission,
          method: request.method,
          path: request.url.split('?')[0] ?? request.url,
        },
      });
    }

    throw new ForbiddenError('Недостаточно прав для этого действия');
  };
}
