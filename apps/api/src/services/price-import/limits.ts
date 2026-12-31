/** Лимиты импорта прайсов (10F1): безопасные значения из старой CRM (Workers). */
export const PRICE_IMPORT_PARSER_VERSION = 'pulse-price-2';
/** 10 МиБ — ROSSKO XLSX ~6.7 МиБ; крупные файлы всё равно делятся. */
export const MAX_PRICE_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_PRICE_ROWS = 100_000;
export const MAX_PRICE_COLUMNS = 64;
export const MAX_PRICE_CELL_CHARS = 12_000;
export const MAX_PREVIEW_ROWS = 50;
export const MAX_PREVIEW_ERRORS = 100;

export type PriceEncoding = 'auto' | 'utf-8' | 'cp1251' | 'utf-16le';
export type PriceDelimiter = 'auto' | ',' | ';' | '\t' | '|';
export type PriceFormat = 'auto' | 'csv' | 'xml' | 'html' | 'xlsx';

export class PriceFileError extends Error {
  readonly code: string;

  constructor(message: string, code = 'PRICE_FILE_INVALID') {
    super(message);
    this.name = 'PriceFileError';
    this.code = code;
  }
}

export function failPriceFile(message: string, code = 'PRICE_FILE_INVALID'): never {
  throw new PriceFileError(message, code);
}
