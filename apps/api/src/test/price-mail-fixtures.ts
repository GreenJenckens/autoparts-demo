/**
 * Синтетические .eml/ZIP для тестов и live fake-инстанса 10F2.
 * Только in-memory, без сети.
 */

export interface EmlAttachment {
  readonly filename: string;
  readonly content: Buffer;
  readonly contentType?: string;
}

export function buildEml(options: {
  readonly from: string;
  readonly subject: string;
  readonly date?: Date;
  readonly attachments?: readonly EmlAttachment[];
  readonly htmlBody?: string;
}): Buffer {
  const attachments = options.attachments ?? [];
  const boundary = 'pulse-mail-boundary-10f2';
  const lines: string[] = [
    `From: ${options.from}`,
    `To: prices@autoparts-demo.invalid`,
    `Subject: ${options.subject}`,
    `Date: ${(options.date ?? new Date('2026-11-08T10:00:00Z')).toUTCString()}`,
    'MIME-Version: 1.0',
  ];

  if (attachments.length === 0) {
    lines.push('Content-Type: text/plain; charset=utf-8', '', 'Нет вложений.');
  } else {
    lines.push(`Content-Type: multipart/mixed; boundary="${boundary}"`, '');
    lines.push('--' + boundary);

    const body = options.htmlBody ?? 'Синтетическое письмо с прайсом.';
    lines.push(
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 7bit',
      '',
      body,
    );

    for (const attachment of attachments) {
      lines.push(
        '--' + boundary,
        `Content-Type: ${attachment.contentType ?? 'application/octet-stream'}; name="${attachment.filename}"`,
        `Content-Disposition: attachment; filename="${attachment.filename}"`,
        'Content-Transfer-Encoding: base64',
        '',
        attachment.content.toString('base64').replace(/.{1,76}/gu, (line) => `${line}\r\n`),
      );
    }

    lines.push('--' + boundary + '--', '');
  }

  return Buffer.from(lines.join('\r\n'), 'utf8');
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;

  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }

  return (crc ^ 0xffffffff) >>> 0;
}

/** Минимальный stored-ZIP (без сжатия) для тестов одного/двух файлов. */
export function buildStoredZip(entries: readonly { name: string; content: Buffer }[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.content);
    const local = Buffer.alloc(30);

    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.content.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, name, entry.content);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.content.length, 20);
    central.writeUInt32LE(entry.content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += 30 + name.length + entry.content.length;
  }

  const centralOffset = offset;
  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(centralOffset, 16);

  return Buffer.concat([...localParts, central, end]);
}

export const PRICE_CSV = Buffer.from(
  [
    'Артикул;Бренд;Цена',
    'MAIL-1;BOSCH;1234.56',
    'MAIL-2;MANN;999.90',
  ].join('\r\n'),
  'utf8',
);
