import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { AppError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import {
  ENTITY_TEMPLATE_CODES,
  printDocuments,
  printTemplates,
  type Database,
  type DocumentEntityType,
  type DocumentFormat,
  type PrintDocument,
  type PrintTemplate,
} from '@autopartsdemo/db';
import { and, asc, desc, eq } from 'drizzle-orm';

import { writeAudit } from '../audit.js';
import { createDocumentRenderer, type DocumentRenderer, RenderFailedError } from './render.js';
import { buildDocumentSnapshot } from './snapshot.js';
import {
  documentRelativePath,
  removeDocumentFile,
  resolveStoredPath,
  writeDocumentFile,
} from './storage.js';

export interface DocumentActor {
  readonly companyId: string;
  readonly userId: string;
  readonly canSeePurchase: boolean;
}

export interface CreateDocumentInput {
  readonly templateCode: string;
  readonly entityType: DocumentEntityType;
  readonly entityId?: string;
  readonly format: DocumentFormat;
  readonly params?: Record<string, unknown>;
}

export interface PrintDocumentDto {
  readonly id: string;
  readonly number: number;
  readonly templateCode: string;
  readonly templateName?: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly format: string;
  readonly status: string;
  readonly fileSha256: string | null;
  readonly fileSize: number | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
}

const CONTENT_TYPES: Readonly<Record<DocumentFormat, string>> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function toDto(row: PrintDocument, templateName?: string): PrintDocumentDto {
  return {
    id: row.id,
    number: row.number,
    templateCode: row.templateCode,
    ...(templateName === undefined ? {} : { templateName }),
    entityType: row.entityType,
    entityId: row.entityId,
    format: row.format,
    status: row.status,
    fileSha256: row.fileSha256,
    fileSize: row.fileSize,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Каталог 56 форм. */
export async function listDocumentTemplates(db: Database): Promise<PrintTemplate[]> {
  return db.select().from(printTemplates).orderBy(asc(printTemplates.code));
}

async function requireTemplate(db: Database, code: string): Promise<PrintTemplate> {
  const rows = await db.select().from(printTemplates).where(eq(printTemplates.code, code)).limit(1);
  const template = rows[0];

  if (template === undefined) {
    throw new NotFoundError(`Форма ${code} не найдена в каталоге`);
  }

  return template;
}

/** Выпуск документа: снимок → рендер → файл → запись БД. */
export async function createPrintDocument(
  db: Database,
  actor: DocumentActor,
  input: CreateDocumentInput,
  renderer: DocumentRenderer = createDocumentRenderer(),
): Promise<PrintDocumentDto> {
  const template = await requireTemplate(db, input.templateCode);

  if (template.status !== 'implemented') {
    throw new AppError(
      'TEMPLATE_NOT_IMPLEMENTED',
      `Форма ${template.code} «${template.name}» ещё не реализована (статус: ${template.status})`,
      400,
    );
  }

  if (!template.formats.includes(input.format)) {
    throw new AppError(
      'FORMAT_NOT_SUPPORTED',
      `Форма ${template.code} не поддерживает формат ${input.format}`,
      400,
    );
  }

  const allowedCodes = ENTITY_TEMPLATE_CODES[input.entityType];
  if (!allowedCodes.includes(input.templateCode)) {
    throw new AppError(
      'TEMPLATE_ENTITY_MISMATCH',
      `Форма ${input.templateCode} не выпускается по основанию «${input.entityType}»`,
      400,
    );
  }

  const built = await buildDocumentSnapshot(db, {
    companyId: actor.companyId,
    templateCode: template.code,
    templateName: template.name,
    templateBase: template.base,
    entityType: input.entityType,
    ...(input.entityId === undefined ? {} : { entityId: input.entityId }),
    ...(input.params === undefined ? {} : { params: input.params }),
    canSeePurchase: actor.canSeePurchase,
  });

  const documentId = randomUUID();
  let rendered: Buffer;
  let stored;

  try {
    rendered = await renderer.render(input.format, {
      templateCode: template.code,
      templateName: template.name,
      snapshot: built.snapshot,
    });
    stored = writeDocumentFile(actor.companyId, documentId, input.format, rendered);
  } catch (error) {
    const message =
      error instanceof RenderFailedError
        ? error.message
        : `Не удалось сформировать документ: ${error instanceof Error ? error.message : String(error)}`;

    const failedRows = await db
      .insert(printDocuments)
      .values({
        id: documentId,
        companyId: actor.companyId,
        templateCode: template.code,
        entityType: input.entityType,
        entityId: built.entityId,
        format: input.format,
        status: 'failed',
        snapshot: built.snapshot,
        errorMessage: message.slice(0, 2_000),
        createdBy: actor.userId,
      })
      .returning();

    await writeAudit(db, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      action: 'document.render_failed',
      entity: 'print_document',
      entityId: failedRows[0]?.id ?? null,
      metadata: { templateCode: template.code, format: input.format, reason: message.slice(0, 500) },
    });

    throw new AppError('RENDER_FAILED', message, 500);
  }

  let row: PrintDocument;

  try {
    const inserted = await db
      .insert(printDocuments)
      .values({
        id: documentId,
        companyId: actor.companyId,
        templateCode: template.code,
        entityType: input.entityType,
        entityId: built.entityId,
        format: input.format,
        status: 'ready',
        snapshot: built.snapshot,
        filePath: stored.relativePath,
        fileSha256: stored.sha256,
        fileSize: stored.size,
        createdBy: actor.userId,
      })
      .returning();

    const created = inserted[0];
    if (created === undefined) {
      throw new Error('Запись документа не создана');
    }
    row = created;
  } catch (error) {
    removeDocumentFile(stored.relativePath);
    throw error;
  }

  await writeAudit(db, {
    companyId: actor.companyId,
    actorUserId: actor.userId,
    action: 'document.created',
    entity: 'print_document',
    entityId: row.id,
    metadata: {
      templateCode: template.code,
      format: input.format,
      entityType: input.entityType,
      entityId: built.entityId,
      sha256: stored.sha256,
    },
  });

  return toDto(row, template.name);
}

export async function listPrintDocuments(
  db: Database,
  companyId: string,
  filters: { entityType?: DocumentEntityType; entityId?: string; limit?: number },
): Promise<PrintDocumentDto[]> {
  const conditions = [eq(printDocuments.companyId, companyId)];

  if (filters.entityType !== undefined) {
    conditions.push(eq(printDocuments.entityType, filters.entityType));
  }

  if (filters.entityId !== undefined) {
    conditions.push(eq(printDocuments.entityId, filters.entityId));
  }

  const limit = filters.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new ValidationError('limit должен быть целым числом от 1 до 200');
  }

  const rows = await db
    .select()
    .from(printDocuments)
    .where(and(...conditions))
    .orderBy(desc(printDocuments.createdAt))
    .limit(limit);

  return rows.map((row) => toDto(row));
}

async function requireDocument(
  db: Database,
  companyId: string,
  id: string,
): Promise<PrintDocument> {
  const rows = await db
    .select()
    .from(printDocuments)
    .where(and(eq(printDocuments.id, id), eq(printDocuments.companyId, companyId)))
    .limit(1);

  const row = rows[0];

  if (row === undefined) {
    throw new NotFoundError('Документ не найден');
  }

  return row;
}

export async function getPrintDocument(
  db: Database,
  companyId: string,
  id: string,
): Promise<PrintDocumentDto> {
  return toDto(await requireDocument(db, companyId, id));
}

export interface DocumentFilePayload {
  readonly buffer: Buffer;
  readonly contentType: string;
  readonly fileName: string;
}

export async function readPrintDocumentFile(
  db: Database,
  companyId: string,
  id: string,
): Promise<DocumentFilePayload> {
  const row = await requireDocument(db, companyId, id);

  if (row.status !== 'ready' || row.filePath === null) {
    throw new AppError('DOCUMENT_NOT_READY', 'Документ не готов: файл отсутствует', 409);
  }

  const absolutePath = resolveStoredPath(row.filePath);
  const buffer = await readFile(absolutePath);
  const format = row.format as DocumentFormat;

  return {
    buffer,
    contentType: CONTENT_TYPES[format] ?? 'application/octet-stream',
    fileName: `PA-${row.templateCode}-${row.number}.${row.format}`,
  };
}

/** Повторная печать: тот же файл и SHA-256, без перерендера. */
export async function reprintPrintDocument(
  db: Database,
  companyId: string,
  id: string,
  actorUserId: string,
): Promise<PrintDocumentDto> {
  const row = await requireDocument(db, companyId, id);

  if (row.status !== 'ready') {
    throw new AppError('DOCUMENT_NOT_READY', 'Документ не готов к повторной печати', 409);
  }

  await writeAudit(db, {
    companyId,
    actorUserId,
    action: 'document.reprinted',
    entity: 'print_document',
    entityId: row.id,
    metadata: { templateCode: row.templateCode, format: row.format, sha256: row.fileSha256 },
  });

  return toDto(row);
}
