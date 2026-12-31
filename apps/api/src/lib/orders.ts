import { AppError } from '@autopartsdemo/core';
import type { Role } from '@autopartsdemo/core';
import { can } from '@autopartsdemo/core';

/** Ошибки домена заказов/склада с машинными кодами для UI. */
export function versionConflict(
  message = 'Данные изменены другим пользователем: обновите и повторите',
): AppError {
  return new AppError('VERSION_CONFLICT', message, 409);
}

export function invalidTransition(message: string): AppError {
  return new AppError('INVALID_TRANSITION', message, 409);
}

export function requestIdConflict(
  message = 'requestId уже использован для другого заказа',
): AppError {
  return new AppError('REQUEST_ID_CONFLICT', message, 409);
}

export function duplicateSupplierOrder(
  message = 'Активный заказ поставщику для этого заказа уже существует',
): AppError {
  return new AppError('DUPLICATE_SUPPLIER_ORDER', message, 409);
}

export function notSupported(message: string): AppError {
  return new AppError('NOT_SUPPORTED', message, 400);
}

export const ORDER_LIST_LIMIT_MAX = 50;
export const CLIENT_LIST_LIMIT_MAX = 50;

/** Кто видит закупку/маржу. */
export function canSeePurchasePrice(role: Role): boolean {
  return can(role, 'catalog:price_purchase');
}

/** Цена строки в копейках с проверкой безопасного целочисленного диапазона. */
export function lineKopecks(qty: number, priceKopecks: number): number {
  const total = qty * priceKopecks;

  if (!Number.isSafeInteger(total)) {
    throw new RangeError('Сумма позиции выходит за безопасный диапазон');
  }

  return total;
}

/** Сумма целых копеек с проверкой переполнения. */
export function sumKopecksSafe(values: readonly number[]): number {
  let total = 0;

  for (const value of values) {
    total += value;

    if (!Number.isSafeInteger(total)) {
      throw new RangeError('Сумма выходит за безопасный диапазон');
    }
  }

  return total;
}
