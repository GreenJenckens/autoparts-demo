import { randomBytes } from 'node:crypto';

import { AppError, ConflictError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type {
  AvitoExportProfile,
  AvitoGeneration,
  Database,
  PriceImportVersion,
  PriceProfile,
} from '@autopartsdemo/db';
import {
  avitoAdIds,
  avitoExportProfiles,
  avitoFeedTokens,
  avitoGenerations,
  avitoPhotoSnapshots,
  avitoProfileSources,
  priceImportedOffers,
  priceImportVersions,
  priceProfiles,
  supplierPriceSources,
} from '@autopartsdemo/db';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../../lib/db.js';
import { writeAudit } from '../audit.js';
import { calculateRetail } from '../price.js';
import { resolveCachedAvitoPhotoForPair, sourceDomainOf } from '../avito-photos/index.js';
import {
  AVITO_AUDIT,
  assertPriceProfileVersion,
  buildAdsXml,
  buildDiff,
  buildProductKey,
  buildStockXml,
  computeGuards,
  deduplicateOffers,
  definitionHash,
  filterOffers,
  formatRubles,
  generationRequestHash,
  mapBodySparePartType,
  mapEngineSparePartType,
  mapSparePartType,
  mapTransmissionSparePartType,
  normalizeAvitoDefinition,
  parseDefinitionJson,
  previewItem,
  profileDraftHash,
  normalizeAvitoBrand,
  renderTemplate,
  sanitizeOem,
  type AvitoDefinition,
  type CandidateOffer,
  type GenerationGuard,
  type GenerationManifestItem,
  type SourceSnapshot,
  buildAvitoCompatibility,
  buildAvitoDelivery,
  buildAvitoTitle,
  normalizeAvitoProductName,
  classifyAvitoOil,
  parseAvitoBatterySpecs,
} from './domain.js';
import {
  createFeedToken,
  publicFeedUrl,
  readAvitoFeedConfig,
  readPublicOriginOnly,
  sha256Token,
} from './feed-token.js';
import { lookupPhotoMetadataBulk, type PhotoBulkLookup } from '../photo-library/client.js';
import type { PhotoLibraryTransport } from '../photo-library/transport.js';
import { normalizePhotoIdentity, selectLibraryPhotos } from './photos.js';
import {
  avitoStorageReady,
  readAvitoXml,
  writeAvitoGenerationFiles,
} from './storage.js';

export interface AvitoProfileDto {
  readonly id: string;
  readonly name: string;
  readonly format: 'ads' | 'stock';
  readonly baseProfileId: string | null;
  readonly definition: Record<string, unknown>;
  readonly version: number;
  readonly activeGenerationId: string | null;
  readonly enabled: boolean;
  readonly sourceIds: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AvitoGenerationDto {
  readonly id: string;
  readonly profileId: string;
  readonly profileVersion: number;
  readonly format: string;
  readonly requestId: string;
  readonly status: string;
  readonly xmlSha256: string | null;
  readonly xmlSizeBytes: number | null;
  readonly guards: readonly GenerationGuard[];
  readonly report: Record<string, unknown> | null;
  readonly preview: readonly unknown[] | null;
  readonly failureMessage: string | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly activatedAt: string | null;
}

type Row = AvitoExportProfile;

function toProfileDto(row: Row, sourceIds: readonly string[]): AvitoProfileDto {
  return {
    id: row.id,
    name: row.name,
    format: row.format as 'ads' | 'stock',
    baseProfileId: row.baseProfileId,
    definition: row.definition,
    version: row.version,
    activeGenerationId: row.activeGenerationId,
    enabled: row.enabled,
    sourceIds,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toGenerationDto(row: AvitoGeneration): AvitoGenerationDto {
  return {
    id: row.id,
    profileId: row.profileId,
    profileVersion: row.profileVersion,
    format: row.format,
    requestId: row.requestId,
    status: row.status,
    xmlSha256: row.xmlSha256,
    xmlSizeBytes: row.xmlSizeBytes,
    guards: (row.guards ?? []) as GenerationGuard[],
    report: (row.report ?? null) as Record<string, unknown> | null,
    preview: (row.preview ?? null) as readonly unknown[] | null,
    failureMessage: row.failureMessage,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt === null ? null : row.completedAt.toISOString(),
    activatedAt: row.activatedAt === null ? null : row.activatedAt.toISOString(),
  };
}

async function loadProfileRow(
  db: Database,
  companyId: string,
  profileId: string,
): Promise<Row> {
  const rows = await db
    .select()
    .from(avitoExportProfiles)
    .where(and(eq(avitoExportProfiles.id, profileId), eq(avitoExportProfiles.companyId, companyId)))
    .limit(1);

  if (rows[0] === undefined) throw new NotFoundError('Профиль выгрузки Авито не найден');

  return rows[0];
}

async function loadSourceIds(
  db: Database,
  profileId: string,
): Promise<string[]> {
  const rows = await db
    .select({ sourceId: avitoProfileSources.sourceId })
    .from(avitoProfileSources)
    .where(eq(avitoProfileSources.profileId, profileId))
    .orderBy(asc(avitoProfileSources.createdAt));

  return rows.map((row) => row.sourceId);
}

async function loadDefinition(row: Row): Promise<AvitoDefinition> {
  return parseDefinitionJson(row.definition);
}

async function assertDefinitionPriceProfile(
  db: Database,
  companyId: string,
  definition: AvitoDefinition,
): Promise<PriceProfile> {
  const rows = await db
    .select()
    .from(priceProfiles)
    .where(and(eq(priceProfiles.id, definition.priceProfileId), eq(priceProfiles.companyId, companyId)))
    .limit(1);
  const profile = rows[0];

  if (profile === undefined) throw new ValidationError('Ценовой профиль не найден');
  assertPriceProfileVersion(profile, definition.priceProfileVersion);

  return profile;
}

async function assertSourcesBelongCompany(
  db: Database,
  companyId: string,
  definition: AvitoDefinition,
): Promise<void> {
  const ids = definition.sources.map((source) => source.sourceId);

  if (ids.length === 0) return;

  const rows = await db
    .select({ id: supplierPriceSources.id })
    .from(supplierPriceSources)
    .where(
      and(eq(supplierPriceSources.companyId, companyId), inArray(supplierPriceSources.id, ids)),
    );

  if (rows.length !== ids.length) {
    throw new ValidationError('Один или несколько источников прайсов не найдены');
  }
}

export interface CapabilitiesDto {
  readonly storage: { readonly ready: boolean; readonly reason: string | null };
  readonly scheduler: { readonly ready: false; readonly reason: string };
  readonly publicFeed: {
    readonly ready: boolean;
    readonly reason: string | null;
    readonly allowInsecureOrigin: boolean;
  };
  readonly contract: { readonly verified: false; readonly reason: string };
  readonly photoLibrary: {
    readonly implemented: true;
    readonly ready: boolean;
    readonly reason: string | null;
  };
  readonly maxRows: number;
}

const CONTRACT_REASON = 'Официальный контракт Авито не подтверждён; XML — черновик';
/** Ограничение одной синхронной генерации: больше не влезает в HTTP/фото-таймауты. */
export const DEFAULT_AVITO_MAX_ROWS = 60_000;

/** Домены, чьи фото нельзя публиковать без ручной очистки (чужие магазины/сервисы). */
export const DEFAULT_AVITO_BLOCKED_PHOTO_DOMAINS = ['imgcdn.abcp.ru', 'photos.autorus.ru'] as const;
/** Жёсткий верхний предел env AVITO_MAX_ROWS (даже если env больше). */
export const ABSOLUTE_AVITO_MAX_ROWS = 100_000;
/** Backward-compatible константа; актуальное значение читайте resolveAvitoMaxRows(). */
export const AVITO_MAX_ROWS = DEFAULT_AVITO_MAX_ROWS;

/** env AVITO_MAX_ROWS: 1..100000, иначе default 60000. */
export function resolveAvitoMaxRows(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['AVITO_MAX_ROWS']?.trim() ?? '';
  if (!/^\d{1,6}$/u.test(raw)) return DEFAULT_AVITO_MAX_ROWS;
  const value = Number.parseInt(raw, 10);

  return value >= 1 && value <= ABSOLUTE_AVITO_MAX_ROWS ? value : DEFAULT_AVITO_MAX_ROWS;
}

export function avitoCapabilities(photoLibrary: {
  readonly ready: boolean;
  readonly reason: string | null;
} = { ready: false, reason: 'Фото-сервер не подключён' }): CapabilitiesDto {
  const feed = readAvitoFeedConfig();
  const storage = avitoStorageReady();

  return {
    storage,
    scheduler: { ready: false, reason: '10G2 не реализован' },
    publicFeed: {
      ready: feed.ready,
      reason: feed.reason,
      allowInsecureOrigin: feed.allowInsecureOrigin,
    },
    contract: { verified: false, reason: CONTRACT_REASON },
    photoLibrary: { implemented: true, ready: photoLibrary.ready, reason: photoLibrary.reason },
    maxRows: resolveAvitoMaxRows(),
  };
}

function maxXmlBytes(): number {
  const configured = process.env['AVITO_MAX_XML_BYTES'];
  const parsed = configured === undefined ? Number.NaN : Number(configured);

  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 50 * 1024 * 1024;
}

// ─────────────────────────────────────────────────────────────────────────────
// Профили
// ─────────────────────────────────────────────────────────────────────────────

export async function listAvitoProfiles(
  db: Database,
  companyId: string,
): Promise<readonly AvitoProfileDto[]> {
  const rows = await db
    .select()
    .from(avitoExportProfiles)
    .where(eq(avitoExportProfiles.companyId, companyId))
    .orderBy(desc(avitoExportProfiles.createdAt));
  const result: AvitoProfileDto[] = [];

  for (const row of rows) {
    result.push(toProfileDto(row, await loadSourceIds(db, row.id)));
  }

  return result;
}

export async function getAvitoProfile(
  db: Database,
  companyId: string,
  profileId: string,
): Promise<AvitoProfileDto> {
  const row = await loadProfileRow(db, companyId, profileId);

  return toProfileDto(row, await loadSourceIds(db, row.id));
}

export interface CreateProfileInput {
  readonly requestId: string;
  readonly name: string;
  readonly format: 'ads' | 'stock';
  readonly baseProfileId?: string | null;
  readonly definition: unknown;
}

export async function createAvitoProfile(
  db: Database,
  params: { readonly companyId: string; readonly userId: string; readonly input: CreateProfileInput },
): Promise<{ profile: AvitoProfileDto; created: boolean }> {
  const name = params.input.name.trim();

  if (name.length === 0 || name.length > 200) {
    throw new ValidationError('Название профиля: 1–200 символов');
  }

  const definition = normalizeAvitoDefinition(params.input.definition);
  const baseProfileId = params.input.format === 'stock' ? (params.input.baseProfileId ?? null) : null;

  if (params.input.format === 'stock' && baseProfileId === null) {
    throw new ValidationError('Для stock-профиля нужен базовый ads-профиль');
  }
  if (params.input.format === 'ads' && params.input.baseProfileId !== undefined && params.input.baseProfileId !== null) {
    throw new ValidationError('baseProfileId допустим только для stock');
  }

  await assertSourcesBelongCompany(db, params.companyId, definition);
  await assertDefinitionPriceProfile(db, params.companyId, definition);

  if (baseProfileId !== null) {
    const base = await loadProfileRow(db, params.companyId, baseProfileId);
    if (base.format !== 'ads') throw new ValidationError('Базовый профиль должен быть ads');
  }

  const draftHash = profileDraftHash({ name, format: params.input.format, baseProfileId, definition });
  const existingRows = await db
    .select()
    .from(avitoExportProfiles)
    .where(
      and(
        eq(avitoExportProfiles.companyId, params.companyId),
        eq(avitoExportProfiles.createRequestId, params.input.requestId),
      ),
    )
    .limit(1);
  const existing = existingRows[0];

  if (existing !== undefined) {
    if (existing.createRequestHash !== draftHash) {
      throw new ConflictError('requestId уже использован для другого черновика профиля');
    }

    return { profile: toProfileDto(existing, await loadSourceIds(db, existing.id)), created: false };
  }

  try {
    const profile = await db.transaction(async (tx) => {
      const rows = await tx
        .insert(avitoExportProfiles)
        .values({
          companyId: params.companyId,
          name,
          format: params.input.format,
          baseProfileId,
          definition: definition as unknown as Record<string, unknown>,
          createRequestId: params.input.requestId,
          createRequestHash: draftHash,
          createdBy: params.userId,
          updatedAt: new Date(),
        })
        .returning();
      const inserted = rows[0];

      if (inserted === undefined) throw new Error('Не удалось создать профиль Авито');

      await tx.insert(avitoProfileSources).values(
        definition.sources.map((source) => ({
          companyId: params.companyId,
          profileId: inserted.id,
          sourceId: source.sourceId,
          warehouseIds: [...source.warehouseIds],
        })),
      );

      return inserted;
    });

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: AVITO_AUDIT.profileCreated,
      entity: 'avito_export_profile',
      entityId: profile.id,
      metadata: { format: profile.format, sources: definition.sources.length },
    });

    return { profile: toProfileDto(profile, await loadSourceIds(db, profile.id)), created: true };
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('Профиль с таким названием уже существует');
    }
    throw error;
  }
}

export interface UpdateProfileInput {
  readonly version: number;
  readonly name?: string;
  readonly format?: 'ads' | 'stock';
  readonly baseProfileId?: string | null;
  readonly definition?: unknown;
}

export async function updateAvitoProfile(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly profileId: string;
    readonly input: UpdateProfileInput;
  },
): Promise<AvitoProfileDto> {
  const profile = await loadProfileRow(db, params.companyId, params.profileId);

  if (params.input.version !== profile.version) {
    throw new AppError(
      'VERSION_CONFLICT',
      `Профиль изменился: ожидается версия ${profile.version}, передана ${params.input.version}`,
      409,
    );
  }

  if (params.input.format !== undefined && params.input.format !== profile.format) {
    throw new AppError('FORMAT_IMMUTABLE', 'Формат профиля нельзя изменить после создания', 409);
  }

  if (
    profile.format === 'stock' &&
    params.input.baseProfileId !== undefined &&
    params.input.baseProfileId !== profile.baseProfileId
  ) {
    throw new AppError('FORMAT_IMMUTABLE', 'Базовый профиль нельзя изменить после создания', 409);
  }

  const name = (params.input.name ?? profile.name).trim();

  if (name.length === 0 || name.length > 200) throw new ValidationError('Название профиля: 1–200 символов');

  const definition =
    params.input.definition === undefined ? await loadDefinition(profile) : normalizeAvitoDefinition(params.input.definition);

  await assertSourcesBelongCompany(db, params.companyId, definition);
  await assertDefinitionPriceProfile(db, params.companyId, definition);

  try {
    const updated = await db.transaction(async (tx) => {
      const rows = await tx
        .update(avitoExportProfiles)
        .set({
          name,
          definition: definition as unknown as Record<string, unknown>,
          version: profile.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(avitoExportProfiles.id, profile.id))
        .returning();
      const row = rows[0];

      if (row === undefined) throw new NotFoundError('Профиль выгрузки Авито не найден');

      await tx.delete(avitoProfileSources).where(eq(avitoProfileSources.profileId, profile.id));
      await tx.insert(avitoProfileSources).values(
        definition.sources.map((source) => ({
          companyId: params.companyId,
          profileId: profile.id,
          sourceId: source.sourceId,
          warehouseIds: [...source.warehouseIds],
        })),
      );

      return row;
    });

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: AVITO_AUDIT.profileUpdated,
      entity: 'avito_export_profile',
      entityId: profile.id,
      metadata: { version: updated.version, sources: definition.sources.length },
    });

    return toProfileDto(updated, await loadSourceIds(db, updated.id));
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError('Профиль с таким названием уже существует');
    throw error;
  }
}

export async function setAvitoProfileEnabled(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly profileId: string;
    readonly version: number;
    readonly enabled: boolean;
  },
): Promise<AvitoProfileDto> {
  const profile = await loadProfileRow(db, params.companyId, params.profileId);

  if (params.version !== profile.version) {
    throw new AppError('VERSION_CONFLICT', 'Профиль изменился: обновите страницу', 409);
  }

  const rows = await db
    .update(avitoExportProfiles)
    .set({ enabled: params.enabled, version: profile.version + 1, updatedAt: new Date() })
    .where(eq(avitoExportProfiles.id, profile.id))
    .returning();
  const updated = rows[0];

  if (updated === undefined) throw new NotFoundError('Профиль не найден');

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: AVITO_AUDIT.profileEnabledChanged,
    entity: 'avito_export_profile',
    entityId: profile.id,
    metadata: { enabled: params.enabled, version: updated.version },
  });

  return toProfileDto(updated, await loadSourceIds(db, updated.id));
}

export async function copyAvitoProfile(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly profileId: string;
    readonly requestId: string;
    readonly name: string;
  },
): Promise<{ profile: AvitoProfileDto; created: boolean }> {
  const source = await loadProfileRow(db, params.companyId, params.profileId);
  const definition = await loadDefinition(source);
  const name = params.name.trim();

  if (name.length === 0 || name.length > 200) throw new ValidationError('Имя копии: 1–200 символов');

  const existingRows = await db
    .select()
    .from(avitoExportProfiles)
    .where(
      and(
        eq(avitoExportProfiles.companyId, params.companyId),
        eq(avitoExportProfiles.createRequestId, params.requestId),
      ),
    )
    .limit(1);
  const existing = existingRows[0];
  const draftHash = profileDraftHash({ name, format: source.format, baseProfileId: source.baseProfileId, definition });

  if (existing !== undefined) {
    if (existing.createRequestHash !== draftHash) {
      throw new ConflictError('requestId уже использован для другой копии профиля');
    }

    return { profile: toProfileDto(existing, await loadSourceIds(db, existing.id)), created: false };
  }

  try {
    const copy = await db.transaction(async (tx) => {
      const rows = await tx
        .insert(avitoExportProfiles)
        .values({
          companyId: params.companyId,
          name,
          format: source.format,
          baseProfileId: source.baseProfileId,
          definition: definition as unknown as Record<string, unknown>,
          createRequestId: params.requestId,
          createRequestHash: draftHash,
          createdBy: params.userId,
          updatedAt: new Date(),
        })
        .returning();
      const inserted = rows[0];

      if (inserted === undefined) throw new Error('Не удалось скопировать профиль');

      await tx.insert(avitoProfileSources).values(
        definition.sources.map((item) => ({
          companyId: params.companyId,
          profileId: inserted.id,
          sourceId: item.sourceId,
          warehouseIds: [...item.warehouseIds],
        })),
      );

      return inserted;
    });

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: AVITO_AUDIT.profileCopied,
      entity: 'avito_export_profile',
      entityId: copy.id,
      metadata: { sourceProfileId: source.id, format: copy.format },
    });

    return { profile: toProfileDto(copy, await loadSourceIds(db, copy.id)), created: true };
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError('Профиль с таким названием уже существует');
    throw error;
  }
}

export async function deleteAvitoProfile(
  db: Database,
  params: { readonly companyId: string; readonly userId: string; readonly profileId: string },
): Promise<void> {
  const profile = await loadProfileRow(db, params.companyId, params.profileId);
  const dependents = await db
    .select({ id: avitoExportProfiles.id })
    .from(avitoExportProfiles)
    .where(
      and(
        eq(avitoExportProfiles.companyId, params.companyId),
        eq(avitoExportProfiles.baseProfileId, profile.id),
      ),
    )
    .limit(1);

  if (dependents.length > 0) {
    throw new AppError('PROFILE_IN_USE', 'Профиль используется как базовый для stock-профиля', 409);
  }

  await db.delete(avitoExportProfiles).where(eq(avitoExportProfiles.id, profile.id));
  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: AVITO_AUDIT.profileDeleted,
    entity: 'avito_export_profile',
    entityId: profile.id,
    metadata: { format: profile.format },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Генерации
// ─────────────────────────────────────────────────────────────────────────────

interface LoadedSources {
  readonly snapshots: readonly SourceSnapshot[];
  readonly sourceNotReady: boolean;
  readonly staleSourceIds: ReadonlySet<string>;
  readonly sourceStale: boolean;
}

async function loadSourceSnapshots(
  db: Database,
  definition: AvitoDefinition,
  now: Date,
): Promise<LoadedSources> {
  const snapshots: SourceSnapshot[] = [];
  let sourceNotReady = false;
  const staleSourceIds = new Set<string>();
  const maxAge = definition.filters.maxSourceAgeHours;
  let sourceStale = false;

  for (const selection of definition.sources) {
    const rows = await db
      .select()
      .from(supplierPriceSources)
      .where(eq(supplierPriceSources.id, selection.sourceId))
      .limit(1);
    const source = rows[0];

    if (source === undefined || source.activeVersionId === null) {
      sourceNotReady = true;
      continue;
    }

    const versionRows = await db
      .select()
      .from(priceImportVersions)
      .where(
        and(
          eq(priceImportVersions.id, source.activeVersionId),
          eq(priceImportVersions.companyId, source.companyId),
        ),
      )
      .limit(1);
    const version = versionRows[0];

    if (version === undefined || version.status !== 'active') {
      sourceNotReady = true;
      continue;
    }

    if (maxAge !== null && maxAge !== undefined) {
      const ageHours = (now.getTime() - version.createdAt.getTime()) / 3_600_000;
      if (ageHours > maxAge) {
        staleSourceIds.add(source.id);
        sourceStale = true;
      }
    }

    snapshots.push({
      sourceId: source.id,
      versionId: version.id,
      versionCreatedAt: version.createdAt,
      version,
    });
  }

  return { snapshots, sourceNotReady, staleSourceIds, sourceStale };
}


interface OfferRow {
  readonly id: string;
  readonly versionId: string;
  readonly brand: string;
  readonly article: string;
  readonly priceKopecks: number;
  readonly currency: string;
  readonly deliveryDays: number | null;
  readonly quantity: number | null;
  readonly productName: string | null;
}

async function loadOffersForVersions(
  db: Database,
  versionIds: readonly string[],
): Promise<readonly OfferRow[]> {
  if (versionIds.length === 0) return [];
  const rows: OfferRow[] = [];
  const CHUNK = 100;

  for (let index = 0; index < versionIds.length; index += CHUNK) {
    const chunk = versionIds.slice(index, index + CHUNK);
    const batch = await db
      .select({
        id: priceImportedOffers.id,
        versionId: priceImportedOffers.versionId,
        brand: priceImportedOffers.brand,
        article: priceImportedOffers.article,
        priceKopecks: priceImportedOffers.priceKopecks,
        currency: priceImportedOffers.currency,
        deliveryDays: priceImportedOffers.deliveryDays,
        quantity: priceImportedOffers.quantity,
        productName: sql<string | null>`nullif(btrim(${priceImportedOffers.raw}->>'col4'), '')`,
      })
      .from(priceImportedOffers)
      .where(inArray(priceImportedOffers.versionId, chunk))
      .orderBy(asc(priceImportedOffers.article));
    rows.push(...batch);
  }

  return rows;
}

async function allocateAdIds(
  db: Database,
  companyId: string,
  profileId: string,
  productKeys: readonly string[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const CHUNK = 200;

  for (let index = 0; index < productKeys.length; index += CHUNK) {
    const chunk = productKeys.slice(index, index + CHUNK);
    const existing = await db
      .select({ productKey: avitoAdIds.productKey, adId: avitoAdIds.adId })
      .from(avitoAdIds)
      .where(and(eq(avitoAdIds.profileId, profileId), inArray(avitoAdIds.productKey, chunk)));
    for (const row of existing) result.set(row.productKey, row.adId);
  }

  for (const productKey of productKeys) {
    if (result.has(productKey)) continue;

    const adId = randomBytes(12).toString('hex');

    try {
      const rows = await db
        .insert(avitoAdIds)
        .values({ companyId, profileId, productKey, adId })
        .onConflictDoNothing({ target: [avitoAdIds.profileId, avitoAdIds.productKey] })
        .returning({ adId: avitoAdIds.adId });
      const inserted = rows[0];

      if (inserted !== undefined) {
        result.set(productKey, inserted.adId);
        continue;
      }

      const existing = await db
        .select({ adId: avitoAdIds.adId })
        .from(avitoAdIds)
        .where(and(eq(avitoAdIds.profileId, profileId), eq(avitoAdIds.productKey, productKey)))
        .limit(1);

      if (existing[0] !== undefined) result.set(productKey, existing[0].adId);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;

      const existing = await db
        .select({ adId: avitoAdIds.adId })
        .from(avitoAdIds)
        .where(and(eq(avitoAdIds.profileId, profileId), eq(avitoAdIds.productKey, productKey)))
        .limit(1);
      if (existing[0] !== undefined) result.set(productKey, existing[0].adId);
    }
  }

  return result;
}

async function loadPreviousActiveGeneration(
  db: Database,
  profileId: string,
): Promise<{ generation: AvitoGeneration; manifest: readonly GenerationManifestItem[] } | null> {
  const rows = await db
    .select()
    .from(avitoGenerations)
    .where(and(eq(avitoGenerations.profileId, profileId), eq(avitoGenerations.status, 'active')))
    .limit(1);
  const generation = rows[0];

  if (generation === undefined) return null;

  return {
    generation,
    manifest: (generation.manifest ?? []) as GenerationManifestItem[],
  };
}

export interface GenerateInput {
  readonly version: number;
  readonly requestId: string;
  /** Тестовая/частичная генерация: ограничить число объявлений. */
  readonly maxRows?: number;
}

export async function generateAvitoXml(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly profileId: string;
    readonly input: GenerateInput;
    readonly photoTransport?: PhotoLibraryTransport;
  },
): Promise<AvitoGenerationDto> {
  const profile = await loadProfileRow(db, params.companyId, params.profileId);

  if (params.input.version !== profile.version) {
    throw new AppError('VERSION_CONFLICT', 'Профиль изменился: обновите и повторите генерацию', 409);
  }

  const requestHash = generationRequestHash(
    profile.id,
    profile.version,
    params.input.maxRows ?? null,
  );
  const existingRows = await db
    .select()
    .from(avitoGenerations)
    .where(
      and(
        eq(avitoGenerations.profileId, profile.id),
        eq(avitoGenerations.requestId, params.input.requestId),
      ),
    )
    .limit(1);
  const existingGeneration = existingRows[0];

  if (existingGeneration !== undefined) {
    if (existingGeneration.requestHash !== requestHash) {
      throw new ConflictError('requestId уже использован для другой генерации');
    }

    return toGenerationDto(existingGeneration);
  }

  const definition = await loadDefinition(profile);
  const priceProfile = await assertDefinitionPriceProfile(db, params.companyId, definition);
  const now = new Date();
  const sources = await loadSourceSnapshots(db, definition, now);
  const offers = await loadOffersForVersions(
    db,
    sources.snapshots.map((snapshot) => snapshot.versionId),
  );
  const versionMeta = new Map(
    sources.snapshots.map((snapshot) => [snapshot.versionId, snapshot] as const),
  );
  const baseProfile =
    profile.format === 'stock' ? await loadProfileRow(db, params.companyId, profile.baseProfileId ?? '') : null;
  const baseGeneration =
    baseProfile !== null && baseProfile.activeGenerationId !== null
      ? (
          await db
            .select()
            .from(avitoGenerations)
            .where(
              and(
                eq(avitoGenerations.id, baseProfile.activeGenerationId),
                eq(avitoGenerations.status, 'active'),
              ),
            )
            .limit(1)
        )[0] ?? null
      : null;
  const baseManifest = (baseGeneration?.manifest ?? []) as GenerationManifestItem[];
  const previous = await loadPreviousActiveGeneration(db, profile.id);
  const previousManifest = previous?.manifest ?? null;
  const adIdByProduct = new Map<string, string>();
  const candidates: CandidateOffer[] = [];

  for (const offer of offers) {
    const meta = versionMeta.get(offer.versionId);
    if (meta === undefined) continue;
    const retail = calculateRetail({
      purchasePriceKopecks: offer.priceKopecks,
      markupBp: priceProfile.markupBp,
      fixedKopecks: priceProfile.fixedKopecks,
      rounding: priceProfile.rounding as 'none' | 'up_1' | 'up_10' | 'up_100',
    });
    const productKey = buildProductKey({
      brand: offer.brand,
      article: offer.article,
      condition: definition.content.condition,
      variant: '',
    });

    candidates.push({
      offerId: offer.id,
      sourceId: meta.sourceId,
      versionId: offer.versionId,
      sourceVersionCreatedAt: meta.versionCreatedAt,
      brand: offer.brand,
      article: offer.article,
      purchasePriceKopecks: offer.priceKopecks,
      currency: offer.currency,
      quantity: offer.quantity,
      deliveryDays: offer.deliveryDays,
      retailPriceKopecks: retail.retailPriceKopecks,
      priceKopecks: retail.retailPriceKopecks,
      productKey,
      productName: offer.productName,
    });
  }

  const filtered = filterOffers({
    definition,
    offers: candidates,
    now,
    staleSourceIds: sources.staleSourceIds,
  });
  const dedup = deduplicateOffers(filtered.candidates, definition.dedup.mode);
  const configuredMaxRows = resolveAvitoMaxRows();
  const requestedMaxRows = params.input.maxRows;
  const maxRows = Math.min(requestedMaxRows ?? configuredMaxRows, configuredMaxRows);
  // Для тестовой генерации просматриваем окно кандидатов, чтобы после отбраковки
  // по фото всё равно набрать maxRows объявлений.
  const selectionLimit =
    requestedMaxRows === undefined
      ? configuredMaxRows
      : Math.min(configuredMaxRows, Math.max(5_000, maxRows * 500));
  const winners = dedup.winners.slice(0, selectionLimit);
  const truncated = Math.max(0, dedup.winners.length - maxRows);
  const productKeys = winners.map((winner) => winner.productKey);

  adIdByProduct.clear();
  for (const [key, value] of await allocateAdIds(db, params.companyId, profile.id, productKeys)) {
    adIdByProduct.set(key, value);
  }

  const issues: { rowId: string; code: string; message: string }[] = [];
  if (truncated > 0) {
    issues.push({
      rowId: '',
      code: 'max_rows_reached',
      message: `В одну генерацию попадает не более ${maxRows} строк; ещё ${truncated} отложено`,
    });
  }
  type RowImage = {
    sha256: string;
    photoId: string;
    mime: string;
    size: number;
    brand: string;
    article: string;
    url: string;
  };
  const rows: {
    adId: string;
    productKey: string;
    priceKopecks: number;
    title: string;
    description: string;
    brand: string;
    article: string;
    availability: string;
    productName: string | null;
    images: RowImage[];
  }[] = [];

  for (const winner of winners) {
    const adId = adIdByProduct.get(winner.productKey);

    if (adId === undefined) {
      issues.push({ rowId: winner.offerId, code: 'ad_id_missing', message: 'Не удалось выделить adId' });
      continue;
    }

    const normalizedBrand = normalizeAvitoBrand(winner.brand);
    const normalizedProductName = normalizeAvitoProductName(winner.productName);
    const renderedTitle = renderTemplate(definition.content.titleTemplate, {
      article: winner.article,
      brand: normalizedBrand,
      priceKopecks: winner.priceKopecks,
      condition: definition.content.condition,
      availability: definition.content.availability,
      productName: normalizedProductName.length > 0 ? normalizedProductName : 'Запчасть',
    });
    const title = buildAvitoTitle(normalizedProductName, normalizedBrand, winner.article, renderedTitle);
    const renderedDescription = renderTemplate(
      definition.content.descriptionTemplate,
      {
        article: winner.article,
        brand: normalizedBrand,
        priceKopecks: winner.priceKopecks,
        condition: definition.content.condition,
        availability: definition.content.availability,
        productName: normalizedProductName.length > 0 ? normalizedProductName : 'Запчасть',
      },
      true,
    );
    const description = renderedDescription.includes('Применяемость:')
      ? renderedDescription
      : `${renderedDescription}\n\n${buildAvitoCompatibility(normalizedProductName, normalizedBrand, winner.article)}`;

    if (title.length === 0 || title.length > 1_000) {
      issues.push({ rowId: winner.offerId, code: 'title_invalid', message: 'Пустой или слишком длинный Title' });
      continue;
    }
    if (description.length === 0 || description.length > 15_000) {
      issues.push({
        rowId: winner.offerId,
        code: 'description_invalid',
        message: 'Пустое или слишком длинное Description',
      });
      continue;
    }

    const availabilityText = definition.content.availability.trim();
    const availabilityConfirmed =
      winner.quantity !== null &&
      winner.quantity > 0 &&
      (winner.deliveryDays === 0 || definition.content.ownStockConfirmed);
    const availability =
      availabilityText.toUpperCase() === 'В НАЛИЧИИ' && !availabilityConfirmed ? '' : availabilityText;

    rows.push({
      adId,
      productKey: winner.productKey,
      priceKopecks: winner.priceKopecks,
      title,
      description,
      brand: winner.brand,
      article: winner.article,
      availability,
      productName: winner.productName ?? null,
      images: [],
    });
  }

  const photoCounters = {
    withPhotos: 0,
    photoMissing: 0,
    photoAmbiguous: 0,
    photoServerError: 0,
    totalImages: 0,
  };
  let photoSnapshotsTemplate: {
    sha256: string;
    mime: string;
    sizeBytes: number;
    article: string;
    brand: string;
    photoId: string;
  }[] = [];

  if (profile.format === 'ads' && definition.content.photoSource === 'library') {
    try {
      const transport = params.photoTransport;

      if (transport === undefined || !transport.available) {
        throw new Error('PHOTO_LIBRARY_NOT_CONFIGURED:Фото-сервер не подключён');
      }
      const publicOrigin = readPublicOriginOnly();
      if (publicOrigin === null) {
        throw new Error('PHOTO_LIBRARY_NOT_CONFIGURED:Не настроен AUTOPARTS_DEMO_PUBLIC_ORIGIN для фото');
      }

      const pairs = new Map<string, { brand: string; article: string }>();
      for (const row of rows) {
        pairs.set(
          JSON.stringify([normalizePhotoIdentity(row.brand), normalizePhotoIdentity(row.article)]),
          { brand: row.brand, article: row.article },
        );
      }
      const values = [...pairs.values()];
      const lookups = new Map<string, PhotoBulkLookup>();
      let pinnedGeneration: string | null = null;
      let pinnedSnapshot: string | null = null;

      for (let index = 0; index < values.length; index += 500) {
        let result: Awaited<ReturnType<typeof lookupPhotoMetadataBulk>> | undefined;

        // Фото-сервер иногда отвечает дольше таймаута на большой пачке:
        // одна повторная попытка на батч вместо падения всей генерации.
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          try {
            result = await lookupPhotoMetadataBulk(db, params.companyId, transport, {
              items: values.slice(index, index + 500),
            });
            break;
          } catch (error) {
            if (attempt === 2) throw error;
            await new Promise((resolve) => setTimeout(resolve, 2_000));
          }
        }

        if (result === undefined) throw new Error('PHOTO_LIBRARY_UNAVAILABLE:Фото-сервер не ответил');
        if (result.partial || result.items.some((item) => item.status === 'unavailable')) {
          throw new Error('PHOTO_LIBRARY_UNAVAILABLE:Фото-сервер не вернул часть метаданных');
        }
        if (result.generation !== null) {
          if (pinnedGeneration !== null && pinnedGeneration !== result.generation) {
            throw new Error('PHOTO_LIBRARY_CHANGED:Индекс фотохранилища изменился во время генерации');
          }
          pinnedGeneration = result.generation;
        }
        if (result.snapshotId !== null) {
          if (pinnedSnapshot !== null && pinnedSnapshot !== result.snapshotId) {
            throw new Error('PHOTO_LIBRARY_CHANGED:Индекс фотохранилища изменился во время генерации');
          }
          pinnedSnapshot = result.snapshotId;
        }
        for (const item of result.items) {
          lookups.set(
            JSON.stringify([
              normalizePhotoIdentity(item.brand),
              normalizePhotoIdentity(item.article),
            ]),
            item,
          );
        }
      }

      for (const row of rows) {
        const item = lookups.get(
          JSON.stringify([normalizePhotoIdentity(row.brand), normalizePhotoIdentity(row.article)]),
        );
        const selection = selectLibraryPhotos(
          { brand: row.brand, article: row.article },
          item,
        );

        if (selection.status === 'missing') photoCounters.photoMissing += 1;
        else if (selection.status === 'ambiguous') photoCounters.photoAmbiguous += 1;
        else {
          row.images = selection.images.map((image) => ({
            ...image,
            url: `${publicOrigin}/api/public/avito/photos/${profile.id}/${image.sha256}`,
          }));
          if (row.images.length > 0) photoCounters.withPhotos += 1;
        }
        photoCounters.totalImages += row.images.length;
      }

      // Фото-фолбэк: только локальный кеш (пакетное заполнение — CLI avito.photos.fill),
      // сетевые запросы внутрь HTTP-генерации не добавляем.
      const configuredBlockedDomains = (process.env['AVITO_PHOTO_BLOCKED_DOMAINS'] ?? '')
        .split(',')
        .map((value) => value.trim().toLowerCase())
        .filter((value) => value.length > 0);
      const blockedPhotoDomains = new Set<string>(
        configuredBlockedDomains.length > 0
          ? configuredBlockedDomains
          : DEFAULT_AVITO_BLOCKED_PHOTO_DOMAINS,
      );

      for (const row of rows) {
        if (row.images.length > 0) continue;
        const fallback = await resolveCachedAvitoPhotoForPair(
          db,
          params.companyId,
          row.brand,
          row.article,
        );
        if (fallback === null) continue;
        const fallbackDomain = sourceDomainOf(fallback.sourceUrl);
        if (fallbackDomain.length > 0 && blockedPhotoDomains.has(fallbackDomain.toLowerCase())) {
          continue;
        }
        row.images = [
          {
            sha256: fallback.sha256,
            photoId: `cache:${fallback.sha256.slice(0, 32)}`,
            mime: fallback.mime,
            size: fallback.size,
            brand: row.brand,
            article: row.article,
            url: `${publicOrigin}/api/public/avito/photos/${profile.id}/${fallback.sha256}`,
          },
        ];
        photoCounters.photoMissing = Math.max(0, photoCounters.photoMissing - 1);
        photoCounters.withPhotos += 1;
        photoCounters.totalImages += 1;
      }

      if (definition.content.requirePhotos) {
        const kept = rows.filter((row) => row.images.length > 0);
        rows.length = 0;
        rows.push(...kept);
      }

      const snapshotsBySha = new Map<string, (typeof photoSnapshotsTemplate)[number]>();
      for (const row of rows) {
        for (const image of row.images) {
          if (!snapshotsBySha.has(image.sha256)) {
            snapshotsBySha.set(image.sha256, {
              sha256: image.sha256,
              mime: image.mime,
              sizeBytes: image.size,
              article: image.article,
              brand: image.brand,
              photoId: image.photoId,
            });
          }
        }
      }
      photoSnapshotsTemplate = [...snapshotsBySha.values()];
    } catch (error) {
      photoCounters.photoServerError = 1;
      const rawMessage = error instanceof Error ? error.message : 'Фото-сервер недоступен';
      const message = rawMessage.replace(/^[A-Z_]+:/u, '').slice(0, 1_000);
      const failedRows = await db
        .insert(avitoGenerations)
        .values({
          companyId: params.companyId,
          profileId: profile.id,
          profileVersion: profile.version,
          format: profile.format,
          requestId: params.input.requestId,
          requestHash,
          status: 'failed',
          snapshot: {},
          guards: [],
          report: { photos: photoCounters },
          failureMessage: message,
          createdBy: params.userId,
          completedAt: new Date(),
        })
        .returning();
      const failed = failedRows[0];

      await writeAudit(db, {
        companyId: params.companyId,
        actorUserId: params.userId,
        action: AVITO_AUDIT.generationFailed,
        entity: 'avito_generation',
        entityId: failed?.id ?? null,
        metadata: { profileId: profile.id, reason: 'photo_library' },
      });

      if (failed !== undefined) return toGenerationDto(failed);
      throw error;
    }
  }

  let stockByProductKey: Map<string, number | 'unknown'> | null = null;

  if (profile.format === 'stock') {
    stockByProductKey = new Map<string, number | 'unknown'>();

    for (const candidate of candidates) {
      const current = stockByProductKey.get(candidate.productKey);
      const quantity: number | 'unknown' = candidate.quantity === null ? 'unknown' : candidate.quantity;

      if (current === undefined) stockByProductKey.set(candidate.productKey, quantity);
      else if (current === 'unknown' && quantity !== 'unknown') stockByProductKey.set(candidate.productKey, quantity);
      else if (current !== 'unknown' && quantity !== 'unknown') {
        stockByProductKey.set(candidate.productKey, Math.max(current, quantity));
      }
    }
  }

  if (requestedMaxRows !== undefined && rows.length > requestedMaxRows) {
    rows.length = requestedMaxRows;
  }

  const manifest: GenerationManifestItem[] =
    profile.format === 'stock'
      ? baseManifest.map((item) => {
          const stock = stockByProductKey?.get(item.productKey);
          return {
            adId: item.adId,
            productKey: item.productKey,
            priceKopecks: 0,
            stock: stock === undefined ? 0 : stock === 'unknown' ? null : stock,
          };
        })
      : rows.map((row) => ({
          adId: row.adId,
          productKey: row.productKey,
          priceKopecks: row.priceKopecks,
          stock: null,
        }));

  const diff = buildDiff(manifest, previousManifest);
  const guards = computeGuards({
    definition,
    generated: manifest.length,
    diff,
    sourceNotReady: sources.sourceNotReady || (profile.format === 'stock' && baseGeneration === null),
    sourceStale: sources.sourceStale,
  });

  if (profile.format === 'stock' && baseGeneration === null) {
    guards.push({ code: 'base_not_ready', message: 'У базового ads-профиля нет активной генерации' });
  }

  const generatedAt = new Date();
  const xmlResult =
    profile.format === 'stock'
      ? buildStockXml({
          date: generatedAt,
          baseManifest: baseManifest.map((item) => ({ adId: item.adId, productKey: item.productKey })),
          stockByProductKey: stockByProductKey ?? new Map(),
        })
      : buildAdsXml(
          rows
            .slice()
            .sort((left, right) => (left.productKey < right.productKey ? -1 : 1))
            .map((row) => {
              const oil = classifyAvitoOil(row.productName);
              const baseSpare = mapSparePartType(row.productName);
              const starterOrGenerator =
                baseSpare === 'Электрооборудование' && /стартер|генератор/iu.test(row.productName ?? '');
              const bodyLike =
                !oil && baseSpare === 'Подвеска' && /фильтр/iu.test(row.productName ?? '');
              const sparePartType = oil ? undefined : starterOrGenerator ? 'Двигатель' : bodyLike ? 'Кузов' : baseSpare;
              const delivery = buildAvitoDelivery(row.productName, row.article, row.adId);
              const battery = !oil && sparePartType === 'Аккумуляторы'
                ? parseAvitoBatterySpecs(row.productName)
                : undefined;
              return {
                ...row,
                brand: normalizeAvitoBrand(row.brand),
                category: definition.content.category,
                goodsType: oil ? 'Масла и автохимия' : definition.content.goodsType,
                adType: definition.content.adType,
                condition: definition.content.condition,
                availability: row.availability,
                managerName: definition.content.managerName,
                contactPhone: definition.content.contactPhone,
                address: definition.content.address,
                productType: oil ? oil.productType : 'Для автомобилей',
                sparePartType,
                engineSparePartType: sparePartType === 'Двигатель'
                  ? (starterOrGenerator ? 'Генераторы, стартеры' : mapEngineSparePartType(row.productName))
                  : undefined,
                transmissionSparePartType: sparePartType === 'Трансмиссия и привод'
                  ? mapTransmissionSparePartType(row.productName)
                  : undefined,
                bodySparePartType: sparePartType === 'Кузов'
                  ? mapBodySparePartType(row.productName)
                  : undefined,
                oem: oil ? undefined : sanitizeOem(row.article),
                ...(oil ?? {}),
                ...(battery ?? {}),
                ...delivery,
                images: row.images.map((image) => {
                  const version = (process.env['AVITO_PHOTO_CACHE_VERSION'] ?? '2').trim();
                  const separator = image.url.includes('?') ? '&' : '?';
                  return `${image.url}${separator}v=${encodeURIComponent(version)}`;
                }),
              };
            }),
        );

  const xmlBytes = Buffer.byteLength(xmlResult.xml, 'utf8');

  if (xmlBytes > maxXmlBytes()) {
    throw new AppError(
      'XML_LIMIT_EXCEEDED',
      `XML превышает лимит ${maxXmlBytes()} байт: действующий XML не изменён`,
      422,
    );
  }

  const report = {
    read: offers.length,
    eligible: filtered.candidates.length,
    excluded: Object.values(filtered.reasons).reduce((sum, value) => sum + value, 0),
    invalid: issues.length,
    duplicates: dedup.duplicates,
    generated:
      profile.format === 'stock'
        ? ((xmlResult as { itemCount?: number }).itemCount ?? 0)
        : rows.length,
    reasons: {
      ...filtered.reasons,
      ...dedup.duplicatesByReason,
      ...(photoCounters.photoMissing > 0 ? { photo_missing: photoCounters.photoMissing } : {}),
      ...(photoCounters.photoAmbiguous > 0 ? { photo_ambiguous: photoCounters.photoAmbiguous } : {}),
    },
    photos: photoCounters,
    issues: [...filtered.issues, ...issues].slice(0, 100),
    preview:
      profile.format === 'ads'
        ? rows.slice(0, 30).map((row) =>
            previewItem({
              ...row,
              images: row.images.map((image) => image.url),
              category: definition.content.category,
              goodsType: definition.content.goodsType,
              adType: definition.content.adType,
              condition: definition.content.condition,
              availability: row.availability,
              managerName: definition.content.managerName,
              contactPhone: definition.content.contactPhone,
              address: definition.content.address,
            }),
          )
        : manifest.slice(0, 30),
    diff,
    guards,
  };

  const snapshot = {
    sources: sources.snapshots.map((source) => ({
      sourceId: source.sourceId,
      versionId: source.versionId,
      versionCreatedAt: source.versionCreatedAt.toISOString(),
    })),
    priceProfileId: priceProfile.id,
    priceProfileVersion: priceProfile.version,
    definitionHash: definitionHash(definition),
    baseGenerationId: baseGeneration?.id ?? null,
    baseProfileVersion: baseProfile?.version ?? null,
    createdAt: generatedAt.toISOString(),
  };

  const generationId = randomBytes(16).toString('hex');

  try {
    const inserted = await db.transaction(async (tx) => {
      const stored = writeAvitoGenerationFiles({
        companyId: params.companyId,
        profileId: profile.id,
        generationId,
        xml: xmlResult.xml,
        manifest,
      });
      const rowsInserted = await tx
        .insert(avitoGenerations)
        .values({
          companyId: params.companyId,
          profileId: profile.id,
          profileVersion: profile.version,
          format: profile.format,
          requestId: params.input.requestId,
          requestHash,
          status: 'candidate',
          snapshot,
          xmlSha256: stored.sha256,
          xmlSizeBytes: stored.sizeBytes,
          xmlStorageKey: stored.storageKey,
          manifest,
          report,
          preview: report.preview,
          guards,
          createdBy: params.userId,
          completedAt: generatedAt,
        })
        .returning();
      const insertedRow = rowsInserted[0];

      if (insertedRow === undefined) throw new Error('Не удалось сохранить генерацию');

      // Drizzle строит один INSERT на все values; 20k строк переполняют стек.
      // Пишем снимки фото батчами, сохраняя транзакцию.
      const snapshotChunkSize = 500;
      for (let offset = 0; offset < photoSnapshotsTemplate.length; offset += snapshotChunkSize) {
        const chunk = photoSnapshotsTemplate.slice(offset, offset + snapshotChunkSize);
        await tx.insert(avitoPhotoSnapshots).values(
          chunk.map((image) => ({
            companyId: params.companyId,
            profileId: profile.id,
            generationId: insertedRow.id,
            sha256: image.sha256,
            mime: image.mime,
            sizeBytes: image.sizeBytes,
            article: image.article,
            brand: image.brand,
            photoId: image.photoId,
          })),
        );
      }

      return insertedRow;
    });

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: AVITO_AUDIT.generationCreated,
      entity: 'avito_generation',
      entityId: inserted.id,
      metadata: {
        profileId: profile.id,
        status: inserted.status,
        generated: report.generated,
        guards: guards.length,
      },
    });

    return toGenerationDto(inserted);
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 503) {
      const failedRows = await db
        .insert(avitoGenerations)
        .values({
          companyId: params.companyId,
          profileId: profile.id,
          profileVersion: profile.version,
          format: profile.format,
          requestId: params.input.requestId,
          requestHash,
          status: 'failed',
          snapshot,
          guards,
          failureMessage: error.message.slice(0, 1_000),
          createdBy: params.userId,
          completedAt: generatedAt,
        })
        .returning();
      const failed = failedRows[0];

      await writeAudit(db, {
        companyId: params.companyId,
        actorUserId: params.userId,
        action: AVITO_AUDIT.generationFailed,
        entity: 'avito_generation',
        entityId: failed?.id ?? null,
        metadata: { profileId: profile.id, reason: 'storage' },
      });

      if (failed !== undefined) return toGenerationDto(failed);
    }

    throw error;
  }
}

export async function listAvitoGenerations(
  db: Database,
  companyId: string,
  profileId: string,
): Promise<readonly AvitoGenerationDto[]> {
  await loadProfileRow(db, companyId, profileId);
  const rows = await db
    .select()
    .from(avitoGenerations)
    .where(
      and(
        eq(avitoGenerations.companyId, companyId),
        eq(avitoGenerations.profileId, profileId),
      ),
    )
    .orderBy(desc(avitoGenerations.createdAt))
    .limit(50);

  return rows.map(toGenerationDto);
}

export interface GenerationFile {
  readonly content: Buffer;
  readonly sha256: string;
  readonly filename: string;
  readonly status: string;
}

export async function getAvitoGenerationFile(
  db: Database,
  companyId: string,
  profileId: string,
  generationId: string,
): Promise<GenerationFile | null> {
  const rows = await db
    .select()
    .from(avitoGenerations)
    .where(
      and(
        eq(avitoGenerations.id, generationId),
        eq(avitoGenerations.companyId, companyId),
        eq(avitoGenerations.profileId, profileId),
      ),
    )
    .limit(1);
  const generation = rows[0];

  if (generation === undefined || generation.xmlStorageKey === null || generation.xmlSha256 === null) {
    return null;
  }

  try {
    return {
      content: readAvitoXml(generation.xmlStorageKey),
      sha256: generation.xmlSha256,
      filename: `avito-${profileId}-${generationId}.xml`,
      status: generation.status,
    };
  } catch {
    return null;
  }
}

export async function activateAvitoGeneration(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly profileId: string;
    readonly generationId: string;
  },
): Promise<AvitoProfileDto> {
  const profile = await loadProfileRow(db, params.companyId, params.profileId);
  const generationRows = await db
    .select()
    .from(avitoGenerations)
    .where(
      and(
        eq(avitoGenerations.id, params.generationId),
        eq(avitoGenerations.profileId, profile.id),
        eq(avitoGenerations.companyId, params.companyId),
      ),
    )
    .limit(1);
  const generation = generationRows[0];

  if (generation === undefined) throw new NotFoundError('Генерация не найдена');
  if (generation.status === 'active') {
    return toProfileDto(profile, await loadSourceIds(db, profile.id));
  }
  if (generation.status !== 'candidate') {
    throw new AppError('ACTIVATION_BLOCKED', `Генерация в статусе ${generation.status} не активируется`, 409);
  }
  if ((generation.guards ?? []).length > 0) {
    throw new AppError('ACTIVATION_BLOCKED', 'Генерация содержит guards: активация запрещена', 409);
  }
  if (
    generation.xmlStorageKey === null ||
    generation.xmlSha256 === null ||
    generation.xmlSizeBytes === null ||
    generation.xmlSizeBytes <= 0
  ) {
    throw new AppError('ACTIVATION_BLOCKED', 'У генерации нет XML-файла: активация запрещена', 409);
  }

  const definition = await loadDefinition(profile);
  const sources = await loadSourceSnapshots(db, definition, new Date());
  const snapshot = generation.snapshot as {
    sources?: { sourceId: string; versionId: string }[];
    priceProfileId?: string;
    priceProfileVersion?: number;
    definitionHash?: string;
    baseGenerationId?: string | null;
    baseProfileVersion?: number | null;
  };

  const currentSources = sources.snapshots
    .map((source) => ({ sourceId: source.sourceId, versionId: source.versionId }))
    .sort((left, right) => (left.sourceId < right.sourceId ? -1 : 1));
  const snapshotSources = (snapshot.sources ?? [])
    .map((source) => ({ sourceId: source.sourceId, versionId: source.versionId }))
    .sort((left, right) => (left.sourceId < right.sourceId ? -1 : 1));

  let stale = false;

  if (profile.version !== generation.profileVersion) stale = true;
  if (JSON.stringify(currentSources) !== JSON.stringify(snapshotSources)) stale = true;

  const priceProfileRows = await db
    .select()
    .from(priceProfiles)
    .where(
      and(
        eq(priceProfiles.id, definition.priceProfileId),
        eq(priceProfiles.companyId, params.companyId),
      ),
    )
    .limit(1);
  const priceProfile = priceProfileRows[0];

  if (
    priceProfile === undefined ||
    priceProfile.version !== snapshot.priceProfileVersion ||
    priceProfile.id !== snapshot.priceProfileId
  ) {
    stale = true;
  }
  if (definitionHash(definition) !== snapshot.definitionHash) stale = true;

  if (profile.format === 'stock') {
    const baseRows = await db
      .select()
      .from(avitoExportProfiles)
      .where(eq(avitoExportProfiles.id, profile.baseProfileId ?? ''))
      .limit(1);
    const base = baseRows[0];

    if (
      base === undefined ||
      base.format !== 'ads' ||
      base.activeGenerationId !== snapshot.baseGenerationId ||
      base.version !== snapshot.baseProfileVersion
    ) {
      stale = true;
    }
  }

  if (stale) {
    throw new AppError(
      'GENERATION_STALE',
      'Профиль/источники/ценовой профиль изменились после генерации: создайте новую',
      409,
    );
  }

  const updatedProfile = await db.transaction(async (tx) => {
    await tx
      .select({ id: avitoExportProfiles.id })
      .from(avitoExportProfiles)
      .where(eq(avitoExportProfiles.id, profile.id))
      .for('update');

    await tx
      .update(avitoGenerations)
      .set({ status: 'archived' })
      .where(
        and(eq(avitoGenerations.profileId, profile.id), eq(avitoGenerations.status, 'active')),
      );

    const activatedRows = await tx
      .update(avitoGenerations)
      .set({ status: 'active', activatedAt: new Date() })
      .where(eq(avitoGenerations.id, generation.id))
      .returning();
    const activated = activatedRows[0];

    if (activated === undefined) throw new Error('Не удалось активировать генерацию');

    const profileRows = await tx
      .update(avitoExportProfiles)
      .set({ activeGenerationId: activated.id, updatedAt: new Date() })
      .where(eq(avitoExportProfiles.id, profile.id))
      .returning();
    const updated = profileRows[0];

    if (updated === undefined) throw new Error('Не удалось обновить профиль');

    return updated;
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: AVITO_AUDIT.generationActivated,
    entity: 'avito_generation',
    entityId: generation.id,
    metadata: { profileId: profile.id, generated: (generation.report as { generated?: number } | null)?.generated ?? null },
  });

  return toProfileDto(updatedProfile, await loadSourceIds(db, updatedProfile.id));
}

// ─────────────────────────────────────────────────────────────────────────────
// Feed
// ─────────────────────────────────────────────────────────────────────────────

export interface FeedTokenStatus {
  readonly enabled: boolean;
  readonly tokenVersion: number | null;
}

export async function getAvitoFeedTokenStatus(
  db: Database,
  companyId: string,
  profileId: string,
): Promise<FeedTokenStatus> {
  await loadProfileRow(db, companyId, profileId);
  const rows = await db
    .select()
    .from(avitoFeedTokens)
    .where(eq(avitoFeedTokens.profileId, profileId))
    .orderBy(desc(avitoFeedTokens.tokenVersion))
    .limit(1);
  const token = rows[0];

  return {
    enabled: token?.enabled === true,
    tokenVersion: token?.tokenVersion ?? null,
  };
}

export interface FeedTokenActionInput {
  readonly version: number;
  readonly action: 'create' | 'rotate' | 'disable';
}

export interface FeedTokenActionResult {
  readonly version: number;
  readonly action: 'create' | 'rotate' | 'disable';
  readonly feedTokenVersion: number;
  readonly enabled: boolean;
  readonly url?: string;
}

export async function changeAvitoFeedToken(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly profileId: string;
    readonly input: FeedTokenActionInput;
  },
): Promise<FeedTokenActionResult> {
  const profile = await loadProfileRow(db, params.companyId, params.profileId);

  if (params.input.version !== profile.version) {
    throw new AppError('VERSION_CONFLICT', 'Профиль изменился: обновите страницу', 409);
  }

  const tokens = await db
    .select()
    .from(avitoFeedTokens)
    .where(eq(avitoFeedTokens.profileId, profile.id))
    .orderBy(desc(avitoFeedTokens.tokenVersion));
  const enabled = tokens.find((token) => token.enabled);
  const latest = tokens[0];
  const now = new Date();

  if (params.input.action === 'disable') {
    if (enabled === undefined) throw new ConflictError('Активный feed-токен отсутствует');

    await db
      .update(avitoFeedTokens)
      .set({ enabled: false, revokedAt: now })
      .where(eq(avitoFeedTokens.id, enabled.id));
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: AVITO_AUDIT.feedTokenRevoked,
      entity: 'avito_feed_token',
      entityId: enabled.id,
      metadata: { profileId: profile.id, tokenVersion: enabled.tokenVersion },
    });

    return {
      version: profile.version,
      action: 'disable',
      feedTokenVersion: enabled.tokenVersion,
      enabled: false,
    };
  }

  if (!profile.enabled) {
    throw new AppError('ACTIVATION_BLOCKED', 'Сначала включите профиль', 409);
  }
  if (profile.activeGenerationId === null) {
    throw new AppError('ACTIVATION_BLOCKED', 'У профиля нет активной генерации', 409);
  }

  const activeRows = await db
    .select({ xmlSizeBytes: avitoGenerations.xmlSizeBytes, status: avitoGenerations.status })
    .from(avitoGenerations)
    .where(eq(avitoGenerations.id, profile.activeGenerationId))
    .limit(1);
  const activeGeneration = activeRows[0];

  if (
    activeGeneration === undefined ||
    activeGeneration.status !== 'active' ||
    activeGeneration.xmlSizeBytes === null ||
    activeGeneration.xmlSizeBytes <= 0
  ) {
    throw new AppError('ACTIVATION_BLOCKED', 'Активная генерация не содержит XML', 409);
  }

  const feed = readAvitoFeedConfig();

  if (!feed.ready || feed.key === null || feed.origin === null) {
    throw new AppError(
      'PUBLIC_FEED_NOT_CONFIGURED',
      `Публичный feed не настроен: ${feed.reason ?? 'нет ключа/origin'}`,
      503,
    );
  }

  if (params.input.action === 'create') {
    if (tokens.length > 0) throw new ConflictError('Feed-токен уже существует: используйте rotate');
  } else if (latest === undefined) {
    throw new ConflictError('Feed-токен отсутствует: сначала создайте');
  }

  const tokenVersion = (latest?.tokenVersion ?? 0) + 1;
  const token = createFeedToken({
    key: feed.key,
    ownerId: profile.createdBy ?? params.userId,
    profileId: profile.id,
    tokenVersion,
  });

  await db.transaction(async (tx) => {
    if (enabled !== undefined) {
      await tx
        .update(avitoFeedTokens)
        .set({ enabled: false, revokedAt: now })
        .where(eq(avitoFeedTokens.id, enabled.id));
    }
    await tx.insert(avitoFeedTokens).values({
      companyId: params.companyId,
      profileId: profile.id,
      tokenHash: sha256Token(token),
      tokenVersion,
      enabled: true,
      createdBy: params.userId,
    });
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action:
      params.input.action === 'create' ? AVITO_AUDIT.feedTokenCreated : AVITO_AUDIT.feedTokenRotated,
    entity: 'avito_feed_token',
    entityId: profile.id,
    metadata: { profileId: profile.id, tokenVersion },
  });

  return {
    version: profile.version,
    action: params.input.action,
    feedTokenVersion: tokenVersion,
    enabled: true,
    url: publicFeedUrl(feed.origin, profile.id, token),
  };
}

export interface AvitoFeedFile {
  readonly content: Buffer;
  readonly sha256: string;
  readonly profileId: string;
}

async function getActiveGenerationFile(
  db: Database,
  companyId: string,
  profileId: string,
): Promise<AvitoFeedFile | null> {
  const rows = await db
    .select()
    .from(avitoExportProfiles)
    .where(and(eq(avitoExportProfiles.id, profileId), eq(avitoExportProfiles.companyId, companyId)))
    .limit(1);
  const profile = rows[0];

  if (profile === undefined || !profile.enabled || profile.activeGenerationId === null) return null;

  const generationRows = await db
    .select()
    .from(avitoGenerations)
    .where(
      and(
        eq(avitoGenerations.id, profile.activeGenerationId),
        eq(avitoGenerations.profileId, profileId),
        eq(avitoGenerations.status, 'active'),
      ),
    )
    .limit(1);
  const generation = generationRows[0];

  if (
    generation === undefined ||
    generation.xmlStorageKey === null ||
    generation.xmlSha256 === null
  ) {
    return null;
  }

  try {
    return {
      content: readAvitoXml(generation.xmlStorageKey),
      sha256: generation.xmlSha256,
      profileId,
    };
  } catch {
    return null;
  }
}

export type PrivateFeedResult =
  | { readonly status: 'ok'; readonly feed: AvitoFeedFile }
  | { readonly status: 'unauthorized' }
  | { readonly status: 'not_found' };

/** Приватный feed по Bearer feed-токену (без cookie-сессии). */
export async function getPrivateAvitoFeed(
  db: Database,
  profileId: string,
  rawToken: string,
): Promise<PrivateFeedResult> {
  if (!/^[0-9a-f]{64}$/u.test(rawToken)) return { status: 'unauthorized' };
  const hash = sha256Token(rawToken);
  const tokenRows = await db
    .select()
    .from(avitoFeedTokens)
    .where(and(eq(avitoFeedTokens.profileId, profileId), eq(avitoFeedTokens.tokenHash, hash)))
    .limit(1);
  const token = tokenRows[0];

  if (token === undefined || !token.enabled) return { status: 'unauthorized' };

  const feed = await getActiveGenerationFile(db, token.companyId, profileId);

  return feed === null ? { status: 'not_found' } : { status: 'ok', feed };
}

/** Публичный feed: token → hash → enabled token, активный XML enabled-профиля. */
export async function getPublicAvitoFeed(
  db: Database,
  profileId: string,
  rawToken: string,
): Promise<AvitoFeedFile | null> {
  if (!/^[0-9a-f]{64}$/u.test(rawToken)) return null;
  const hash = sha256Token(rawToken);
  const rows = await db
    .select({ token: avitoFeedTokens })
    .from(avitoFeedTokens)
    .where(and(eq(avitoFeedTokens.profileId, profileId), eq(avitoFeedTokens.tokenHash, hash)))
    .limit(1);
  const token = rows[0]?.token;

  if (token === undefined || !token.enabled) return null;

  return getActiveGenerationFile(db, token.companyId, profileId);
}

export function avitoFeedHeaders(content: Buffer, sha256: string, filename: string): Record<string, string> {
  return {
    'content-type': 'application/xml; charset=utf-8',
    'content-disposition': `attachment; filename="${filename}"`,
    'cache-control': 'no-store, max-age=0',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    etag: `"${sha256}"`,
    'content-length': String(content.length),
  };
}

export function avitoFeedFilename(profileId: string): string {
  return `avito-feed-${profileId}.xml`;
}

export function assertPublicOrigin(originHeader: string | undefined): boolean {
  const feed = readAvitoFeedConfig();

  if (!feed.ready || feed.origin === null) return false;
  if (originHeader === undefined || originHeader.length === 0) return true;

  return originHeader.replace(/\/+$/u, '') === feed.origin;
}

export function formatProfilePrice(priceKopecks: number): string {
  return formatRubles(priceKopecks);
}

export interface ImportVersionLike {
  readonly version: PriceImportVersion;
}

export type AvitoDb = Database;
export const AVITO_PROFILE_FORMATS_EXPORT = ['ads', 'stock'] as const;
export const AVITO_MAX_SOURCES = 20;
void sql;
