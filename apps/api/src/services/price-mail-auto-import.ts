/**
 * Автоматическая цепочка «почта прайса → версия импорта → Авито».
 *
 * Владелец использует прайсы с почты только для выгрузки Авито (наличие и
 * остатки); закупочные/розничные цены и заказы здесь не изменяются.
 *
 * `price-mail.poll` каждые 30 минут:
 *  - pollMailbox для каждого enabled-ящика (limit 30, IMAP read-only);
 *  - для новых matched-файлов с source.mapping создаёт версию импорта;
 *  - активирует только безопасную версию: rowCount > 0 и >= 50% rowCount
 *    предыдущей активной версии; иначе оставляет preview и пишет аудит;
 *  - после активации ставит идемпотентный `avito.refresh` для источника.
 * Ошибки одного ящика/файла не валят worker.
 */
import type { Database } from '@autopartsdemo/db';
import {
  priceImportVersions,
  priceMailEvents,
  priceMailboxes,
  priceReceivedFiles,
  supplierPriceSources,
  users,
} from '@autopartsdemo/db';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';

import { writeAudit } from './audit.js';
import { AVITO_REFRESH_JOB_KIND } from './avito-auto-refresh.js';
import { enqueueJob, type JobHandlerContext } from './jobs.js';
import { pollMailbox } from './price-mail/index.js';
import type { MailDriver } from './price-mail/driver.js';
import { activatePriceImportVersion, createPriceImportVersion } from './price-import/index.js';
import type { PriceMapping } from './price-import/mapping.js';

export const PRICE_MAIL_POLL_JOB_KIND = 'price-mail.poll';
export const PRICE_MAIL_POLL_INTERVAL_MS = 30 * 60 * 1_000;
export const PRICE_MAIL_POLL_LIMIT = 30;
export const AUTO_IMPORT_MIN_RATIO = 0.5;

export interface PriceMailAutoImportOptions {
  /** Fake IMAP в тестах; в worker — реальный IMAP-драйвер. */
  readonly mailDriver: MailDriver;
}

export interface PriceMailAutoImportResult {
  readonly mailboxes: number;
  readonly polled: number;
  readonly matchedFiles: number;
  readonly imported: number;
  readonly activated: number;
  readonly anomalies: number;
  readonly skipped: number;
  readonly failed: number;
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

async function auditImport(
  db: Database,
  file: { companyId: string; id: string; sourceId: string },
  action: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await writeAudit(db, {
    companyId: file.companyId,
    actorUserId: null,
    action,
    entity: 'price_received_file',
    entityId: file.id,
    metadata: { fileId: file.id, sourceId: file.sourceId, ...metadata },
  });
}

/**
 * Обработчик `price-mail.poll`. Все ошибки локализуются на уровне ящика/файла,
 * чтобы периодическая задача не превращалась в падающий worker.
 */
export async function runPriceMailAutoImport(
  context: JobHandlerContext,
  options: PriceMailAutoImportOptions,
): Promise<PriceMailAutoImportResult> {
  const { db, job, logger } = context;
  const mailboxRows = await db
    .select()
    .from(priceMailboxes)
    .where(
      and(
        eq(priceMailboxes.enabled, true),
        ...(job.companyId === null ? [] : [eq(priceMailboxes.companyId, job.companyId)]),
      ),
    );
  const counters = {
    mailboxes: mailboxRows.length,
    polled: 0,
    matchedFiles: 0,
    imported: 0,
    activated: 0,
    anomalies: 0,
    skipped: 0,
    failed: 0,
  };

  for (const mailbox of mailboxRows) {
    try {
      const userId = await ownerUserId(db, mailbox.companyId);
      if (userId === null) {
        counters.failed += 1;
        logger({
          level: 'warn',
          msg: 'price_mail.auto_import_failed',
          jobId: job.id,
          companyId: mailbox.companyId,
          reason: 'owner_not_found',
        });
        continue;
      }

      const summary = await pollMailbox(db, {
        companyId: mailbox.companyId,
        userId,
        driver: options.mailDriver,
        limit: PRICE_MAIL_POLL_LIMIT,
      });
      counters.polled += 1;

      await writeAudit(db, {
        companyId: mailbox.companyId,
        actorUserId: null,
        action: 'price_mail.poll_job',
        entity: 'price_mailbox',
        entityId: mailbox.id,
        metadata: {
          jobId: job.id,
          status: summary.status,
          processed: summary.processed,
          matched: summary.matched,
          ignored: summary.ignored,
          errors: summary.errors,
          duplicates: summary.duplicates,
        },
      });

      if (summary.status !== 'connected') {
        logger({
          level: 'warn',
          msg: 'price_mail.poll_not_connected',
          jobId: job.id,
          mailboxId: mailbox.id,
          status: summary.status,
        });
        continue;
      }

      // Новые matched-файлы без версии импорта. version.fileId — маркер
      // идемпотентности; повторный job не создаст вторую версию.
      const candidates = await db
        .select({
          eventId: priceMailEvents.id,
          fileId: priceReceivedFiles.id,
          companyId: priceReceivedFiles.companyId,
          sourceId: priceReceivedFiles.sourceId,
          filename: priceReceivedFiles.filename,
          fileStatus: priceReceivedFiles.status,
          receivedAt: priceMailEvents.receivedAt,
        })
        .from(priceMailEvents)
        .innerJoin(priceReceivedFiles, eq(priceReceivedFiles.id, priceMailEvents.fileId))
        .leftJoin(priceImportVersions, eq(priceImportVersions.fileId, priceReceivedFiles.id))
        .where(
          and(
            eq(priceMailEvents.mailboxId, mailbox.id),
            eq(priceMailEvents.status, 'matched'),
            isNotNull(priceMailEvents.fileId),
            isNull(priceImportVersions.id),
            eq(priceReceivedFiles.status, 'received'),
            eq(priceReceivedFiles.companyId, mailbox.companyId),
          ),
        )
        .orderBy(desc(priceMailEvents.receivedAt), desc(priceMailEvents.createdAt))
        .limit(PRICE_MAIL_POLL_LIMIT);
      counters.matchedFiles += candidates.length;

      // За один poll обрабатываем только самое новое письмо каждого источника.
      // Иначе пачка старых писем активирует исторические версии в обратном порядке.
      const newestBySource = new Map<string, (typeof candidates)[number]>();
      for (const candidate of candidates) {
        const current = newestBySource.get(candidate.sourceId);
        if (current === undefined || candidate.receivedAt.getTime() > current.receivedAt.getTime()) {
          newestBySource.set(candidate.sourceId, candidate);
        }
      }

      for (const candidate of newestBySource.values()) {
        const file = {
          companyId: candidate.companyId,
          id: candidate.fileId,
          sourceId: candidate.sourceId,
        };
        try {
          const sourceRows = await db
            .select()
            .from(supplierPriceSources)
            .where(
              and(
                eq(supplierPriceSources.id, candidate.sourceId),
                eq(supplierPriceSources.companyId, candidate.companyId),
              ),
            )
            .limit(1);
          const source = sourceRows[0];

          if (source === undefined) {
            counters.skipped += 1;
            await auditImport(db, file, 'price_mail.auto_import_skipped', {
              reason: 'source_not_found',
              filename: candidate.filename,
            });
            continue;
          }
          if (source.channel !== 'mail' || !source.automaticImport) {
            counters.skipped += 1;
            await auditImport(db, file, 'price_mail.auto_import_skipped', {
              reason: 'automatic_import_disabled',
              filename: candidate.filename,
            });
            continue;
          }
          if (
            source.mapping === null ||
            typeof source.mapping !== 'object' ||
            Array.isArray(source.mapping)
          ) {
            counters.skipped += 1;
            await auditImport(db, file, 'price_mail.auto_import_skipped', {
              reason: 'mapping_missing',
              filename: candidate.filename,
            });
            continue;
          }

          const activeRows =
            source.activeVersionId === null
              ? []
              : await db
                  .select({
                    rowCount: priceImportVersions.rowCount,
                    fileId: priceImportVersions.fileId,
                    activatedAt: priceImportVersions.activatedAt,
                    createdAt: priceImportVersions.createdAt,
                  })
                  .from(priceImportVersions)
                  .where(
                    and(
                      eq(priceImportVersions.id, source.activeVersionId),
                      eq(priceImportVersions.companyId, candidate.companyId),
                    ),
                  )
                  .limit(1);
          const active = activeRows[0];
          const previousRowCount = active?.rowCount ?? null;

          // Дата активной версии определяется только по исходному письму её файла.
          // Нет письма (ручная загрузка/старый импорт) → дата неизвестна.
          let activeReceivedAt: Date | null = null;
          if (active?.fileId !== null && active?.fileId !== undefined) {
            const activeEvents = await db
              .select({ receivedAt: priceMailEvents.receivedAt })
              .from(priceMailEvents)
              .where(
                and(
                  eq(priceMailEvents.fileId, active.fileId),
                  eq(priceMailEvents.companyId, candidate.companyId),
                  eq(priceMailEvents.status, 'matched'),
                ),
              )
              .orderBy(desc(priceMailEvents.receivedAt))
              .limit(1);
            activeReceivedAt = activeEvents[0]?.receivedAt ?? null;
          }

          const skipOlder = async (reason: string, versionId?: string): Promise<void> => {
            counters.skipped += 1;
            await auditImport(db, file, 'price_mail.auto_import_skipped_older', {
              reason,
              ...(versionId === undefined ? {} : { versionId }),
              filename: candidate.filename,
              candidateReceivedAt: candidate.receivedAt.toISOString(),
              activeReceivedAt: activeReceivedAt?.toISOString() ?? null,
            });
            logger({
              level: 'warn',
              msg: 'price_mail.auto_import_skipped_older',
              jobId: job.id,
              fileId: candidate.fileId,
              versionId: versionId ?? null,
              reason,
            });
          };

          // Старше/равно активной версии — не создаём и не активируем; файл
          // остаётся received. Первый импорт (active нет) разрешён.
          if (activeReceivedAt !== null && candidate.receivedAt.getTime() <= activeReceivedAt.getTime()) {
            await skipOlder('candidate_not_newer_than_active');
            continue;
          }

          const activeDateUnknown = active !== undefined && activeReceivedAt === null;
          const version = await createPriceImportVersion(db, {
            companyId: candidate.companyId,
            userId,
            sourceId: candidate.sourceId,
            fileId: candidate.fileId,
            mapping: source.mapping as unknown as PriceMapping,
          });
          counters.imported += 1;

          if (activeDateUnknown) {
            // Дата active version не определяется (ручная загрузка/старый чек):
            // только preview + audit, без автоматической активации и без refresh.
            await db
              .update(priceReceivedFiles)
              .set({ status: 'parsed', errorMessage: null })
              .where(eq(priceReceivedFiles.id, candidate.fileId));
            await skipOlder('active_date_unknown', version.id);
            continue;
          }

          const minimum = previousRowCount === null ? 1 : Math.max(1, Math.ceil(previousRowCount * AUTO_IMPORT_MIN_RATIO));
          if (version.rowCount <= 0 || version.rowCount < minimum) {
            counters.anomalies += 1;
            await db
              .update(priceReceivedFiles)
              .set({ status: 'parsed', errorMessage: null })
              .where(eq(priceReceivedFiles.id, candidate.fileId));
            await auditImport(db, file, 'price_mail.auto_import_anomaly', {
              versionId: version.id,
              rowCount: version.rowCount,
              previousRowCount,
              minimum,
              filename: candidate.filename,
              reason: 'row_count_anomaly',
            });
            logger({
              level: 'warn',
              msg: 'price_mail.auto_import_anomaly',
              jobId: job.id,
              fileId: candidate.fileId,
              versionId: version.id,
              rowCount: version.rowCount,
              previousRowCount,
            });
            continue;
          }

          await activatePriceImportVersion(db, {
            companyId: candidate.companyId,
            userId,
            versionId: version.id,
          });
          counters.activated += 1;
          await db
            .update(priceReceivedFiles)
            .set({ status: 'parsed', errorMessage: null })
            .where(eq(priceReceivedFiles.id, candidate.fileId));
          await auditImport(db, file, 'price_mail.auto_imported', {
            versionId: version.id,
            rowCount: version.rowCount,
            previousRowCount,
            filename: candidate.filename,
          });
          logger({
            level: 'info',
            msg: 'price_mail.auto_imported',
            jobId: job.id,
            fileId: candidate.fileId,
            versionId: version.id,
            rowCount: version.rowCount,
          });

          const refresh = await enqueueJob(db, {
            kind: AVITO_REFRESH_JOB_KIND,
            companyId: candidate.companyId,
            payload: {
              sourceId: candidate.sourceId,
              versionId: version.id,
              rowCount: version.rowCount,
              reason: 'price_version_activated',
            },
            idempotencyKey: `avito.refresh:${candidate.companyId}:${candidate.sourceId}:${version.id}`,
            // Генерация фида длиннее стандартного lease: повторный клейм
            // запрещён, чтобы два worker'а не генерировали один фид.
            maxAttempts: 1,
          });
          logger({
            level: 'info',
            msg: 'avito.refresh_enqueued',
            jobId: job.id,
            refreshJobId: refresh.job.id,
            sourceId: candidate.sourceId,
            versionId: version.id,
          });
        } catch (error) {
          counters.failed += 1;
          const message = error instanceof Error ? error.message : String(error);
          await auditImport(db, file, 'price_mail.auto_import_failed', {
            filename: candidate.filename,
            reason: message.slice(0, 500),
          }).catch(() => {});
          logger({
            level: 'warn',
            msg: 'price_mail.auto_import_failed',
            jobId: job.id,
            fileId: candidate.fileId,
            error: message.slice(0, 500),
          });
        }
      }
    } catch (error) {
      counters.failed += 1;
      logger({
        level: 'warn',
        msg: 'price_mail.poll_job_failed',
        jobId: job.id,
        mailboxId: mailbox.id,
        error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500),
      });
    }
  }

  logger({
    level: counters.failed > 0 || counters.anomalies > 0 ? 'warn' : 'info',
    msg: 'price_mail.poll_processed',
    jobId: job.id,
    ...counters,
  });

  return counters;
}
