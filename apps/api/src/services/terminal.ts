import { randomBytes } from 'node:crypto';

import {
  AppError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '@autopartsdemo/core';
import type {
  Database,
  TerminalAgent,
  TerminalCommand,
  TerminalPairing,
  TerminalSettings,
} from '@autopartsdemo/db';
import {
  orders,
  payments,
  refunds,
  terminalAgents,
  terminalCommands,
  terminalPairings,
  terminalSettings,
} from '@autopartsdemo/db';
import { and, desc, eq, sql } from 'drizzle-orm';

import { sha256Hex } from '../lib/crypto.js';
import { isUniqueViolation } from '../lib/db.js';
import { writeAudit } from './audit.js';
import { applyApprovedTerminalMoney } from './terminal-money.js';
import {
  CLAIM_TTL_MS,
  COMMAND_TTL_MS,
  PAIRING_TTL_MS,
  canonicalJson,
  findActiveAgent,
} from './terminal-agent.js';
import {
  contractAllows,
  methodForCommandKind,
  reviewedTerminalContract,
  type TerminalContractKind,
  type TerminalPaymentMethod,
} from './terminal-contracts.js';

export const TERMINAL_PROTOCOL_COMMAND_KINDS = ['purchase_card', 'purchase_sbp', 'refund'] as const;
export type TerminalCommandKind = (typeof TERMINAL_PROTOCOL_COMMAND_KINDS)[number];

export interface TerminalSettingsDto {
  readonly id: string | null;
  readonly name: string;
  readonly workstation: string;
  readonly comPort: string | null;
  readonly bankTerminalId: string | null;
  readonly version: number;
  readonly updatedAt: string | null;
}

export interface TerminalAgentDto {
  readonly id: string;
  readonly terminalId: string;
  readonly workstation: string | null;
  readonly agentVersion: string | null;
  readonly driver: Record<string, unknown> | null;
  readonly terminal: Record<string, unknown> | null;
  readonly capabilities: readonly string[] | null;
  readonly lastSeenAt: string | null;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface TerminalCapabilityDto {
  readonly kind: TerminalContractKind;
  readonly supported: boolean;
  readonly reviewed: boolean;
  readonly available: boolean;
  readonly reason: string | null;
}

export interface TerminalCapabilitiesDto {
  readonly terminalId: string | null;
  readonly contractId: string | null;
  readonly capabilities: readonly TerminalCapabilityDto[];
}

/** Возможности reviewed-контракта активного агента для UI (не секреты). */
export async function getTerminalCapabilities(
  db: Database,
  companyId: string,
): Promise<TerminalCapabilitiesDto> {
  const settings = await loadSettingsRow(db, companyId);

  if (settings === undefined) {
    return { terminalId: null, contractId: null, capabilities: [] };
  }

  const agent = await findActiveAgent(db, companyId, settings.id);
  const contract = reviewedTerminalContract(agent?.driver ?? null);

  if (contract === null) {
    return { terminalId: settings.id, contractId: null, capabilities: [] };
  }

  const capabilities = contract.kinds.map((kind) => ({
    kind,
    supported: true,
    reviewed: true,
    available: true,
    reason: null,
  }));

  return { terminalId: settings.id, contractId: contract.id, capabilities };
}

export interface TerminalCommandDto {
  readonly id: string;
  readonly orderId: string | null;
  readonly terminalId: string | null;
  readonly agentId: string | null;
  readonly kind: string | null;
  readonly protocolKind: string | null;
  readonly contractId: string | null;
  readonly agentState: string | null;
  readonly status: string;
  readonly amountKopecks: number;
  readonly currency: 'RUB';
  readonly paymentId: string | null;
  readonly refundId: string | null;
  readonly sourceCommandId: string | null;
  readonly providerRef: string | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly requestId: string | null;
  readonly result: Record<string, unknown> | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

function toIso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function toSettingsDto(row: TerminalSettings | undefined): TerminalSettingsDto {
  if (row === undefined) {
    return {
      id: null,
      name: 'Терминал',
      workstation: '',
      comPort: null,
      bankTerminalId: null,
      version: 0,
      updatedAt: null,
    };
  }

  return {
    id: row.id,
    name: row.name,
    workstation: row.workstation,
    comPort: row.comPort,
    bankTerminalId: row.bankTerminalId,
    version: row.version,
    updatedAt: toIso(row.updatedAt),
  };
}

function toAgentDto(row: TerminalAgent): TerminalAgentDto {
  return {
    id: row.id,
    terminalId: row.terminalId,
    workstation: row.workstation,
    agentVersion: row.agentVersion,
    driver: row.driver,
    terminal: row.terminalFacts,
    capabilities: row.capabilities,
    lastSeenAt: toIso(row.lastSeenAt),
    revokedAt: toIso(row.revokedAt),
    createdAt: row.createdAt.toISOString(),
  };
}

export function toCommandDto(row: TerminalCommand): TerminalCommandDto {
  return {
    id: row.id,
    orderId: row.orderId,
    terminalId: row.terminalId,
    agentId: row.agentId,
    kind: row.kind,
    protocolKind: row.protocolKind,
    contractId: row.contractId,
    agentState: row.agentState,
    status: row.status,
    amountKopecks: row.amountKopecks,
    currency: 'RUB',
    paymentId: row.paymentId,
    refundId: row.refundId,
    sourceCommandId: row.sourceCommandId,
    providerRef: row.providerRef,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    requestId: row.requestId,
    result: row.result ?? null,
    createdAt: row.createdAt.toISOString(),
    startedAt: toIso(row.startedAt),
    finishedAt: toIso(row.finishedAt),
  };
}

async function loadSettingsRow(
  db: Database,
  companyId: string,
): Promise<TerminalSettings | undefined> {
  const rows = await db
    .select()
    .from(terminalSettings)
    .where(eq(terminalSettings.companyId, companyId))
    .limit(1);

  return rows[0];
}

export async function getTerminalSettings(
  db: Database,
  companyId: string,
): Promise<TerminalSettingsDto> {
  return toSettingsDto(await loadSettingsRow(db, companyId));
}

export interface SaveTerminalSettingsInput {
  readonly expectedVersion: number;
  readonly name?: string;
  readonly workstation?: string;
  readonly comPort?: string | null;
  readonly bankTerminalId?: string | null;
}

export async function saveTerminalSettings(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly input: SaveTerminalSettingsInput;
  },
): Promise<TerminalSettingsDto> {
  const current = await loadSettingsRow(db, params.companyId);
  const currentVersion = current?.version ?? 0;

  if (params.input.expectedVersion !== currentVersion) {
    throw new AppError(
      'VERSION_CONFLICT',
      `Настройки терминала изменились: ожидается версия ${currentVersion}, передана ${params.input.expectedVersion}`,
      409,
    );
  }

  const name = (params.input.name ?? current?.name ?? 'Терминал').trim();

  if (name.length === 0 || name.length > 120) {
    throw new ValidationError('Название терминала: 1–120 символов');
  }

  const workstation = (params.input.workstation ?? current?.workstation ?? '').trim();

  if (workstation.length > 160) {
    throw new ValidationError('Рабочее место: не более 160 символов');
  }

  const comPort =
    params.input.comPort === undefined ? (current?.comPort ?? null) : params.input.comPort;
  const bankTerminalId =
    params.input.bankTerminalId === undefined
      ? (current?.bankTerminalId ?? null)
      : params.input.bankTerminalId;

  if (comPort !== null && (comPort.trim().length === 0 || comPort.trim().length > 32)) {
    throw new ValidationError('COM-порт: 1–32 символа');
  }
  if (
    bankTerminalId !== null &&
    (bankTerminalId.trim().length === 0 || bankTerminalId.trim().length > 64)
  ) {
    throw new ValidationError('bankTerminalId: 1–64 символа');
  }

  const nextVersion = currentVersion + 1;
  const now = new Date();
  const values = {
    companyId: params.companyId,
    name,
    workstation,
    comPort: comPort === null ? null : comPort.trim(),
    bankTerminalId: bankTerminalId === null ? null : bankTerminalId.trim(),
    version: nextVersion,
    updatedAt: now,
  };

  await db
    .insert(terminalSettings)
    .values({ ...values, createdBy: params.userId })
    .onConflictDoUpdate({
      target: terminalSettings.companyId,
      set: {
        name: values.name,
        workstation: values.workstation,
        comPort: values.comPort,
        bankTerminalId: values.bankTerminalId,
        version: values.version,
        updatedAt: now,
      },
    });

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'terminal.settings_saved',
    entity: 'terminal_settings',
    entityId: params.companyId,
    metadata: { version: nextVersion, comPortConfigured: values.comPort !== null },
  });

  return getTerminalSettings(db, params.companyId);
}

export interface CreatePairingResult {
  readonly pairingId: string;
  /** Логический терминал, который ожидает агент в envelope. */
  readonly terminalId: string;
  /** Код показывается один раз; в БД только sha256. */
  readonly code: string;
  readonly expiresAt: string;
}

export async function createTerminalPairing(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly installationNonce?: string;
    readonly workstation?: string;
  },
): Promise<CreatePairingResult> {
  const settings = await loadSettingsRow(db, params.companyId);

  if (settings === undefined) {
    throw new AppError(
      'TERMINAL_NOT_CONFIGURED',
      'Сначала сохраните настройки терминала (имя/рабочее место)',
      409,
    );
  }

  const code = randomBytes(32).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);

  const inserted = await db
    .insert(terminalPairings)
    .values({
      companyId: params.companyId,
      terminalId: settings.id,
      codeHash: sha256Hex(code),
      expiresAt,
      installationNonce: params.installationNonce?.trim() ?? null,
      workstation: params.workstation?.trim() ?? null,
      createdBy: params.userId,
    })
    .returning();
  const pairing = inserted[0];

  if (pairing === undefined) {
    throw new Error('Не удалось создать код привязки');
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'terminal.pairing_created',
    entity: 'terminal_pairing',
    entityId: pairing.id,
    metadata: { pairingId: pairing.id, terminalId: settings.id, expiresAt: expiresAt.toISOString() },
  });

  return {
    pairingId: pairing.id,
    terminalId: settings.id,
    code,
    expiresAt: expiresAt.toISOString(),
  };
}

export async function listTerminalAgents(
  db: Database,
  companyId: string,
): Promise<readonly TerminalAgentDto[]> {
  const rows = await db
    .select()
    .from(terminalAgents)
    .where(eq(terminalAgents.companyId, companyId))
    .orderBy(desc(terminalAgents.createdAt));

  return rows.map(toAgentDto);
}

export async function revokeTerminalAgent(
  db: Database,
  params: { readonly companyId: string; readonly userId: string; readonly agentId: string },
): Promise<TerminalAgentDto> {
  const rows = await db
    .update(terminalAgents)
    .set({ revokedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(terminalAgents.id, params.agentId),
        eq(terminalAgents.companyId, params.companyId),
        sql`${terminalAgents.revokedAt} is null`,
      ),
    )
    .returning();
  const agent = rows[0];

  if (agent === undefined) {
    throw new NotFoundError('Агент терминала не найден');
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'terminal.agent_revoked',
    entity: 'terminal_agent',
    entityId: agent.id,
    metadata: { agentId: agent.id, terminalId: agent.terminalId },
  });

  return toAgentDto(agent);
}

export interface TerminalCommandPreviewInput {
  readonly orderId: string;
  readonly kind: TerminalCommandKind;
  readonly amountKopecks: number;
  readonly sourceCommandId?: string;
}

export interface TerminalCommandPreview {
  readonly orderId: string;
  readonly orderNumber: number;
  readonly orderVersion: number;
  readonly kind: TerminalCommandKind;
  readonly amountKopecks: number;
  readonly currency: 'RUB';
  readonly terminalId: string | null;
  readonly contractId: string | null;
  readonly method: TerminalPaymentMethod | null;
  readonly sourceCommandId: string | null;
  readonly sourcePaymentId: string | null;
  readonly sourceBankOperation: Record<string, unknown> | null;
}

export interface TerminalCommandPreviewResult {
  readonly preview: TerminalCommandPreview;
  readonly previewHash: string;
  readonly terminalReady: boolean;
  readonly blockedReason: string | null;
}

function previewHashOf(preview: TerminalCommandPreview): string {
  return sha256Hex(
    canonicalJson({
      orderId: preview.orderId,
      orderNumber: preview.orderNumber,
      orderVersion: preview.orderVersion,
      kind: preview.kind,
      amountKopecks: preview.amountKopecks,
      currency: 'RUB',
      terminalId: preview.terminalId,
      contractId: preview.contractId,
      method: preview.method,
      sourceCommandId: preview.sourceCommandId,
      sourcePaymentId: preview.sourcePaymentId,
    }),
  );
}

async function loadSourceCommand(
  db: Database,
  companyId: string,
  sourceCommandId: string,
): Promise<TerminalCommand> {
  const rows = await db
    .select()
    .from(terminalCommands)
    .where(
      and(
        eq(terminalCommands.id, sourceCommandId),
        eq(terminalCommands.companyId, companyId),
      ),
    )
    .limit(1);
  const command = rows[0];

  if (command === undefined) {
    throw new NotFoundError('Исходная команда терминала не найдена');
  }
  if (command.agentState !== 'approved' || command.status !== 'succeeded') {
    throw new ConflictError('Исходная команда не подтверждена банком: возврат невозможен');
  }
  if (command.protocolKind !== 'purchase_card' && command.protocolKind !== 'purchase_sbp') {
    throw new ConflictError('Возврат поддерживается только из подтверждённой Sale (card/SBP)');
  }

  return command;
}

/** Серверный предпросмотр команды: ничего не отправляет и не создаёт. */
export async function previewTerminalCommand(
  db: Database,
  params: { readonly companyId: string; readonly input: TerminalCommandPreviewInput },
): Promise<TerminalCommandPreviewResult> {
  const orderRows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, params.input.orderId), eq(orders.companyId, params.companyId)))
    .limit(1);
  const order = orderRows[0];

  if (order === undefined) {
    throw new NotFoundError('Заказ не найден');
  }
  if (order.status === 'cancelled') {
    throw new ConflictError('Нельзя создать терминальную команду по отменённому заказу');
  }
  if (!Number.isSafeInteger(params.input.amountKopecks) || params.input.amountKopecks <= 0) {
    throw new ValidationError('Сумма терминальной команды должна быть положительным целым копеек');
  }
  if (params.input.amountKopecks > order.totalRetailKopecks) {
    throw new ValidationError('Сумма терминальной команды не может превышать сумму заказа');
  }

  let sourceCommand: TerminalCommand | null = null;
  let sourceBankOperation: Record<string, unknown> | null = null;

  if (params.input.kind === 'refund') {
    if (params.input.sourceCommandId === undefined) {
      throw new ValidationError('Для возврата нужна исходная подтверждённая команда');
    }

    sourceCommand = await loadSourceCommand(db, params.companyId, params.input.sourceCommandId);

    if (params.input.amountKopecks > sourceCommand.amountKopecks) {
      throw new ValidationError('Сумма возврата превышает сумму исходной оплаты');
    }

    if (sourceCommand.paymentId === null) {
      throw new ConflictError('Исходная оплата терминала не связана с платежом: возврат невозможен');
    }

    const refundRows = await db
      .select({ total: sql<number>`coalesce(sum(${refunds.amountKopecks}), 0)::int` })
      .from(refunds)
      .where(
        and(
          eq(refunds.companyId, params.companyId),
          eq(refunds.paymentId, sourceCommand.paymentId),
          eq(refunds.status, 'succeeded'),
        ),
      );
    const refundable = sourceCommand.amountKopecks - (refundRows[0]?.total ?? 0);

    if (params.input.amountKopecks > refundable) {
      throw new ValidationError(
        `Сумма возврата превышает доступное к возврату (${refundable} коп.)`,
      );
    }

    sourceBankOperation = sourceCommand.sourceBankOperation ?? null;
  } else if (params.input.sourceCommandId !== undefined) {
    throw new ValidationError('sourceCommandId допустим только для возврата');
  }

  const settings = await loadSettingsRow(db, params.companyId);
  const activeAgent =
    settings === undefined
      ? undefined
      : await findActiveAgent(db, params.companyId, settings.id);
  const facts = (activeAgent?.terminalFacts ?? {}) as Record<string, unknown>;
  const contract = reviewedTerminalContract(activeAgent?.driver ?? null);
  /**
   * reviewed-контракт сам определяет момент проверки готовности:
   * - on_operation: драйвер проверяется в самой финансовой операции, поэтому
   *   предварительный transportState=ready не требуется (иначе первый платёж
   *   невозможен: non-financial diagnostics в этом срезе сервером не создаются);
   * - preflight: требуется подтверждённый transportState=ready.
   */
  const transportReady =
    contract?.applicationReadiness === 'on_operation' || facts['transportState'] === 'ready';
  const factsReady =
    transportReady &&
    typeof facts['bankTerminalId'] === 'string' &&
    facts['bankTerminalId'].trim().length > 0;
  const hasUnknown =
    settings === undefined
      ? false
      : (await db
          .select({ id: terminalCommands.id })
          .from(terminalCommands)
          .where(
            and(
              eq(terminalCommands.companyId, params.companyId),
              eq(terminalCommands.terminalId, settings.id),
              eq(terminalCommands.agentState, 'unknown'),
            ),
          )
          .limit(1)).length > 0;

  const requestedMethod: TerminalPaymentMethod | null =
    params.input.kind === 'refund'
      ? methodForCommandKind('refund', sourceCommand?.protocolKind ?? null)
      : params.input.kind === 'purchase_sbp'
        ? 'sbp'
        : 'card';
  const preview: TerminalCommandPreview = {
    orderId: order.id,
    orderNumber: order.number,
    orderVersion: order.version,
    kind: params.input.kind,
    amountKopecks: params.input.amountKopecks,
    currency: 'RUB',
    terminalId: settings?.id ?? null,
    contractId: contract?.id ?? null,
    method: requestedMethod,
    sourceCommandId: sourceCommand?.id ?? null,
    sourcePaymentId: sourceCommand?.paymentId ?? null,
    sourceBankOperation,
  };

  let blockedReason: string | null = null;

  if (settings === undefined) blockedReason = 'Настройки терминала не сохранены';
  else if (activeAgent === undefined) blockedReason = 'Нет активного агента терминала';
  else if (contract === null) blockedReason = 'Активный агент не подтвердил reviewed-контракт драйвера';
  else if (requestedMethod === null) blockedReason = 'Не удалось определить способ оплаты возврата';
  else if (!contractAllows(contract, params.input.kind, requestedMethod)) {
    blockedReason = `Reviewed-контракт ${contract.id} не разрешает ${params.input.kind}/${requestedMethod}`;
  } else if (!factsReady) blockedReason = 'Агент не подтвердил готовность терминала';
  else if (hasUnknown) blockedReason = 'Есть операция с неизвестным исходом: нужна сверка';

  return {
    preview,
    previewHash: previewHashOf(preview),
    terminalReady: blockedReason === null,
    blockedReason,
  };
}

export interface CreateTerminalCommandInput {
  readonly requestId: string;
  readonly previewHash: string;
  readonly orderId: string;
  readonly kind: TerminalCommandKind;
  readonly amountKopecks: number;
  readonly sourceCommandId?: string;
}

export async function createTerminalCommand(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly input: CreateTerminalCommandInput;
  },
): Promise<TerminalCommandDto> {
  const existingRows = await db
    .select()
    .from(terminalCommands)
    .where(
      and(
        eq(terminalCommands.companyId, params.companyId),
        eq(terminalCommands.requestId, params.input.requestId),
      ),
    )
    .limit(1);

  if (existingRows[0] !== undefined) {
    return toCommandDto(existingRows[0]);
  }

  const settings = await loadSettingsRow(db, params.companyId);

  if (settings === undefined) {
    throw new AppError('TERMINAL_NOT_CONFIGURED', 'Сначала сохраните настройки терминала', 409);
  }

  const unknownRows = await db
    .select({ id: terminalCommands.id })
    .from(terminalCommands)
    .where(
      and(
        eq(terminalCommands.companyId, params.companyId),
        eq(terminalCommands.terminalId, settings.id),
        eq(terminalCommands.agentState, 'unknown'),
      ),
    )
    .limit(1);

  if (unknownRows.length > 0) {
    throw new AppError(
      'TERMINAL_UNKNOWN_BLOCKED',
      'Есть операция с неизвестным исходом: новые денежные команды заблокированы до сверки',
      409,
    );
  }

  const preview = await previewTerminalCommand(db, {
    companyId: params.companyId,
    input: {
      orderId: params.input.orderId,
      kind: params.input.kind,
      amountKopecks: params.input.amountKopecks,
      sourceCommandId: params.input.sourceCommandId,
    },
  });

  if (preview.previewHash !== params.input.previewHash) {
    throw new AppError(
      'PREVIEW_CHANGED',
      'Данные команды изменились после предпросмотра: обновите предпросмотр',
      409,
    );
  }

  if (!preview.terminalReady || preview.preview.contractId === null) {
    throw new AppError(
      'TERMINAL_NOT_READY',
      `Терминал не готов: ${preview.blockedReason ?? 'нет reviewed-контракта'}`,
      409,
    );
  }

  const now = new Date();

  try {
    const inserted = await db
      .insert(terminalCommands)
      .values({
        companyId: params.companyId,
        orderId: preview.preview.orderId,
        terminalId: settings.id,
        provider: 'alfa',
        kind: params.input.kind === 'refund' ? 'refund' : 'charge',
        amountKopecks: params.input.amountKopecks,
        status: 'pending',
        protocolKind: params.input.kind,
        agentState: 'queued',
        contractId: preview.preview.contractId,
        expiresAt: new Date(now.getTime() + COMMAND_TTL_MS),
        sourceCommandId: preview.preview.sourceCommandId,
        paymentId: preview.preview.sourcePaymentId,
        sourceBankOperation: preview.preview.sourceBankOperation,
        requestId: params.input.requestId,
        createdBy: params.userId,
        updatedAt: now,
      })
      .returning();
    const command = inserted[0];

    if (command === undefined) {
      throw new Error('Не удалось создать терминальную команду');
    }

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'terminal.command_created',
      entity: 'terminal_command',
      entityId: command.id,
      metadata: {
        commandId: command.id,
        orderId: command.orderId,
        kind: command.protocolKind,
        amountKopecks: command.amountKopecks,
      },
    });

    return toCommandDto(command);
  } catch (error) {
    if (isUniqueViolation(error)) {
      const raced = await db
        .select()
        .from(terminalCommands)
        .where(
          and(
            eq(terminalCommands.companyId, params.companyId),
            eq(terminalCommands.requestId, params.input.requestId),
          ),
        )
        .limit(1);

      if (raced[0] !== undefined) {
        return toCommandDto(raced[0]);
      }
    }

    throw error;
  }
}

export async function getTerminalCommand(
  db: Database,
  companyId: string,
  commandId: string,
): Promise<TerminalCommandDto | null> {
  const rows = await db
    .select()
    .from(terminalCommands)
    .where(
      and(eq(terminalCommands.id, commandId), eq(terminalCommands.companyId, companyId)),
    )
    .limit(1);
  const command = rows[0];

  return command === undefined ? null : toCommandDto(command);
}

export async function listTerminalCommands(
  db: Database,
  companyId: string,
  filter: { readonly orderId?: string; readonly status?: string; readonly limit: number; readonly offset: number },
): Promise<{ items: readonly TerminalCommandDto[]; total: number }> {
  const conditions = [eq(terminalCommands.companyId, companyId)];

  if (filter.orderId !== undefined) {
    conditions.push(eq(terminalCommands.orderId, filter.orderId));
  }
  if (filter.status !== undefined) {
    conditions.push(eq(terminalCommands.status, filter.status));
  }

  const rows = await db
    .select()
    .from(terminalCommands)
    .where(and(...conditions))
    .orderBy(desc(terminalCommands.createdAt))
    .limit(filter.limit)
    .offset(filter.offset);

  const countRows = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(terminalCommands)
    .where(and(...conditions));

  return { items: rows.map(toCommandDto), total: countRows[0]?.total ?? 0 };
}

/** Безопасная отмена: только не начатая команда в очереди. */
export async function cancelTerminalCommand(
  db: Database,
  params: { readonly companyId: string; readonly userId: string; readonly commandId: string },
): Promise<TerminalCommandDto> {
  const rows = await db
    .select()
    .from(terminalCommands)
    .where(
      and(
        eq(terminalCommands.id, params.commandId),
        eq(terminalCommands.companyId, params.companyId),
      ),
    )
    .limit(1);
  const command = rows[0];

  if (command === undefined) {
    throw new NotFoundError('Команда терминала не найдена');
  }

  if (
    command.agentState !== 'queued' ||
    command.startedAt !== null ||
    command.status !== 'pending'
  ) {
    throw new ConflictError('Отменить можно только не начатую команду в очереди');
  }

  const now = new Date();
  const updatedRows = await db
    .update(terminalCommands)
    .set({
      agentState: 'cancelled',
      status: 'cancelled',
      finishedAt: now,
      errorCode: 'CANCELLED',
      errorMessage: 'Команда отменена владельцем до выдачи агенту',
      updatedAt: now,
    })
    .where(
      and(
        eq(terminalCommands.id, command.id),
        eq(terminalCommands.agentState, 'queued'),
        eq(terminalCommands.status, 'pending'),
      ),
    )
    .returning();
  const updated = updatedRows[0];

  if (updated === undefined) {
    throw new ConflictError('Команда уже выдана агенту и не может быть отменена');
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'terminal.command_cancelled',
    entity: 'terminal_command',
    entityId: command.id,
    metadata: { commandId: command.id },
  });

  return toCommandDto(updated);
}

export interface TerminalPairingRow {
  readonly pairing: TerminalPairing;
}

export interface ManualResolutionInput {
  readonly decision: 'payment_confirmed' | 'cancel_confirmed';
  readonly evidence?: string;
}

export interface ManualResolutionResult {
  readonly command: TerminalCommandDto;
  readonly operationId: string | null;
  readonly fiscalState: string | null;
}

/**
 * Ручное решение владельца по unknown-команде (10C2).
 * authority=operator, bankVerified=false: не выдаёт себя за банковское одобрение,
 * создаёт денежный факт ровно один раз; повтор запрещён.
 */
export async function resolveTerminalCommandManually(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly commandId: string;
    readonly input: ManualResolutionInput;
  },
): Promise<ManualResolutionResult> {
  const rows = await db
    .select()
    .from(terminalCommands)
    .where(
      and(
        eq(terminalCommands.id, params.commandId),
        eq(terminalCommands.companyId, params.companyId),
      ),
    )
    .limit(1);
  const command = rows[0];

  if (command === undefined) {
    throw new NotFoundError('Команда терминала не найдена');
  }

  const existingResult = (command.result ?? {}) as Record<string, unknown>;

  if (existingResult['manualResolution'] !== undefined) {
    throw new ConflictError('Ручное решение по команде уже принято: повтор запрещён');
  }

  if (command.agentState !== 'unknown') {
    throw new ConflictError(
      `Ручное решение доступно только для unknown-команды, текущее состояние «${command.agentState ?? 'unknown'}»`,
    );
  }

  const now = new Date();
  const evidence = params.input.evidence?.trim().slice(0, 1_000) ?? null;
  const manualResolution = {
    decision: params.input.decision,
    evidence,
    authority: 'operator',
    bankVerified: false,
    resolvedBy: params.userId,
    resolvedAt: now.toISOString(),
  };

  let updatedRows: typeof terminalCommands.$inferSelect | undefined;
  let money: Awaited<ReturnType<typeof applyApprovedTerminalMoney>> | null = null;

  try {
    const txResult = await db.transaction(async (tx) => {
      const lockedRows = await tx
        .select()
        .from(terminalCommands)
        .where(eq(terminalCommands.id, command.id))
        .for('update')
        .limit(1);
      const locked = lockedRows[0];

      if (locked === undefined || locked.companyId !== params.companyId) {
        throw new NotFoundError('Команда терминала не найдена');
      }
      if (locked.agentState !== 'unknown') {
        throw new ConflictError('Команда уже изменилась: ручное решение невозможно');
      }

      const lockedResult = (locked.result ?? {}) as Record<string, unknown>;

      if (lockedResult['manualResolution'] !== undefined) {
        throw new ConflictError('Ручное решение по команде уже принято');
      }

      if (params.input.decision === 'payment_confirmed') {
        const moneyResult = await applyApprovedTerminalMoney(tx, {
          companyId: params.companyId,
          command: locked,
          actorUserId: params.userId,
          manual: true,
        });

        const updated = await tx
          .update(terminalCommands)
          .set({
            agentState: 'approved',
            status: 'succeeded',
            errorCode: 'MANUALLY_PAID',
            errorMessage: null,
            finishedAt: now,
            updatedAt: now,
            paymentId: moneyResult.paymentId,
            refundId: moneyResult.refundId,
            result: { ...lockedResult, manualResolution },
          })
          .where(eq(terminalCommands.id, locked.id))
          .returning();

        return { updated: updated[0], money: moneyResult };
      }

      const updated = await tx
        .update(terminalCommands)
        .set({
          agentState: 'cancelled',
          status: 'cancelled',
          errorCode: 'MANUALLY_CANCELLED',
          errorMessage: evidence,
          finishedAt: now,
          updatedAt: now,
          result: { ...lockedResult, manualResolution },
        })
        .where(eq(terminalCommands.id, locked.id))
        .returning();

      return { updated: updated[0], money: null };
    });

    updatedRows = txResult.updated;
    money = txResult.money;

    if (updatedRows === undefined) {
      throw new Error('Не удалось применить ручное решение');
    }

    if (money !== null && money.paymentCreated) {
      await writeAudit(db, {
        companyId: params.companyId,
        actorUserId: params.userId,
        action: 'terminal.payment_created',
        entity: 'payment',
        entityId: money.paymentId,
        metadata: {
          commandId: command.id,
          paymentId: money.paymentId,
          amountKopecks: command.amountKopecks,
          manual: true,
          authority: 'operator',
          bankVerified: false,
        },
      });
    }

    if (money !== null && money.refundCreated) {
      await writeAudit(db, {
        companyId: params.companyId,
        actorUserId: params.userId,
        action: 'terminal.refund_created',
        entity: 'refund',
        entityId: money.refundId,
        metadata: {
          commandId: command.id,
          refundId: money.refundId,
          amountKopecks: command.amountKopecks,
          manual: true,
          authority: 'operator',
          bankVerified: false,
        },
      });
    }

    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.userId,
      action: 'terminal.manual_resolution',
      entity: 'terminal_command',
      entityId: command.id,
      metadata: {
        commandId: command.id,
        decision: params.input.decision,
        authority: 'operator',
        bankVerified: false,
        evidenceLength: evidence?.length ?? 0,
      },
    });

    return {
      command: toCommandDto(updatedRows),
      operationId: money?.paymentId ?? money?.refundId ?? null,
      fiscalState: money?.fiscalState ?? null,
    };
  } catch (error) {
    if (
      error instanceof AppError &&
      (error.code === 'REFUND_EXCEEDS_PAID' || error.code === 'REFUND_SOURCE_INVALID')
    ) {
      throw error;
    }

    throw error;
  }
}

export interface ReconcileResult {
  readonly command: TerminalCommandDto;
  readonly reconcileRequestedAt: string;
}

/**
 * Reconcile без банка: только фиксация запроса на сверку (append в result),
 * состояние и деньги не меняются; автоматического подтверждения нет.
 */
export async function requestTerminalReconcile(
  db: Database,
  params: {
    readonly companyId: string;
    readonly userId: string;
    readonly commandId: string;
    readonly note?: string;
  },
): Promise<ReconcileResult> {
  const rows = await db
    .select()
    .from(terminalCommands)
    .where(
      and(
        eq(terminalCommands.id, params.commandId),
        eq(terminalCommands.companyId, params.companyId),
      ),
    )
    .limit(1);
  const command = rows[0];

  if (command === undefined) {
    throw new NotFoundError('Команда терминала не найдена');
  }

  if (command.agentState !== 'unknown') {
    throw new ConflictError('Сверка запрашивается только для unknown-команды');
  }

  const now = new Date();
  const result = (command.result ?? {}) as Record<string, unknown>;
  const previous = Array.isArray(result['reconcileRequests'])
    ? (result['reconcileRequests'] as unknown[])
    : [];
  const reconcileRequests = [
    ...previous,
    {
      at: now.toISOString(),
      requestedBy: params.userId,
      note: params.note?.trim().slice(0, 500) ?? null,
    },
  ];

  const updatedRows = await db
    .update(terminalCommands)
    .set({ result: { ...result, reconcileRequests }, updatedAt: now })
    .where(eq(terminalCommands.id, command.id))
    .returning();
  const updated = updatedRows[0];

  if (updated === undefined) {
    throw new NotFoundError('Команда терминала не найдена');
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.userId,
    action: 'terminal.reconcile_requested',
    entity: 'terminal_command',
    entityId: command.id,
    metadata: { commandId: command.id, noteLength: params.note?.trim().length ?? 0 },
  });

  return { command: toCommandDto(updated), reconcileRequestedAt: now.toISOString() };
}

void CLAIM_TTL_MS;
