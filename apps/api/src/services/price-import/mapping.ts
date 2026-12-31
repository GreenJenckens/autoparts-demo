import {
  MAX_PREVIEW_ERRORS,
  PriceFileError,
  failPriceFile,
  type PriceDelimiter,
  type PriceEncoding,
  type PriceFormat,
} from './limits.js';

export interface PriceColumnRef {
  readonly index?: number;
  readonly name?: string;
}

/** Правила разбора и маппинга колонок источника прайса. */
export interface PriceMapping {
  readonly format?: PriceFormat;
  readonly encoding?: PriceEncoding;
  readonly delimiter?: PriceDelimiter;
  readonly sheet?: string | null;
  readonly xmlPath?: string | null;
  readonly htmlTable?: number | null;
  /** 1-based строка заголовка; 0/null — файл без заголовка (только индексы). */
  readonly headerRow?: number | null;
  readonly article: PriceColumnRef;
  readonly brand?: PriceColumnRef;
  /** Явно заданный общий бренд (если колонки бренда нет). */
  readonly fixedBrand?: string | null;
  readonly price: PriceColumnRef;
  readonly name?: PriceColumnRef;
  readonly deliveryDays?: PriceColumnRef;
  readonly quantity?: PriceColumnRef;
}

export interface ImportedPriceRow {
  readonly brand: string;
  readonly article: string;
  readonly priceKopecks: number;
  readonly deliveryDays: number | null;
  readonly quantity: number | null;
  readonly raw: Record<string, string>;
}

export interface PriceMappingError {
  /** Номер строки файла (1-based). */
  readonly row: number;
  readonly field: string;
  readonly message: string;
}

export interface ApplyMappingResult {
  readonly offers: readonly ImportedPriceRow[];
  readonly errors: readonly PriceMappingError[];
  readonly totalDataRows: number;
  readonly validCount: number;
  readonly errorCount: number;
  readonly columns: readonly string[];
}

function normalizeDecimalText(value: string): string {
  return value
    .replace(/[\s\u00a0\u202f]/gu, '')
    .replace(/(?:₽|руб\.?|р\.?|rub)$/iu, '')
    .trim();
}

/**
 * Точная строка рублей → целые копейки, без float-арифметики.
 * Поддерживает «1 234,56», «1234.56», «1,234.56»; >2 знаков после точки — ошибка.
 */
export function parsePriceKopecks(raw: string | number): number | null {
  let text: string;

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    text = String(raw);
    if (/[eE]/u.test(text)) return null;
    if (!/^\d+(?:\.\d{1,2})?$/u.test(text)) {
      // XLSX может хранить двоичный хвост: пробуем краткую десятичную запись того же числа.
      const short = Number(raw.toPrecision(12));
      if (!Number.isFinite(short) || short < 0) return null;
      text = String(short);
    }
  } else {
    text = normalizeDecimalText(String(raw));
  }

  if (text.length === 0) return null;
  if (/^-/u.test(text)) return null;

  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  const decimalIndex = Math.max(lastComma, lastDot);
  let integerPart = text;
  let fraction = '';

  if (decimalIndex >= 0) {
    if (decimalIndex !== lastComma && decimalIndex !== lastDot) return null;
    integerPart = text.slice(0, decimalIndex);
    fraction = text.slice(decimalIndex + 1);
    // Вторая часть не должна содержать других разделителей.
    if (/[,.]/u.test(fraction)) return null;
  }

  const digitsInteger = integerPart.replace(/[,.]/gu, '');

  if (!/^\d+$/u.test(digitsInteger)) return null;
  if (fraction.length > 2 || !/^\d*$/u.test(fraction)) return null;

  const kopecks = BigInt(digitsInteger) * 100n + BigInt(fraction.padEnd(2, '0') || '0');
  const result = Number(kopecks);

  if (!Number.isSafeInteger(result)) return null;

  return result;
}

function parseOptionalInteger(raw: string): number | null {
  const text = raw.trim();
  if (text.length === 0) return null;
  if (!/^\d{1,9}$/u.test(text)) return Number.NaN;

  return Number.parseInt(text, 10);
}

/** Количество: точное число или диапазон «10-100» → нижняя граница (как в старой CRM). */
function parseQuantity(raw: string): number | null {
  const text = raw.trim();
  if (text.length === 0) return null;
  const range = /^(\d{1,9})\s*[-–]\s*(\d{1,9})$/u.exec(text);
  if (range !== null) return Number.parseInt(range[1]!, 10);
  const strictLower = /^>\s*(\d{1,9})$/u.exec(text);
  if (strictLower !== null) return Number.parseInt(strictLower[1]!, 10) + 1;
  if (!/^\d{1,9}$/u.test(text)) return Number.NaN;

  return Number.parseInt(text, 10);
}

type ResolvedColumns = Record<string, number>;

function resolveColumn(
  ref: PriceColumnRef | undefined,
  field: string,
  header: readonly string[],
  rows: readonly (readonly string[])[],
  dataStartIndex: number,
): number | null {
  if (ref === undefined) return null;

  if (typeof ref.index === 'number') {
    if (!Number.isInteger(ref.index) || ref.index < 0) {
      failPriceFile(`Колонка ${field}: индекс должен быть неотрицательным целым.`);
    }
    if (ref.index >= 64) failPriceFile(`Колонка ${field}: индекс больше ${63}.`);

    return ref.index;
  }

  const name = ref.name?.trim() ?? '';
  if (name.length === 0) failPriceFile(`Колонка ${field}: укажите индекс или имя.`);
  const normalized = name.normalize('NFC').toUpperCase();
  const index = header.findIndex((column) => column.trim().normalize('NFC').toUpperCase() === normalized);

  if (index < 0) {
    failPriceFile(`Колонка «${name}» (${field}) не найдена в заголовке файла.`);
  }

  void rows;
  void dataStartIndex;

  return index;
}

function cell(row: readonly string[], index: number | null): string {
  if (index === null) return '';

  return row[index] ?? '';
}

export interface PriceMappingRowResult {
  /** Валидная строка (если ошибок нет). */
  readonly offer?: ImportedPriceRow;
  readonly errors: readonly PriceMappingError[];
}

export interface PriceMappingCursor {
  /** Пропускает header/пустые строки; возвращает результат для data-строки. */
  consume(row: readonly string[], rowIndex: number): PriceMappingRowResult | null;
  /** Проверяет, что заголовок/колонки разрешились (после конца потока). */
  finish(): void;
  readonly columns: readonly string[];
  readonly totalDataRows: number;
  readonly validCount: number;
  readonly errorCount: number;
  readonly errors: readonly PriceMappingError[];
}

function columnName(header: readonly string[], index: number): string {
  return header[index]?.trim() || `col${index + 1}`;
}

/**
 * Потоковый маппинг: одна строка за раз, без массива offers. Счётчики/ошибки
 * совпадают с `applyPriceMapping` для тех же строк.
 */
export function createPriceMappingCursor(mapping: PriceMapping): PriceMappingCursor {
  const fixedBrand = mapping.fixedBrand?.trim() ?? '';
  if (mapping.brand === undefined && fixedBrand.length === 0) {
    failPriceFile('Укажите колонку бренда или общий бренд для всех строк.');
  }

  const headerRow = mapping.headerRow === undefined || mapping.headerRow === null ? 1 : mapping.headerRow;
  if (!Number.isInteger(headerRow) || headerRow < 0) {
    failPriceFile('Строка заголовка должна быть 1 или больше (0 — без заголовка).');
  }

  const hasHeader = headerRow > 0;
  let header: string[] = [];
  let resolved: ResolvedColumns | null = null;
  let maxColumns = 0;
  let totalDataRows = 0;
  let validCount = 0;
  let errorCount = 0;
  const errors: PriceMappingError[] = [];
  let finished = false;

  const resolve = (): void => {
    resolved = {
      article: resolveColumn(mapping.article, 'article', header, [], hasHeader ? headerRow : 0)!,
      price: resolveColumn(mapping.price, 'price', header, [], hasHeader ? headerRow : 0)!,
    };
    for (const [field, ref] of [
      ['brand', mapping.brand],
      ['name', mapping.name],
      ['deliveryDays', mapping.deliveryDays],
      ['quantity', mapping.quantity],
    ] as const) {
      const index = resolveColumn(ref, field, header, [], hasHeader ? headerRow : 0);
      if (index !== null) resolved[field] = index;
    }
  };

  if (!hasHeader) resolve();

  return {
    consume(row, rowIndex): PriceMappingRowResult | null {
      if (finished) throw new Error('PriceMappingCursor уже завершён');
      maxColumns = Math.max(maxColumns, row.length);

      if (hasHeader) {
        if (rowIndex === headerRow - 1) {
          header = [...row];
          resolve();
          return null;
        }
        if (rowIndex < headerRow - 1 || resolved === null) return null;
      }

      if (row.every((value) => value.trim().length === 0)) return null;

      totalDataRows += 1;
      const fileRow = rowIndex + 1;
      const current = resolved;
      if (current === null) failPriceFile('Заголовок прайса не найден: проверьте headerRow и mapping.');
      const rowErrors: PriceMappingError[] = [];
      const article = cell(row, current['article'] ?? null).trim();
      const brand = fixedBrand.length > 0 ? fixedBrand : cell(row, current['brand'] ?? null).trim();
      const priceRaw = cell(row, current['price'] ?? null);
      const priceKopecks = parsePriceKopecks(priceRaw);
      const deliveryRaw = cell(row, current['deliveryDays'] ?? null).trim();
      const quantityRaw = cell(row, current['quantity'] ?? null).trim();
      const deliveryDays = current['deliveryDays'] === undefined ? null : parseOptionalInteger(deliveryRaw);
      const quantity = current['quantity'] === undefined ? null : parseQuantity(quantityRaw);

      if (article.length === 0) rowErrors.push({ row: fileRow, field: 'article', message: 'Пустой артикул' });
      else if (article.length > 200) rowErrors.push({ row: fileRow, field: 'article', message: 'Артикул длиннее 200 символов' });
      if (brand.length === 0) rowErrors.push({ row: fileRow, field: 'brand', message: 'Пустой бренд' });
      else if (brand.length > 200) rowErrors.push({ row: fileRow, field: 'brand', message: 'Бренд длиннее 200 символов' });
      if (priceKopecks === null) {
        rowErrors.push({
          row: fileRow,
          field: 'price',
          message: `Некорректная цена «${priceRaw.trim().slice(0, 80)}» (нужны рубли с ≤2 знаками)`,
        });
      }
      if (deliveryDays !== null && deliveryDays !== undefined && (Number.isNaN(deliveryDays) || deliveryDays < 0)) {
        rowErrors.push({ row: fileRow, field: 'deliveryDays', message: 'Срок поставки должен быть целым ≥ 0' });
      }
      if (quantity !== null && quantity !== undefined && (Number.isNaN(quantity) || quantity < 0)) {
        rowErrors.push({ row: fileRow, field: 'quantity', message: 'Количество/остаток должно быть целым ≥ 0' });
      }

      if (rowErrors.length > 0) {
        errorCount += rowErrors.length;
        for (const error of rowErrors) {
          if (errors.length < MAX_PREVIEW_ERRORS) errors.push(error);
        }

        return { errors: rowErrors };
      }

      const raw: Record<string, string> = {};
      for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
        raw[columnName(header, columnIndex)] = row[columnIndex] ?? '';
      }
      validCount += 1;

      return {
        offer: {
          brand,
          article,
          priceKopecks: priceKopecks as number,
          deliveryDays: deliveryDays === null || deliveryDays === undefined ? null : deliveryDays,
          quantity: quantity === null || quantity === undefined ? null : quantity,
          raw,
        },
        errors: [],
      };
    },
    finish(): void {
      if (finished) return;
      finished = true;
      if (resolved === null) resolve();
    },
    get columns(): readonly string[] {
      return Array.from({ length: maxColumns }, (_value, index) => columnName(header, index));
    },
    get totalDataRows(): number {
      return totalDataRows;
    },
    get validCount(): number {
      return validCount;
    },
    get errorCount(): number {
      return errorCount;
    },
    get errors(): readonly PriceMappingError[] {
      return errors;
    },
  };
}

/**
 * Применяет mapping к строкам файла: валидные строки — offers, ошибки — по строкам.
 * Не мутирует вход; ошибки ограничены первыми MAX_PREVIEW_ERRORS, счётчик полный.
 */
export function applyPriceMapping(
  rows: readonly (readonly string[])[],
  mapping: PriceMapping,
): ApplyMappingResult {
  if (rows.length === 0) failPriceFile('Файл не содержит строк.');

  if (mapping.brand === undefined && (mapping.fixedBrand === undefined || mapping.fixedBrand === null || mapping.fixedBrand.trim().length === 0)) {
    failPriceFile('Укажите колонку бренда или общий бренд для всех строк.');
  }

  const headerRow = mapping.headerRow === undefined || mapping.headerRow === null ? 1 : mapping.headerRow;

  if (!Number.isInteger(headerRow) || headerRow < 0) {
    failPriceFile('Строка заголовка должна быть 1 или больше (0 — без заголовка).');
  }

  const hasHeader = headerRow > 0;
  const header = hasHeader ? (rows[headerRow - 1] ?? []) : [];
  const maxColumns = rows.reduce((maximum, row) => Math.max(maximum, row.length), 0);
  const columns: string[] = Array.from({ length: maxColumns }, (_value, index) => header[index]?.trim() ?? `col${index + 1}`);
  const resolved: ResolvedColumns = {
    article: resolveColumn(mapping.article, 'article', header, rows, headerRow)!,
    price: resolveColumn(mapping.price, 'price', header, rows, headerRow)!,
  };

  for (const [field, ref] of [
    ['brand', mapping.brand],
    ['name', mapping.name],
    ['deliveryDays', mapping.deliveryDays],
    ['quantity', mapping.quantity],
  ] as const) {
    const index = resolveColumn(ref, field, header, rows, headerRow);
    if (index !== null) resolved[field] = index;
  }

  const fixedBrand = mapping.fixedBrand?.trim() ?? '';
  const offers: ImportedPriceRow[] = [];
  const errors: PriceMappingError[] = [];
  let errorCount = 0;
  let totalDataRows = 0;

  const dataRows = rows.slice(hasHeader ? headerRow : 0);

  for (let index = 0; index < dataRows.length; index += 1) {
    const row = dataRows[index]!;
    const fileRow = (hasHeader ? headerRow : 0) + index + 1;

    if (row.every((value) => value.trim().length === 0)) continue;

    totalDataRows += 1;
    const rowErrors: PriceMappingError[] = [];
    const article = cell(row, resolved['article'] ?? null).trim();
    const brand = fixedBrand.length > 0 ? fixedBrand : cell(row, resolved['brand'] ?? null).trim();
    const priceRaw = cell(row, resolved['price'] ?? null);
    const priceKopecks = parsePriceKopecks(priceRaw);
    const name = cell(row, resolved['name'] ?? null).trim();
    const deliveryRaw = cell(row, resolved['deliveryDays'] ?? null).trim();
    const quantityRaw = cell(row, resolved['quantity'] ?? null).trim();
    const deliveryDays = resolved['deliveryDays'] === undefined ? null : parseOptionalInteger(deliveryRaw);
    const quantity = resolved['quantity'] === undefined ? null : parseQuantity(quantityRaw);

    if (article.length === 0) rowErrors.push({ row: fileRow, field: 'article', message: 'Пустой артикул' });
    else if (article.length > 200) rowErrors.push({ row: fileRow, field: 'article', message: 'Артикул длиннее 200 символов' });
    if (brand.length === 0) rowErrors.push({ row: fileRow, field: 'brand', message: 'Пустой бренд' });
    else if (brand.length > 200) rowErrors.push({ row: fileRow, field: 'brand', message: 'Бренд длиннее 200 символов' });
    if (priceKopecks === null) {
      rowErrors.push({
        row: fileRow,
        field: 'price',
        message: `Некорректная цена «${priceRaw.trim().slice(0, 80)}» (нужны рубли с ≤2 знаками)`,
      });
    }
    if (deliveryDays !== null && deliveryDays !== undefined && (Number.isNaN(deliveryDays) || deliveryDays < 0)) {
      rowErrors.push({ row: fileRow, field: 'deliveryDays', message: 'Срок поставки должен быть целым ≥ 0' });
    }
    if (quantity !== null && quantity !== undefined && (Number.isNaN(quantity) || quantity < 0)) {
      rowErrors.push({ row: fileRow, field: 'quantity', message: 'Количество/остаток должно быть целым ≥ 0' });
    }

    if (rowErrors.length > 0) {
      errorCount += rowErrors.length;
      for (const error of rowErrors) {
        if (errors.length < MAX_PREVIEW_ERRORS) errors.push(error);
      }
      continue;
    }

    const raw: Record<string, string> = {};
    for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
      raw[columns[columnIndex] ?? `col${columnIndex + 1}`] = row[columnIndex] ?? '';
    }

    offers.push({
      brand,
      article,
      priceKopecks: priceKopecks as number,
      deliveryDays: deliveryDays === null || deliveryDays === undefined ? null : deliveryDays,
      quantity: quantity === null || quantity === undefined ? null : quantity,
      raw,
    });
  }

  return {
    offers,
    errors,
    totalDataRows,
    validCount: offers.length,
    errorCount,
    columns,
  };
}

/** Ошибки парсера — понятный 400 для API; прочие исключения не маскируются. */
export function isPriceFileError(error: unknown): error is PriceFileError {
  return error instanceof PriceFileError;
}
