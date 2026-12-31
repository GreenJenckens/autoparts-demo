/**
 * Автообновление фидов Авито после активации новой версии прайса.
 *
 * Цепочка: price-mail.poll активирует version → enqueue `avito.refresh`
 * (payload companyId/sourceId/versionId) → этот обработчик перегенерирует только
 * затронутые enabled-профили и активирует candidate только при пустых guards.
 * Деньги/закупочные/розничные цены не трогаются: генерация читает активные
 * версии прайсов и пишет только avito_generations.
 */
import type { Database } from '@autopartsdemo/db';
import {
  avitoExportProfiles,
  avitoGenerations,
  avitoProfileSources,
  priceImportVersions,
  supplierPriceSources,
  users,
} from '@autopartsdemo/db';
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';

import { writeAudit } from './audit.js';
import { activateAvitoGeneration, generateAvitoXml } from './avito/index.js';
import type { JobHandlerContext } from './jobs.js';
import type { PhotoLibraryTransport } from './photo-library/transport.js';

export const AVITO_REFRESH_JOB_KIND = 'avito.refresh';
export const AVITO_DAILY_REFRESH_IDEMPOTENCY_PREFIX = 'avito.refresh:daily';

type ProfileRow = typeof avitoExportProfiles.$inferSelect;
type GenerationRow = typeof avitoGenerations.$inferSelect;

export interface AvitoAutoRefreshOptions {
  /** Fake-транспорт фото-сервера в тестах; в worker — реальный fetch. */
  readonly photoTransport?: PhotoLibraryTransport;
  /** Тестовый/страховочный предел объявлений; production оставляет null (полный фид). */
  readonly maxRows?: number;
}

export interface AvitoAutoRefreshResult {
  readonly profiles: number;
  readonly generated: number;
  readonly activated: number;
  readonly skippedFresh: number;
  readonly skippedGuards: number;
  readonly failed: number;
}

interface RefreshCounters {
  profiles: number;
  generated: number;
  activated: number;
  skippedFresh: number;
  skippedGuards: number;
  failed: number;
}

async function ownerUserId(db: Database, companyId: string): Promise<string | null> {
  const owners = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.companyId, companyId), eq(users.role, 'owner'), eq(users.status, 'active')))
    .limit(1);
  if (owners[0] !== undefined) return owners[0].id;
  const anyUser = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.companyId, companyId), eq(users.status, 'active')))
    .limit(1);

  return anyUser[0]?.id ?? null;
}

async function profileSourceIds(db: Database, profile: ProfileRow): Promise<readonly string[]> {
  const rows = await db
    .select({ sourceId: avitoProfileSources.sourceId })
    .from(avitoProfileSources)
    .where(
      and(
        eq(avitoProfileSources.companyId, profile.companyId),
        eq(avitoProfileSources.profileId, profile.id),
      ),
    );
  if (rows.length > 0) return rows.map((row) => row.sourceId);
  const definition = profile.definition as { sources?: unknown };
  if (!Array.isArray(definition.sources)) return [];

  return definition.sources
    .map((item) =>
      typeof item === 'object' && item !== null
        ? (item as { sourceId?: unknown }).sourceId
        : undefined,
    )
    .filter((sourceId): sourceId is string => typeof sourceId === 'string' && sourceId.length > 0);
}

interface VersionTimestamp {
  readonly versionId: string;
  readonly createdAt: Date;
  readonly activatedAt: Date | null;
}

async function currentActiveVersions(
  db: Database,
  sourceIds: readonly string[],
): Promise<Map<string, VersionTimestamp>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await db
    .select({
      sourceId: supplierPriceSources.id,
      versionId: priceImportVersions.id,
      createdAt: priceImportVersions.createdAt,
      activatedAt: priceImportVersions.activatedAt,
    })
    .from(supplierPriceSources)
    .innerJoin(
      priceImportVersions,
      eq(priceImportVersions.id, supplierPriceSources.activeVersionId),
    )
    .where(inArray(supplierPriceSources.id, [...sourceIds]));

  return new Map(
    rows.map((row) => [
      row.sourceId,
      {
        versionId: row.versionId,
        createdAt: row.createdAt,
        activatedAt: row.activatedAt,
      },
    ]),
  );
}

function snapshotSources(generation: GenerationRow | undefined): Map<string, string> {
  if (generation === undefined) return new Map();
  const snapshot = generation.snapshot as { sources?: unknown };
  if (!Array.isArray(snapshot.sources)) return new Map();
  const result = new Map<string, string>();
  for (const item of snapshot.sources) {
    if (typeof item !== 'object' || item === null) continue;
    const sourceId = (item as { sourceId?: unknown }).sourceId;
    const versionId = (item as { versionId?: unknown }).versionId;
    if (typeof sourceId === 'string' && typeof versionId === 'string') {
      result.set(sourceId, versionId);
    }
  }

  return result;
}

async function activeGeneration(
  db: Database,
  profile: ProfileRow,
): Promise<GenerationRow | undefined> {
  if (profile.activeGenerationId === null) return undefined;
  const rows = await db
    .select()
    .from(avitoGenerations)
    .where(
      and(
        eq(avitoGenerations.id, profile.activeGenerationId),
        eq(avitoGenerations.companyId, profile.companyId),
        eq(avitoGenerations.profileId, profile.id),
        eq(avitoGenerations.status, 'active'),
      ),
    )
    .limit(1);

  return rows[0];
}

function isFresh(
  profile: ProfileRow,
  current: Map<string, VersionTimestamp>,
  active: GenerationRow | undefined,
  targetVersion: (VersionTimestamp & { readonly sourceId: string }) | null,
): boolean {
  if (active === undefined) return false;
  // По брифу инцидента: генерация, созданная ДО активации версии, устарела.
  // createdAt — начало генерации; completedAt не должен маскировать этот случай.
  const generationTime = active.createdAt.getTime();
  const snapshot = snapshotSources(active);

  if (targetVersion !== null) {
    const snapshotVersionId = snapshot.get(targetVersion.sourceId);
    if (snapshotVersionId === undefined) return false;
    if (snapshotVersionId !== targetVersion.versionId) return false;
    // Важно сравнивать с activatedAt (в т.ч. повторной активации), а не только
    // с createdAt версии: иначе старая генерация считается «свежей».
    const versionEffectiveAt = (targetVersion.activatedAt ?? targetVersion.createdAt).getTime();
    return generationTime >= versionEffectiveAt;
  }

  if (snapshot.size === 0 || current.size === 0) return false;
  if (snapshot.size !== current.size) return false;
  for (const [sourceId, version] of current) {
    if (snapshot.get(sourceId) !== version.versionId) return false;
    const versionEffectiveAt = (version.activatedAt ?? version.createdAt).getTime();
    if (generationTime < versionEffectiveAt) return false;
  }

  return true;
}

async function auditRefresh(
  db: Database,
  profile: ProfileRow,
  status: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await writeAudit(db, {
    companyId: profile.companyId,
    actorUserId: null,
    action: 'avito.auto_refresh',
    entity: 'avito_profile',
    entityId: profile.id,
    metadata: { profileId: profile.id, status, ...metadata },
  });
}

async function loadTargetProfiles(
  db: Database,
  companyId: string | null,
  sourceId: string | null,
  format: 'ads' | 'stock' | null,
): Promise<readonly ProfileRow[]> {
  if (sourceId !== null) {
    const rows = await db
      .select({ profile: avitoExportProfiles })
      .from(avitoExportProfiles)
      .innerJoin(
        avitoProfileSources,
        eq(avitoProfileSources.profileId, avitoExportProfiles.id),
      )
      .where(
        and(
          eq(avitoExportProfiles.enabled, true),
          eq(avitoProfileSources.sourceId, sourceId),
          ...(format === null ? [] : [eq(avitoExportProfiles.format, format)]),
          ...(companyId === null ? [] : [eq(avitoExportProfiles.companyId, companyId)]),
        ),
      );
    const byId = new Map(rows.map((row) => [row.profile.id, row.profile]));

    return [...byId.values()];
  }

  return db
    .select()
    .from(avitoExportProfiles)
    .where(
      and(
        eq(avitoExportProfiles.enabled, true),
        ...(format === null ? [] : [eq(avitoExportProfiles.format, format)]),
        ...(companyId === null ? [] : [eq(avitoExportProfiles.companyId, companyId)]),
      ),
    );
}

/**
 * Обработчик `avito.refresh`. Не бросает на ошибках отдельного профиля:
 * ошибки аудируются/логируются, остальные профили продолжают обработку.
 */
export async function runAvitoAutoRefresh(
  context: JobHandlerContext,
  options: AvitoAutoRefreshOptions = {},
): Promise<AvitoAutoRefreshResult> {
  const { db, job, logger } = context;
  const rawSourceId = job.payload['sourceId'];
  const rawVersionId = job.payload['versionId'];
  const sourceId = typeof rawSourceId === 'string' && rawSourceId.length > 0 ? rawSourceId : null;
  const versionId = typeof rawVersionId === 'string' && rawVersionId.length > 0 ? rawVersionId : null;
  const rawFormat = job.payload['format'];
  const format = rawFormat === 'ads' || rawFormat === 'stock' ? rawFormat : null;

  let companyId = job.companyId;
  if (sourceId !== null && companyId === null) {
    const rows = await db
      .select({ companyId: supplierPriceSources.companyId })
      .from(supplierPriceSources)
      .where(eq(supplierPriceSources.id, sourceId))
      .limit(1);
    companyId = rows[0]?.companyId ?? null;
  }

  let targetVersion: (VersionTimestamp & { readonly sourceId: string }) | null = null;
  if (versionId !== null) {
    const rows = await db
      .select({
        sourceId: priceImportVersions.sourceId,
        versionId: priceImportVersions.id,
        createdAt: priceImportVersions.createdAt,
        activatedAt: priceImportVersions.activatedAt,
      })
      .from(priceImportVersions)
      .where(
        and(
          eq(priceImportVersions.id, versionId),
          ...(companyId === null ? [] : [eq(priceImportVersions.companyId, companyId)]),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (row !== undefined) {
      targetVersion = {
        sourceId: row.sourceId,
        versionId: row.versionId,
        createdAt: row.createdAt,
        activatedAt: row.activatedAt,
      };
    }
  }

  const profiles = await loadTargetProfiles(db, companyId, sourceId, format);
  const counters: RefreshCounters = {
    profiles: profiles.length,
    generated: 0,
    activated: 0,
    skippedFresh: 0,
    skippedGuards: 0,
    failed: 0,
  };

  for (const profile of profiles) {
    try {
      const sourceIds = await profileSourceIds(db, profile);
      const current = await currentActiveVersions(db, sourceIds);
      const active = await activeGeneration(db, profile);
      // Явно запрошенная версия отсутствует/не найдена — не считаем генерацию
      // свежей, чтобы не пропустить нужный refresh.
      const fresh = isFresh(profile, current, active, targetVersion);
      if (versionId !== null && targetVersion === null) {
        // fallthrough: генерируем
      } else if (fresh) {
        counters.skippedFresh += 1;
        await auditRefresh(db, profile, 'skipped_fresh', {
          reason: 'active_generation_current',
          sourceId,
          versionId,
        });
        logger({
          level: 'info',
          msg: 'avito.auto_refresh_skipped',
          jobId: job.id,
          profileId: profile.id,
          reason: 'active_generation_current',
        });
        continue;
      }

      const userId = profile.createdBy ?? (await ownerUserId(db, profile.companyId));
      if (userId === null) {
        throw new Error('У компании нет активного пользователя для аудита генерации');
      }

      const generation = await generateAvitoXml(db, {
        companyId: profile.companyId,
        userId,
        profileId: profile.id,
        input: {
          version: profile.version,
          requestId: `auto-refresh-${job.id}-${profile.id}`,
          ...(options.maxRows === undefined ? {} : { maxRows: options.maxRows }),
        },
        ...(options.photoTransport === undefined ? {} : { photoTransport: options.photoTransport }),
      });
      counters.generated += 1;

      if (generation.status === 'failed' || generation.guards.length > 0) {
        counters.skippedGuards += 1;
        await auditRefresh(db, profile, 'skipped_guards', {
          reason: generation.status === 'failed' ? 'generation_failed' : 'guards',
          generationId: generation.id,
          guards: generation.guards.map((guard) => guard.code),
          sourceId,
          versionId,
        });
        logger({
          level: 'warn',
          msg: 'avito.auto_refresh_skipped',
          jobId: job.id,
          profileId: profile.id,
          generationId: generation.id,
          guards: generation.guards.map((guard) => guard.code),
        });
        continue;
      }

      const activated = await activateAvitoGeneration(db, {
        companyId: profile.companyId,
        userId,
        profileId: profile.id,
        generationId: generation.id,
      });
      counters.activated += 1;
      await auditRefresh(db, profile, 'activated', {
        generationId: generation.id,
        sourceId,
        versionId,
        activeGenerationId: activated.activeGenerationId,
      });
      logger({
        level: 'info',
        msg: 'avito.auto_refresh_activated',
        jobId: job.id,
        profileId: profile.id,
        generationId: generation.id,
      });
    } catch (error) {
      counters.failed += 1;
      const message = error instanceof Error ? error.message : String(error);
      await auditRefresh(db, profile, 'failed', {
        reason: message.slice(0, 500),
        sourceId,
        versionId,
      }).catch(() => {});
      logger({
        level: 'warn',
        msg: 'avito.auto_refresh_failed',
        jobId: job.id,
        profileId: profile.id,
        error: message.slice(0, 500),
      });
    }
  }

  logger({
    level: counters.failed > 0 ? 'warn' : 'info',
    msg: 'avito.auto_refresh_processed',
    jobId: job.id,
    ...counters,
  });

  return counters;
}

/** Аудит дневного страховочного запуска (payload без sourceId). */
export async function runDailyAvitoRefresh(
  context: JobHandlerContext,
  options: AvitoAutoRefreshOptions = {},
): Promise<AvitoAutoRefreshResult> {
  return runAvitoAutoRefresh(context, options);
}
