import { PriceFileError, failPriceFile } from '../price-import/limits.js';

export const MAX_EMAIL_BYTES = 40 * 1024 * 1024;
export const MAX_EMAIL_PARTS = 50;
export const MAX_EMAIL_DEPTH = 5;
export const MAX_EMAIL_ATTACHMENTS = 20;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export interface MailAttachment {
  readonly filename: string;
  readonly contentType: string;
  readonly content: Buffer;
}

export interface ParsedMail {
  readonly from: string;
  readonly subject: string;
  readonly date: Date | null;
  readonly attachments: readonly MailAttachment[];
}

interface Part {
  readonly headers: Map<string, string>;
  readonly body: string;
}

function decodeCharset(bytes: Buffer, charset: string): string {
  const normalized = charset.trim().toLowerCase();

  try {
    if (['utf-8', 'utf8', 'us-ascii', 'ascii'].includes(normalized)) {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
    if (['windows-1251', 'cp1251', 'win-1251'].includes(normalized)) {
      return new TextDecoder('windows-1251', { fatal: false }).decode(bytes);
    }
    if (['iso-8859-1', 'latin1', 'windows-1252'].includes(normalized)) {
      return bytes.toString('latin1');
    }
    return new TextDecoder(normalized, { fatal: false }).decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}

function parseQuotedPrintable(text: string): Buffer {
  const withoutSoftBreaks = text.replace(/=\r?\n/gu, '');
  const bytes: number[] = [];

  for (let index = 0; index < withoutSoftBreaks.length; index += 1) {
    const char = withoutSoftBreaks[index]!;
    if (char === '=' && /^[0-9a-f]{2}$/iu.test(withoutSoftBreaks.slice(index + 1, index + 3))) {
      bytes.push(Number.parseInt(withoutSoftBreaks.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(char.charCodeAt(0) & 0xff);
    }
  }

  return Buffer.from(bytes);
}

function decodeTransferEncoding(text: string, encoding: string): Buffer {
  const normalized = encoding.trim().toLowerCase();

  if (normalized === 'base64') {
    return Buffer.from(text.replace(/[^A-Za-z0-9+/=]/gu, ''), 'base64');
  }
  if (normalized === 'quoted-printable') {
    return parseQuotedPrintable(text);
  }

  return Buffer.from(text, 'latin1');
}

function decodeEncodedWords(value: string): string {
  return value.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/gu, (_match, charset: string, mode: string, encoded: string) => {
    const bytes =
      mode.toUpperCase() === 'B'
        ? Buffer.from(encoded.replace(/[^A-Za-z0-9+/=]/gu, ''), 'base64')
        : parseQuotedPrintable(encoded.replace(/_/gu, ' '));

    return decodeCharset(bytes, charset);
  });
}

/** 8bit-заголовки: байты пришли как latin1 — декодируем UTF-8/CP1251; RFC2047 тоже поддерживаем. */
function decodeLooseHeader(value: string): string {
  const decodedWords = decodeEncodedWords(value);

  if (/[^\u0000-\u00ff]/u.test(decodedWords)) return decodedWords;

  const bytes = Buffer.from(decodedWords, 'latin1');

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('windows-1251', { fatal: true }).decode(bytes);
    } catch {
      return decodedWords;
    }
  }
}

function parseHeaders(block: string): Map<string, string> {
  const headers = new Map<string, string>();
  const lines = block.split(/\r?\n/u);
  let current = '';

  for (const line of lines) {
    if (/^[ \t]/u.test(line) && current.length > 0) {
      headers.set(current, `${headers.get(current) ?? ''} ${line.trim()}`);
      continue;
    }
    const match = /^([^:]+):\s*(.*)$/u.exec(line);
    if (match !== null) {
      current = match[1]!.trim().toLowerCase();
      headers.set(current, match[2] ?? '');
    }
  }

  return headers;
}

function splitHeadersAndBody(raw: string): Part {
  const separator = raw.search(/\r?\n\r?\n/u);

  if (separator < 0) {
    return { headers: parseHeaders(raw), body: '' };
  }

  const bodyStart = raw[separator] === '\r' ? separator + 4 : separator + 2;

  return { headers: parseHeaders(raw.slice(0, separator)), body: raw.slice(bodyStart) };
}

interface ContentType {
  readonly type: string;
  readonly params: Readonly<Record<string, string>>;
}

function parseContentType(value: string | undefined): ContentType {
  if (value === undefined) return { type: 'text/plain', params: {} };
  const [typePart, ...rest] = value.split(';');
  const params: Record<string, string> = {};

  for (const raw of rest) {
    const match = /^\s*([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))\s*$/u.exec(raw);
    if (match !== null) {
      const parameterValue = (match[2] ?? match[3] ?? '').replace(/\\"/gu, '"').trim();
      params[match[1]!.toLowerCase()] = parameterValue;
    }
  }

  return { type: (typePart ?? 'text/plain').trim().toLowerCase(), params };
}

function sanitizeFilename(value: string): string {
  const cleaned = value
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/gu, '')
    .replace(/[\\/]+/gu, '_')
    .trim();

  if (cleaned.length === 0) failPriceFile('Вложение без корректного имени файла.');

  return cleaned.slice(0, 200);
}

class MailParser {
  private partsProcessed = 0;
  private readonly attachments: MailAttachment[] = [];

  constructor(private readonly raw: string) {}

  parse(): MailAttachment[] {
    const root = splitHeadersAndBody(this.raw);
    this.walk(root, 0);
    if (this.attachments.length > MAX_EMAIL_ATTACHMENTS) {
      failPriceFile(`В письме больше ${MAX_EMAIL_ATTACHMENTS} вложений.`);
    }

    return this.attachments;
  }

  private walk(part: Part, depth: number): void {
    this.partsProcessed += 1;

    if (this.partsProcessed > MAX_EMAIL_PARTS) {
      failPriceFile(`В MIME-письме больше ${MAX_EMAIL_PARTS} частей.`);
    }
    if (depth > MAX_EMAIL_DEPTH) {
      failPriceFile('MIME-письмо содержит слишком глубокую вложенность.');
    }

    const contentType = parseContentType(part.headers.get('content-type'));
    const disposition = parseContentType(part.headers.get('content-disposition'));
    const encoding = part.headers.get('content-transfer-encoding') ?? '7bit';

    if (contentType.type === 'multipart/encrypted') {
      failPriceFile('Зашифрованные MIME-письма не поддерживаются.');
    }

    if (contentType.type.startsWith('multipart/')) {
      const boundary = contentType.params['boundary'] ?? '';

      if (boundary.length === 0 || boundary.length > 200) {
        failPriceFile('MIME-письмо без корректного boundary.');
      }

      const segments = part.body.split(new RegExp(`--${boundary.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?:--)?[ \\t]*\\r?\\n`, 'gu'));

      for (const segment of segments) {
        if (segment.trim().length === 0) continue;
        this.walk(splitHeadersAndBody(segment.replace(/^(?:\r?\n)/u, '')), depth + 1);
      }

      return;
    }

    const filenameRaw = disposition.params['filename'] ?? contentType.params['name'] ?? '';
    const isAttachment = disposition.type === 'attachment' || filenameRaw.length > 0;

    if (contentType.type === 'message/rfc822') {
      failPriceFile('Вложенные письма (message/rfc822) не поддерживаются.');
    }

    if (!isAttachment) return;

    const filename = sanitizeFilename(decodeLooseHeader(filenameRaw));
    const content = decodeTransferEncoding(part.body, encoding);

    if (content.length === 0) failPriceFile(`Вложение «${filename}» пустое.`);
    if (content.length > MAX_ATTACHMENT_BYTES) {
      failPriceFile(`Вложение «${filename}» больше ${MAX_ATTACHMENT_BYTES / 1024 / 1024} МиБ.`);
    }

    this.attachments.push({
      filename,
      contentType: contentType.type,
      content,
    });
  }
}

/** Разбор .eml: заголовки/From/Subject/дата и MIME-вложения; HTML не исполняется. */
export function parseEml(raw: Buffer): ParsedMail {
  if (raw.length === 0) failPriceFile('Пустое MIME-письмо.');
  if (raw.length > MAX_EMAIL_BYTES) {
    throw new PriceFileError(`Письмо больше ${MAX_EMAIL_BYTES / 1024 / 1024} МиБ.`, 'EMAIL_TOO_LARGE');
  }

  const text = raw.toString('latin1');
  const root = splitHeadersAndBody(text);
  const fromRaw = decodeLooseHeader(root.headers.get('from') ?? '');
  const fromMatch = /([^\s<>"]+@[^\s<>"]+)/u.exec(fromRaw);
  const from = (fromMatch?.[1] ?? '').trim().toLowerCase();
  const subject = decodeLooseHeader(root.headers.get('subject') ?? '')
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 1_000);
  const dateHeader = root.headers.get('date');
  const date = dateHeader === undefined || dateHeader.trim().length === 0 ? null : new Date(dateHeader);
  const attachments = new MailParser(text).parse();

  return {
    from,
    subject,
    date: date !== null && !Number.isNaN(date.getTime()) ? date : null,
    attachments,
  };
}
