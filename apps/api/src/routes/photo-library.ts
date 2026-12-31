import { AppError } from '@autopartsdemo/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  deletePhotoApiKey,
  checkPhotoSettings,
  getPhotoSettings,
  savePhotoSettings,
} from '../services/photo-library/index.js';
import {
  browsePhotoLibrary,
  fetchPhotoImage,
  fetchPhotoThumbnail,
  getPhotoLibraryStats,
  listPhotoLibraryArticles,
  listPhotoLibraryBrands,
  searchPhotoLibrary,
} from '../services/photo-library/client.js';
import { createFetchPhotoTransport, type PhotoLibraryTransport } from '../services/photo-library/transport.js';
import { getCachedAvitoPhotoBySha } from '../services/avito-photos/index.js';
import { getAvitoPhotoProgress } from '../services/avito-photos/progress.js';
import type { AppDeps } from '../types.js';

const settingsPutSchema = z
  .object({
    enabled: z.boolean(),
    url: z.string().trim().min(1).max(1_000).nullable(),
    apiKey: z.string().min(1).max(512).optional(),
  })
  .strict();
const searchQuerySchema = z
  .object({
    article: z.string().trim().min(1).max(240),
    brand: z.string().trim().max(160).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
    cursor: z.string().trim().max(1_000).optional(),
  })
  .strict();
const imageParamsSchema = z.object({ sha256: z.string() });
const lookupQuerySchema = z
  .object({
    article: z
      .string()
      .trim()
      .min(1)
      .max(240)
      .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), 'Артикул содержит недопустимые символы'),
    brand: z
      .string()
      .trim()
      .max(160)
      .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), 'Бренд содержит недопустимые символы')
      .optional(),
    limit: z.coerce.number().int().min(1).max(4).default(2),
  })
  .strict();
const libraryBrowseQuerySchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    brand: z.string().trim().max(160).optional(),
    article: z.string().trim().max(240).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(48),
    cursor: z.string().trim().max(1_000).optional(),
    sort: z.enum(['new', 'brand']).default('new'),
  })
  .strict();
const libraryBrandsQuerySchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
const libraryArticlesQuerySchema = z
  .object({
    brand: z.string().trim().max(160).optional(),
    q: z.string().trim().max(120).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
const thumbParamsSchema = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/u) });
const thumbQuerySchema = z
  .object({ w: z.coerce.number().int().min(64).max(640).default(320) })
  .strict();
const OWNER_OPTIONS = { bodyLimit: 64 * 1024 } as const;

function transportOf(deps: AppDeps): PhotoLibraryTransport {
  return deps.photoLibraryTransport ?? createFetchPhotoTransport();
}

/**
 * 10I1 — фото-сервер: настройки (owner), поиск через прокси (catalog:read),
 * приватный image proxy (любая активная сессия). Ключ не возвращается.
 */
export async function photoLibraryRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  /** Прогресс фото-фолбэка Авито (вкладка фотобиблиотеки). */
  app.get(
    '/photo-library/avito-progress',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);

      return reply.send(await getAvitoPhotoProgress(db, auth.company.id));
    },
  );

  /** Локальное Avito-фото по sha: только своя компания, storage_key наружу не отдаётся. */
  app.get(
    '/photo-library/avito-photos/:sha256',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { sha256 } = parseWithSchema(thumbParamsSchema, request.params);
      const photo = await getCachedAvitoPhotoBySha(db, auth.company.id, sha256);

      if (photo === null) {
        return reply.code(404).send({ status: 'not_found' });
      }

      return reply
        .type(photo.mime)
        .header('content-length', String(photo.bytes.length))
        .header('cache-control', 'no-store, max-age=0')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header('referrer-policy', 'no-referrer')
        .send(photo.bytes);
    },
  );

  app.get(
    '/settings/photos',
    { preHandler: requirePermission(deps, 'settings:manage'), ...OWNER_OPTIONS },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);

      return reply.send({ settings: await getPhotoSettings(db, auth.company.id) });
    },
  );

  app.put(
    '/settings/photos',
    { preHandler: requirePermission(deps, 'settings:manage'), ...OWNER_OPTIONS },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const body = parseWithSchema(settingsPutSchema, request.body);
      const settings = await savePhotoSettings(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        input: { enabled: body.enabled, url: body.url, apiKey: body.apiKey },
      });

      return reply.send({ settings });
    },
  );

  app.delete(
    '/settings/photos/secret',
    { preHandler: requirePermission(deps, 'settings:manage'), ...OWNER_OPTIONS },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      await deletePhotoApiKey(db, { companyId: auth.company.id, userId: auth.user.id });

      return reply.code(204).send();
    },
  );

  app.post(
    '/settings/photos/check',
    { preHandler: requirePermission(deps, 'settings:manage'), ...OWNER_OPTIONS },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const result = await checkPhotoSettings(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        transport: transportOf(deps),
      });

      return reply.send(result);
    },
  );

  app.get(
    '/catalog/photos/library',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(libraryBrowseQuerySchema, request.query);
      const result = await browsePhotoLibrary(db, auth.company.id, transportOf(deps), query);

      return reply.send(result);
    },
  );

  app.get(
    '/catalog/photos/library/stats',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);

      return reply.send(await getPhotoLibraryStats(db, auth.company.id, transportOf(deps)));
    },
  );

  app.get(
    '/catalog/photos/library/brands',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(libraryBrandsQuerySchema, request.query);

      return reply.send(
        await listPhotoLibraryBrands(db, auth.company.id, transportOf(deps), query),
      );
    },
  );

  app.get(
    '/catalog/photos/library/articles',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(libraryArticlesQuerySchema, request.query);

      return reply.send(
        await listPhotoLibraryArticles(db, auth.company.id, transportOf(deps), query),
      );
    },
  );

  app.get('/catalog/photos/:sha256/thumb', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { sha256 } = parseWithSchema(thumbParamsSchema, request.params);
    const { w } = parseWithSchema(thumbQuerySchema, request.query);
    const thumb = await fetchPhotoThumbnail(db, auth.company.id, transportOf(deps), sha256, w);

    return reply
      .type('image/jpeg')
      .header('content-length', String(thumb.size))
      .header('cache-control', 'private, max-age=3600')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .send(thumb.body);
  });

  app.get(
    '/catalog/photos/lookup',
    {
      preHandler: requirePermission(deps, 'catalog:read'),
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(lookupQuerySchema, request.query);
      const settings = await getPhotoSettings(db, auth.company.id);

      // Выключенная библиотека — честный пустой статус, без похода наружу.
      if (!settings.enabled || settings.url === null || !settings.secretConfigured) {
        return reply.header('cache-control', 'private, max-age=30').send({
          status: 'disabled',
          photos: [],
          reason: 'Фото-библиотека выключена или не настроена',
        });
      }

      if (settings.lastCheckStatus === 'blocked_external' || settings.lastCheckStatus === 'error') {
        return reply.header('cache-control', 'private, max-age=30').send({
          status: 'blocked_external',
          photos: [],
          reason: settings.lastError ?? 'Фото-сервер недоступен',
        });
      }

      try {
        const result = await searchPhotoLibrary(db, auth.company.id, transportOf(deps), {
          article: query.article,
          brand: query.brand ?? null,
          limit: query.limit,
        });
        const photos = result.items.slice(0, query.limit).map((item) => ({
          sha256: item.photoId,
          thumbUrl: `/catalog/photos/${item.photoId}/thumb?w=320`,
          width: item.width,
          height: item.height,
          article: item.article,
          brand: item.brand,
        }));

        return reply.header('cache-control', 'private, max-age=60').send({
          status: photos.length > 0 ? 'ok' : 'empty',
          photos,
        });
      } catch (error) {
        // Не отдаём 500 пользователю из-за внешней фотобазы: честный статус + пусто.
        const status = error instanceof AppError && error.code === 'PHOTO_LIBRARY_NOT_CONFIGURED'
          ? 'blocked_external'
          : 'error';
        const reason = error instanceof AppError ? error.message.slice(0, 200) : 'Не удалось получить фото';
        return reply.header('cache-control', 'private, max-age=15').send({
          status,
          photos: [],
          reason,
        });
      }
    },
  );

  app.get(
    '/catalog/photos',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(searchQuerySchema, request.query);
      const result = await searchPhotoLibrary(db, auth.company.id, transportOf(deps), query);

      return reply.send(result);
    },
  );

  app.get('/catalog/photos/:sha256', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { sha256 } = parseWithSchema(imageParamsSchema, request.params);
    const image = await fetchPhotoImage(db, auth.company.id, transportOf(deps), sha256);

    return reply
      .type(image.mime)
      .header('content-length', String(image.size))
      .header('cache-control', 'private, no-store, max-age=0')
      .header('vary', 'Cookie')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('referrer-policy', 'no-referrer')
      .send(image.body);
  });
}
