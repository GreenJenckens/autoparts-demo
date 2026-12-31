import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PROFILE,
  DEFAULT_RETAIL_MARKUP_BP,
  DEFAULT_ROUNDING,
} from './catalog-settings.js';

describe('DEFAULT_PROFILE: розничная наценка 14%', () => {
  it('наценка 1400 bp, fixed 0, rounding none (half-up до копейки)', () => {
    expect(DEFAULT_RETAIL_MARKUP_BP).toBe(1_400);
    expect(DEFAULT_ROUNDING).toBe('none');
    expect(DEFAULT_PROFILE).toEqual({
      name: 'Базовая',
      markupBp: 1_400,
      fixedKopecks: 0,
      rounding: 'none',
      isDefault: true,
    });
  });
});
