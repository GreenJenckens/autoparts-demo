import { UnauthorizedError } from '@autopartsdemo/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { loadAuthContext } from '../services/sessions.js';
import type { AppDeps, AuthContext } from '../types.js';

/**
 * Аутентификация по HttpOnly cookie сессии: заполняет `request.auth`,
 * если сессия существует, не отозвана, не истекла, а сотрудник активен.
 */
export async function registerAuth(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (request) => {
    if (deps.db === undefined) {
      return;
    }

    const token = request.cookies[deps.env.SESSION_COOKIE_NAME];

    if (typeof token !== 'string' || token.length === 0) {
      return;
    }

    const context = await loadAuthContext(deps.db, token);

    if (context !== null) {
      request.auth = context;
    }
  });
}

/** Требует активную сессию: иначе 401 UNAUTHORIZED единого формата. */
export function requireAuth(request: FastifyRequest): AuthContext {
  if (request.auth === null) {
    throw new UnauthorizedError();
  }

  return request.auth;
}
