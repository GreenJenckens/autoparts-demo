import {
  PHOTO_MAX_BYTES,
  PHOTO_MIN_BYTES,
  PHOTO_MIN_DIMENSION,
  PHOTO_MAX_DIMENSION,
  PHOTO_MIME_TYPES,
  type PhotoMime,
} from './types';

export interface PhotoValidation {
  readonly ok: boolean;
  readonly mime?: PhotoMime;
  readonly width: number | null;
  readonly height: number | null;
  readonly reason?: string;
}

/** MIME по magic bytes (JPEG/PNG/WebP), без доверия заголовку Content-Type. */
export function detectPhotoMime(bytes: Buffer): PhotoMime | null {
  if (bytes.length === 0) return null;
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function pngDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24 || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function jpegDimensions(bytes: Buffer): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    if (marker === undefined) return null;
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    if (!Number.isFinite(length) || length < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += 2 + length;
  }
  return null;
}

function webpDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 30) return null;
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    const width = bytes.readUIntLE(24, 3) + 1;
    const height = bytes.readUIntLE(27, 3) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === 'VP8 ') {
    const width = bytes.readUInt16LE(26) & 0x3fff;
    const height = bytes.readUInt16LE(28) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

export function imageDimensions(bytes: Buffer, mime: PhotoMime): { width: number; height: number } | null {
  if (mime === 'image/png') return pngDimensions(bytes);
  if (mime === 'image/jpeg') return jpegDimensions(bytes);
  return webpDimensions(bytes);
}

/**
 * Валидация фото: https source_url, magic bytes, заявленный image/* MIME,
 * размер 10 КБ…10 МБ, минимум 200×200 (если размеры удалось прочитать).
 */
export function validatePhotoBytes(input: {
  readonly bytes: Buffer;
  readonly contentType: string;
  readonly sourceUrl: string;
}): PhotoValidation {
  const mime = detectPhotoMime(input.bytes);
  const dimensions = mime === null ? null : imageDimensions(input.bytes, mime);
  const width = dimensions?.width ?? null;
  const height = dimensions?.height ?? null;

  if (!input.sourceUrl.startsWith('https://')) {
    return { ok: false, width, height, reason: 'source_url должен быть https' };
  }
  if (mime === null) {
    return { ok: false, width, height, reason: 'Файл не является JPEG/PNG/WebP' };
  }
  const declared = input.contentType.toLowerCase();
  if (!(PHOTO_MIME_TYPES as readonly string[]).includes(mime) || !declared.startsWith('image/')) {
    return { ok: false, mime, width, height, reason: 'Некорректный Content-Type изображения' };
  }
  if (mime !== declared.split(';')[0]?.trim()) {
    return { ok: false, mime, width, height, reason: 'Content-Type не совпадает с содержимым' };
  }
  if (input.bytes.length < PHOTO_MIN_BYTES) {
    return { ok: false, mime, width, height, reason: 'Файл меньше 10 КБ' };
  }
  if (input.bytes.length > PHOTO_MAX_BYTES) {
    return { ok: false, mime, width, height, reason: 'Файл больше 10 МБ' };
  }
  if (width !== null && height !== null) {
    if (width < PHOTO_MIN_DIMENSION || height < PHOTO_MIN_DIMENSION) {
      return { ok: false, mime, width, height, reason: 'Изображение меньше 400×400' };
    }
    if (width > PHOTO_MAX_DIMENSION || height > PHOTO_MAX_DIMENSION) {
      return { ok: false, mime, width, height, reason: 'Сторона больше 6000 px' };
    }
    const ratio = width / height;
    if (ratio < 1 / 3 || ratio > 3) {
      return { ok: false, mime, width, height, reason: 'Недопустимое соотношение сторон (1:3…3:1)' };
    }
  }
  return { ok: true, mime, width, height };
}
