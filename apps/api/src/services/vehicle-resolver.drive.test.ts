/**
 * Чистые (без БД) тесты привода из VIN-декодеров: «4x2» — это 2WD, а не 4WD.
 * Вынесены отдельно от vehicle-resolver.test.ts, который требует Postgres.
 */
import { describe, expect, it } from 'vitest';

import { mapDriveType, mapNhtsaVin } from './vehicle-resolver.js';

describe('mapDriveType / mapNhtsaVin: привод', () => {
  it('FWD→FF, RWD→FR, 4x2→2WD, AWD/4WD/4x4→4WD', () => {
    expect(mapDriveType('4x2')).toBe('2WD');
    expect(mapDriveType('2WD')).toBe('2WD');
    expect(mapDriveType('4x2/Rear-Wheel Drive')).toBe('FR');
    expect(mapDriveType('4x2/Front-Wheel Drive')).toBe('FF');
    expect(mapDriveType('FWD')).toBe('FF');
    expect(mapDriveType('FWD/Front-Wheel Drive')).toBe('FF');
    expect(mapDriveType('RWD')).toBe('FR');
    expect(mapDriveType('RWD/Rear-Wheel Drive')).toBe('FR');
    expect(mapDriveType('AWD/All-Wheel Drive')).toBe('4WD');
    expect(mapDriveType('4WD/4-Wheel Drive')).toBe('4WD');
    expect(mapDriveType('4x4')).toBe('4WD');
    expect(mapDriveType('Four-Wheel Drive')).toBe('4WD');
    expect(mapDriveType('передний')).toBe('FF');
    expect(mapDriveType('задний')).toBe('FR');
    expect(mapDriveType('полный')).toBe('4WD');
    expect(mapDriveType('')).toBeNull();
    expect(mapDriveType(null)).toBeNull();
  });

  it('mapNhtsaVin: DriveType 4x2 даёт drive=2WD и характеристику привода', () => {
    const candidate = mapNhtsaVin({
      Results: [{ Make: 'TOYOTA', Model: 'Tacoma', ModelYear: '2020', DriveType: '4x2' }],
    });
    expect(candidate?.drive).toBe('2WD');
    expect(candidate?.characteristics).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'drive', value: '2WD' })]),
    );
  });

  it('mapNhtsaVin: FWD/RWD/AWD не ломаются', () => {
    const row = (driveType: string): Record<string, unknown> => ({
      Results: [{ Make: 'TOYOTA', Model: 'Camry', ModelYear: '2011', DriveType: driveType }],
    });
    expect(mapNhtsaVin(row('FWD/Front-Wheel Drive'))?.drive).toBe('FF');
    expect(mapNhtsaVin(row('RWD/Rear-Wheel Drive'))?.drive).toBe('FR');
    expect(mapNhtsaVin(row('AWD/All-Wheel Drive'))?.drive).toBe('4WD');
    expect(mapNhtsaVin(row('4WD/4-Wheel Drive'))?.drive).toBe('4WD');
  });
});
