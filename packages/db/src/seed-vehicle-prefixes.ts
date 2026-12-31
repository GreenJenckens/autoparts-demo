import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { vehicleFramePrefixes } from './schema/index.js';
import { VEHICLE_FRAME_PREFIXES } from './seed-data/vehicle-frame-prefixes.js';
import { createDb } from './client.js';

const ROOT_ENV_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env');

function loadRootEnv(): void {
  try {
    process.loadEnvFile(ROOT_ENV_FILE);
  } catch {
    // В production DATABASE_URL приходит из окружения systemd.
  }
}

async function main(): Promise<void> {
  loadRootEnv();
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl === undefined || databaseUrl.length === 0) {
    throw new Error('DATABASE_URL не задан');
  }

  const seen = new Set<string>();
  const rows = VEHICLE_FRAME_PREFIXES.map((row) => {
    const key = `${row.prefix}|${row.make}|${row.model}|${row.generation ?? ''}`;
    if (seen.has(key)) throw new Error(`Дубль в справочнике: ${key}`);
    seen.add(key);
    return {
      prefix: row.prefix,
      make: row.make,
      model: row.model,
      generation: row.generation ?? '',
      bodyType: row.bodyType ?? null,
      yearsFrom: row.yearsFrom ?? null,
      yearsTo: row.yearsTo ?? null,
      engine: row.engine ?? null,
      drive: row.drive ?? null,
      transmission: row.transmission ?? null,
      fapiModelName: row.fapiModelName ?? null,
      fapiGenerationCode: row.fapiGenerationCode ?? null,
      confidence: row.confidence ?? 'probable',
      sourceUrl: row.sourceUrl ?? null,
      notes: row.notes ?? null,
      enabled: true,
    };
  });

  const db = createDb(databaseUrl, { max: 1 });
  try {
    const chunkSize = 100;
    for (let offset = 0; offset < rows.length; offset += chunkSize) {
      const chunk = rows.slice(offset, offset + chunkSize);
      await db
        .insert(vehicleFramePrefixes)
        .values(chunk)
        .onConflictDoUpdate({
          target: [
            vehicleFramePrefixes.prefix,
            vehicleFramePrefixes.make,
            vehicleFramePrefixes.model,
            vehicleFramePrefixes.generation,
          ],
          set: {
            bodyType: sqlExcluded('body_type'),
            yearsFrom: sqlExcluded('years_from'),
            yearsTo: sqlExcluded('years_to'),
            engine: sqlExcluded('engine'),
            drive: sqlExcluded('drive'),
            transmission: sqlExcluded('transmission'),
            fapiModelName: sqlExcluded('fapi_model_name'),
            fapiGenerationCode: sqlExcluded('fapi_generation_code'),
            confidence: sqlExcluded('confidence'),
            sourceUrl: sqlExcluded('source_url'),
            notes: sqlExcluded('notes'),
            enabled: sqlExcluded('enabled'),
            updatedAt: new Date(),
          },
        });
    }
    console.log(`Справочник кодов кузова загружен: ${rows.length} вариантов.`);
  } finally {
    await db.$client.end();
  }
}

import { sql } from 'drizzle-orm';

/** `excluded.column` в ON CONFLICT DO UPDATE. */
function sqlExcluded(column: string) {
  return sql.raw(`excluded.${column}`);
}

await main().catch((error: unknown) => {
  console.error('Не удалось загрузить справочник кузовов:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
