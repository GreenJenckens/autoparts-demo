import { AppError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Database } from '@autopartsdemo/db';
import { fiscalReceipts, fiscalSettings, orderItems, orders, payments, refunds } from '@autopartsdemo/db';
import {
  KOMTET_SNO_VALUES,
  KOMTET_VAT_RATES,
  buildKomtetReceiptPreview,
  createComitetFiscalAdapter,
  type HttpTransport,
  type KomtetPaymentSourceMethod,
  type KomtetPreview,
  type KomtetPreviewLine,
  type KomtetPreviewPayment,
  type KomtetReceiptIntent,
  type KomtetPurpose,
  type KomtetReceiptPaymentMethod,
  type KomtetVat,
} from '@autopartsdemo/integrations';
import { and, asc, desc, eq, sql } from 'drizzle-orm';

import { writeAudit } from './audit.js';
import { getSecret, hasSecret, saveSecret } from './integration-secrets.js';

export const KOMTET_INTEGRATION_ID = 'komtet';
const KOMTET_KIND = 'fiscal';
const INN_PATTERN = /^(?:\d{10}|\d{12})$/u;
const MAX_TEXT_LENGTH = 500;
const RESPONSIBILITIES = ['unset', 'crm', 'external'] as const;

export type FiscalResponsibility = (typeof RESPONSIBILITIES)[number];

export interface FiscalSettingsDto {
  readonly enabled: boolean;
  readonly paymentAddress: string | null;
  readonly companyInn: string | null;
  readonly sno: number | null;
  readonly defaultVat: string | null;
  readonly fiscalResponsibility: FiscalResponsibility;
  readonly version: number;
  readonly lastCheckedAt: string | null;
  readonly lastCheckStatus: string | null;
  readonly lastCheckError: string | null;
  readonly secretConfigured: boolean;
  readonly updatedAt: string | null;
}

export interface ComitetSecret {
  readonly shopId: string;
  readonly secretKey: string;
  readonly queueId: string;
}

export interface FiscalAccessCheckResult {
  readonly provider: 'comitet';
  readonly status: 'ready' | 'error' | 'blocked_external';
  readonly at: string;
  readonly queueId?: string;
  readonly reason?: string;
  readonly missing?: readonly string[];
  readonly errorCode?: string;
  readonly httpStatus?: number;
}

type FiscalSettingsRow = typeof fiscalSettings.$inferSelect;

function toIso(value: Date | null | undefined): string | null {
  return value === undefined || value === null ? null : value.toISOString();
}

async function loadRow(db: Database, companyId: string): Promise<FiscalSettingsRow | undefined> {
  const rows = await db
    .select()
    .from(fiscalSettings)
    .where(eq(fiscalSettings.companyId, companyId))
    .limit(1);

  return rows[0];
}

function toDto(row: FiscalSettingsRow | undefined, secretConfigured: boolean): FiscalSettingsDto {
  if (row === undefined) {
    return {
      enabled: false,
      paymentAddress: null,
      companyInn: null,
      sno: null,
      defaultVat: null,
      fiscalResponsibility: 'unset',
      version: 0,
      lastCheckedAt: null,
      lastCheckStatus: null,
      lastCheckError: null,
      secretConfigured,
      updatedAt: null,
    };
  }

  return {
    enabled: row.enabled,
    paymentAddress: row.paymentAddress,
    companyInn: row.companyInn,
    sno: row.sno,
    defaultVat: row.defaultVat,
    fiscalResponsibility: row.fiscalResponsibility as FiscalResponsibility,
    version: row.version,
    lastCheckedAt: toIso(row.lastCheckedAt),
    lastCheckStatus: row.lastCheckStatus,
    lastCheckError: row.lastCheckError,
    secretConfigured,
    updatedAt: toIso(row.updatedAt),
  };
}

/** Минимальная проверка секрета КОМТЕТ (без логирования значений). */
function isValidComitetSecret(value: unknown): value is ComitetSecret {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;

  return (['shopId', 'secretKey', 'queueId'] as const).every((key) => {
    const field = record[key];

    return typeof field === 'string' && field.trim().length > 0 && field.length <= 200;
  });
}

async function readComitetSecret(
  db: Database,
  companyId: string,
): Promise<ComitetSecret | null> {
  const secret = await getSecret(db, {
    companyId,
    kind: KOMTET_KIND,
    integrationId: KOMTET_INTEGRATION_ID,
  });

  return secret !== null && isValidComitetSecret(secret) ? secret : null;
}

/**
 * Собирает адаптер КОМТЕТ из настроек и расшифрованного секрета компании.
 * Если контур не настроен — 409 FISCAL_NOT_CONFIGURED (без сети).
 */
export async function createComitetAdapterForCompany(
  db: Database,
  params: { readonly companyId: string; readonly transport?: HttpTransport },
): Promise<ReturnType<typeof createComitetFiscalAdapter>> {
  const row = await loadRow(db, params.companyId);
  const secret = await readComitetSecret(db, params.companyId);
  const issues: string[] = [];

  if (row === undefined || !row.enabled) {
    issues.push('фискальный контур не включён');
  } else {
    issues.push(...requiredSettingsIssues(row));
  }
  if (secret === null) {
    issues.push('секрет КОМТЕТ не настроен (shopId/secretKey/queueId)');
  }

  if (issues.length > 0 || secret === null) {
    throw new AppError(
      'FISCAL_NOT_CONFIGURED',
      `Фискальный контур не настроен: ${issues.join('; ')}`,
      409,
    );
  }

  return createComitetFiscalAdapter({ config: secret, transport: params.transport });
}

export async function getFiscalSettings(
  db: Database,
  companyId: string,
): Promise<FiscalSettingsDto> {
  const [row, secretConfigured] = await Promise.all([
    loadRow(db, companyId),
    hasSecret(db, companyId, KOMTET_KIND, KOMTET_INTEGRATION_ID),
  ]);

  return toDto(row, secretConfigured);
}

export interface SaveFiscalSettingsInput {
  readonly expectedVersion: number;
  readonly enabled?: boolean;
  readonly paymentAddress?: string | null;
  readonly companyInn?: string | null;
  readonly sno?: number | null;
  readonly defaultVat?: string | null;
  readonly fiscalResponsibility?: FiscalResponsibility;
  /** Секрет кассы: сохраняется в integration_secrets (kind=fiscal, id=komtet). */
  readonly secret?: ComitetSecret;
}

function validateProvidedValues(input: SaveFiscalSettingsInput): void {
  if (input.paymentAddress !== undefined && input.paymentAddress !== null) {
    const address = input.paymentAddress.trim();

    if (address.length === 0 || address.length > MAX_TEXT_LENGTH) {
      throw new ValidationError('Адрес расчётов должен быть непустой строкой до 500 символов');
    }
  }

  if (input.companyInn !== undefined && input.companyInn !== null) {
    if (!INN_PATTERN.test(input.companyInn.trim())) {
      throw new ValidationError('ИНН должен состоять из 10 или 12 цифр');
    }
  }

  if (input.sno !== undefined && input.sno !== null) {
    if (!(KOMTET_SNO_VALUES as readonly number[]).includes(input.sno)) {
      throw new ValidationError(`СНО КОМТЕТ: допустимы ${KOMTET_SNO_VALUES.join(', ')}`);
    }
  }

  if (input.defaultVat !== undefined && input.defaultVat !== null) {
    if (!(KOMTET_VAT_RATES as readonly string[]).includes(input.defaultVat)) {
      throw new ValidationError(
        `Недопустимая ставка НДС КОМТЕТ: допустимы ${KOMTET_VAT_RATES.join(', ')}`,
      );
    }
  }

  if (input.fiscalResponsibility !== undefined) {
    if (!(RESPONSIBILITIES as readonly string[]).includes(input.fiscalResponsibility)) {
      throw new ValidationError('Ответственность за чек: unset, crm или external');
    }
  }

  if (input.secret !== undefined) {
    if (typeof input.secret !== 'object' || input.secret === null || Array.isArray(input.secret)) {
      throw new ValidationError('Секрет КОМТЕТ должен быть объектом');
    }

    const keys = Object.keys(input.secret);

    if (keys.length !== 3 || !['shopId', 'secretKey', 'queueId'].every((key) => keys.includes(key))) {
      throw new ValidationError('Секрет КОМТЕТ: ожидаются ровно поля shopId, secretKey, queueId');
    }

    if (!isValidComitetSecret(input.secret)) {
      throw new ValidationError('Секрет КОМТЕТ: shopId, secretKey и queueId — непустые строки до 200 символов');
    }
  }
}

function requiredSettingsIssues(row: FiscalSettingsRow | undefined): string[] {
  const issues: string[] = [];

  if (row?.paymentAddress == null || row.paymentAddress.trim().length === 0) {
    issues.push('не задан адрес расчётов');
  }
  if (row?.companyInn == null || !INN_PATTERN.test(row.companyInn)) {
    issues.push('не задан корректный ИНН');
  }
  if (row?.sno == null) {
    issues.push('не задан СНО');
  }
  if (row?.defaultVat == null) {
    issues.push('не задана ставка НДС по умолчанию');
  }

  return issues;
}

/** Сохраняет настройки с оптимистичной версией и (опционально) секрет КОМТЕТ. */
export async function saveFiscalSettings(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly input: SaveFiscalSettingsInput;
  },
): Promise<FiscalSettingsDto> {
  const { companyId, userId, input } = params;
  const current = await loadRow(db, companyId);
  const currentVersion = current?.version ?? 0;

  if (input.expectedVersion !== currentVersion) {
    throw new AppError(
      'VERSION_CONFLICT',
      `Настройки фискального контура изменились: ожидается версия ${currentVersion}, передана ${input.expectedVersion}`,
      409,
    );
  }

  validateProvidedValues(input);

  const merged = {
    enabled: input.enabled ?? current?.enabled ?? false,
    paymentAddress:
      input.paymentAddress === undefined ? (current?.paymentAddress ?? null) : input.paymentAddress,
    companyInn: input.companyInn === undefined ? (current?.companyInn ?? null) : input.companyInn,
    sno: input.sno === undefined ? (current?.sno ?? null) : input.sno,
    defaultVat: input.defaultVat === undefined ? (current?.defaultVat ?? null) : input.defaultVat,
    fiscalResponsibility:
      input.fiscalResponsibility ?? ((current?.fiscalResponsibility as FiscalResponsibility) ?? 'unset'),
  };

  if (merged.enabled) {
    const issues = requiredSettingsIssues({
      ...(current ?? ({} as FiscalSettingsRow)),
      ...merged,
    } as FiscalSettingsRow);

    if (issues.length > 0) {
      throw new ValidationError(`Нельзя включить фискальный контур: ${issues.join('; ')}`);
    }
  }

  if (input.secret !== undefined) {
    await saveSecret(db, {
      companyId,
      userId,
      kind: KOMTET_KIND,
      integrationId: KOMTET_INTEGRATION_ID,
      secret: {
        shopId: input.secret.shopId.trim(),
        secretKey: input.secret.secretKey.trim(),
        queueId: input.secret.queueId.trim(),
      },
    });
  }

  const nextVersion = currentVersion + 1;
  const now = new Date();
  await db
    .insert(fiscalSettings)
    .values({
      companyId,
      ...merged,
      paymentAddress: merged.paymentAddress === null ? null : merged.paymentAddress.trim(),
      companyInn: merged.companyInn === null ? null : merged.companyInn.trim(),
      version: nextVersion,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: fiscalSettings.companyId,
      set: {
        enabled: merged.enabled,
        paymentAddress: merged.paymentAddress === null ? null : merged.paymentAddress.trim(),
        companyInn: merged.companyInn === null ? null : merged.companyInn.trim(),
        sno: merged.sno,
        defaultVat: merged.defaultVat,
        fiscalResponsibility: merged.fiscalResponsibility,
        version: nextVersion,
        updatedAt: now,
      },
    });

  await writeAudit(db, {
    companyId,
    actorUserId: userId,
    action: 'fiscal.settings_saved',
    entity: 'fiscal_settings',
    entityId: companyId,
    metadata: {
      enabled: merged.enabled,
      version: nextVersion,
      secretSaved: input.secret !== undefined,
    },
  });

  return getFiscalSettings(db, companyId);
}

/**
 * Read-only проверка доступа к очереди КОМТЕТ.
 * Без настроек/секрета — честный `blocked_external`; чек не отправляется.
 */
export async function checkFiscalAccess(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly transport?: HttpTransport;
  },
): Promise<FiscalAccessCheckResult> {
  const row = await loadRow(db, params.companyId);
  const secret = await readComitetSecret(db, params.companyId);
  const issues: string[] = [];

  if (row === undefined || !row.enabled) {
    issues.push('фискальный контур не включён');
  } else {
    issues.push(...requiredSettingsIssues(row));
  }
  if (secret === null) {
    issues.push('секрет КОМТЕТ не настроен (shopId/secretKey/queueId)');
  }

  const at = new Date();

  let result: FiscalAccessCheckResult;

  if (issues.length > 0) {
    result = {
      provider: 'comitet',
      status: 'blocked_external',
      at: at.toISOString(),
      reason: `Проверка не выполнялась: ${issues.join('; ')}`,
    };
  } else if (secret === null) {
    // Недостижимо: отсутствие секрета уже попало в issues. Страховка для типов.
    throw new AppError('FISCAL_NOT_CONFIGURED', 'Секрет КОМТЕТ не настроен', 409);
  } else {
    const adapter = createComitetFiscalAdapter({
      config: secret,
      transport: params.transport,
    });
    const access = await adapter.checkAccess();

    result = {
      provider: access.provider,
      status: access.status,
      at: access.at,
      ...(access.queueId === undefined ? {} : { queueId: access.queueId }),
      ...(access.reason === undefined ? {} : { reason: access.reason }),
      ...(access.missing === undefined ? {} : { missing: access.missing }),
      ...(access.errorCode === undefined ? {} : { errorCode: access.errorCode }),
      ...(access.httpStatus === undefined ? {} : { httpStatus: access.httpStatus }),
    };
  }

  if (row !== undefined) {
    await db
      .update(fiscalSettings)
      .set({
        lastCheckedAt: at,
        lastCheckStatus: result.status,
        lastCheckError: result.reason ?? result.errorCode ?? null,
        updatedAt: at,
      })
      .where(eq(fiscalSettings.companyId, params.companyId));
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'fiscal.access_checked',
    entity: 'fiscal_settings',
    entityId: params.companyId,
    metadata: {
      status: result.status,
      ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
      ...(result.httpStatus === undefined ? {} : { httpStatus: result.httpStatus }),
    },
  });

  return result;
}

export interface FiscalPreviewRequest {
  readonly orderId: string;
  /** sale (default) или refund — refund требует refundId исходного возврата. */
  readonly kind?: 'sale' | 'refund';
  readonly intent?: KomtetReceiptIntent;
  readonly purpose?: KomtetPurpose;
  readonly refundId?: string;
  readonly sourceReceiptId?: string;
  readonly paymentMethod?: KomtetReceiptPaymentMethod;
  readonly allocations?: readonly { readonly orderLineId: string; readonly amountKopecks: number }[];
  readonly recipient?: { readonly email?: string | null; readonly phone?: string | null };
  readonly print: boolean;
  readonly vat?: KomtetVat;
}

export interface FiscalPreviewResult {
  readonly preview: KomtetPreview;
}

function mapPaymentSourceMethod(method: string): KomtetPaymentSourceMethod {
  if (method === 'cash') return 'cash';
  if (method === 'sbp') return 'sbp';

  // bank_transfer / terminal_card / online_acquiring — безналичный расчёт КОМТЕТ.
  return 'card';
}

/** Настроен ли фискальный контур (для авто-создания pending vs blocked). */
export async function isFiscalContourConfigured(db: Database, companyId: string): Promise<boolean> {
  const row = await loadRow(db, companyId);
  if (row === undefined || !row.enabled || requiredSettingsIssues(row).length > 0) return false;
  const secret = await readComitetSecret(db, companyId);

  return secret !== null;
}

interface RefundPreviewInput {
  readonly orderId: string;
  readonly refundId: string;
  readonly sourceReceiptId?: string;
  readonly allocations?: readonly { readonly orderLineId: string; readonly amountKopecks: number }[];
  readonly print?: boolean;
}

function readSourcePreview(raw: unknown): KomtetPreview | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (row['previewVersion'] !== 1) return null;
  if (!Array.isArray(row['lines']) || row['lines'].length === 0) return null;
  if (!Array.isArray(row['payments']) || row['payments'].length === 0) return null;
  if (typeof row['totalKopecks'] !== 'number' || !Number.isSafeInteger(row['totalKopecks'])) return null;
  if (typeof row['paymentMethod'] !== 'string') return null;
  if (typeof row['company'] !== 'object' || row['company'] === null) return null;
  if (typeof row['recipient'] !== 'object' || row['recipient'] === null) return null;

  return raw as KomtetPreview;
}

interface SourceLine {
  readonly orderLineId: string;
  readonly name: string;
  readonly article: string;
  readonly brand: string;
  readonly qty: number;
  readonly priceKopecks: number;
  readonly totalKopecks: number;
  readonly vat: KomtetVat;
}

function sourceLineOf(line: KomtetPreviewLine): SourceLine | null {
  if (
    typeof line.orderLineId !== 'string' ||
    typeof line.name !== 'string' ||
    typeof line.article !== 'string' ||
    typeof line.brand !== 'string' ||
    !Number.isSafeInteger(line.qty) ||
    line.qty < 1 ||
    !Number.isSafeInteger(line.priceKopecks) ||
    line.priceKopecks < 0 ||
    !Number.isSafeInteger(line.totalKopecks) ||
    line.totalKopecks <= 0
  ) {
    return null;
  }
  if (line.qty * line.priceKopecks !== line.totalKopecks) return null;

  return {
    orderLineId: line.orderLineId,
    name: line.name,
    article: line.article,
    brand: line.brand,
    qty: line.qty,
    priceKopecks: line.priceKopecks,
    totalKopecks: line.totalKopecks,
    vat: line.vat,
  };
}

function sourcePaymentOf(payment: KomtetPreviewPayment): { type: 'cash' | 'card'; sourceMethod: 'cash' | 'card' | 'sbp' } | null {
  if (payment.type !== 'cash' && payment.type !== 'card') return null;
  if (payment.sourceMethod !== 'cash' && payment.sourceMethod !== 'card' && payment.sourceMethod !== 'sbp') return null;
  if (!Number.isSafeInteger(payment.amountKopecks) || payment.amountKopecks <= 0) return null;

  return { type: payment.type, sourceMethod: payment.sourceMethod };
}

/**
 * Возврат прихода (sellReturn) на основе подтверждённой фискализированной
 * sale-квитанции: immutable sourceReceiptId, позиции/НДС/способ из неё.
 * Частичный возврат раскладывается по позициям источника (явные allocations
 * или последовательное заполнение), суммы/НДС не изобретаются.
 */
export async function buildRefundFiscalPreview(
  db: Database,
  params: { readonly companyId: string; readonly request: RefundPreviewInput },
): Promise<{ readonly preview: KomtetPreview; readonly sourceReceiptId: string }> {
  const { companyId, request } = params;
  if (request.print !== undefined && typeof request.print !== 'boolean') {
    throw new ValidationError('print должен быть boolean');
  }
  const row = await loadRow(db, companyId);
  const secret = await readComitetSecret(db, companyId);
  const issues: string[] = [];

  if (row === undefined || !row.enabled) issues.push('фискальный контур не включён');
  else issues.push(...requiredSettingsIssues(row));
  if (secret === null) issues.push('секрет КОМТЕТ не настроен (shopId/secretKey/queueId)');
  if (issues.length > 0 || row === undefined) {
    throw new AppError(
      'FISCAL_NOT_CONFIGURED',
      `Фискальный контур не настроен: ${issues.join('; ')}`,
      409,
    );
  }

  const refundRows = await db
    .select()
    .from(refunds)
    .where(
      and(
        eq(refunds.id, request.refundId),
        eq(refunds.companyId, companyId),
        eq(refunds.orderId, request.orderId),
      ),
    )
    .limit(1);
  const refund = refundRows[0];
  if (refund === undefined) {
    throw new NotFoundError('Возврат не найден');
  }
  if (refund.status !== 'succeeded') {
    throw new AppError('FISCAL_REFUND_NOT_FINAL', 'Возврат ещё не подтверждён: чек возврата не создаётся', 409);
  }

  const sourceRows =
    request.sourceReceiptId !== undefined
      ? await db
          .select()
          .from(fiscalReceipts)
          .where(
            and(
              eq(fiscalReceipts.id, request.sourceReceiptId),
              eq(fiscalReceipts.companyId, companyId),
              eq(fiscalReceipts.kind, 'sale'),
              eq(fiscalReceipts.status, 'succeeded'),
            ),
          )
          .limit(1)
      : await db
          .select()
          .from(fiscalReceipts)
          .where(
            and(
              eq(fiscalReceipts.companyId, companyId),
              eq(fiscalReceipts.paymentId, refund.paymentId),
              eq(fiscalReceipts.kind, 'sale'),
              eq(fiscalReceipts.status, 'succeeded'),
            ),
          )
          .orderBy(desc(fiscalReceipts.createdAt))
          .limit(1);
  const source = sourceRows[0];
  if (source === undefined) {
    throw new AppError(
      'FISCAL_SOURCE_NOT_FISCALIZED',
      'Исходная sale-квитанция не фискализирована: чек возврата не создаётся',
      409,
    );
  }
  if (source.paymentId !== refund.paymentId) {
    throw new AppError('FISCAL_SOURCE_MISMATCH', 'Исходный чек относится к другому платежу', 409);
  }
  const sourcePreview = readSourcePreview(source.preview);
  if (sourcePreview === null) {
    throw new AppError('FISCAL_SOURCE_INVALID', 'Снимок исходной sale-квитанции некорректен', 409);
  }
  const sourceTotal = sourcePreview.totalKopecks;
  if (source.amountKopecks !== sourceTotal) {
    throw new AppError('FISCAL_SOURCE_INVALID', 'Сумма исходной sale-квитанции не совпадает с preview', 409);
  }
  const refundAmount = refund.amountKopecks;
  if (!Number.isSafeInteger(refundAmount) || refundAmount <= 0 || refundAmount > sourceTotal) {
    throw new AppError('FISCAL_REFUND_EXCEEDS_SOURCE', 'Сумма возврата превышает фискализированную продажу', 409);
  }

  const previousRows = await db
    .select({ amountKopecks: fiscalReceipts.amountKopecks, status: fiscalReceipts.status })
    .from(fiscalReceipts)
    .where(
      and(
        eq(fiscalReceipts.companyId, companyId),
        eq(fiscalReceipts.kind, 'refund'),
        sql`${fiscalReceipts.preview}->>'sourceReceiptId' = ${source.id}`,
        sql`${fiscalReceipts.status} <> 'failed'`,
      ),
    );
  const reserved = previousRows.reduce((sum, item) => sum + item.amountKopecks, 0);
  if (reserved + refundAmount > sourceTotal) {
    throw new AppError(
      'FISCAL_REFUND_EXCEEDS_SOURCE',
      'Сумма возвратов по исходному чеку превышает фискализированную продажу',
      409,
    );
  }

  const lines: { line: SourceLine; amountKopecks: number }[] = [];
  const lineById = new Map<string, SourceLine>();
  for (const line of sourcePreview.lines) {
    const sourceLine = sourceLineOf(line);
    if (sourceLine === null) {
      throw new AppError('FISCAL_SOURCE_INVALID', 'Позиция исходной sale-квитанции некорректна', 409);
    }
    lineById.set(sourceLine.orderLineId, sourceLine);
  }
  if (request.allocations !== undefined && request.allocations.length > 0) {
    const seen = new Set<string>();
    for (const allocation of request.allocations) {
      const sourceLine = lineById.get(allocation.orderLineId);
      if (sourceLine === undefined) {
        throw new ValidationError('Распределение возврата содержит чужую позицию исходного чека');
      }
      if (seen.has(allocation.orderLineId)) {
        throw new ValidationError('Распределение возврата содержит повторную позицию');
      }
      if (!Number.isSafeInteger(allocation.amountKopecks) || allocation.amountKopecks <= 0) {
        throw new ValidationError('Сумма распределения возврата должна быть положительной');
      }
      if (allocation.amountKopecks > sourceLine.totalKopecks) {
        throw new ValidationError('Возврат по позиции превышает сумму исходного чека');
      }
      seen.add(allocation.orderLineId);
      lines.push({ line: sourceLine, amountKopecks: allocation.amountKopecks });
    }
    if (lines.reduce((sum, item) => sum + item.amountKopecks, 0) !== refundAmount) {
      throw new ValidationError('Распределение возврата не равно сумме возврата');
    }
  } else if (refundAmount === sourceTotal) {
    for (const line of lineById.values()) {
      if (line.totalKopecks > 0) lines.push({ line, amountKopecks: line.totalKopecks });
    }
  } else {
    let remaining = refundAmount;
    for (const line of lineById.values()) {
      if (remaining <= 0) break;
      const amount = Math.min(line.totalKopecks, remaining);
      if (amount > 0) lines.push({ line, amountKopecks: amount });
      remaining -= amount;
    }
    if (remaining !== 0) {
      throw new AppError('FISCAL_SOURCE_INVALID', 'Не удалось разложить возврат по позициям исходного чека', 409);
    }
  }

  const refundLines = lines.map(({ line, amountKopecks }) => {
    if (amountKopecks === line.totalKopecks) {
      return {
        orderLineId: line.orderLineId,
        name: line.name,
        article: line.article,
        brand: line.brand,
        qty: line.qty,
        priceKopecks: line.priceKopecks,
        vat: line.vat,
      };
    }

    return {
      orderLineId: line.orderLineId,
      name: line.name,
      article: line.article,
      brand: line.brand,
      qty: 1,
      priceKopecks: amountKopecks,
      vat: line.vat,
    };
  });

  const sourcePayments = sourcePreview.payments.map((payment) => ({
    ...payment,
    ...(sourcePaymentOf(payment) ?? {}),
  }));
  if (sourcePayments.some((payment) => sourcePaymentOf(payment) === null)) {
    throw new AppError('FISCAL_SOURCE_INVALID', 'Форма расчёта исходной sale-квитанции некорректна', 409);
  }

  let payments: { method: 'cash' | 'card' | 'sbp'; amountKopecks: number }[];
  if (refundAmount === sourceTotal) {
    payments = sourcePayments.map((payment) => ({
      method: payment.sourceMethod,
      amountKopecks: payment.amountKopecks,
    }));
  } else {
    if (sourcePayments.length !== 1) {
      throw new AppError(
        'FISCAL_REFUND_MULTI_PAYMENT_UNSUPPORTED',
        'Частичный возврат при нескольких формах оплаты исходного чека не поддержан: укажите полный возврат',
        409,
      );
    }
    const sourcePayment = sourcePayments[0];
    if (sourcePayment === undefined) {
      throw new AppError('FISCAL_SOURCE_INVALID', 'В исходном чеке нет формы расчёта', 409);
    }
    payments = [{ method: sourcePayment.sourceMethod, amountKopecks: refundAmount }];
  }

  const preview = buildKomtetReceiptPreview({
    purpose: sourcePreview.purpose,
    intent: 'sellReturn',
    sourceReceiptId: source.id,
    paymentMethod: sourcePreview.paymentMethod,
    lines: refundLines,
    payments,
    allocations: lines.map(({ line, amountKopecks }) => ({
      orderLineId: line.orderLineId,
      amountKopecks,
    })),
    recipient: sourcePreview.recipient,
    print: request.print ?? true,
    company: sourcePreview.company,
  });

  return { preview, sourceReceiptId: source.id };
}

/** Продажа прихода: существующий путь b2d5419, intent всегда sell. */
export async function buildFiscalPreview(
  db: Database,
  params: { readonly companyId: string; readonly request: FiscalPreviewRequest },
): Promise<FiscalPreviewResult> {
  const { companyId, request } = params;
  if (request.kind === 'refund' || request.refundId !== undefined) {
    if (request.refundId === undefined) {
      throw new ValidationError('Для preview возврата нужен refundId');
    }
    const refundPreview = await buildRefundFiscalPreview(db, {
      companyId,
      request: {
        orderId: request.orderId,
        refundId: request.refundId,
        ...(request.sourceReceiptId === undefined ? {} : { sourceReceiptId: request.sourceReceiptId }),
        ...(request.allocations === undefined ? {} : { allocations: request.allocations }),
        ...(request.print === undefined ? {} : { print: request.print }),
      },
    });

    return { preview: refundPreview.preview };
  }
  if (request.purpose === undefined) {
    throw new ValidationError('Для preview продажи нужно purpose');
  }
  if (request.paymentMethod === undefined) {
    throw new ValidationError('Для preview продажи нужен paymentMethod');
  }
  const row = await loadRow(db, companyId);
  const secret = await readComitetSecret(db, companyId);
  const issues: string[] = [];

  if (row === undefined || !row.enabled) {
    issues.push('фискальный контур не включён');
  } else {
    issues.push(...requiredSettingsIssues(row));
  }
  if (secret === null) {
    issues.push('секрет КОМТЕТ не настроен (shopId/secretKey/queueId)');
  }

  if (issues.length > 0 || row === undefined) {
    throw new AppError(
      'FISCAL_NOT_CONFIGURED',
      `Фискальный контур не настроен: ${issues.join('; ')}`,
      409,
    );
  }

  const orderRows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, request.orderId), eq(orders.companyId, companyId)))
    .limit(1);
  const order = orderRows[0];

  if (order === undefined) {
    throw new NotFoundError('Заказ не найден');
  }

  const itemRows = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id))
    .orderBy(asc(orderItems.position));

  const paymentRows = await db
    .select({ method: payments.method, amountKopecks: payments.amountKopecks })
    .from(payments)
    .where(
      and(
        eq(payments.companyId, companyId),
        eq(payments.orderId, order.id),
        eq(payments.status, 'succeeded'),
      ),
    );

  const vat = (request.vat ?? row.defaultVat) as KomtetVat;

  const lines = itemRows.map((item) => ({
    orderLineId: item.id,
    name: item.name,
    article: item.article,
    brand: item.brand,
    qty: item.qty,
    priceKopecks: item.retailPriceKopecks,
    vat,
  }));

  const mappedPayments = paymentRows.map((payment) => ({
    method: mapPaymentSourceMethod(payment.method),
    amountKopecks: payment.amountKopecks,
  }));

  const allocations =
    request.allocations !== undefined && request.allocations.length > 0
      ? request.allocations.map((allocation) => ({
          orderLineId: allocation.orderLineId,
          amountKopecks: allocation.amountKopecks,
        }))
      : request.paymentMethod === 'full_payment'
        ? lines.map((line) => ({
            orderLineId: line.orderLineId,
            amountKopecks: line.qty * line.priceKopecks,
          }))
        : [];

  const preview = buildKomtetReceiptPreview({
    purpose: request.purpose,
    intent: 'sell',
    paymentMethod: request.paymentMethod,
    lines,
    payments: mappedPayments,
    allocations,
    recipient: {
      email: request.recipient?.email ?? order.clientEmail ?? null,
      phone: request.recipient?.phone ?? order.clientPhone ?? null,
    },
    print: request.print,
    company: {
      paymentAddress: row.paymentAddress ?? '',
      inn: row.companyInn ?? '',
      sno: row.sno,
    },
  });

  return { preview };
}
