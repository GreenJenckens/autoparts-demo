/**
 * Общие для публичного сайта и CRM части контракта ИИ-подбора: строгая схема
 * тела POST .../ai-selection и DTO статуса доступности. Бизнес-логика
 * (DeepSeek, проверка офферов) — в `services/ai-selection/**`; здесь только
 * транспортно-независимая валидация и сборка статуса без сетевых вызовов.
 */
import type { Env } from '@autopartsdemo/config';
import { z } from 'zod';

import {
  AI_INPUT_MODES,
  AI_MODEL_LABEL,
  AI_PHOTO_MAX_BYTES,
  AI_PHOTO_MEDIA_TYPES,
  AI_QUERY_MAX_LENGTH,
  AI_QUERY_MIN_LENGTH,
  resolveAiSelectionConfig,
} from '../services/ai-selection/config.js';
import { normalizeVin } from '../services/ai-selection/vin.js';

/** 8 МиБ base64 (~11.2 МиБ) + JSON-обёртка с запасом. */
export const AI_SELECTION_BODY_LIMIT = 13 * 1024 * 1024;

const VIN_ERROR_MESSAGE = 'VIN должен состоять из 17 латинских символов (без I, O и Q)';

/** Та же нормализация, что и в сервисе (trim/верхний регистр/без пробелов, только ASCII). */
const vinInputSchema = z.string({ error: 'Укажите VIN' }).transform((value, ctx) => {
  if (value.trim().length === 0) {
    ctx.addIssue({ code: 'custom', message: 'Укажите VIN' });
    return z.NEVER;
  }
  const normalized = normalizeVin(value);
  if (normalized === null) {
    ctx.addIssue({ code: 'custom', message: VIN_ERROR_MESSAGE });
    return z.NEVER;
  }
  return normalized;
});

const queryInputSchema = z
  .string({ error: 'Опишите нужную запчасть' })
  .trim()
  .min(AI_QUERY_MIN_LENGTH, `Опишите нужную запчасть (минимум ${AI_QUERY_MIN_LENGTH} символа)`)
  .max(AI_QUERY_MAX_LENGTH, `Запрос слишком длинный (максимум ${AI_QUERY_MAX_LENGTH} символов)`);

const consentSchema = z.literal(true, { error: 'Нужно согласие на обработку запроса с помощью ИИ' });

/**
 * Строгая схема тела POST .../ai-selection (лишние поля отвергаются).
 * Детальная проверка фото (mediaType/base64/размер/формат) — в processPhoto,
 * чтобы все ошибки фото отдавались кодом AI_PHOTO_INVALID.
 */
export const aiSelectionRequestSchema = z.discriminatedUnion('inputType', [
  z
    .object({
      inputType: z.literal('vin'),
      vin: vinInputSchema,
      query: queryInputSchema,
      consent: consentSchema,
    })
    .strict(),
  z
    .object({
      inputType: z.literal('photo'),
      image: z
        .object({
          mediaType: z.string({ error: 'Укажите формат фото' }).trim().max(40, 'Слишком длинный mediaType'),
          dataBase64: z.string({ error: 'Прикрепите фото СТС' }),
        })
        .strict(),
      query: queryInputSchema,
      consent: consentSchema,
    })
    .strict(),
]);

export type AiSelectionRequestInput = z.infer<typeof aiSelectionRequestSchema>;

/** DTO `GET .../ai-selection/status`: только безопасные поля, без ключа и base URL. */
export function buildAiSelectionStatus(env: Env): {
  available: boolean;
  model: string;
  modelLabel: string;
  inputModes: string[];
  photo: { maxBytes: number; mediaTypes: string[] };
  query: { minLength: number; maxLength: number };
} {
  const config = resolveAiSelectionConfig(env);
  return {
    available: config.available,
    model: config.model,
    modelLabel: AI_MODEL_LABEL,
    inputModes: [...AI_INPUT_MODES],
    photo: { maxBytes: AI_PHOTO_MAX_BYTES, mediaTypes: [...AI_PHOTO_MEDIA_TYPES] },
    query: { minLength: AI_QUERY_MIN_LENGTH, maxLength: AI_QUERY_MAX_LENGTH },
  };
}
