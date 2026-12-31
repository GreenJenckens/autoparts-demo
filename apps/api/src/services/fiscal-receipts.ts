import { AppError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import type { Database, NewFiscalReceipt } from '@autopartsdemo/db';
import { fiscalReceipts, payments, refunds } from '@autopartsdemo/db';
import type { KomtetPreview } from '@autopartsdemo/integrations';
import { and, desc, eq, sql } from 'drizzle-orm';

import { isUniqueViolation } from '../lib/db.js';
import { writeAudit } from './audit.js';
import {
  buildFiscalPreview,
  createComitetAdapterForCompany,
  type FiscalPreviewRequest,
} from './fiscal-settings.js';

export interface FiscalReceiptDto {
  readonly id: string;
  readonly companyId: string;
  readonly requestId: string;
  readonly orderId: string | null;
  readonly paymentId: string | null;
  readonly refundId: string | null;
  readonly kind: string;
  readonly purpose: string | null;
  readonly amountKopecks: number;
  readonly status: string;
  readonly taskId: string | null;
  readonly providerState: string | null;
  readonly previewHash: string | null;
  readonly fiscalDocNo: string | null;
  readonly fiscalData: Record<string, unknown> | null;
  readonly preview: Record<string, unknown> | null;
  readonly errorMessage: string | null;
  readonly dispatchedAt: string | null;
  readonly lastSyncedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

type FiscalReceiptRow = typeof fiscalReceipts.$inferSelect;

function toIso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function previewOrderId(preview: Record<string, unknown> | null): string | null {
  const orderId = preview?.['orderId'];

  return typeof orderId === 'string' ? orderId : null;
}

function toDto(row: FiscalReceiptRow): FiscalReceiptDto {
  const preview = row.preview ?? null;

  return {
    id: row.id,
    companyId: row.companyId,
    requestId: row.requestId ?? '',
    orderId: previewOrderId(preview),
    paymentId: row.paymentId,
    refundId: row.refundId,
    kind: row.kind,
    purpose: row.purpose,
    amountKopecks: row.amountKopecks,
    status: row.status,
    taskId: row.taskId,
    providerState: row.providerState,
    previewHash: row.previewHash,
    fiscalDocNo: row.fiscalDocNo,
    fiscalData: row.fiscalData ?? null,
    preview,
    errorMessage: row.errorMessage,
    dispatchedAt: toIso(row.dispatchedAt),
    lastSyncedAt: toIso(row.lastSyncedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Рубли числом (КОМТЕТ v2 ожидает `number` в price/total/sum, не строку). */
export function rublesFromKopecks(kopecks: number): number {
  return Number((kopecks / 100).toFixed(2));
}

/**
 * Тело чека КОМТЕТ API v2 из неизменяемого preview-снимка.
 * Поля сверены со старой CRM (`lib/komtet-domain.ts`): positions/price/total,
 * company.payment_address, client.email/phone, payments.type/sum.
 */
export function buildKomtetReceiptBody(preview: KomtetPreview): Record<string, unknown> {
  return {
    intent: preview.intent ?? 'sell',
    print: preview.print,
    client: {
      ...(preview.recipient.email === null ? {} : { email: preview.recipient.email }),
      ...(preview.recipient.phone === null ? {} : { phone: preview.recipient.phone }),
    },
    company: {
      payment_address: preview.company.paymentAddress,
      sno: preview.company.sno,
      inn: preview.company.inn,
    },
    payments: preview.payments.map((payment) => ({
      type: payment.type,
      sum: rublesFromKopecks(payment.amountKopecks),
    })),
    positions: preview.lines.map((line) => ({
      name: line.name,
      price: rublesFromKopecks(line.priceKopecks),
      quantity: line.qty,
      total: rublesFromKopecks(line.totalKopecks),
      measure: 0,
      vat: line.vat,
      payment_method: line.paymentMethod,
      payment_object: line.paymentObject,
    })),
  };
}

function parseFiscalSumKopecks(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(value * 100);
  }

  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim().replace(',', '.');

  if (!/^\d+(?:\.\d{1,2})?$/u.test(normalized)) {
    return null;
  }

  return Math.round(Number(normalized) * 100);
}

async function findReceipt(
  db: Database,
  companyId: string,
  receiptId: string,
): Promise<FiscalReceiptRow | undefined> {
  const rows = await db
    .select()
    .from(fiscalReceipts)
    .where(and(eq(fiscalReceipts.id, receiptId), eq(fiscalReceipts.companyId, companyId)))
    .limit(1);

  return rows[0];
}

async function findByRequest(
  db: Database,
  companyId: string,
  requestId: string,
): Promise<FiscalReceiptRow | undefined> {
  const rows = await db
    .select()
    .from(fiscalReceipts)
    .where(
      and(eq(fiscalReceipts.companyId, companyId), eq(fiscalReceipts.requestId, requestId)),
    )
    .limit(1);

  return rows[0];
}

export interface CreateFiscalReceiptInput {
  readonly orderId: string;
  readonly requestId: string;
  readonly previewHash: string;
  readonly kind?: 'sale' | 'refund';
  readonly intent?: 'sell' | 'sellReturn';
  readonly purpose?: FiscalPreviewRequest['purpose'];
  readonly paymentMethod?: FiscalPreviewRequest['paymentMethod'];
  readonly sourceReceiptId?: string;
  readonly allocations?: readonly { readonly orderLineId: string; readonly amountKopecks: number }[];
  readonly recipient?: { readonly email?: string | null; readonly phone?: string | null };
  readonly print: boolean;
  readonly vat?: FiscalPreviewRequest['vat'];
  readonly paymentId?: string;
  readonly refundId?: string;
}

/**
 * Создаёт чек по подтверждённому preview: сверяет previewHash и сохраняет
 * неизменяемый снимок. Ничего не отправляет. Идемпотентно по request_id.
 */
export async function createReceipt(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly input: CreateFiscalReceiptInput;
  },
): Promise<FiscalReceiptDto> {
  const { companyId, userId, input } = params;
  const kind = input.kind ?? 'sale';
  if (kind === 'refund' && input.refundId === undefined) {
    throw new ValidationError('Для чека возврата нужен refundId');
  }
  if (input.intent !== undefined && kind === 'sale' && input.intent !== 'sell') {
    throw new ValidationError('Для чека продажи intent должен быть sell');
  }
  if (input.intent !== undefined && kind === 'refund' && input.intent !== 'sellReturn') {
    throw new ValidationError('Для чека возврата intent должен быть sellReturn');
  }
  const existing = await findByRequest(db, companyId, input.requestId);

  if (existing !== undefined) {
    return toDto(existing);
  }

  if (kind === 'refund' && input.refundId !== undefined) {
    const refundReceiptRows = await db
      .select()
      .from(fiscalReceipts)
      .where(
        and(
          eq(fiscalReceipts.companyId, companyId),
          eq(fiscalReceipts.kind, 'refund'),
          eq(fiscalReceipts.refundId, input.refundId),
        ),
      )
      .limit(1);
    const existingRefundReceipt = refundReceiptRows[0];

    if (existingRefundReceipt !== undefined) {
      return toDto(existingRefundReceipt);
    }
  }

  if (input.paymentId !== undefined) {
    const rows = await db
      .select({ id: payments.id, orderId: payments.orderId })
      .from(payments)
      .where(and(eq(payments.id, input.paymentId), eq(payments.companyId, companyId)))
      .limit(1);
    const payment = rows[0];

    if (payment === undefined) {
      throw new ValidationError('Платёж для чека не найден');
    }
    if (payment.orderId !== input.orderId) {
      throw new ValidationError('Платёж относится к другому заказу');
    }
  }

  if (input.refundId !== undefined) {
    const rows = await db
      .select({ id: refunds.id, orderId: refunds.orderId })
      .from(refunds)
      .where(and(eq(refunds.id, input.refundId), eq(refunds.companyId, companyId)))
      .limit(1);
    const refund = rows[0];

    if (refund === undefined) {
      throw new ValidationError('Возврат для чека не найден');
    }
    if (refund.orderId !== input.orderId) {
      throw new ValidationError('Возврат относится к другому заказу');
    }
  }

  if (kind === 'sale' && (input.purpose === undefined || input.paymentMethod === undefined)) {
    throw new ValidationError('Для чека продажи нужны purpose и paymentMethod');
  }
  const { preview } = await buildFiscalPreview(db, {
    companyId,
    request:
      kind === 'refund'
        ? {
            orderId: input.orderId,
            kind: 'refund',
            refundId: input.refundId,
            ...(input.sourceReceiptId === undefined
              ? {}
              : { sourceReceiptId: input.sourceReceiptId }),
            ...(input.allocations === undefined ? {} : { allocations: input.allocations }),
            print: input.print,
          }
        : {
            orderId: input.orderId,
            kind: 'sale',
            purpose: input.purpose!,
            paymentMethod: input.paymentMethod!,
            allocations: input.allocations,
            recipient: input.recipient,
            print: input.print,
            vat: input.vat,
          },
  });

  if (preview.previewHash !== input.previewHash) {
    throw new AppError(
      'PREVIEW_CHANGED',
      'Данные чека изменились после предпросмотра: обновите предпросмотр и повторите создание',
      409,
    );
  }

  const snapshot: Record<string, unknown> = {
    ...(preview as unknown as Record<string, unknown>),
    orderId: input.orderId,
  };

  try {
    const refundBlocked = kind === 'refund' && !preview.canSend;
    const insertValues: NewFiscalReceipt = {
      companyId,
      paymentId: input.paymentId ?? null,
      refundId: input.refundId ?? null,
      provider: 'comitet',
      kind,
      amountKopecks: preview.totalKopecks,
      status: refundBlocked ? 'blocked_external' : 'pending',
      purpose: preview.purpose,
      preview: snapshot,
      previewHash: preview.previewHash,
      requestId: input.requestId,
      errorCode: refundBlocked ? 'FISCAL_PREVIEW_ISSUES' : null,
      errorMessage: refundBlocked ? preview.issues.join('; ').slice(0, 2_000) : null,
      updatedAt: new Date(),
    };

    const rows = await db.insert(fiscalReceipts).values(insertValues).returning();
    const row = rows[0];

    if (row === undefined) {
      throw new Error('Не удалось создать фискальный чек');
    }

    await writeAudit(db, {
      companyId,
      actorUserId: userId,
      action: 'fiscal.receipt_created',
      entity: 'fiscal_receipt',
      entityId: row.id,
      metadata: {
        receiptId: row.id,
        orderId: input.orderId,
        amountKopecks: row.amountKopecks,
        purpose: row.purpose,
        kind: row.kind,
        sourceReceiptId: input.sourceReceiptId ?? null,
        previewHash: row.previewHash,
      },
    });

    return toDto(row);
  } catch (error) {
    if (isUniqueViolation(error)) {
      const raced = await findByRequest(db, companyId, input.requestId);

      if (raced !== undefined) {
        return toDto(raced);
      }
    }

    throw error;
  }
}

export interface SendFiscalReceiptResult {
  readonly receipt: FiscalReceiptDto;
}

/**
 * Отправляет чек в КОМТЕТ (POST задачи).
 * `dispatched_at` пишется ДО внешнего POST; unknown не превращается в failed и
 * не даёт автоматического повтора. Payment/refund не меняются.
 */
export async function sendReceipt(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string | null;
    readonly receiptId: string;
    readonly transport?: Parameters<typeof createComitetAdapterForCompany>[1]['transport'];
  },
): Promise<SendFiscalReceiptResult> {
  const row = await findReceipt(db, params.companyId, params.receiptId);

  if (row === undefined) {
    throw new NotFoundError('Фискальный чек не найден');
  }

  if (row.status === 'unknown') {
    throw new AppError(
      'RECEIPT_UNKNOWN_NO_RETRY',
      'Исход отправки чека неизвестен: автоматический повтор запрещён, нужна сверка в кабинете КОМТЕТ',
      409,
    );
  }

  if (row.status === 'succeeded' || row.taskId !== null) {
    throw new AppError('RECEIPT_ALREADY_SENT', 'Чек уже отправлен в КОМТЕТ', 409);
  }

  if (row.dispatchedAt !== null) {
    throw new AppError(
      'RECEIPT_ALREADY_DISPATCHED',
      'Чек уже был отправлен (dispatched_at выставлен): повторный POST запрещён',
      409,
    );
  }

  if (row.status !== 'pending') {
    throw new AppError(
      'RECEIPT_NOT_SENDABLE',
      `Отправить можно только pending-чек, текущий статус «${row.status}»`,
      409,
    );
  }

  const preview = row.preview as unknown as KomtetPreview;

  if (preview === null || typeof preview !== 'object' || row.previewHash === null) {
    throw new AppError('RECEIPT_PREVIEW_MISSING', 'У чека отсутствует снимок предпросмотра', 409);
  }

  const adapter = await createComitetAdapterForCompany(db, {
    companyId: params.companyId,
    transport: params.transport,
  });

  // Фиксируем факт отправки ДО внешнего вызова: crash/timeout не позволит POST повторно.
  const dispatchedAt = new Date();
  await db
    .update(fiscalReceipts)
    .set({ dispatchedAt, updatedAt: dispatchedAt })
    .where(eq(fiscalReceipts.id, row.id));

  const body = buildKomtetReceiptBody(preview);
  let outcome;

  try {
    outcome = await adapter.createTask({
      requestId: row.requestId ?? row.id,
      amountKopecks: row.amountKopecks,
      receipt: body,
    });
  } catch (error) {
    // Адаптер не должен бросать на бизнес-ошибках, но неизвестное исключение = unknown.
    const message = error instanceof Error ? error.message : String(error);

    await db
      .update(fiscalReceipts)
      .set({
        status: 'unknown',
        errorMessage: `Исход отправки неизвестен: ${message}`,
        updatedAt: new Date(),
      })
      .where(eq(fiscalReceipts.id, row.id));
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'fiscal.receipt_unknown',
      entity: 'fiscal_receipt',
      entityId: row.id,
      metadata: { receiptId: row.id, error: message },
    });

    throw new AppError(
      'RECEIPT_SEND_UNKNOWN',
      'Исход отправки чека неизвестен: нужна сверка в кабинете КОМТЕТ',
      502,
    );
  }

  const now = new Date();
  const baseUpdate = {
    taskId: outcome.taskId ?? row.taskId,
    providerState: outcome.state ?? outcome.outcome,
    errorMessage: outcome.errorMessage ?? null,
    updatedAt: now,
  };

  if (outcome.outcome === 'succeeded') {
    await db
      .update(fiscalReceipts)
      .set({
        ...baseUpdate,
        status: 'succeeded',
        providerState: outcome.state ?? 'done',
        fiscalDocNo: outcome.fiscalDocNo ?? null,
        fiscalData: outcome.fiscalData ?? null,
        lastSyncedAt: now,
      })
      .where(eq(fiscalReceipts.id, row.id));
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'fiscal.receipt_sent',
      entity: 'fiscal_receipt',
      entityId: row.id,
      metadata: { receiptId: row.id, status: 'succeeded', taskId: outcome.taskId ?? null },
    });
  } else if (outcome.outcome === 'queued') {
    await db
      .update(fiscalReceipts)
      .set({ ...baseUpdate, status: 'queued' })
      .where(eq(fiscalReceipts.id, row.id));
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'fiscal.receipt_sent',
      entity: 'fiscal_receipt',
      entityId: row.id,
      metadata: { receiptId: row.id, status: 'queued', taskId: outcome.taskId ?? null },
    });
  } else if (outcome.outcome === 'blocked_external') {
    await db
      .update(fiscalReceipts)
      .set({
        ...baseUpdate,
        status: 'blocked_external',
        errorMessage: outcome.errorMessage ?? 'КОМТЕТ не настроен',
      })
      .where(eq(fiscalReceipts.id, row.id));
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'fiscal.receipt_blocked',
      entity: 'fiscal_receipt',
      entityId: row.id,
      metadata: { receiptId: row.id, status: 'blocked_external' },
    });
  } else {
    const status = outcome.outcome === 'unknown' ? 'unknown' : 'failed';
    await db
      .update(fiscalReceipts)
      .set({
        ...baseUpdate,
        status,
        errorMessage: outcome.errorMessage ?? 'Чек не отправлен: ошибка КОМТЕТ',
      })
      .where(eq(fiscalReceipts.id, row.id));
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: status === 'unknown' ? 'fiscal.receipt_unknown' : 'fiscal.receipt_failed',
      entity: 'fiscal_receipt',
      entityId: row.id,
      metadata: {
        receiptId: row.id,
        status,
        errorCode: outcome.errorCode ?? null,
      },
    });
  }

  const updated = await findReceipt(db, params.companyId, row.id);

  if (updated === undefined) {
    throw new NotFoundError('Фискальный чек не найден');
  }

  return { receipt: toDto(updated) };
}

/**
 * Синхронизирует состояние задачи из КОМТЕТ (GET, только чтение).
 * Успех — только `done` + непустой `fiscal_data.n` + совпадающая сумма.
 */
export async function syncReceipt(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string | null;
    readonly receiptId: string;
    readonly transport?: Parameters<typeof createComitetAdapterForCompany>[1]['transport'];
  },
): Promise<SendFiscalReceiptResult> {
  const row = await findReceipt(db, params.companyId, params.receiptId);

  if (row === undefined) {
    throw new NotFoundError('Фискальный чек не найден');
  }

  if (row.taskId === null) {
    throw new AppError('RECEIPT_NOT_SENT', 'Чек ещё не отправлен: синхронизация недоступна', 409);
  }

  if (row.status !== 'queued' && row.status !== 'unknown') {
    throw new AppError(
      'RECEIPT_NOT_SYNCABLE',
      `Синхронизация доступна для queued/unknown, текущий статус «${row.status}»`,
      409,
    );
  }

  const adapter = await createComitetAdapterForCompany(db, {
    companyId: params.companyId,
    transport: params.transport,
  });
  const outcome = await adapter.readTask(row.taskId);
  const now = new Date();

  const baseUpdate = {
    providerState: outcome.state ?? row.providerState,
    lastSyncedAt: now,
    updatedAt: now,
  };

  if (outcome.outcome === 'succeeded') {
    const fiscalDocNo = outcome.fiscalDocNo ?? null;
    const fiscalData = outcome.fiscalData ?? null;
    const fiscalSum = fiscalData === null ? null : parseFiscalSumKopecks(fiscalData['s']);

    if (fiscalDocNo === null) {
      await db
        .update(fiscalReceipts)
        .set({
          ...baseUpdate,
          status: 'failed',
          errorMessage: 'КОМТЕТ сообщил done без номера фискального документа',
        })
        .where(eq(fiscalReceipts.id, row.id));
      throw new AppError(
        'FISCAL_DOC_MISSING',
        'КОМТЕТ сообщил done без номера фискального документа: чек не считается фискализированным',
        502,
      );
    }

    if (fiscalSum !== null && fiscalSum !== row.amountKopecks) {
      await db
        .update(fiscalReceipts)
        .set({
          ...baseUpdate,
          status: 'failed',
          fiscalDocNo,
          fiscalData,
          errorMessage: `Сумма в fiscal_data (${fiscalSum}) не совпадает с суммой чека (${row.amountKopecks})`,
        })
        .where(eq(fiscalReceipts.id, row.id));
      await writeAudit(db, {
        companyId: params.companyId,
        actorUserId: params.userId,
        action: 'fiscal.receipt_sync_failed',
        entity: 'fiscal_receipt',
        entityId: row.id,
        metadata: { receiptId: row.id, reason: 'amount_mismatch' },
      });
      throw new AppError(
        'FISCAL_AMOUNT_MISMATCH',
        'Сумма подтверждённого чека не совпадает: результат не принят',
        502,
      );
    }

    await db
      .update(fiscalReceipts)
      .set({
        ...baseUpdate,
        status: 'succeeded',
        fiscalDocNo,
        fiscalData,
        errorMessage: null,
      })
      .where(eq(fiscalReceipts.id, row.id));
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'fiscal.receipt_synced',
      entity: 'fiscal_receipt',
      entityId: row.id,
      metadata: { receiptId: row.id, status: 'succeeded', fiscalDocNo },
    });
  } else if (outcome.outcome === 'failed' || outcome.outcome === 'blocked_external') {
    const status = outcome.outcome === 'failed' ? 'failed' : 'blocked_external';
    await db
      .update(fiscalReceipts)
      .set({
        ...baseUpdate,
        status,
        errorMessage: outcome.errorMessage ?? 'КОМТЕТ не подтвердил чек',
      })
      .where(eq(fiscalReceipts.id, row.id));
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'fiscal.receipt_sync_failed',
      entity: 'fiscal_receipt',
      entityId: row.id,
      metadata: { receiptId: row.id, status, errorCode: outcome.errorCode ?? null },
    });
  } else {
    // queued/unknown: статус не «успех», но фиксируем последнюю синхронизацию.
    await db
      .update(fiscalReceipts)
      .set({
        ...baseUpdate,
        errorMessage: outcome.outcome === 'unknown' ? (outcome.errorMessage ?? null) : null,
      })
      .where(eq(fiscalReceipts.id, row.id));
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'fiscal.receipt_synced',
      entity: 'fiscal_receipt',
      entityId: row.id,
      metadata: { receiptId: row.id, status: row.status, providerState: outcome.state ?? null },
    });
  }

  const updated = await findReceipt(db, params.companyId, row.id);

  if (updated === undefined) {
    throw new NotFoundError('Фискальный чек не найден');
  }

  return { receipt: toDto(updated) };
}

export interface ListFiscalReceiptsFilter {
  readonly orderId?: string;
  readonly status?: string;
  readonly limit: number;
  readonly offset: number;
}

export async function listReceipts(
  db: Database,
  companyId: string,
  filter: ListFiscalReceiptsFilter,
): Promise<{ items: readonly FiscalReceiptDto[]; total: number }> {
  const conditions = [eq(fiscalReceipts.companyId, companyId)];

  if (filter.orderId !== undefined) {
    conditions.push(sql`${fiscalReceipts.preview}->>'orderId' = ${filter.orderId}`);
  }
  if (filter.status !== undefined) {
    conditions.push(eq(fiscalReceipts.status, filter.status));
  }

  const rows = await db
    .select()
    .from(fiscalReceipts)
    .where(and(...conditions))
    .orderBy(desc(fiscalReceipts.createdAt))
    .limit(filter.limit)
    .offset(filter.offset);

  const countRows = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(fiscalReceipts)
    .where(and(...conditions));

  return {
    items: rows.map(toDto),
    total: countRows[0]?.total ?? 0,
  };
}

export async function getReceipt(
  db: Database,
  companyId: string,
  receiptId: string,
): Promise<FiscalReceiptDto | null> {
  const row = await findReceipt(db, companyId, receiptId);

  return row === undefined ? null : toDto(row);
}

/** Pending-чеки старше N секунд без dispatch — кандидаты outbox-обработчика. */
export async function listOutboxCandidates(
  db: Database,
  options: {
    readonly companyId?: string | null;
    readonly minAgeSeconds: number;
    readonly limit?: number;
    readonly now?: Date;
  },
): Promise<readonly FiscalReceiptDto[]> {
  const cutoff = new Date((options.now ?? new Date()).getTime() - options.minAgeSeconds * 1_000);
  const conditions = [
    eq(fiscalReceipts.status, 'pending'),
    sql`${fiscalReceipts.dispatchedAt} is null`,
    sql`${fiscalReceipts.createdAt} < ${cutoff.toISOString()}::timestamptz`,
  ];

  if (options.companyId !== null && options.companyId !== undefined) {
    conditions.push(eq(fiscalReceipts.companyId, options.companyId));
  }

  const rows = await db
    .select()
    .from(fiscalReceipts)
    .where(and(...conditions))
    .orderBy(fiscalReceipts.createdAt)
    .limit(options.limit ?? 20);

  return rows.map(toDto);
}
