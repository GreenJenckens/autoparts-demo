import { AppError, ConflictError, NotFoundError, ValidationError } from '@autopartsdemo/core';
import { users, type User } from '@autopartsdemo/db';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { isUniqueViolation, requireDb } from '../lib/db.js';
import { emailSchema, roleSchema, uuidParamsSchema } from '../lib/schemas.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { writeAudit } from '../services/audit.js';
import { deliverMail } from '../services/mail/index.js';
import { crmLink, inviteMail, resetMail, roleLabel } from '../services/mail/templates.js';
import { revokeAllSessionsForUser } from '../services/sessions.js';
import { issueInviteToken, issueResetToken } from '../services/tokens.js';
import {
  countActiveOwners,
  findUserByEmail,
  findUserInCompany,
  toPublicUser,
} from '../services/users.js';
import type { AppDeps } from '../types.js';

const inviteBodySchema = z.object({
  email: emailSchema,
  role: roleSchema,
  /** false — не пытаться отправить SMTP-письмо, вернуть только ручную ссылку. */
  sendEmail: z.boolean().optional(),
});

const resetBodySchema = z
  .object({ sendEmail: z.boolean().optional() })
  .strict()
  .optional();

const roleBodySchema = z.object({
  role: roleSchema,
});

/** Отображаемое имя приглашённого до принятия приглашения: локальная часть email. */
function suggestedName(email: string): string {
  const localPart = email.split('@')[0];

  return localPart !== undefined && localPart.length > 0 ? localPart.slice(0, 200) : 'Сотрудник';
}

async function sendStaffEmail(
  db: ReturnType<typeof requireDb>,
  deps: AppDeps,
  params: {
    readonly companyId: string;
    readonly email: string;
    readonly template: { readonly subject: string; readonly text: string; readonly html: string };
    readonly sentAction: 'staff.invite_email_sent' | 'staff.password_reset_email_sent';
    readonly failedAction: 'staff.invite_email_failed' | 'staff.password_reset_email_failed';
    readonly actorUserId: string;
    readonly entityId: string;
    readonly metadata: Record<string, unknown>;
  },
): Promise<{ readonly status: 'sent' } | { readonly status: 'failed'; readonly error?: string } | { readonly status: 'not_configured' }> {
  const delivery = await deliverMail(
    db,
    params.companyId,
    {
      to: params.email,
      subject: params.template.subject,
      text: params.template.text,
      html: params.template.html,
    },
    deps.mailTransport,
  );
  if (delivery.status === 'sent') {
    await writeAudit(db, {
      companyId: params.companyId,
      actorUserId: params.actorUserId,
      action: params.sentAction,
      entity: 'user',
      entityId: params.entityId,
      metadata: { email: params.email, ...params.metadata },
    });
    return delivery;
  }

  await writeAudit(db, {
    companyId: params.companyId,
    actorUserId: params.actorUserId,
    action: params.failedAction,
    entity: 'user',
    entityId: params.entityId,
    metadata: {
      email: params.email,
      reason: delivery.status,
      ...(delivery.status === 'failed' ? { error: delivery.error.slice(0, 300) } : {}),
      ...params.metadata,
    },
  });
  return delivery.status === 'failed'
    ? { status: 'failed', error: delivery.error }
    : { status: 'not_configured' };
}

export async function staffRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/staff', { preHandler: requirePermission(deps, 'staff:read') }, async (request, reply) => {
    const db = requireDb(deps);
    const auth = requireAuth(request);

    const items = await db
      .select()
      .from(users)
      .where(eq(users.companyId, auth.company.id))
      .orderBy(asc(users.createdAt), asc(users.email));

    return reply.send({ items: items.map(toPublicUser) });
  });

  app.post(
    '/staff/invites',
    { preHandler: requirePermission(deps, 'staff:invite') },
    async (request, reply) => {
      const db = requireDb(deps);
      const auth = requireAuth(request);
      const input = parseWithSchema(inviteBodySchema, request.body);

      const existing = await findUserByEmail(db, input.email);

      if (existing !== undefined) {
        throw new ConflictError('Сотрудник с таким email уже существует');
      }

      // Одноразовый токен приглашения: клиенту — сырой токен, в БД — SHA-256 хэш.
      // Приглашение живёт 7 суток (контракт среза 5 §2.2).
      const invite = issueInviteToken();

      let created: User;

      try {
        const rows = await db
          .insert(users)
          .values({
            companyId: auth.company.id,
            email: input.email,
            name: suggestedName(input.email),
            role: input.role,
            status: 'invited',
            passwordHash: null,
            inviteTokenHash: invite.hash,
            inviteExpiresAt: invite.expiresAt,
          })
          .returning();
        const user = rows[0];

        if (user === undefined) {
          throw new AppError('INTERNAL_ERROR', 'Не удалось создать приглашение', 500);
        }

        created = user;
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictError('Сотрудник с таким email уже существует');
        }

        throw error;
      }

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'staff.invited',
        entity: 'user',
        entityId: created.id,
        metadata: { email: created.email, role: created.role },
      });

      let emailDelivery:
        | { readonly status: 'sent' }
        | { readonly status: 'failed'; readonly error?: string }
        | { readonly status: 'not_configured' }
        | undefined;
      if (input.sendEmail !== false) {
        const template = inviteMail({
          companyName: auth.company.name,
          roleLabel: roleLabel(input.role),
          link: crmLink(deps.env.CRM_ORIGIN, `/invite/${invite.token}`),
          expiresAt: invite.expiresAt,
        });
        emailDelivery = await sendStaffEmail(db, deps, {
          companyId: auth.company.id,
          email: created.email,
          template,
          sentAction: 'staff.invite_email_sent',
          failedAction: 'staff.invite_email_failed',
          actorUserId: auth.user.id,
          entityId: created.id,
          metadata: { role: created.role },
        });
      }

      return reply.code(201).send({
        user: toPublicUser(created),
        inviteToken: invite.token,
        inviteExpiresAt: invite.expiresAt.toISOString(),
        ...(emailDelivery === undefined ? {} : { emailDelivery }),
      });
    },
  );

  app.patch(
    '/staff/:id/role',
    { preHandler: requirePermission(deps, 'staff:manage') },
    async (request, reply) => {
      const db = requireDb(deps);
      const auth = requireAuth(request);
      const { id } = parseWithSchema(uuidParamsSchema, request.params);
      const input = parseWithSchema(roleBodySchema, request.body);

      const target = await findUserInCompany(db, id, auth.company.id);

      if (target === undefined) {
        throw new NotFoundError('Сотрудник не найден');
      }

      if (target.role === input.role) {
        return reply.send({ user: toPublicUser(target) });
      }

      if (target.role === 'owner' && input.role !== 'owner') {
        const owners = await countActiveOwners(db, auth.company.id);

        if (owners <= 1) {
          throw new ValidationError('Нельзя понизить последнего владельца компании');
        }
      }

      const rows = await db
        .update(users)
        .set({ role: input.role, updatedAt: new Date() })
        .where(and(eq(users.id, target.id), eq(users.companyId, auth.company.id)))
        .returning();
      const updated = rows[0];

      if (updated === undefined) {
        throw new NotFoundError('Сотрудник не найден');
      }

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'staff.role_changed',
        entity: 'user',
        entityId: updated.id,
        metadata: { from: target.role, to: input.role },
      });

      return reply.send({ user: toPublicUser(updated) });
    },
  );

  app.post(
    '/staff/:id/deactivate',
    { preHandler: requirePermission(deps, 'staff:manage') },
    async (request, reply) => {
      const db = requireDb(deps);
      const auth = requireAuth(request);
      const { id } = parseWithSchema(uuidParamsSchema, request.params);

      const target = await findUserInCompany(db, id, auth.company.id);

      if (target === undefined) {
        throw new NotFoundError('Сотрудник не найден');
      }

      if (target.id === auth.user.id) {
        throw new ValidationError('Нельзя деактивировать собственный аккаунт');
      }

      if (target.status === 'deactivated') {
        return reply.code(204).send();
      }

      if (target.role === 'owner') {
        const owners = await countActiveOwners(db, auth.company.id);

        if (owners <= 1) {
          throw new ValidationError('Нельзя деактивировать последнего владельца компании');
        }
      }

      await db
        .update(users)
        .set({ status: 'deactivated', updatedAt: new Date() })
        .where(and(eq(users.id, target.id), eq(users.companyId, auth.company.id)));

      await revokeAllSessionsForUser(db, target.id);

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'staff.deactivated',
        entity: 'user',
        entityId: target.id,
        metadata: { email: target.email, role: target.role },
      });

      return reply.code(204).send();
    },
  );

  /**
   * Ссылка сброса пароля: одноразовый токен на 1 час, в БД только SHA-256 хэш.
   * Все сессии сотрудника отзываются; сырой токен показывается один раз.
   * SMTP нет: ссылку владелец передаёт вручную (blocked_external, контракт §3.3).
   */
  app.post(
    '/staff/:id/password-reset-link',
    { preHandler: requirePermission(deps, 'staff:manage') },
    async (request, reply) => {
      const db = requireDb(deps);
      const auth = requireAuth(request);
      const { id } = parseWithSchema(uuidParamsSchema, request.params);
      const body = parseWithSchema(resetBodySchema, request.body);

      const target = await findUserInCompany(db, id, auth.company.id);

      if (target === undefined) {
        throw new NotFoundError('Сотрудник не найден');
      }

      if (target.status === 'deactivated') {
        throw new ValidationError('Нельзя выдать ссылку сброса деактивированному сотруднику');
      }

      const reset = issueResetToken();

      const rows = await db
        .update(users)
        .set({
          resetTokenHash: reset.hash,
          resetExpiresAt: reset.expiresAt,
          updatedAt: new Date(),
        })
        .where(and(eq(users.id, target.id), eq(users.companyId, auth.company.id)))
        .returning();
      const updated = rows[0];

      if (updated === undefined) {
        throw new NotFoundError('Сотрудник не найден');
      }

      // Пароль будет заменён — старые сессии сотрудника больше не действуют.
      await revokeAllSessionsForUser(db, updated.id);

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'staff.password_reset_issued',
        entity: 'user',
        entityId: updated.id,
        metadata: { email: updated.email },
      });

      let emailDelivery:
        | { readonly status: 'sent' }
        | { readonly status: 'failed'; readonly error?: string }
        | { readonly status: 'not_configured' }
        | undefined;
      if (body?.sendEmail !== false) {
        const template = resetMail({
          companyName: auth.company.name,
          link: crmLink(deps.env.CRM_ORIGIN, `/reset/${reset.token}`),
          expiresAt: reset.expiresAt,
        });
        emailDelivery = await sendStaffEmail(db, deps, {
          companyId: auth.company.id,
          email: updated.email,
          template,
          sentAction: 'staff.password_reset_email_sent',
          failedAction: 'staff.password_reset_email_failed',
          actorUserId: auth.user.id,
          entityId: updated.id,
          metadata: { role: updated.role },
        });
      }

      return reply.code(201).send({
        resetToken: reset.token,
        expiresAt: reset.expiresAt.toISOString(),
        user: toPublicUser(updated),
        ...(emailDelivery === undefined ? {} : { emailDelivery }),
      });
    },
  );
}
