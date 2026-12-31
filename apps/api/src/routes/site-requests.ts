/** Публичные заявки на подбор с сайта. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { siteCompanyId } from '../plugins/site-auth.js';
import type { AppDeps } from '../types.js';

const requestSchema = z
  .object({
    name: z.string().trim().min(1, 'Укажите имя').max(200),
    phone: z.string().trim().min(5, 'Укажите телефон').max(40).regex(/^[0-9+()\-\s]+$/u, 'Некорректный телефон'),
    email: z.string().trim().email('Некорректный email').max(320).optional(),
    vehicle: z.string().trim().max(500).optional(),
    part: z.string().trim().min(2, 'Опишите деталь').max(500),
    comment: z.string().trim().max(1000).optional(),
  })
  .strict();

function rateLimit(max: number): { max: number; timeWindow: string; keyGenerator: (request: FastifyRequest) => string } {
  return {
    max,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.siteCustomer?.id ?? request.ip,
  };
}

export async function siteRequestRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post('/requests', { config: { rateLimit: rateLimit(5) } }, async (request, reply) => {
    const db = requireDb(deps);
    const input = parseWithSchema(requestSchema, request.body);
    const { siteRequests } = await import('@autopartsdemo/db');

    const inserted = await db
      .insert(siteRequests)
      .values({
        companyId: siteCompanyId(deps),
        customerId: request.siteCustomer?.id ?? null,
        name: input.name,
        phone: input.phone,
        email: input.email ?? null,
        vehicle: input.vehicle ?? null,
        part: input.part,
        comment: input.comment ?? null,
      })
      .returning({ id: siteRequests.id });

    return reply.code(201).send({ id: inserted[0]?.id, status: 'new' });
  });
}
