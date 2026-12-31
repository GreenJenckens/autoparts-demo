import { and, asc, desc, eq } from 'drizzle-orm';
import type {
  Database,
  PriceProfile,
  RoundingMode,
  SupplierConnection,
  SupplierRoute,
} from '@autopartsdemo/db';
import { priceProfileHistory, priceProfiles, supplierConnections } from '@autopartsdemo/db';

import { isUniqueViolation } from '../lib/db.js';
import {
  parseSupplierRouteDelivery,
  parseSupplierRouteFilters,
  type SupplierRouteDeliveryMode,
  type SupplierRouteFilters,
} from './supplier-routes.js';

/**
 * Наценка розницы по умолчанию: 14% к закупке (решение владельца 2026-12-18,
 * единая наценка для CRM и публичного сайта).
 */
export const DEFAULT_RETAIL_MARKUP_BP = 1_400;

/** Округление по умолчанию: без коммерческого округления, half-up до копейки. */
export const DEFAULT_ROUNDING: RoundingMode = 'none';

/** Профиль по умолчанию, если компания ещё не создала свой. */
export const DEFAULT_PROFILE = {
  name: 'Базовая',
  markupBp: DEFAULT_RETAIL_MARKUP_BP,
  fixedKopecks: 0,
  rounding: DEFAULT_ROUNDING,
  isDefault: true,
} as const;

export interface PriceProfileDto {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly markupBp: number;
  readonly fixedKopecks: number;
  readonly rounding: RoundingMode;
  readonly active: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SupplierRouteDeliveryDto {
  readonly mode: SupplierRouteDeliveryMode;
  readonly minHours: number | null;
  readonly maxHours: number | null;
  readonly text: string;
}

export interface SupplierRouteDto {
  readonly id: string;
  readonly supplierId: string;
  /** Код правила (латиница/цифры/«-»/«_»), может отсутствовать. */
  readonly code: string | null;
  readonly name: string;
  readonly enabled: boolean;
  readonly priority: number;
  readonly warehouseIds: readonly string[];
  readonly filters: SupplierRouteFilters;
  readonly color: string | null;
  readonly delivery: SupplierRouteDeliveryDto;
  readonly archivedAt: string | null;
  readonly version: number;
  // Legacy-поля контракта среза 2: сохранены для обратной совместимости.
  readonly deliveryDaysMin: number;
  readonly deliveryDaysMax: number;
  readonly cutoffTime: string | null;
  readonly active: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SupplierItemDto {
  readonly id: string;
  readonly title: string;
  readonly status: 'ready' | 'blocked_external' | 'error';
  readonly enabled: boolean;
  readonly settings: Record<string, unknown>;
  /** Есть ли сохранённый зашифрованный секрет (значение наружу не отдаётся). */
  readonly secretConfigured: boolean;
}

export interface PriceProfileSnapshot {
  readonly name: string;
  readonly markupBp: number;
  readonly fixedKopecks: number;
  readonly rounding: RoundingMode;
  readonly isDefault: boolean;
  readonly active: boolean;
  readonly version: number;
}

export function toPriceProfileDto(row: PriceProfile): PriceProfileDto {
  return {
    id: row.id,
    name: row.name,
    isDefault: row.isDefault,
    markupBp: row.markupBp,
    fixedKopecks: row.fixedKopecks,
    rounding: row.rounding as RoundingMode,
    active: row.active,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function profileSnapshot(row: PriceProfile): PriceProfileSnapshot {
  return {
    name: row.name,
    markupBp: row.markupBp,
    fixedKopecks: row.fixedKopecks,
    rounding: row.rounding as RoundingMode,
    isDefault: row.isDefault,
    active: row.active,
    version: row.version,
  };
}

export function toSupplierRouteDto(row: SupplierRoute): SupplierRouteDto {
  return {
    id: row.id,
    supplierId: row.supplierId,
    code: row.code ?? null,
    name: row.name,
    enabled: row.enabled && row.active,
    priority: row.priority,
    warehouseIds: Array.isArray(row.warehouseIds) ? row.warehouseIds : [],
    filters: parseSupplierRouteFilters(row.filters),
    color: row.color ?? null,
    delivery: parseSupplierRouteDelivery({
      mode: row.deliveryMode,
      minHours: row.deliveryMinHours,
      maxHours: row.deliveryMaxHours,
      text: row.deliveryText,
    }),
    archivedAt: row.archivedAt?.toISOString() ?? null,
    version: row.version,
    deliveryDaysMin: row.deliveryDaysMin,
    deliveryDaysMax: row.deliveryDaysMax,
    cutoffTime: row.cutoffTime,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Возвращает профиль по умолчанию компании, создавая его при необходимости
 * (идемпотентно; гонку закрывает partial unique index по (company_id) WHERE is_default).
 */
export async function ensureDefaultProfile(db: Database, companyId: string): Promise<PriceProfile> {
  const existing = await db
    .select()
    .from(priceProfiles)
    .where(and(eq(priceProfiles.companyId, companyId), eq(priceProfiles.isDefault, true)))
    .limit(1);

  const current = existing[0];

  if (current !== undefined) {
    return current;
  }

  try {
    const rows = await db
      .insert(priceProfiles)
      .values({
        companyId,
        name: DEFAULT_PROFILE.name,
        markupBp: DEFAULT_PROFILE.markupBp,
        fixedKopecks: DEFAULT_PROFILE.fixedKopecks,
        rounding: DEFAULT_PROFILE.rounding,
        isDefault: true,
      })
      .returning();
    const created = rows[0];

    if (created === undefined) {
      throw new Error('Не удалось создать ценовой профиль по умолчанию');
    }

    return created;
  } catch (error) {
    if (isUniqueViolation(error)) {
      const retry = await db
        .select()
        .from(priceProfiles)
        .where(and(eq(priceProfiles.companyId, companyId), eq(priceProfiles.isDefault, true)))
        .limit(1);

      const winner = retry[0];

      if (winner !== undefined) {
        return winner;
      }
    }

    throw error;
  }
}

/** Профиль из запроса или default компании; null — если явный id не найден. */
export async function resolveProfile(
  db: Database,
  companyId: string,
  profileId?: string,
): Promise<PriceProfile | null> {
  if (profileId === undefined) {
    return ensureDefaultProfile(db, companyId);
  }

  const rows = await db
    .select()
    .from(priceProfiles)
    .where(and(eq(priceProfiles.id, profileId), eq(priceProfiles.companyId, companyId), eq(priceProfiles.active, true)))
    .limit(1);

  return rows[0] ?? null;
}

export async function recordProfileChange(
  db: Database,
  input: {
    readonly companyId: string;
    readonly profileId: string;
    readonly actorUserId: string | null;
    readonly before: PriceProfileSnapshot | null;
    readonly after: PriceProfileSnapshot | null;
  },
): Promise<void> {
  await db.insert(priceProfileHistory).values({
    companyId: input.companyId,
    profileId: input.profileId,
    actorUserId: input.actorUserId,
    before: input.before,
    after: input.after,
  });
}export async function listSupplierConnections(
  db: Database,
  companyId: string,
): Promise<Map<string, SupplierConnection>> {
  const rows = await db
    .select()
    .from(supplierConnections)
    .where(eq(supplierConnections.companyId, companyId))
    .orderBy(asc(supplierConnections.supplierId));

  return new Map(rows.map((row) => [row.supplierId, row]));
}

export async function upsertSupplierConnection(
  db: Database,
  input: {
    readonly companyId: string;
    readonly supplierId: string;
    readonly enabled?: boolean;
    readonly settings?: Record<string, unknown>;
  },
): Promise<SupplierConnection> {
  const existingRows = await db
    .select()
    .from(supplierConnections)
    .where(
      and(
        eq(supplierConnections.companyId, input.companyId),
        eq(supplierConnections.supplierId, input.supplierId),
      ),
    )
    .limit(1);

  const existing = existingRows[0];

  if (existing !== undefined) {
    const updated = await db
      .update(supplierConnections)
      .set({
        enabled: input.enabled ?? existing.enabled,
        settings: input.settings ?? existing.settings,
        updatedAt: new Date(),
      })
      .where(eq(supplierConnections.id, existing.id))
      .returning();

    const row = updated[0];

    if (row === undefined) {
      throw new Error('Не удалось обновить подключение поставщика');
    }

    return row;
  }

  try {
    const created = await db
      .insert(supplierConnections)
      .values({
        companyId: input.companyId,
        supplierId: input.supplierId,
        enabled: input.enabled ?? true,
        settings: input.settings ?? {},
      })
      .returning();

    const row = created[0];

    if (row === undefined) {
      throw new Error('Не удалось создать подключение поставщика');
    }

    return row;
  } catch (error) {
    if (isUniqueViolation(error)) {
      // Параллельный upsert: применяем патч к появившейся записи.
      return upsertSupplierConnection(db, input);
    }

    throw error;
  }
}

/** Профили компании: default первым, активные раньше архивированных. */
export async function listPriceProfiles(db: Database, companyId: string): Promise<PriceProfile[]> {
  return db
    .select()
    .from(priceProfiles)
    .where(eq(priceProfiles.companyId, companyId))
    .orderBy(
      desc(priceProfiles.isDefault),
      desc(priceProfiles.active),
      asc(priceProfiles.createdAt),
    );
}
