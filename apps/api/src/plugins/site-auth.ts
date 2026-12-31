import { AppError, UnauthorizedError } from '@autopartsdemo/core';
import { siteCustomerSessions, siteCustomers, type SiteCustomer } from '@autopartsdemo/db';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { SITE_SESSION_COOKIE_NAME } from '../lib/cookies.js';
import { sha256Hex } from '../lib/crypto.js';
import type { AppDeps } from '../types.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Активный покупатель сайта; null — нет cookie/сессии. */
    siteCustomer: SiteCustomer | null;
    /** SHA-256 cookie-токена текущей site-сессии (для logout/revoke). */
    siteSessionTokenHash: string | null;
  }
}

/** Компания сайта из env; без неё site API недоступен. */
export function siteCompanyId(deps: AppDeps): string {
  const value = deps.env.SITE_COMPANY_ID;
  if (value === undefined) {
    throw new AppError(
      'SITE_NOT_CONFIGURED',
      'Публичный сайт не настроен: SITE_COMPANY_ID не задан',
      503,
    );
  }

  return value;
}

export function registerSiteConfigGuard(app: FastifyInstance, deps: AppDeps): void {
  app.addHook('onRequest', async () => {
    siteCompanyId(deps);
  });
}

/** Читает site_session, проверяет срок/revoked и active-статус покупателя. */
export function registerSiteAuth(app: FastifyInstance, deps: AppDeps): void {
  app.decorateRequest('siteCustomer', null);
  app.decorateRequest('siteSessionTokenHash', null);

  app.addHook('onRequest', async (request) => {
    if (deps.db === undefined) return;
    const token = request.cookies[SITE_SESSION_COOKIE_NAME];
    if (typeof token !== 'string' || token.length === 0) return;

    const tokenHash = sha256Hex(token);
    const companyId = siteCompanyId(deps);
    const rows = await deps.db
      .select({ customer: siteCustomers })
      .from(siteCustomerSessions)
      .innerJoin(siteCustomers, eq(siteCustomers.id, siteCustomerSessions.customerId))
      .where(
        and(
          eq(siteCustomerSessions.tokenHash, tokenHash),
          isNull(siteCustomerSessions.revokedAt),
          gt(siteCustomerSessions.expiresAt, new Date()),
          eq(siteCustomers.companyId, companyId),
          eq(siteCustomers.status, 'active'),
        ),
      )
      .limit(1);
    const customer = rows[0]?.customer;
    if (customer !== undefined) {
      request.siteCustomer = customer;
      request.siteSessionTokenHash = tokenHash;
    }
  });
}

export function requireSiteCustomer(request: FastifyRequest): SiteCustomer {
  if (request.siteCustomer === null) {
    throw new UnauthorizedError('Требуется вход на сайт');
  }

  return request.siteCustomer;
}
