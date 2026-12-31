/**
 * Разбор и валидация JSON-ответа модели DeepSeek.
 *
 * Модель — недоверенный источник: структуру проверяем Zod, длины ограничиваем,
 * brand/article нормализуем (uppercase/trim) и дедуплицируем, оставляя ≤5 позиций.
 * Поля name/price/наличие из ответа модели не используются: name берётся из
 * лучшего оффера поставщика, цены и наличие — только из loadSiteOffers.
 */
import { z } from 'zod';

import {
  AI_MAX_ARTICLE_LENGTH,
  AI_MAX_BRAND_LENGTH,
  AI_MAX_CANDIDATES,
  AI_MAX_NOTES,
  AI_MAX_REASON_LENGTH,
  AI_MAX_TEXT_LENGTH,
  AI_MAX_WARNINGS,
  AI_VEHICLE_BODY_TYPE_MAX_LENGTH,
  AI_VEHICLE_ENGINE_MAX_LENGTH,
  AI_VEHICLE_MAKE_MAX_LENGTH,
  AI_VEHICLE_MODEL_MAX_LENGTH,
} from './config.js';
import { aiInvalidResponseError } from './errors.js';
import { normalizeVin } from './vin.js';

export type AiConfidence = 'high' | 'medium' | 'low';
export type AiPartKind = 'oem' | 'aftermarket' | 'unknown';

export interface ParsedAiVehicle {
  readonly vin: string | null;
  readonly make: string | null;
  readonly model: string | null;
  readonly year: number | null;
  readonly engine: string | null;
  readonly bodyType: string | null;
  readonly confidence: AiConfidence;
  readonly notes: readonly string[];
}

export interface ParsedAiItem {
  readonly brand: string;
  readonly article: string;
  readonly kind: AiPartKind;
  readonly reason: string;
  readonly confidence: AiConfidence;
}

export interface ParsedAiSelection {
  readonly vehicle: ParsedAiVehicle;
  readonly items: readonly ParsedAiItem[];
  readonly warnings: readonly string[];
}

/** Текст из ответа модели: NFC, без control-символов, одиночные пробелы, обрезка до maximum. */
export function cleanAiText(value: unknown, maximum: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (text.length === 0) return null;
  return text.slice(0, maximum);
}

const nullableText = (maximum: number) => z.preprocess((value) => cleanAiText(value, maximum), z.string().nullable());

const yearSchema = z
  .preprocess((value) => {
    if (typeof value === 'string' && /^\d{4}$/u.test(value.trim())) return Number(value.trim());
    return value;
  }, z.number().int().min(1950).max(2100).nullable())
  .catch(null);

const confidenceSchema = z
  .preprocess(
    (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value),
    z.enum(['high', 'medium', 'low']),
  )
  .catch('low');

const notesSchema = z
  .preprocess((value) => {
    if (!Array.isArray(value)) return [];
    const notes: string[] = [];
    for (const entry of value) {
      const text = cleanAiText(entry, AI_MAX_TEXT_LENGTH);
      if (text !== null) notes.push(text);
      if (notes.length >= AI_MAX_NOTES) break;
    }
    return notes;
  }, z.array(z.string()))
  .catch([]);

const rawVehicleSchema = z.object({
  vin: z.unknown().optional(),
  make: nullableText(AI_VEHICLE_MAKE_MAX_LENGTH),
  model: nullableText(AI_VEHICLE_MODEL_MAX_LENGTH),
  year: yearSchema,
  engine: nullableText(AI_VEHICLE_ENGINE_MAX_LENGTH),
  bodyType: nullableText(AI_VEHICLE_BODY_TYPE_MAX_LENGTH),
  confidence: confidenceSchema,
  notes: notesSchema,
});

const rawItemSchema = z.object({
  brand: z.string(),
  article: z.string(),
  name: z.unknown().optional(),
  kind: z.unknown().optional(),
  reason: z.unknown().optional(),
  confidence: z.unknown().optional(),
});

const rawOutputSchema = z.object({
  vehicle: rawVehicleSchema,
  items: z.array(z.unknown()),
  warnings: z.preprocess(
    (value) => (Array.isArray(value) ? value : []),
    z.array(z.unknown()),
  ),
});

function normalizePart(value: string, maximum: number): string | null {
  const text = value.normalize('NFC').replace(/\s+/gu, ' ').trim().toUpperCase();
  if (text.length === 0 || text.length > maximum) return null;
  // «|» — разделитель ключа кэша офферов; управляющие символы в артикуле недопустимы.
  if (/[\u0000-\u001f\u007f|]/u.test(text)) return null;
  return text;
}

function normalizeKind(value: unknown): AiPartKind {
  if (typeof value !== 'string') return 'unknown';
  const kind = value.trim().toLowerCase();
  return kind === 'oem' || kind === 'aftermarket' ? kind : 'unknown';
}

function normalizeConfidence(value: unknown): AiConfidence {
  if (typeof value !== 'string') return 'low';
  const confidence = value.trim().toLowerCase();
  return confidence === 'high' || confidence === 'medium' ? confidence : 'low';
}

/**
 * JSON.parse(content) → Zod → нормализация.
 * Невалидный JSON, не-объект, отсутствие vehicle/items или неверные типы → 502 AI_INVALID_RESPONSE.
 * Отдельные некорректные/дублирующиеся/сверхлимитные кандидаты молча отбрасываются.
 */
export function parseAiSelectionOutput(content: string): ParsedAiSelection {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    throw aiInvalidResponseError();
  }

  const parsed = rawOutputSchema.safeParse(data);
  if (!parsed.success) throw aiInvalidResponseError();
  const raw = parsed.data;

  const items: ParsedAiItem[] = [];
  const seen = new Set<string>();
  for (const rawItem of raw.items) {
    if (items.length >= AI_MAX_CANDIDATES) break;
    const itemResult = rawItemSchema.safeParse(rawItem);
    if (!itemResult.success) continue;

    const brand = normalizePart(itemResult.data.brand, AI_MAX_BRAND_LENGTH);
    const article = normalizePart(itemResult.data.article, AI_MAX_ARTICLE_LENGTH);
    if (brand === null || article === null) continue;

    const key = `${brand}|${article}`;
    if (seen.has(key)) continue;
    seen.add(key);

    items.push({
      brand,
      article,
      kind: normalizeKind(itemResult.data.kind),
      reason: cleanAiText(itemResult.data.reason, AI_MAX_REASON_LENGTH) ?? '',
      confidence: normalizeConfidence(itemResult.data.confidence),
    });
  }

  const warnings: string[] = [];
  const seenWarnings = new Set<string>();
  for (const rawWarning of raw.warnings) {
    if (warnings.length >= AI_MAX_WARNINGS) break;
    const text = cleanAiText(rawWarning, AI_MAX_TEXT_LENGTH);
    if (text === null || seenWarnings.has(text)) continue;
    seenWarnings.add(text);
    warnings.push(text);
  }

  const vehicle = raw.vehicle;
  return {
    vehicle: {
      vin: normalizeVin(vehicle.vin),
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year,
      engine: vehicle.engine,
      bodyType: vehicle.bodyType,
      confidence: vehicle.confidence,
      notes: vehicle.notes,
    },
    items,
    warnings,
  };
}
