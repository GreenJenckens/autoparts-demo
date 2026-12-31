/**
 * Реестр проверенных reviewed-контрактов терминального драйвера.
 * Перенесён из старой CRM (lib/terminal-reviewed-contracts.ts).
 * Реклама возможностей агентом НЕ является разрешением: разрешает только точное
 * совпадение driver name+version+architecture+contractId с записью реестра.
 */

export const TERMINAL_CONTRACT_KINDS = ['purchase_card', 'purchase_sbp', 'refund'] as const;
export type TerminalContractKind = (typeof TERMINAL_CONTRACT_KINDS)[number];
export type TerminalPaymentMethod = 'card' | 'sbp';

export interface TerminalBinding {
  readonly code: string;
  readonly method: TerminalPaymentMethod;
  readonly kinds: readonly TerminalContractKind[];
}

export interface ReviewedTerminalContract {
  readonly id: string;
  readonly driverName: string;
  readonly driverVersion: string;
  readonly architecture: 'x64' | 'x86';
  readonly kinds: readonly TerminalContractKind[];
  readonly approvalCodes: readonly string[];
  readonly declineCodes: readonly string[];
  readonly cancelledCodes: readonly string[];
  readonly methods: readonly TerminalPaymentMethod[];
  readonly requireRrn: boolean;
  readonly requireAuthorizationCode: boolean;
  readonly reportTypes: readonly string[];
  readonly applicationReadiness?: 'preflight' | 'on_operation';
  readonly refundBankIdentity?: 'own_operation' | 'source_rrn';
  readonly allowReplacementRecovery?: boolean;
  readonly supportsBankDaySchedule?: boolean;
  readonly approvalBindings?: readonly TerminalBinding[];
  readonly cancellationBindings?: readonly TerminalBinding[];
}

const freeze = <T>(value: T): T => Object.freeze(value);

export const REVIEWED_TERMINAL_CONTRACTS: Readonly<Record<string, ReviewedTerminalContract>> =
  Object.freeze({
    // Карточный Sale/Return: только card; СБП/QR/Void/reports не разрешены.
    'posconnector-win-x64-0.1.24-sale-return-status1-method121-v1': freeze({
      id: 'posconnector-win-x64-0.1.24-sale-return-status1-method121-v1',
      driverName: 'POSConnector',
      driverVersion: '0.1.24',
      architecture: 'x64' as const,
      kinds: freeze(['purchase_card', 'refund'] as const),
      approvalCodes: freeze(['PBF_S1'] as const),
      declineCodes: freeze([] as const),
      cancelledCodes: freeze([] as const),
      methods: freeze(['card'] as const),
      requireRrn: true,
      requireAuthorizationCode: false,
      reportTypes: freeze([] as const),
      applicationReadiness: 'on_operation' as const,
      refundBankIdentity: 'source_rrn' as const,
      allowReplacementRecovery: false,
    }),
    // Card+SBP authorize30/refund32 + Settlement59: отдельный reviewed профиль.
    'posconnector-win-x64-0.1.24-card-sbp-settlement-v2': freeze({
      id: 'posconnector-win-x64-0.1.24-card-sbp-settlement-v2',
      driverName: 'POSConnector',
      driverVersion: '0.1.24',
      architecture: 'x64' as const,
      kinds: freeze(['purchase_card', 'purchase_sbp', 'refund'] as const),
      approvalCodes: freeze(['PBF_S1', 'PBF_SBP_S1'] as const),
      declineCodes: freeze([] as const),
      cancelledCodes: freeze([] as const),
      methods: freeze(['card', 'sbp'] as const),
      requireRrn: true,
      requireAuthorizationCode: false,
      reportTypes: freeze([] as const),
      applicationReadiness: 'on_operation' as const,
      refundBankIdentity: 'source_rrn' as const,
      allowReplacementRecovery: false,
      supportsBankDaySchedule: true,
      approvalBindings: freeze([
        freeze({ code: 'PBF_S1', method: 'card' as const, kinds: freeze(['purchase_card', 'refund'] as const) }),
        freeze({ code: 'PBF_SBP_S1', method: 'sbp' as const, kinds: freeze(['purchase_sbp', 'refund'] as const) }),
      ]),
    }),
    // Nonpayment v3: те же approved bindings + native same-exchange cancellation.
    'posconnector-win-x64-0.1.24-card-sbp-nonpayment-v3': freeze({
      id: 'posconnector-win-x64-0.1.24-card-sbp-nonpayment-v3',
      driverName: 'POSConnector',
      driverVersion: '0.1.24',
      architecture: 'x64' as const,
      kinds: freeze(['purchase_card', 'purchase_sbp', 'refund'] as const),
      approvalCodes: freeze(['PBF_S1', 'PBF_SBP_S1'] as const),
      declineCodes: freeze([] as const),
      cancelledCodes: freeze(['PBF_NP_CARD', 'PBF_NP_SBP'] as const),
      methods: freeze(['card', 'sbp'] as const),
      requireRrn: true,
      requireAuthorizationCode: false,
      reportTypes: freeze([] as const),
      applicationReadiness: 'on_operation' as const,
      refundBankIdentity: 'source_rrn' as const,
      allowReplacementRecovery: false,
      supportsBankDaySchedule: true,
      approvalBindings: freeze([
        freeze({ code: 'PBF_S1', method: 'card' as const, kinds: freeze(['purchase_card', 'refund'] as const) }),
        freeze({ code: 'PBF_SBP_S1', method: 'sbp' as const, kinds: freeze(['purchase_sbp', 'refund'] as const) }),
      ]),
      cancellationBindings: freeze([
        freeze({ code: 'PBF_NP_CARD', method: 'card' as const, kinds: freeze(['purchase_card'] as const) }),
        freeze({ code: 'PBF_NP_SBP', method: 'sbp' as const, kinds: freeze(['purchase_sbp'] as const) }),
      ]),
    }),
  });

export interface AdapterDriverIdentity {
  readonly name: string;
  readonly version: string;
  readonly architecture: 'x64' | 'x86';
  readonly contractId: string;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function driverField(driver: Record<string, unknown>, key: string): unknown {
  return driver[key] ?? driver[key.charAt(0).toUpperCase() + key.slice(1)];
}

function textField(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value)
    ? value
    : null;
}

/** Нормализует driver JSON агента (contractId/name/version/architecture). */
export function normalizeAdapterDriver(value: unknown): AdapterDriverIdentity | null {
  const driver = recordOf(value);
  if (driver === null) return null;
  const name = textField(driverField(driver, 'name'), 120);
  const version = textField(driverField(driver, 'version'), 80);
  const architectureRaw = textField(driverField(driver, 'architecture'), 16);
  const contractId = textField(driverField(driver, 'contractId'), 200);
  if (name === null || version === null || contractId === null) return null;
  if (architectureRaw !== 'x64' && architectureRaw !== 'x86') return null;

  return { name, version, architecture: architectureRaw, contractId };
}

/** Reviewed-контракт активного агента; null если не совпал точно. */
export function reviewedTerminalContract(driver: unknown): ReviewedTerminalContract | null {
  const identity = normalizeAdapterDriver(driver);
  if (identity === null) return null;
  const rule = REVIEWED_TERMINAL_CONTRACTS[identity.contractId];
  if (rule === undefined) return null;
  if (
    rule.driverName !== identity.name ||
    rule.driverVersion !== identity.version ||
    rule.architecture !== identity.architecture
  ) {
    return null;
  }

  return rule;
}

export function findReviewedContractById(contractId: string | null | undefined): ReviewedTerminalContract | null {
  if (contractId === null || contractId === undefined) return null;

  return REVIEWED_TERMINAL_CONTRACTS[contractId] ?? null;
}

/** Метод команды: Sale/refund карты → card, СБП → sbp; refund зависит от источника. */
export function methodForCommandKind(
  kind: TerminalContractKind | string | null,
  sourceKind?: string | null,
): TerminalPaymentMethod | null {
  if (kind === 'purchase_card') return 'card';
  if (kind === 'purchase_sbp') return 'sbp';
  if (kind === 'refund') return methodForCommandKind(sourceKind ?? null);

  return null;
}

/** Contract capability: вид команды + разрешённый фактический способ. */
export function contractAllows(
  contract: ReviewedTerminalContract,
  kind: TerminalContractKind | string | null,
  method: TerminalPaymentMethod | null,
): boolean {
  if (kind === null || !(contract.kinds as readonly string[]).includes(kind)) return false;
  if (kind === 'purchase_card') return method === 'card' && contract.methods.includes('card');
  if (kind === 'purchase_sbp') return method === 'sbp' && contract.methods.includes('sbp');
  if (method !== null && !contract.methods.includes(method)) return false;

  return contract.kinds.includes('refund');
}

function bindingAllows(
  bindings: readonly TerminalBinding[] | undefined,
  code: string,
  kind: string,
  method: TerminalPaymentMethod,
): boolean {
  if (bindings === undefined) return false;

  return bindings.some(
    (binding) =>
      binding.code === code &&
      binding.method === method &&
      (binding.kinds as readonly string[]).includes(kind),
  );
}

/** approved-код: для bindings — точная привязка; для старых — общий approvalCodes. */
export function approvalCodeAllowed(
  contract: ReviewedTerminalContract,
  kind: string,
  method: TerminalPaymentMethod,
  code: string,
): boolean {
  if (contract.approvalBindings !== undefined) {
    return bindingAllows(contract.approvalBindings, code, kind, method);
  }

  return contract.approvalCodes.includes(code);
}

/** Native nonpayment-cancel код: только точная cancellation binding. */
export function cancellationCodeAllowed(
  contract: ReviewedTerminalContract,
  kind: string,
  method: TerminalPaymentMethod,
  code: string,
): boolean {
  return bindingAllows(contract.cancellationBindings, code, kind, method);
}
