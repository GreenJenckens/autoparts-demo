import { sql } from 'drizzle-orm';
import { check, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

/** Правовые формы компании (контракт среза 5, §2.1). */
export const LEGAL_FORMS = ['ooo', 'ip'] as const;

export type LegalForm = (typeof LEGAL_FORMS)[number];

/**
 * Компания (в срезе 1 — ровно одна на установку).
 *
 * Реквизиты ООО/ИП добавлены миграцией 0005. Черновик разрешён: незаполненные
 * поля — `null`; формат каждого заполненного проверяется и в API (PATCH /company),
 * и CHECK-ограничениями ниже. Согласованность полей с `legal_form` (ИНН/КПП/ОГРН)
 * проверяется в API на PATCH, чтобы не блокировать первичную настройку.
 */
export const companies = pgTable(
  'companies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    /** 'ooo' | 'ip'; по умолчанию ООО. */
    legalForm: text('legal_form').notNull().default('ooo'),
    /** Полное наименование, ≤ 300. */
    fullName: text('full_name'),
    inn: text('inn'),
    kpp: text('kpp'),
    ogrn: text('ogrn'),
    ogrnip: text('ogrnip'),
    legalAddress: text('legal_address'),
    actualAddress: text('actual_address'),
    phone: text('phone'),
    email: text('email'),
    website: text('website'),
    bankName: text('bank_name'),
    bankBik: text('bank_bik'),
    bankAccount: text('bank_account'),
    bankCorrAccount: text('bank_corr_account'),
    signatoryName: text('signatory_name'),
    signatoryTitle: text('signatory_title'),
    /** IANA-таймзона компании, по умолчанию Etc/GMT-6. */
    timezone: text('timezone').notNull().default('Etc/GMT-6'),
    /** Версия записи для оптимистичной блокировки (PATCH /company). */
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Защита от повторного захвата: в срезе 1 допустима ровно одна компания.
    // Гонка /setup дополнительно сериализуется advisory lock в приложении.
    uniqueIndex('companies_singleton_uq').on(sql`(true)`),
    check('companies_name_not_empty_check', sql`length(btrim(${table.name})) > 0`),
    check('companies_legal_form_check', sql`${table.legalForm} in ('ooo', 'ip')`),
    check('companies_version_check', sql`${table.version} >= 1`),
    check(
      'companies_inn_format_check',
      sql`${table.inn} is null or ${table.inn} ~ '^(\\d{10}|\\d{12})$'`,
    ),
    check('companies_kpp_format_check', sql`${table.kpp} is null or ${table.kpp} ~ '^\\d{9}$'`),
    check(
      'companies_ogrn_format_check',
      sql`${table.ogrn} is null or ${table.ogrn} ~ '^\\d{13}$'`,
    ),
    check(
      'companies_ogrnip_format_check',
      sql`${table.ogrnip} is null or ${table.ogrnip} ~ '^\\d{15}$'`,
    ),
    check(
      'companies_bank_bik_format_check',
      sql`${table.bankBik} is null or ${table.bankBik} ~ '^\\d{9}$'`,
    ),
    check(
      'companies_bank_account_format_check',
      sql`${table.bankAccount} is null or ${table.bankAccount} ~ '^\\d{20}$'`,
    ),
    check(
      'companies_bank_corr_account_format_check',
      sql`${table.bankCorrAccount} is null or ${table.bankCorrAccount} ~ '^\\d{20}$'`,
    ),
    check(
      'companies_email_normalized_check',
      sql`${table.email} is null or ${table.email} = lower(btrim(${table.email}))`,
    ),
    check(
      'companies_timezone_not_empty_check',
      sql`length(btrim(${table.timezone})) > 0`,
    ),
  ],
);

export type Company = typeof companies.$inferSelect;
export type NewCompany = typeof companies.$inferInsert;
