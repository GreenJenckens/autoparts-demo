/**
 * Фото СТС для ИИ-подбора: строгая валидация base64 и безопасная подготовка sharp.
 *
 * Оригинал не пишется на диск и не логируется. На выходе — JPEG до 1800px,
 * авто-ориентация по EXIF, белая подложка вместо прозрачности, без EXIF/GPS
 * (sharp по умолчанию не переносит метаданные).
 */
import { AppError } from '@autopartsdemo/core';
import sharp from 'sharp';

import {
  AI_PHOTO_JPEG_QUALITY,
  AI_PHOTO_MAX_BASE64_LENGTH,
  AI_PHOTO_MAX_BYTES,
  AI_PHOTO_MAX_DIMENSION,
  AI_PHOTO_MAX_INPUT_PIXELS,
  AI_PHOTO_MEDIA_TYPES,
  type AiPhotoMediaType,
} from './config.js';

function isBase64DataChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    (code >= 48 && code <= 57) || // 0-9
    code === 43 || // +
    code === 47 // /
  );
}

/**
 * Строгий канонический base64 без больших regex: линейный проход по символам
 * (regex с вложенным квантификатором на строке ~11 МБ переполнял стек JS).
 * Возвращает null для невалидной строки; пустой Buffer не считается валидным фото.
 */
function decodeStrictBase64(value: string): Buffer | null {
  const length = value.length;
  if (length === 0 || length % 4 !== 0) return null;

  let padding = 0;
  if (value.charCodeAt(length - 1) === 61 /* = */) {
    padding = 1;
    if (value.charCodeAt(length - 2) === 61) padding = 2;
  }
  const dataEnd = length - padding;
  for (let index = 0; index < dataEnd; index += 1) {
    if (!isBase64DataChar(value.charCodeAt(index))) return null;
  }

  const buffer = Buffer.from(value, 'base64');
  // Каноническая перекодировка отсекает мусорные/недостающие паддинги и ненулевые хвостовые биты.
  if (buffer.toString('base64') !== value) return null;
  return buffer;
}

const MEDIA_TYPE_FORMAT: Readonly<Record<AiPhotoMediaType, string>> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ANIMATION_ERROR = 'Анимированные изображения не поддерживаются. Загрузите обычное фото.';
const FORMAT_MISMATCH_ERROR =
  'Формат изображения не совпадает с заявленным типом. Загрузите фото в формате JPEG, PNG или WebP.';

/**
 * Дешёвая проверка магических байт до передачи буфера в sharp: SVG/GIF/HEIC/мусор
 * под видом JPEG/PNG/WebP отсекаются, не доходя до декодера libvips.
 */
function matchesDeclaredMagic(buffer: Buffer, mediaType: AiPhotoMediaType): boolean {
  if (mediaType === 'image/jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mediaType === 'image/png') {
    return buffer.length >= PNG_SIGNATURE.length && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
  }
  return (
    buffer.length >= 12 &&
    buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WEBP'
  );
}

/**
 * APNG: sharp/libvips может не выставить pages для PNG с чанком acTL, поэтому
 * проверяем структуру PNG сами — acTL до IDAT означает анимацию.
 */
function isAnimatedPng(buffer: Buffer): boolean {
  if (buffer.length < 20 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    if (type === 'acTL') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    const next = offset + 12 + length;
    if (next <= offset || next > buffer.length) return false;
    offset = next;
  }
  return false;
}

function photoInvalid(message: string): AppError {
  return new AppError('AI_PHOTO_INVALID', message, 400);
}

/**
 * Декодирует base64 (без префикса `data:...;base64,`) и проверяет лимит 8 МиБ.
 * Все ошибки — 400 AI_PHOTO_INVALID с понятным русским текстом.
 */
export function decodePhotoBase64(dataBase64: string): Buffer {
  if (dataBase64.length === 0) {
    throw photoInvalid('Фото не передано. Прикрепите снимок СТС.');
  }
  if (dataBase64.length > AI_PHOTO_MAX_BASE64_LENGTH) {
    throw photoInvalid('Фото слишком большое: максимальный размер — 8 МБ.');
  }
  const buffer = decodeStrictBase64(dataBase64);
  if (buffer === null) {
    throw photoInvalid('Некорректный формат фото: ожидается base64 без префикса data:.');
  }

  if (buffer.length === 0) {
    throw photoInvalid('Фото пустое. Прикрепите снимок СТС.');
  }
  if (buffer.length > AI_PHOTO_MAX_BYTES) {
    throw photoInvalid('Фото слишком большое: максимальный размер — 8 МБ.');
  }

  return buffer;
}

export interface ProcessedPhoto {
  /** Готовый JPEG (base64, без префикса data:) для image_url DeepSeek. */
  readonly base64: string;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
}

export interface PhotoInput {
  readonly mediaType: unknown;
  readonly dataBase64: unknown;
}

/** Валидирует поля image из JSON и готовит JPEG для DeepSeek. */
export async function processPhoto(input: PhotoInput): Promise<ProcessedPhoto> {
  const mediaTypeRaw = typeof input.mediaType === 'string' ? input.mediaType.trim().toLowerCase() : '';
  if (!(AI_PHOTO_MEDIA_TYPES as readonly string[]).includes(mediaTypeRaw)) {
    throw photoInvalid('Формат фото не поддерживается. Загрузите изображение JPEG, PNG или WebP.');
  }
  if (typeof input.dataBase64 !== 'string') {
    throw photoInvalid('Фото не передано. Прикрепите снимок СТС.');
  }

  return processPhotoBuffer(decodePhotoBase64(input.dataBase64), mediaTypeRaw as AiPhotoMediaType);
}

/** Подготовка уже декодированного буфера (отдельно — для юнит-тестов). */
export async function processPhotoBuffer(buffer: Buffer, mediaType: AiPhotoMediaType): Promise<ProcessedPhoto> {
  try {
    if (!matchesDeclaredMagic(buffer, mediaType)) {
      throw photoInvalid(FORMAT_MISMATCH_ERROR);
    }
    if (isAnimatedPng(buffer)) {
      throw photoInvalid(ANIMATION_ERROR);
    }
    const image = sharp(buffer, {
      limitInputPixels: AI_PHOTO_MAX_INPUT_PIXELS,
      animated: false,
      sequentialRead: true,
      // Для недоверенных файлов sharp рекомендует самый строгий уровень 'warning':
      // ошибки и предупреждения декодирования (в т.ч. обрезанные файлы) → 400.
      failOn: 'warning',
    });
    const meta = await image.metadata();

    const expectedFormat = MEDIA_TYPE_FORMAT[mediaType];
    const allowedFormats: readonly string[] = Object.values(MEDIA_TYPE_FORMAT);
    if (meta.format === undefined || !allowedFormats.includes(meta.format)) {
      throw photoInvalid('Формат изображения не поддерживается. Загрузите фото в формате JPEG, PNG или WebP.');
    }
    if (meta.format !== expectedFormat) {
      throw photoInvalid(FORMAT_MISMATCH_ERROR);
    }

    const pages = typeof meta.pages === 'number' ? meta.pages : 1;
    if (pages > 1) {
      throw photoInvalid(ANIMATION_ERROR);
    }

    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    if (width < 1 || height < 1) {
      throw photoInvalid('Не удалось определить размер изображения. Загрузите другое фото.');
    }
    if (width * height > AI_PHOTO_MAX_INPUT_PIXELS) {
      throw photoInvalid('Слишком большое разрешение фото. Уменьшите изображение и попробуйте снова.');
    }

    const output = await image
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize({
        width: AI_PHOTO_MAX_DIMENSION,
        height: AI_PHOTO_MAX_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: AI_PHOTO_JPEG_QUALITY, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });

    return {
      base64: output.data.toString('base64'),
      byteLength: output.data.length,
      width: output.info.width,
      height: output.info.height,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    // Никаких деталей sharp/буфера наружу и в лог — только безопасный русский текст.
    throw photoInvalid('Не удалось прочитать изображение. Загрузите корректный файл JPEG, PNG или WebP.');
  }
}
