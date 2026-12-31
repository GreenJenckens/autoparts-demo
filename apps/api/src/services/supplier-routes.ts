/**
 * Маршруты поставщиков: применение к выдаче проценки (срез 10E).
 *
 * Правила (порт старой CRM, docs/superpowers/specs/2026-11-07-port-old-crm.md §10E):
 * - применяется первое подходящее enabled, не архивное правило: priority asc,
 *   затем createdAt, затем id;
 * - условия: склады (пусто = все), бренды/артикулы (literal include/exclude,
 *   Unicode NFC, регистр не значим, без regex), описание (literal вхождение),
 *   диапазон закупочной цены [from, to) в копейках, диапазон исходного
 *   минимального срока [from, to) в часах (исходные дни × 24);
 * - представление: displayName (название), color, режим срока
 *   supplier|fixed|add|text (часы/дни/текст);
 * - исходные поля предложения (id, supplierId, brand/article/name, цена,
 *   остаток, срок) НЕ меняются: представление возвращается отдельным объектом.
 */

import { ValidationError } from '@autopartsdemo/core';
import type { SupplierRoute as SupplierRouteRow, SupplierRouteFiltersStored } from '@autopartsdemo/db';
import { supplierRoutes } from '@autopartsdemo/db';
import type { Database } from '@autopartsdemo/db';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

export const SUPPLIER_ROUTE_DELIVERY_MODES = ['supplier', 'fixed', 'add', 'text'] as const;
export type SupplierRouteDeliveryMode = (typeof SUPPLIER_ROUTE_DELIVERY_MODES)[number];

export interface SupplierRouteLiteralFilter {
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

export interface SupplierRouteFilters {
  readonly brands: SupplierRouteLiteralFilter;
  readonly articles: SupplierRouteLiteralFilter;
  readonly description: SupplierRouteLiteralFilter;
  /** Цена в копейках; `from` включена, `to` не включена. */
  readonly purchasePrice: { readonly from: number | null; readonly to: number | null };
  /** Исходный минимальный срок в часах; `from` включена, `to` не включена. */
  readonly sourceMinHours: { readonly from: number | null; readonly to: number | null };
}

export interface SupplierRouteDelivery {
  readonly mode: SupplierRouteDeliveryMode;
  readonly minHours: number | null;
  readonly maxHours: number | null;
  readonly text: string;
}

export interface SupplierRouteRule {
  readonly id: string;
  readonly supplierId: string;
  readonly code: string | null;
  /** Название маршрута для покупателя/менеджера. */
  readonly displayName: string;
  readonly priority: number;
  readonly enabled: boolean;
  readonly archivedAt: Date | null;
  readonly warehouseIds: readonly string[];
  readonly filters: SupplierRouteFilters;
  readonly color: string | null;
  readonly delivery: SupplierRouteDelivery;
  readonly createdAt: Date;
  readonly version: number;
}

/** Минимальные исходные поля предложения, которые участвуют в сопоставлении. */
export interface RouteMatchOffer {
  readonly supplierId: string;
  readonly brand: string;
  readonly article: string;
  readonly name: string;
  readonly purchasePriceKopecks: number;
  readonly deliveryDays: number;
  /** Исходный склад поставщика; в нормализованном Offer может отсутствовать. */
  readonly warehouseId?: string | null;
}

export interface RouteDeliveryPresentation {
  readonly mode: SupplierRouteDeliveryMode;
  readonly minHours: number | null;
  readonly maxHours: number | null;
  readonly minDays: number | null;
  readonly maxDays: number | null;
  readonly text: string | null;
}

export interface OfferRoutePresentation {
  readonly routeId: string;
  readonly routeCode: string | null;
  readonly displayName: string;
  readonly color: string | null;
  readonly delivery: RouteDeliveryPresentation;
}

export const EMPTY_ROUTE_FILTERS: SupplierRouteFilters = {
  brands: { include: [], exclude: [] },
  articles: { include: [], exclude: [] },
  description: { include: [], exclude: [] },
  purchasePrice: { from: null, to: null },
  sourceMinHours: { from: null, to: null },
};

const LITERAL_KEY = (value: string): string => value.trim().normalize('NFC').toUpperCase();
const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

function matchesLiterals(
  value: string,
  rules: SupplierRouteLiteralFilter,
  contains = false,
): boolean {
  const key = LITERAL_KEY(value);
  const hit = (rule: string): boolean =>
    contains ? key.includes(LITERAL_KEY(rule)) : key === LITERAL_KEY(rule);
  return (
    (rules.include.length === 0 || rules.include.some(hit)) &&
    !rules.exclude.some(hit)
  );
}

/** Исходный срок предложения в часах (нормализованный Offer хранит целые дни). */
export function sourceDeliveryHours(offer: RouteMatchOffer): {
  readonly minHours: number | null;
  readonly maxHours: number | null;
} {
  if (typeof offer.deliveryDays !== 'number' || !Number.isSafeInteger(offer.deliveryDays) || offer.deliveryDays < 0) {
    return { minHours: null, maxHours: null };
  }
  const hours = offer.deliveryDays * 24;
  return { minHours: hours, maxHours: hours };
}

function halfOpenRangeMatches(
  value: number | null,
  range: { readonly from: number | null; readonly to: number | null },
): boolean {
  if (range.from === null && range.to === null) return true;
  if (value === null) return false;
  if (range.from !== null && value < range.from) return false;
  if (range.to !== null && value >= range.to) return false;
  return true;
}

/** Проверяет, подходит ли правило под исходное предложение. */
export function routeMatchesOffer(offer: RouteMatchOffer, rule: SupplierRouteRule): boolean {
  if (!rule.enabled || rule.archivedAt !== null) return false;
  if (rule.supplierId !== offer.supplierId) return false;

  // Пустой список складов = все склады. Непустой требует подтверждённого
  // исходного склада: догадка или отсутствие склада не подходят.
  if (rule.warehouseIds.length > 0) {
    if (typeof offer.warehouseId !== 'string' || !rule.warehouseIds.includes(offer.warehouseId)) {
      return false;
    }
  }

  if (!matchesLiterals(offer.brand, rule.filters.brands)) return false;
  if (!matchesLiterals(offer.article, rule.filters.articles)) return false;
  if (!matchesLiterals(offer.name, rule.filters.description, true)) return false;

  const price = Number.isSafeInteger(offer.purchasePriceKopecks) ? offer.purchasePriceKopecks : null;
  if (!halfOpenRangeMatches(price, rule.filters.purchasePrice)) return false;

  if (!halfOpenRangeMatches(sourceDeliveryHours(offer).minHours, rule.filters.sourceMinHours)) {
    return false;
  }

  return true;
}

/** Порядок применения: priority asc, createdAt asc, id asc. Не мутирует вход. */
export function sortSupplierRouteRules(
  rules: readonly SupplierRouteRule[],
): SupplierRouteRule[] {
  return [...rules].sort(
    (left, right) =>
      left.priority - right.priority ||
      left.createdAt.getTime() - right.createdAt.getTime() ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
}

function knownHours(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
}

function hoursToDays(hours: number | null): number | null {
  return hours === null ? null : Math.ceil(hours / 24);
}

export function routeDeliveryPresentation(
  offer: RouteMatchOffer,
  rule: SupplierRouteRule,
): RouteDeliveryPresentation {
  const delivery = rule.delivery;
  const source = sourceDeliveryHours(offer);

  if (delivery.mode === 'supplier') {
    return {
      mode: delivery.mode,
      minHours: source.minHours,
      maxHours: source.maxHours,
      minDays: hoursToDays(source.minHours),
      maxDays: hoursToDays(source.maxHours),
      text: null,
    };
  }

  if (delivery.mode === 'text') {
    return {
      mode: delivery.mode,
      minHours: null,
      maxHours: null,
      minDays: null,
      maxDays: null,
      text: delivery.text,
    };
  }

  const minimum = knownHours(delivery.minHours);
  const maximum = knownHours(delivery.maxHours);
  if (minimum === null || maximum === null || minimum > maximum) {
    return {
      mode: delivery.mode,
      minHours: null,
      maxHours: null,
      minDays: null,
      maxDays: null,
      text: null,
    };
  }

  if (delivery.mode === 'fixed') {
    return {
      mode: delivery.mode,
      minHours: minimum,
      maxHours: maximum,
      minDays: hoursToDays(minimum),
      maxDays: hoursToDays(maximum),
      text: null,
    };
  }

  // add: прибавляем время перевозки к исходному сроку; неизвестный исходный
  // срок остаётся неизвестным (никаких выдуманных чисел).
  const minHours =
    source.minHours === null ? null : Math.round((source.minHours + minimum) * 1000) / 1000;
  const maxHours =
    source.maxHours === null ? null : Math.round((source.maxHours + maximum) * 1000) / 1000;
  return {
    mode: delivery.mode,
    minHours,
    maxHours,
    minDays: hoursToDays(minHours),
    maxDays: hoursToDays(maxHours),
    text: null,
  };
}

/**
 * Представление по первому подходящему правилу либо null. Возвращает НОВЫЙ
 * объект, исходное предложение не мутируется.
 */
export function applySupplierRoutesToOffer(
  offer: RouteMatchOffer,
  rules: readonly SupplierRouteRule[],
): OfferRoutePresentation | null {
  for (const rule of sortSupplierRouteRules(rules)) {
    if (!routeMatchesOffer(offer, rule)) continue;
    return {
      routeId: rule.id,
      routeCode: rule.code,
      displayName: rule.displayName,
      color: rule.color !== null && COLOR_PATTERN.test(rule.color) ? rule.color.toLowerCase() : null,
      delivery: routeDeliveryPresentation(offer, rule),
    };
  }
  return null;
}

// ─── Разбор сохранённых значений и загрузка ─────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (text.length === 0 || text.length > 3000) continue;
    result.push(text.normalize('NFC'));
  }
  return result;
}

function readLiteralFilter(value: unknown): SupplierRouteLiteralFilter {
  const row = isRecord(value) ? value : {};
  return { include: readList(row.include), exclude: readList(row.exclude) };
}

function readIntegerOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function readHoursOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function parseSupplierRouteFilters(value: unknown): SupplierRouteFilters {
  if (!isRecord(value)) return EMPTY_ROUTE_FILTERS;
  const price = isRecord(value.purchasePrice) ? value.purchasePrice : {};
  const hours = isRecord(value.sourceMinHours) ? value.sourceMinHours : {};
  return {
    brands: readLiteralFilter(value.brands),
    articles: readLiteralFilter(value.articles),
    description: readLiteralFilter(value.description),
    purchasePrice: {
      from: readIntegerOrNull(price.from),
      to: readIntegerOrNull(price.to),
    },
    sourceMinHours: {
      from: readHoursOrNull(hours.from),
      to: readHoursOrNull(hours.to),
    },
  };
}

export function parseSupplierRouteDelivery(value: {
  readonly mode: string;
  readonly minHours: number | null;
  readonly maxHours: number | null;
  readonly text: string;
}): SupplierRouteDelivery {
  const mode = (SUPPLIER_ROUTE_DELIVERY_MODES as readonly string[]).includes(value.mode)
    ? (value.mode as SupplierRouteDeliveryMode)
    : 'supplier';
  if (mode === 'fixed' || mode === 'add') {
    return { mode, minHours: value.minHours, maxHours: value.maxHours, text: '' };
  }
  if (mode === 'text') return { mode, minHours: null, maxHours: null, text: value.text };
  return { mode: 'supplier', minHours: null, maxHours: null, text: '' };
}

export function supplierRouteRuleFromRow(row: SupplierRouteRow): SupplierRouteRule {
  return {
    id: row.id,
    supplierId: row.supplierId,
    code: row.code ?? null,
    displayName: row.name,
    priority: row.priority,
    enabled: row.enabled && row.active,
    archivedAt: row.archivedAt,
    warehouseIds: Array.isArray(row.warehouseIds) ? row.warehouseIds : [],
    filters: parseSupplierRouteFilters(row.filters),
    color: row.color ?? null,
    delivery: parseSupplierRouteDelivery({
      mode: row.deliveryMode,
      minHours: row.deliveryMinHours,
      maxHours: row.deliveryMaxHours,
      text: row.deliveryText,
    }),
    createdAt: row.createdAt,
    version: row.version,
  };
}

/**
 * Активные (enabled, не архивные, не выключенные legacy-флагом active) маршруты
 * компании. Фильтр по поставщикам опционален — для выдачи нужны только те,
 * чьи предложения реально есть в снимке.
 */
export async function loadActiveSupplierRoutes(
  db: Database,
  companyId: string,
  supplierIds?: readonly string[],
): Promise<SupplierRouteRule[]> {
  const conditions = [
    eq(supplierRoutes.companyId, companyId),
    eq(supplierRoutes.enabled, true),
    eq(supplierRoutes.active, true),
    isNull(supplierRoutes.archivedAt),
  ];
  if (supplierIds !== undefined && supplierIds.length > 0) {
    conditions.push(inArray(supplierRoutes.supplierId, [...supplierIds]));
  }

  const rows = await db
    .select()
    .from(supplierRoutes)
    .where(and(...conditions))
    .orderBy(asc(supplierRoutes.priority), asc(supplierRoutes.createdAt), asc(supplierRoutes.id));

  return rows.map(supplierRouteRuleFromRow);
}

// ─── Нормализация ввода API → значения строки БД ────────────────────────────

export interface SupplierRouteLiteralFilterInput {
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
}

export interface SupplierRouteFiltersInput {
  readonly brands?: SupplierRouteLiteralFilterInput;
  readonly articles?: SupplierRouteLiteralFilterInput;
  readonly description?: SupplierRouteLiteralFilterInput;
  readonly purchasePrice?: { readonly from?: number | null; readonly to?: number | null };
  readonly sourceMinHours?: { readonly from?: number | null; readonly to?: number | null };
}

export interface SupplierRouteDeliveryInput {
  readonly mode?: SupplierRouteDeliveryMode;
  readonly minHours?: number | null;
  readonly maxHours?: number | null;
  readonly text?: string;
}

export interface SupplierRouteDraftInput {
  readonly name?: string;
  readonly code?: string | null;
  readonly enabled?: boolean;
  readonly active?: boolean;
  readonly priority?: number;
  readonly warehouseIds?: readonly string[];
  readonly filters?: SupplierRouteFiltersInput;
  readonly color?: string | null;
  readonly delivery?: SupplierRouteDeliveryInput;
  readonly deliveryDaysMin?: number;
  readonly deliveryDaysMax?: number;
  readonly cutoffTime?: string | null;
}

/** Значения для INSERT/UPDATE строки supplier_routes. */
export interface SupplierRouteWriteValues {
  readonly code: string | null;
  readonly name: string;
  readonly enabled: boolean;
  readonly active: boolean;
  readonly priority: number;
  readonly warehouseIds: string[];
  readonly filters: SupplierRouteFiltersStored;
  readonly color: string | null;
  readonly deliveryMode: SupplierRouteDeliveryMode;
  readonly deliveryMinHours: number | null;
  readonly deliveryMaxHours: number | null;
  readonly deliveryText: string;
  readonly deliveryDaysMin: number;
  readonly deliveryDaysMax: number;
  readonly cutoffTime: string | null;
  readonly archivedAt: Date | null;
  readonly version: number;
}

const MAX_ROUTE_NAME = 200;
const MAX_LIST_ITEMS = 200;
const MAX_ITEM_LENGTH = 3000;

function toMutableFilter(value: SupplierRouteLiteralFilter): { include: string[]; exclude: string[] } {
  return { include: [...value.include], exclude: [...value.exclude] };
}

function toStoredFilters(value: SupplierRouteFilters): SupplierRouteFiltersStored {
  return {
    brands: toMutableFilter(value.brands),
    articles: toMutableFilter(value.articles),
    description: toMutableFilter(value.description),
    purchasePrice: { from: value.purchasePrice.from, to: value.purchasePrice.to },
    sourceMinHours: { from: value.sourceMinHours.from, to: value.sourceMinHours.to },
  };
}

function mergeLiteralFilter(
  base: SupplierRouteLiteralFilter,
  patch: SupplierRouteLiteralFilterInput | undefined,
): SupplierRouteLiteralFilter {
  if (patch === undefined) return base;
  return {
    include: patch.include === undefined ? base.include : [...patch.include],
    exclude: patch.exclude === undefined ? base.exclude : [...patch.exclude],
  };
}

function assertHalfOpenRange(
  from: number | null,
  to: number | null,
  message: string,
): void {
  if (from !== null && to !== null && from >= to) {
    throw new ValidationError(message);
  }
}

function normalizeFilters(
  base: SupplierRouteFilters,
  patch: SupplierRouteFiltersInput | undefined,
): SupplierRouteFilters {
  if (patch === undefined) return base;
  const purchasePrice = {
    from: patch.purchasePrice?.from === undefined ? base.purchasePrice.from : patch.purchasePrice.from,
    to: patch.purchasePrice?.to === undefined ? base.purchasePrice.to : patch.purchasePrice.to,
  };
  const sourceMinHours = {
    from: patch.sourceMinHours?.from === undefined ? base.sourceMinHours.from : patch.sourceMinHours.from,
    to: patch.sourceMinHours?.to === undefined ? base.sourceMinHours.to : patch.sourceMinHours.to,
  };
  assertHalfOpenRange(
    purchasePrice.from,
    purchasePrice.to,
    'Верхняя граница цены не должна быть меньше или равна нижней (верхняя не включается)',
  );
  assertHalfOpenRange(
    sourceMinHours.from,
    sourceMinHours.to,
    'Верхняя граница срока не должна быть меньше или равна нижней (верхняя не включается)',
  );

  const forEachField = (
    field: keyof Pick<SupplierRouteFilters, 'brands' | 'articles' | 'description'>,
  ): SupplierRouteLiteralFilter => mergeLiteralFilter(base[field], patch[field]);

  return {
    brands: forEachField('brands'),
    articles: forEachField('articles'),
    description: forEachField('description'),
    purchasePrice,
    sourceMinHours,
  };
}

function assertListLimit(values: readonly string[], label: string): void {
  if (values.length > MAX_LIST_ITEMS) {
    throw new ValidationError(`Слишком много значений в ${label}: допустимо ${MAX_LIST_ITEMS}`);
  }
  for (const value of values) {
    if (value.length > MAX_ITEM_LENGTH) {
      throw new ValidationError(`Значение в ${label} длиннее ${MAX_ITEM_LENGTH} символов`);
    }
  }
}

function resolveDelivery(
  existing: SupplierRouteDelivery,
  patch: SupplierRouteDeliveryInput | undefined,
): SupplierRouteDelivery {
  const mode = patch?.mode ?? existing.mode;
  let minHours = patch?.minHours === undefined ? existing.minHours : patch.minHours;
  let maxHours = patch?.maxHours === undefined ? existing.maxHours : patch.maxHours;
  let text = patch?.text === undefined ? existing.text : patch.text.trim();

  if (mode === 'supplier') {
    return { mode, minHours: null, maxHours: null, text: '' };
  }
  if (mode === 'text') {
    if (text.length === 0) {
      throw new ValidationError('Для текстового режима срока укажите текст');
    }
    if (text.length > 3000) throw new ValidationError('Текст срока длиннее 3000 символов');
    return { mode, minHours: null, maxHours: null, text };
  }
  if (minHours === null || maxHours === null) {
    throw new ValidationError('Для режима fixed/add укажите минимальный и максимальный срок в часах');
  }
  if (!Number.isSafeInteger(minHours) || !Number.isSafeInteger(maxHours) || minHours < 0 || maxHours > 87_600) {
    throw new ValidationError('Срок указывается целыми часами от 0 до 87 600');
  }
  if (maxHours < minHours) {
    throw new ValidationError('Максимальный срок не может быть меньше минимального');
  }
  if (maxHours > 87_600) throw new ValidationError('Срок больше 87 600 часов');
  text = '';
  return { mode, minHours, maxHours, text };
}

function ceilDays(hours: number | null): number | null {
  return hours === null ? null : Math.ceil(hours / 24);
}

/**
 * Собирает значения строки из ввода API. Для создания `existing` не передаётся,
 * для PATCH — передаётся, чтобы незаполненные поля сохранить.
 * Ошибки ввода — `ValidationError` (400), не исключения БД.
 */
export function buildSupplierRouteWriteValues(
  input: SupplierRouteDraftInput,
  existing?: SupplierRouteRow,
): SupplierRouteWriteValues {
  const baseFilters = existing === undefined ? EMPTY_ROUTE_FILTERS : parseSupplierRouteFilters(existing.filters);
  const filters = normalizeFilters(baseFilters, input.filters);
  if (input.warehouseIds !== undefined) assertListLimit(input.warehouseIds, 'warehouseIds');

  const baseDelivery =
    existing === undefined
      ? { mode: 'supplier' as const, minHours: null, maxHours: null, text: '' }
      : parseSupplierRouteDelivery({
          mode: existing.deliveryMode,
          minHours: existing.deliveryMinHours,
          maxHours: existing.deliveryMaxHours,
          text: existing.deliveryText,
        });
  const delivery = resolveDelivery(baseDelivery, input.delivery);

  const name = (input.name ?? existing?.name ?? '').trim();
  if (name.length === 0) throw new ValidationError('Укажите название маршрута');
  if (name.length > MAX_ROUTE_NAME) throw new ValidationError('Название маршрута длиннее 200 символов');

  const code = input.code === undefined ? existing?.code ?? null : input.code === null ? null : input.code.trim();
  if (code !== null && !/^[A-Za-z0-9_-]{1,64}$/.test(code)) {
    throw new ValidationError('Код: от 1 до 64 букв, цифр, «-» или «_»');
  }

  const color = input.color === undefined ? existing?.color ?? null : input.color?.toLowerCase() ?? null;
  if (color !== null && !/^#[0-9a-f]{6}$/.test(color)) {
    throw new ValidationError('Цвет задаётся в формате #rrggbb или отсутствует');
  }

  // Legacy-сроки: если клиент не передал дни, для нового маршрута они выводятся
  // из часов режима (иначе NOT NULL). Для PATCH сохраняются прежние.
  let deliveryDaysMin = input.deliveryDaysMin ?? existing?.deliveryDaysMin;
  let deliveryDaysMax = input.deliveryDaysMax ?? existing?.deliveryDaysMax;
  if (deliveryDaysMin === undefined || deliveryDaysMax === undefined) {
    const derivedMin = ceilDays(delivery.minHours) ?? 0;
    const derivedMax = ceilDays(delivery.maxHours) ?? derivedMin;
    deliveryDaysMin = deliveryDaysMin ?? derivedMin;
    deliveryDaysMax = deliveryDaysMax ?? derivedMax;
  }
  if (deliveryDaysMin > deliveryDaysMax) {
    throw new ValidationError('Срок «от» не может быть больше срока «до»');
  }

  const enabled =
    input.enabled ??
    input.active ??
    (existing === undefined ? true : existing.enabled && existing.active);
  const priority = input.priority ?? existing?.priority ?? 0;
  const warehouseIds = input.warehouseIds === undefined
    ? [...(existing?.warehouseIds ?? [])]
    : [...new Set(input.warehouseIds.map((item) => item.trim()).filter((item) => item.length > 0))];

  return {
    code,
    name,
    enabled,
    active: enabled,
    priority,
    warehouseIds,
    filters: toStoredFilters(filters),
    color,
    deliveryMode: delivery.mode,
    deliveryMinHours: delivery.minHours,
    deliveryMaxHours: delivery.maxHours,
    deliveryText: delivery.text,
    deliveryDaysMin,
    deliveryDaysMax,
    cutoffTime: input.cutoffTime === undefined ? existing?.cutoffTime ?? null : input.cutoffTime,
    archivedAt: existing?.archivedAt ?? null,
    version: existing === undefined ? 1 : existing.version + 1,
  };
}

/** Значения существующей строки — для копирования/импорта без потери полей. */
export function supplierRouteValuesFromRow(row: SupplierRouteRow): SupplierRouteWriteValues {
  return {
    code: row.code ?? null,
    name: row.name,
    enabled: row.enabled && row.active,
    active: row.active && row.enabled,
    priority: row.priority,
    warehouseIds: [...row.warehouseIds],
    filters: toStoredFilters(parseSupplierRouteFilters(row.filters)),
    color: row.color ?? null,
    deliveryMode: parseSupplierRouteDelivery({
      mode: row.deliveryMode,
      minHours: row.deliveryMinHours,
      maxHours: row.deliveryMaxHours,
      text: row.deliveryText,
    }).mode,
    deliveryMinHours: row.deliveryMinHours,
    deliveryMaxHours: row.deliveryMaxHours,
    deliveryText: row.deliveryText,
    deliveryDaysMin: row.deliveryDaysMin,
    deliveryDaysMax: row.deliveryDaysMax,
    cutoffTime: row.cutoffTime,
    archivedAt: null,
    version: 1,
  };
}
