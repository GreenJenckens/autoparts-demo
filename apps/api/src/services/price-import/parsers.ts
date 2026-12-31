import { Readable } from 'node:stream';

import ExcelJS from 'exceljs';

import {
  MAX_PRICE_CELL_CHARS,
  MAX_PRICE_COLUMNS,
  MAX_PRICE_FILE_BYTES,
  MAX_PRICE_ROWS,
  failPriceFile,
  type PriceDelimiter,
  type PriceEncoding,
  type PriceFormat,
} from './limits.js';

export interface ParseOptions {
  readonly format?: PriceFormat;
  readonly encoding?: PriceEncoding;
  readonly delimiter?: PriceDelimiter;
  readonly sheet?: string | null;
  readonly xmlPath?: string | null;
  readonly htmlTable?: number | null;
}

export interface ParsedPriceFile {
  readonly format: Exclude<PriceFormat, 'auto'>;
  readonly encoding: 'utf-8' | 'cp1251' | 'utf-16le';
  readonly delimiter: string | null;
  readonly sheet: string | null;
  readonly rows: readonly (readonly string[])[];
}

const HTML_HINT = /^\s*(?:<!doctype\s+html|<html|<body|<table)/iu;
const XML_HINT = /^\s*(?:<\?xml|<[a-zA-Z_][\w.:-]*\s*>)/u;

function hasUtf8Bom(bytes: Buffer): boolean {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

function hasUtf16LeBom(bytes: Buffer): boolean {
  return bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe;
}

function decodeWith(bytes: Buffer, encoding: 'utf-8' | 'cp1251' | 'utf-16le'): string {
  try {
    return new TextDecoder(encoding, { fatal: true })
      .decode(bytes)
      .replace(/^\uFEFF/u, '');
  } catch {
    failPriceFile('Не удалось прочитать кодировку файла. Выберите кодировку исходного файла.');
  }
}

/** Декодирует текст: BOM/строгая UTF-8, иначе CP1251 (наследие прайсов). */
export function decodePriceText(
  bytes: Buffer,
  encoding: PriceEncoding = 'auto',
): { text: string; encoding: 'utf-8' | 'cp1251' | 'utf-16le' } {
  if (encoding === 'utf-8') return { text: decodeWith(bytes, 'utf-8'), encoding };
  if (encoding === 'cp1251') return { text: decodeWith(bytes, 'cp1251'), encoding };
  if (encoding === 'utf-16le') return { text: decodeWith(bytes, 'utf-16le'), encoding };

  if (hasUtf8Bom(bytes)) {
    return { text: decodeWith(bytes, 'utf-8'), encoding: 'utf-8' };
  }
  if (hasUtf16LeBom(bytes)) {
    return { text: decodeWith(bytes, 'utf-16le'), encoding: 'utf-16le' };
  }

  try {
    return { text: decodeWith(bytes, 'utf-8'), encoding: 'utf-8' };
  } catch {
    return { text: decodeWith(bytes, 'cp1251'), encoding: 'cp1251' };
  }
}

export function assertPriceFileSize(bytes: Buffer): void {
  if (bytes.length === 0) failPriceFile('Файл пуст: импортировать нечего.');
  if (bytes.length > MAX_PRICE_FILE_BYTES) {
    failPriceFile(`Файл больше ${MAX_PRICE_FILE_BYTES / 1024 / 1024} МиБ: разделите прайс.`);
  }
}

function assertRowShape(row: readonly string[], rowNumber: number): void {
  if (row.length > MAX_PRICE_COLUMNS) {
    failPriceFile(`Строка ${rowNumber}: больше ${MAX_PRICE_COLUMNS} колонок.`);
  }
  for (const cell of row) {
    if (cell.length > MAX_PRICE_CELL_CHARS) {
      failPriceFile(`Строка ${rowNumber}: ячейка длиннее ${MAX_PRICE_CELL_CHARS} символов.`);
    }
  }
}

function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r\n|\n|\r/u).find((line) => line.trim().length > 0) ?? '';
  const candidates = [',', ';', '\t', '|'] as const;
  let best = '';
  let bestCount = 0;

  for (const candidate of candidates) {
    let count = 0;
    let quoted = false;

    for (const char of firstLine) {
      if (char === '"') quoted = !quoted;
      else if (!quoted && char === candidate) count += 1;
    }
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }

  if (bestCount === 0) {
    failPriceFile('Не удалось определить разделитель CSV/TXT: укажите разделитель в правилах.');
  }

  return best;
}

/** RFC4180-подобный разбор с кавычками, CRLF/LF/CR и лимитами. */
export function parseDelimited(
  text: string,
  delimiterOption: PriceDelimiter = 'auto',
): { rows: string[][]; delimiter: string } {
  const clean = text.replace(/^\uFEFF/u, '');

  if (HTML_HINT.test(clean) || XML_HINT.test(clean)) {
    failPriceFile('Вместо CSV/TXT получена HTML/XML-страница: выберите формат явно.');
  }

  const delimiter = delimiterOption === 'auto' ? detectDelimiter(clean) : delimiterOption;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let afterQuote = false;
  let fieldStarted = false;

  const pushField = (): void => {
    if (field.length > MAX_PRICE_CELL_CHARS) {
      failPriceFile(`Ячейка длиннее ${MAX_PRICE_CELL_CHARS} символов.`);
    }
    row.push(field);
    field = '';
    fieldStarted = false;
    afterQuote = false;
    if (row.length > MAX_PRICE_COLUMNS) {
      failPriceFile(`В строке больше ${MAX_PRICE_COLUMNS} колонок.`);
    }
  };

  const pushRow = (): void => {
    pushField();
    rows.push(row);
    row = [];
    if (rows.length > MAX_PRICE_ROWS) {
      failPriceFile(`В файле больше ${MAX_PRICE_ROWS} строк: разделите прайс.`);
    }
  };

  for (let index = 0; index < clean.length; index += 1) {
    const char = clean[index];

    if (quoted) {
      if (char === '"') {
        if (clean[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      if (fieldStarted) {
        failPriceFile('Кавычка внутри неэкранированной CSV-ячейки: проверьте разделитель.');
      }
      quoted = true;
      fieldStarted = true;
      continue;
    }

    if (char === delimiter) {
      pushField();
      continue;
    }

    if (char === '\r' || char === '\n') {
      pushRow();
      if (char === '\r' && clean[index + 1] === '\n') index += 1;
      continue;
    }

    if (afterQuote) {
      failPriceFile('После закрывающей кавычки CSV ожидается разделитель или конец строки.');
    }

    field += char;
    fieldStarted = true;
  }

  if (quoted) failPriceFile('CSV обрывается внутри кавычек.');

  if (field.length > 0 || row.length > 0 || fieldStarted) {
    pushRow();
  }

  return { rows, delimiter };
}

function cellToText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date) return value.toISOString().slice(0, 10);

  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;

    if (Array.isArray(object['richText'])) {
      return object['richText']
        .map((part) => (typeof part === 'object' && part !== null ? String((part as { text?: unknown }).text ?? '') : String(part)))
        .join('');
    }
    if (typeof object['text'] === 'string') return object['text'];
    // XLSX-формулы: значения берём из сохранённого результата, а не исполняем.
    if ('result' in object) return cellToText(object['result']);
    if ('formula' in object) return '';
  }

  return '';
}

/**
 * Потоковый разбор прайс-файла. XLSX читается через ExcelJS WorkbookReader:
 * книга не материализуется целиком, строки отдаются по одной; CSV/XML/HTML
 * используют существующие разборщики, но также отдают строки по одной.
 * `onRow` может вернуть false, чтобы остановить чтение (preview).
 */
export interface PriceStreamInfo {
  readonly format: Exclude<PriceFormat, 'auto'>;
  readonly encoding: 'utf-8' | 'cp1251' | 'utf-16le';
  readonly delimiter: string | null;
  readonly sheet: string | null;
  readonly scannedRows: number;
}

export type PriceRowConsumer = (
  row: readonly string[],
  rowIndex: number,
) => boolean | void | Promise<boolean | void>;

interface StreamingRow {
  eachCell(
    options: { readonly includeEmpty: boolean },
    callback: (cell: { readonly value: unknown }, columnNumber: number) => void,
  ): void;
}

interface StreamingWorksheet {
  readonly name: string;
  [Symbol.asyncIterator](): AsyncIterator<StreamingRow>;
}

interface StreamingWorkbookReader {
  readonly model?: { readonly sheets?: readonly { readonly name?: unknown }[] };
  [Symbol.asyncIterator](): AsyncIterator<StreamingWorksheet>;
}

function xlsxRowValues(row: StreamingRow): string[] {
  const values: string[] = [];
  row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
    values[columnNumber - 1] = cellToText(cell.value);
  });

  return Array.from({ length: values.length }, (_value, index) => values[index] ?? '');
}

async function drainWorksheet(worksheet: StreamingWorksheet): Promise<void> {
  const iterator = worksheet[Symbol.asyncIterator]();
  while (true) {
    const next = await iterator.next();
    if (next.done === true) return;
  }
}

/**
 * fixture-170@example.test читает XLSX через fixture-615@example.test, а тот вручную эмитит 'end'
 * из обработчика 'finish' (lib/parse.js), ещё не отдав все записи ZIP.
 * Маленькие книги exceljs записывает так, что лист идёт раньше xl/workbook.xml:
 * пока лист сохраняется во временный файл, ZIP уже «завершился», ExcelJS видит
 * 'end' с пустым буфером и теряет оставшиеся записи (workbook.xml,
 * sharedStrings.xml, styles.xml). Тогда reader.model остаётся undefined и
 * падает «Cannot read properties of undefined (reading 'sheets')».
 * Гасим только преждевременный 'end': настоящий 'end' Node эмитит после
 * push(null), когда буфер пуст и все записи уже отданы потребителю.
 */
function suppressPrematureZipEnd(stream: Readable): void {
  const zip = stream as Readable & { readonly _opts?: { readonly forceStream?: boolean } };
  if (zip._opts?.forceStream !== true) return;

  const originalEmit = zip.emit.bind(zip);
  zip.emit = ((event: string | symbol, ...args: unknown[]): boolean => {
    if (event === 'end' && !zip.readableEnded) return false;
    return originalEmit(event, ...args);
  }) as typeof zip.emit;
}

/** Входной поток WorkbookReader: отдаёт байты XLSX и страхует ZIP-поток от ложного 'end'. */
class PriceXlsxInputStream extends Readable {
  private readonly bytes: Buffer;
  private sent = false;

  constructor(bytes: Buffer) {
    super();
    this.bytes = bytes;
  }

  override _read(): void {
    if (this.sent) return;
    this.sent = true;
    this.push(this.bytes);
    this.push(null);
  }

  override pipe<T extends NodeJS.WritableStream>(destination: T, options?: { end?: boolean }): T {
    if (destination instanceof Readable) suppressPrematureZipEnd(destination);
    return super.pipe(destination, options);
  }
}

async function streamXlsxRows(
  bytes: Buffer,
  sheetName: string | null | undefined,
  onRow: PriceRowConsumer,
  maxRows: number,
): Promise<{ sheet: string; scannedRows: number }> {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    failPriceFile('Ожидается Excel XLSX (старый бинарный XLS не поддерживается).');
  }

  let reader: StreamingWorkbookReader;
  try {
    reader = new ExcelJS.stream.xlsx.WorkbookReader(new PriceXlsxInputStream(bytes), {
      worksheets: 'emit',
      sharedStrings: 'cache',
      styles: 'cache',
      hyperlinks: 'ignore',
    }) as unknown as StreamingWorkbookReader;
  } catch {
    failPriceFile('Не удалось прочитать XLSX: файл повреждён или не является книгой Excel.');
  }

  const workbookIterator = reader[Symbol.asyncIterator]();
  let selectedSheets: readonly { readonly name?: unknown }[] | null = null;
  let targetName = sheetName?.trim() ?? '';
  let emittedRows = 0;

  try {
    while (true) {
      let nextSheet: IteratorResult<StreamingWorksheet>;
      try {
        nextSheet = await workbookIterator.next();
      } catch {
        failPriceFile('Не удалось прочитать XLSX: файл повреждён или не является книгой Excel.');
      }
      if (nextSheet.done === true) break;

      const worksheet = nextSheet.value;
      if (selectedSheets === null) {
        selectedSheets = reader.model?.sheets ?? null;
        const names = (selectedSheets ?? [])
          .map((sheet) => (typeof sheet.name === 'string' ? sheet.name : ''))
          .filter((name) => name.length > 0);
        if (targetName.length > 0) {
          if (names.length > 0 && !names.includes(targetName)) {
            failPriceFile(
              names.length > 1
                ? 'В XLSX несколько листов: укажите имя листа в правилах.'
                : 'Лист XLSX не найден.',
            );
          }
        } else if (names.length > 1) {
          failPriceFile('В XLSX несколько листов: укажите имя листа в правилах.');
        } else if (names.length === 1) {
          targetName = names[0]!;
        } else {
          targetName = worksheet.name;
        }
      }

      if (worksheet.name !== targetName) {
        // Чужой лист до целевого нужно дочитать, иначе ZIP-поток не перейдёт дальше.
        try {
          await drainWorksheet(worksheet);
        } catch {
          failPriceFile('Не удалось прочитать XLSX: файл повреждён или не является книгой Excel.');
        }
        continue;
      }

      const rowIterator = worksheet[Symbol.asyncIterator]();
      while (true) {
        let nextRow: IteratorResult<StreamingRow>;
        try {
          nextRow = await rowIterator.next();
        } catch {
          failPriceFile('Не удалось прочитать XLSX: файл повреждён или не является книгой Excel.');
        }
        if (nextRow.done === true) break;

        const values = xlsxRowValues(nextRow.value);
        if (values.every((value) => value.trim().length === 0)) continue;

        if (emittedRows >= maxRows) {
          failPriceFile(`В XLSX больше ${MAX_PRICE_ROWS} строк: разделите прайс.`);
        }
        assertRowShape(values, emittedRows + 1);
        const stop = await onRow(values, emittedRows);
        emittedRows += 1;
        if (stop === false) return { sheet: worksheet.name, scannedRows: emittedRows };
      }

      if (emittedRows === 0) failPriceFile('Лист XLSX не содержит строк.');
      return { sheet: worksheet.name, scannedRows: emittedRows };
    }
  } finally {
    await workbookIterator.return?.();
  }

  if (targetName.length === 0) failPriceFile('В XLSX нет листов.');

  failPriceFile('Лист XLSX не найден.');
}

/** Потоковый разбор: preview/version не обязаны материализовать все строки. */
export async function streamPriceFile(
  bytes: Buffer,
  fileName: string,
  options: ParseOptions,
  onRow: PriceRowConsumer,
): Promise<PriceStreamInfo> {
  assertPriceFileSize(bytes);
  const format =
    options.format === undefined || options.format === 'auto'
      ? detectPriceFormat(fileName, bytes)
      : options.format;

  if (format === 'xlsx') {
    const parsed = await streamXlsxRows(bytes, options.sheet ?? null, onRow, MAX_PRICE_ROWS);

    return {
      format,
      encoding: 'utf-8',
      delimiter: null,
      sheet: parsed.sheet,
      scannedRows: parsed.scannedRows,
    };
  }

  const decoded = decodePriceText(bytes, options.encoding ?? 'auto');
  let rows: readonly (readonly string[])[];
  let delimiter: string | null = null;

  if (format === 'xml') {
    const parsed = parseXml(decoded.text, options.xmlPath ?? null);
    rows = [parsed.columns, ...parsed.rows];
  } else if (format === 'html') {
    const parsed = parseHtmlTable(decoded.text, options.htmlTable ?? 1);
    rows = parsed.rows;
  } else {
    const parsed = parseDelimited(decoded.text, options.delimiter ?? 'auto');
    rows = parsed.rows;
    delimiter = parsed.delimiter;
  }

  let scannedRows = 0;
  for (const row of rows) {
    assertRowShape(row, scannedRows + 1);
    const stop = await onRow(row, scannedRows);
    scannedRows += 1;
    if (stop === false) break;
  }

  return {
    format,
    encoding: decoded.encoding,
    delimiter,
    sheet: null,
    scannedRows,
  };
}

/** XLSX: первый/указанный лист, сохранённые значения, без формул и сети. */
export async function parseXlsx(
  bytes: Buffer,
  sheetName?: string | null,
): Promise<{ rows: string[][]; sheet: string }> {
  const rows: string[][] = [];
  const parsed = await streamXlsxRows(bytes, sheetName ?? null, (row) => {
    rows.push([...row]);
    return undefined;
  }, MAX_PRICE_ROWS);

  return { rows, sheet: parsed.sheet };
}

interface XmlNode {
  readonly name: string;
  readonly children: XmlNode[];
  text: string;
}

function decodeXmlEntities(value: string): string {
  return value.replace(
    /&(?:#(x[\da-f]+|\d+)|(amp|lt|gt|quot|apos));/giu,
    (_match, number: string | undefined, name: string | undefined) => {
      if (number !== undefined) {
        const code = number[0]?.toLowerCase() === 'x' ? Number.parseInt(number.slice(1), 16) : Number(number);
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      }
      return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[
        (name ?? '').toLowerCase()
      ] ?? '';
    },
  );
}

function parseXmlTree(text: string): XmlNode {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(text)) {
    failPriceFile('XML с DTD/внешними сущностями не поддерживается.');
  }

  const root: XmlNode = { name: '#root', children: [], text: '' };
  const stack: XmlNode[] = [root];
  let index = 0;

  while (index < text.length) {
    const open = text.indexOf('<', index);

    if (open < 0) {
      const tail = text.slice(index).trim();
      if (tail.length > 0) stack[stack.length - 1]!.text += decodeXmlEntities(tail);
      break;
    }

    const chunk = text.slice(index, open);
    if (chunk.length > 0) stack[stack.length - 1]!.text += decodeXmlEntities(chunk);

    if (text.startsWith('<!--', open)) {
      const close = text.indexOf('-->', open + 4);
      if (close < 0) failPriceFile('XML обрывается в комментарии.');
      index = close + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', open)) {
      const close = text.indexOf(']]>', open + 9);
      if (close < 0) failPriceFile('XML обрывается в CDATA.');
      stack[stack.length - 1]!.text += text.slice(open + 9, close);
      index = close + 3;
      continue;
    }
    if (text.startsWith('<?', open)) {
      const close = text.indexOf('?>', open + 2);
      if (close < 0) failPriceFile('XML обрывается в прологе.');
      index = close + 2;
      continue;
    }

    let end = open + 1;
    let quote = '';

    for (; end < text.length; end += 1) {
      const char = text[end];
      if (quote.length > 0) {
        if (char === quote) quote = '';
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '>') {
        break;
      }
    }

    if (end >= text.length) failPriceFile('XML повреждён или обрывается.');

    const rawTag = text.slice(open + 1, end).trim();

    if (rawTag.startsWith('/')) {
      const name = rawTag.slice(1).trim();
      const current = stack.pop();
      if (current === undefined || current.name !== name || stack.length === 0) {
        failPriceFile('XML содержит несбалансированные теги.');
      }
      index = end + 1;
      continue;
    }

    if (rawTag.startsWith('!')) failPriceFile('Неподдерживаемая конструкция XML.');
    if (stack.length > 64) failPriceFile('XML содержит слишком глубокую вложенность.');

    const selfClosing = rawTag.endsWith('/');
    const nameMatch = /^([A-Za-z_][\w.:-]*)/u.exec(rawTag);
    if (nameMatch === null) failPriceFile('XML содержит некорректный тег.');
    const node: XmlNode = { name: nameMatch[1]!, children: [], text: '' };
    stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) stack.push(node);
    index = end + 1;
  }

  if (stack.length !== 1) failPriceFile('XML содержит незакрытые теги.');

  return root;
}

/** XML с явным путём повторяющейся плоской записи (например, catalog/item). */
export function parseXml(
  text: string,
  recordPath: string | null | undefined,
): { rows: string[][]; columns: string[] } {
  const path = (recordPath ?? '').trim().replace(/^\/+/u, '');

  if (path.length === 0 || !/^[\p{L}\p{N}_:.-]+(?:\/[\p{L}\p{N}_:.-]+)*$/u.test(path)) {
    failPriceFile('Укажите путь повторяющейся XML-записи через /, например catalog/item.');
  }

  const root = parseXmlTree(text);
  let nodes: XmlNode[] = [root];

  for (const segment of path.split('/')) {
    nodes = nodes.flatMap((node) => node.children.filter((child) => child.name === segment));
  }

  if (nodes.length === 0) failPriceFile('По указанному XML-пути не найдено ни одной записи.');
  if (nodes.length > MAX_PRICE_ROWS) {
    failPriceFile(`В XML больше ${MAX_PRICE_ROWS} записей.`);
  }

  const columns: string[] = [];
  const seen = new Set<string>();

  for (const node of nodes) {
    if (node.children.length === 0) failPriceFile('XML-записи не плоские: укажите путь до полей.');
    for (const child of node.children) {
      if (!seen.has(child.name)) {
        seen.add(child.name);
        columns.push(child.name);
      }
    }
    if (columns.length > MAX_PRICE_COLUMNS) {
      failPriceFile(`У XML-записи больше ${MAX_PRICE_COLUMNS} полей.`);
    }
  }

  const rows = nodes.map((node, rowIndex) => {
    const byName = new Map(node.children.map((child) => [child.name, child]));
    const row = columns.map((column) => {
      const child = byName.get(column);
      if (child === undefined) return '';
      if (child.children.length > 0) {
        failPriceFile('Вложенные XML-поля требуют отдельного плоского прайса.');
      }
      return child.text.trim();
    });
    assertRowShape(row, rowIndex + 1);
    return row;
  });

  return { rows, columns };
}

function decodeHtmlEntityText(value: string): string {
  return value
    .replace(/&(?:#(x[\da-f]+|\d+)|(amp|lt|gt|quot|apos|nbsp));/giu, (_match, number: string | undefined, name: string | undefined) => {
      if (number !== undefined) {
        const code = number[0]?.toLowerCase() === 'x' ? Number.parseInt(number.slice(1), 16) : Number(number);
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      }
      return (
        { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' } as Record<string, string>
      )[(name ?? '').toLowerCase()] ?? '';
    });
}

/** Безопасная плоская HTML-таблица: без script/style/iframe, объединённых ячеек и вложенности. */
export function parseHtmlTable(
  text: string,
  tableNumber: number | null | undefined,
): { rows: string[][]; table: number } {
  const index = tableNumber === null || tableNumber === undefined ? 1 : tableNumber;

  if (!Number.isInteger(index) || index < 1 || index > 50) {
    failPriceFile('HTML-таблица указывается номером от 1.');
  }

  const tokenPattern =
    /<!--[\s\S]*?-->|<(script|style|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>|<(\/?)(table|tr|td|th|br)\b([^>]*)>|<\/?[a-zA-Z][^>]*>|[^<]+/giu;
  const rows: string[][] = [];
  let tableCount = 0;
  let selected = false;
  let depth = 0;
  let cells: string[] | null = null;
  let cellText: string | null = null;
  let match: RegExpExecArray | null;

  const finishTable = (): { rows: string[][]; table: number } => {
    if (cells !== null || cellText !== null) failPriceFile('HTML-таблица повреждена: ячейка не закрыта.');

    return { rows, table: index };
  };

  while ((match = tokenPattern.exec(text)) !== null) {
    const token = match[0];

    if (token.startsWith('<!--') || match[1] !== undefined) continue;

    if (match[2] !== undefined) {
      const closing = match[2] === '/';
      const name = (match[3] ?? '').toLowerCase();
      const attributes = match[4] ?? '';

      if (name === 'table') {
        if (!closing) {
          if (selected && depth > 0) failPriceFile('Вложенные HTML-таблицы не поддерживаются.');
          if (depth === 0) {
            tableCount += 1;
            selected = tableCount === index;
          }
          depth += 1;
        } else if (depth > 0) {
          depth -= 1;
          if (selected && depth === 0) return finishTable();
        }
        continue;
      }

      if (!selected || depth === 0) continue;

      if (name === 'tr') {
        if (!closing) {
          if (cells !== null) failPriceFile('HTML-таблица повреждена: вложенная строка.');
          cells = [];
        } else if (cells !== null) {
          if (cells.length > MAX_PRICE_COLUMNS) {
            failPriceFile(`В HTML-таблице больше ${MAX_PRICE_COLUMNS} колонок.`);
          }
          rows.push(cells);
          assertRowShape(cells, rows.length);
          if (rows.length > MAX_PRICE_ROWS) {
            failPriceFile(`В HTML больше ${MAX_PRICE_ROWS} строк.`);
          }
          cells = null;
        }
        continue;
      }

      if (name === 'td' || name === 'th') {
        if (!closing) {
          if (cells === null) failPriceFile('HTML-таблица повреждена: ячейка вне строки.');
          if (cellText !== null) failPriceFile('HTML-таблица повреждена: вложенная ячейка.');
          for (const attr of attributes.matchAll(/(?:^|\s)(rowspan|colspan)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/giu)) {
            if (Number(attr[2] ?? attr[3] ?? attr[4]) !== 1) {
              failPriceFile('Объединённые HTML-ячейки не поддерживаются.');
            }
          }
          cellText = '';
        } else if (cellText !== null && cells !== null) {
          cells.push(decodeHtmlEntityText(cellText).trim());
          cellText = null;
        }
        continue;
      }

      if (name === 'br' && cellText !== null) {
        cellText += '\n';
        continue;
      }
      continue;
    }

    if (token.startsWith('<')) continue;

    if (selected && depth > 0 && cellText !== null) {
      cellText += token;
    }
  }

  failPriceFile('В HTML не найдена завершённая таблица с указанным номером.');
}

export function detectPriceFormat(fileName: string, bytes: Buffer): Exclude<PriceFormat, 'auto'> {
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) return 'xlsx';

  const { text } = decodePriceText(bytes, 'auto');

  if (HTML_HINT.test(text)) return 'html';
  if (XML_HINT.test(text)) return 'xml';

  const extension = fileName.toLowerCase().split('.').pop() ?? '';

  if (extension === 'xml') return 'xml';
  if (extension === 'xlsx') return 'xlsx';
  if (extension === 'html' || extension === 'htm') return 'html';

  return 'csv';
}

export async function parsePriceFile(
  bytes: Buffer,
  fileName: string,
  options: ParseOptions = {},
): Promise<ParsedPriceFile> {
  assertPriceFileSize(bytes);
  const format = options.format === undefined || options.format === 'auto'
    ? detectPriceFormat(fileName, bytes)
    : options.format;

  if (format === 'xlsx') {
    const parsed = await parseXlsx(bytes, options.sheet ?? null);

    return {
      format,
      encoding: 'utf-8',
      delimiter: null,
      sheet: parsed.sheet,
      rows: parsed.rows,
    };
  }

  const decoded = decodePriceText(bytes, options.encoding ?? 'auto');

  if (format === 'xml') {
    const parsed = parseXml(decoded.text, options.xmlPath ?? null);

    return {
      format,
      encoding: decoded.encoding,
      delimiter: null,
      sheet: null,
      rows: [parsed.columns, ...parsed.rows],
    };
  }

  if (format === 'html') {
    const parsed = parseHtmlTable(decoded.text, options.htmlTable ?? 1);

    return {
      format,
      encoding: decoded.encoding,
      delimiter: null,
      sheet: null,
      rows: parsed.rows,
    };
  }

  const parsed = parseDelimited(decoded.text, options.delimiter ?? 'auto');

  return {
    format: 'csv',
    encoding: decoded.encoding,
    delimiter: parsed.delimiter,
    sheet: null,
    rows: parsed.rows,
  };
}
