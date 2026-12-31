/**
 * Константы каталога и проценки (срез 2).
 * Источник истины: docs/contracts/catalog-contract.md.
 */

/**
 * Активные API-поставщики: семь из ТЗ v1.0, АРМТЕК (добавлен 2026-11-06),
 * PartKom (магазин) и PartKom (СТО) — всего десять. Порядок совпадает с
 * SUPPLIER_IDS из @autopartsdemo/integrations; он же порядок реестра и UI.
 * Допуск этих ID в БД обеспечивают CHECK-ограничения миграций 0039/0040.
 */
export const CATALOG_SUPPLIER_IDS = [
  'rossko',
  'voskhod',
  'unicon',
  'forum',
  'atrust',
  'tiss',
  'megaros',
  'armtek',
  'partkom',
  'partkom_alt',
] as const;

export type CatalogSupplierId = (typeof CATALOG_SUPPLIER_IDS)[number];

/** Статус поиска: completed — все источники ready; partial — часть; failed — ни один. */
export const QUOTE_STATUSES = ['completed', 'partial', 'failed'] as const;

export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

/** Статус отдельного источника в поиске. */
export const QUOTE_SOURCE_STATUSES = ['ready', 'blocked_external', 'error'] as const;

export type QuoteSourceStatus = (typeof QUOTE_SOURCE_STATUSES)[number];

/** Округление розничной цены вверх до 1 / 10 / 100 ₽. */
export const ROUNDING_MODES = ['none', 'up_1', 'up_10', 'up_100'] as const;

export type RoundingMode = (typeof ROUNDING_MODES)[number];

/** Шаг округления в копейках для режима. */
export const ROUNDING_STEP_KOPECKS: Readonly<Record<RoundingMode, number>> = {
  none: 1,
  up_1: 100,
  up_10: 1_000,
  up_100: 10_000,
};

export function isRoundingMode(value: unknown): value is RoundingMode {
  return typeof value === 'string' && (ROUNDING_MODES as readonly string[]).includes(value);
}

export function isQuoteStatus(value: unknown): value is QuoteStatus {
  return typeof value === 'string' && (QUOTE_STATUSES as readonly string[]).includes(value);
}

export function isQuoteSourceStatus(value: unknown): value is QuoteSourceStatus {
  return typeof value === 'string' && (QUOTE_SOURCE_STATUSES as readonly string[]).includes(value);
}
