import { randomUUID } from 'node:crypto';

import { AppError, ConflictError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import {
  priceMailEvents,
  priceMailboxes,
  priceReceivedFiles,
  supplierPriceSources,
} from '@autopartsdemo/db';
import { and, desc, eq, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../../lib/db.js';
import { writeAudit } from '../audit.js';
import { getSecret, hasSecret, saveSecret, deleteSecret as deleteStoredSecret } from '../integration-secrets.js';
import { writePriceFile } from '../price-import/storage.js';
import { isMailProvider, type MailCredentials, type MailDriver } from './driver.js';
import { MAX_ATTACHMENT_BYTES, parseEml, type MailAttachment } from './mime.js';
import { readMailEml, writeMailEml } from './storage.js';
import { wildcardMatches } from './wildcard.js';
import { extractZipEntries } from './zip.js';

const MAIL_KIND = 'mail';
const MAX_MESSAGES_PER_POLL = 50;

export interface MailboxSettingsDto {
  readonly id: string;
  readonly provider: string;
  readonly email: string;
  readonly enabled: boolean;
  readonly senderFilters: readonly string[];
  readonly subjectFilter: string;
  readonly filenameFilter: string;
  readonly sourceId: string | null;
  readonly lastUidValidity: string | null;
  readonly lastCheckedAt: string | null;
  readonly lastCheckStatus: string;
  readonly lastError: string | null;
  readonly secretConfigured: boolean;
  readonly driver: { readonly kind: string; readonly available: boolean; readonly reason?: string };
  readonly updatedAt: string;
}

export interface MailEventDto {
  readonly id: string;
  readonly mailboxId: string;
  readonly uidValidity: string;
  readonly uid: string;
  readonly from: string;
  readonly subject: string;
  readonly filename: string | null;
  readonly receivedAt: string;
  readonly status: string;
  readonly sourceId: string | null;
  readonly fileId: string | null;
  readonly hasEml: boolean;
  readonly errorMessage: string | null;
  readonly createdAt: string;
}

type MailboxRow = typeof priceMailboxes.$inferSelect;
type MailEventRow = typeof priceMailEvents.$inferSelect;

function toMailboxDto(
  row: MailboxRow,
  secretConfigured: boolean,
  driver: MailDriver,
): MailboxSettingsDto {
  return {
    id: row.id,
    provider: row.provider,
    email: row.email,
    enabled: row.enabled,
    senderFilters: row.senderFilters,
    subjectFilter: row.subjectFilter,
    filenameFilter: row.filenameFilter,
    sourceId: row.sourceId,
    lastUidValidity: row.lastUidValidity === null ? null : String(row.lastUidValidity),
    lastCheckedAt: row.lastCheckedAt === null ? null : row.lastCheckedAt.toISOString(),
    lastCheckStatus: row.lastCheckStatus,
    lastError: row.lastError,
    secretConfigured,
    driver: {
      kind: driver.kind,
      available: driver.available,
      ...(driver.unavailableReason === undefined ? {} : { reason: driver.unavailableReason }),
    },
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toEventDto(row: MailEventRow): MailEventDto {
  return {
    id: row.id,
    mailboxId: row.mailboxId,
    uidValidity: String(row.uidValidity),
    uid: String(row.uid),
    from: row.fromAddr,
    subject: row.subject,
    filename: row.filename,
    receivedAt: row.receivedAt.toISOString(),
    status: row.status,
    sourceId: row.sourceId,
    fileId: row.fileId,
    hasEml: row.emlStorageKey !== null,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadMailbox(
  db: Database,
  companyId: string,
): Promise<MailboxRow | undefined> {
  const rows = await db
    .select()
    .from(priceMailboxes)
    .where(eq(priceMailboxes.companyId, companyId))
    .limit(1);

  return rows[0];
}

async function requireMailbox(db: Database, companyId: string): Promise<MailboxRow> {
  const mailbox = await loadMailbox(db, companyId);

  if (mailbox === undefined) {
    throw new NotFoundError('Почтовый ящик прайсов не настроен');
  }

  return mailbox;
}

async function mailboxSecretConfigured(db: Database, mailbox: MailboxRow): Promise<boolean> {
  return hasSecret(db, mailbox.companyId, MAIL_KIND, mailbox.id);
}

export async function getMailboxSettings(
  db: Database,
  companyId: string,
  driver: MailDriver,
): Promise<{ mailbox: MailboxSettingsDto | null }> {
  const mailbox = await loadMailbox(db, companyId);

  if (mailbox === undefined) {
    return { mailbox: null };
  }

  return {
    mailbox: toMailboxDto(mailbox, await mailboxSecretConfigured(db, mailbox), driver),
  };
}

function validateSenderFilters(filters: readonly string[]): string[] {
  if (!Array.isArray(filters) || filters.length === 0) {
    throw new ValidationError('Укажите хотя бы одного отправителя (пустые фильтры не принимают почту)');
  }
  if (filters.length > 50) throw new ValidationError('Не более 50 отправителей');

  return filters.map((value) => {
    const text = typeof value === 'string' ? value.normalize('NFC').trim() : '';

    if (text.length === 0 || text.length > 254 || /[\u0000-\u001f\u007f]/u.test(text)) {
      throw new ValidationError('Отправитель: непустая строка до 254 символов без control-символов');
    }

    return text;
  });
}

export interface SaveMailboxInput {
  readonly provider: 'mail_ru' | 'yandex' | 'gmail';
  readonly email: string;
  readonly enabled?: boolean;
  readonly senderFilters: readonly string[];
  readonly subjectFilter: string;
  readonly filenameFilter: string;
  readonly sourceId?: string | null;
  /** Пароль приложения (не возвращается наружу; хранится AES-GCM). */
  readonly password?: string;
}

function validateFilter(value: string, field: string): string {
  const text = value.normalize('NFC').trim();

  if (text.length === 0 || text.length > 500 || /[\u0000-\u001f\u007f]/u.test(text)) {
    throw new ValidationError(`${field}: непустая строка до 500 символов без control-символов`);
  }

  return text;
}

export async function saveMailboxSettings(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly input: SaveMailboxInput;
    readonly driver: MailDriver;
  },
): Promise<MailboxSettingsDto> {
  const email = params.input.email.trim().toLowerCase();

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(email) || email.length > 254) {
    throw new ValidationError('Некорректный email почтового ящика');
  }

  const senderFilters = validateSenderFilters(params.input.senderFilters);
  const subjectFilter = validateFilter(params.input.subjectFilter, 'Фильтр темы');
  const filenameFilter = validateFilter(params.input.filenameFilter, 'Фильтр имени вложения');

  if (params.input.password !== undefined) {
    if (params.input.password.length === 0 || params.input.password.length > 500) {
      throw new ValidationError('Пароль приложения: 1–500 символов');
    }
  }

  if (params.input.sourceId !== undefined && params.input.sourceId !== null) {
    const sourceRows = await db
      .select({ id: supplierPriceSources.id })
      .from(supplierPriceSources)
      .where(
        and(
          eq(supplierPriceSources.id, params.input.sourceId),
          eq(supplierPriceSources.companyId, params.companyId),
        ),
      )
      .limit(1);

    if (sourceRows[0] === undefined) throw new ValidationError('Источник прайса не найден');
  }

  const current = await loadMailbox(db, params.companyId);
  const now = new Date();
  const values = {
    companyId: params.companyId,
    provider: params.input.provider,
    email,
    enabled: params.input.enabled ?? current?.enabled ?? false,
    senderFilters,
    subjectFilter,
    filenameFilter,
    sourceId: params.input.sourceId === undefined ? (current?.sourceId ?? null) : params.input.sourceId,
    updatedAt: now,
  };

  let mailbox: MailboxRow;

  if (current === undefined) {
    const rows = await db.insert(priceMailboxes).values({ ...values, lastCheckStatus: 'not_checked' }).returning();
    const inserted = rows[0];

    if (inserted === undefined) throw new Error('Не удалось сохранить почтовый ящик');
    mailbox = inserted;
  } else {
    const rows = await db
      .update(priceMailboxes)
      .set(values)
      .where(eq(priceMailboxes.id, current.id))
      .returning();
    const updated = rows[0];

    if (updated === undefined) throw new NotFoundError('Почтовый ящик не найден');
    mailbox = updated;
  }

  if (params.input.password !== undefined) {
    await saveSecret(db, {
      companyId: params.companyId,
      userId: params.userId,
      kind: MAIL_KIND,
      integrationId: mailbox.id,
      secret: { password: params.input.password },
    });
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'price_mail.settings_saved',
    entity: 'price_mailbox',
    entityId: mailbox.id,
    metadata: {
      provider: mailbox.provider,
      enabled: mailbox.enabled,
      senders: mailbox.senderFilters.length,
      passwordUpdated: params.input.password !== undefined,
    },
  });

  return toMailboxDto(mailbox, await mailboxSecretConfigured(db, mailbox), params.driver);
}

export async function deleteMailboxPassword(
  db: Database,
  params: { readonly companyId: string; readonly userId: string },
): Promise<boolean> {
  const mailbox = await requireMailbox(db, params.companyId);
  const deleted = await deleteStoredSecret(db, {
    companyId: params.companyId,
    userId: params.userId,
    kind: MAIL_KIND,
    integrationId: mailbox.id,
  });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'price_mail.password_deleted',
    entity: 'price_mailbox',
    entityId: mailbox.id,
    metadata: { existed: deleted },
  });

  return deleted;
}

interface MailCredentialsResult {
  readonly mailbox: MailboxRow;
  readonly credentials: MailCredentials;
}

async function loadCredentials(
  db: Database,
  companyId: string,
): Promise<MailCredentialsResult | null> {
  const mailbox = await loadMailbox(db, companyId);

  if (mailbox === undefined) return null;

  const secret = await getSecret(db, {
    companyId,
    kind: MAIL_KIND,
    integrationId: mailbox.id,
  });
  const password = secret?.['password'];

  if (typeof password !== 'string' || password.length === 0) return null;

  const provider = isMailProvider(mailbox.provider) ? mailbox.provider : 'mail_ru';

  return { mailbox, credentials: { email: mailbox.email, password, provider } };
}

async function markChecked(
  db: Database,
  mailbox: MailboxRow,
  status: 'connected' | 'error' | 'blocked_external',
  error: string | null,
): Promise<void> {
  await db
    .update(priceMailboxes)
    .set({ lastCheckedAt: new Date(), lastCheckStatus: status, lastError: error, updatedAt: new Date() })
    .where(eq(priceMailboxes.id, mailbox.id));
}

export interface MailCheckResponse {
  readonly status: 'connected' | 'error' | 'blocked_external';
  readonly reason?: string;
  readonly uidValidity?: string;
  readonly checkedAt: string;
}

/** «Проверить подключение»: read-only, письма не импортируются и не создаются. */
export async function checkMailbox(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly driver: MailDriver;
  },
): Promise<MailCheckResponse> {
  const credentialsResult = await loadCredentials(db, params.companyId);

  if (credentialsResult === null) {
    const mailbox = await loadMailbox(db, params.companyId);

    if (mailbox === undefined) throw new NotFoundError('Почтовый ящик прайсов не настроен');

    await markChecked(db, mailbox, 'error', 'Пароль приложения не сохранён');
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'price_mail.check_completed',
      entity: 'price_mailbox',
      entityId: mailbox.id,
      metadata: { status: 'error', reason: 'password_missing' },
    });

    return {
      status: 'error',
      reason: 'Пароль приложения не сохранён',
      checkedAt: new Date().toISOString(),
    };
  }

  const { mailbox, credentials } = credentialsResult;

  if (!params.driver.available) {
    const reason = params.driver.unavailableReason ?? 'IMAP-драйвер недоступен';
    await markChecked(db, mailbox, 'blocked_external', reason);
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'price_mail.check_completed',
      entity: 'price_mailbox',
      entityId: mailbox.id,
      metadata: { status: 'blocked_external' },
    });

    return { status: 'blocked_external', reason, checkedAt: new Date().toISOString() };
  }

  try {
    const result = await params.driver.check(credentials);
    const status = result.status === 'connected' ? 'connected' : result.status;
    await markChecked(db, mailbox, status, result.reason ?? null);
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'price_mail.check_completed',
      entity: 'price_mailbox',
      entityId: mailbox.id,
      metadata: { status },
    });

    return {
      status,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
      ...(result.uidValidity === undefined ? {} : { uidValidity: result.uidValidity }),
      checkedAt: new Date().toISOString(),
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 500) : 'Ошибка IMAP-проверки';
    await markChecked(db, mailbox, 'error', reason);

    return { status: 'error', reason, checkedAt: new Date().toISOString() };
  }
}

interface SelectedPriceAttachment {
  readonly filename: string;
  readonly content: Buffer;
}

function selectAttachment(
  attachments: readonly MailAttachment[],
  filenameFilter: string,
): { readonly selected: SelectedPriceAttachment } | { readonly status: 'ignored' | 'error'; readonly message: string } {
  const candidates: SelectedPriceAttachment[] = [];
  const ambiguous: string[] = [];

  for (const attachment of attachments) {
    const isZip =
      /\.zip$/iu.test(attachment.filename) || attachment.contentType.includes('zip');

    if (isZip) {
      let entries;

      try {
        entries = extractZipEntries(attachment.content);
      } catch (error) {
        return {
          status: 'error',
          message: error instanceof Error ? error.message : 'ZIP-вложение повреждено',
        };
      }

      const matchedEntries = entries.filter((entry) => wildcardMatches(entry.name, filenameFilter));

      if (matchedEntries.length > 1) {
        ambiguous.push(...matchedEntries.map((entry) => `${attachment.filename}:${entry.name}`));
      } else if (matchedEntries.length === 1) {
        const entry = matchedEntries[0]!;
        candidates.push({ filename: entry.name, content: entry.data });
      }
      continue;
    }

    if (wildcardMatches(attachment.filename, filenameFilter)) {
      candidates.push({ filename: attachment.filename, content: attachment.content });
    }
  }

  if (ambiguous.length > 0 || candidates.length > 1) {
    return {
      status: 'error',
      message: `Неоднозначно: подходят несколько вложений (${[...ambiguous, ...candidates.map((candidate) => candidate.filename)].slice(0, 5).join(', ')}). Уточните шаблон имени.`,
    };
  }

  if (candidates.length === 0) {
    return { status: 'ignored', message: 'Во вложениях/ZIP нет файла с подходящим именем' };
  }

  const selected = candidates[0]!;

  if (selected.content.length === 0) {
    return { status: 'error', message: `Вложение «${selected.filename}» пустое` };
  }
  if (selected.content.length > MAX_ATTACHMENT_BYTES) {
    return {
      status: 'error',
      message: `Вложение «${selected.filename}» больше ${MAX_ATTACHMENT_BYTES / 1024 / 1024} МиБ`,
    };
  }

  return { selected };
}

async function resolveTargetSource(
  db: Database,
  mailbox: MailboxRow,
): Promise<typeof supplierPriceSources.$inferSelect | undefined> {
  if (mailbox.sourceId !== null) {
    const rows = await db
      .select()
      .from(supplierPriceSources)
      .where(
        and(
          eq(supplierPriceSources.id, mailbox.sourceId),
          eq(supplierPriceSources.companyId, mailbox.companyId),
        ),
      )
      .limit(1);

    return rows[0];
  }

  const rows = await db
    .select()
    .from(supplierPriceSources)
    .where(
      and(
        eq(supplierPriceSources.companyId, mailbox.companyId),
        eq(supplierPriceSources.enabled, true),
      ),
    )
    .orderBy(desc(supplierPriceSources.createdAt))
    .limit(1);

  return rows[0];
}

export interface MailPollSummary {
  readonly status: 'connected' | 'blocked_external' | 'error';
  readonly reason?: string;
  readonly uidValidity?: string;
  readonly uidValidityChanged?: boolean;
  readonly processed: number;
  readonly matched: number;
  readonly ignored: number;
  readonly errors: number;
  readonly duplicates: number;
  readonly emlStored: number;
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const safe = message.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 500);

  return safe.length > 0 ? safe : 'Не удалось обработать письмо';
}

async function insertEvent(
  db: Database,
  values: typeof priceMailEvents.$inferInsert,
): Promise<MailEventRow | null> {
  try {
    const rows = await db.insert(priceMailEvents).values(values).returning();

    return rows[0] ?? null;
  } catch (error) {
    if (isUniqueViolation(error)) return null;

    throw error;
  }
}

interface SourceMailFilters {
  readonly senders: readonly string[];
  readonly subject: string;
  readonly filename: string;
}

function sourceMailFilters(source: {
  readonly mailSenders: readonly string[] | null;
  readonly mailSubjectFilter: string | null;
  readonly mailFilenameFilter: string | null;
}): SourceMailFilters | null {
  const senders = source.mailSenders ?? [];
  const subject = source.mailSubjectFilter?.trim() ?? '';
  const filename = source.mailFilenameFilter?.trim() ?? '';
  if (senders.length === 0 || subject.length === 0 || filename.length === 0) return null;

  return { senders, subject, filename };
}

function sourceMatchesMail(
  filters: SourceMailFilters,
  from: string,
  subject: string,
  filename: string,
): boolean {
  return (
    filters.senders.some((pattern) => wildcardMatches(from, pattern)) &&
    wildcardMatches(subject, filters.subject) &&
    wildcardMatches(filename, filters.filename)
  );
}

export interface SourceMailCheckResult {
  readonly found: boolean;
  readonly reason?: string;
  readonly uid?: number;
  readonly from?: string;
  readonly subject?: string;
  readonly receivedAt?: string;
  readonly filename?: string;
}

/**
 * Read-only проверка источника: ищет последнее подходящее письмо в ящике
 * (sender+subject+filename фильтры источника), ничего не сохраняет и не меняет.
 */
export async function checkSourceMail(
  db: Database,
  params: { readonly companyId: string; readonly sourceId: string; readonly driver: MailDriver },
): Promise<SourceMailCheckResult> {
  const rows = await db
    .select()
    .from(supplierPriceSources)
    .where(
      and(
        eq(supplierPriceSources.id, params.sourceId),
        eq(supplierPriceSources.companyId, params.companyId),
      ),
    )
    .limit(1);
  const source = rows[0];
  if (source === undefined) throw new NotFoundError('Источник прайса не найден');
  if (source.channel !== 'mail') {
    throw new AppError('SOURCE_MAIL_NOT_CONFIGURED', 'У источника не настроен почтовый канал', 409);
  }
  const filters = sourceMailFilters(source);
  if (filters === null) {
    return { found: false, reason: 'У источника не заполнены фильтры почты' };
  }

  const credentialsResult = await loadCredentials(db, params.companyId);
  if (credentialsResult === null) {
    return { found: false, reason: 'Почтовый ящик или пароль приложения не настроены' };
  }
  if (!params.driver.available) {
    return {
      found: false,
      reason: params.driver.unavailableReason ?? 'IMAP-драйвер недоступен',
    };
  }

  let list;
  try {
    list = await params.driver.list(credentialsResult.credentials, 30);
  } catch {
    return { found: false, reason: 'Не удалось прочитать список писем в ящике' };
  }

  for (const message of list.messages) {
    try {
      const fetched = await params.driver.fetchAttachment(credentialsResult.credentials, message.uid);
      const parsed = parseEml(fetched.rawEmail);
      const attachment = parsed.attachments.find((candidate) =>
        sourceMatchesMail(filters, parsed.from, parsed.subject, candidate.filename),
      );
      if (attachment !== undefined) {
        return {
          found: true,
          uid: message.uid,
          from: parsed.from.slice(0, 254),
          subject: parsed.subject.slice(0, 1_000),
          receivedAt: message.receivedAt.toISOString(),
          filename: attachment.filename,
        };
      }
    } catch {
      // Одно повреждённое письмо не мешает проверить остальные.
    }
  }

  return { found: false, reason: 'Подходящих писем не найдено' };
}

export interface SourceMailLastResult {
  readonly found: boolean;
  readonly eventId?: string;
  readonly status?: string;
  readonly from?: string;
  readonly subject?: string;
  readonly receivedAt?: string;
  readonly filename?: string | null;
  readonly fileId?: string | null;
  readonly errorMessage?: string | null;
  readonly createdAt?: string;
}

/** Последнее событие/файл/ошибка по источнику (read-only). */
export async function getSourceMailLast(
  db: Database,
  params: { readonly companyId: string; readonly sourceId: string },
): Promise<SourceMailLastResult> {
  const sourceRows = await db
    .select({ id: supplierPriceSources.id })
    .from(supplierPriceSources)
    .where(
      and(
        eq(supplierPriceSources.id, params.sourceId),
        eq(supplierPriceSources.companyId, params.companyId),
      ),
    )
    .limit(1);
  if (sourceRows[0] === undefined) throw new NotFoundError('Источник прайса не найден');

  const events = await db
    .select()
    .from(priceMailEvents)
    .where(
      and(
        eq(priceMailEvents.companyId, params.companyId),
        eq(priceMailEvents.sourceId, params.sourceId),
      ),
    )
    .orderBy(desc(priceMailEvents.createdAt))
    .limit(1);
  const event = events[0];
  if (event === undefined) return { found: false };

  return {
    found: true,
    eventId: event.id,
    status: event.status,
    from: event.fromAddr,
    subject: event.subject,
    receivedAt: event.receivedAt.toISOString(),
    filename: event.filename,
    fileId: event.fileId,
    errorMessage: event.errorMessage,
    createdAt: event.createdAt.toISOString(),
  };
}


/**
 * Ручная проверка почты: read-only IMAP, фильтры, MIME/ZIP, dedupe UIDVALIDITY/UID.
 * Флаги/удаление/перемещение не выполняются; ошибка письма не трогает активную версию.
 */
export async function pollMailbox(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly driver: MailDriver;
    readonly limit?: number;
  },
): Promise<MailPollSummary> {
  const mailbox = await requireMailbox(db, params.companyId);

  if (!mailbox.enabled) {
    throw new ConflictError('Почтовый ящик прайсов выключен');
  }

  const credentialsResult = await loadCredentials(db, params.companyId);

  if (credentialsResult === null) {
    throw new AppError('MAILBOX_PASSWORD_MISSING', 'Пароль приложения не сохранён', 409);
  }

  if (!params.driver.available) {
    const reason = params.driver.unavailableReason ?? 'IMAP-драйвер недоступен';
    await markChecked(db, mailbox, 'blocked_external', reason);

    return {
      status: 'blocked_external',
      reason,
      processed: 0,
      matched: 0,
      ignored: 0,
      errors: 0,
      duplicates: 0,
      emlStored: 0,
    };
  }

  const limit = Math.max(1, Math.min(params.limit ?? MAX_MESSAGES_PER_POLL, MAX_MESSAGES_PER_POLL));

  let list;

  try {
    list = await params.driver.list(credentialsResult.credentials, limit);
  } catch (error) {
    const reason = safeError(error);
    await markChecked(db, mailbox, 'error', reason);

    return {
      status: 'error',
      reason,
      processed: 0,
      matched: 0,
      ignored: 0,
      errors: 0,
      duplicates: 0,
      emlStored: 0,
    };
  }

  const uidValidityText = list.uidValidity.trim();

  if (!/^\d{1,15}$/u.test(uidValidityText)) {
    const reason = 'Почтовый сервер вернул некорректный UIDVALIDITY';
    await markChecked(db, mailbox, 'error', reason);

    return { status: 'error', reason, processed: 0, matched: 0, ignored: 0, errors: 0, duplicates: 0, emlStored: 0 };
  }

  const uidValidity = Number(uidValidityText);

  if (
    mailbox.lastUidValidity !== null &&
    mailbox.lastUidValidity !== uidValidity
  ) {
    const reason =
      'UIDVALIDITY ящика изменился: автоматический приём остановлен, требуется повторная проверка';
    await db
      .update(priceMailboxes)
      .set({ lastCheckedAt: new Date(), lastCheckStatus: 'error', lastError: reason, updatedAt: new Date() })
      .where(eq(priceMailboxes.id, mailbox.id));
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'price_mail.uidvalidity_changed',
      entity: 'price_mailbox',
      entityId: mailbox.id,
      metadata: { previous: String(mailbox.lastUidValidity), next: uidValidityText },
    });

    return {
      status: 'error',
      reason,
      uidValidityChanged: true,
      processed: 0,
      matched: 0,
      ignored: 0,
      errors: 0,
      duplicates: 0,
      emlStored: 0,
    };
  }

  const source = await resolveTargetSource(db, mailbox);
  const mailSources = await db
    .select()
    .from(supplierPriceSources)
    .where(
      and(
        eq(supplierPriceSources.companyId, params.companyId),
        eq(supplierPriceSources.enabled, true),
        eq(supplierPriceSources.channel, 'mail'),
      ),
    );
  let matched = 0;
  let ignored = 0;
  let errors = 0;
  let duplicates = 0;
  let emlStored = 0;
  let processed = 0;

  for (const message of list.messages.slice(0, limit)) {
    const existing = await db
      .select({ id: priceMailEvents.id })
      .from(priceMailEvents)
      .where(
        and(
          eq(priceMailEvents.mailboxId, mailbox.id),
          eq(priceMailEvents.uidValidity, uidValidity),
          eq(priceMailEvents.uid, message.uid),
        ),
      )
      .limit(1);

    if (existing[0] !== undefined) {
      duplicates += 1;
      processed += 1;
      continue;
    }

    processed += 1;
    const eventId = randomUUID();
    let rawEmail: Buffer;

    try {
      const fetched = await params.driver.fetchAttachment(credentialsResult.credentials, message.uid);
      rawEmail = fetched.rawEmail;
    } catch (error) {
      const inserted = await insertEvent(db, {
        id: eventId,
        companyId: params.companyId,
        mailboxId: mailbox.id,
        uidValidity,
        uid: message.uid,
        fromAddr: message.from.slice(0, 254),
        subject: message.subject.slice(0, 1_000),
        receivedAt: message.receivedAt,
        status: 'error',
        errorMessage: safeError(error),
      });
      if (inserted === null) duplicates += 1;
      else errors += 1;
      continue;
    }

    const storedEml = writeMailEml(params.companyId, eventId, rawEmail);

    try {
      const parsed = parseEml(rawEmail);
      let selectedAttachment: SelectedPriceAttachment;
      let matchedSource: typeof supplierPriceSources.$inferSelect;

      if (mailSources.length > 0) {
        // Новая модель: фильтры у источника прайса, а не только у ящика.
        const matches: { source: typeof supplierPriceSources.$inferSelect; attachment: MailAttachment }[] = [];
        for (const attachment of parsed.attachments) {
          for (const candidate of mailSources) {
            const senders = candidate.mailSenders ?? [];
            const subjectFilter = candidate.mailSubjectFilter;
            const filenameFilter = candidate.mailFilenameFilter;
            if (
              senders.length === 0 ||
              subjectFilter === null ||
              subjectFilter.trim().length === 0 ||
              filenameFilter === null ||
              filenameFilter.trim().length === 0
            ) {
              continue;
            }
            if (
              senders.some((filter) => wildcardMatches(parsed.from, filter)) &&
              wildcardMatches(parsed.subject, subjectFilter) &&
              wildcardMatches(attachment.filename, filenameFilter)
            ) {
              matches.push({ source: candidate, attachment });
            }
          }
        }

        const matchedSourceIds = new Set(matches.map((item) => item.source.id));
        if (matchedSourceIds.size > 1) {
          const inserted = await insertEvent(db, {
            id: eventId,
            companyId: params.companyId,
            mailboxId: mailbox.id,
            uidValidity,
            uid: message.uid,
            fromAddr: parsed.from.slice(0, 254),
            subject: parsed.subject.slice(0, 1_000),
            receivedAt: message.receivedAt,
            status: 'ignored',
            emlStorageKey: storedEml.storageKey,
            errorMessage: 'Письмо совпало с несколькими почтовыми источниками: автоматический импорт остановлен',
          });
          if (inserted === null) duplicates += 1;
          else ignored += 1;
          continue;
        }
        const match = matches[0];
        if (match === undefined) {
          const inserted = await insertEvent(db, {
            id: eventId,
            companyId: params.companyId,
            mailboxId: mailbox.id,
            uidValidity,
            uid: message.uid,
            fromAddr: parsed.from.slice(0, 254),
            subject: parsed.subject.slice(0, 1_000),
            receivedAt: message.receivedAt,
            status: 'ignored',
            emlStorageKey: storedEml.storageKey,
            errorMessage: 'Нет подходящего включённого почтового источника прайса',
          });
          if (inserted === null) duplicates += 1;
          else ignored += 1;
          continue;
        }
        selectedAttachment = match.attachment;
        matchedSource = match.source;
      } else {
        // Обратная совместимость: источников channel='mail' ещё нет — старые
        // фильтры ящика и mailbox.sourceId/первый enabled-источник.
        const senderMatched = mailbox.senderFilters.some((filter) => wildcardMatches(parsed.from, filter));
        const subjectMatched = wildcardMatches(parsed.subject, mailbox.subjectFilter);

        if (!senderMatched || !subjectMatched) {
          const inserted = await insertEvent(db, {
            id: eventId,
            companyId: params.companyId,
            mailboxId: mailbox.id,
            uidValidity,
            uid: message.uid,
            fromAddr: parsed.from.slice(0, 254),
            subject: parsed.subject.slice(0, 1_000),
            receivedAt: message.receivedAt,
            status: 'ignored',
            emlStorageKey: storedEml.storageKey,
            errorMessage: !senderMatched
              ? 'Отправитель не совпал с фильтром'
              : 'Тема не совпала с фильтром',
          });
          if (inserted === null) duplicates += 1;
          else ignored += 1;
          continue;
        }

        const selection = selectAttachment(parsed.attachments, mailbox.filenameFilter);

        if ('status' in selection) {
          const inserted = await insertEvent(db, {
            id: eventId,
            companyId: params.companyId,
            mailboxId: mailbox.id,
            uidValidity,
            uid: message.uid,
            fromAddr: parsed.from.slice(0, 254),
            subject: parsed.subject.slice(0, 1_000),
            receivedAt: message.receivedAt,
            status: selection.status,
            sourceId: source?.id ?? null,
            emlStorageKey: storedEml.storageKey,
            errorMessage: selection.message,
          });
          if (inserted === null) duplicates += 1;
          else if (selection.status === 'ignored') ignored += 1;
          else errors += 1;
          continue;
        }

        if (source === undefined) {
          const inserted = await insertEvent(db, {
            id: eventId,
            companyId: params.companyId,
            mailboxId: mailbox.id,
            uidValidity,
            uid: message.uid,
            fromAddr: parsed.from.slice(0, 254),
            subject: parsed.subject.slice(0, 1_000),
            receivedAt: message.receivedAt,
            status: 'error',
            emlStorageKey: storedEml.storageKey,
            errorMessage: 'Нет включённого источника прайсов для сохранения файла',
          });
          if (inserted === null) duplicates += 1;
          else errors += 1;
          continue;
        }
        selectedAttachment = selection.selected;
        matchedSource = source;
      }

      const fileId = randomUUID();
      const storedFile = writePriceFile(params.companyId, fileId, selectedAttachment.filename, selectedAttachment.content);
      await db.insert(priceReceivedFiles).values({
        id: fileId,
        companyId: params.companyId,
        sourceId: matchedSource.id,
        filename: selectedAttachment.filename,
        sizeBytes: storedFile.sizeBytes,
        sha256: storedFile.sha256,
        storageKey: storedFile.storageKey,
        kind: matchedSource.kind,
        status: 'received',
      });

      const inserted = await insertEvent(db, {
        id: eventId,
        companyId: params.companyId,
        mailboxId: mailbox.id,
        uidValidity,
        uid: message.uid,
        fromAddr: parsed.from.slice(0, 254),
        subject: parsed.subject.slice(0, 1_000),
        filename: selectedAttachment.filename,
        receivedAt: message.receivedAt,
        status: 'matched',
        sourceId: matchedSource.id,
        fileId,
        emlStorageKey: storedEml.storageKey,
      });

      if (inserted === null) {
        duplicates += 1;
      } else {
        matched += 1;
        emlStored += 1;
        await db
          .update(supplierPriceSources)
          .set({ lastMailAt: new Date(), updatedAt: new Date() })
          .where(eq(supplierPriceSources.id, matchedSource.id));
        await writeAudit(db, {
          companyId: params.companyId,
          actorUserId: params.userId,
          action: 'price_mail.event_matched',
          entity: 'price_mail_event',
          entityId: eventId,
          metadata: {
            eventId,
            uid: message.uid,
            sourceId: matchedSource.id,
            fileId,
            sizeBytes: storedFile.sizeBytes,
          },
        });
      }
    } catch (error) {
      const inserted = await insertEvent(db, {
        id: eventId,
        companyId: params.companyId,
        mailboxId: mailbox.id,
        uidValidity,
        uid: message.uid,
        fromAddr: message.from.slice(0, 254),
        subject: message.subject.slice(0, 1_000),
        receivedAt: message.receivedAt,
        status: 'error',
        sourceId: source?.id ?? null,
        emlStorageKey: storedEml.storageKey,
        errorMessage: safeError(error),
      });
      if (inserted === null) duplicates += 1;
      else errors += 1;
    }
  }

  await db
    .update(priceMailboxes)
    .set({
      lastUidValidity: uidValidity,
      lastCheckedAt: new Date(),
      lastCheckStatus: 'connected',
      lastError: null,
      updatedAt: new Date(),
    })
    .where(eq(priceMailboxes.id, mailbox.id));

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'price_mail.poll_completed',
    entity: 'price_mailbox',
    entityId: mailbox.id,
    metadata: { processed, matched, ignored, errors, duplicates, uidValidity: uidValidityText },
  });

  return {
    status: 'connected',
    uidValidity: uidValidityText,
    processed,
    matched,
    ignored,
    errors,
    duplicates,
    emlStored,
  };
}

export async function listMailEvents(
  db: Database,
  companyId: string,
  filter: { readonly status?: string; readonly limit: number; readonly offset: number },
): Promise<{ items: readonly MailEventDto[]; total: number }> {
  const conditions = [eq(priceMailEvents.companyId, companyId)];

  if (filter.status !== undefined) {
    conditions.push(eq(priceMailEvents.status, filter.status));
  }

  const rows = await db
    .select()
    .from(priceMailEvents)
    .where(and(...conditions))
    .orderBy(desc(priceMailEvents.createdAt))
    .limit(filter.limit)
    .offset(filter.offset);
  const countRows = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(priceMailEvents)
    .where(and(...conditions));

  return { items: rows.map(toEventDto), total: countRows[0]?.total ?? 0 };
}

export async function readMailEventEml(
  db: Database,
  companyId: string,
  eventId: string,
): Promise<{ filename: string; content: Buffer } | null> {
  const rows = await db
    .select()
    .from(priceMailEvents)
    .where(and(eq(priceMailEvents.id, eventId), eq(priceMailEvents.companyId, companyId)))
    .limit(1);
  const event = rows[0];

  if (event === undefined || event.emlStorageKey === null) return null;

  return {
    filename: `price-mail-${event.uid}.eml`,
    content: readMailEml(event.emlStorageKey),
  };
}

