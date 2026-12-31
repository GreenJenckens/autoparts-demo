import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * TOTP (RFC 6238) без внешних зависимостей.
 *
 * Секрет — base32 без padding; код — 6 цифр, шаг 30 секунд. Проверка принимает
 * соседние шаги (±1) на случай дрейфа часов; сравнение — constant-time.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const TOTP_DEFAULT_DIGITS = 6;
export const TOTP_DEFAULT_STEP_SECONDS = 30;
export const TOTP_DEFAULT_WINDOW = 1;

export function encodeBase32(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;

    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
}

export function decodeBase32(input: string): Buffer {
  const normalized = input.trim().toUpperCase().replace(/=+$/u, '');

  if (normalized.length === 0 || /[^A-Z2-7]/u.test(normalized)) {
    throw new Error('Некорректный base32-секрет TOTP');
  }

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const character of normalized) {
    const index = BASE32_ALPHABET.indexOf(character);
    value = (value << 5) | index;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

export function generateTotpSecret(bytes = 20): string {
  return encodeBase32(randomBytes(bytes));
}

export function hotp(secret: string, counter: bigint, digits = TOTP_DEFAULT_DIGITS): string {
  const key = decodeBase32(secret);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(counter);

  const digest = createHmac('sha1', key).update(message).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;

  return String(binary % 10 ** digits).padStart(digits, '0');
}

export function generateTotp(
  secret: string,
  options: { stepSeconds?: number; digits?: number; now?: number } = {},
): string {
  const stepSeconds = options.stepSeconds ?? TOTP_DEFAULT_STEP_SECONDS;
  const digits = options.digits ?? TOTP_DEFAULT_DIGITS;
  const now = options.now ?? Date.now();
  const counter = BigInt(Math.floor(now / 1000 / stepSeconds));

  return hotp(secret, counter, digits);
}

/**
 * Возвращает фактически совпавший временной шаг TOTP или null.
 * Шаг нужен вызывающему, чтобы атомарно запретить повторное использование
 * кода из соседнего окна (а не только текущего).
 */
export function findTotpStep(
  secret: string,
  code: string,
  options: { stepSeconds?: number; digits?: number; window?: number; now?: number } = {},
): number | null {
  const stepSeconds = options.stepSeconds ?? TOTP_DEFAULT_STEP_SECONDS;
  const digits = options.digits ?? TOTP_DEFAULT_DIGITS;
  const window = options.window ?? TOTP_DEFAULT_WINDOW;
  const now = options.now ?? Date.now();
  const normalized = code.trim().replace(/\s+/gu, '');

  if (!new RegExp(`^\\d{${digits}}$`, 'u').test(normalized)) {
    return null;
  }

  const current = BigInt(Math.floor(now / 1000 / stepSeconds));
  const provided = Buffer.from(normalized, 'utf8');
  let matchedStep: number | null = null;

  for (let offset = -window; offset <= window; offset += 1) {
    const step = current + BigInt(offset);
    const candidate = Buffer.from(hotp(secret, step, digits), 'utf8');
    if (candidate.length === provided.length && timingSafeEqual(candidate, provided)) {
      matchedStep = Number(step);
    }
  }

  return matchedStep;
}

export function verifyTotp(
  secret: string,
  code: string,
  options: { stepSeconds?: number; digits?: number; window?: number; now?: number } = {},
): boolean {
  return findTotpStep(secret, code, options) !== null;
}

export function buildOtpauthUrl(params: {
  readonly issuer: string;
  readonly account: string;
  readonly secret: string;
  readonly digits?: number;
  readonly stepSeconds?: number;
}): string {
  const label = `${encodeURIComponent(params.issuer)}:${encodeURIComponent(params.account)}`;
  const query = new URLSearchParams({
    secret: params.secret,
    issuer: params.issuer,
    algorithm: 'SHA1',
    digits: String(params.digits ?? TOTP_DEFAULT_DIGITS),
    period: String(params.stepSeconds ?? TOTP_DEFAULT_STEP_SECONDS),
  });

  return `otpauth://totp/${label}?${query.toString()}`;
}

/** Одноразовые коды восстановления: 8 кодов вида `xxxxx-xxxxx` (40 бит энтропии). */
export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];

  for (let index = 0; index < count; index += 1) {
    const hex = randomBytes(5).toString('hex').toUpperCase();
    codes.push(`${hex.slice(0, 5)}-${hex.slice(5)}`);
  }

  return codes;
}
