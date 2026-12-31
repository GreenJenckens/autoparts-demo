import { describe, expect, it } from 'vitest';

import {
  canonicalSourceResult,
  manualResolutionReceiptHash,
  sourceResultHash,
  type ManualResolutionDescriptorDto,
  type ManualResolutionSourceResult,
} from './terminal-manual-recovery.js';

/** Вектор из C#-агента docs/terminal-manual-resolution-v1.vector.json. */
const SOURCE_RESULT: ManualResolutionSourceResult = {
  outcome: 'unknown',
  kind: 'purchase_sbp',
  commandId: '11111111-1111-4111-8111-111111111111',
  terminalId: '33333333-3333-4333-8333-333333333333',
  amountKopecks: '12345',
  currency: 'RUB',
  method: 'sbp',
  bankTerminalId: '99999999',
  bankOperationId: null,
  rrn: null,
  responseCode: 'CC',
  authorizationCode: null,
  occurredAt: 1_793_181_600,
  message: 'Результат исходной попытки уточняется.',
};

const DESCRIPTOR_WITHOUT_HASH: Omit<ManualResolutionDescriptorDto, 'receiptHash'> = {
  version: 1,
  id: '55555555-5555-4555-8555-555555555555',
  sourceCommandId: '11111111-1111-4111-8111-111111111111',
  agentId: '22222222-2222-4222-8222-222222222222',
  terminalId: '33333333-3333-4333-8333-333333333333',
  bankTerminalId: '99999999',
  kind: 'purchase_sbp',
  amountKopecks: '12345',
  currency: 'RUB',
  sourceResultHash: 'cbe0b0ad09d8cdd2c469a7cbfc4b9dd5fb8760605f30410ab168edbf3bed95bf',
  sourceDefinitionHash: 'a'.repeat(64),
  sourcePreparedHash: 'b'.repeat(64),
  sourceFingerprint: 'c'.repeat(64),
  decision: 'payment_confirmed',
  method: 'sbp',
  actorId: '44444444-4444-4444-8444-444444444444',
  evidenceHash: 'd'.repeat(64),
  occurredAt: 1_793_181_600,
  confirmedAt: 1_793_181_660,
  operationId: '11111111-1111-4111-8111-111111111111',
  receiptId: '11111111-1111-4111-8111-111111111111',
  authority: 'operator',
  bankVerified: false,
};

describe('manual-resolution context: C# wire vector', () => {
  it('sourceResultHash совпадает с вектором агента', () => {
    expect(canonicalSourceResult(SOURCE_RESULT)).toContain('"occurredAt":1793181600');
    expect(sourceResultHash(SOURCE_RESULT)).toBe(
      'cbe0b0ad09d8cdd2c469a7cbfc4b9dd5fb8760605f30410ab168edbf3bed95bf',
    );
  });

  it('receiptHash descriptor совпадает с вектором агента', () => {
    expect(manualResolutionReceiptHash(DESCRIPTOR_WITHOUT_HASH)).toBe(
      '75ed28980bac283adaa6ac1a2aad01972da91a3abfeb207feee3501d0d82b3b0',
    );
  });

  it('canonical result: null-поля и escape не меняют формат', () => {
    const canonical = canonicalSourceResult({
      ...SOURCE_RESULT,
      bankOperationId: '17',
      rrn: '000000000017',
      message: 'Строка "кавычки" \\ слэш\n',
    });
    expect(canonical).toContain('"bankOperationId":"17"');
    expect(canonical).toContain('\\"кавычки\\"');
    expect(canonical).toContain('\\\\');
    expect(canonical).toContain('\\n');
  });
});
