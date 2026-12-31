/** Публичный сайт, этап 1a: покупатели, регистрация/вход/подтверждение email. */
import { AppError, UnauthorizedError } from '@autopartsdemo/core';
import { authStepHref } from '@autopartsdemo/core/site-return';
import { siteCustomerSessions, siteCustomerTokens, siteCustomers } from '@autopartsdemo/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  SITE_SESSION_COOKIE_NAME,
  clearSiteSessionCookie,
  siteSessionCookieOptions,
} from '../lib/cookies.js';
import { isUniqueViolation, requireDb } from '../lib/db.js';
import { emailSchema, newPasswordSchema } from '../lib/schemas.js';
import { sha256Hex } from '../lib/crypto.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireSiteCustomer, siteCompanyId } from '../plugins/site-auth.js';
import { ensureSiteCsrfToken, rotateSiteCsrfToken } from '../plugins/site-csrf.js';
import { writeAudit } from '../services/audit.js';
import { deliverMail, type EmailDelivery } from '../services/mail/index.js';
import { crmLink, siteResetMail, siteVerifyMail } from '../services/mail/templates.js';
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from '../services/passwords.js';
import {
  createSiteCustomer,
  createSiteSession,
  findSiteCustomerByEmail,
  findUsableCustomerToken,
  issueCustomerToken,
  issueSiteSession,
  markCustomerTokenUsed,
  normalizeSiteEmail,
  revokeAllSiteSessions,
  revokeSiteSessionByHash,
  storeCustomerToken,
  toSiteCustomerDto,
} from '../services/site-customers.js';
import type { AppDeps } from '../types.js';

const nameSchema = z.string().trim().min(1, 'Укажите имя').max(120, 'Имя слишком длинное');
const phoneSchema = z
  .string()
  .trim()
  .min(5, 'Укажите телефон')
  .max(40, 'Телефон слишком длинный')
  .regex(/^[0-9+()\-\s]+$/u, 'Телефон содержит недопустимые символы');

const registerSchema = z
  .object({
    email: emailSchema,
    returnTo: z.string().max(1024).optional(),
    password: newPasswordSchema,
    firstName: nameSchema,
    lastName: nameSchema,
    phone: phoneSchema,
    consent: z.literal(true, { message: 'Нужно согласие на обработку данных' }),
  })
  .strict();
const verifySchema = z.object({ token: z.string().trim().min(1).max(500) }).strict();
const emailOnlySchema = z.object({ email: emailSchema, returnTo: z.string().max(1024).optional() }).strict();
const loginSchema = z
  .object({ email: emailSchema, password: z.string().min(1).max(200) })
  .strict();
const resetConfirmSchema = z
  .object({ token: z.string().trim().min(1).max(500), password: newPasswordSchema })
  .strict();

function sessionMeta(request: Parameters<typeof requireSiteCustomer>[0]): {
  ip: string;
  userAgent: string | null;
} {
  return {
    ip: request.ip,
    userAgent:
      typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : null,
  };
}

async function sendVerifyEmail(
  deps: AppDeps,
  companyId: string,
  email: string,
  token: string,
  expiresAt: Date,
  returnTo?: string,
): Promise<EmailDelivery> {
  const template = siteVerifyMail({
    link: crmLink(deps.env.SITE_ORIGIN, authStepHref(`/verify/${token}`, returnTo)),
    expiresAt,
  });

  return deliverMail(
    requireDb(deps),
    companyId,
    { to: email, subject: template.subject, text: template.text, html: template.html },
    deps.mailTransport,
  );
}

async function sendResetEmail(
  deps: AppDeps,
  companyId: string,
  email: string,
  token: string,
  expiresAt: Date,
  returnTo?: string,
): Promise<EmailDelivery> {
  const template = siteResetMail({
    link: crmLink(deps.env.SITE_ORIGIN, authStepHref(`/reset/${token}`, returnTo)),
    expiresAt,
  });

  return deliverMail(
    requireDb(deps),
    companyId,
    { to: email, subject: template.subject, text: template.text, html: template.html },
    deps.mailTransport,
  );
}

export async function siteAuthRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/auth/csrf', async (request, reply) => {
    ensureSiteCsrfToken(deps.env, request, reply);

    return reply.code(204).send();
  });

  app.post(
    '/auth/register',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    async (request, reply) => {
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const input = parseWithSchema(registerSchema, request.body);
      const email = normalizeSiteEmail(input.email);
      const now = new Date();

      let customer;
      try {
        customer = await createSiteCustomer(db, {
          companyId,
          email,
          passwordHash: await hashPassword(input.password),
          firstName: input.firstName,
          lastName: input.lastName,
          phone: input.phone,
          consentAt: now,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AppError('EMAIL_TAKEN', 'Покупатель с таким email уже зарегистрирован', 409);
        }
        throw error;
      }

      const verify = issueCustomerToken('email_verify');
      await storeCustomerToken(db, customer.id, 'email_verify', verify);
      await writeAudit(db, {
        companyId,
        actorUserId: null,
        action: 'site.customer_registered',
        entity: 'site_customer',
        entityId: customer.id,
        metadata: { email: customer.email },
      });

      const emailDelivery = await sendVerifyEmail(deps, companyId, customer.email, verify.token, verify.expiresAt, input.returnTo);

      return reply.code(201).send({ status: 'pending_verification', emailDelivery });
    },
  );

  app.post(
    '/auth/verify',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const input = parseWithSchema(verifySchema, request.body);
      const token = await findUsableCustomerToken(db, 'email_verify', input.token, companyId);
      if (token === null) throw new AppError('VERIFY_INVALID', 'Ссылка подтверждения недействительна', 400);

      const verified = await db.transaction(async (tx) => {
        const used = await markCustomerTokenUsed(tx as unknown as typeof db, token.id);
        if (!used) throw new AppError('VERIFY_INVALID', 'Ссылка подтверждения уже использована', 400);
        const rows = await tx
          .update(siteCustomers)
          .set({ status: 'active', emailVerifiedAt: new Date(), updatedAt: new Date() })
          .where(
            and(
              eq(siteCustomers.id, token.customerId),
              eq(siteCustomers.companyId, companyId),
              eq(siteCustomers.status, 'pending'),
            ),
          )
          .returning();
        const customer = rows[0];
        if (customer === undefined) throw new AppError('VERIFY_INVALID', 'Ссылка подтверждения недействительна', 400);
        return customer;
      });

      await writeAudit(db, {
        companyId,
        actorUserId: null,
        action: 'site.customer_verified',
        entity: 'site_customer',
        entityId: verified.id,
        metadata: { email: verified.email },
      });

      return reply.send({ status: 'verified' });
    },
  );

  app.post(
    '/auth/verify/resend',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    async (request, reply) => {
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const input = parseWithSchema(emailOnlySchema, request.body);
      const customer = await findSiteCustomerByEmail(db, companyId, input.email);
      if (customer !== undefined && customer.status === 'pending') {
        const verify = issueCustomerToken('email_verify');
        await storeCustomerToken(db, customer.id, 'email_verify', verify);
        await sendVerifyEmail(deps, companyId, customer.email, verify.token, verify.expiresAt, input.returnTo);
      }

      return reply.code(202).send({ status: 'accepted' });
    },
  );

  app.post(
    '/auth/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const input = parseWithSchema(loginSchema, request.body);
      const customer = await findSiteCustomerByEmail(db, companyId, input.email);
      const passwordValid = await verifyPassword(
        customer?.passwordHash ?? DUMMY_PASSWORD_HASH,
        input.password,
      );

      if (customer === undefined || !passwordValid) {
        throw new UnauthorizedError('Неверный email или пароль');
      }
      if (customer.status === 'pending') {
        throw new AppError('EMAIL_NOT_VERIFIED', 'Подтвердите email по ссылке из письма', 403);
      }
      if (customer.status !== 'active') {
        throw new UnauthorizedError('Неверный email или пароль');
      }

      const session = issueSiteSession();
      await createSiteSession(db, {
        customerId: customer.id,
        session,
        ...sessionMeta(request),
      });
      reply.setCookie(
        SITE_SESSION_COOKIE_NAME,
        session.token,
        siteSessionCookieOptions(deps.env, session.expiresAt),
      );
      rotateSiteCsrfToken(deps.env, reply);

      await writeAudit(db, {
        companyId,
        actorUserId: null,
        action: 'site.customer_login',
        entity: 'site_customer',
        entityId: customer.id,
        metadata: { email: customer.email },
      });

      return reply.send({ customer: toSiteCustomerDto(customer) });
    },
  );

  app.post('/auth/logout', async (request, reply) => {
    const db = requireDb(deps);
    const token = request.cookies[SITE_SESSION_COOKIE_NAME];
    if (typeof token === 'string' && token.length > 0) {
      await revokeSiteSessionByHash(db, sha256Hex(token));
    }
    reply.clearCookie(SITE_SESSION_COOKIE_NAME, { ...clearSiteSessionCookie(deps.env), path: '/' });

    return reply.code(204).send();
  });

  app.get('/auth/me', async (request, reply) => {
    const customer = requireSiteCustomer(request);
    return reply.send({ customer: toSiteCustomerDto(customer) });
  });

  app.post(
    '/auth/password-reset/request',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    async (request, reply) => {
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const input = parseWithSchema(emailOnlySchema, request.body);
      const customer = await findSiteCustomerByEmail(db, companyId, input.email);
      if (customer !== undefined && customer.status !== 'blocked') {
        const reset = issueCustomerToken('password_reset');
        await storeCustomerToken(db, customer.id, 'password_reset', reset);
        await writeAudit(db, {
          companyId,
          actorUserId: null,
          action: 'site.customer_password_reset_requested',
          entity: 'site_customer',
          entityId: customer.id,
          metadata: { email: customer.email },
        });
        await sendResetEmail(deps, companyId, customer.email, reset.token, reset.expiresAt, input.returnTo);
      }

      return reply.code(202).send({ status: 'accepted' });
    },
  );

  app.post(
    '/auth/password-reset/confirm',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const db = requireDb(deps);
      const companyId = siteCompanyId(deps);
      const input = parseWithSchema(resetConfirmSchema, request.body);
      const token = await findUsableCustomerToken(db, 'password_reset', input.token, companyId);
      if (token === null) throw new AppError('RESET_INVALID', 'Ссылка сброса недействительна', 400);

      const passwordHash = await hashPassword(input.password);
      await db.transaction(async (tx) => {
        const used = await markCustomerTokenUsed(tx as unknown as typeof db, token.id);
        if (!used) throw new AppError('RESET_INVALID', 'Ссылка сброса уже использована', 400);
        await tx
          .update(siteCustomers)
          .set({ passwordHash, updatedAt: new Date() })
          .where(
            and(
              eq(siteCustomers.id, token.customerId),
              eq(siteCustomers.companyId, companyId),
            ),
          );
        await tx
          .update(siteCustomerSessions)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(siteCustomerSessions.customerId, token.customerId),
              isNull(siteCustomerSessions.revokedAt),
            ),
          );
        await tx
          .update(siteCustomerTokens)
          .set({ usedAt: new Date() })
          .where(
            and(
              eq(siteCustomerTokens.customerId, token.customerId),
              eq(siteCustomerTokens.kind, 'password_reset'),
              isNull(siteCustomerTokens.usedAt),
            ),
          );
      });

      return reply.send({ status: 'ok' });
    },
  );
}
