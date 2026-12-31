import { readdir, stat } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';

import { createHttpTransport, type HttpTransport } from '@autopartsdemo/integrations';
import { and, eq, isNotNull, isNull, lt, or } from 'drizzle-orm';

import { fiscalReceipts, printDocuments } from '@autopartsdemo/db';

import { writeAudit } from './audit.js';
import { DOCUMENTS_ROOT } from './documents/storage.js';
import { listOutboxCandidates, sendReceipt, syncReceipt } from './fiscal-receipts.js';
import { AVITO_REFRESH_JOB_KIND, runAvitoAutoRefresh } from './avito-auto-refresh.js';
import { PRICE_MAIL_POLL_JOB_KIND, runPriceMailAutoImport } from './price-mail-auto-import.js';
import { createImapMailDriver, type MailDriver } from './price-mail/driver.js';
import { createFetchPhotoTransport } from './photo-library/transport.js';
import type { PhotoLibraryTransport } from './photo-library/transport.js';
import {
  createJobHandlerRegistry,
  type JobHandler,
  type JobHandlerRegistry,
} from './jobs.js';

/**
 * Реестр обработчиков OPS-03 + outbox фискальных чеков (10B2b).
 *
 * Здесь только честные безопасные задачи:
 * - `system.noop` — реальная задача: пишет аудит `job.processed` (проверка
 *   сквозного пути очереди, без побочных эффектов на бизнес-данные);
 * - `document.cleanup` — DRY-RUN: считает orphan-файлы в хранилище документов
 *   и пишет аудит `job.document_cleanup_dry_run`; файлы НЕ удаляются.
 *   Запрос реального удаления (`payload.dryRun = false`) честно уходит в failed.
 * - `fiscal.outbox` — отправляет pending-чеки КОМТЕТ старше N секунд без dispatch;
 *   unknown/queued не повторяются (sendReceipt сам это гарантирует).
 */

export const JOB_KIND_SYSTEM_NOOP = 'system.noop';
export const JOB_KIND_DOCUMENT_CLEANUP = 'document.cleanup';
export const JOB_KIND_FISCAL_OUTBOX = 'fiscal.outbox';
export const JOB_KIND_FISCAL_SYNC = 'fiscal.sync';
export const JOB_KIND_PRICE_MAIL_POLL = PRICE_MAIL_POLL_JOB_KIND;
export const JOB_KIND_AVITO_REFRESH = AVITO_REFRESH_JOB_KIND;

export const DEFAULT_JOB_KINDS = [
  JOB_KIND_SYSTEM_NOOP,
  JOB_KIND_DOCUMENT_CLEANUP,
  JOB_KIND_FISCAL_OUTBOX,
  JOB_KIND_FISCAL_SYNC,
  PRICE_MAIL_POLL_JOB_KIND,
  AVITO_REFRESH_JOB_KIND,
] as const;

/** Минимальный возраст pending-чека для outbox-отправки (по умолчанию 30 секунд). */
export const DEFAULT_FISCAL_OUTBOX_MIN_AGE_SECONDS = 30;

export interface DefaultJobHandlersOptions {
  /** Корень хранилища документов (в тестах можно подменить на временный каталог). */
  readonly documentsRoot?: string;
  /** Транспорт КОМТЕТ; в тестах — fake, в воркере — реальный. */
  readonly fiscalTransport?: HttpTransport;
  readonly fiscalOutboxMinAgeSeconds?: number;
  readonly fiscalOutboxLimit?: number;
  /** Fake IMAP в тестах; по умолчанию реальный IMAP-драйвер. */
  readonly priceMailDriver?: MailDriver;
  /** Алиас priceMailDriver для совместимости с вызывающим кодом. */
  readonly mailDriver?: MailDriver;
  /** Fake фото-сервера в тестах; по умолчанию реальный fetch-транспорт. */
  readonly photoTransport?: PhotoLibraryTransport;
  /** Тестовый предел объявлений; production — полный фид. */
  readonly avitoRefreshMaxRows?: number;
}

interface StoredFile {
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly size: number;
}

function normalizeRelativePath(value: string): string {
  return value.split(sep).join('/');
}

async function listFilesRecursive(rootDir: string, repoRoot: string): Promise<StoredFile[]> {
  const files: StoredFile[] = [];

  async function walk(dir: string): Promise<void> {
    let entries;

    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }

      throw error;
    }

    for (const entry of entries) {
      const absolutePath = join(dir, entry.name);

      if (entry.isDirectory()) {
        await walk(absolutePath);
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      const info = await stat(absolutePath);
      files.push({
        absolutePath,
        relativePath: normalizeRelativePath(relative(repoRoot, absolutePath)),
        size: info.size,
      });
    }
  }

  await walk(rootDir);

  return files;
}

/**
 * DRY-RUN уборки документов: orphan = файл под каталогом компании, на который
 * не ссылается ни один `print_documents.file_path`. Ничего не удаляет.
 */
async function runDocumentCleanupDryRun(
  context: Parameters<JobHandler>[0],
  documentsRoot: string,
): Promise<void> {
  const { db, job } = context;

  if (job.companyId === null) {
    throw new Error('document.cleanup требует companyId: аудит и файлы привязаны к компании');
  }

  if (job.payload['dryRun'] === false) {
    throw new Error('document.cleanup: реальное удаление не реализовано — поддерживается только dry-run');
  }

  const companyDir = resolve(documentsRoot, job.companyId);
  const documentsRootResolved = resolve(documentsRoot);

  if (!companyDir.startsWith(`${documentsRootResolved}${sep}`)) {
    throw new Error('document.cleanup: некорректный путь компании');
  }

  const repoRoot = resolve(documentsRoot, '../..');
  const files = await listFilesRecursive(companyDir, repoRoot);

  const referencedRows = await db
    .select({ filePath: printDocuments.filePath })
    .from(printDocuments)
    .where(
      and(
        eq(printDocuments.companyId, job.companyId),
        isNotNull(printDocuments.filePath),
      ),
    );

  const referenced = new Set(
    referencedRows
      .map((row) => row.filePath)
      .filter((filePath): filePath is string => typeof filePath === 'string')
      .map((filePath) => normalizeRelativePath(filePath)),
  );

  const orphans = files.filter((file) => !referenced.has(file.relativePath));
  const orphanBytes = orphans.reduce((total, file) => total + file.size, 0);
  const sample = orphans.slice(0, 5).map((file) => basename(file.absolutePath));

  await writeAudit(db, {
    companyId: job.companyId,
    actorUserId: null,
    action: 'job.document_cleanup_dry_run',
    entity: 'job',
    entityId: job.id,
    metadata: {
      dryRun: true,
      jobId: job.id,
      scannedFiles: files.length,
      orphanCount: orphans.length,
      orphanBytes,
      sample,
    },
  });

  context.logger({
    level: 'info',
    msg: 'job.document_cleanup_dry_run',
    jobId: job.id,
    dryRun: true,
    scannedFiles: files.length,
    orphanCount: orphans.length,
    orphanBytes,
  });
}

/** Обработчики по умолчанию для CLI-воркера и интеграционных тестов. */
export function createDefaultJobHandlers(
  options: DefaultJobHandlersOptions = {},
): JobHandlerRegistry {
  const documentsRoot = options.documentsRoot ?? DOCUMENTS_ROOT;

  const handlers: Record<string, JobHandler> = {
    [JOB_KIND_SYSTEM_NOOP]: async (context) => {
      const { db, job } = context;

      if (job.companyId === null) {
        throw new Error('system.noop требует companyId: аудит job.processed пишется по компании');
      }

      await writeAudit(db, {
        companyId: job.companyId,
        actorUserId: null,
        action: 'job.processed',
        entity: 'job',
        entityId: job.id,
        metadata: { jobId: job.id, kind: job.kind, attempts: job.attempts },
      });
    },
    [JOB_KIND_DOCUMENT_CLEANUP]: async (context) => {
      await runDocumentCleanupDryRun(context, documentsRoot);
    },
    [JOB_KIND_FISCAL_OUTBOX]: async (context) => {
      const { db, job, logger } = context;
      const minAgeSeconds = options.fiscalOutboxMinAgeSeconds ?? DEFAULT_FISCAL_OUTBOX_MIN_AGE_SECONDS;
      const candidates = await listOutboxCandidates(db, {
        companyId: job.companyId,
        minAgeSeconds,
        limit: options.fiscalOutboxLimit ?? 20,
        now: context.now,
      });
      const transport = options.fiscalTransport ?? createHttpTransport();

      let sent = 0;
      let failed = 0;

      for (const candidate of candidates) {
        try {
          await sendReceipt(db, {
            companyId: candidate.companyId,
            userId: null,
            receiptId: candidate.id,
            transport,
          });
          sent += 1;
        } catch (error) {
          failed += 1;
          logger({
            level: 'warn',
            msg: 'fiscal.outbox_receipt_failed',
            jobId: job.id,
            receiptId: candidate.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      const companyIds =
        job.companyId === null
          ? [...new Set(candidates.map((candidate) => candidate.companyId))]
          : [job.companyId];

      for (const companyId of companyIds) {
        await writeAudit(db, {
          companyId,
          actorUserId: null,
          action: 'job.fiscal_outbox_processed',
          entity: 'job',
          entityId: job.id,
          metadata: {
            jobId: job.id,
            scanned: candidates.length,
            sent,
            failed,
            minAgeSeconds,
          },
        });
      }

      logger({
        level: failed > 0 ? 'warn' : 'info',
        msg: 'job.fiscal_outbox_processed',
        jobId: job.id,
        scanned: candidates.length,
        sent,
        failed,
      });

      if (failed > 0) {
        throw new Error(
          `fiscal.outbox: ${failed} из ${candidates.length} pending-чеков не отправлено`,
        );
      }
    },
    [JOB_KIND_FISCAL_SYNC]: async (context) => {
      const { db, job, logger } = context;
      const nowMs = context.now.getTime();
      const staleBefore = new Date(nowMs - 60_000);
      const candidates = await db
        .select({ id: fiscalReceipts.id, companyId: fiscalReceipts.companyId })
        .from(fiscalReceipts)
        .where(
          and(
            or(eq(fiscalReceipts.status, 'queued'), eq(fiscalReceipts.status, 'unknown')),
            isNotNull(fiscalReceipts.taskId),
            or(isNull(fiscalReceipts.lastSyncedAt), lt(fiscalReceipts.lastSyncedAt, staleBefore)),
          ),
        )
        .limit(20);
      const transport = options.fiscalTransport ?? createHttpTransport();

      let synced = 0;
      let failed = 0;

      for (const candidate of candidates) {
        try {
          await syncReceipt(db, {
            companyId: candidate.companyId,
            userId: null,
            receiptId: candidate.id,
            transport,
          });
          synced += 1;
        } catch (error) {
          failed += 1;
          logger({
            level: 'warn',
            msg: 'fiscal.sync_receipt_failed',
            jobId: job.id,
            receiptId: candidate.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      const companyIds =
        job.companyId === null
          ? [...new Set(candidates.map((candidate) => candidate.companyId))]
          : [job.companyId];

      for (const companyId of companyIds) {
        await writeAudit(db, {
          companyId,
          actorUserId: null,
          action: 'job.fiscal_sync_processed',
          entity: 'job',
          entityId: job.id,
          metadata: { jobId: job.id, scanned: candidates.length, synced, failed },
        });
      }

      logger({
        level: failed > 0 ? 'warn' : 'info',
        msg: 'job.fiscal_sync_processed',
        jobId: job.id,
        scanned: candidates.length,
        synced,
        failed,
      });
    },
    [PRICE_MAIL_POLL_JOB_KIND]: async (context) => {
      const mailDriver = options.priceMailDriver ?? options.mailDriver ?? createImapMailDriver();
      await runPriceMailAutoImport(context, { mailDriver });
    },
    [AVITO_REFRESH_JOB_KIND]: async (context) => {
      const photoTransport = options.photoTransport ?? createFetchPhotoTransport();
      await runAvitoAutoRefresh(context, {
        photoTransport,
        ...(options.avitoRefreshMaxRows === undefined
          ? {}
          : { maxRows: options.avitoRefreshMaxRows }),
      });
    },
  };

  return createJobHandlerRegistry(handlers);
}
