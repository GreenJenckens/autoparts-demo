import { randomBytes } from 'node:crypto';

import { AppError, ConflictError, NotFoundError, UnauthorizedError, ValidationError } from '@autopartsdemo/core';
import type { Database, TerminalAgent, TerminalCommand, TerminalSettings } from '@autopartsdemo/db';
import { terminalAgents, terminalCommands, terminalPairings, terminalSettings } from '@autopartsdemo/db';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { sha256Hex } from '../lib/crypto.js';
import { isUniqueViolation } from '../lib/db.js';
import { writeAudit } from './audit.js';
import { applyApprovedTerminalMoney } from './terminal-money.js';
import {
  approvalCodeAllowed,
  cancellationCodeAllowed,
  contractAllows,
  findReviewedContractById,
  methodForCommandKind,
  reviewedTerminalContract,
  type TerminalPaymentMethod,
} from './terminal-contracts.js';

/** Версия агентского протокола (совместима с C#-агентом 0.6.4). */
export const AGENT_PROTOCOL_VERSION = 1;
/** TTL кода привязки: 10 минут. */
export const PAIRING_TTL_MS = 10 * 60 * 1_000;
/** Окно идемпотентного повторного enroll тем же installationNonce. */
export const ENROLL_RECOVERY_WINDOW_MS = 10 * 60 * 1_000;
/** Lease захвата команды агентом. */
export const CLAIM_TTL_MS = 60 * 1_000;
/** Срок жизни команды в очереди. */
export const COMMAND_TTL_MS = 5 * 60 * 1_000;
export const TERMINAL_TOKEN_BYTES = 32;

const COMMAND_TOKEN_RE = /^[0-9a-f]{64}$/u;

export type AgentCapability = 'purchase_card' | 'purchase_sbp' | 'refund' | 'diagnostics';

export interface TerminalAgentContext {
  readonly agent: TerminalAgent;
  readonly terminal: TerminalSettings;
}

function newHexToken(bytes = TERMINAL_TOKEN_BYTES): string {
  return randomBytes(bytes).toString('hex');
}

function toUnixSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1_000);
}

/** Канонический JSON с сортировкой ключей — для стабильного preview/result hash. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();

  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

/** Санитизация текста банка: без control chars, ≤ 500 символов. */
export function sanitizeBankMessage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

  return cleaned.length === 0 ? null : cleaned.slice(0, 500);
}

function assertProtocolVersion(value: unknown): void {
  if (value !== AGENT_PROTOCOL_VERSION) {
    throw new AppError(
      'PROTOCOL_VERSION_UNSUPPORTED',
      `Поддерживается только protocolVersion=${AGENT_PROTOCOL_VERSION}`,
      400,
    );
  }
}

function parseAgentToken(token: string): string {
  const normalized = token.trim();

  if (!COMMAND_TOKEN_RE.test(normalized)) {
    throw new UnauthorizedError('Некорректный токен агента');
  }

  return sha256Hex(normalized);
}

/** Аутентификация агента по Bearer-токену: hash + company scope + not revoked. */
export async function authenticateAgent(
  db: Database,
  rawToken: string,
): Promise<TerminalAgentContext> {
  const tokenHash = parseAgentToken(rawToken);
  const rows = await db
    .select({ agent: terminalAgents, terminal: terminalSettings })
    .from(terminalAgents)
    .innerJoin(terminalSettings, eq(terminalAgents.terminalId, terminalSettings.id))
    .where(eq(terminalAgents.agentTokenHash, tokenHash))
    .limit(1);
  const row = rows[0];

  if (row === undefined || row.agent.revokedAt !== null) {
    throw new UnauthorizedError('Токен агента недействителен или отозван');
  }

  return { agent: row.agent, terminal: row.terminal };
}

export interface EnrollAgentInput {
  readonly protocolVersion: number;
  readonly pairingCode: string;
  readonly installationNonce: string;
  readonly workstation?: string;
  readonly agentVersion?: string;
}

export interface EnrollAgentResult {
  readonly httpStatus: 200 | 201;
  readonly agentId: string;
  readonly terminalId: string;
  readonly agentToken: string | null;
  readonly serverTime: number;
  readonly replayed: boolean;
}

/**
 * Регистрация агента по одноразовому коду: TTL 600 с, один активный агент на
 * терминал, повтор с тем же installationNonce в окне recovery идемпотентен.
 */
export async function enrollAgent(
  db: Database,
  input: EnrollAgentInput,
): Promise<EnrollAgentResult> {
  assertProtocolVersion(input.protocolVersion);

  const code = input.pairingCode.trim().toLowerCase();

  if (!COMMAND_TOKEN_RE.test(code)) {
    throw new UnauthorizedError('Код привязки недействителен или истёк');
  }

  const installationNonce = input.installationNonce.trim();

  if (installationNonce.length < 16 || installationNonce.length > 200) {
    throw new ValidationError('installationNonce должен быть строкой 16–200 символов');
  }

  const workstation = input.workstation?.trim() ?? '';
  const agentVersion = input.agentVersion?.trim() ?? null;

  if (workstation.length > 160) {
    throw new ValidationError('workstation длиннее 160 символов');
  }
  if (agentVersion !== null && agentVersion.length > 100) {
    throw new ValidationError('agentVersion длиннее 100 символов');
  }

  const codeHash = sha256Hex(code);
  const pairingRows = await db
    .select()
    .from(terminalPairings)
    .where(eq(terminalPairings.codeHash, codeHash))
    .limit(1);
  const pairing = pairingRows[0];

  if (pairing === undefined) {
    throw new UnauthorizedError('Код привязки недействителен или истёк');
  }

  const now = new Date();

  if (pairing.usedAt !== null) {
    const sameInstallation =
      pairing.installationNonce === installationNonce &&
      now.getTime() - pairing.usedAt.getTime() <= ENROLL_RECOVERY_WINDOW_MS;

    if (!sameInstallation) {
      throw new UnauthorizedError('Код привязки уже использован');
    }

    const existingRows = await db
      .select()
      .from(terminalAgents)
      .where(
        and(
          eq(terminalAgents.companyId, pairing.companyId),
          eq(terminalAgents.terminalId, pairing.terminalId),
          eq(terminalAgents.installationNonce, installationNonce),
        ),
      )
      .limit(1);
    const existing = existingRows[0];

    if (existing === undefined || existing.revokedAt !== null) {
      throw new UnauthorizedError('Код привязки уже использован');
    }

    return {
      httpStatus: 200,
      agentId: existing.id,
      terminalId: pairing.terminalId,
      agentToken: null,
      serverTime: toUnixSeconds(now),
      replayed: true,
    };
  }

  if (pairing.expiresAt.getTime() <= now.getTime()) {
    throw new UnauthorizedError('Код привязки недействителен или истёк');
  }

  const activeRows = await db
    .select({ id: terminalAgents.id })
    .from(terminalAgents)
    .where(
      and(
        eq(terminalAgents.companyId, pairing.companyId),
        eq(terminalAgents.terminalId, pairing.terminalId),
        isNull(terminalAgents.revokedAt),
      ),
    )
    .limit(1);

  if (activeRows.length > 0) {
    throw new ConflictError('На терминале уже есть активный агент: сначала отзовите его');
  }

  const agentToken = newHexToken();

  try {
    const created = await db.transaction(async (tx) => {
      const agentRows = await tx
        .insert(terminalAgents)
        .values({
          companyId: pairing.companyId,
          terminalId: pairing.terminalId,
          agentTokenHash: sha256Hex(agentToken),
          installationNonce,
          workstation: workstation.length === 0 ? null : workstation,
          agentVersion,
          updatedAt: now,
        })
        .returning();
      const agent = agentRows[0];

      if (agent === undefined) {
        throw new Error('Не удалось зарегистрировать агента');
      }

      await tx
        .update(terminalPairings)
        .set({
          usedAt: now,
          installationNonce,
          workstation: workstation.length === 0 ? null : workstation,
        })
        .where(eq(terminalPairings.id, pairing.id));

      return agent;
    });

    await writeAudit(db, {
      companyId: pairing.companyId,
      actorUserId: null,
      action: 'terminal.agent_enrolled',
      entity: 'terminal_agent',
      entityId: created.id,
      metadata: { agentId: created.id, terminalId: created.terminalId, agentVersion },
    });

    return {
      httpStatus: 201,
      agentId: created.id,
      terminalId: created.terminalId,
      agentToken,
      serverTime: toUnixSeconds(now),
      replayed: false,
    };
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('На терминале уже есть активный агент: сначала отзовите его');
    }

    throw error;
  }
}

export interface AgentFactsInput {
  readonly protocolVersion: number;
  readonly agentId: string;
  readonly agentVersion?: string;
  readonly driver?: Record<string, unknown> | null;
  readonly terminal?: Record<string, unknown> | null;
  readonly capabilities?: readonly string[] | null;
}

function assertAgentIdentity(context: TerminalAgentContext, agentId: string): void {
  if (context.agent.id !== agentId) {
    throw new UnauthorizedError('Токен агента не соответствует agentId');
  }
}

async function updateAgentFacts(
  db: Database,
  context: TerminalAgentContext,
  facts: AgentFactsInput,
): Promise<TerminalAgentContext> {
  assertProtocolVersion(facts.protocolVersion);
  assertAgentIdentity(context, facts.agentId);

  const now = new Date();
  const agentVersion = facts.agentVersion?.trim().slice(0, 100) ?? context.agent.agentVersion;
  const capabilities = facts.capabilities === undefined ? undefined : facts.capabilities;

  const rows = await db
    .update(terminalAgents)
    .set({
      agentVersion,
      driver: facts.driver === undefined ? context.agent.driver : facts.driver,
      terminalFacts: facts.terminal === undefined ? context.agent.terminalFacts : facts.terminal,
      capabilities:
        capabilities === undefined
          ? context.agent.capabilities
          : capabilities === null
            ? null
            : [...capabilities],
      lastSeenAt: now,
      updatedAt: now,
    })
    .where(eq(terminalAgents.id, context.agent.id))
    .returning();
  const agent = rows[0];

  if (agent === undefined) {
    throw new NotFoundError('Агент не найден');
  }

  return { agent, terminal: context.terminal };
}

export interface PollCommandDto {
  readonly id: string;
  readonly kind: string | null;
  readonly terminalId: string | null;
  readonly claimToken: string;
  readonly contractId: string | null;
  readonly createdAt: number;
  readonly expiresAt: number | null;
  readonly amountKopecks: string;
  readonly currency: 'RUB';
  readonly orderId: string | null;
  readonly sourceCommandId: string | null;
  readonly sourceCommandKind: string | null;
  readonly sourceBankOperation: Record<string, unknown> | null;
  readonly reportType: string | null;
}

export interface PollResult {
  readonly protocolVersion: number;
  readonly serverTime: number;
  readonly pollAfterMs: number;
  readonly status: 'ready' | 'blocked_external';
  readonly reason?: string;
  readonly commands: readonly PollCommandDto[];
}

function factsReady(context: TerminalAgentContext): { ready: boolean; reason?: string } {
  const facts = (context.agent.terminalFacts ?? {}) as Record<string, unknown>;
  const transportState = typeof facts['transportState'] === 'string' ? facts['transportState'] : null;
  const bankTerminalId =
    typeof facts['bankTerminalId'] === 'string' ? facts['bankTerminalId'].trim() : '';
  const contract = reviewedTerminalContract(context.agent.driver);

  // Для on_operation контрактов готовность проверяется в самой операции;
  // preflight-контрактам нужен подтверждённый transportState=ready.
  if (contract?.applicationReadiness !== 'on_operation' && transportState !== 'ready') {
    return { ready: false, reason: 'Терминал не подтвердил transportState=ready' };
  }
  if (bankTerminalId.length === 0) {
    return { ready: false, reason: 'Терминал не сообщил bankTerminalId' };
  }

  return { ready: true };
}

async function hasUnknownCommand(
  db: Database,
  companyId: string,
  terminalId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: terminalCommands.id })
    .from(terminalCommands)
    .where(
      and(
        eq(terminalCommands.companyId, companyId),
        eq(terminalCommands.terminalId, terminalId),
        eq(terminalCommands.agentState, 'unknown'),
      ),
    )
    .limit(1);

  return rows.length > 0;
}

async function hasInFlightCommand(
  db: Database,
  companyId: string,
  terminalId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: terminalCommands.id })
    .from(terminalCommands)
    .where(
      and(
        eq(terminalCommands.companyId, companyId),
        eq(terminalCommands.terminalId, terminalId),
        sql`${terminalCommands.agentState} in ('claimed', 'started')`,
      ),
    )
    .limit(1);

  return rows.length > 0;
}

function toPollCommand(row: TerminalCommand, claimToken: string): PollCommandDto {
  return {
    id: row.id,
    kind: row.protocolKind ?? row.kind,
    terminalId: row.terminalId,
    claimToken,
    contractId: row.contractId,
    createdAt: toUnixSeconds(row.createdAt),
    expiresAt: row.expiresAt === null ? null : toUnixSeconds(row.expiresAt),
    amountKopecks: String(row.amountKopecks),
    currency: 'RUB',
    orderId: row.orderId,
    sourceCommandId: row.sourceCommandId,
    sourceCommandKind: null,
    sourceBankOperation: row.sourceBankOperation ?? null,
    reportType: row.reportType,
  };
}

/** Обновление фактов агента + выдача максимум одной команды (claim). */
export async function pollCommands(
  db: Database,
  context: TerminalAgentContext,
  input: AgentFactsInput,
): Promise<PollResult> {
  const updated = await updateAgentFacts(db, context, input);
  const now = new Date();
  const readiness = factsReady(updated);

  if (!readiness.ready) {
    return {
      protocolVersion: AGENT_PROTOCOL_VERSION,
      serverTime: toUnixSeconds(now),
      pollAfterMs: 2_000,
      status: 'blocked_external',
      ...(readiness.reason === undefined ? {} : { reason: readiness.reason }),
      commands: [],
    };
  }

  const contract = reviewedTerminalContract(updated.agent.driver);

  if (contract === null) {
    return {
      protocolVersion: AGENT_PROTOCOL_VERSION,
      serverTime: toUnixSeconds(now),
      pollAfterMs: 10_000,
      status: 'blocked_external',
      reason: 'Агент не подтвердил reviewed-контракт драйвера: денежные команды не выдаются',
      commands: [],
    };
  }

  if (await hasUnknownCommand(db, updated.agent.companyId, updated.agent.terminalId)) {
    return {
      protocolVersion: AGENT_PROTOCOL_VERSION,
      serverTime: toUnixSeconds(now),
      pollAfterMs: 5_000,
      status: 'blocked_external',
      reason:
        'Есть операция с неизвестным исходом: новые денежные команды заблокированы до сверки/ручного решения',
      commands: [],
    };
  }

  if (await hasInFlightCommand(db, updated.agent.companyId, updated.agent.terminalId)) {
    return {
      protocolVersion: AGENT_PROTOCOL_VERSION,
      serverTime: toUnixSeconds(now),
      pollAfterMs: 2_000,
      status: 'ready',
      commands: [],
    };
  }

  const claimToken = newHexToken();
  const claimExpiresAt = new Date(now.getTime() + CLAIM_TTL_MS);

  try {
    const claimed = (await db.execute(sql`
      update terminal_commands
      set agent_state = 'claimed',
          status = 'sent',
          agent_id = ${updated.agent.id}::uuid,
          claim_token_hash = ${sha256Hex(claimToken)},
          claim_expires_at = ${claimExpiresAt.toISOString()}::timestamptz,
          updated_at = now()
      where id = (
        select id from terminal_commands
        where company_id = ${updated.agent.companyId}::uuid
          and terminal_id = ${updated.agent.terminalId}::uuid
          and contract_id = ${contract.id}
          and protocol_kind in (${sql.join(
            contract.kinds.map((kind) => sql`${kind}`),
            sql`, `,
          )})
          and agent_state = 'queued'
          and status = 'pending'
          and (expires_at is null or expires_at > now())
        order by created_at asc
        for update skip locked
        limit 1
      )
      returning id
    `)) as unknown as Array<{ id: string }>;

    const claimedId = claimed[0]?.id;

    if (claimedId === undefined) {
      return {
        protocolVersion: AGENT_PROTOCOL_VERSION,
        serverTime: toUnixSeconds(now),
        pollAfterMs: 2_000,
        status: 'ready',
        commands: [],
      };
    }

    const rows = await db
      .select()
      .from(terminalCommands)
      .where(eq(terminalCommands.id, claimedId))
      .limit(1);
    const command = rows[0];

    if (command === undefined) {
      return {
        protocolVersion: AGENT_PROTOCOL_VERSION,
        serverTime: toUnixSeconds(now),
        pollAfterMs: 2_000,
        status: 'ready',
        commands: [],
      };
    }

    await writeAudit(db, {
      companyId: updated.agent.companyId,
      actorUserId: null,
      action: 'terminal.command_claimed',
      entity: 'terminal_command',
      entityId: command.id,
      metadata: { commandId: command.id, agentId: updated.agent.id, terminalId: updated.agent.terminalId },
    });

    return {
      protocolVersion: AGENT_PROTOCOL_VERSION,
      serverTime: toUnixSeconds(now),
      pollAfterMs: 2_000,
      status: 'ready',
      commands: [toPollCommand(command, claimToken)],
    };
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        protocolVersion: AGENT_PROTOCOL_VERSION,
        serverTime: toUnixSeconds(now),
        pollAfterMs: 2_000,
        status: 'ready',
        commands: [],
      };
    }

    throw error;
  }
}

/** Обновление фактов без выдачи команды. */
export async function updateAgentStatus(
  db: Database,
  context: TerminalAgentContext,
  input: AgentFactsInput,
): Promise<{ protocolVersion: number; serverTime: number }> {
  await updateAgentFacts(db, context, input);

  return {
    protocolVersion: AGENT_PROTOCOL_VERSION,
    serverTime: toUnixSeconds(new Date()),
  };
}

async function loadAgentCommand(
  db: Database,
  context: TerminalAgentContext,
  commandId: string,
): Promise<TerminalCommand> {
  const rows = await db
    .select()
    .from(terminalCommands)
    .where(
      and(
        eq(terminalCommands.id, commandId),
        eq(terminalCommands.companyId, context.agent.companyId),
        eq(terminalCommands.agentId, context.agent.id),
      ),
    )
    .limit(1);
  const command = rows[0];

  if (command === undefined) {
    throw new NotFoundError('Команда терминала не найдена');
  }

  return command;
}

function assertClaim(
  command: TerminalCommand,
  context: TerminalAgentContext,
  claimToken: string,
): void {
  const claimHash = sha256Hex(claimToken.trim());

  if (command.claimTokenHash === null || command.claimTokenHash !== claimHash) {
    throw new UnauthorizedError('Недопустимый claimToken');
  }
  if (command.agentId !== context.agent.id) {
    throw new UnauthorizedError('Команда выдана другому агенту');
  }
}

export interface StartCommandResult {
  readonly commandId: string;
  readonly state: string;
  readonly startAllowed: boolean;
}

/** Разрешение на вызов банка: claimed → started, без второго разрешения. */
export async function startCommand(
  db: Database,
  context: TerminalAgentContext,
  commandId: string,
  claimToken: string,
): Promise<StartCommandResult> {
  const command = await loadAgentCommand(db, context, commandId);
  assertClaim(command, context, claimToken);

  if (command.agentState === 'started') {
    return { commandId: command.id, state: 'started', startAllowed: false };
  }

  if (command.agentState === 'unknown') {
    return { commandId: command.id, state: 'unknown', startAllowed: false };
  }

  if (command.agentState !== 'claimed') {
    throw new ConflictError(`Нельзя начать команду в состоянии «${command.agentState ?? 'unknown'}»`);
  }

  if (command.claimExpiresAt !== null && command.claimExpiresAt.getTime() <= Date.now()) {
    throw new ConflictError('Lease захвата истёк: требуется повторный poll');
  }

  const now = new Date();
  const rows = await db
    .update(terminalCommands)
    .set({ agentState: 'started', startedAt: now, updatedAt: now })
    .where(and(eq(terminalCommands.id, command.id), eq(terminalCommands.agentState, 'claimed')))
    .returning();
  const updated = rows[0];

  if (updated === undefined) {
    throw new ConflictError('Команда уже изменила состояние');
  }

  await writeAudit(db, {
    companyId: context.agent.companyId,
    actorUserId: null,
    action: 'terminal.command_started',
    entity: 'terminal_command',
    entityId: command.id,
    metadata: { commandId: command.id, agentId: context.agent.id },
  });

  return { commandId: command.id, state: 'started', startAllowed: true };
}

export const RESULT_OUTCOMES = [
  'approved',
  'declined',
  'cancelled',
  'failed',
  'unknown',
  'unsupported',
  'completed',
] as const;

export type ResultOutcome = (typeof RESULT_OUTCOMES)[number];

export interface AgentCommandResultInput {
  readonly outcome: ResultOutcome;
  readonly kind: string;
  readonly commandId: string;
  readonly terminalId: string;
  readonly amountKopecks: string;
  readonly currency: string;
  readonly method: 'card' | 'sbp' | null;
  readonly bankTerminalId?: string | null;
  readonly bankOperationId?: string | null;
  readonly rrn?: string | null;
  readonly responseCode?: string | null;
  readonly authorizationCode?: string | null;
  readonly occurredAt?: number | null;
  readonly message?: string | null;
}

export interface RecordCommandResultResult {
  readonly commandId: string;
  readonly state: string;
  readonly recorded: true;
  readonly operationId: string | null;
  readonly fiscalState: string | null;
}

interface ManualResolutionRecord {
  readonly decision: 'payment_confirmed' | 'cancel_confirmed';
}

function extractManualResolution(result: Record<string, unknown> | null): ManualResolutionRecord | null {
  const manual = result?.['manualResolution'];

  if (typeof manual !== 'object' || manual === null) return null;
  const decision = (manual as Record<string, unknown>)['decision'];

  if (decision === 'payment_confirmed' || decision === 'cancel_confirmed') {
    return { decision };
  }

  return null;
}

function normalizeResult(raw: AgentCommandResultInput): Record<string, unknown> {
  return {
    outcome: raw.outcome,
    kind: raw.kind,
    commandId: raw.commandId,
    terminalId: raw.terminalId,
    amountKopecks: raw.amountKopecks,
    currency: raw.currency,
    method: raw.method,
    bankTerminalId: raw.bankTerminalId ?? null,
    bankOperationId: raw.bankOperationId ?? null,
    rrn: raw.rrn ?? null,
    responseCode: raw.responseCode ?? null,
    authorizationCode: raw.authorizationCode ?? null,
    occurredAt: raw.occurredAt ?? null,
    message: sanitizeBankMessage(raw.message),
  };
}

function resultHashOf(normalized: Record<string, unknown>): string {
  const hashBody = { ...normalized };
  delete hashBody['message'];

  return sha256Hex(canonicalJson(hashBody));
}

async function commandExpectedMethod(
  db: Database,
  command: TerminalCommand,
): Promise<TerminalPaymentMethod | null> {
  if (command.protocolKind === 'purchase_card') return 'card';
  if (command.protocolKind === 'purchase_sbp') return 'sbp';
  if (command.protocolKind !== 'refund' || command.sourceCommandId === null) return null;

  const rows = await db
    .select({ protocolKind: terminalCommands.protocolKind })
    .from(terminalCommands)
    .where(
      and(
        eq(terminalCommands.id, command.sourceCommandId),
        eq(terminalCommands.companyId, command.companyId),
      ),
    )
    .limit(1);
  const sourceKind = rows[0]?.protocolKind ?? null;

  return methodForCommandKind('refund', sourceKind);
}

async function failContractResult(
  db: Database,
  context: TerminalAgentContext,
  command: TerminalCommand,
  message: string,
): Promise<never> {
  await markUnknown(db, command.id, 'RESULT_CONTRACT_MISMATCH', message);
  await writeAudit(db, {
    companyId: context.agent.companyId,
    actorUserId: null,
    action: 'terminal.command_result_recorded',
    entity: 'terminal_command',
    entityId: command.id,
    metadata: { commandId: command.id, agentState: 'unknown', outcome: 'contract_mismatch' },
  });
  throw new AppError('RESULT_CORRELATION_FAILED', `${message}: команда переведена в unknown`, 409);
}

interface ContractCommandCheck {
  readonly contract: NonNullable<ReturnType<typeof findReviewedContractById>>;
  readonly method: TerminalPaymentMethod;
}

/** Проверка reviewed-контракта/способа сохранённой команды. */
export async function assertCommandContract(
  db: Database,
  command: TerminalCommand,
  rawMethod?: 'card' | 'sbp' | null,
): Promise<ContractCommandCheck | null> {
  const contract = findReviewedContractById(command.contractId);
  if (contract === null) return null;
  const expectedMethod = await commandExpectedMethod(db, command);
  if (expectedMethod === null) return null;
  if (!contractAllows(contract, command.protocolKind, expectedMethod)) return null;
  if (rawMethod !== undefined && rawMethod !== expectedMethod) return null;

  return { contract, method: expectedMethod };
}

function assertResultCorrelation(
  command: TerminalCommand,
  raw: AgentCommandResultInput,
  amountKopecks: number,
): void {
  if (raw.commandId !== command.id) {
    throw new ValidationError('result.commandId не совпадает с командой');
  }
  if (raw.terminalId !== command.terminalId) {
    throw new ValidationError('result.terminalId не совпадает с терминалом команды');
  }
  if (raw.kind !== command.protocolKind) {
    throw new ValidationError('result.kind не совпадает с видом команды');
  }
  if (amountKopecks !== command.amountKopecks) {
    throw new ValidationError('Сумма результата не совпадает с суммой команды');
  }
  if (raw.currency !== 'RUB') {
    throw new ValidationError('Валюта результата должна быть RUB');
  }
}

/**
 * Запись результата: идемпотентна по result_hash, деньги НЕ создаёт (10C1).
 * approved принимается только при полной корреляции и bankOperationId/RRN.
 */
export async function recordCommandResult(
  db: Database,
  context: TerminalAgentContext,
  commandId: string,
  claimToken: string,
  raw: AgentCommandResultInput,
): Promise<RecordCommandResultResult> {
  const command = await loadAgentCommand(db, context, commandId);
  assertClaim(command, context, claimToken);

  const amountMatch = /^\d{1,15}$/u.exec(raw.amountKopecks);

  if (amountMatch === null) {
    throw new ValidationError('amountKopecks должен быть строкой целых копеек');
  }

  const amountKopecks = Number.parseInt(raw.amountKopecks, 10);

  if (!Number.isSafeInteger(amountKopecks) || amountKopecks <= 0) {
    throw new ValidationError('amountKopecks должен быть положительным целым');
  }

  const normalized = normalizeResult(raw);
  const resultHash = resultHashOf(normalized);

  const manualResolution = extractManualResolution(command.result);

  if (manualResolution !== null) {
    const matches =
      manualResolution.decision === 'payment_confirmed'
        ? raw.outcome === 'approved'
        : ['declined', 'failed', 'cancelled', 'unsupported'].includes(raw.outcome);

    if (matches) {
      return {
        commandId: command.id,
        state: command.agentState ?? 'unknown',
        recorded: true,
        operationId: command.paymentId ?? command.refundId ?? null,
        fiscalState: null,
      };
    }

    const conflictResult = {
      ...(command.result ?? {}),
      bankLateResult: normalized,
      conflict: true,
    };
    const conflictAt = new Date();
    await db
      .update(terminalCommands)
      .set({
        agentState: 'unknown',
        status: 'unknown',
        errorCode: 'RESULT_CONFLICT',
        errorMessage: 'Поздний результат противоречит ручному решению: нужна сверка',
        result: conflictResult,
        updatedAt: conflictAt,
      })
      .where(eq(terminalCommands.id, command.id));
    await writeAudit(db, {
      companyId: context.agent.companyId,
      actorUserId: null,
      action: 'terminal.command_result_recorded',
      entity: 'terminal_command',
      entityId: command.id,
      metadata: { commandId: command.id, agentState: 'unknown', outcome: 'manual_conflict' },
    });

    throw new AppError(
      'RESULT_CONFLICT',
      'Результат противоречит ручному решению: команда переведена в unknown (hold)',
      409,
    );
  }

  if (command.resultHash !== null) {
    if (command.resultHash === resultHash) {
      return {
        commandId: command.id,
        state: command.agentState ?? 'unknown',
        recorded: true,
        operationId: command.paymentId ?? command.refundId ?? null,
        fiscalState: null,
      };
    }

    const now = new Date();
    await db
      .update(terminalCommands)
      .set({
        agentState: 'unknown',
        status: 'unknown',
        errorCode: 'RESULT_CONFLICT',
        errorMessage: 'Получен противоречащий результат: нужна сверка',
        updatedAt: now,
      })
      .where(eq(terminalCommands.id, command.id));
    await writeAudit(db, {
      companyId: context.agent.companyId,
      actorUserId: null,
      action: 'terminal.command_result_recorded',
      entity: 'terminal_command',
      entityId: command.id,
      metadata: { commandId: command.id, agentState: 'unknown', outcome: 'conflict' },
    });

    throw new AppError('RESULT_CONFLICT', 'Противоречащий результат: команда переведена в unknown', 409);
  }

  if (command.agentState !== 'started') {
    throw new ConflictError(
      `Результат принимается только для started-команды, текущее состояние «${command.agentState ?? 'unknown'}»`,
    );
  }

  assertResultCorrelation(command, raw, amountKopecks);

  const contractCheck = await assertCommandContract(db, command);

  if (contractCheck === null) {
    await failContractResult(
      db,
      context,
      command,
      'Контракт команды не совпадает с reviewed-реестром',
    );
    throw new AppError('RESULT_CORRELATION_FAILED', 'Контракт команды не подтверждён', 409);
  }

  // Способ оплаты обязателен только для денежного успеха. У declined/unknown
  // старый агент честно оставляет method=null — это не повод превращать
  // известный отказ в unknown. Для nonpayment-cancelled способ обязателен,
  // потому что от него зависит native-cancellation binding.
  if (raw.outcome === 'approved' && raw.method !== contractCheck.method) {
    await failContractResult(
      db,
      context,
      command,
      'approved-результат не подтвердил фактический способ оплаты контракта',
    );
  }

  if (
    raw.outcome === 'cancelled' &&
    contractCheck.contract.cancellationBindings !== undefined &&
    raw.method !== contractCheck.method
  ) {
    await failContractResult(
      db,
      context,
      command,
      'cancelled-результат не подтвердил фактический способ оплаты контракта',
    );
  }

  if (raw.outcome === 'approved') {
    if (raw.method !== contractCheck.method) {
      await failContractResult(
        db,
        context,
        command,
        'approved method не совпадает с reviewed-контрактом',
      );
    }

    const approvedCode = raw.responseCode?.trim() ?? '';

    if (
      approvedCode.length === 0 ||
      !approvalCodeAllowed(contractCheck.contract, command.protocolKind ?? '', contractCheck.method, approvedCode)
    ) {
      await failContractResult(
        db,
        context,
        command,
        'approved без reviewed approval-кода для контракта/способа',
      );
    }
    const bankOperationId = raw.bankOperationId?.trim() ?? '';
    const rrn = raw.rrn?.trim() ?? '';

    if (bankOperationId.length === 0) {
      await markUnknown(db, command.id, 'RESULT_CORRELATION_FAILED', 'approved без bankOperationId');
      await writeAudit(db, {
        companyId: context.agent.companyId,
        actorUserId: null,
        action: 'terminal.command_result_recorded',
        entity: 'terminal_command',
        entityId: command.id,
        metadata: { commandId: command.id, agentState: 'unknown', outcome: 'approved_invalid' },
      });
      throw new AppError(
        'RESULT_CORRELATION_FAILED',
        'approved без bankOperationId не принимается: команда переведена в unknown',
        409,
      );
    }

    if (command.protocolKind === 'purchase_card' && rrn.length === 0) {
      await markUnknown(db, command.id, 'RESULT_CORRELATION_FAILED', 'approved без RRN');
      await writeAudit(db, {
        companyId: context.agent.companyId,
        actorUserId: null,
        action: 'terminal.command_result_recorded',
        entity: 'terminal_command',
        entityId: command.id,
        metadata: { commandId: command.id, agentState: 'unknown', outcome: 'approved_invalid' },
      });
      throw new AppError(
        'RESULT_CORRELATION_FAILED',
        'approved карточной Sale без RRN не принимается: команда переведена в unknown',
        409,
      );
    }

    const approvedAt = new Date();
    let money;

    try {
      money = await db.transaction(async (tx) => {
        const lockedRows = await tx
          .select()
          .from(terminalCommands)
          .where(eq(terminalCommands.id, command.id))
          .for('update')
          .limit(1);
        const locked = lockedRows[0];

        if (locked === undefined) {
          throw new NotFoundError('Команда терминала не найдена');
        }
        if (locked.agentState !== 'started') {
          throw new ConflictError('Команда уже изменила состояние: денежный факт не создан');
        }

        const moneyResult = await applyApprovedTerminalMoney(tx, {
          companyId: context.agent.companyId,
          command: locked,
          actorUserId: null,
          manual: false,
        });

        await tx
          .update(terminalCommands)
          .set({
            agentState: 'approved',
            status: 'succeeded',
            providerRef: bankOperationId,
            errorCode: null,
            errorMessage: null,
            result: normalized,
            resultHash,
            finishedAt: approvedAt,
            updatedAt: approvedAt,
            paymentId: moneyResult.paymentId,
            refundId: moneyResult.refundId,
          })
          .where(eq(terminalCommands.id, command.id));

        return moneyResult;
      });
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.code === 'REFUND_EXCEEDS_PAID' || error.code === 'REFUND_SOURCE_INVALID')
      ) {
        await db
          .update(terminalCommands)
          .set({
            agentState: 'failed',
            status: 'failed',
            errorCode: error.code,
            errorMessage: error.message,
            result: normalized,
            resultHash,
            finishedAt: approvedAt,
            updatedAt: approvedAt,
          })
          .where(eq(terminalCommands.id, command.id));
      }

      throw error;
    }

    if (money.paymentCreated) {
      await writeAudit(db, {
        companyId: context.agent.companyId,
        actorUserId: null,
        action: 'terminal.payment_created',
        entity: 'payment',
        entityId: money.paymentId,
        metadata: {
          commandId: command.id,
          paymentId: money.paymentId,
          amountKopecks,
          method: command.protocolKind === 'purchase_sbp' ? 'sbp' : 'terminal_card',
        },
      });
    }

    if (money.refundCreated) {
      await writeAudit(db, {
        companyId: context.agent.companyId,
        actorUserId: null,
        action: 'terminal.refund_created',
        entity: 'refund',
        entityId: money.refundId,
        metadata: {
          commandId: command.id,
          refundId: money.refundId,
          paymentId: money.paymentId,
          amountKopecks,
        },
      });
    }

    await writeAudit(db, {
      companyId: context.agent.companyId,
      actorUserId: null,
      action: 'terminal.command_result_recorded',
      entity: 'terminal_command',
      entityId: command.id,
      metadata: {
        commandId: command.id,
        agentState: 'approved',
        outcome: 'approved',
        amountKopecks,
        fiscalState: money.fiscalState,
      },
    });

    return {
      commandId: command.id,
      state: 'approved',
      recorded: true,
      operationId: money.paymentId ?? money.refundId,
      fiscalState: money.fiscalState,
    };
  }

  if (
    raw.outcome === 'cancelled' &&
    contractCheck.contract.cancellationBindings !== undefined
  ) {
    if (raw.method !== contractCheck.method) {
      await failContractResult(
        db,
        context,
        command,
        'cancelled method не совпадает с reviewed-контрактом',
      );
    }

    const cancelledCode = raw.responseCode?.trim() ?? '';

    if (
      cancelledCode.length === 0 ||
      !cancellationCodeAllowed(
        contractCheck.contract,
        command.protocolKind ?? '',
        contractCheck.method,
        cancelledCode,
      )
    ) {
      await failContractResult(
        db,
        context,
        command,
        'cancelled без native nonpayment-cancellation bindings',
      );
    }
  }

  let agentState: string;
  let status: string;
  let providerRef: string | null = null;
  let errorCode: string | null = null;
  let errorMessage: string | null = null;

  if (raw.outcome === 'declined') {
    agentState = 'declined';
    status = 'failed';
    errorCode = 'DECLINED';
  } else if (raw.outcome === 'cancelled') {
    agentState = 'cancelled';
    status = 'cancelled';
    errorCode = 'CANCELLED';
  } else if (raw.outcome === 'failed') {
    agentState = 'failed';
    status = 'failed';
    errorCode = 'FISCAL_ERROR';
  } else if (raw.outcome === 'unsupported') {
    agentState = 'unsupported';
    status = 'failed';
    errorCode = 'UNSUPPORTED';
  } else if (raw.outcome === 'unknown') {
    agentState = 'unknown';
    status = 'unknown';
    errorCode = 'UNKNOWN_OUTCOME';
    errorMessage = 'Исход операции неизвестен: нужна сверка, повтор запрещён';
  } else {
    agentState = 'failed';
    status = 'failed';
    errorCode = 'COMPLETED_NOT_SUPPORTED';
    errorMessage = 'completed допустим только для немонетарных команд';
  }

  const now = new Date();

  try {
    await db
      .update(terminalCommands)
      .set({
        agentState,
        status,
        providerRef,
        errorCode,
        errorMessage,
        result: normalized,
        resultHash,
        finishedAt: now,
        updatedAt: now,
      })
      .where(eq(terminalCommands.id, command.id));
  } catch (error) {
    if (isUniqueViolation(error)) {
      await markUnknown(db, command.id, 'PROVIDER_REF_CONFLICT', 'bankOperationId уже учтён');
      throw new AppError('RESULT_CONFLICT', 'bankOperationId уже учтён: результат не принят', 409);
    }

    throw error;
  }

  await writeAudit(db, {
    companyId: context.agent.companyId,
    actorUserId: null,
    action: 'terminal.command_result_recorded',
    entity: 'terminal_command',
    entityId: command.id,
    metadata: {
      commandId: command.id,
      agentState,
      outcome: raw.outcome,
      amountKopecks,
    },
  });

  return {
    commandId: command.id,
    state: agentState,
    recorded: true,
    operationId: null,
    fiscalState: null,
  };
}

async function markUnknown(
  db: Database,
  commandId: string,
  errorCode: string,
  errorMessage: string,
): Promise<void> {
  await db
    .update(terminalCommands)
    .set({ agentState: 'unknown', status: 'unknown', errorCode, errorMessage, updatedAt: new Date() })
    .where(eq(terminalCommands.id, commandId));
}

export const REJECT_REASONS = [
  'unsupported_operation',
  'invalid_source',
  'prerequisites_changed',
] as const;

export type RejectReason = (typeof REJECT_REASONS)[number];

export interface RejectCommandResult {
  readonly commandId: string;
  readonly state: string;
  readonly rejected: true;
  readonly reason: RejectReason;
  readonly operationId: null;
  readonly fiscalState: null;
}

/** Отказ до старта: claimed (без startedAt) → unsupported, денег нет. */
export async function rejectCommand(
  db: Database,
  context: TerminalAgentContext,
  commandId: string,
  claimToken: string,
  reason: RejectReason,
): Promise<RejectCommandResult> {
  const command = await loadAgentCommand(db, context, commandId);
  assertClaim(command, context, claimToken);

  if (command.agentState === 'unsupported') {
    return {
      commandId: command.id,
      state: 'unsupported',
      rejected: true,
      reason,
      operationId: null,
      fiscalState: null,
    };
  }

  if (command.agentState !== 'claimed' || command.startedAt !== null) {
    throw new ConflictError('Отклонить можно только команду до старта (claimed без startedAt)');
  }

  const now = new Date();
  const rows = await db
    .update(terminalCommands)
    .set({
      agentState: 'unsupported',
      status: 'failed',
      errorCode: 'UNSUPPORTED',
      errorMessage: reason,
      finishedAt: now,
      updatedAt: now,
    })
    .where(and(eq(terminalCommands.id, command.id), eq(terminalCommands.agentState, 'claimed')))
    .returning();
  const updated = rows[0];

  if (updated === undefined) {
    throw new ConflictError('Команда уже изменила состояние');
  }

  await writeAudit(db, {
    companyId: context.agent.companyId,
    actorUserId: null,
    action: 'terminal.command_result_recorded',
    entity: 'terminal_command',
    entityId: command.id,
    metadata: { commandId: command.id, agentState: 'unsupported', outcome: 'rejected', reason },
  });

  return {
    commandId: command.id,
    state: 'unsupported',
    rejected: true,
    reason,
    operationId: null,
    fiscalState: null,
  };
}

/** Активный агент терминала (для owner-статуса/blocked_external). */
export async function findActiveAgent(
  db: Database,
  companyId: string,
  terminalId: string,
): Promise<TerminalAgent | undefined> {
  const rows = await db
    .select()
    .from(terminalAgents)
    .where(
      and(
        eq(terminalAgents.companyId, companyId),
        eq(terminalAgents.terminalId, terminalId),
        isNull(terminalAgents.revokedAt),
      ),
    )
    .orderBy(asc(terminalAgents.createdAt))
    .limit(1);

  return rows[0];
}
