/**
 * Чистый построитель предпросмотра фискального чека КОМТЕТ (срез 10B1).
 *
 * Модуль не ходит в сеть, не читает БД и не работает с секретами: на вход
 * подаётся уже собранный снимок позиций/оплат, на выходе — нормализованный
 * предпросмотр, который backend сохраняет и позже передаёт адаптеру
 * `comitet.ts` для отправки.
 *
 * Правила (порт правил старой CRM `lib/komtet-domain.ts`):
 * - только целые копейки; арифметика сумм — BigInt, без float;
 * - сумма оплат = сумма распределения = сумма позиций (`qty * priceKopecks`);
 * - частичная предоплата требует распределения по каждой позиции;
 * - безналичная оплата (card/sbp) требует ИНН 10 или 12 цифр;
 * - СНО только 0/1/2/4/5; НДС — только теги КОМТЕТ из KOMTET_VAT_RATES;
 * - СБП передаётся в КОМТЕТ как `type: 'card'` (тег 1081) с `sourceMethod: 'sbp'`;
 * - без email/телефона электронный чек не отправить (issue), но для печати
 *   получатель не обязателен (warning, не блокирует);
 * - валидация возвращает issues, а не исключения; исключение — только
 *   программистская ошибка (например, несериализуемое значение в хеше).
 * - любая issue => `canSend: false`; warnings не блокируют отправку.
 *
 * `previewHash` — sha256 канонического JSON (ключи отсортированы, массивы
 * сохраняют порядок) ровно тех полей, которые определяют чек; `issues`,
 * `warnings` и `canSend` в хеш не входят.
 */

import { createHash } from 'node:crypto';

/** Теги НДС КОМТЕТ API v2 (порт `komtetVatRates` старой CRM). */
export const KOMTET_VAT_RATES = [
  'no',
  '0',
  '5',
  '7',
  '10',
  '20',
  '22',
  '105',
  '107',
  '110',
  '120',
  '122',
] as const;

export type KomtetVat = (typeof KOMTET_VAT_RATES)[number];

/** Коды СНО КОМТЕТ. */
export const KOMTET_SNO_VALUES = [0, 1, 2, 4, 5] as const;
export type KomtetSno = (typeof KOMTET_SNO_VALUES)[number];

export type KomtetPurpose = 'payment' | 'settlement';

/** KOMTET receipt intent: продажа прихода или возврат прихода. */
export type KomtetReceiptIntent = 'sell' | 'sellReturn';

export type KomtetReceiptPaymentMethod =
  | 'full_payment'
  | 'pre_payment_full'
  | 'pre_payment_part';

export type KomtetPaymentSourceMethod = 'cash' | 'card' | 'sbp';

export interface KomtetPreviewInputLine {
  readonly orderLineId: string;
  readonly name: string;
  readonly article: string;
  readonly brand: string;
  /** Количество: целое > 0. */
  readonly qty: number;
  /** Цена за единицу: целое копеек >= 0. */
  readonly priceKopecks: number;
  readonly vat: KomtetVat;
}

export interface KomtetPreviewInputPayment {
  readonly method: KomtetPaymentSourceMethod;
  /** Целые копейки > 0. */
  readonly amountKopecks: number;
}

export interface KomtetPreviewInputAllocation {
  readonly orderLineId: string;
  /** Целые копейки > 0. */
  readonly amountKopecks: number;
}

export interface KomtetPreviewInputRecipient {
  readonly email: string | null;
  readonly phone: string | null;
}

export interface KomtetPreviewInputCompany {
  readonly paymentAddress: string;
  readonly inn: string;
  readonly sno: KomtetSno | number | null;
}

export interface KomtetPreviewInput {
  readonly purpose: KomtetPurpose;
  /** По умолчанию sell (обратная совместимость существующих продаж). */
  readonly intent?: KomtetReceiptIntent;
  /** Исходная фискализированная sale-квитанция; обязательна для sellReturn на уровне сервиса. */
  readonly sourceReceiptId?: string | null;
  readonly paymentMethod: KomtetReceiptPaymentMethod;
  readonly lines: readonly KomtetPreviewInputLine[];
  readonly payments: readonly KomtetPreviewInputPayment[];
  readonly allocations: readonly KomtetPreviewInputAllocation[];
  readonly recipient: KomtetPreviewInputRecipient;
  readonly print: boolean;
  readonly company: KomtetPreviewInputCompany;
}

export interface KomtetPreviewLine {
  readonly orderLineId: string;
  readonly name: string;
  readonly article: string;
  readonly brand: string;
  readonly qty: number;
  readonly priceKopecks: number;
  readonly totalKopecks: number;
  readonly vat: KomtetVat;
  readonly paymentMethod: KomtetReceiptPaymentMethod;
  readonly paymentObject: 'product';
}

/** Форма оплаты в терминах КОМТЕТ: СБП — безналичный `card` (тег 1081). */
export interface KomtetPreviewPayment {
  readonly type: 'cash' | 'card';
  readonly amountKopecks: number;
  readonly sourceMethod: KomtetPaymentSourceMethod;
}

export interface KomtetPreviewCompany {
  readonly paymentAddress: string;
  readonly inn: string;
  readonly sno: KomtetSno | null;
}

export interface KomtetPreviewRecipient {
  readonly email: string | null;
  readonly phone: string | null;
}

export interface KomtetPreview {
  readonly previewVersion: 1;
  readonly previewHash: string;
  readonly purpose: KomtetPurpose;
  readonly intent: KomtetReceiptIntent;
  readonly sourceReceiptId: string | null;
  readonly paymentMethod: KomtetReceiptPaymentMethod;
  readonly currency: 'RUB';
  readonly totalKopecks: number;
  readonly lines: readonly KomtetPreviewLine[];
  readonly payments: readonly KomtetPreviewPayment[];
  readonly company: KomtetPreviewCompany;
  readonly recipient: KomtetPreviewRecipient;
  readonly print: boolean;
  readonly canSend: boolean;
  readonly issues: readonly string[];
  readonly warnings: readonly string[];
}

/** Поля, которые определяют чек и входят в `previewHash`. */
export interface KomtetPreviewHashBody {
  readonly version: 1;
  readonly purpose: KomtetPurpose;
  readonly intent: KomtetReceiptIntent;
  readonly sourceReceiptId: string | null;
  readonly paymentMethod: KomtetReceiptPaymentMethod;
  readonly currency: 'RUB';
  readonly totalKopecks: number;
  readonly lines: readonly KomtetPreviewLine[];
  readonly payments: readonly KomtetPreviewPayment[];
  readonly company: KomtetPreviewCompany;
  readonly recipient: KomtetPreviewRecipient;
  readonly print: boolean;
}

const MAX_NAME_LENGTH = 240;
const MAX_TEXT_LENGTH = 512;
const MAX_PAYMENT_ADDRESS_LENGTH = 500;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PHONE_CHARS_PATTERN = /^\+?[\d .()-]+$/u;
const INN_PATTERN = /^(?:\d{10}|\d{12})$/u;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Непустая безопасная строка (trim, без управляющих символов). */
function readText(value: unknown, maximum: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length === 0 || text.length > maximum) return null;
  if (/[\u0000-\u001f\u007f\ud800-\udfff\ufffe\uffff]/u.test(text)) return null;
  return text;
}

/** Целое число копеек/количество; строки и float не коэрцируются. */
function readInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function isVat(value: string): value is KomtetVat {
  return (KOMTET_VAT_RATES as readonly string[]).includes(value);
}

function isSno(value: number): value is KomtetSno {
  return (KOMTET_SNO_VALUES as readonly number[]).includes(value);
}

function readSno(value: unknown): KomtetSno | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && isSno(value)) return value;
  if (typeof value === 'string' && /^\d{1,10}$/u.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isSafeInteger(parsed) && isSno(parsed)) return parsed;
  }
  return null;
}

function isPurpose(value: string): value is KomtetPurpose {
  return value === 'payment' || value === 'settlement';
}

function isReceiptPaymentMethod(value: string): value is KomtetReceiptPaymentMethod {
  return value === 'full_payment' || value === 'pre_payment_full' || value === 'pre_payment_part';
}

function isSourceMethod(value: string): value is KomtetPaymentSourceMethod {
  return value === 'cash' || value === 'card' || value === 'sbp';
}

/** Копейки → «руб.коп» для сообщений (без float). */
function money(kopecks: bigint): string {
  const negative = kopecks < BigInt(0);
  const absolute = negative ? -kopecks : kopecks;
  const rubles = absolute / BigInt(100);
  const rest = (absolute % BigInt(100)).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${rubles}.${rest} ₽`;
}

/** Наименование номенклатуры: бренд + артикул обязательны, максимум 240 символов. */
function itemName(input: {
  readonly brand: string;
  readonly article: string;
  readonly name: string;
}): { name: string; identityTooLong: boolean } {
  const identity = [input.brand.trim(), input.article.trim()].filter(Boolean).join(' ');
  const identityTooLong = Array.from(identity).length >= MAX_NAME_LENGTH;
  const combined = Array.from([identity, input.name.trim()].filter(Boolean).join(' ')).slice(
    0,
    MAX_NAME_LENGTH,
  );
  return { name: combined.join(''), identityTooLong };
}

function safeNumber(value: bigint): number | null {
  if (value < BigInt(0) || value > MAX_SAFE_BIG) return null;
  return Number(value);
}

/** Канонический JSON: ключи объектов отсортированы, массивы сохраняют порядок. */
export function canonicalizeKomtetPreview(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error('Канонический JSON поддерживает только безопасные целые числа.');
    }
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeKomtetPreview(item)).join(',')}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    const items: string[] = [];
    for (const key of keys) {
      const item = value[key];
      if (item === undefined) continue;
      items.push(`${JSON.stringify(key)}:${canonicalizeKomtetPreview(item)}`);
    }
    return `{${items.join(',')}}`;
  }
  throw new Error('Канонический JSON не поддерживает это значение.');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function computeKomtetPreviewHash(body: KomtetPreviewHashBody): string {
  return sha256Hex(canonicalizeKomtetPreview(body));
}

/** Хеш предпросмотра (без issues/warnings/canSend — они не определяют чек). */
export function komtetPreviewHash(preview: KomtetPreview): string {
  return computeKomtetPreviewHash({
    version: 1,
    purpose: preview.purpose,
    intent: preview.intent,
    sourceReceiptId: preview.sourceReceiptId,
    paymentMethod: preview.paymentMethod,
    currency: preview.currency,
    totalKopecks: preview.totalKopecks,
    lines: preview.lines,
    payments: preview.payments,
    company: preview.company,
    recipient: preview.recipient,
    print: preview.print,
  });
}

function normalizeRecipient(
  value: unknown,
  issues: string[],
): KomtetPreviewRecipient {
  const row = isRecord(value) ? value : {};
  const rawEmail = typeof row.email === 'string' ? row.email.trim().toLowerCase() : '';
  let email: string | null = null;
  if (rawEmail.length > 0) {
    if (rawEmail.length <= 254 && EMAIL_PATTERN.test(rawEmail)) {
      email = rawEmail;
    } else {
      issues.push('Проверьте email получателя чека.');
    }
  }

  const rawPhone = typeof row.phone === 'string' ? row.phone.trim() : '';
  let phone: string | null = null;
  if (rawPhone.length > 0) {
    if (rawPhone.length <= 50 && PHONE_CHARS_PATTERN.test(rawPhone)) {
      const digits = rawPhone.replace(/\D/gu, '');
      const normalized = `${rawPhone.startsWith('+') ? '+' : ''}${digits}`;
      if (/^\+?\d{7,15}$/u.test(normalized)) {
        phone = normalized;
      } else {
        issues.push('Проверьте телефон получателя чека.');
      }
    } else {
      issues.push('Проверьте телефон получателя чека.');
    }
  }

  return { email, phone };
}

/**
 * Строит предпросмотр чека. Валидация не бросает исключений: все проблемы
 * возвращаются в `issues` и блокируют `canSend`.
 */
export function buildKomtetReceiptPreview(input: unknown): KomtetPreview {
  const issues: string[] = [];
  const warnings: string[] = [];
  const root: Record<string, unknown> = isRecord(input) ? input : {};
  if (!isRecord(input)) {
    issues.push('Проверьте состав чека: ожидается объект.');
  }

  const rawPurpose = typeof root.purpose === 'string' ? root.purpose : '';
  const purpose: KomtetPurpose = isPurpose(rawPurpose) ? rawPurpose : 'payment';
  if (!isPurpose(rawPurpose)) {
    issues.push('Назначение чека должно быть payment или settlement.');
  }

  const rawIntent = typeof root.intent === 'string' ? root.intent : '';
  const intent: KomtetReceiptIntent = rawIntent === 'sellReturn' ? 'sellReturn' : 'sell';
  if (rawIntent.length > 0 && rawIntent !== 'sell' && rawIntent !== 'sellReturn') {
    issues.push('Intent чека: только sell или sellReturn.');
  }
  const sourceReceiptId =
    typeof root.sourceReceiptId === 'string' && root.sourceReceiptId.trim().length > 0
      ? root.sourceReceiptId.trim()
      : null;
  if (
    sourceReceiptId !== null &&
    (sourceReceiptId.length > 64 || /[\u0000-\u001f\u007f]/u.test(sourceReceiptId))
  ) {
    issues.push('sourceReceiptId исходного чека некорректен.');
  }
  if (intent === 'sellReturn' && sourceReceiptId === null) {
    issues.push('Для возврата нужна исходная фискализированная sale-квитанция (sourceReceiptId).');
  }

  const rawPaymentMethod = typeof root.paymentMethod === 'string' ? root.paymentMethod : '';
  const paymentMethod: KomtetReceiptPaymentMethod = isReceiptPaymentMethod(rawPaymentMethod)
    ? rawPaymentMethod
    : 'full_payment';
  if (!isReceiptPaymentMethod(rawPaymentMethod)) {
    issues.push('Способ расчёта: full_payment, pre_payment_full или pre_payment_part.');
  }

  const print = typeof root.print === 'boolean' ? root.print : false;
  if (typeof root.print !== 'boolean') {
    issues.push('Поле print должно быть true или false.');
  }

  const rawLines = root.lines;
  const lines: KomtetPreviewLine[] = [];
  const lineTotals = new Map<string, bigint>();
  let linesTotal = BigInt(0);

  if (!Array.isArray(rawLines)) {
    issues.push('В чеке нет позиций: передайте массив lines.');
  } else if (rawLines.length === 0) {
    issues.push('В чеке нет позиций: добавьте хотя бы одну позицию.');
  } else {
    for (const [index, rawLine] of rawLines.entries()) {
      const label = `Позиция ${index + 1}`;
      if (!isRecord(rawLine)) {
        issues.push(`${label}: неподдерживаемая структура.`);
        continue;
      }
      const orderLineId = readText(rawLine.orderLineId, 64);
      if (orderLineId === null) {
        issues.push(`${label}: укажите идентификатор позиции заказа.`);
        continue;
      }
      if (lineTotals.has(orderLineId)) {
        issues.push(`Позиция ${orderLineId}: повторяющийся идентификатор.`);
        continue;
      }
      const brand = readText(rawLine.brand, 256);
      const article = readText(rawLine.article, MAX_TEXT_LENGTH);
      if (brand === null || article === null) {
        issues.push(`Позиция ${orderLineId}: не подтверждены бренд и артикул.`);
        continue;
      }
      const qty = readInteger(rawLine.qty);
      if (qty === null || qty < 1) {
        issues.push(`Позиция ${orderLineId}: количество должно быть целым положительным.`);
        continue;
      }
      const priceKopecks = readInteger(rawLine.priceKopecks);
      if (priceKopecks === null || priceKopecks < 0) {
        issues.push(`Позиция ${orderLineId}: цена должна быть целым числом копеек не меньше нуля.`);
        continue;
      }
      const rawVat = typeof rawLine.vat === 'string' ? rawLine.vat.trim() : '';
      const vat: KomtetVat = isVat(rawVat) ? rawVat : 'no';
      if (!isVat(rawVat)) {
        issues.push(`Позиция ${orderLineId}: ставка НДС не поддерживается КОМТЕТ.`);
      }
      const rawName = typeof rawLine.name === 'string' ? rawLine.name : '';
      const named = itemName({ brand, article, name: rawName });
      if (named.identityTooLong) {
        issues.push(
          `Позиция ${orderLineId}: бренд и артикул не помещаются в номенклатуру чека (${MAX_NAME_LENGTH} символов).`,
        );
      }

      const product = BigInt(qty) * BigInt(priceKopecks);
      const totalNumber = safeNumber(product);
      if (totalNumber === null) {
        issues.push(`Позиция ${orderLineId}: сумма выходит за безопасный целочисленный диапазон.`);
      }
      lineTotals.set(orderLineId, totalNumber === null ? BigInt(0) : product);
      linesTotal += totalNumber === null ? BigInt(0) : product;

      lines.push({
        orderLineId,
        name: named.name,
        article,
        brand,
        qty,
        priceKopecks,
        totalKopecks: totalNumber ?? 0,
        vat,
        paymentMethod,
        paymentObject: 'product',
      });
    }
  }

  // ── Оплаты ────────────────────────────────────────────────────────────────
  const rawPayments = root.payments;
  const payments: KomtetPreviewPayment[] = [];
  let paymentsTotal = BigInt(0);
  if (!Array.isArray(rawPayments)) {
    issues.push('Добавьте хотя бы одну форму расчёта (payments).');
  } else if (rawPayments.length === 0) {
    issues.push('Добавьте хотя бы одну форму расчёта (payments).');
  } else {
    for (const [index, rawPayment] of rawPayments.entries()) {
      const label = `Форма расчёта ${index + 1}`;
      if (!isRecord(rawPayment)) {
        issues.push(`${label}: неподдерживаемая структура.`);
        continue;
      }
      const rawMethod = typeof rawPayment.method === 'string' ? rawPayment.method.trim() : '';
      if (!isSourceMethod(rawMethod)) {
        issues.push(`${label}: способ должен быть cash, card или sbp.`);
        continue;
      }
      const amount = readInteger(rawPayment.amountKopecks);
      if (amount === null || amount <= 0) {
        issues.push(`${label}: сумма должна быть целым числом копеек больше нуля.`);
        continue;
      }
      paymentsTotal += BigInt(amount);
      payments.push({
        // По контракту КОМТЕТ СБП — безналичная оплата (type card, тег 1081);
        // фактический способ CRM сохраняется в sourceMethod.
        type: rawMethod === 'cash' ? 'cash' : 'card',
        amountKopecks: amount,
        sourceMethod: rawMethod,
      });
    }
  }

  // ── Распределение оплаты по позициям ─────────────────────────────────────
  const rawAllocations = root.allocations;
  const allocationAmounts = new Map<string, bigint>();
  let allocationsTotal = BigInt(0);
  if (rawAllocations !== undefined && !Array.isArray(rawAllocations)) {
    issues.push('Распределение оплаты должно быть массивом allocations.');
  } else if (Array.isArray(rawAllocations)) {
    for (const [index, rawAllocation] of rawAllocations.entries()) {
      const label = `Распределение ${index + 1}`;
      if (!isRecord(rawAllocation)) {
        issues.push(`${label}: неподдерживаемая структура.`);
        continue;
      }
      const orderLineId = readText(rawAllocation.orderLineId, 64);
      if (orderLineId === null) {
        issues.push(`${label}: укажите идентификатор позиции.`);
        continue;
      }
      const amount = readInteger(rawAllocation.amountKopecks);
      if (amount === null || amount <= 0) {
        issues.push(`${label}: сумма должна быть целым числом копеек больше нуля.`);
        continue;
      }
      if (!lineTotals.has(orderLineId)) {
        issues.push(`${label}: в распределении неизвестная позиция ${orderLineId}.`);
        continue;
      }
      if (allocationAmounts.has(orderLineId)) {
        issues.push(`Позиция ${orderLineId}: повторное распределение суммы.`);
        continue;
      }
      const lineTotal = lineTotals.get(orderLineId) ?? BigInt(0);
      if (BigInt(amount) > lineTotal) {
        issues.push(
          `Позиция ${orderLineId}: распределено больше стоимости позиции (${money(BigInt(amount))} > ${money(lineTotal)}).`,
        );
      }
      allocationAmounts.set(orderLineId, BigInt(amount));
      allocationsTotal += BigInt(amount);
    }
  }

  if (paymentMethod === 'pre_payment_part') {
    const missing = [...lineTotals.keys()].filter((id) => !allocationAmounts.has(id));
    if (missing.length > 0) {
      issues.push(
        `Частичная предоплата требует распределения по каждой позиции; не распределено позиций: ${missing.length}.`,
      );
    }
  }

  // ── Суммы ─────────────────────────────────────────────────────────────────
  if (lines.length === 0) {
    issues.push('В чеке нет пригодных позиций.');
  }
  if (linesTotal <= BigInt(0)) {
    issues.push('Сумма чека должна быть положительной.');
  }
  if (payments.length > 0 && paymentsTotal !== linesTotal) {
    issues.push(
      `Сумма оплат (${money(paymentsTotal)}) не равна сумме чека (${money(linesTotal)}).`,
    );
  }
  if (allocationsTotal !== linesTotal) {
    issues.push(
      `Сумма распределения (${money(allocationsTotal)}) не равна сумме чека (${money(linesTotal)}).`,
    );
  }

  // ── Реквизиты компании ────────────────────────────────────────────────────
  const rawCompany = isRecord(root.company) ? root.company : {};
  const paymentAddress = readText(rawCompany.paymentAddress, MAX_PAYMENT_ADDRESS_LENGTH) ?? '';
  if (paymentAddress.length === 0) {
    issues.push('Укажите место расчёта (paymentAddress).');
  }
  const inn = typeof rawCompany.inn === 'string' ? rawCompany.inn.trim() : '';
  const hasCashless = payments.some((payment) => payment.type === 'card');
  if (inn.length > 0 && !INN_PATTERN.test(inn)) {
    issues.push('ИНН должен содержать 10 или 12 цифр.');
  }
  if (hasCashless && !INN_PATTERN.test(inn)) {
    issues.push('Для безналичной оплаты (card/sbp) требуется ИНН из 10 или 12 цифр.');
  }
  const sno = readSno(rawCompany.sno);
  if (sno === null) {
    issues.push('Укажите СНО: 0, 1, 2, 4 или 5.');
  }

  // ── Получатель и печать ───────────────────────────────────────────────────
  const recipient = normalizeRecipient(root.recipient, issues);
  if (recipient.email === null && recipient.phone === null) {
    if (print) {
      warnings.push('Чек будет напечатан; электронный получатель не указан.');
    } else {
      issues.push('Укажите email или телефон получателя либо выберите печать.');
    }
  }

  const totalNumber = safeNumber(linesTotal);
  if (totalNumber === null) {
    issues.push('Итоговая сумма чека выходит за безопасный целочисленный диапазон.');
  }
  const totalKopecks = totalNumber ?? 0;
  const company: KomtetPreviewCompany = { paymentAddress, inn, sno };
  const uniqueIssues = [...new Set(issues)];
  const uniqueWarnings = [...new Set(warnings)];

  const hashBody: KomtetPreviewHashBody = {
    version: 1,
    purpose,
    intent,
    sourceReceiptId,
    paymentMethod,
    currency: 'RUB',
    totalKopecks,
    lines,
    payments,
    company,
    recipient,
    print,
  };

  return {
    previewVersion: 1,
    previewHash: computeKomtetPreviewHash(hashBody),
    purpose,
    intent,
    sourceReceiptId,
    paymentMethod,
    currency: 'RUB',
    totalKopecks,
    lines,
    payments,
    company,
    recipient,
    print,
    canSend: uniqueIssues.length === 0,
    issues: uniqueIssues,
    warnings: uniqueWarnings,
  };
}
