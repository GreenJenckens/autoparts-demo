import { randomUUID } from 'node:crypto';

import { AppError, ConflictError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import {
  CATALOG_SUPPLIER_IDS,
  priceImportVersions,
  priceImportedOffers,
  priceReceivedFiles,
  supplierPriceSources,
} from '@autopartsdemo/db';
import { and, desc, eq, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../../lib/db.js';
import { writeAudit } from '../audit.js';
import {
  MAX_PRICE_FILE_BYTES,
  MAX_PREVIEW_ROWS,
  PRICE_IMPORT_PARSER_VERSION,
  PriceFileError,
  failPriceFile,
  type PriceDelimiter,
  type PriceEncoding,
  type PriceFormat,
} from './limits.js';
import { createPriceMappingCursor, type PriceMapping } from './mapping.js';
import { streamPriceFile } from './parsers.js';
import { readPriceFile, writePriceFile } from './storage.js';

export interface PriceSourceDto {
  readonly id: string;
  readonly supplierId: string;
  readonly name: string;
  readonly kind: 'manual' | 'url';
  readonly channel: PriceSourceChannel;
  readonly automaticImport: boolean;
  readonly mailSenders: readonly string[] | null;
  readonly mailSubjectFilter: string | null;
  readonly mailFilenameFilter: string | null;
  readonly lastMailAt: string | null;
  readonly url: string | null;
  readonly enabled: boolean;
  readonly mapping: Record<string, unknown> | null;
  readonly activeVersionId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PriceFileDto {
  readonly id: string;
  readonly sourceId: string;
  readonly filename: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly kind: 'manual' | 'url';
  readonly status: string;
  readonly errorMessage: string | null;
  readonly createdAt: string;
}

export interface PriceVersionDto {
  readonly id: string;
  readonly sourceId: string;
  readonly fileId: string | null;
  readonly parserVersion: string;
  readonly rowCount: number;
  readonly errorCount: number;
  readonly status: string;
  readonly activatedAt: string | null;
  readonly createdAt: string;
}

export interface PriceImportedOfferDto {
  readonly id: string;
  readonly brand: string;
  readonly article: string;
  readonly priceKopecks: number;
  readonly currency: string;
  readonly deliveryDays: number | null;
  readonly quantity: number | null;
}

export interface PricePreviewDto {
  readonly parserVersion: string;
  readonly format: string;
  readonly encoding: string;
  readonly delimiter: string | null;
  readonly sheet: string | null;
  readonly columns: readonly string[];
  readonly totalDataRows: number;
  readonly validCount: number;
  readonly errorCount: number;
  readonly rows: readonly PriceImportedOfferDto[];
  readonly errors: readonly { readonly row: number; readonly field: string; readonly message: string }[];
}

export type PriceSourceChannel = 'manual' | 'url' | 'mail';

type SourceRow = typeof supplierPriceSources.$inferSelect;
type FileRow = typeof priceReceivedFiles.$inferSelect;
type VersionRow = typeof priceImportVersions.$inferSelect;

function toSourceDto(row: SourceRow): PriceSourceDto {
  return {
    id: row.id,
    supplierId: row.supplierId,
    name: row.name,
    kind: row.kind as 'manual' | 'url',
    channel: (row.channel as PriceSourceChannel) ?? 'manual',
    automaticImport: row.automaticImport,
    mailSenders: row.mailSenders ?? null,
    mailSubjectFilter: row.mailSubjectFilter ?? null,
    mailFilenameFilter: row.mailFilenameFilter ?? null,
    lastMailAt: row.lastMailAt === null ? null : row.lastMailAt.toISOString(),
    url: row.url,
    enabled: row.enabled,
    mapping: row.mapping ?? null,
    activeVersionId: row.activeVersionId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toFileDto(row: FileRow): PriceFileDto {
  return {
    id: row.id,
    sourceId: row.sourceId,
    filename: row.filename,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    kind: row.kind as 'manual' | 'url',
    status: row.status,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
  };
}

function toVersionDto(row: VersionRow): PriceVersionDto {
  return {
    id: row.id,
    sourceId: row.sourceId,
    fileId: row.fileId,
    parserVersion: row.parserVersion,
    rowCount: row.rowCount,
    errorCount: row.errorCount,
    status: row.status,
    activatedAt: row.activatedAt === null ? null : row.activatedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export function assertSupplierId(supplierId: string): string {
  if (!(CATALOG_SUPPLIER_IDS as readonly string[]).includes(supplierId)) {
    throw new ValidationError('Неизвестный поставщик для импорта прайса');
  }

  return supplierId;
}

async function loadSource(
  db: Database,
  companyId: string,
  sourceId: string,
): Promise<SourceRow> {
  const rows = await db
    .select()
    .from(supplierPriceSources)
    .where(
      and(eq(supplierPriceSources.id, sourceId), eq(supplierPriceSources.companyId, companyId)),
    )
    .limit(1);
  const source = rows[0];

  if (source === undefined) throw new NotFoundError('Источник прайса не найден');

  return source;
}

async function loadFile(
  db: Database,
  companyId: string,
  sourceId: string,
  fileId: string,
): Promise<FileRow> {
  const rows = await db
    .select()
    .from(priceReceivedFiles)
    .where(
      and(
        eq(priceReceivedFiles.id, fileId),
        eq(priceReceivedFiles.sourceId, sourceId),
        eq(priceReceivedFiles.companyId, companyId),
      ),
    )
    .limit(1);
  const file = rows[0];

  if (file === undefined) throw new NotFoundError('Файл прайса не найден');

  return file;
}

export async function listPriceSources(
  db: Database,
  companyId: string,
  supplierId?: string,
): Promise<readonly PriceSourceDto[]> {
  const conditions = [eq(supplierPriceSources.companyId, companyId)];

  if (supplierId !== undefined) {
    conditions.push(eq(supplierPriceSources.supplierId, supplierId));
  }

  const rows = await db
    .select()
    .from(supplierPriceSources)
    .where(and(...conditions))
    .orderBy(desc(supplierPriceSources.createdAt));

  return rows.map(toSourceDto);
}

export interface SavePriceSourceInput {
  readonly supplierId: string;
  readonly name: string;
  readonly kind: 'manual' | 'url';
  readonly channel?: PriceSourceChannel;
  readonly automaticImport?: boolean;
  readonly mailSenders?: readonly string[] | null;
  readonly mailSubjectFilter?: string | null;
  readonly mailFilenameFilter?: string | null;
  readonly url?: string | null;
  readonly enabled?: boolean;
  readonly mapping?: Record<string, unknown> | null;
}

function validateSourceFields(input: {
  readonly name: string;
  readonly kind: 'manual' | 'url';
  readonly url?: string | null;
}): { name: string; url: string | null } {
  const name = input.name.trim();

  if (name.length === 0 || name.length > 200) {
    throw new ValidationError('Название источника: 1–200 символов');
  }

  if (input.kind === 'url') {
    const url = input.url?.trim() ?? '';

    if (!/^https:\/\/.+/u.test(url) || url.length > 2_000) {
      throw new ValidationError('Для источника-ссылки нужен HTTPS URL');
    }

    return { name, url };
  }

  if (input.url !== undefined && input.url !== null && input.url.trim().length > 0) {
    throw new ValidationError('Для ручного источника URL не задаётся');
  }

  return { name, url: null };
}

export interface MailSourceFields {
  readonly channel: PriceSourceChannel;
  readonly automaticImport: boolean;
  readonly mailSenders: string[] | null;
  readonly mailSubjectFilter: string | null;
  readonly mailFilenameFilter: string | null;
}

function normalizeMailSourceFields(input: {
  readonly channel?: PriceSourceChannel;
  readonly automaticImport?: boolean;
  readonly mailSenders?: readonly string[] | null;
  readonly mailSubjectFilter?: string | null;
  readonly mailFilenameFilter?: string | null;
  readonly fallback?: {
    readonly channel: PriceSourceChannel;
    readonly automaticImport: boolean;
    readonly mailSenders: readonly string[] | null;
    readonly mailSubjectFilter: string | null;
    readonly mailFilenameFilter: string | null;
  };
}): MailSourceFields {
  const source = input.fallback;
  const channel = input.channel ?? source?.channel ?? 'manual';
  const automaticImport =
    input.automaticImport ?? source?.automaticImport ?? false;
  const rawSenders =
    input.mailSenders === undefined ? (source?.mailSenders ?? null) : input.mailSenders;
  let senders: string[] | null = null;
  if (rawSenders !== null && rawSenders !== undefined) {
    if (!Array.isArray(rawSenders) || rawSenders.length === 0 || rawSenders.length > 50) {
      throw new ValidationError('Почтовые отправители: 1–50 значений');
    }
    senders = rawSenders.map((value) => {
      const text = typeof value === 'string' ? value.normalize('NFC').trim() : '';
      if (text.length === 0 || text.length > 254 || /[\u0000-\u001f\u007f]/u.test(text)) {
        throw new ValidationError('Отправитель: непустая строка до 254 символов');
      }
      return text;
    });
  }
  const subject =
    input.mailSubjectFilter === undefined
      ? (source?.mailSubjectFilter ?? null)
      : input.mailSubjectFilter;
  const filename =
    input.mailFilenameFilter === undefined
      ? (source?.mailFilenameFilter ?? null)
      : input.mailFilenameFilter;
  const subjectText = typeof subject === 'string' ? subject.normalize('NFC').trim() : '';
  const filenameText = typeof filename === 'string' ? filename.normalize('NFC').trim() : '';
  if (subject !== null && subject !== undefined && (subjectText.length === 0 || subjectText.length > 500)) {
    throw new ValidationError('Фильтр темы: непустая строка до 500 символов');
  }
  if (filename !== null && filename !== undefined && (filenameText.length === 0 || filenameText.length > 500)) {
    throw new ValidationError('Фильтр имени файла: непустая строка до 500 символов');
  }
  if (channel === 'mail') {
    if (senders === null || senders.length === 0) {
      throw new ValidationError('Для почтового источника укажите отправителей');
    }
    if (subjectText.length === 0 || filenameText.length === 0) {
      throw new ValidationError('Для почтового источника укажите фильтры темы и имени файла');
    }
  }
  if (automaticImport && channel !== 'mail') {
    throw new ValidationError('Автоимпорт доступен только для channel="mail"');
  }

  return {
    channel,
    automaticImport: channel === 'mail' ? automaticImport : false,
    mailSenders: senders,
    mailSubjectFilter: subjectText.length === 0 ? null : subjectText,
    mailFilenameFilter: filenameText.length === 0 ? null : filenameText,
  };
}

export async function createPriceSource(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly input: SavePriceSourceInput;
  },
): Promise<PriceSourceDto> {
  const supplierId = assertSupplierId(params.input.supplierId);
  const { name, url } = validateSourceFields(params.input);
  const mail = normalizeMailSourceFields(params.input);
  const now = new Date();

  try {
    const rows = await db
      .insert(supplierPriceSources)
      .values({
        companyId: params.companyId,
        supplierId,
        name,
        kind: params.input.kind,
        channel: mail.channel,
        automaticImport: mail.automaticImport,
        mailSenders: mail.mailSenders,
        mailSubjectFilter: mail.mailSubjectFilter,
        mailFilenameFilter: mail.mailFilenameFilter,
        url,
        enabled: params.input.enabled ?? true,
        mapping: params.input.mapping ?? null,
        updatedAt: now,
      })
      .returning();
    const source = rows[0];

    if (source === undefined) throw new Error('Не удалось создать источник прайса');

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'supplier_price.source_created',
      entity: 'supplier_price_source',
      entityId: source.id,
      metadata: { supplierId, kind: source.kind, channel: source.channel, automaticImport: source.automaticImport, name },
    });

    return toSourceDto(source);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('Источник с таким названием у этого поставщика уже существует');
    }

    throw error;
  }
}

export async function updatePriceSource(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly sourceId: string;
    readonly patch: {
      readonly name?: string;
      readonly kind?: 'manual' | 'url';
      readonly channel?: PriceSourceChannel;
      readonly automaticImport?: boolean;
      readonly mailSenders?: readonly string[] | null;
      readonly mailSubjectFilter?: string | null;
      readonly mailFilenameFilter?: string | null;
      readonly url?: string | null;
      readonly enabled?: boolean;
      readonly mapping?: Record<string, unknown> | null;
    };
  },
): Promise<PriceSourceDto> {
  const source = await loadSource(db, params.companyId, params.sourceId);
  const kind = params.patch.kind ?? (source.kind as 'manual' | 'url');
  const { name, url } = validateSourceFields({
    name: params.patch.name ?? source.name,
    kind,
    url: params.patch.url === undefined ? source.url : params.patch.url,
  });
  const mail = normalizeMailSourceFields({
    ...params.patch,
    fallback: {
      channel: (source.channel as PriceSourceChannel) ?? 'manual',
      automaticImport: source.automaticImport,
      mailSenders: source.mailSenders ?? null,
      mailSubjectFilter: source.mailSubjectFilter,
      mailFilenameFilter: source.mailFilenameFilter,
    },
  });
  const now = new Date();

  try {
    const rows = await db
      .update(supplierPriceSources)
      .set({
        name,
        kind,
        channel: mail.channel,
        automaticImport: mail.automaticImport,
        mailSenders: mail.mailSenders,
        mailSubjectFilter: mail.mailSubjectFilter,
        mailFilenameFilter: mail.mailFilenameFilter,
        url,
        enabled: params.patch.enabled ?? source.enabled,
        mapping: params.patch.mapping === undefined ? source.mapping : params.patch.mapping,
        updatedAt: now,
      })
      .where(eq(supplierPriceSources.id, source.id))
      .returning();
    const updated = rows[0];

    if (updated === undefined) throw new NotFoundError('Источник прайса не найден');

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'supplier_price.source_updated',
      entity: 'supplier_price_source',
      entityId: source.id,
      metadata: {
        enabled: updated.enabled,
        kind: updated.kind,
        channel: updated.channel,
        automaticImport: updated.automaticImport,
      },
    });

    return toSourceDto(updated);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('Источник с таким названием у этого поставщика уже существует');
    }

    throw error;
  }
}

export async function deletePriceSource(
  db: Database,
  params: { readonly companyId: string; readonly userId: string; readonly sourceId: string },
): Promise<void> {
  const source = await loadSource(db, params.companyId, params.sourceId);
  await db.delete(supplierPriceSources).where(eq(supplierPriceSources.id, source.id));
  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'supplier_price.source_deleted',
    entity: 'supplier_price_source',
    entityId: source.id,
    metadata: { supplierId: source.supplierId },
  });
}

export async function savePriceFile(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly sourceId: string;
    readonly fileName: string;
    readonly contentBase64: string;
  },
): Promise<PriceFileDto> {
  const source = await loadSource(db, params.companyId, params.sourceId);
  const fileName = params.fileName.trim();

  if (fileName.length === 0 || fileName.length > 255) {
    throw new ValidationError('Имя файла: 1–255 символов');
  }

  const base64 = params.contentBase64.replace(/^data:[^;]+;base64,/u, '').trim();

  if (base64.length === 0 || !/^[A-Za-z0-9+/=\r\n]+$/u.test(base64)) {
    throw new ValidationError('contentBase64 должен содержать base64-строку файла');
  }

  const bytes = Buffer.from(base64, 'base64');

  if (bytes.length === 0) {
    throw new ValidationError('Файл пуст: импортировать нечего');
  }

  if (bytes.length > MAX_PRICE_FILE_BYTES) {
    throw new AppError('PRICE_FILE_TOO_LARGE', `Файл больше ${MAX_PRICE_FILE_BYTES / 1024 / 1024} МиБ: разделите прайс`, 400);
  }

  const fileId = randomUUID();
  const stored = writePriceFile(params.companyId, fileId, fileName, bytes);
  const rows = await db
    .insert(priceReceivedFiles)
    .values({
      id: fileId,
      companyId: params.companyId,
      sourceId: source.id,
      filename: fileName,
      sizeBytes: stored.sizeBytes,
      sha256: stored.sha256,
      storageKey: stored.storageKey,
      kind: source.kind,
      status: 'received',
    })
    .returning();
  const file = rows[0];

  if (file === undefined) throw new Error('Не удалось сохранить файл прайса');

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'supplier_price.file_received',
    entity: 'price_received_file',
    entityId: file.id,
    metadata: { sourceId: source.id, sizeBytes: file.sizeBytes, sha256: file.sha256.slice(0, 12) },
  });

  return toFileDto(file);
}

interface ParsedPreview {
  readonly preview: PricePreviewDto;
}

function parseOptionsFromMapping(mapping: PriceMapping) {
  return {
    format: mapping.format as PriceFormat | undefined,
    encoding: mapping.encoding as PriceEncoding | undefined,
    delimiter: mapping.delimiter as PriceDelimiter | undefined,
    sheet: mapping.sheet ?? null,
    xmlPath: mapping.xmlPath ?? null,
    htmlTable: mapping.htmlTable ?? null,
  };
}

async function markStoredFileError(db: Database, fileId: string, message: string): Promise<void> {
  await db
    .update(priceReceivedFiles)
    .set({ status: 'error', errorMessage: message.slice(0, 2_000) })
    .where(eq(priceReceivedFiles.id, fileId));
}

/**
 * Bounded preview: читает шапку и не более MAX_PREVIEW_ROWS непустых data-строк.
 * Полный лист (85k строк) не материализуется; счётчики относятся к просмотренному окну.
 */
async function previewStoredFile(
  db: Database,
  companyId: string,
  sourceId: string,
  fileId: string,
  mapping: PriceMapping,
): Promise<ParsedPreview> {
  const file = await loadFile(db, companyId, sourceId, fileId);
  const bytes = readPriceFile(file.storageKey);
  const cursor = createPriceMappingCursor(mapping);
  const previewOffers: PriceImportedOfferDto[] = [];

  try {
    const info = await streamPriceFile(bytes, file.filename, parseOptionsFromMapping(mapping), async (row, rowIndex) => {
      const result = cursor.consume(row, rowIndex);
      if (result?.offer !== undefined && previewOffers.length < MAX_PREVIEW_ROWS) {
        previewOffers.push({
          id: `${file.id}:${cursor.validCount}`,
          brand: result.offer.brand,
          article: result.offer.article,
          priceKopecks: result.offer.priceKopecks,
          currency: 'RUB',
          deliveryDays: result.offer.deliveryDays,
          quantity: result.offer.quantity,
        });
      }
      // Достаточно шапки + первых MAX_PREVIEW_ROWS непустых data-строк.
      return cursor.totalDataRows >= MAX_PREVIEW_ROWS ? false : undefined;
    });
    if (info.scannedRows === 0) {
      failPriceFile('Файл не содержит строк.');
    }
    cursor.finish();

    return {
      preview: {
        parserVersion: PRICE_IMPORT_PARSER_VERSION,
        format: info.format,
        encoding: info.encoding,
        delimiter: info.delimiter,
        sheet: info.sheet,
        columns: cursor.columns,
        totalDataRows: cursor.totalDataRows,
        validCount: cursor.validCount,
        errorCount: cursor.errorCount,
        rows: previewOffers,
        errors: cursor.errors,
      },
    };
  } catch (error) {
    if (error instanceof PriceFileError) {
      await markStoredFileError(db, file.id, error.message);
      throw new AppError('PRICE_FILE_INVALID', error.message, 400);
    }

    throw error;
  }
}

export async function previewPriceFile(
  db: Database,
  params: {
    readonly companyId: string;
    readonly sourceId: string;
    readonly fileId: string;
    readonly mapping: PriceMapping;
  },
): Promise<PricePreviewDto> {
  const parsed = await previewStoredFile(
    db,
    params.companyId,
    params.sourceId,
    params.fileId,
    params.mapping,
  );

  await db
    .update(priceReceivedFiles)
    .set({ status: 'parsed', errorMessage: null })
    .where(eq(priceReceivedFiles.id, params.fileId));

  return parsed.preview;
}

/**
 * Потоковый импорт версии: строки читаются по одной, валидные offer'ы вставляются
 * батчами по 1000. Все строки в памяти не удерживаются; при ошибке версия удаляется.
 */
export async function createPriceImportVersion(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly sourceId: string;
    readonly fileId: string;
    readonly mapping: PriceMapping;
  },
): Promise<PriceVersionDto> {
  const source = await loadSource(db, params.companyId, params.sourceId);
  const file = await loadFile(db, params.companyId, params.sourceId, params.fileId);
  const bytes = readPriceFile(file.storageKey);
  const cursor = createPriceMappingCursor(params.mapping);
  const initialRows = await db
    .insert(priceImportVersions)
    .values({
      companyId: params.companyId,
      sourceId: source.id,
      fileId: params.fileId,
      mapping: params.mapping as unknown as Record<string, unknown>,
      parserVersion: PRICE_IMPORT_PARSER_VERSION,
      rowCount: 0,
      errorCount: 0,
      status: 'preview',
      createdBy: params.userId,
    })
    .returning();
  const version = initialRows[0];

  if (version === undefined) throw new Error('Не удалось создать версию прайса');

  const BATCH_SIZE = 1_000;
  let batch: Array<{
    companyId: string;
    versionId: string;
    brand: string;
    article: string;
    priceKopecks: number;
    currency: 'RUB';
    deliveryDays: number | null;
    quantity: number | null;
    raw: Record<string, string>;
  }> = [];

  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const values = batch;
    batch = [];
    await db.transaction(async (tx) => {
      await tx.insert(priceImportedOffers).values(values);
    });
  };

  try {
    await streamPriceFile(bytes, file.filename, parseOptionsFromMapping(params.mapping), async (row, rowIndex) => {
      const result = cursor.consume(row, rowIndex);
      if (result?.offer !== undefined) {
        const offer = result.offer;
        batch.push({
          companyId: params.companyId,
          versionId: version.id,
          brand: offer.brand.slice(0, 200),
          article: offer.article.slice(0, 200),
          priceKopecks: offer.priceKopecks,
          currency: 'RUB',
          deliveryDays: offer.deliveryDays,
          quantity: offer.quantity,
          raw: offer.raw,
        });
        if (batch.length >= BATCH_SIZE) await flush();
      }
      return undefined;
    });
    await flush();
    cursor.finish();

    if (cursor.validCount === 0) {
      throw new AppError(
        'PRICE_IMPORT_EMPTY',
        'В файле нет валидных строк для версии: проверьте mapping и ошибки preview',
        409,
      );
    }

    const updatedRows = await db
      .update(priceImportVersions)
      .set({
        rowCount: cursor.validCount,
        errorCount: cursor.errorCount,
      })
      .where(eq(priceImportVersions.id, version.id))
      .returning();
    const updated = updatedRows[0];

    if (updated === undefined) throw new Error('Не удалось обновить версию прайса');

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'supplier_price.version_created',
      entity: 'price_import_version',
      entityId: updated.id,
      metadata: {
        sourceId: source.id,
        fileId: params.fileId,
        rowCount: updated.rowCount,
        errorCount: updated.errorCount,
      },
    });

    return toVersionDto(updated);
  } catch (error) {
    await db.delete(priceImportVersions).where(eq(priceImportVersions.id, version.id));

    if (error instanceof PriceFileError) {
      await markStoredFileError(db, file.id, error.message);
      throw new AppError('PRICE_FILE_INVALID', error.message, 400);
    }

    throw error;
  }
}

export async function activatePriceImportVersion(
  db: Database,
  params: { readonly companyId: string; readonly userId: string; readonly versionId: string },
): Promise<PriceVersionDto> {
  const rows = await db
    .select()
    .from(priceImportVersions)
    .where(
      and(
        eq(priceImportVersions.id, params.versionId),
        eq(priceImportVersions.companyId, params.companyId),
      ),
    )
    .limit(1);
  const target = rows[0];

  if (target === undefined) throw new NotFoundError('Версия прайса не найдена');
  if (target.status === 'active') return toVersionDto(target);

  const activated = await db.transaction(async (tx) => {
    // Блокируем источник: активация двух версий одновременно невозможна.
    await tx
      .select({ id: supplierPriceSources.id })
      .from(supplierPriceSources)
      .where(eq(supplierPriceSources.id, target.sourceId))
      .for('update');

    await tx
      .update(priceImportVersions)
      .set({ status: 'archived' })
      .where(
        and(
          eq(priceImportVersions.sourceId, target.sourceId),
          eq(priceImportVersions.status, 'active'),
        ),
      );

    const updatedRows = await tx
      .update(priceImportVersions)
      .set({ status: 'active', activatedAt: new Date() })
      .where(eq(priceImportVersions.id, target.id))
      .returning();
    const updated = updatedRows[0];

    if (updated === undefined) throw new NotFoundError('Версия прайса не найдена');

    await tx
      .update(supplierPriceSources)
      .set({ activeVersionId: updated.id, updatedAt: new Date() })
      .where(eq(supplierPriceSources.id, target.sourceId));

    return updated;
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'supplier_price.version_activated',
    entity: 'price_import_version',
    entityId: activated.id,
    metadata: { sourceId: activated.sourceId, rowCount: activated.rowCount },
  });

  return toVersionDto(activated);
}

export async function listPriceImportVersions(
  db: Database,
  companyId: string,
  sourceId: string,
): Promise<readonly PriceVersionDto[]> {
  await loadSource(db, companyId, sourceId);
  const rows = await db
    .select()
    .from(priceImportVersions)
    .where(
      and(
        eq(priceImportVersions.companyId, companyId),
        eq(priceImportVersions.sourceId, sourceId),
      ),
    )
    .orderBy(desc(priceImportVersions.createdAt));

  return rows.map(toVersionDto);
}

export async function listPriceVersionOffers(
  db: Database,
  companyId: string,
  versionId: string,
  pagination: { readonly limit: number; readonly offset: number },
): Promise<{
  items: readonly PriceImportedOfferDto[];
  total: number;
  version: PriceVersionDto;
}> {
  const versionRows = await db
    .select()
    .from(priceImportVersions)
    .where(
      and(
        eq(priceImportVersions.id, versionId),
        eq(priceImportVersions.companyId, companyId),
      ),
    )
    .limit(1);
  const version = versionRows[0];

  if (version === undefined) throw new NotFoundError('Версия прайса не найдена');

  const rows = await db
    .select()
    .from(priceImportedOffers)
    .where(
      and(
        eq(priceImportedOffers.companyId, companyId),
        eq(priceImportedOffers.versionId, versionId),
      ),
    )
    .orderBy(priceImportedOffers.article)
    .limit(pagination.limit)
    .offset(pagination.offset);

  const countRows = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(priceImportedOffers)
    .where(
      and(
        eq(priceImportedOffers.companyId, companyId),
        eq(priceImportedOffers.versionId, versionId),
      ),
    );

  return {
    items: rows.map((row) => ({
      id: row.id,
      brand: row.brand,
      article: row.article,
      priceKopecks: row.priceKopecks,
      currency: row.currency,
      deliveryDays: row.deliveryDays,
      quantity: row.quantity,
    })),
    total: countRows[0]?.total ?? 0,
    version: toVersionDto(version),
  };
}
