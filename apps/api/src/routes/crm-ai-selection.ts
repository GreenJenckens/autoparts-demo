/**
 * ИИ-подбор запчастей в CRM: статус и POST /ai-selection для сотрудников.
 *
 * Контур staff-only: сессия сотрудника + право `catalog:read` (owner/manager;
 * бухгалтер → 403) + обычный CRM CSRF для POST. Переиспользует движок сайта
 * (`services/ai-selection/**`) без изменений бизнес-логики: адаптер только
 * валидирует тело, подставляет компанию сотрудника в `loadSiteOffers`
 * (НЕ siteCompanyId) и пишет безопасные метрики в лог.
 *
 * Цены в ответе — предварительная розница сайта (+14%), не закупочные.
 * Ничего не сохраняет в БД; VIN/фото/промпт/ответ/ключ не логируются.
 */
import { randomUUID } from 'node:crypto';

import type { Database } from '@autopartsdemo/db';
import { AppError } from '@autopartsdemo/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  createAiAnalogsLoader,
  createUnavailableAiAnalogsLoader,
} from '../services/ai-selection/analogs-loader.js';
import { resolveAiSelectionConfig } from '../services/ai-selection/config.js';
import { aiNotConfiguredError } from '../services/ai-selection/errors.js';
import { processPhoto } from '../services/ai-selection/photo.js';
import { runAiSelection, type RunAiSelectionInput } from '../services/ai-selection/run.js';
import type { SiteOffersLoader } from '../services/ai-selection/selection.js';
import { createAiToolkit } from '../services/ai-selection/toolkit.js';
import { loadSiteOffers } from '../services/site-offers.js';
import type { AppDeps } from '../types.js';
import {
  AI_SELECTION_BODY_LIMIT,
  aiSelectionRequestSchema,
  buildAiSelectionStatus,
} from './ai-selection-shared.js';

/** 60 статусов/мин на сотрудника (fallback — IP): как у site-ai. */
function statusRateLimit(): {
  max: number;
  timeWindow: string;
  keyGenerator: (request: FastifyRequest) => string;
} {
  return {
    max: 60,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.auth?.user.id ?? request.ip,
  };
}

/** 5 платных подборов/мин на сотрудника (fallback — IP): как у site-ai. */
function selectionRateLimit(): {
  max: number;
  timeWindow: string;
  keyGenerator: (request: FastifyRequest) => string;
} {
  return {
    max: 5,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.auth?.user.id ?? request.ip,
  };
}

/**
 * Production-загрузчик офферов: существующий `loadSiteOffers` (реальные
 * поставщики/кэш/наценка 14%) в контексте компании сотрудника из сессии.
 */
function createCrmOffersLoader(deps: AppDeps, companyId: string): SiteOffersLoader {
  const db: Database = requireDb(deps);

  return ({ brand, article }) =>
    loadSiteOffers({
      db,
      companyId,
      brand,
      article,
      ...(deps.suppliers === undefined ? {} : { suppliers: deps.suppliers }),
      ...(deps.photoLibraryTransport === undefined
        ? {}
        : { photoLibraryTransport: deps.photoLibraryTransport }),
    });
}

export async function crmAiSelectionRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/ai-selection/status',
    {
      preHandler: requirePermission(deps, 'catalog:read'),
      config: { rateLimit: statusRateLimit() },
    },
    async (_request, reply) => reply.send(buildAiSelectionStatus(deps.env)),
  );

  app.post(
    '/ai-selection',
    {
      preHandler: requirePermission(deps, 'catalog:read'),
      bodyLimit: AI_SELECTION_BODY_LIMIT,
      config: { rateLimit: selectionRateLimit() },
    },
    async (request, reply) => {
      // 401 без сессии и 403 без catalog:read даёт preHandler (requirePermission).
      const auth = requireAuth(request);
      const input = parseWithSchema(aiSelectionRequestSchema, request.body);

      const requestId = randomUUID();
      const startedAt = Date.now();
      const actorUserId = auth.user.id;

      let result: Awaited<ReturnType<typeof runAiSelection>>;
      try {
        const config = resolveAiSelectionConfig(deps.env);
        if (!config.available) throw aiNotConfiguredError();

        // Загрузчик офферов готовим до платного запроса: без БД (и без инжекта) — 503 сразу.
        const loadOffers = deps.crmAiOffersLoader ?? createCrmOffersLoader(deps, auth.company.id);
        // Тот же toolkit, что и на сайте, но в контексте компании сотрудника (auth.company.id).
        const toolkit = (deps.aiToolkitFactory ?? createAiToolkit)({
          env: deps.env,
          companyId: auth.company.id,
          requestId,
          loadOffers,
          ...(deps.db === undefined ? {} : { db: deps.db }),
          ...(deps.fapi === undefined ? {} : { fapi: deps.fapi }),
          ...(deps.aiToolFetch === undefined ? {} : { fetchImpl: deps.aiToolFetch }),
        });
        // Аналоги FAPI оригинальных OEM-номеров — в контексте компании сотрудника (auth.company.id).
        const analogsLoader =
          deps.aiAnalogsLoader ??
          (deps.db === undefined
            ? createUnavailableAiAnalogsLoader()
            : createAiAnalogsLoader({
                db: deps.db,
                companyId: auth.company.id,
                ...(deps.fapi === undefined ? {} : { fapi: deps.fapi }),
              }));

        let runInput: RunAiSelectionInput;
        if (input.inputType === 'vin') {
          runInput = { inputType: 'vin', vin: input.vin, query: input.query };
        } else {
          const photo = await processPhoto(input.image);
          runInput = { inputType: 'photo', photoJpegBase64: photo.base64, query: input.query };
        }

        result = await runAiSelection(
          {
            env: deps.env,
            // Префикс отличает псевдоним сотрудника CRM от покупателя сайта;
            // внутри run.ts строка хэшируется в user/x-opencode-session без PII.
            customerId: `crm:${actorUserId}`,
            loadOffers,
            requestId,
            toolkit,
            analogsLoader,
            ...(deps.deepseekFetch === undefined ? {} : { fetchImpl: deps.deepseekFetch }),
          },
          runInput,
        );
      } catch (error) {
        const code = error instanceof AppError ? error.code : 'AI_SELECTION_FAILED';
        request.log.warn(
          { requestId, code, durationMs: Date.now() - startedAt, actorUserId },
          'CRM ИИ-подбор: запрос не выполнен',
        );
        throw error;
      }

      // Только безопасные метрики: без промпта, VIN, base64, ключа и текста запроса.
      request.log.info(
        {
          requestId,
          code: 'CRM_AI_SELECTION_OK',
          durationMs: Date.now() - startedAt,
          promptTokens: result.usage?.promptTokens ?? null,
          completionTokens: result.usage?.completionTokens ?? null,
          reasoningTokens: result.usage?.reasoningTokens ?? 0,
          actorUserId,
        },
        'CRM ИИ-подбор: ответ готов',
      );

      return reply.send(result.response);
    },
  );
}
