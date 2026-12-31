import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { createImapMailDriver, type MailDriver } from '../services/price-mail/driver.js';
import {
  checkMailbox,
  deleteMailboxPassword,
  getMailboxSettings,
  listMailEvents,
  pollMailbox,
  readMailEventEml,
  saveMailboxSettings,
} from '../services/price-mail/index.js';
import type { AppDeps } from '../types.js';

const EVENT_STATUSES = ['matched', 'ignored', 'error', 'duplicate'] as const;

const settingsSchema = z
  .object({
    provider: z.enum(['mail_ru', 'yandex', 'gmail']),
    email: z.email('Некорректный email ящика'),
    enabled: z.boolean().optional(),
    senderFilters: z.array(z.string().trim().min(1).max(254)).min(1).max(50),
    subjectFilter: z.string().trim().min(1).max(500),
    filenameFilter: z.string().trim().min(1).max(500),
    sourceId: z.uuid('Некорректный идентификатор источника').nullish(),
    password: z.string().min(1).max(500).optional(),
  })
  .strict();

const pollSchema = z
  .object({ limit: z.number().int().min(1).max(50).optional() })
  .strict();

const eventsQuerySchema = z
  .object({
    status: z.enum(EVENT_STATUSES).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

const eventParamsSchema = z.object({ id: z.uuid('Некорректный идентификатор письма') });

function driverOf(deps: AppDeps): MailDriver {
  return deps.mailDriver ?? createImapMailDriver();
}

/**
 * Почта прайсов (10F2): настройки ящика, проверка/ручной poll (read-only IMAP),
 * журнал и приватный .eml. Реальный IMAP-драйвер (imapflow) включается, когда
 * сохранены email и пароль приложения; без модуля честно blocked_external.
 */
export async function priceMailRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/price-mail/settings',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);

      return reply.send(
        await getMailboxSettings(db, auth.company.id, driverOf(deps)),
      );
    },
  );

  app.put(
    '/price-mail/settings',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(settingsSchema, request.body);
      const mailbox = await saveMailboxSettings(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        input: {
          provider: input.provider,
          email: input.email,
          enabled: input.enabled,
          senderFilters: input.senderFilters,
          subjectFilter: input.subjectFilter,
          filenameFilter: input.filenameFilter,
          sourceId: input.sourceId ?? null,
          password: input.password,
        },
        driver: driverOf(deps),
      });

      return reply.send({ mailbox });
    },
  );

  app.delete(
    '/price-mail/settings/secret',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      await deleteMailboxPassword(db, { companyId: auth.company.id, userId: auth.user.id });

      return reply.code(204).send();
    },
  );

  app.post(
    '/price-mail/check',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const result = await checkMailbox(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        driver: driverOf(deps),
      });

      return reply.send(result);
    },
  );

  app.post(
    '/price-mail/poll',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const body =
        request.body === undefined
          ? {}
          : parseWithSchema(pollSchema, request.body);
      const result = await pollMailbox(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        driver: driverOf(deps),
        limit: body.limit,
      });

      return reply.send(result);
    },
  );

  app.get(
    '/price-mail/events',
    { preHandler: requirePermission(deps, 'catalog:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(eventsQuerySchema, request.query);

      return reply.send(await listMailEvents(db, auth.company.id, query));
    },
  );

  app.get(
    '/price-mail/events/:id/eml',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const { id } = parseWithSchema(eventParamsSchema, request.params);
      const eml = await readMailEventEml(db, auth.company.id, id);

      if (eml === null) {
        return reply.code(404).send({
          error: {
            code: 'NOT_FOUND',
            message: 'Исходное письмо не найдено',
            requestId: request.id,
          },
        });
      }

      return reply
        .type('message/rfc822')
        .header('content-disposition', `attachment; filename="${eml.filename}"`)
        .send(eml.content);
    },
  );
}
