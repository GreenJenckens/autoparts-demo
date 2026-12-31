import { UnauthorizedError } from '@autopartsdemo/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { requireDb } from '../lib/db.js';
import { isLegalForm } from '../services/company.js';
import { resolveApiKey } from '../services/api-keys.js';
import type { AppDeps } from '../types.js';

/** Rate limit публичного API компании: 60 запросов/минуту на ключ. */
const PUBLIC_RATE_LIMIT_MAX = 60;

function rateLimitKey(request: FastifyRequest): string {
  const header = request.headers['x-api-key'];

  if (typeof header === 'string' && header.length > 0) {
    // Ключ не логируется: rate-limit хранит только ключ бакета в памяти.
    return `key:${header}`;
  }

  return `ip:${request.ip}`;
}

/**
 * Публичный read-only API компании по `X-Api-Key` (без cookie и CSRF).
 * Отдаёт только разрешённые поля: без банковских реквизитов, подписанта,
 * внутренних id и статусов. Любая ошибка ключа — единый 401.
 */
export async function publicCompanyRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/public/company',
    {
      config: {
        rateLimit: {
          max: PUBLIC_RATE_LIMIT_MAX,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKey,
        },
      },
    },
    async (request, reply) => {
      const db = requireDb(deps);
      const header = request.headers['x-api-key'];
      const resolved = typeof header === 'string' ? await resolveApiKey(db, header) : undefined;

      if (resolved === undefined) {
        throw new UnauthorizedError('Недействительный API-ключ');
      }

      const company = resolved.company;

      return reply.send({
        name: company.name,
        fullName: company.fullName,
        legalForm: isLegalForm(company.legalForm) ? company.legalForm : 'ooo',
        inn: company.inn,
        kpp: company.kpp,
        phone: company.phone,
        email: company.email,
        website: company.website,
        actualAddress: company.actualAddress,
        timezone: company.timezone,
      });
    },
  );
}
