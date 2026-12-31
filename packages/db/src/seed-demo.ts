import { assertSafeDemoDatabase } from "./demo-safety.js";
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { hash, type Options } from '@node-rs/argon2';
import { and, eq, sql } from 'drizzle-orm';

import { createDb, type Database } from './client.js';
import {
  companies,
  financialCategories,
  priceProfiles,
  printTemplates,
  users,
} from './schema/index.js';

/**
 * DEV-ONLY seed для локальной приёмки и e2e (Playwright).
 * Только синтетические данные. Не импортируется из пакета (нет в index.ts),
 * при NODE_ENV=production отказывается работать. Пароль не логируется.
 */

const ROOT_ENV_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env');
const PRINT_FORMS_PATH = resolve(dirname(fileURLToPath(import.meta.url)), 'seed-data/print-forms.json');
const SEED_COMPANY_NAME = "AutoParts Demo (fictional)";

const SEED_USERS = [
  { email: "demo-user-1@example.test", name: "Demo User 1", role: "owner" },
  { email: "demo-user-2@example.test", name: "Demo User 2", role: "manager" },
  { email: "demo-user-3@example.test", name: "Demo User 3", role: "accountant" },
] as const;

/** Argon2id с теми же параметрами, что и в API (OWASP: 19 MiB, t=2, p=1). */
const ARGON2_OPTIONS: Options = {
  algorithm: 2 as Options['algorithm'],
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

export interface SeedResult {
  readonly companyId: string;
  readonly companyCreated: boolean;
  readonly createdEmails: readonly string[];
  readonly existingEmails: readonly string[];
  readonly defaultProfileCreated: boolean;
  readonly categoriesCreated: number;
  readonly templatesCreated: number;
}

interface PrintFormRecord {
  readonly code: string;
  readonly name: string;
  readonly base: string;
  readonly formats: readonly string[];
  readonly status: string;
}

/** Каталог 56 форм из packages/db/src/seed-data/print-forms.json (источник — docs/reference). */
function loadPrintForms(): readonly PrintFormRecord[] {
  const raw = readFileSync(PRINT_FORMS_PATH, 'utf8');
  const parsed: unknown = JSON.parse(raw);

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('seed-data/print-forms.json пуст или имеет неверный формат');
  }

  return parsed as PrintFormRecord[];
}

function loadRootEnv(): void {
  try {
    process.loadEnvFile(ROOT_ENV_PATH);
  } catch {
    // `.env` может отсутствовать — тогда переменные берутся из окружения.
  }
}

/** Идемпотентно: компания (если её нет) + три синтетических сотрудника. */
export async function seedPrintTemplates(db: Database): Promise<number> {
  const printForms = loadPrintForms();
  let templatesCreated = 0;

  for (const form of printForms) {
    const existingTemplate = await db
      .select({ id: printTemplates.id })
      .from(printTemplates)
      .where(eq(printTemplates.code, form.code))
      .limit(1);

    if (existingTemplate.length === 0) {
      await db.insert(printTemplates).values({
        code: form.code,
        name: form.name,
        base: form.base,
        formats: [...form.formats],
        status: form.status,
      });
      templatesCreated += 1;
    }
  }
  return templatesCreated;
}

export async function seedDemo(db: Database, password: string): Promise<SeedResult> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('seed-demo запрещён при NODE_ENV=production: это dev-only синтетические данные');
  }

  const passwordHash = await hash(password, ARGON2_OPTIONS);

  let company = (await db.select().from(companies).limit(1))[0];
  let companyCreated = false;

  if (company === undefined) {
    try {
      const rows = await db.insert(companies).values({ name: SEED_COMPANY_NAME }).returning();
      company = rows[0];
      companyCreated = company !== undefined;
    } catch (error) {
      // Параллельный setup мог создать компанию первым — берём существующую.
      const existing = (await db.select().from(companies).limit(1))[0];

      if (existing === undefined) {
        throw error;
      }

      company = existing;
    }
  }

  if (company === undefined) {
    throw new Error('Не удалось создать демо-компанию');
  }

  const createdEmails: string[] = [];
  const existingEmails: string[] = [];

  for (const seedUser of SEED_USERS) {
    const found = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(sql`lower(${users.email})`, seedUser.email))
      .limit(1);

    if (found.length > 0) {
      existingEmails.push(seedUser.email);
      continue;
    }

    await db.insert(users).values({
      companyId: company.id,
      email: seedUser.email,
      name: seedUser.name,
      role: seedUser.role,
      status: 'active',
      passwordHash,
    });

    createdEmails.push(seedUser.email);
  }

  // Ценовой профиль по умолчанию: идемпотентно, если его ещё нет
  // (значения совпадают с DEFAULT_PROFILE в apps/api/services/catalog-settings).
  const existingProfile = await db
    .select({ id: priceProfiles.id })
    .from(priceProfiles)
    .where(and(eq(priceProfiles.companyId, company.id), eq(priceProfiles.isDefault, true)))
    .limit(1);

  let defaultProfileCreated = false;

  if (existingProfile.length === 0) {
    await db.insert(priceProfiles).values({
      companyId: company.id,
      name: 'Базовая',
      markupBp: 1_400,
      fixedKopecks: 0,
      rounding: 'none',
      isDefault: true,
    });
    defaultProfileCreated = true;
  }

  // Базовые категории журнала (идемпотентно): Продажи/Закупки/Прочее.
  const seedCategories = [
    { kind: 'income', name: 'Продажи' },
    { kind: 'expense', name: 'Закупки' },
    { kind: 'expense', name: 'Прочее' },
  ] as const;

  let categoriesCreated = 0;

  for (const category of seedCategories) {
    const existingCategory = await db
      .select({ id: financialCategories.id })
      .from(financialCategories)
      .where(
        and(
          eq(financialCategories.companyId, company.id),
          eq(financialCategories.kind, category.kind),
          sql`lower(${financialCategories.name}) = lower(${category.name})`,
        ),
      )
      .limit(1);

    if (existingCategory.length === 0) {
      await db.insert(financialCategories).values({
        companyId: company.id,
        kind: category.kind,
        name: category.name,
      });
      categoriesCreated += 1;
    }
  }

  // Каталог 56 печатных форм: идемпотентно по unique(code).
  const templatesCreated = await seedPrintTemplates(db);

  return {
    companyId: company.id,
    companyCreated,
    createdEmails,
    existingEmails,
    defaultProfileCreated,
    categoriesCreated,
    templatesCreated,
  };
}

async function main(): Promise<void> {
  loadRootEnv();

  if (process.env.NODE_ENV === 'production') {
    console.error('seed-demo запрещён при NODE_ENV=production');
    process.exitCode = 1;
    return;
  }

  const databaseUrl = process.env.DATABASE_URL;

  if (databaseUrl === undefined || databaseUrl.trim().length === 0) {
    console.error('DATABASE_URL не задан. Создайте .env из .env.example.');
    process.exitCode = 1;
    return;
  }

  const password = process.env.SEED_PASSWORD;
  if (password === undefined || password.length < 12) {
    throw new Error("Set SEED_PASSWORD (at least 12 characters) locally before running demo seed.");
  }
  assertSafeDemoDatabase(databaseUrl);
  const db = createDb(databaseUrl, { max: 1 });

  try {
    const result = await seedDemo(db, password);

    console.log(`Компания: ${result.companyCreated ? 'создана демо-компания' : 'уже существует'} (${result.companyId})`);

    if (result.createdEmails.length > 0) {
      console.log(`Созданы сотрудники: ${result.createdEmails.join(', ')}`);
    }

    if (result.existingEmails.length > 0) {
      console.log(`Уже существовали (не изменены): ${result.existingEmails.join(', ')}`);
    }

    console.log(
      `Ценовой профиль по умолчанию: ${result.defaultProfileCreated ? 'создан «Базовая» (1400 bp, none)' : 'уже существует'}`,
    );

    console.log(
      `Категории финансов: ${result.categoriesCreated > 0 ? `создано ${result.categoriesCreated} (Продажи/Закупки/Прочее)` : 'уже существуют'}`,
    );

    console.log(
      `Печатные формы: ${result.templatesCreated > 0 ? `создано ${result.templatesCreated} из 56` : 'все 56 уже существуют'}`,
    );

    console.log('Роли: owner@autoparts-demo.invalid — owner, manager@autoparts-demo.invalid — manager, accountant@autoparts-demo.invalid — accountant');

  } finally {
    await db.$client.end();
  }
}

const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  await main().catch((error: unknown) => {
    console.error('Seed не выполнен:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
