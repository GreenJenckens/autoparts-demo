/**
 * Контекст ручного восстановления агента 0.6.4
 * (`POST /api/terminal-agent/v1/commands/:id/manual-resolution-context`).
 *
 * Контракт снят с C#-агента 0.6.4 (ManualResolution.cs / docs/
 * terminal-manual-resolution.md): запрос {agentId, claimToken}, ответ — ровно
 * 17 полей, sourceResultHash — SHA-256 канонического результата, а descriptor
 * manualResolution связан NUL-хешем receiptHash. Ручное решение остаётся
 * решением оператора (authority=operator, bankVerified=false), endpoint только
 * читает состояние; денег/банковских команд/фискальных чеков не создаёт.
 */
import { timingSafeEqual } from 'node:crypto';

import {
  AppError,
  NotFoundError,
} from '@autopartsdemo/core';
import type { Database, TerminalCommand } from '@autopartsdemo/db';
import { terminalCommands } from '@autopartsdemo/db';
import { and, eq } from 'drizzle-orm';

import { sha256Hex } from '../lib/crypto.js';
import {
  canonicalJson,
  sanitizeBankMessage,
  type TerminalAgentContext,
} from './terminal-agent.js';

export const MANUAL_RESOLUTION_CONTEXT_VERSION = 1;

const UUID_D_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const DIGEST_RE = /^[a-f0-9]{64}$/u;
const MAX_AMOUNT_DIGITS = 12;
const MAX_BANK_TERMINAL_ID = 80;
const MAX_BUSINESS_TIME = 253_402_300_799;

export interface ManualResolutionSourceResult {
  readonly outcome: 'unknown';
  readonly kind: 'purchase_card' | 'purchase_sbp';
  readonly commandId: string;
  readonly terminalId: string;
  readonly amountKopecks: string;
  readonly currency: 'RUB';
  readonly method: 'card' | 'sbp' | null;
  readonly bankTerminalId: string | null;
  readonly bankOperationId: string | null;
  readonly rrn: string | null;
  readonly responseCode: string | null;
  readonly authorizationCode: string | null;
  readonly occurredAt: number;
  readonly message: string | null;
  readonly sbpOriginalId?: string;
}

export interface ManualResolutionDescriptorDto {
  readonly version: 1;
  readonly id: string;
  readonly sourceCommandId: string;
  readonly agentId: string;
  readonly terminalId: string;
  readonly bankTerminalId: string;
  readonly kind: 'purchase_card' | 'purchase_sbp';
  readonly amountKopecks: string;
  readonly currency: 'RUB';
  readonly sourceResultHash: string;
  readonly sourceDefinitionHash: string;
  readonly sourcePreparedHash: string;
  readonly sourceFingerprint: string;
  readonly decision: 'payment_confirmed' | 'cancel_confirmed';
  readonly method: 'card' | 'sbp' | null;
  readonly actorId: string;
  readonly evidenceHash: string;
  readonly occurredAt: number;
  readonly confirmedAt: number;
  readonly operationId: string | null;
  readonly receiptId: string | null;
  readonly authority: 'operator';
  readonly bankVerified: false;
  readonly receiptHash: string;
}

export interface ManualResolutionContextConflictDto {
  readonly id: string;
  readonly resultHash: string;
  readonly createdAt: number;
}

export interface ManualResolutionContextDto {
  readonly version: 1;
  readonly commandId: string;
  readonly agentId: string;
  readonly terminalId: string;
  readonly bankTerminalId: string;
  readonly kind: 'purchase_card' | 'purchase_sbp';
  readonly amountKopecks: string;
  readonly currency: 'RUB';
  readonly sourceResultHash: string;
  readonly sourceDefinitionHash: string;
  readonly sourcePreparedHash: string;
  readonly sourceFingerprint: string;
  readonly state: 'unknown' | 'manually_paid' | 'manually_cancelled';
  readonly hold: boolean;
  readonly conflict: ManualResolutionContextConflictDto | null;
  readonly manualResolution: ManualResolutionDescriptorDto | null;
  readonly sourceResult: ManualResolutionSourceResult;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function uuidOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.toLowerCase();

  return UUID_D_RE.test(normalized) ? normalized : null;
}

function uuidFromDigest(digest: string): string {
  const hex = digest.slice(0, 32).split('');

  return `${hex.slice(0, 8).join('')}-${hex.slice(8, 12).join('')}-4${hex.slice(13, 16).join('')}-a${hex.slice(17, 20).join('')}-${hex.slice(20, 32).join('')}`;
}

function requiredUuid(value: unknown, label: string): string {
  const result = uuidOrNull(value);
  if (result === null) throw new AppError('MANUAL_RESOLUTION_INVALID', `Некорректный ${label}`, 409);

  return result;
}

function digestOrNull(value: unknown): string | null {
  return typeof value === 'string' && DIGEST_RE.test(value) ? value : null;
}

function nullableText(value: unknown, maximum: number): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' && value.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value)
    ? value
    : null;
}

function unixSeconds(value: Date | null | undefined, fallback: number): number {
  if (value === null || value === undefined || Number.isNaN(value.getTime())) return fallback;
  const seconds = Math.floor(value.getTime() / 1_000);

  return Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= MAX_BUSINESS_TIME
    ? seconds
    : fallback;
}

/** C# ManualResolutionWire.Quote: JSON-строка/`null` без HTML-экранирования. */
export function quoteManualResult(value: string | null): string {
  if (value === null) return 'null';
  let out = '"';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const character = value[index] ?? '';
    switch (character) {
      case '"':
        out += '\\"';
        break;
      case '\\':
        out += '\\\\';
        break;
      case '\b':
        out += '\\b';
        break;
      case '\f':
        out += '\\f';
        break;
      case '\n':
        out += '\\n';
        break;
      case '\r':
        out += '\\r';
        break;
      case '\t':
        out += '\\t';
        break;
      default:
        if (code < 32) {
          out += `\\u${code.toString(16).padStart(4, '0')}`;
        } else if (code >= 0xd800 && code <= 0xdbff) {
          const next = value[index + 1];
          if (next === undefined || next.charCodeAt(0) < 0xdc00 || next.charCodeAt(0) > 0xdfff) {
            throw new Error('Некорректная UTF-16 последовательность в результате');
          }
          out += character + next;
          index += 1;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          throw new Error('Некорректная UTF-16 последовательность в результате');
        } else {
          out += character;
        }
        break;
    }
  }

  return `${out}"`;
}

/** Канонический результат ровно в порядке C# ManualResolutionWire.CanonicalResult. */
export function canonicalSourceResult(result: ManualResolutionSourceResult): string {
  const pieces = [
    `"outcome":${quoteManualResult(result.outcome)}`,
    `"kind":${quoteManualResult(result.kind)}`,
    `"commandId":${quoteManualResult(result.commandId)}`,
    `"terminalId":${quoteManualResult(result.terminalId)}`,
    `"amountKopecks":${quoteManualResult(result.amountKopecks)}`,
    `"currency":${quoteManualResult(result.currency)}`,
    `"method":${quoteManualResult(result.method)}`,
    `"bankTerminalId":${quoteManualResult(result.bankTerminalId)}`,
    `"bankOperationId":${quoteManualResult(result.bankOperationId)}`,
    `"rrn":${quoteManualResult(result.rrn)}`,
    `"responseCode":${quoteManualResult(result.responseCode)}`,
    `"authorizationCode":${quoteManualResult(result.authorizationCode)}`,
    `"occurredAt":${String(result.occurredAt)}`,
    `"message":${quoteManualResult(result.message)}`,
  ];
  if (result.sbpOriginalId !== undefined) {
    pieces.push(`"sbpOriginalId":${quoteManualResult(result.sbpOriginalId)}`);
  }

  return `{${pieces.join(',')}}`;
}

export function sourceResultHash(result: ManualResolutionSourceResult): string {
  return sha256Hex(canonicalSourceResult(result));
}

/** SHA-256 NUL-последовательности полей descriptor (C# ReceiptHash). */
export function manualResolutionReceiptHash(
  descriptor: Omit<ManualResolutionDescriptorDto, 'receiptHash'>,
): string {
  return sha256Hex(
    [
      'autoparts-demo.invalid.v1',
      descriptor.id,
      descriptor.sourceCommandId,
      descriptor.agentId,
      descriptor.terminalId,
      descriptor.bankTerminalId,
      descriptor.kind,
      descriptor.amountKopecks,
      'RUB',
      descriptor.sourceResultHash,
      descriptor.sourceDefinitionHash,
      descriptor.sourcePreparedHash,
      descriptor.sourceFingerprint,
      descriptor.decision,
      descriptor.method ?? '',
      descriptor.actorId,
      descriptor.evidenceHash,
      String(descriptor.occurredAt),
      String(descriptor.confirmedAt),
      descriptor.operationId ?? '',
      descriptor.receiptId ?? '',
      'operator',
      'false',
    ].join('\0'),
  );
}

function methodForKind(kind: 'purchase_card' | 'purchase_sbp'): 'card' | 'sbp' {
  return kind === 'purchase_sbp' ? 'sbp' : 'card';
}

function extractManualDecision(
  result: Record<string, unknown>,
): Record<string, unknown> | null {
  const manual = result['manualResolution'];
  if (manual === null || manual === undefined) return null;
  if (!isRecord(manual)) {
    throw new AppError('MANUAL_RESOLUTION_INVALID', 'Повреждённое ручное решение команды', 409);
  }
  const decision = manual['decision'];
  if (decision !== 'payment_confirmed' && decision !== 'cancel_confirmed') {
    throw new AppError('MANUAL_RESOLUTION_INVALID', 'Некорректное решение оператора', 409);
  }

  return manual;
}

function buildSourceResult(
  command: TerminalCommand,
): ManualResolutionSourceResult {
  const result = command.result;
  if (result === null) {
    throw new AppError('COMMAND_NOT_RECOVERABLE', 'У команды нет исходного результата для восстановления', 409);
  }
  if (result['outcome'] !== 'unknown') {
    throw new AppError('COMMAND_NOT_RECOVERABLE', 'Восстановление доступно только для unknown-команды', 409);
  }
  if (command.protocolKind !== 'purchase_card' && command.protocolKind !== 'purchase_sbp') {
    throw new AppError('COMMAND_NOT_RECOVERABLE', 'Восстановление поддерживается только для purchase_card/purchase_sbp', 409);
  }
  const kind = command.protocolKind;
  const amountKopecks = String(command.amountKopecks);
  if (!new RegExp(`^[1-9]\\d{0,${MAX_AMOUNT_DIGITS - 1}}$`, 'u').test(amountKopecks)) {
    throw new AppError('COMMAND_NOT_RECOVERABLE', 'Сумма команды не поддерживается протоколом ручного восстановления', 409);
  }
  const bankTerminalId = nullableText(result['bankTerminalId'], MAX_BANK_TERMINAL_ID);
  const fallbackOccurredAt = unixSeconds(
    command.startedAt ?? command.finishedAt ?? command.updatedAt ?? command.createdAt,
    0,
  );
  const rawOccurredAt = result['occurredAt'];
  const occurredAt =
    typeof rawOccurredAt === 'number' &&
    Number.isSafeInteger(rawOccurredAt) &&
    rawOccurredAt >= 0 &&
    rawOccurredAt <= MAX_BUSINESS_TIME
      ? rawOccurredAt
      : fallbackOccurredAt;
  const rawMessage = result['message'];
  const message = typeof rawMessage === 'string' ? sanitizeBankMessage(rawMessage) : null;
  const sbpOriginalId = nullableText(result['sbpOriginalId'], 128);

  return {
    outcome: 'unknown',
    kind,
    commandId: command.id,
    terminalId: requiredUuid(command.terminalId, 'terminalId'),
    amountKopecks,
    currency: 'RUB',
    method: result['method'] === 'card' || result['method'] === 'sbp' ? result['method'] : null,
    bankTerminalId,
    bankOperationId: nullableText(result['bankOperationId'], 128),
    rrn: nullableText(result['rrn'], 64),
    responseCode: nullableText(result['responseCode'], 64),
    authorizationCode: nullableText(result['authorizationCode'], 64),
    occurredAt,
    message,
    ...(sbpOriginalId === null ? {} : { sbpOriginalId }),
  };
}

interface SourceBindingHashes {
  readonly sourceDefinitionHash: string;
  readonly sourcePreparedHash: string;
  readonly sourceFingerprint: string;
}

function buildBindingHashes(
  command: TerminalCommand,
  context: TerminalAgentContext,
  source: ManualResolutionSourceResult,
  sourceHash: string,
): SourceBindingHashes {
  const definition = {
    version: 1,
    commandId: command.id,
    agentId: context.agent.id,
    terminalId: command.terminalId,
    kind: source.kind,
    amountKopecks: source.amountKopecks,
    currency: 'RUB',
    bankTerminalId: source.bankTerminalId,
    contractId: command.contractId,
    orderId: command.orderId,
    sourceCommandId: command.sourceCommandId,
    requestId: command.requestId,
  };
  const sourceDefinitionHash = sha256Hex(canonicalJson(definition));
  const prepared = {
    definitionHash: sourceDefinitionHash,
    paymentId: command.paymentId,
    refundId: command.refundId,
    requestId: command.requestId,
    createdAt: unixSeconds(command.createdAt, 0),
    expiresAt: unixSeconds(command.expiresAt, 0),
    amountKopecks: source.amountKopecks,
    currency: 'RUB',
  };
  const sourcePreparedHash = sha256Hex(canonicalJson(prepared));
  const fingerprint = {
    version: 1,
    agentId: context.agent.id,
    terminalId: command.terminalId,
    commandId: command.id,
    claimTokenHash: command.claimTokenHash,
    resultHash: command.resultHash ?? sourceHash,
    contractId: command.contractId,
    updatedAt: unixSeconds(command.updatedAt, 0),
  };

  return {
    sourceDefinitionHash,
    sourcePreparedHash,
    sourceFingerprint: sha256Hex(canonicalJson(fingerprint)),
  };
}

function buildConflict(
  command: TerminalCommand,
  result: Record<string, unknown>,
): ManualResolutionContextConflictDto | null {
  const late = result['bankLateResult'];
  const conflictFlag = result['conflict'];
  if (conflictFlag !== true && late === undefined) return null;
  const resultHash = sha256Hex(canonicalJson(late ?? result));
  const createdAt = unixSeconds(command.updatedAt ?? command.finishedAt ?? command.createdAt, 0);

  return {
    id: uuidFromDigest(sha256Hex(`conflict\0${command.id}\0${resultHash}`)),
    resultHash,
    createdAt,
  };
}

function buildManualResolution(
  command: TerminalCommand,
  context: TerminalAgentContext,
  source: ManualResolutionSourceResult,
  sourceHash: string,
  hashes: SourceBindingHashes,
  bankTerminalId: string,
): ManualResolutionDescriptorDto | null {
  const result = command.result;
  if (result === null) return null;
  const manual = extractManualDecision(result);
  if (manual === null) return null;

  const decision = manual['decision'] as 'payment_confirmed' | 'cancel_confirmed';
  const confirmedFallback = unixSeconds(
    command.finishedAt ?? command.updatedAt ?? command.createdAt,
    source.occurredAt,
  );
  const rawConfirmed = typeof manual['resolvedAt'] === 'string' ? Date.parse(manual['resolvedAt']) : Number.NaN;
  const parsedConfirmed = Number.isFinite(rawConfirmed)
    ? Math.floor(rawConfirmed / 1_000)
    : confirmedFallback;
  const confirmedAt =
    Number.isSafeInteger(parsedConfirmed) &&
    parsedConfirmed >= 0 &&
    parsedConfirmed <= MAX_BUSINESS_TIME &&
    parsedConfirmed >= source.occurredAt - 300
      ? parsedConfirmed
      : Math.max(source.occurredAt, confirmedFallback);
  const actorId =
    uuidOrNull(manual['resolvedBy']) ??
    uuidOrNull(command.createdBy) ??
    uuidFromDigest(sha256Hex(`manual-actor\0${command.id}\0${decision}\0${confirmedAt}`));
  const id =
    uuidOrNull(manual['id']) ??
    uuidFromDigest(sha256Hex(`manual-resolution\0${command.id}\0${decision}\0${confirmedAt}`));
  const evidence = typeof manual['evidence'] === 'string' ? manual['evidence'] : '';
  const evidenceHash = sha256Hex(evidence);
  const operationId = decision === 'payment_confirmed' ? command.id : null;
  const receiptId = decision === 'payment_confirmed' ? command.id : null;
  const method = decision === 'payment_confirmed' ? (source.method ?? methodForKind(source.kind)) : null;

  const descriptor = {
    version: 1 as const,
    id,
    sourceCommandId: command.id,
    agentId: context.agent.id,
    terminalId: command.terminalId ?? '',
    bankTerminalId,
    kind: source.kind,
    amountKopecks: source.amountKopecks,
    currency: 'RUB' as const,
    sourceResultHash: sourceHash,
    sourceDefinitionHash: hashes.sourceDefinitionHash,
    sourcePreparedHash: hashes.sourcePreparedHash,
    sourceFingerprint: hashes.sourceFingerprint,
    decision,
    method,
    actorId,
    evidenceHash,
    occurredAt: source.occurredAt,
    confirmedAt,
    operationId,
    receiptId,
    authority: 'operator' as const,
    bankVerified: false as const,
  };

  return { ...descriptor, receiptHash: manualResolutionReceiptHash(descriptor) };
}

/**
 * Читает и нормализует контекст ручного восстановления для активного агента.
 * Не изменяет БД и не отправляет банковских/фискальных команд.
 */
export async function getManualResolutionContext(
  db: Database,
  context: TerminalAgentContext,
  commandId: string,
  claimToken: string,
): Promise<ManualResolutionContextDto> {
  const rows = await db
    .select()
    .from(terminalCommands)
    .where(
      and(
        eq(terminalCommands.id, commandId),
        eq(terminalCommands.companyId, context.agent.companyId),
      ),
    )
    .limit(1);
  const command = rows[0];

  if (command === undefined || command.terminalId !== context.terminal.id) {
    throw new NotFoundError('Команда терминала не найдена');
  }
  // Команда без agentId (например, отменена до poll) не принадлежит ни одному
  // агенту: не раскрываем чужие команды, но своему терминалу отвечаем 409 ниже.
  if (command.agentId !== null && command.agentId !== context.agent.id) {
    throw new NotFoundError('Команда терминала не найдена');
  }

  if (command.claimTokenHash === null) {
    throw new AppError('CLAIM_TOKEN_MISMATCH', 'У команды нет активного claimToken для восстановления', 409);
  }
  const supplied = Buffer.from(sha256Hex(claimToken.trim()), 'hex');
  const expected = Buffer.from(command.claimTokenHash, 'hex');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new AppError('CLAIM_TOKEN_MISMATCH', 'Недопустимый claimToken для восстановления', 409);
  }

  const source = buildSourceResult(command);
  const sourceHash = sourceResultHash(source);
  const hashes = buildBindingHashes(command, context, source, sourceHash);
  const bankTerminalId =
    nullableText((command.result ?? {})['bankTerminalId'], MAX_BANK_TERMINAL_ID) ??
    nullableText(context.terminal.bankTerminalId, MAX_BANK_TERMINAL_ID);
  if (bankTerminalId === null || bankTerminalId.length === 0) {
    throw new AppError('BANK_TERMINAL_ID_MISSING', 'Не задан физический bankTerminalId терминала', 409);
  }
  const manual = buildManualResolution(command, context, source, sourceHash, hashes, bankTerminalId);

  if (manual === null && command.agentState !== 'unknown') {
    throw new AppError('COMMAND_NOT_RECOVERABLE', 'Команда уже завершена и не требует ручного восстановления', 409);
  }
  if (manual !== null && !['unknown', 'approved', 'cancelled'].includes(command.agentState ?? '')) {
    throw new AppError('COMMAND_NOT_RECOVERABLE', 'Ручное решение несовместимо с состоянием команды', 409);
  }

  const result = (command.result ?? {}) as Record<string, unknown>;
  const conflict = buildConflict(command, result);
  const hold = conflict !== null;
  const state: ManualResolutionContextDto['state'] = hold
    ? 'unknown'
    : manual === null
      ? 'unknown'
      : manual.decision === 'payment_confirmed'
        ? 'manually_paid'
        : 'manually_cancelled';

  return {
    version: MANUAL_RESOLUTION_CONTEXT_VERSION,
    commandId: command.id,
    agentId: context.agent.id,
    terminalId: context.terminal.id,
    bankTerminalId,
    kind: source.kind,
    amountKopecks: source.amountKopecks,
    currency: 'RUB',
    sourceResultHash: sourceHash,
    sourceDefinitionHash: hashes.sourceDefinitionHash,
    sourcePreparedHash: hashes.sourcePreparedHash,
    sourceFingerprint: hashes.sourceFingerprint,
    state,
    hold,
    conflict,
    manualResolution: manual,
    sourceResult: source,
  };
}
