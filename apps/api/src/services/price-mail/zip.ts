import { inflateRawSync } from 'node:zlib';

import { failPriceFile } from '../price-import/limits.js';

export const MAX_ZIP_FILES = 50;
export const MAX_ZIP_UNPACKED_BYTES = 64 * 1024 * 1024;

export interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);

  for (let value = 0; value < 256; value += 1) {
    let crc = value;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    table[value] = crc >>> 0;
  }

  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;

  for (const byte of bytes) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!;
  }

  return (crc ^ 0xffffffff) >>> 0;
}

interface CentralEntry {
  readonly name: string;
  readonly compression: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localOffset: number;
}

function findEndOfCentralDirectory(bytes: Buffer): number {
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65_557); index -= 1) {
    if (bytes.readUInt32LE(index) === 0x06054b50 && index + 22 + bytes.readUInt16LE(index + 20) === bytes.length) {
      return index;
    }
  }

  return -1;
}

function safeEntryName(name: string): string {
  if (
    name.length === 0 ||
    name.length > 255 ||
    /(^\/|^[a-zA-Z]:|\\|(?:^|\/)\.\.(?:\/|$))/u.test(name) ||
    /[\u0000-\u001f\u007f]/u.test(name)
  ) {
    failPriceFile('ZIP содержит недопустимое имя файла (пути/абсолютные имена запрещены).');
  }

  return name;
}

/** Разбор ZIP: только stored/deflate, без шифрования/ZIP64/вложенных архивов, CRC и лимиты. */
export function extractZipEntries(bytes: Buffer): readonly ZipEntry[] {
  const end = findEndOfCentralDirectory(bytes);

  if (end < 0) failPriceFile('ZIP повреждён или обрывается (нет каталога).');
  if (bytes.readUInt16LE(end + 4) !== 0 || bytes.readUInt16LE(end + 6) !== 0) {
    failPriceFile('Многочастные ZIP не поддерживаются.');
  }

  const entriesCount = bytes.readUInt16LE(end + 10);
  const centralSize = bytes.readUInt32LE(end + 12);
  const centralOffset = bytes.readUInt32LE(end + 16);

  if (entriesCount === 0) failPriceFile('ZIP пуст.');
  if (entriesCount > MAX_ZIP_FILES) failPriceFile(`В ZIP больше ${MAX_ZIP_FILES} файлов.`);
  if (centralOffset + centralSize > end) failPriceFile('ZIP повреждён: каталог вне файла.');

  const entries: CentralEntry[] = [];
  let position = centralOffset;

  for (let index = 0; index < entriesCount; index += 1) {
    if (position + 46 > end || bytes.readUInt32LE(position) !== 0x02014b50) {
      failPriceFile('ZIP повреждён: неверный каталог.');
    }

    const flags = bytes.readUInt16LE(position + 8);
    const compression = bytes.readUInt16LE(position + 10);
    const crc = bytes.readUInt32LE(position + 16);
    const compressedSize = bytes.readUInt32LE(position + 20);
    const uncompressedSize = bytes.readUInt32LE(position + 24);
    const nameLength = bytes.readUInt16LE(position + 28);
    const extraLength = bytes.readUInt16LE(position + 30);
    const commentLength = bytes.readUInt16LE(position + 32);
    const localOffset = bytes.readUInt32LE(position + 42);
    const name = bytes.subarray(position + 46, position + 46 + nameLength).toString('utf8');

    if (flags & 0x1) failPriceFile('Зашифрованные ZIP не поддерживаются.');
    if (![0, 8].includes(compression)) failPriceFile('ZIP использует неподдерживаемый метод сжатия.');
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      failPriceFile('ZIP64 не поддерживается.');
    }

    const safeName = safeEntryName(name);
    if (safeName.endsWith('/')) {
      position += 46 + nameLength + extraLength + commentLength;
      continue;
    }
    if (/\.(?:zip|zipx|7z|rar)$/iu.test(safeName)) {
      failPriceFile('Вложенные архивы в ZIP не поддерживаются.');
    }

    entries.push({ name: safeName, compression, crc, compressedSize, uncompressedSize, localOffset });
    position += 46 + nameLength + extraLength + commentLength;
  }

  const totalUnpacked = entries.reduce((sum, entry) => sum + entry.uncompressedSize, 0);

  if (totalUnpacked > MAX_ZIP_UNPACKED_BYTES) {
    failPriceFile(`Распакованный ZIP больше ${MAX_ZIP_UNPACKED_BYTES / 1024 / 1024} МиБ.`);
  }
  if (totalUnpacked > Math.max(1024 * 1024, bytes.length * 100)) {
    failPriceFile('ZIP имеет подозрительно высокую степень сжатия.');
  }

  const result: ZipEntry[] = [];

  for (const entry of entries) {
    if (entry.localOffset + 30 > bytes.length || bytes.readUInt32LE(entry.localOffset) !== 0x04034b50) {
      failPriceFile('ZIP повреждён: неверный локальный заголовок.');
    }

    const localNameLength = bytes.readUInt16LE(entry.localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(entry.localOffset + 28);
    const dataStart = entry.localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);

    if (compressed.length !== entry.compressedSize) failPriceFile('ZIP обрывается внутри файла.');

    let data: Buffer;

    if (entry.compression === 0) {
      data = Buffer.from(compressed);
    } else {
      try {
        data = inflateRawSync(compressed, { maxOutputLength: MAX_ZIP_UNPACKED_BYTES + 1 });
      } catch {
        failPriceFile('Не удалось распаковать файл ZIP.');
      }
    }

    if (data.length !== entry.uncompressedSize) {
      failPriceFile('Размер распакованного файла ZIP не совпадает с каталогом.');
    }
    if (crc32(data) !== entry.crc) failPriceFile('Контрольная сумма CRC файла ZIP не совпадает.');

    result.push({ name: entry.name, data });
  }

  return result;
}
