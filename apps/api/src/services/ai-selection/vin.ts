/**
 * VIN для ИИ-подбора: нормализация и маска.
 * Полный VIN никогда не возвращается в ответе клиенту и не логируется.
 */

const VIN_PATTERN = /^[A-HJ-NPR-Z0-9]{17}$/u;

/**
 * Нормализует VIN: trim, верхний регистр, удаление пробельных символов.
 * Возвращает null, если после нормализации это не 17 символов латиницы/цифр
 * без I, O и Q (кириллица и разделители не допускаются).
 */
export function normalizeVin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const compact = value.trim().replace(/\s+/gu, '');
  // Проверяем ASCII-алфавит до toUpperCase()/нормализации: иначе не-ASCII буквы вроде
  // «ſ» (U+017F → «S») или знака Кельвина (U+212A → «K» при NFC) протаскивают в VIN
  // не латинский символ. Для ASCII-букв и цифр NFC ничего не меняет.
  if (!/^[A-Za-z0-9]{17}$/u.test(compact)) return null;
  const normalized = compact.toUpperCase();
  return VIN_PATTERN.test(normalized) ? normalized : null;
}

/** Маска: первые 4 + девять «•» + последние 4 (17 символов); null для некорректного VIN. */
export function maskVin(value: unknown): string | null {
  const normalized = normalizeVin(value);
  if (normalized === null) return null;

  return `${normalized.slice(0, 4)}${'•'.repeat(9)}${normalized.slice(-4)}`;
}
