import { describe, expect, it } from 'vitest';

import {
  REVIEWED_TERMINAL_CONTRACTS,
  approvalCodeAllowed,
  cancellationCodeAllowed,
  contractAllows,
  findReviewedContractById,
  methodForCommandKind,
  normalizeAdapterDriver,
  reviewedTerminalContract,
} from './terminal-contracts.js';

const CARD = 'posconnector-win-x64-0.1.24-sale-return-status1-method121-v1';
const SETTLEMENT = 'posconnector-win-x64-0.1.24-card-sbp-settlement-v2';
const NONPAYMENT = 'posconnector-win-x64-0.1.24-card-sbp-nonpayment-v3';

function driver(contractId: string, overrides: Record<string, unknown> = {}) {
  return {
    name: 'POSConnector',
    version: '0.1.24',
    architecture: 'x64',
    contractId,
    ...overrides,
  };
}

describe('10C3 reviewed terminal contracts', () => {
  it('реестр содержит три проверенных контракта (card / card+sbp / nonpayment)', () => {
    expect(Object.keys(REVIEWED_TERMINAL_CONTRACTS).sort()).toEqual(
      [CARD, SETTLEMENT, NONPAYMENT].sort(),
    );
    expect(REVIEWED_TERMINAL_CONTRACTS[CARD]?.methods).toEqual(['card']);
    expect(REVIEWED_TERMINAL_CONTRACTS[CARD]?.kinds).not.toContain('purchase_sbp');
    expect(REVIEWED_TERMINAL_CONTRACTS[SETTLEMENT]?.methods).toEqual(['card', 'sbp']);
    expect(REVIEWED_TERMINAL_CONTRACTS[NONPAYMENT]?.cancelledCodes).toEqual([
      'PBF_NP_CARD',
      'PBF_NP_SBP',
    ]);
  });

  it('выбор контракта активного агента: точное совпадение driver identity', () => {
    expect(reviewedTerminalContract(driver(CARD))?.id).toBe(CARD);
    expect(reviewedTerminalContract(driver(SETTLEMENT))?.id).toBe(SETTLEMENT);
    expect(reviewedTerminalContract(driver(NONPAYMENT))?.id).toBe(NONPAYMENT);
    expect(reviewedTerminalContract(driver('unknown-contract'))).toBeNull();
    expect(reviewedTerminalContract(driver(CARD, { version: '0.1.23' }))).toBeNull();
    expect(reviewedTerminalContract(driver(CARD, { architecture: 'x86' }))).toBeNull();
    expect(reviewedTerminalContract(driver(CARD, { name: 'OtherDriver' }))).toBeNull();
    expect(reviewedTerminalContract({ contractId: CARD })).toBeNull();
    expect(reviewedTerminalContract(null)).toBeNull();
  });

  it('normalizeAdapterDriver: contractId в camel/Pascal, архитектура x64/x86', () => {
    expect(normalizeAdapterDriver(driver(CARD))).toMatchObject({ contractId: CARD });
    expect(
      normalizeAdapterDriver({
        Name: 'POSConnector',
        Version: '0.1.24',
        Architecture: 'x64',
        ContractId: CARD,
      }),
    ).toMatchObject({ contractId: CARD });
    expect(normalizeAdapterDriver(driver(CARD, { architecture: 'arm64' }))).toBeNull();
  });

  it('SBP gating: purchase_sbp только для контрактов с method=sbp; card-only rejected', () => {
    const card = findReviewedContractById(CARD)!;
    const settlement = findReviewedContractById(SETTLEMENT)!;

    expect(methodForCommandKind('purchase_card')).toBe('card');
    expect(methodForCommandKind('purchase_sbp')).toBe('sbp');
    expect(methodForCommandKind('refund', 'purchase_sbp')).toBe('sbp');
    expect(methodForCommandKind('refund', 'purchase_card')).toBe('card');
    expect(methodForCommandKind('refund', null)).toBeNull();

    expect(contractAllows(card, 'purchase_card', 'card')).toBe(true);
    expect(contractAllows(card, 'purchase_sbp', 'sbp')).toBe(false);
    expect(contractAllows(card, 'refund', 'card')).toBe(true);
    expect(contractAllows(card, 'refund', 'sbp')).toBe(false);
    expect(contractAllows(settlement, 'purchase_sbp', 'sbp')).toBe(true);
    expect(contractAllows(settlement, 'purchase_card', 'card')).toBe(true);
    expect(contractAllows(settlement, 'refund', 'card')).toBe(true);
    expect(contractAllows(settlement, 'refund', 'sbp')).toBe(true);
  });

  it('approval bindings: PBF_S1↔card, PBF_SBP_S1↔sbp; refund source method', () => {
    const settlement = findReviewedContractById(SETTLEMENT)!;
    const card = findReviewedContractById(CARD)!;

    expect(approvalCodeAllowed(card, 'purchase_card', 'card', 'PBF_S1')).toBe(true);
    expect(approvalCodeAllowed(settlement, 'purchase_sbp', 'sbp', 'PBF_SBP_S1')).toBe(true);
    expect(approvalCodeAllowed(settlement, 'purchase_sbp', 'sbp', 'PBF_S1')).toBe(false);
    expect(approvalCodeAllowed(settlement, 'purchase_card', 'card', 'PBF_SBP_S1')).toBe(false);
    expect(approvalCodeAllowed(settlement, 'refund', 'sbp', 'PBF_SBP_S1')).toBe(true);
  });

  it('nonpayment-v3 cancellation bindings: PBF_NP_CARD/PBF_NP_SBP, не выдумывать коды', () => {
    const nonpayment = findReviewedContractById(NONPAYMENT)!;

    expect(cancellationCodeAllowed(nonpayment, 'purchase_card', 'card', 'PBF_NP_CARD')).toBe(true);
    expect(cancellationCodeAllowed(nonpayment, 'purchase_sbp', 'sbp', 'PBF_NP_SBP')).toBe(true);
    expect(cancellationCodeAllowed(nonpayment, 'purchase_card', 'card', 'PBF_NP_SBP')).toBe(false);
    expect(cancellationCodeAllowed(nonpayment, 'purchase_sbp', 'sbp', 'PBF_NP_CARD')).toBe(false);
    expect(cancellationCodeAllowed(nonpayment, 'purchase_card', 'card', 'PBF_S1')).toBe(false);

    const card = findReviewedContractById(CARD)!;
    expect(cancellationCodeAllowed(card, 'purchase_card', 'card', 'PBF_NP_CARD')).toBe(false);
  });
});
