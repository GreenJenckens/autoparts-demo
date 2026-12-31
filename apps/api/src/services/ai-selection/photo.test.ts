import { once } from 'node:events';
import { createDeflate } from 'node:zlib';
import zlib from 'node:zlib';

import { AppError } from '@autopartsdemo/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import {
  AI_PHOTO_MAX_BASE64_LENGTH,
  AI_PHOTO_MAX_BYTES,
  AI_PHOTO_MAX_DIMENSION,
} from './config.js';
import { decodePhotoBase64, processPhoto, processPhotoBuffer } from './photo.js';

function crc32Of(data: Buffer): number {
  return ((zlib as unknown as { crc32(input: Buffer): number }).crc32(data) ?? 0) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32Of(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngIhdr(width: number, height: number): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8; // bit depth
  data[9] = 2; // truecolor
  data[10] = 0;
  data[11] = 0;
  data[12] = 0;
  return data;
}

async function createImage(
  width: number,
  height: number,
  format: 'jpeg' | 'png' | 'webp',
  options: { channels?: 3 | 4; background?: { r: number; g: number; b: number } } = {},
): Promise<Buffer> {
  let pipeline = sharp({
    create: {
      width,
      height,
      channels: options.channels ?? 3,
      background: options.background ?? { r: 190, g: 40, b: 40 },
    },
  });
  if (format === 'jpeg') return pipeline.jpeg({ quality: 80 }).toBuffer();
  if (format === 'png') return pipeline.png().toBuffer();
  return pipeline.webp({ quality: 80 }).toBuffer();
}

async function expectPhotoInvalid(run: () => unknown | Promise<unknown>, messagePart?: string): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe('AI_PHOTO_INVALID');
    expect(appError.statusCode).toBe(400);
    if (messagePart !== undefined) expect(appError.message).toContain(messagePart);
    return appError;
  }
  throw new Error('ожидалась ошибка AI_PHOTO_INVALID');
}

/** Валидный PNG с заявленными размерами и нулевыми пикселями (потоковый deflate, без огромного raw-буфера). */
async function createSolidPng(width: number, height: number): Promise<Buffer> {
  const ihdr = pngIhdr(width, height);
  const row = Buffer.alloc(1 + width * 3);
  const deflate = createDeflate({ level: 1 });
  const chunks: Buffer[] = [];
  deflate.on('data', (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<void>((resolve, reject) => {
    deflate.on('end', () => resolve());
    deflate.on('error', reject);
  });
  for (let y = 0; y < height; y += 1) {
    if (!deflate.write(row)) await once(deflate, 'drain');
  }
  deflate.end();
  await finished;
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', Buffer.concat(chunks)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('decodePhotoBase64: строгий base64 и лимит 8 МиБ', () => {
  it('декодирует корректный base64 и отклоняет пустой/некорректный/слишком длинный', () => {
    const original = Buffer.from('hello photo');
    expect(decodePhotoBase64(original.toString('base64'))).toEqual(original);

    for (const bad of ['', 'not base64!', 'data:image/png;base64,AAAA', 'AA AA', 'AAAA\n', 'AAA', '====']) {
      expect(() => decodePhotoBase64(bad), JSON.stringify(bad)).toThrow();
    }
    expect(() => decodePhotoBase64('A'.repeat(AI_PHOTO_MAX_BASE64_LENGTH + 4))).toThrow();
  });

  it('граница: base64 максимальной длины декодируется ровно в 8 МиБ, +1 байт уже не помещается', () => {
    expect(AI_PHOTO_MAX_BASE64_LENGTH).toBe(Math.ceil(AI_PHOTO_MAX_BYTES / 3) * 4);
    const exact = Buffer.alloc(AI_PHOTO_MAX_BYTES).toString('base64');
    expect(exact.length).toBe(AI_PHOTO_MAX_BASE64_LENGTH);
    expect(decodePhotoBase64(exact).length).toBe(AI_PHOTO_MAX_BYTES);
    // Такой же длины, но без паддинга, строка декодируется в 8 МиБ + 1 байт → отклоняется по decoded-лимиту.
    expect(() => decodePhotoBase64('A'.repeat(AI_PHOTO_MAX_BASE64_LENGTH))).toThrow();
    const tooBig = Buffer.alloc(AI_PHOTO_MAX_BYTES + 1).toString('base64');
    expect(tooBig.length).toBeLessThanOrEqual(AI_PHOTO_MAX_BASE64_LENGTH);
    expect(() => decodePhotoBase64(tooBig)).toThrow();
  });

  it('ошибки — AppError AI_PHOTO_INVALID 400 и не эхом повторяют вход', async () => {
    const marker = 'SECRET_PHOTO_MARKER';
    const error = await expectPhotoInvalid(() => decodePhotoBase64(`%%%${marker}`));
    expect(error.message).not.toContain(marker);
  });
});

describe('processPhoto: JPEG/PNG/WebP → JPEG в памяти', () => {
  for (const [format, mediaType] of [
    ['png', 'image/png'],
    ['jpeg', 'image/jpeg'],
    ['webp', 'image/webp'],
  ] as const) {
    it(`${format} → валидный JPEG, размеры сохраняются, base64 без data:-префикса`, async () => {
      const source = await createImage(32, 24, format);
      const result = await processPhoto({ mediaType, dataBase64: source.toString('base64') });

      const output = Buffer.from(result.base64, 'base64');
      expect(result.byteLength).toBe(output.length);
      expect(output.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      expect(result.base64.startsWith('data:')).toBe(false);

      const meta = await sharp(output).metadata();
      expect(meta.format).toBe('jpeg');
      expect(meta.width).toBe(32);
      expect(meta.height).toBe(24);
      expect(result.width).toBe(32);
      expect(result.height).toBe(24);
    });
  }

  it('уменьшает только большие изображения до 1800px по длинной стороне и не увеличивает маленькие', async () => {
    const big = await createImage(2400, 1200, 'jpeg');
    const bigResult = await processPhotoBuffer(big, 'image/jpeg');
    expect(Math.max(bigResult.width, bigResult.height)).toBe(AI_PHOTO_MAX_DIMENSION);
    expect(bigResult.width).toBe(1800);
    expect(bigResult.height).toBe(900);
    const bigMeta = await sharp(Buffer.from(bigResult.base64, 'base64')).metadata();
    expect(bigMeta).toMatchObject({ format: 'jpeg', width: 1800, height: 900 });

    const small = await createImage(120, 60, 'png');
    const smallResult = await processPhotoBuffer(small, 'image/png');
    expect(smallResult.width).toBe(120);
    expect(smallResult.height).toBe(60);
  });

  it('удаляет EXIF/XMP (в т.ч. маркер) и применяет auto-orientation', async () => {
    const marker = 'EXIF-MARKER-12345';
    const withExif = await sharp({ create: { width: 40, height: 20, channels: 3, background: { r: 10, g: 20, b: 30 } } })
      .jpeg({ quality: 85 })
      .withExif({ IFD0: { Copyright: marker, Software: 'AutoPartsDemoTest' } })
      .toBuffer();
    expect(withExif.includes(Buffer.from(marker))).toBe(true);

    const processed = await processPhotoBuffer(withExif, 'image/jpeg');
    const output = Buffer.from(processed.base64, 'base64');
    expect(output.includes(Buffer.from(marker))).toBe(false);
    const meta = await sharp(output).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.orientation).toBeUndefined();

    const rotatedSource = await sharp({
      create: { width: 40, height: 20, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .jpeg({ quality: 85 })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const rotated = await processPhotoBuffer(rotatedSource, 'image/jpeg');
    expect(rotated.width).toBe(20);
    expect(rotated.height).toBe(40);
    expect((await sharp(Buffer.from(rotated.base64, 'base64')).metadata()).orientation).toBeUndefined();
  });

  it('прозрачность PNG заливается белым (flatten), без альфа-канала', async () => {
    const transparentPng = await sharp({
      create: { width: 8, height: 8, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const result = await processPhotoBuffer(transparentPng, 'image/png');
    const { data, info } = await sharp(Buffer.from(result.base64, 'base64'))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(3);
    for (let index = 0; index < data.length; index += 1) {
      expect(data[index]).toBeGreaterThanOrEqual(250);
    }
  });

  it('неизвестный/неподдерживаемый mediaType и неверные типы полей → AI_PHOTO_INVALID 400', async () => {
    const png = (await createImage(8, 8, 'png')).toString('base64');
    for (const mediaType of ['image/gif', 'image/svg+xml', 'image/heic', 'image/avif', '', 'text/plain', 123, null]) {
      await expectPhotoInvalid(() => processPhoto({ mediaType, dataBase64: png }));
    }
    await expectPhotoInvalid(() => processPhoto({ mediaType: 'image/png', dataBase64: 123 }));
    await expectPhotoInvalid(() => processPhoto({ mediaType: 'image/png', dataBase64: '' }));
  });

  it('формат содержимого обязан совпадать с заявленным mediaType (магические байты, не имя)', async () => {
    const png = await createImage(8, 8, 'png');
    const webp = await createImage(8, 8, 'webp');
    const jpeg = await createImage(8, 8, 'jpeg');
    await expectPhotoInvalid(() => processPhotoBuffer(png, 'image/jpeg'), 'не совпадает');
    await expectPhotoInvalid(() => processPhotoBuffer(png, 'image/webp'), 'не совпадает');
    await expectPhotoInvalid(() => processPhotoBuffer(webp, 'image/png'), 'не совпадает');
    await expectPhotoInvalid(() => processPhotoBuffer(jpeg, 'image/webp'), 'не совпадает');
  });

  it('SVG, GIF, HEIC/ISO-BMFF и мусор отклоняются даже под видом разрешённого mediaType', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="red"/></svg>',
    );
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(24)]);

    for (const mediaType of ['image/png', 'image/jpeg', 'image/webp'] as const) {
      await expectPhotoInvalid(() => processPhoto({ mediaType, dataBase64: svg.toString('base64') }));
      await expectPhotoInvalid(() => processPhoto({ mediaType, dataBase64: gif.toString('base64') }));
      await expectPhotoInvalid(() => processPhoto({ mediaType, dataBase64: heic.toString('base64') }));
      await expectPhotoInvalid(() =>
        processPhoto({ mediaType, dataBase64: Buffer.from('plain text, not an image').toString('base64') }),
      );
    }
  });

  it('анимированный WebP (несколько страниц) отклоняется', async () => {
    const frameA = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 255, g: 0, b: 0 } } })
      .png()
      .toBuffer();
    const frameB = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 0, g: 0, b: 255 } } })
      .png()
      .toBuffer();
    const animated = await sharp([frameA, frameB], { join: { animated: true } })
      .webp({ delay: [100, 100] })
      .toBuffer();
    expect((await sharp(animated).metadata()).pages).toBeGreaterThan(1);

    await expectPhotoInvalid(() => processPhotoBuffer(animated, 'image/webp'), 'Анимированные');
  });

  it('APNG (acTL до IDAT) отклоняется, хотя sharp может не выставлять pages', async () => {
    const png = await createImage(12, 8, 'png');
    const acTLData = Buffer.alloc(8);
    acTLData.writeUInt32BE(2, 0); // num_frames
    acTLData.writeUInt32BE(0, 4); // num_plays
    // signature(8) + IHDR chunk (12 + 13 = 25) = 33
    const apng = Buffer.concat([png.subarray(0, 33), pngChunk('acTL', acTLData), png.subarray(33)]);
    expect(apng.includes(Buffer.from('acTL'))).toBe(true);
    await expectPhotoInvalid(() => processPhotoBuffer(apng, 'image/png'), 'Анимированные');
  });

  it('pixel-bomb: PNG с заявленными 10000×10000 (46 МБ) и валидный PNG 7100×7100 (>50 Мп) → 400 без падения', async () => {
    const headerOnlyBomb = Buffer.concat([
      PNG_SIGNATURE,
      pngChunk('IHDR', pngIhdr(10_000, 10_000)),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
    await expectPhotoInvalid(() => processPhotoBuffer(headerOnlyBomb, 'image/png'));

    const validButTooManyPixels = await createSolidPng(7_100, 7_100);
    expect(validButTooManyPixels.length).toBeLessThan(2 * 1024 * 1024);
    await expectPhotoInvalid(() => processPhotoBuffer(validButTooManyPixels, 'image/png'));
  });

  it('ошибки sharp не раскрывают внутренние детали/входные данные', async () => {
    const marker = 'SECRET_SOURCE_MARKER';
    const broken = Buffer.concat([await createImage(8, 8, 'png').then((png) => png.subarray(0, 30)), Buffer.from(marker)]);
    const error = await expectPhotoInvalid(() =>
      processPhoto({ mediaType: 'image/png', dataBase64: broken.toString('base64') }),
    );
    expect(error.message).not.toContain(marker);
    expect(error.message).not.toContain(broken.toString('base64').slice(0, 24));
  });

  it('результат — именно JPEG (mozjpeg q82), пригодный для data:image/jpeg;base64', async () => {
    const source = await createImage(64, 48, 'png');
    const result = await processPhoto({ mediaType: 'image/png', dataBase64: source.toString('base64') });
    const meta = await sharp(Buffer.from(result.base64, 'base64')).metadata();
    expect(meta.format).toBe('jpeg');
    // исходный PNG не отправляется как есть: JPEG-байты отличаются от исходника
    expect(Buffer.from(result.base64, 'base64').equals(source)).toBe(false);
  });
});
