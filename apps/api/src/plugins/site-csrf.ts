import type { Env } from '@autopartsdemo/config';
import { ForbiddenError } from '@autopartsdemo/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import {
  SAFE_METHODS,
  SITE_CSRF_COOKIE_NAME,
  SITE_CSRF_HEADER_NAME,
  siteCsrfCookieOptions,
} from '../lib/cookies.js';
import { randomToken, timingSafeEqualStrings } from '../lib/crypto.js';

/**
 * CSRF публичного сайта: отдельная cookie site_csrf + заголовок
 * x-site-csrf-token (double-submit). Не пересекается с CRM csrf_token.
 */
export function registerSiteCsrfProtection(app: FastifyInstance): void {
  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method.toUpperCase())) return;
    const pathname = request.url.split('?')[0] ?? '';
    if (!pathname.startsWith('/api/site/v1/')) return;

    const cookieToken = request.cookies[SITE_CSRF_COOKIE_NAME];
    const headerToken = request.headers[SITE_CSRF_HEADER_NAME];

    if (
      typeof cookieToken !== 'string' ||
      cookieToken.length === 0 ||
      typeof headerToken !== 'string' ||
      headerToken.length === 0
    ) {
      throw new ForbiddenError('CSRF-токен сайта отсутствует');
    }
    if (!timingSafeEqualStrings(cookieToken, headerToken)) {
      throw new ForbiddenError('CSRF-токен сайта не совпадает');
    }
  });
}

/** Выдаёт site_csrf cookie; повторный GET сохраняет существующий токен. */
export function ensureSiteCsrfToken(
  env: Env,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const existing = request.cookies[SITE_CSRF_COOKIE_NAME];
  if (typeof existing === 'string' && existing.length > 0) return;

  reply.setCookie(SITE_CSRF_COOKIE_NAME, randomToken(), siteCsrfCookieOptions(env));
}

/** Ротация CSRF при входе (старый токен в ответе можно не возвращать). */
export function rotateSiteCsrfToken(env: Env, reply: FastifyReply): void {
  reply.setCookie(SITE_CSRF_COOKIE_NAME, randomToken(), siteCsrfCookieOptions(env));
}
