import { AppError, ConflictError, NotFoundError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import {
  accountingExchangePackages,
  accountingExchangeSettings,
  companies,
} from '@autopartsdemo/db';
import { and, desc, eq } from 'drizzle-orm';

import { isUniqueViolation } from '../../lib/db.js';
import { writeAudit } from '../audit.js';
import { canonicalJson, sha256Hex } from './canonical.js';
import {
  ACCOUNTING_TIME_ZONE,
  accountingSourceInstanceId,
  assertCalendarDate,
  normalizeAccountingDraft,
  periodRange,
  type AccountingDraft,
  type AccountingSettingsDto,
} from './definition.js';
import { accountingLimitations, loadAccountingFacts } from './facts.js';

export const ACCOUNTING_SNAPSHOT_FORMAT = 'autoparts-demo.invalid';

export interface AccountingPackageDto {
  readonly id: string;
  readonly createdAt: string;
  readonly from: string;
  readonly to: string;
  readonly eventCount: number;
  readonly contentHash: string;
  readonly state: 'prepared';
  readonly warnings: readonly string[];
}

type SettingsRow = typeof accountingExchangeSettings.$inferSelect;
type PackageRow = typeof accountingExchangePackages.$inferSelect;

function toSettingsDto(row: SettingsRow | undefined, companyId: string): AccountingSettingsDto {
  const draft: AccountingDraft =
    row === undefined
      ? {
          configuration: '',
          targetName: '',
          startDate: '',
          bankSource: 'unselected',
          cashSource: 'unselected',
        }
      : normalizeAccountingDraft(row.definition);

  return {
    ...draft,
    revision: row?.revision ?? 0,
    sourceInstanceId: accountingSourceInstanceId(companyId),
    status: 'not_connected',
  };
}

function toPackageDto(row: PackageRow): AccountingPackageDto {
  const snapshot = row.snapshot as {
    warnings?: unknown;
    state?: unknown;
    period?: { from?: unknown; to?: unknown };
  };

  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    from:
      typeof snapshot.period?.from === 'string' ? snapshot.period.from : String(row.periodFrom),
    to: typeof snapshot.period?.to === 'string' ? snapshot.period.to : String(row.periodTo),
    eventCount: row.eventCount,
    contentHash: row.contentHash,
    state: 'prepared',
    warnings: Array.isArray(snapshot.warnings)
      ? snapshot.warnings.filter((item): item is string => typeof item === 'string')
      : [],
  };
}

async function loadSettingsRow(
  db: Database,
  companyId: string,
): Promise<SettingsRow | undefined> {
  const rows = await db
    .select()
    .from(accountingExchangeSettings)
    .where(eq(accountingExchangeSettings.companyId, companyId))
    .limit(1);

  return rows[0];
}

export async function getAccountingSettings(
  db: Database,
  companyId: string,
): Promise<AccountingSettingsDto> {
  return toSettingsDto(await loadSettingsRow(db, companyId), companyId);
}

export interface AccountingContextDto {
  readonly settings: AccountingSettingsDto;
  readonly packages: readonly AccountingPackageDto[];
  readonly limitations: readonly string[];
}

export async function getAccountingContext(
  db: Database,
  companyId: string,
): Promise<AccountingContextDto> {
  const packages = await db
    .select()
    .from(accountingExchangePackages)
    .where(eq(accountingExchangePackages.companyId, companyId))
    .orderBy(desc(accountingExchangePackages.createdAt), desc(accountingExchangePackages.id))
    .limit(100);

  return {
    settings: await getAccountingSettings(db, companyId),
    packages: packages.map(toPackageDto),
    limitations: accountingLimitations(),
  };
}

export interface SaveAccountingSettingsInput {
  readonly revision: number;
  readonly draft: unknown;
}

export async function saveAccountingSettings(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly input: SaveAccountingSettingsInput;
  },
): Promise<AccountingSettingsDto> {
  const draft = normalizeAccountingDraft(params.input.draft);
  const current = await loadSettingsRow(db, params.companyId);
  const revision = current?.revision ?? 0;

  if (revision !== params.input.revision) {
    throw new AppError(
      'VERSION_CONFLICT',
      `Настройки изменились: ожидается revision ${revision}, передана ${params.input.revision}`,
      409,
    );
  }

  const now = new Date();

  try {
    if (current === undefined) {
      const rows = await db
        .insert(accountingExchangeSettings)
        .values({
          companyId: params.companyId,
          revision: 1,
          definition: draft as unknown as Record<string, unknown>,
          status: 'not_connected',
          updatedAt: now,
        })
        .returning();
      const inserted = rows[0];

      if (inserted === undefined) throw new Error('Не удалось сохранить настройки обмена');
      await writeAudit(db, {
        companyId: params.companyId,
        actorUserId: params.userId,
        action: 'accounting.settings_saved',
        entity: 'accounting_exchange_settings',
        entityId: inserted.id,
        metadata: { revision: inserted.revision },
      });

      return toSettingsDto(inserted, params.companyId);
    }

    const rows = await db
      .update(accountingExchangeSettings)
      .set({
        revision: current.revision + 1,
        definition: draft as unknown as Record<string, unknown>,
        status: 'not_connected',
        updatedAt: now,
      })
      .where(
        and(
          eq(accountingExchangeSettings.id, current.id),
          eq(accountingExchangeSettings.revision, current.revision),
        ),
      )
      .returning();
    const updated = rows[0];

    if (updated === undefined) {
      throw new AppError('VERSION_CONFLICT', 'Настройки изменились. Обновите страницу', 409);
    }

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'accounting.settings_saved',
      entity: 'accounting_exchange_settings',
      entityId: updated.id,
      metadata: { revision: updated.revision },
    });

    return toSettingsDto(updated, params.companyId);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError('VERSION_CONFLICT', 'Настройки изменились. Обновите страницу', 409);
    }
    throw error;
  }
}

export interface BuildAccountingPackageInput {
  readonly requestId: string;
  readonly revision: number;
  readonly from: string;
  readonly to: string;
}

function validatePeriod(input: BuildAccountingPackageInput, startDate: string): void {
  assertCalendarDate(input.from, 'Начало периода');
  assertCalendarDate(input.to, 'Конец периода');

  if (input.to < input.from) {
    throw new AppError('VALIDATION_ERROR', 'Конец периода должен быть не раньше начала', 422);
  }
  if (startDate.length > 0 && input.from < startDate) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Начало периода раньше настроенной даты начала обмена',
      422,
    );
  }
}

export async function buildAccountingPackage(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly input: BuildAccountingPackageInput;
  },
): Promise<{ package: AccountingPackageDto; created: boolean }> {
  const settingsRow = await loadSettingsRow(db, params.companyId);
  const settings = toSettingsDto(settingsRow, params.companyId);

  if (settingsRow === undefined || settings.revision !== params.input.revision) {
    throw new AppError(
      'VERSION_CONFLICT',
      'Настройки обмена изменились: обновите контекст и повторите подготовку',
      409,
    );
  }

  validatePeriod(params.input, settings.startDate);

  const requestHash = sha256Hex(
    canonicalJson({
      from: params.input.from,
      to: params.input.to,
      revision: params.input.revision,
    }),
  );

  const existingRows = await db
    .select()
    .from(accountingExchangePackages)
    .where(
      and(
        eq(accountingExchangePackages.companyId, params.companyId),
        eq(accountingExchangePackages.requestId, params.input.requestId),
      ),
    )
    .limit(1);
  const existing = existingRows[0];

  if (existing !== undefined) {
    if (existing.requestHash !== requestHash) {
      throw new ConflictError('Этот requestId уже использован с другим периодом или revision');
    }

    return { package: toPackageDto(existing), created: false };
  }

  const draft = normalizeAccountingDraft(settingsRow.definition);
  const { start, endExclusive } = periodRange(params.input.from, params.input.to);
  const bundle = await loadAccountingFacts(db, {
    companyId: params.companyId,
    from: params.input.from,
    to: params.input.to,
    draft,
    start,
    endExclusive,
  });

  const generatedAt = new Date().toISOString();
  const snapshot: Record<string, unknown> = {
    format: ACCOUNTING_SNAPSHOT_FORMAT,
    schemaVersion: 1,
    state: 'prepared',
    compatibleOneCAdapter: null,
    importedIntoOneC: false,
    sourceInstanceId: settings.sourceInstanceId,
    organization: bundle.organization,
    settings,
    period: { from: params.input.from, to: params.input.to, timeZone: ACCOUNTING_TIME_ZONE },
    generatedAt,
    warnings: bundle.warnings,
    events: bundle.events,
    fiscalEvidence: bundle.fiscalEvidence,
    taxRegisterStatus: 'not_confirmed',
    originalFilesIncluded: false,
  };
  const contentHash = sha256Hex(canonicalJson(snapshot));

  let inserted: PackageRow | undefined;

  try {
    const rows = await db
      .insert(accountingExchangePackages)
      .values({
        companyId: params.companyId,
        requestId: params.input.requestId,
        requestHash,
        contentHash,
        eventCount: bundle.events.length,
        periodFrom: params.input.from,
        periodTo: params.input.to,
        snapshot,
        createdBy: params.userId,
      })
      .onConflictDoNothing({
        target: [accountingExchangePackages.companyId, accountingExchangePackages.requestId],
      })
      .returning();
    inserted = rows[0];
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }

  if (inserted === undefined) {
    const savedRows = await db
      .select()
      .from(accountingExchangePackages)
      .where(
        and(
          eq(accountingExchangePackages.companyId, params.companyId),
          eq(accountingExchangePackages.requestId, params.input.requestId),
        ),
      )
      .limit(1);
    const saved = savedRows[0];

    if (saved === undefined || saved.requestHash !== requestHash) {
      throw new AppError(
        'VERSION_CONFLICT',
        'Пакет с этим requestId уже создан с другими параметрами',
        409,
      );
    }

    return { package: toPackageDto(saved), created: false };
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'accounting.package_created',
    entity: 'accounting_exchange_package',
    entityId: inserted.id,
    metadata: {
      packageId: inserted.id,
      eventCount: inserted.eventCount,
      periodFrom: params.input.from,
      periodTo: params.input.to,
      revision: params.input.revision,
    },
  });

  return { package: toPackageDto(inserted), created: true };
}

export interface AccountingPackageDetail {
  readonly package: AccountingPackageDto;
  readonly snapshot: Record<string, unknown>;
}

export async function getAccountingPackage(
  db: Database,
  companyId: string,
  packageId: string,
): Promise<AccountingPackageDetail> {
  const rows = await db
    .select()
    .from(accountingExchangePackages)
    .where(
      and(
        eq(accountingExchangePackages.id, packageId),
        eq(accountingExchangePackages.companyId, companyId),
      ),
    )
    .limit(1);
  const row = rows[0];

  if (row === undefined) throw new NotFoundError('Пакет обмена не найден');

  return { package: toPackageDto(row), snapshot: row.snapshot };
}

export interface AccountingPackageDownload {
  readonly filename: string;
  readonly content: string;
  readonly contentHash: string;
}

/** Скачивание immutable-пакета с проверкой content_hash перед выдачей. */
export async function downloadAccountingPackage(
  db: Database,
  params: { readonly companyId: string; readonly userId: string; readonly packageId: string },
): Promise<AccountingPackageDownload> {
  const rows = await db
    .select()
    .from(accountingExchangePackages)
    .where(
      and(
        eq(accountingExchangePackages.id, params.packageId),
        eq(accountingExchangePackages.companyId, params.companyId),
      ),
    )
    .limit(1);
  const row = rows[0];

  if (row === undefined) throw new NotFoundError('Пакет обмена не найден');

  const content = canonicalJson(row.snapshot);
  const actualHash = sha256Hex(content);

  if (actualHash !== row.contentHash) {
    throw new AppError(
      'ACCOUNTING_PACKAGE_INTEGRITY',
      'Контрольная сумма пакета не совпадает. Скачивание остановлено.',
      409,
    );
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'accounting.package_downloaded',
    entity: 'accounting_exchange_package',
    entityId: row.id,
    metadata: { packageId: row.id, eventCount: row.eventCount },
  });

  return {
    filename: `autopartsdemo-accounting-${row.id}.json`,
    content,
    contentHash: row.contentHash,
  };
}

/** Загрузка организации используется в тестах/диагностике контекста. */
export async function loadAccountingCompany(
  db: Database,
  companyId: string,
): Promise<{ name: string; inn: string | null; fullName: string | null } | null> {
  const rows = await db.select().from(companies).where(eq(companies.id, companyId)).limit(1);
  const company = rows[0];

  return company === undefined
    ? null
    : { name: company.name, inn: company.inn, fullName: company.fullName };
}
