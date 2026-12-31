/**
 * Деньги в проекте AutoPartsDemo CRM Next — всегда целые копейки (integer).
 * Float-арифметика запрещена: любые дробные значения отвергаются.
 */
export type Kopecks = number;

/** Разделитель разрядов — обычный пробел, как в русской типографике. */
const GROUP_SEPARATOR = ' ';
const CURRENCY_SUFFIX = ' ₽';

/** Разряды, разделённые пробелом: 1 234, 12 345 678. */
const GROUPED_INTEGER = String.raw`\d{1,3}(?:[ \u00A0\u202F]\d{3})+`;
/** Обычное целое без разделителей: 1234. */
const PLAIN_INTEGER = String.raw`\d+`;
/** Необязательная дробная часть — до двух знаков (проверяется отдельно). */
const MONEY_PATTERN = new RegExp(`^-?(?:${GROUPED_INTEGER}|${PLAIN_INTEGER})(?:[.,](\\d+))?$`);

const SPACES_PATTERN = /[ \u00A0\u202F]/g;
const DECIMAL_SEPARATOR_PATTERN = /[.,]/;
const THOUSANDS_GROUP_PATTERN = /\B(?=(\d{3})+(?!\d))/g;

function assertKopecks(value: number, label = 'Сумма'): void {
  if (typeof value !== 'number' || Number.isNaN(value) || !Number.isInteger(value)) {
    throw new RangeError(`${label} должна быть целым числом копеек, получено: ${String(value)}`);
  }

  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} выходит за безопасный диапазон целых чисел`);
  }
}

/**
 * Форматирует копейки в рубли: 123456 → «1 234,56 ₽».
 */
export function formatRub(kopecks: Kopecks): string {
  assertKopecks(kopecks);

  const negative = kopecks < 0;
  const absolute = Math.abs(kopecks);
  const rubles = Math.trunc(absolute / 100);
  const rest = absolute % 100;
  const grouped = String(rubles).replace(THOUSANDS_GROUP_PATTERN, GROUP_SEPARATOR);
  const sign = negative ? '-' : '';

  return `${sign}${grouped},${String(rest).padStart(2, '0')}${CURRENCY_SUFFIX}`;
}

/**
 * Разбирает сумму в рублях в целые копейки: «1 234,56» → 123456.
 * Принимает запятую или точку как десятичный разделитель, обычные и
 * неразрывные пробелы как разделители разрядов, необязательный суффикс «₽».
 *
 * @throws {RangeError} на пустой строке, нечисле и сумме с более чем двумя
 *   знаками после запятой.
 */
export function parseRubToKopecks(input: string): Kopecks {
  if (typeof input !== 'string') {
    throw new TypeError('Сумма должна быть строкой в рублях');
  }

  let raw = input.trim();

  if (raw.length === 0) {
    throw new RangeError('Сумма не указана');
  }

  if (raw.endsWith('₽')) {
    raw = raw.slice(0, -1).trimEnd();
  }

  const match = MONEY_PATTERN.exec(raw);

  if (match === null) {
    throw new RangeError(`Некорректная сумма: «${input}»`);
  }

  const fraction = match[1] ?? '';

  if (fraction.length > 2) {
    throw new RangeError(`Сумма не может иметь больше двух знаков после запятой: «${input}»`);
  }

  const unsigned = raw.replace(/^-/, '');
  const integerPart = unsigned.split(DECIMAL_SEPARATOR_PATTERN)[0]?.replace(SPACES_PATTERN, '') ?? '';

  if (!/^\d{1,15}$/.test(integerPart)) {
    throw new RangeError(`Некорректная сумма: «${input}»`);
  }

  const rubles = Number(integerPart);
  const kopecksPart = Number((fraction + '00').slice(0, 2));
  const total = rubles * 100 + kopecksPart;

  if (!Number.isSafeInteger(total)) {
    throw new RangeError('Сумма выходит за безопасный диапазон целых чисел');
  }

  return raw.startsWith('-') && total !== 0 ? -total : total;
}

/**
 * Складывает копейки без потери точности и проверяет целостность входа.
 */
export function sumKopecks(items: readonly Kopecks[]): Kopecks {
  let total = 0;

  for (const item of items) {
    assertKopecks(item);
    total += item;

    if (!Number.isSafeInteger(total)) {
      throw new RangeError('Сумма выходит за безопасный диапазон целых чисел');
    }
  }

  return total;
}
