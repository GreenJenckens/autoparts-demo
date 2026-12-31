import { ROUNDING_STEP_KOPECKS, type RoundingMode } from '@autopartsdemo/db';

/**
 * Расчёт розничной цены по контракту каталога:
 * `num = purchase * (10000 + markupBp) + fixedKopecks * 10000`;
 * `retail = round(num / 10000)` правилом профиля.
 * Только целочисленная арифметика: одно округление на единицу, никакого float.
 */
export interface RetailCalculationInput {
  readonly purchasePriceKopecks: number;
  readonly markupBp: number;
  readonly fixedKopecks: number;
  readonly rounding: RoundingMode;
}

export interface RetailCalculation {
  readonly retailPriceKopecks: number;
  readonly marginKopecks: number;
  readonly marginPercentBp: number;
}

/** Наценка не может быть ниже -10000 bp (-100 %): retail остаётся неотрицательным. */
export const MIN_MARKUP_BP = -10_000;

const BP_DENOMINATOR = 10_000;

function assertSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label}: ожидалось целое число, получено ${String(value)}`);
  }
}

/**
 * Деление целых чисел с округлением half-up: 2.5 → 3, -2.5 → -3.
 * Используется и для цены (none), и для marginPercentBp.
 */
export function halfUpDiv(numerator: number, denominator: number): number {
  assertSafeInteger(numerator, 'Числитель');
  assertSafeInteger(denominator, 'Знаменатель');

  if (denominator <= 0) {
    throw new RangeError('Знаменатель должен быть положительным целым числом');
  }

  const sign = numerator < 0 ? -1 : 1;
  const doubled = Math.abs(numerator) * 2 + denominator;

  if (!Number.isSafeInteger(doubled)) {
    throw new RangeError('Переполнение при округлении суммы');
  }

  return sign * Math.floor(doubled / (2 * denominator));
}

/**
 * Округление целых копеек вверх до шага режима:
 * none — как есть, up_1 — до 100 коп. (1 ₽), up_10 — 1 000, up_100 — 10 000.
 */
export function roundUpKopecks(valueKopecks: number, mode: RoundingMode): number {
  assertSafeInteger(valueKopecks, 'Сумма');

  const step = ROUNDING_STEP_KOPECKS[mode];

  if (step === 1 || valueKopecks <= 0) {
    return valueKopecks;
  }

  return Math.ceil(valueKopecks / step) * step;
}

export function calculateRetail(input: RetailCalculationInput): RetailCalculation {
  const { purchasePriceKopecks, markupBp, fixedKopecks, rounding } = input;

  assertSafeInteger(purchasePriceKopecks, 'Закупочная цена');
  assertSafeInteger(markupBp, 'Наценка (bp)');
  assertSafeInteger(fixedKopecks, 'Надбавка');

  if (purchasePriceKopecks < 0) {
    throw new RangeError('Закупочная цена не может быть отрицательной');
  }

  if (markupBp < MIN_MARKUP_BP) {
    throw new RangeError('Наценка не может быть меньше -10000 bp (-100%)');
  }

  if (fixedKopecks < 0) {
    throw new RangeError('Фиксированная надбавка не может быть отрицательной');
  }

  // Масштабированный числитель: «копейки × 10000», полностью целый.
  const scaled = purchasePriceKopecks * (BP_DENOMINATOR + markupBp) + fixedKopecks * BP_DENOMINATOR;

  if (!Number.isSafeInteger(scaled)) {
    throw new RangeError('Сумма выходит за безопасный целочисленный диапазон');
  }

  const step = ROUNDING_STEP_KOPECKS[rounding];
  const retailPriceKopecks =
    step === 1
      ? halfUpDiv(scaled, BP_DENOMINATOR)
      : Math.ceil(scaled / (step * BP_DENOMINATOR)) * step;

  if (!Number.isSafeInteger(retailPriceKopecks) || retailPriceKopecks < 0) {
    throw new RangeError('Розничная цена выходит за безопасный целочисленный диапазон');
  }

  const marginKopecks = retailPriceKopecks - purchasePriceKopecks;
  // Маржа считается от закупки (наценка в деньгах); при purchase=0 — 0.
  const marginPercentBp =
    purchasePriceKopecks === 0 ? 0 : halfUpDiv(marginKopecks * BP_DENOMINATOR, purchasePriceKopecks);

  return { retailPriceKopecks, marginKopecks, marginPercentBp };
}
