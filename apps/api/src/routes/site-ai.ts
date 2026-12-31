/**
 * ИИ-подбор запчастей на публичном сайте (DeepSeek): статус доступности и
 * POST /ai-selection. Требует вход покупателя (гости → 401) и site CSRF;
 * ничего не сохраняет в БД, фото/VIN/промпт не логирует.
 */
import { randomUUID } from 'node:crypto';

import type { Database } from '@autopartsdemo/db';
import { AppError } from '@autopartsdemo/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireSiteCustomer, siteCompanyId } from '../plugins/site-auth.js';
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

function statusRateLimit(): {
  max: number;
  timeWindow: string;
  keyGenerator: (request: FastifyRequest) => string;
} {
  return { max: 60, timeWindow: '1 minute', keyGenerator: (request) => request.ip };
}

function selectionRateLimit(): {
  max: number;
  timeWindow: string;
  keyGenerator: (request: FastifyRequest) => string;
} {
  return {
    max: 5,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.siteCustomer?.id ?? request.ip,
  };
}

/** Production-загрузчик офферов: существующий loadSiteOffers (реальные поставщики/кэш). */
function createSiteOffersLoader(deps: AppDeps): SiteOffersLoader {
  const db: Database = requireDb(deps);
  const companyId = siteCompanyId(deps);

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

export async function siteAiRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  // Публичный статус: без requireSiteCustomer, сетевых вызовов и секретов.
  app.get(
    '/ai-selection/status',
    { config: { rateLimit: statusRateLimit() } },
    async (_request, reply) => reply.send(buildAiSelectionStatus(deps.env)),
  );

  app.post(
    '/ai-selection',
    {
      bodyLimit: AI_SELECTION_BODY_LIMIT,
      config: { rateLimit: selectionRateLimit() },
    },
    async (request, reply) => {
      // Гость → 401 до любой валидации/обработки фото; CSRF уже проверен site-hook.
      const customer = requireSiteCustomer(request);
      const input = parseWithSchema(aiSelectionRequestSchema, request.body);

      const config = resolveAiSelectionConfig(deps.env);
      if (!config.available) throw aiNotConfiguredError();

      // Загрузчик офферов готовим до платного запроса: без БД (и без инжекта) — 503 сразу.
      const loadOffers = deps.aiOffersLoader ?? createSiteOffersLoader(deps);

      const requestId = randomUUID();
      const startedAt = Date.now();
      const companyId = siteCompanyId(deps);
      // Toolkit из 5 инструментов (VIN-декодеры, веб-поиск/страницы, FAPI-кроссы, офферы).
      // Транспорт инструментов — отдельный DI (aiToolFetch), не deepseekFetch.
      const toolkit = (deps.aiToolkitFactory ?? createAiToolkit)({
        env: deps.env,
        companyId,
        requestId,
        loadOffers,
        ...(deps.db === undefined ? {} : { db: deps.db }),
        ...(deps.fapi === undefined ? {} : { fapi: deps.fapi }),
        ...(deps.aiToolFetch === undefined ? {} : { fetchImpl: deps.aiToolFetch }),
      });
      // Аналоги FAPI по оригинальным OEM-номерам — как в проценке, в контексте компании сайта.
      // Без БД (и без DI-фейка) — честный blocked_external, без сети/кредитов.
      const analogsLoader =
        deps.aiAnalogsLoader ??
        (deps.db === undefined
          ? createUnavailableAiAnalogsLoader()
          : createAiAnalogsLoader({
              db: deps.db,
              companyId,
              ...(deps.fapi === undefined ? {} : { fapi: deps.fapi }),
            }));

      let runInput: RunAiSelectionInput;
      if (input.inputType === 'vin') {
        runInput = { inputType: 'vin', vin: input.vin, query: input.query };
      } else {
        const photo = await processPhoto(input.image);
        runInput = { inputType: 'photo', photoJpegBase64: photo.base64, query: input.query };
      }

      let result: Awaited<ReturnType<typeof runAiSelection>>;
      try {
        result = await runAiSelection(
          {
            env: deps.env,
            customerId: customer.id,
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
          { requestId, code, durationMs: Date.now() - startedAt },
          'ИИ-подбор: запрос не выполнен',
        );
        throw error;
      }

      // Только безопасные метрики: без промпта, VIN, base64, ключа и текста запроса.
      request.log.info(
        {
          requestId,
          code: 'AI_SELECTION_OK',
          durationMs: Date.now() - startedAt,
          promptTokens: result.usage?.promptTokens ?? null,
          completionTokens: result.usage?.completionTokens ?? null,
          reasoningTokens: result.usage?.reasoningTokens ?? 0,
        },
        'ИИ-подбор: ответ готов',
      );

      return reply.send(result.response);
    },
  );
}
