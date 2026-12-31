import { describe, expect, it } from 'vitest';

import { benchmarkLargeXlsx } from './bench-large-xlsx.js';

const bigTest = process.env['PRICE_IMPORT_BIG_XLSX'] === '1' ? it : it.skip;

describe('large XLSX (manual/slow)', () => {
  bigTest(
    '100k строк: bounded preview + полный поток укладываются в 800 MiB RSS',
    async () => {
      const result = await benchmarkLargeXlsx(99_999);

      expect(result.previewScannedRows).toBeLessThanOrEqual(51);
      expect(result.importRows).toBe(result.rows);
      expect(result.peakRssMb).toBeLessThan(800);
    },
    180_000,
  );
});
