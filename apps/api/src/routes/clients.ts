import { NotFoundError } from '@autopartsdemo/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { writeAudit } from '../services/audit.js';
import {
  createClient,
  getClient,
  searchClients,
  toClientDto,
  updateClient,
} from '../services/clients.js';
import { emailSchema } from '../lib/schemas.js';
import type { AppDeps } from '../types.js';

const clientParamsSchema = z.object({
  id: z.uuid('Некорректный идентификатор клиента'),
});

const listQuerySchema = z
  .object({
    search: z.string().trim().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

const createClientSchema = z
  .object({
    name: z.string().trim().min(1, 'Укажите имя клиента').max(200, 'Имя слишком длинное'),
    phone: z.string().trim().min(3, 'Укажите телефон').max(32, 'Телефон слишком длинный'),
    email: emailSchema.nullish(),
    note: z.string().trim().max(2_000, 'Заметка слишком длинная').nullish(),
  })
  .strict();

const updateClientSchema = z
  .object({
    name: z.string().trim().min(1, 'Укажите имя клиента').max(200).optional(),
    phone: z.string().trim().min(3, 'Укажите телефон').max(32).optional(),
    email: emailSchema.nullish(),
    note: z.string().trim().max(2_000).nullish(),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();

export async function clientsRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/clients', { preHandler: requirePermission(deps, 'orders:read') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const query = parseWithSchema(listQuerySchema, request.query);
    const rows = await searchClients(db, auth.company.id, query.search, query.limit);

    return reply.send({ items: rows.map(toClientDto) });
  });

  app.post('/clients', { preHandler: requirePermission(deps, 'orders:write') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const input = parseWithSchema(createClientSchema, request.body);
    const client = await createClient(db, auth.company.id, input);

    await writeAudit(db, {
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      action: 'client.created',
      entity: 'client',
      entityId: client.id,
      metadata: { name: client.name },
    });

    return reply.code(201).send({ client: toClientDto(client) });
  });

  app.patch('/clients/:id', { preHandler: requirePermission(deps, 'orders:write') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(clientParamsSchema, request.params);
    const input = parseWithSchema(updateClientSchema, request.body);
    const client = await updateClient(db, auth.company.id, id, input);

    if (client === null) {
      throw new NotFoundError('Клиент не найден');
    }

    await writeAudit(db, {
      companyId: auth.company.id,
      actorUserId: auth.user.id,
      action: 'client.updated',
      entity: 'client',
      entityId: client.id,
      metadata: { name: client.name, version: client.version },
    });

    return reply.send({ client: toClientDto(client) });
  });

  app.get('/clients/:id', { preHandler: requirePermission(deps, 'orders:read') }, async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const { id } = parseWithSchema(clientParamsSchema, request.params);
    const client = await getClient(db, auth.company.id, id);

    if (client === undefined) {
      throw new NotFoundError('Клиент не найден');
    }

    return reply.send({ client: toClientDto(client) });
  });
}
