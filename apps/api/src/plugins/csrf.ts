import type { Env } from '@autopartsdemo/config';
import { ForbiddenError } from '@autopartsdemo/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME, SAFE_METHODS, csrfCookieOptions } from '../lib/cookies.js';
import { randomToken, timingSafeEqualStrings } from '../lib/crypto.js';

/**
 * Небезопасные методы, которые не требуют CSRF-токена: публичные маршруты без
 * cookie-сессии (контракт среза 1; срез 5 добавил приглашение и сброс пароля).
 */
const CSRF_EXEMPT_PATHS: ReadonlySet<string> = new Set([
  '/api/v1/setup',
  '/api/v1/auth/login',
  '/api/v1/auth/login/totp',
  '/api/v1/auth/invite/accept',
  '/api/v1/auth/password-reset',
]);

/** Проверка double-submit: заголовок `x-csrf-token` обязан совпасть с cookie. */
export function registerCsrfProtection(app: FastifyInstance): void {
  app.addHook('onRequest', async (request) => {
    const method = request.method.toUpperCase();

    if (SAFE_METHODS.has(method)) {
      return;
    }

    const pathname = request.url.split('?')[0] ?? '';

    if (CSRF_EXEMPT_PATHS.has(pathname)) {
      return;
    }

    // Агентские маршруты аутентифицируются Bearer-токеном (без cookie),
    // поэтому CSRF к ним неприменим и cookie-навигация ими не принимается.
    if (pathname.startsWith('/api/terminal-agent/')) {
      return;
    }

    // /api/site/v1 — отдельный контур со своим site_csrf (см. site-csrf.ts).
    if (pathname.startsWith('/api/site/v1/')) {
      return;
    }

    const cookieToken = request.cookies[CSRF_COOKIE_NAME];
    const headerToken = request.headers[CSRF_HEADER_NAME];

    if (
      typeof cookieToken !== 'string' ||
      cookieToken.length === 0 ||
      typeof headerToken !== 'string' ||
      headerToken.length === 0
    ) {
      throw new ForbiddenError('CSRF-токен отсутствует');
    }

    if (!timingSafeEqualStrings(cookieToken, headerToken)) {
      throw new ForbiddenError('CSRF-токен не совпадает');
    }
  });
}

/** Выдаёт CSRF-токен, только если cookie ещё нет (стабильный на сессию). */
export function ensureCsrfToken(env: Env, request: FastifyRequest, reply: FastifyReply): void {
  const existing = request.cookies[CSRF_COOKIE_NAME];

  if (typeof existing === 'string' && existing.length > 0) {
    return;
  }

  reply.setCookie(CSRF_COOKIE_NAME, randomToken(), csrfCookieOptions(env));
}

/** Ротация CSRF-токена при входе. */
export function rotateCsrfToken(env: Env, reply: FastifyReply): void {
  reply.setCookie(CSRF_COOKIE_NAME, randomToken(), csrfCookieOptions(env));
}
