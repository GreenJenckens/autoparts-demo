import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

let watermarkAsset: Promise<Buffer> | null = null;

const moduleDir = dirname(fileURLToPath(import.meta.url));
const assetPath = resolve(moduleDir, '../../..', 'assets', 'avito-watermark.png');

function loadWatermark(): Promise<Buffer> {
  watermarkAsset ??= readFile(assetPath);
  return watermarkAsset;
}

/**
 * Накладывает фирменную марку «AutoParts Demo» на фото, которое отдаётся Авито.
 * Марка ставится в правый нижний угол, размер — 28% ширины, но не больше 360 px
 * и не меньше 96 px. Исходное фото не хранится в изменённом виде.
 */
export async function applyAvitoWatermark(input: Buffer): Promise<Buffer> {
  const source = sharp(input, { failOn: 'none', animated: false }).rotate();
  const metadata = await source.metadata();
  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;

  if (width < 80 || height < 80) return input;

  const markWidth = Math.max(96, Math.min(360, Math.round(width * 0.28)));
  const mark = await sharp(await loadWatermark())
    .resize({ width: markWidth, withoutEnlargement: false })
    .png()
    .toBuffer();
  const markMetadata = await sharp(mark).metadata();
  const margin = Math.max(8, Math.round(width * 0.018));
  const left = Math.max(0, width - markWidth - margin);
  const top = Math.max(0, height - (markMetadata.height ?? 0) - margin);

  return source
    .flatten({ background: '#ffffff' })
    .composite([{ input: mark, left, top }])
    .jpeg({ quality: 86, mozjpeg: true })
    .toBuffer();
}

/** Тестовый сброс кэша ассета; нужен только unit-тестам. */
export function resetAvitoWatermarkCache(): void {
  watermarkAsset = null;
}
