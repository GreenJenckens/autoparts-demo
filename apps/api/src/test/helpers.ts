import { seedPrintTemplates } from "@autopartsdemo/db";
import { assertSafeDemoDatabase } from "@autopartsdemo/db";
import { asc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';

import { loadEnv, type Env } from '@autopartsdemo/config';
import type { Role } from '@autopartsdemo/core';
import {
  auditLog,
  companies,
  createDb,
  runMigrations,
  users,
  type Company,
  type Database,
  type User,
} from '@autopartsdemo/db';

import { buildApp } from '../app.js';
import { CSRF_COOKIE_NAME } from '../lib/cookies.js';
import { hashPassword } from '../services/passwords.js';
import { issueInviteToken } from '../services/tokens.js';
import type { AppDeps } from '../types.js';

/**
 * Тесты API работают на локальном PostgreSQL из docker-compose.
 * Перед каждым тестом таблицы очищаются (только синтетические данные).
 */
export const TEST_DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://127.0.0.1:55492/autoparts_demo_test";
assertSafeDemoDatabase(TEST_DATABASE_URL, { AUTOPARTS_DEMO_DB_PORT: process.env.AUTOPARTS_DEMO_DB_PORT });
if (new URL(TEST_DATABASE_URL).pathname !== "/autoparts_demo_test") throw new Error("Tests require the dedicated demo_test database.");

export const TEST_ENV: Env = loadEnv({
  NODE_ENV: 'test',
  API_HOST: '127.0.0.1',
  API_PORT: '3001',
  DATABASE_URL: TEST_DATABASE_URL,
  SESSION_COOKIE_NAME: 'autopartsdemo_session',
  CRM_ORIGIN: 'http://127.0.0.1:5173',
  SITE_ORIGIN: 'http://127.0.0.1:5174',
  LOG_LEVEL: 'silent',
});

export const CSRF_HEADER = 'x-csrf-token';

export const OWNER_EMAIL = 'owner@example.test';
export const OWNER_PASSWORD = 'OwnerPassword!123';

export const SETUP_PAYLOAD = {
  companyName: 'ООО AutoParts Demo (тест)',
  userName: 'Тестовый Владелец',
  email: OWNER_EMAIL,
  password: OWNER_PASSWORD,
} as const;

export interface PublicUserBody {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: 'active' | 'invited' | 'deactivated';
  createdAt: string;
  inviteExpiresAt?: string | null;
}

export interface PublicCompanyBody {
  id: string;
  name: string;
  inn: string | null;
  createdAt: string;
}

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    requestId: string;
  };
}

export interface LoggedIn {
  readonly response: LightMyRequestResponse;
  readonly user: PublicUserBody;
  readonly cookies: Record<string, string>;
  readonly sessionToken: string;
  readonly csrfToken: string;
}

export function cookiesOf(response: LightMyRequestResponse): Record<string, string> {
  const cookies: Record<string, string> = {};

  for (const cookie of response.cookies) {
    cookies[cookie.name] = cookie.value;
  }

  return cookies;
}

/** Заголовок double-submit CSRF для небезопасных методов. */
export function csrfHeaders(cookies: Record<string, string>): Record<string, string> {
  return { [CSRF_HEADER]: cookies[CSRF_COOKIE_NAME] ?? '' };
}

/** Полный набор cookie+CSRF для запроса, меняющего состояние. */
export function requestSecurity(cookies: Record<string, string>): {
  cookies: Record<string, string>;
  headers: Record<string, string>;
} {
  return { cookies, headers: csrfHeaders(cookies) };
}

/** Очистка таблиц + один общий пул БД на тестовый файл. */
export function useTestDatabase(): { readonly db: Database } {
  let db: Database;

  beforeAll(async () => {
    await runMigrations(TEST_DATABASE_URL);
    db = createDb(TEST_DATABASE_URL, { max: 5 });
    await seedPrintTemplates(db);
  });

  beforeEach(async () => {
    await db.execute(
      // TRUNCATE ... CASCADE чистит и таблицы, ссылающиеся на users/companies.
      sql`truncate table audit_log, sessions, users, companies, job_queue, worker_heartbeats,
        supplier_connections, supplier_routes, price_profiles, price_profile_history,
        quote_searches, quote_sources, quote_offers, fapi_cache, fapi_credit_ledger,
        carts, cart_items, clients, orders, order_items, order_status_history,
        supplier_orders, supplier_order_items, receipts, receipt_items, lots,
        reservations, stock_movements, issues, issue_items, returns, return_items,
        payments, refunds, terminal_pairings, terminal_agents, terminal_commands, terminal_settings, fiscal_receipts, fiscal_settings,
        financial_entries, financial_categories, integration_secrets
        restart identity cascade`,
    );
  });

  afterAll(async () => {
    await db.$client.end();
  });

  return {
    get db(): Database {
      return db;
    },
  };
}

/** Собирает приложение для теста с возможностью подменить интеграции. */
export async function createTestApp(
  db: Database,
  overrides: Partial<AppDeps> = {},
): Promise<FastifyInstance> {
  return buildApp({ env: TEST_ENV, db, logger: false, ...overrides });
}

/** Свежее приложение на каждый тест (без реального порта). */
export function useTestApp(overrides: Partial<AppDeps> = {}): {
  readonly app: FastifyInstance;
  readonly db: Database;
} {
  const database = useTestDatabase();
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await createTestApp(database.db, overrides);
  });

  afterEach(async () => {
    await app.close();
  });

  return {
    get app(): FastifyInstance {
      return app;
    },
    get db(): Database {
      return database.db;
    },
  };
}

export async function setupCompany(app: FastifyInstance): Promise<PublicUserBody> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/setup',
    payload: SETUP_PAYLOAD,
  });

  if (response.statusCode !== 201) {
    throw new Error(`setup не удался: ${response.statusCode} ${response.body}`);
  }

  const body = response.json() as { user: PublicUserBody };

  return body.user;
}

export async function login(
  app: FastifyInstance,
  email: string = OWNER_EMAIL,
  password: string = OWNER_PASSWORD,
): Promise<LoggedIn> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password },
  });

  if (response.statusCode !== 200) {
    throw new Error(`login не удался: ${response.statusCode} ${response.body}`);
  }

  const body = response.json() as { user: PublicUserBody };
  const cookies = cookiesOf(response);
  const sessionToken = cookies[TEST_ENV.SESSION_COOKIE_NAME] ?? '';
  const csrfToken = cookies[CSRF_COOKIE_NAME] ?? '';

  return { response, user: body.user, cookies, sessionToken, csrfToken };
}

export async function getCompany(db: Database): Promise<Company> {
  const rows = await db.select().from(companies).limit(1);
  const company = rows[0];

  if (company === undefined) {
    throw new Error('В тестовой БД нет компании — сначала вызовите setupCompany');
  }

  return company;
}

export interface CreateStaffInput {
  readonly email: string;
  readonly role: Role;
  readonly password: string;
  readonly name?: string;
  readonly status?: 'active' | 'invited' | 'deactivated';
}

/** Создаёт сотрудника напрямую в БД (Argon2id-хэш как в API). */
export async function createStaffUser(
  db: Database,
  companyId: string,
  input: CreateStaffInput,
): Promise<User> {
  const status = input.status ?? 'active';
  const passwordHash = status === 'invited' ? null : await hashPassword(input.password);
  // Инвариант БД: status='invited' требует приглашение с хэшем токена и сроком.
  const invite = status === 'invited' ? issueInviteToken() : undefined;

  const rows = await db
    .insert(users)
    .values({
      companyId,
      email: input.email.trim().toLowerCase(),
      name: input.name ?? input.email,
      role: input.role,
      status,
      passwordHash,
      inviteTokenHash: invite?.hash ?? null,
      inviteExpiresAt: invite?.expiresAt ?? null,
    })
    .returning();

  const user = rows[0];

  if (user === undefined) {
    throw new Error('Не удалось создать тестового сотрудника');
  }

  return user;
}

export async function findUserByEmailInDb(db: Database, email: string): Promise<User | undefined> {
  const rows = await db.select().from(users).where(eq(users.email, email.trim().toLowerCase())).limit(1);

  return rows[0];
}

export async function auditActions(db: Database): Promise<string[]> {
  const rows = await db.select({ action: auditLog.action }).from(auditLog).orderBy(asc(auditLog.createdAt));

  return rows.map((row) => row.action);
}
