import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { AppError, NotFoundError } from '@autopartsdemo/core';
import { avitoExportProfiles, avitoGenerations, avitoPhotoSnapshots } from '@autopartsdemo/db';
import { and, eq } from 'drizzle-orm';
import { getPhotoSettings } from '../services/photo-library/index.js';
import { getCachedAvitoPhotoBySha } from '../services/avito-photos/index.js';
import { fetchPhotoImage } from '../services/photo-library/client.js';
import { createFetchPhotoTransport, type PhotoLibraryTransport } from '../services/photo-library/transport.js';
import {
  activateAvitoGeneration,
  avitoCapabilities,
  ABSOLUTE_AVITO_MAX_ROWS,
  avitoFeedFilename,
  avitoFeedHeaders,
  assertPublicOrigin,
  copyAvitoProfile,
  createAvitoProfile,
  deleteAvitoProfile,
  generateAvitoXml,
  getAvitoGenerationFile,
  getAvitoProfile,
  getPrivateAvitoFeed,
  getPublicAvitoFeed,
  listAvitoGenerations,
  listAvitoProfiles,
  setAvitoProfileEnabled,
  updateAvitoProfile,
} from '../services/avito/index.js';
import { changeAvitoFeedToken, getAvitoFeedTokenStatus } from '../services/avito/feed-token.js';
import { applyAvitoWatermark } from '../services/avito/watermark.js';
import type { AppDeps } from '../types.js';

const requestIdSchema = z.string().trim().min(8).max(100);
const nameSchema = z.string().trim().min(1).max(200);
const formatSchema = z.enum(['ads', 'stock']);
const profileParamsSchema = z.object({ id: z.uuid('Некорректный идентификатор профиля') });
const generationParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор профиля'),
  generationId: z.uuid('Некорректный идентификатор генерации'),
});

const draftFields = {
  name: nameSchema,
  format: formatSchema,
  baseProfileId: z.uuid().nullish(),
  definition: z.unknown(),
};

const createProfileSchema = z
  .object({
    requestId: requestIdSchema,
    draft: z.object(draftFields).strict(),
  })
  .strict();

const updateProfileSchema = z
  .object({
    version: z.number().int().min(1),
    draft: z
      .object({
        name: nameSchema.optional(),
        format: formatSchema.optional(),
        baseProfileId: z.uuid().nullish(),
        definition: z.unknown().optional(),
      })
      .strict(),
  })
  .strict()
  .refine(
    (value) =>
      value.draft.name !== undefined ||
      value.draft.format !== undefined ||
      value.draft.baseProfileId !== undefined ||
      value.draft.definition !== undefined,
    { message: 'Нет изменений' },
  );

const enableSchema = z.object({ version: z.number().int().min(1), enabled: z.boolean() }).strict();
const copySchema = z.object({ requestId: requestIdSchema, name: nameSchema }).strict();
const generationSchema = z
  .object({
    version: z.number().int().min(1),
    requestId: requestIdSchema,
    maxRows: z.number().int().min(1).max(ABSOLUTE_AVITO_MAX_ROWS).optional(),
  })
  .strict();
const feedTokenSchema = z
  .object({
    version: z.number().int().min(1),
    action: z.enum(['create', 'rotate', 'disable']),
  })
  .strict();

const privateFeedParamsSchema = z.object({ id: z.uuid('Некорректный профиль') });
const publicFeedParamsSchema = z.object({
  profileId: z.uuid('Некорректный профиль'),
  token: z.string().regex(/^[0-9a-f]{64}$/u, 'Некорректный токен'),
});

const OWNER_BODY_LIMIT = 64 * 1024;

function ownerGuard(deps: AppDeps) {
  return { preHandler: requirePermission(deps, 'settings:manage'), bodyLimit: OWNER_BODY_LIMIT };
}

function sendFeed(
  request: FastifyRequest,
  reply: FastifyReply,
  feed: { content: Buffer; sha256: string; profileId: string },
): void {
  const headers = avitoFeedHeaders(feed.content, feed.sha256, avitoFeedFilename(feed.profileId));

  if (request.method === 'HEAD') {
    // Fastify для авто-HEAD обнуляет Content-Length; контракт требует длину XML — отдаём raw-ответ.
    reply.hijack();
    reply.raw.writeHead(200, headers);
    reply.raw.end();
    return;
  }

  for (const [header, value] of Object.entries(headers)) {
    void reply.header(header, value);
  }
  reply.send(feed.content);
}

/** Владельческие маршруты выгрузки Авито (10G1), только owner + CSRF. */
export async function avitoExportsRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const guard = ownerGuard(deps);

  app.get('/avito-exports/capabilities', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const photo = await getPhotoSettings(db, auth.company.id);
    const transport = deps.photoLibraryTransport ?? createFetchPhotoTransport();
    const ready =
      photo.enabled && photo.secretConfigured && transport.available !== false;
    const reason = ready
      ? null
      : transport.available === false
        ? (transport.unavailableReason ?? 'Фото-сервер недоступен')
        : 'Фото-сервер не подключён. Задайте адрес и ключ в настройках CRM.';

    return reply.send(avitoCapabilities({ ready, reason }));
  });

  app.get('/avito-exports/profiles', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);

    return reply.send({ items: await listAvitoProfiles(db, auth.company.id) });
  });

  app.post('/avito-exports/profiles', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const body = parseWithSchema(createProfileSchema, request.body);
    const result = await createAvitoProfile(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      input: {
        requestId: body.requestId,
        name: body.draft.name,
        format: body.draft.format,
        baseProfileId: body.draft.baseProfileId ?? null,
        definition: body.draft.definition,
      },
    });

    return reply.code(result.created ? 201 : 200).send(result.profile);
  });

  app.get('/avito-exports/profiles/:id', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(profileParamsSchema, request.params);

    return reply.send(await getAvitoProfile(db, auth.company.id, id));
  });

  app.patch('/avito-exports/profiles/:id', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(profileParamsSchema, request.params);
    const body = parseWithSchema(updateProfileSchema, request.body);

    return reply.send(
      await updateAvitoProfile(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        profileId: id,
        input: { version: body.version, ...body.draft },
      }),
    );
  });

  app.post('/avito-exports/profiles/:id/enable', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(profileParamsSchema, request.params);
    const body = parseWithSchema(enableSchema, request.body);

    return reply.send(
      await setAvitoProfileEnabled(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        profileId: id,
        version: body.version,
        enabled: body.enabled,
      }),
    );
  });

  app.post('/avito-exports/profiles/:id/copy', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(profileParamsSchema, request.params);
    const body = parseWithSchema(copySchema, request.body);
    const result = await copyAvitoProfile(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      profileId: id,
      requestId: body.requestId,
      name: body.name,
    });

    return reply.code(result.created ? 201 : 200).send(result.profile);
  });

  app.delete('/avito-exports/profiles/:id', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(profileParamsSchema, request.params);
    await deleteAvitoProfile(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      profileId: id,
    });

    return reply.code(204).send();
  });

  app.post('/avito-exports/profiles/:id/generations', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(profileParamsSchema, request.params);
    const body = parseWithSchema(generationSchema, request.body);

    return reply.code(201).send(
      await generateAvitoXml(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        profileId: id,
        input: { version: body.version, requestId: body.requestId, maxRows: body.maxRows },
        photoTransport: deps.photoLibraryTransport,
      }),
    );
  });

  app.get('/avito-exports/profiles/:id/generations', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(profileParamsSchema, request.params);

    return reply.send({ items: await listAvitoGenerations(db, auth.company.id, id) });
  });

  app.post(
    '/avito-exports/profiles/:id/generations/:generationId/activate',
    guard,
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id, generationId } = parseWithSchema(generationParamsSchema, request.params);

      return reply.send(
        await activateAvitoGeneration(db, {
          companyId: auth.company.id,
          userId: auth.user.id,
          profileId: id,
          generationId,
        }),
      );
    },
  );

  app.get(
    '/avito-exports/profiles/:id/generations/:generationId/xml',
    guard,
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id, generationId } = parseWithSchema(generationParamsSchema, request.params);
      const file = await getAvitoGenerationFile(db, auth.company.id, id, generationId);

      if (file === null) throw new NotFoundError('XML генерации не найден');

      return reply
        .type('application/xml; charset=utf-8')
        .header('content-disposition', `attachment; filename="${file.filename}"`)
        .header('etag', `"${file.sha256}"`)
        .send(file.content);
    },
  );

  app.post('/avito-exports/profiles/:id/feed-token', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(profileParamsSchema, request.params);
    const body = parseWithSchema(feedTokenSchema, request.body);

    const result = await changeAvitoFeedToken(db, {
      companyId: auth.company.id,
      userId: auth.user.id,
      profileId: id,
      input: { version: body.version, action: body.action },
    });

    return reply.code(body.action === 'create' ? 201 : 200).send(result);
  });

  app.get('/avito-exports/profiles/:id/feed-token', guard, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(profileParamsSchema, request.params);

    return reply.send(await getAvitoFeedTokenStatus(db, auth.company.id, id));
  });

  // Приватный feed: Bearer feed-токен, без cookie-сессии и CSRF (GET идемпотентен).
  app.get('/avito-exports/profiles/:id/feed', async (request, reply) => {
    const db = requireDb(deps);
    const { id } = parseWithSchema(privateFeedParamsSchema, request.params);
    const authorization = request.headers.authorization ?? '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    const result = await getPrivateAvitoFeed(db, id, token);

    if (result.status === 'unauthorized') {
      return reply
        .code(401)
        .header('www-authenticate', 'Bearer')
        .send({ error: { code: 'UNAUTHORIZED', message: 'Неверный feed-токен', requestId: request.id } });
    }
    if (result.status === 'not_found') return reply.code(404).send();

    return sendFeed(request, reply, result.feed);
  });
}

/** Публичный feed вне /api/v1: без сессии/CSRF, origin сверяется с env. */
export async function avitoPublicRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const handler = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const db = requireDb(deps);

    if (!assertPublicOrigin(request.headers.origin)) {
      return reply.code(404).send();
    }

    const { profileId, token } = parseWithSchema(publicFeedParamsSchema, request.params);
    const feed = await getPublicAvitoFeed(db, profileId, token);

    if (feed === null) return reply.code(404).send();

    return sendFeed(request, reply, feed);
  };

  app.get('/api/public/avito/feeds/:profileId/:token/feed.xml', handler);

  const cleanPhotosDir = process.env['AVITO_CLEAN_PHOTOS_DIR']
    ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../..', 'var', 'avito-photos-clean');

  async function readCleanedAvitoPhoto(companyId: string, sha256: string): Promise<Buffer | null> {
    try {
      return await readFile(join(cleanPhotosDir, companyId, `${sha256}.jpg`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async function watermarkOrOriginal(source: Buffer, _request: FastifyRequest): Promise<Buffer> {
    // Вотермарки отключены по решению владельца: Авито получает исходное фото.
    return source;
  }

  const photoParamsSchemaLocal = z.object({
    profileId: z.uuid('Некорректный профиль'),
    sha256: z.string().regex(/^[0-9a-f]{64}$/u, 'Некорректный идентификатор фото'),
  });
  let activePhotoRequests = 0;
  const configuredPhotoConcurrency = Number(process.env['AVITO_PHOTO_CONCURRENCY'] ?? '2');
  const photoConcurrency =
    Number.isInteger(configuredPhotoConcurrency) && configuredPhotoConcurrency >= 1 && configuredPhotoConcurrency <= 256
      ? configuredPhotoConcurrency
      : 2;
  // Avito повторно запрашивает фото после 503/таймаута. Небольшой LRU-кэш
  // уже отрисованных вотермарков снимает повторную нагрузку на sharp.
  const photoCache = new Map<string, Buffer>();
  const photoCacheMax = 1500;
  function cachedPhoto(key: string): Buffer | undefined {
    const hit = photoCache.get(key);
    if (hit !== undefined) {
      photoCache.delete(key);
      photoCache.set(key, hit);
    }
    return hit;
  }
  function rememberPhoto(key: string, buffer: Buffer): void {
    photoCache.set(key, buffer);
    if (photoCache.size > photoCacheMax) {
      const oldest = photoCache.keys().next().value;
      if (typeof oldest === 'string') photoCache.delete(oldest);
    }
  }
  const photoHandler = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const db = requireDb(deps);
    const { profileId, sha256 } = parseWithSchema(photoParamsSchemaLocal, request.params);

    if (activePhotoRequests >= photoConcurrency) {
      await reply.code(503).header('retry-after', '1').send();
      return;
    }

    activePhotoRequests += 1;
    try {
      const profileRows = await db
        .select()
        .from(avitoExportProfiles)
        .where(eq(avitoExportProfiles.id, profileId))
        .limit(1);
      const profile = profileRows[0];

      if (
        profile === undefined ||
        !profile.enabled ||
        profile.activeGenerationId === null
      ) {
        await reply.code(404).send();
        return;
      }
      const definition = profile.definition as {
        content?: { photoSource?: unknown; photoRightsConfirmed?: unknown };
      };
      if (
        definition.content?.photoSource !== 'library' ||
        definition.content.photoRightsConfirmed !== true
      ) {
        await reply.code(404).send();
        return;
      }
      const generationRows = await db
        .select({ id: avitoGenerations.id })
        .from(avitoGenerations)
        .where(
          and(
            eq(avitoGenerations.id, profile.activeGenerationId),
            eq(avitoGenerations.profileId, profile.id),
            eq(avitoGenerations.status, 'active'),
          ),
        )
        .limit(1);
      if (generationRows[0] === undefined) {
        await reply.code(404).send();
        return;
      }
      const snapshotRows = await db
        .select({ id: avitoPhotoSnapshots.id })
        .from(avitoPhotoSnapshots)
        .where(
          and(
            eq(avitoPhotoSnapshots.profileId, profile.id),
            eq(avitoPhotoSnapshots.generationId, profile.activeGenerationId),
            eq(avitoPhotoSnapshots.sha256, sha256),
          ),
        )
        .limit(1);
      if (snapshotRows[0] === undefined) {
        await reply.code(404).send();
        return;
      }

      const cacheKey = `${profile.id}:${sha256}`;
      const cached = cachedPhoto(cacheKey);
      if (cached !== undefined) {
        return reply
          .type('image/jpeg')
          .header('content-length', String(cached.length))
          .header('cache-control', 'no-store, max-age=0')
          .header('x-content-type-options', 'nosniff')
          .header('referrer-policy', 'no-referrer')
          .header('content-security-policy', "default-src 'none'; sandbox")
          .send(request.method === 'HEAD' ? undefined : cached);
      }

      // Очищенные Yandex-фото лежат отдельно и имеют приоритет над исходником.
      const cleaned = await readCleanedAvitoPhoto(profile.companyId, sha256);

      // Фото-фолбэк (сайты поставщиков/Google/Yandex) хранится локально: отдаём его
      // раньше фото-сервера, не меняя контракт библиотечных фото.
      const localPhoto = cleaned === null ? await getCachedAvitoPhotoBySha(db, profile.companyId, sha256) : null;
      if (cleaned !== null || localPhoto !== null) {
        const source = cleaned ?? localPhoto?.bytes ?? Buffer.alloc(0);
        const watermarked = await watermarkOrOriginal(source, request);
        rememberPhoto(cacheKey, watermarked);
        return reply
          .type('image/jpeg')
          .header('content-length', String(watermarked.length))
          .header('cache-control', 'no-store, max-age=0')
          .header('x-content-type-options', 'nosniff')
          .header('referrer-policy', 'no-referrer')
          .header('content-security-policy', "default-src 'none'; sandbox")
          .send(request.method === 'HEAD' ? undefined : watermarked);
      }

      const transport: PhotoLibraryTransport =
        deps.photoLibraryTransport ?? createFetchPhotoTransport();

      try {
        let image: Awaited<ReturnType<typeof fetchPhotoImage>> | undefined;
        let lastError: unknown;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            image = await fetchPhotoImage(db, profile.companyId, transport, sha256);
            break;
          } catch (error) {
            lastError = error;
            const status = error instanceof AppError ? error.statusCode : 0;
            if (status !== 502 && status !== 503 && status !== 504) throw error;
            if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)));
          }
        }
        if (image === undefined) throw lastError;
        const watermarked = await watermarkOrOriginal(image.body, request);
        rememberPhoto(cacheKey, watermarked);

        return reply
          .type('image/jpeg')
          .header('content-length', String(watermarked.length))
          .header('cache-control', 'no-store, max-age=0')
          .header('x-content-type-options', 'nosniff')
          .header('referrer-policy', 'no-referrer')
          .header('content-security-policy', "default-src 'none'; sandbox")
          .send(request.method === 'HEAD' ? undefined : watermarked);
      } catch (error) {
        if (error instanceof AppError && error.statusCode === 503) {
          await reply.code(503).header('retry-after', '1').send();
          return;
        }
        await reply.code(404).send();
        return;
      }
    } finally {
      activePhotoRequests -= 1;
    }
  };

  // Avito скачивает десятки тысяч фото с высокой частотой: глобальный лимит
  // 2000/мин даёт 429 и фото не прикрепляются. Для публичного фото-маршрута
  // ограничение снимаем, конкурентность ограничиваем отдельным счётчиком.
  app.get(
    '/api/public/avito/photos/:profileId/:sha256',
    { config: { rateLimit: false } },
    photoHandler,
  );
}
