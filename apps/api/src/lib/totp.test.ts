import { describe, expect, it } from 'vitest';

import {
  buildOtpauthUrl,
  decodeBase32,
  encodeBase32,
  generateRecoveryCodes,
  generateTotp,
  generateTotpSecret,
  verifyTotp,
} from './totp.js';

// RFC 6238, SHA-1, 8 digits; secret "12345678901234567890".
const RFC_SECRET = encodeBase32(Buffer.from('12345678901234567890', 'ascii'));

describe('TOTP (RFC 6238)', () => {
  it('кодирует/декодирует base32', () => {
    expect(decodeBase32(RFC_SECRET).toString('ascii')).toBe('12345678901234567890');
    expect(encodeBase32(Buffer.from('hello'))).toBe('NBSWY3DP');
  });

  it('совпадает с векторами RFC 6238', () => {
    const vectors: [number, string][] = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
      [20000000000, '65353130'],
    ];

    for (const [seconds, expected] of vectors) {
      expect(generateTotp(RFC_SECRET, { digits: 8, now: seconds * 1000 })).toBe(expected);
    }
  });

  it('проверяет текущий и соседние шаги, отклоняет мусор', () => {
    const now = 1_700_000_000_000;
    const code = generateTotp('JBSWY3DPEHPK3PXP', { now });

    expect(verifyTotp('JBSWY3DPEHPK3PXP', code, { now })).toBe(true);
    expect(verifyTotp('JBSWY3DPEHPK3PXP', code, { now: now + 30_000 })).toBe(true);
    expect(verifyTotp('JBSWY3DPEHPK3PXP', code, { now: now + 90_000 })).toBe(false);
    expect(verifyTotp('JBSWY3DPEHPK3PXP', '000000', { now: now + 90_000 })).toBe(false);
    expect(verifyTotp('JBSWY3DPEHPK3PXP', 'abc', { now })).toBe(false);
  });

  it('строит otpauth URL и recovery-коды', () => {
    const secret = generateTotpSecret();
    const url = new URL(buildOtpauthUrl({ issuer: 'AutoPartsDemo', account: 'owner@example.test', secret }));

    expect(url.protocol).toBe('otpauth:');
    expect(url.searchParams.get('secret')).toBe(secret);
    expect(url.searchParams.get('issuer')).toBe('AutoPartsDemo');
    expect(generateRecoveryCodes()).toHaveLength(8);
    expect(generateRecoveryCodes()[0]).toMatch(/^[0-9A-F]{5}-[0-9A-F]{5}$/u);
  });
});
