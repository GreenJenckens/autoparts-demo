import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { applyAvitoWatermark, resetAvitoWatermarkCache } from './watermark.js';

describe('Avito watermark', () => {
  it('накладывает марку и отдаёт JPEG', async () => {
    resetAvitoWatermarkCache();
    const input = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer();

    const output = await applyAvitoWatermark(input);
    const meta = await sharp(output).metadata();

    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(800);
    expect(meta.height).toBe(600);
    expect(output.length).toBeGreaterThan(0);
  });

  it('не раздувает слишком маленькие фото', async () => {
    resetAvitoWatermarkCache();
    const input = await sharp({
      create: { width: 40, height: 40, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer();
    const output = await applyAvitoWatermark(input);
    expect(output.equals(input)).toBe(true);
  });
});
