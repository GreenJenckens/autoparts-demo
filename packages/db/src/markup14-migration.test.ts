import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const DRIZZLE_DIR = fileURLToPath(new URL('../drizzle', import.meta.url));

interface JournalEntry {
  readonly idx: number;
  readonly version: string;
  readonly when: number;
  readonly tag: string;
  readonly breakpoints: boolean;
}

function readJournal(): { readonly entries: JournalEntry[] } {
  return JSON.parse(readFileSync(resolve(DRIZZLE_DIR, 'meta/_journal.json'), 'utf8')) as {
    readonly entries: JournalEntry[];
  };
}

describe('миграция 0041_markup14_profiles', () => {
  it('зарегистрирована последней в Drizzle journal с breakpoints и файлом SQL', () => {
    const { entries } = readJournal();
    const last = entries.at(-1);
    const previous = entries.at(-2);

    expect(last).toMatchObject({
      idx: 41,
      tag: '0041_markup14_profiles',
      breakpoints: true,
    });
    expect(previous?.idx).toBe(40);
    expect(last?.when).toBeGreaterThan(previous?.when ?? 0);

    const sql = readFileSync(resolve(DRIZZLE_DIR, `${last?.tag ?? ''}.sql`), 'utf8');
    const statements = sql.split('--> statement-breakpoint').map((part) => part.trim());
    expect(statements).toHaveLength(2);
    expect(statements.every((part) => part.length > 0)).toBe(true);
  });

  it('меняет только активные профили с отличными от 1400/0/none параметрами и синхронизирует Avito pin', () => {
    const sql = readFileSync(resolve(DRIZZLE_DIR, '0041_markup14_profiles.sql'), 'utf8');

    // Профили: фильтр active = true и отличие хотя бы одного параметра от целевого.
    expect(sql).toContain('"active" = true');
    expect(sql).toContain('"markup_bp" IS DISTINCT FROM 1400');
    expect(sql).toContain('"fixed_kopecks" IS DISTINCT FROM 0');
    expect(sql).toContain('"rounding" IS DISTINCT FROM \'none\'');
    // История/аудит и Avito — с системным actor_user_id = NULL.
    expect(sql).toContain('INSERT INTO "price_profile_history"');
    expect(sql).toContain('INSERT INTO "audit_log"');
    expect(sql).toContain("'catalog.profile_updated'");
    expect(sql).toContain("'avito.profile_updated'");
    expect(sql).toContain('jsonb_set(');
    expect(sql).toContain("'{priceProfileVersion}'");
    expect(sql).toContain('"version" = p."version" + 1');
    expect(sql).toContain('"version" = a."version" + 1');
    // Исторические поиски/офферы/заказы/корзина не переписываются.
    for (const table of ['quote_searches', 'quote_offers', 'order_items', 'orders', 'cart_items']) {
      expect(sql).not.toContain(`"${table}"`);
    }
  });
});
