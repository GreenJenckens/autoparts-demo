/**
 * Замер памяти/времени на синтетическом XLSX (~100k строк × 10 колонок).
 * Запуск: pnpm --filter @autopartsdemo/api exec tsx src/services/price-import/bench-large-xlsx.ts
 * Генерация использует потоковый ExcelJS WorkbookWriter; разбор — streamPriceFile.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import ExcelJS from 'exceljs';

import { MAX_PREVIEW_ROWS } from './limits.js';
import { createPriceMappingCursor, type PriceMapping } from './mapping.js';
import { streamPriceFile } from './parsers.js';

export interface LargeXlsxBenchmark {
  readonly rows: number;
  readonly fileBytes: number;
  readonly previewScannedRows: number;
  readonly previewMs: number;
  readonly importRows: number;
  readonly importMs: number;
  readonly baselineRssMb: number;
  readonly previewPeakRssMb: number;
  readonly importPeakRssMb: number;
  readonly peakRssMb: number;
}

const TEN_COLUMNS_HEADER = [
  'Артикул',
  'Бренд',
  'Наименование',
  'Цена',
  'Срок',
  'Остаток',
  'Кол7',
  'Кол8',
  'Кол9',
  'Кол10',
];

function syntheticRow(index: number): (string | number)[] {
  return [
    `ART-${index}`,
    'BOSCH',
    `Фильтр синтетический ${index}`,
    `${(100 + (index % 9000))}.${String(index % 100).padStart(2, '0')}`,
    String(index % 10),
    String(index % 50),
    `x${index}`,
    `y${index}`,
    `z${index}`,
    `w${index}`,
  ];
}

async function generateSyntheticXlsx(rows: number): Promise<{ path: string; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'pulse-price-bench-'));
  const path = join(dir, 'synthetic-100k.xlsx');
  const writer = new ExcelJS.stream.xlsx.WorkbookWriter({
    filename: path,
    useSharedStrings: false,
    useStyles: false,
  });
  const sheet = writer.addWorksheet('Прайс');
  sheet.addRow(TEN_COLUMNS_HEADER).commit();
  for (let index = 1; index <= rows; index += 1) {
    sheet.addRow(syntheticRow(index)).commit();
    if (index % 20_000 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  await writer.commit();

  return { path, dir };
}

const MAPPING: PriceMapping = {
  format: 'xlsx',
  headerRow: 1,
  article: { name: 'Артикул' },
  brand: { name: 'Бренд' },
  price: { name: 'Цена' },
  deliveryDays: { name: 'Срок' },
  quantity: { name: 'Остаток' },
};

function rssMb(): number {
  return Math.round((process.resourceUsage().maxRSS / 1024) * 10) / 10;
}

/** Генерирует файл и дважды прогоняет parser: bounded preview и полный поток. */
export async function benchmarkLargeXlsx(rows = 99_999): Promise<LargeXlsxBenchmark> {
  const generated = await generateSyntheticXlsx(rows);

  try {
    const bytes = readFileSync(generated.path);
    const baselineRssMb = rssMb();
    const previewCursor = createPriceMappingCursor(MAPPING);
    const previewStarted = Date.now();
    const previewInfo = await streamPriceFile(bytes, 'synthetic-100k.xlsx', { format: 'xlsx' }, async (row, rowIndex) => {
      previewCursor.consume(row, rowIndex);
      return previewCursor.totalDataRows >= MAX_PREVIEW_ROWS ? false : undefined;
    });
    previewCursor.finish();
    const previewMs = Date.now() - previewStarted;
    const previewPeakRssMb = rssMb();

    const importCursor = createPriceMappingCursor(MAPPING);
    const importStarted = Date.now();
    await streamPriceFile(bytes, 'synthetic-100k.xlsx', { format: 'xlsx' }, async (row, rowIndex) => {
      importCursor.consume(row, rowIndex);
      return undefined;
    });
    importCursor.finish();
    const importMs = Date.now() - importStarted;
    const importPeakRssMb = rssMb();

    return {
      rows,
      fileBytes: bytes.length,
      previewScannedRows: previewInfo.scannedRows,
      previewMs,
      importRows: importCursor.totalDataRows,
      importMs,
      baselineRssMb,
      previewPeakRssMb,
      importPeakRssMb,
      peakRssMb: Math.max(baselineRssMb, previewPeakRssMb, importPeakRssMb),
    };
  } finally {
    rmSync(generated.dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const result = await benchmarkLargeXlsx();
  console.log(JSON.stringify(result));
  if (result.peakRssMb >= 800) {
    console.error(`FAIL: peak RSS ${result.peakRssMb} MiB >= 800 MiB`);
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
