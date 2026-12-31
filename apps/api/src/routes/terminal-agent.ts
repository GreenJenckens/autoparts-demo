import { AppError, UnauthorizedError } from '@autopartsdemo/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import {
  AGENT_PROTOCOL_VERSION,
  authenticateAgent,
  enrollAgent,
  pollCommands,
  recordCommandResult,
  rejectCommand,
  startCommand,
  updateAgentStatus,
  type AgentCommandResultInput,
} from '../services/terminal-agent.js';
import { getManualResolutionContext } from '../services/terminal-manual-recovery.js';
import type { AppDeps } from '../types.js';

const protocolVersionSchema = z.literal(AGENT_PROTOCOL_VERSION);
const agentIdSchema = z.uuid('Некорректный agentId');
const claimTokenSchema = z.string().regex(/^[0-9a-f]{64}$/u, 'claimToken: 64 hex-символа');
const commandParamsSchema = z.object({ id: z.uuid('Некорректный идентификатор команды') });

const enrollSchema = z
  .object({
    protocolVersion: protocolVersionSchema,
    pairingCode: z.string().trim().regex(/^[0-9a-fA-F]{64}$/u, 'Код привязки: 64 hex-символа'),
    installationNonce: z.string().trim().min(16).max(200),
    workstation: z.string().trim().max(160).optional(),
    agentVersion: z.string().trim().max(100).optional(),
  })
  .strict();

const factsSchema = z
  .object({
    protocolVersion: protocolVersionSchema,
    agentId: agentIdSchema,
    agentVersion: z.string().trim().max(100).optional(),
    driver: z.record(z.string(), z.unknown()).nullish(),
    terminal: z.record(z.string(), z.unknown()).nullish(),
    capabilities: z.array(z.string().trim().min(1).max(64)).max(32).nullish(),
    /**
     * Версия протокола ручного восстановления, которую объявляет агент 0.6.4+.
     * Поле не влияет на обычные poll/status; сервер обязан принимать его, чтобы
     * строгая схема не отклоняла запросы актуального агента (HTTP 400).
     */
    manualRecoveryVersion: z.number().int().min(1).max(1000).nullish(),
    configuration: z.record(z.string(), z.unknown()).nullish(),
  })
  .strict();

const startSchema = z
  .object({
    // Агент 0.6.4 присылает start без protocolVersion (совместимость с прежним API).
    protocolVersion: protocolVersionSchema.optional(),
    agentId: agentIdSchema,
    claimToken: claimTokenSchema,
  })
  .strict();

const resultSchema = z
  .object({
    // Агент 0.6.4 присылает result без protocolVersion.
    protocolVersion: protocolVersionSchema.optional(),
    agentId: agentIdSchema,
    claimToken: claimTokenSchema,
    result: z
      .object({
        outcome: z.enum([
          'approved',
          'declined',
          'cancelled',
          'failed',
          'unknown',
          'unsupported',
          'completed',
        ]),
        kind: z.string().trim().min(1).max(64),
        commandId: z.uuid('Некорректный commandId в результате'),
        terminalId: z.uuid('Некорректный terminalId в результате'),
        amountKopecks: z.string().regex(/^\d{1,15}$/u, 'amountKopecks: строка целых копеек'),
        currency: z.string().trim().max(8),
        method: z.enum(['card', 'sbp']).nullish(),
        bankTerminalId: z.string().trim().max(64).nullish(),
        bankOperationId: z.string().trim().max(128).nullish(),
        rrn: z.string().trim().max(64).nullish(),
        responseCode: z.string().trim().max(64).nullish(),
        authorizationCode: z.string().trim().max(64).nullish(),
        occurredAt: z.number().int().nonnegative().nullish(),
        message: z.string().max(2_000).nullish(),
      })
      .strict(),
  })
  .strict();

const rejectSchema = z
  .object({
    protocolVersion: protocolVersionSchema.optional(),
    agentId: agentIdSchema,
    claimToken: claimTokenSchema,
    reason: z.enum(['unsupported_operation', 'invalid_source', 'prerequisites_changed']),
  })
  .strict();

/**
 * Контекст ручного восстановления агента 0.6.4. Тело строго {agentId, claimToken}
 * (protocolVersion допускается для совместимости); ответ — только чтение,
 * без банковских команд и без фиксации ложного успеха платежа.
 */
const manualResolutionContextSchema = z
  .object({
    protocolVersion: protocolVersionSchema.optional(),
    agentId: agentIdSchema,
    claimToken: claimTokenSchema,
  })
  .strict();

function extractBearerToken(request: FastifyRequest): string {
  const header = request.headers.authorization;

  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    throw new UnauthorizedError('Требуется Bearer-токен агента');
  }

  const token = header.slice('Bearer '.length).trim();

  if (token.length === 0) {
    throw new UnauthorizedError('Требуется Bearer-токен агента');
  }

  return token;
}

function toFactInput(body: z.infer<typeof factsSchema>) {
  return {
    protocolVersion: body.protocolVersion,
    agentId: body.agentId,
    agentVersion: body.agentVersion,
    driver: body.driver ?? undefined,
    terminal: body.terminal ?? undefined,
    capabilities: body.capabilities ?? undefined,
  };
}

/**
 * Протокол агента v1: монтируется ВНЕ `/api/v1` (совместимость с C#-агентом),
 * только Bearer-токен, без cookie/CSRF. Реальные деньги здесь не создаются.
 */
export async function terminalAgentRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const bodyLimit = 64 * 1024;

  app.post(
    '/api/terminal-agent/v1/enroll',
    {
      bodyLimit,
      config: { rateLimit: { max: 10, timeWindow: '10 minutes' } },
    },
    async (request, reply) => {
      const db = requireDb(deps);
      const input = parseWithSchema(enrollSchema, request.body);
      const result = await enrollAgent(db, {
        protocolVersion: input.protocolVersion,
        pairingCode: input.pairingCode,
        installationNonce: input.installationNonce,
        workstation: input.workstation,
        agentVersion: input.agentVersion,
      });

      return reply.code(result.httpStatus).send({
        protocolVersion: AGENT_PROTOCOL_VERSION,
        agentId: result.agentId,
        terminalId: result.terminalId,
        ...(result.agentToken === null ? {} : { agentToken: result.agentToken }),
        serverTime: result.serverTime,
        replayed: result.replayed,
      });
    },
  );

  app.post(
    '/api/terminal-agent/v1/poll',
    {
      bodyLimit,
      config: { rateLimit: { max: 200, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const db = requireDb(deps);
      const body = parseWithSchema(factsSchema, request.body);
      const context = await authenticateAgent(db, extractBearerToken(request));
      const result = await pollCommands(db, context, toFactInput(body));

      return reply.send(result);
    },
  );

  app.post(
    '/api/terminal-agent/v1/status',
    {
      bodyLimit,
      config: { rateLimit: { max: 200, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const db = requireDb(deps);
      const body = parseWithSchema(factsSchema, request.body);
      const context = await authenticateAgent(db, extractBearerToken(request));
      const result = await updateAgentStatus(db, context, toFactInput(body));

      return reply.send(result);
    },
  );

  app.post(
    '/api/terminal-agent/v1/commands/:id/start',
    {
      bodyLimit,
      config: { rateLimit: { max: 200, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const db = requireDb(deps);
      const { id } = parseWithSchema(commandParamsSchema, request.params);
      const body = parseWithSchema(startSchema, request.body);
      const context = await authenticateAgent(db, extractBearerToken(request));
      const result = await startCommand(db, context, id, body.claimToken);

      return reply.send(result);
    },
  );

  app.post(
    '/api/terminal-agent/v1/commands/:id/result',
    {
      bodyLimit,
      config: { rateLimit: { max: 200, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const db = requireDb(deps);
      const { id } = parseWithSchema(commandParamsSchema, request.params);
      const body = parseWithSchema(resultSchema, request.body);
      const context = await authenticateAgent(db, extractBearerToken(request));
      const result = await recordCommandResult(
        db,
        context,
        id,
        body.claimToken,
        body.result as AgentCommandResultInput,
      );

      return reply.send(result);
    },
  );

  app.post(
    '/api/terminal-agent/v1/commands/:id/reject',
    {
      bodyLimit,
      config: { rateLimit: { max: 200, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const db = requireDb(deps);
      const { id } = parseWithSchema(commandParamsSchema, request.params);
      const body = parseWithSchema(rejectSchema, request.body);
      const context = await authenticateAgent(db, extractBearerToken(request));
      const result = await rejectCommand(db, context, id, body.claimToken, body.reason);

      return reply.send(result);
    },
  );

  app.post(
    '/api/terminal-agent/v1/commands/:id/manual-resolution-context',
    {
      bodyLimit,
      config: { rateLimit: { max: 200, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const db = requireDb(deps);
      const { id } = parseWithSchema(commandParamsSchema, request.params);
      const body = parseWithSchema(manualResolutionContextSchema, request.body);
      const context = await authenticateAgent(db, extractBearerToken(request));

      if (body.agentId !== context.agent.id) {
        throw new AppError(
          'AGENT_ID_MISMATCH',
          'agentId не совпадает с агентом, которому принадлежит токен',
          403,
        );
      }

      const result = await getManualResolutionContext(db, context, id, body.claimToken);

      return reply.send(result);
    },
  );
}
