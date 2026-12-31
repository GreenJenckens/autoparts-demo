import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** SHA-256 в hex — так в БД хранятся хэши токенов сессий/приглашений. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Криптостойкий случайный токен (по умолчанию 32 байта → 43 символа base64url). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Сравнение строк за постоянное время (защита CSRF-токена от timing-атак). */
export function timingSafeEqualStrings(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
}
