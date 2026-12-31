/**
 * Константы финансов, платежей, терминала и фискальных чеков (срез 4a).
 * Источник истины: docs/contracts/finance-contract.md.
 */

/** Вид финансовой категории. */
export const FINANCIAL_CATEGORY_KINDS = ['income', 'expense'] as const;
export type FinancialCategoryKind = (typeof FINANCIAL_CATEGORY_KINDS)[number];

/** Виды бухгалтерских записей. */
export const FINANCIAL_ENTRY_KINDS = ['income', 'expense', 'refund', 'reversal'] as const;
export type FinancialEntryKind = (typeof FINANCIAL_ENTRY_KINDS)[number];

/** Счёт учёта денег. */
export const FINANCIAL_ACCOUNTS = ['cash', 'bank', 'terminal', 'online'] as const;
export type FinancialAccount = (typeof FINANCIAL_ACCOUNTS)[number];

/** Источник автоматической/ручной записи. */
export const FINANCIAL_SOURCES = ['manual', 'payment', 'refund', 'reversal'] as const;
export type FinancialSource = (typeof FINANCIAL_SOURCES)[number];

/** Методы оплаты. */
export const PAYMENT_METHODS = [
  'cash',
  'bank_transfer',
  'terminal_card',
  'sbp',
  'online_acquiring',
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Ручные методы: платёж сразу succeeded, без внешнего адаптера. */
export const MANUAL_PAYMENT_METHODS = ['cash', 'bank_transfer'] as const;
/** Внешние методы: pending до подтверждения терминала/провайдера. */
export const TERMINAL_PAYMENT_METHODS = ['terminal_card', 'sbp', 'online_acquiring'] as const;

export const PAYMENT_STATUSES = ['pending', 'succeeded', 'failed', 'unknown', 'cancelled'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const REFUND_STATUSES = [
  'pending',
  'succeeded',
  'failed',
  'blocked_external',
  'cancelled',
] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export const TERMINAL_PROVIDERS = ['alfa'] as const;
export type TerminalProvider = (typeof TERMINAL_PROVIDERS)[number];

export const TERMINAL_COMMAND_KINDS = ['charge', 'refund', 'cancel'] as const;
export type TerminalCommandKind = (typeof TERMINAL_COMMAND_KINDS)[number];

export const TERMINAL_COMMAND_STATUSES = [
  'pending',
  'sent',
  'succeeded',
  'failed',
  'unknown',
  'cancelled',
  'blocked_external',
] as const;
export type TerminalCommandStatus = (typeof TERMINAL_COMMAND_STATUSES)[number];

export const FISCAL_PROVIDERS = ['comitet'] as const;
export type FiscalProvider = (typeof FISCAL_PROVIDERS)[number];

export const FISCAL_RECEIPT_KINDS = ['sale', 'refund'] as const;
export type FiscalReceiptKind = (typeof FISCAL_RECEIPT_KINDS)[number];

export const FISCAL_STATUSES = ['pending', 'succeeded', 'failed', 'blocked_external'] as const;
export type FiscalStatus = (typeof FISCAL_STATUSES)[number];

/** Счёт учёта по методу оплаты (для автоматических записей). */
export const PAYMENT_METHOD_ACCOUNT: Readonly<Record<PaymentMethod, FinancialAccount>> = {
  cash: 'cash',
  bank_transfer: 'bank',
  terminal_card: 'terminal',
  sbp: 'online',
  online_acquiring: 'online',
};

export const MANUAL_METHOD_ACCOUNT: Readonly<Record<'cash' | 'bank_transfer', FinancialAccount>> = {
  cash: 'cash',
  bank_transfer: 'bank',
};

export function isPaymentMethod(value: unknown): value is PaymentMethod {
  return typeof value === 'string' && (PAYMENT_METHODS as readonly string[]).includes(value);
}

export function isManualPaymentMethod(
  value: string,
): value is (typeof MANUAL_PAYMENT_METHODS)[number] {
  return (MANUAL_PAYMENT_METHODS as readonly string[]).includes(value);
}

export function isFinancialEntryKind(value: unknown): value is FinancialEntryKind {
  return typeof value === 'string' && (FINANCIAL_ENTRY_KINDS as readonly string[]).includes(value);
}

export function isFinancialAccount(value: unknown): value is FinancialAccount {
  return typeof value === 'string' && (FINANCIAL_ACCOUNTS as readonly string[]).includes(value);
}

export function isFinancialCategoryKind(value: unknown): value is FinancialCategoryKind {
  return typeof value === 'string' && (FINANCIAL_CATEGORY_KINDS as readonly string[]).includes(value);
}

export function isFinancialSource(value: unknown): value is FinancialSource {
  return typeof value === 'string' && (FINANCIAL_SOURCES as readonly string[]).includes(value);
}

export function isPaymentStatus(value: unknown): value is PaymentStatus {
  return typeof value === 'string' && (PAYMENT_STATUSES as readonly string[]).includes(value);
}

export function isRefundStatus(value: unknown): value is RefundStatus {
  return typeof value === 'string' && (REFUND_STATUSES as readonly string[]).includes(value);
}
