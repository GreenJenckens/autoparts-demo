/** Настройки SMTP-почты CRM: GET/PUT/DELETE + тестовое письмо. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { emailSchema } from '../lib/schemas.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { deleteSecret } from '../services/integration-secrets.js';
import {
  MAIL_SECRET_ID,
  MAIL_SECRET_KIND,
  loadMailConfig,
  mailSettingsDto,
  saveMailConfig,
} from '../services/mail/config.js';
import { sendTestMail } from '../services/mail/index.js';
import type { AppDeps } from '../types.js';

const hostSchema = z
  .string()
  .trim()
  .min(1, 'Укажите SMTP host')
  .max(255, 'SMTP host слишком длинный')
  .refine(
    (value) => /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,253}[A-Za-z0-9])?$/u.test(value),
    'SMTP host: имя хоста или IP без схемы и path',
  );
const passwordSchema = z
  .string()
  .min(1, 'Пароль не может быть пустым')
  .max(512, 'Пароль слишком длинный')
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), 'Пароль не должен содержать переводы строк');
const displayNameSchema = z
  .string()
  .trim()
  .min(1, 'Укажите имя отправителя')
  .max(200, 'Имя отправителя слишком длинное')
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), 'Имя не должно содержать переводы строк');

const saveSchema = z
  .object({
    host: hostSchema,
    port: z.number().int('Порт должен быть целым').min(1, 'Порт 1..65535').max(65_535, 'Порт 1..65535'),
    secure: z.boolean(),
    user: z.string().trim().min(1, 'Укажите SMTP user').max(320, 'SMTP user слишком длинный'),
    password: passwordSchema.optional(),
    from: emailSchema,
    fromName: displayNameSchema,
  })
  .strict();

const testSchema = z.object({ to: emailSchema.optional() }).strict();

export async function settingsMailRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/settings/mail',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const config = await loadMailConfig(db, auth.company.id);

      return reply.send(mailSettingsDto(config));
    },
  );

  app.put(
    '/settings/mail',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(saveSchema, request.body);
      const config = await saveMailConfig(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        input,
      });

      return reply.send(mailSettingsDto(config));
    },
  );

  app.post(
    '/settings/mail/test',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const input = parseWithSchema(testSchema, request.body ?? {});
      await sendTestMail(db, auth.company.id, input.to, deps.mailTransport);

      return reply.send({ sent: true });
    },
  );

  app.delete(
    '/settings/mail',
    { preHandler: requirePermission(deps, 'settings:manage') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      await deleteSecret(db, {
        companyId: auth.company.id,
        userId: auth.user.id,
        kind: MAIL_SECRET_KIND,
        integrationId: MAIL_SECRET_ID,
      });

      return reply.code(204).send();
    },
  );
}
