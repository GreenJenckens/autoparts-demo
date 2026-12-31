import { readFileSync } from 'node:fs';

import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import {
  DOCUMENT_FORMATS,
  DOCUMENT_STATUSES,
  ENTITY_TEMPLATE_CODES,
  IMPLEMENTED_TEMPLATE_CODES,
  TEMPLATE_STATUSES,
  type TemplateCatalogEntry,
} from './schema/documents-constants.js';
import { printDocuments, printTemplates } from './schema/documents.js';

const catalog = JSON.parse(
  readFileSync(new URL('./seed-data/print-forms.json', import.meta.url), 'utf8'),
) as TemplateCatalogEntry[];

function configOf(table: PgTable) {
  return getTableConfig(table);
}

function columnOf(table: PgTable, name: string): PgColumn {
  const column = configOf(table).columns.find((candidate) => candidate.name === name);

  if (column === undefined) {
    throw new Error(`Колонка ${name} не найдена в ${configOf(table).name}`);
  }

  return column;
}

describe('каталог 56 печатных форм (seed-data/print-forms.json)', () => {
  it('содержит ровно 56 форм с кодами 00–55', () => {
    expect(catalog).toHaveLength(56);
    expect(new Set(catalog.map((template) => template.code)).size).toBe(56);
    expect(catalog.map((template) => template.code)).toEqual(
      Array.from({ length: 56 }, (_value, index) => String(index).padStart(2, '0')),
    );

    for (const template of catalog) {
      expect(template.name.length).toBeGreaterThan(0);
      expect(template.base.length).toBeGreaterThan(0);
      expect(template.formats.length).toBeGreaterThan(0);
      expect((TEMPLATE_STATUSES as readonly string[]).includes(template.status)).toBe(true);
      for (const format of template.formats) {
        expect((DOCUMENT_FORMATS as readonly string[]).includes(format)).toBe(true);
      }
    }
  });

  it('реализованные формы: 02/05/06/07/15/21/55; табличные имеют XLSX', () => {
    const implemented = catalog
      .filter((template) => template.status === 'implemented')
      .map((template) => template.code);
    expect(implemented).toEqual([...IMPLEMENTED_TEMPLATE_CODES]);

    for (const code of IMPLEMENTED_TEMPLATE_CODES) {
      expect(catalog.find((entry) => entry.code === code)?.formats).toEqual(
        expect.arrayContaining(['pdf', 'docx']),
      );
    }

    for (const code of ['02', '05', '06']) {
      expect(catalog.find((entry) => entry.code === code)?.formats).toEqual(
        expect.arrayContaining(['xlsx']),
      );
    }

    expect(ENTITY_TEMPLATE_CODES).toEqual({
      order: ['02', '05'],
      receipt: ['21'],
      issue: ['06', '07'],
      refund: ['15'],
      report_sales: ['55'],
    });
    expect(DOCUMENT_STATUSES).toEqual(['ready', 'failed']);
  });
});

describe('схема документов (миграция 0004)', () => {
  it('содержит две таблицы контракта', () => {
    expect([printTemplates, printDocuments].map((table) => configOf(table).name)).toEqual([
      'print_templates',
      'print_documents',
    ]);
  });

  it('print_templates: unique(code), CHECK статуса, formats text[]', () => {
    const unique = configOf(printTemplates).indexes.find(
      (index) => index.config.name === 'print_templates_code_uq',
    );
    expect(unique?.config.unique).toBe(true);
    expect(columnOf(printTemplates, 'formats').columnType).toBe('PgArray');
    expect(configOf(printTemplates).checks.map((check) => check.name)).toEqual(
      expect.arrayContaining(['print_templates_status_check', 'print_templates_code_check']),
    );
    expect(columnOf(printTemplates, 'version').default).toBe(1);
    expect(columnOf(printTemplates, 'active').default).toBe(true);
  });

  it('print_documents: identity number, snapshot jsonb, ready/failed инварианты файла', () => {
    const number = columnOf(printDocuments, 'number') as unknown as {
      generatedIdentity?: { type?: string };
    };
    expect(number.generatedIdentity?.type).toBe('always');
    expect(columnOf(printDocuments, 'snapshot').columnType).toBe('PgJsonb');
    expect(columnOf(printDocuments, 'entity_id').notNull).toBe(false);
    expect(columnOf(printDocuments, 'file_path').notNull).toBe(false);

    const checks = configOf(printDocuments).checks.map((check) => check.name);
    expect(checks).toEqual(
      expect.arrayContaining([
        'print_documents_entity_type_check',
        'print_documents_format_check',
        'print_documents_status_check',
        'print_documents_ready_files_check',
        'print_documents_failed_error_check',
      ]),
    );

    const indexes = configOf(printDocuments).indexes.map((index) => index.config.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        'print_documents_company_created_idx',
        'print_documents_company_entity_idx',
      ]),
    );
  });
});
