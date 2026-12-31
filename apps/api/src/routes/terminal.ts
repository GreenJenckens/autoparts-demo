import { KOMTET_SNO_VALUES } from '@autopartsdemo/integrations';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import {
  cancelTerminalCommand,
  createTerminalCommand,
  createTerminalPairing,
  getTerminalCapabilities,
  getTerminalCommand,
  getTerminalSettings,
  listTerminalAgents,
  listTerminalCommands,
  previewTerminalCommand,
  requestTerminalReconcile,
  resolveTerminalCommandManually,
  revokeTerminalAgent,
  saveTerminalSettings,
} from '../services/terminal.js';
import type { AppDeps } from '../types.js';

const TERMINAL_COMMAND_STATUSES = [
  'pending',
  'sent',
  'succeeded',
  'failed',
  'unknown',
  'cancelled',
  'blocked_external',
] as const;

const settingsSchema = z
  .object({
    expectedVersion: z.number().int().min(0),
    name: z.string().trim().min(1).max(120).optional(),
    workstation: z.string().trim().max(160).optional(),
    comPort: z.string().trim().max(32).nullish(),
    bankTerminalId: z.string().trim().max(64).nullish(),
  })
  .strict();

const pairingSchema = z
  .object({
    installationNonce: z.string().trim().min(16).max(200).optional(),
    workstation: z.string().trim().max(160).optional(),
  })
  .strict();

const agentParamsSchema = z.object({ id: z.uuid('Некорректный идентификатор агента') });
const commandParamsSchema = z.object({ id: z.uuid('Некорректный идентификатор команды') });

const previewSchema = z
  .object({
    orderId: z.uuid('Некорректный идентификатор заказа'),
    kind: z.enum(['purchase_card', 'purchase_sbp', 'refund']),
    amountKopecks: z.number().int().min(1),
    sourceCommandId: z.uuid('Некорректный sourceCommandId').optional(),
  })
  .strict();

const createCommandSchema = z
  .object({
    requestId: z.uuid('requestId должен быть UUID'),
    previewHash: z.string().regex(/^[0-9a-f]{64}$/u, 'previewHash: SHA-256 hex'),
    orderId: z.uuid('Некорректный идентификатор заказа'),
    kind: z.enum(['purchase_card', 'purchase_sbp', 'refund']),
    amountKopecks: z.number().int().min(1),
    sourceCommandId: z.uuid('Некорректный sourceCommandId').optional(),
  })
  .strict();

const manualResolutionSchema = z
  .object({
    decision: z.enum(['payment_confirmed', 'cancel_confirmed']),
    evidence: z.string().trim().max(1_000).optional(),
  })
  .strict();

const reconcileSchema = z
  .object({
    note: z.string().trim().max(500).optional(),
  })
  .strict();

const listQuerySchema = z
  .object({
    orderId: z.uuid('Некорректный идентификатор заказа').optional(),
    status: z.enum(TERMINAL_COMMAND_STATUSES).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

function optionalBody<T>(request: { body: unknown }, schema: z.ZodType<T>, fallback: T): T {
  return request.body === undefined ? fallback : parseWithSchema(schema, request.body);
}

/** Владельческий API терминала (browser: cookie-сессия, CSRF, RBAC). */
export async function terminalRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/terminal/settings',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);

      return reply.send({ settings: await getTerminalSettings(db, auth.company.id) });
    },
  );

  app.put(
    '/terminal/settings',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(settingsSchema, request.body);
      const settings = await saveTerminalSettings(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        input,
      });

      return reply.send({ settings });
    },
  );

  app.post(
    '/terminal/pairings',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = optionalBody(request, pairingSchema, {});
      const pairing = await createTerminalPairing(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        installationNonce: input.installationNonce,
        workstation: input.workstation,
      });

      return reply.code(201).send({ pairing });
    },
  );

  app.get(
    '/terminal/agents',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);

      return reply.send({ items: await listTerminalAgents(db, auth.company.id) });
    },
  );

  app.post(
    '/terminal/agents/:id/revoke',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(agentParamsSchema, request.params);
      const agent = await revokeTerminalAgent(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        agentId: id,
      });

      return reply.send({ agent });
    },
  );

  app.get(
    '/terminal/commands',
    { preHandler: requirePermission(deps, 'finance:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(listQuerySchema, request.query);
      const page = await listTerminalCommands(db, auth.company.id, query);
      const capabilities = await getTerminalCapabilities(db, auth.company.id);

      return reply.send({ ...page, ...capabilities });
    },
  );

  app.get(
    '/terminal/commands/:id',
    { preHandler: requirePermission(deps, 'finance:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(commandParamsSchema, request.params);
      const command = await getTerminalCommand(db, auth.company.id, id);

      if (command === null) {
        return reply.code(404).send({
          error: {
            code: 'NOT_FOUND',
            message: 'Команда терминала не найдена',
            requestId: request.id,
          },
        });
      }

      return reply.send({ command });
    },
  );

  app.post(
    '/terminal/commands/preview',
    { preHandler: requirePermission(deps, 'orders:payment') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(previewSchema, request.body);
      const result = await previewTerminalCommand(db, {
        companyId: auth.company.id,
        input,
      });

      return reply.send(result);
    },
  );

  app.post(
    '/terminal/commands',
    { preHandler: requirePermission(deps, 'orders:payment') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(createCommandSchema, request.body);
      const command = await createTerminalCommand(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        input,
      });

      return reply.code(201).send({ command });
    },
  );

  app.post(
    '/terminal/commands/:id/manual-resolution',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(commandParamsSchema, request.params);
      const input = parseWithSchema(manualResolutionSchema, request.body);
      const result = await resolveTerminalCommandManually(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        commandId: id,
        input,
      });

      return reply.send(result);
    },
  );

  app.post(
    '/terminal/commands/:id/reconcile',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(commandParamsSchema, request.params);
      const input = optionalBody(request, reconcileSchema, {});
      const result = await requestTerminalReconcile(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        commandId: id,
        note: input.note,
      });

      return reply.send(result);
    },
  );

  app.post(
    '/terminal/commands/:id/cancel',
    { preHandler: requirePermission(deps, 'orders:payment') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(commandParamsSchema, request.params);
      const command = await cancelTerminalCommand(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        commandId: id,
      });

      return reply.send({ command });
    },
  );
}

void KOMTET_SNO_VALUES;
