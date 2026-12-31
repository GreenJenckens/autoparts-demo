/** Фото FAPI по запросу (платно, imageList) для «Проценки». */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { fapiClientFor } from '../lib/fapi-runtime.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  getCachedFapiPhoto,
  requestFapiPhoto,
} from '../services/fapi-photo/index.js';
import type { AppDeps } from '../types.js';

const partSchema = z.string().trim().min(1).max(200);
const photoParamsSchema = z.object({ brand: partSchema, article: partSchema });
const photoRequestSchema = z
  .object({
    brand: partSchema,
    article: partSchema,
    confirmCredits: z.boolean().optional(),
  })
  .strict();

export async function catalogPhotosRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/catalog/fapi/photos/:brand/:article',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { brand, article } = parseWithSchema(photoParamsSchema, request.params);
      const photo = await getCachedFapiPhoto(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        brand,
        article,
      });

      if (photo === null) {
        return reply.code(404).send({ status: 'not_fetched' });
      }

      return reply
        .type('image/jpeg')
        .header('content-length', String(photo.bytes.length))
        .header('cache-control', 'private, no-store, max-age=0')
        .header('vary', 'Cookie')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header('referrer-policy', 'no-referrer')
        .send(photo.bytes);
    },
  );

  app.post(
    '/catalog/fapi/photos',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const body = parseWithSchema(photoRequestSchema, request.body);
      const fapi = await fapiClientFor({ db, fapi: deps.fapi }, auth.company.id);
      const result = await requestFapiPhoto(db, fapi, {
        companyId: auth.company.id,
        userId: auth.user.id,
        brand: body.brand,
        article: body.article,
        confirmCredits: body.confirmCredits === true,
      });

      return reply.code(200).send(result);
    },
  );
}
