import { AppError, ConflictError } from '@autopartsdemo/core';
import { companies, users, type Company, type Database, type User } from '@autopartsdemo/db';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { isUniqueViolation, requireDb } from '../lib/db.js';
import { emailSchema, newPasswordSchema } from '../lib/schemas.js';
import { parseWithSchema } from '../lib/validation.js';
import { writeAudit } from '../services/audit.js';
import { hashPassword } from '../services/passwords.js';
import { toPublicUser } from '../services/users.js';
import { ensureCsrfToken } from '../plugins/csrf.js';
import type { AppDeps } from '../types.js';

/**
 * Ключ advisory-блокировки первичной настройки. Все запросы /setup
 * сериализуются в PostgreSQL, поэтому два одновременных запроса не могут
 * создать двух владельцев (дополнительно есть singleton-индекс в БД).
 */
const SETUP_ADVISORY_LOCK_KEY = 7_201_120_260;

const setupBodySchema = z.object({
  companyName: z
    .string()
    .trim()
    .min(1, 'Укажите название компании')
    .max(200, 'Название компании слишком длинное'),
  inn: z
    .string()
    .trim()
    .regex(/^\d{10}(\d{12})?$/, 'ИНН должен состоять из 10 или 12 цифр')
    .optional(),
  userName: z.string().trim().min(1, 'Укажите имя сотрудника').max(200, 'Имя слишком длинное'),
  email: emailSchema,
  password: newPasswordSchema,
});

interface CreateCompanyInput {
  readonly companyName: string;
  readonly inn: string | undefined;
  readonly userName: string;
  readonly email: string;
  readonly passwordHash: string;
}

/**
 * Атомарно создаёт компанию и владельца. Конфликт → 409, без частичных данных.
 * unique violation по singleton-индексу — страховка на случай обхода блокировки.
 */
async function createCompanyWithOwner(
  db: Database,
  input: CreateCompanyInput,
): Promise<{ company: Company; owner: User }> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${SETUP_ADVISORY_LOCK_KEY})`);

      const existing = await tx.select({ id: companies.id }).from(companies).limit(1);

      if (existing.length > 0) {
        throw new ConflictError('Первичная настройка уже выполнена: компания создана');
      }

      const companyRows = await tx
        .insert(companies)
        .values({ name: input.companyName, inn: input.inn ?? null })
        .returning();
      const company = companyRows[0];

      if (company === undefined) {
        throw new AppError('INTERNAL_ERROR', 'Не удалось создать компанию', 500);
      }

      const ownerRows = await tx
        .insert(users)
        .values({
          companyId: company.id,
          email: input.email,
          name: input.userName,
          role: 'owner',
          status: 'active',
          passwordHash: input.passwordHash,
        })
        .returning();
      const owner = ownerRows[0];

      if (owner === undefined) {
        throw new AppError('INTERNAL_ERROR', 'Не удалось создать владельца', 500);
      }

      return { company, owner };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError('Первичная настройка уже выполнена: компания создана');
    }

    throw error;
  }
}

export async function setupRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/setup/status', async (request, reply) => {
    const db = requireDb(deps);
    const rows = await db.select({ count: sql<number>`count(*)::int` }).from(companies);
    const companyExists = (rows[0]?.count ?? 0) > 0;

    ensureCsrfToken(deps.env, request, reply);

    return reply.send({ companyExists });
  });

  app.post('/setup', async (request, reply) => {
    const db = requireDb(deps);
    const input = parseWithSchema(setupBodySchema, request.body);

    // Быстрая проверка до дорогого Argon2: повторный setup → 409 сразу.
    const existing = await db.select({ id: companies.id }).from(companies).limit(1);

    if (existing.length > 0) {
      throw new ConflictError('Первичная настройка уже выполнена: компания создана');
    }

    const passwordHash = await hashPassword(input.password);
    const { company, owner } = await createCompanyWithOwner(db, {
      companyName: input.companyName,
      inn: input.inn,
      userName: input.userName,
      email: input.email,
      passwordHash,
    });

    await writeAudit(db, {
      companyId: company.id,
      actorUserId: owner.id,
      action: 'setup.company_created',
      entity: 'company',
      entityId: company.id,
      metadata: { companyName: company.name },
    });

    return reply.code(201).send({ user: toPublicUser(owner) });
  });
}
