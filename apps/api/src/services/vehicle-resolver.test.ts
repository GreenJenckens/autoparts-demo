import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { companies, siteCustomers, vehicleFramePrefixes, vehicleVinCache } from '@autopartsdemo/db';

import { useTestDatabase } from '../test/helpers.js';
import {
  VehicleResolveError,
  attachFapiMakes,
  frameTokens,
  mapNhtsaVin,
  normalizeVehicleQuery,
  resolveFrame,
  resolveVehicle,
} from './vehicle-resolver.js';

const database = useTestDatabase();

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';

function nhtsaResponse(overrides: Record<string, unknown> = {}): Response {
  return new Response(
    JSON.stringify({
      Results: [
        {
          Make: 'TOYOTA',
          Model: 'Corolla',
          ModelYear: '2011',
          BodyClass: 'Sedan/Saloon',
          DriveType: 'FWD/Front-Wheel Drive',
          DisplacementL: '1.8',
          EngineCylinders: '4',
          FuelTypePrimary: 'Gasoline',
          TransmissionStyle: 'Automatic',
          Series: 'S',
          Trim: 'LE',
          PlantCountry: 'JAPAN',
          VehicleType: 'PASSENGER CAR',
          Doors: '4',
          ErrorCode: '0',
          ...overrides,
        },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

async function insertNze141(): Promise<void> {
  await database.db.insert(vehicleFramePrefixes).values([
    {
      prefix: 'NZE141',
      make: 'Toyota',
      model: 'Corolla Axio',
      generation: 'E140',
      bodyType: 'седан',
      yearsFrom: 2006,
      yearsTo: 2012,
      engine: '1.5 1NZ-FE',
      drive: 'FF',
    },
    {
      prefix: 'NZE141',
      make: 'Toyota',
      model: 'Corolla Fielder',
      generation: 'E140',
      bodyType: 'универсал',
      yearsFrom: 2006,
      yearsTo: 2012,
      engine: '1.5 1NZ-FE',
      drive: 'FF',
    },
  ]);
}

beforeEach(async () => {
  await database.db.delete(vehicleFramePrefixes);
  await database.db.delete(vehicleVinCache);
  await database.db.delete(siteCustomers);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('нормализация VIN/кузова', () => {
  it('распознаёт 17-символьный VIN и отсекает I/O/Q', () => {
    expect(normalizeVehicleQuery(' 000demac7t0000003 ')).toMatchObject({
      kind: 'vin',
      vin: '000DEMAC7T0000003',
    });
    expect(() => normalizeVehicleQuery('000DEMAC7T000000I')).toThrow(VehicleResolveError);
  });

  it('распознаёт кузов с регламентным префиксом и без', () => {
    expect(normalizeVehicleQuery('cba-z33-123456')).toMatchObject({ kind: 'frame', normalized: 'CBA-Z33-123456' });
    expect(normalizeVehicleQuery('NZE141-6051234')).toMatchObject({ kind: 'frame', normalized: 'NZE141-6051234' });
    expect(normalizeVehicleQuery('NZE1416051234')).toMatchObject({ kind: 'frame', normalized: 'NZE1416051234' });
  });

  it('не принимает мусор', () => {
    expect(() => normalizeVehicleQuery('!!!')).toThrow(VehicleResolveError);
    expect(() => normalizeVehicleQuery('AB')).toThrow(VehicleResolveError);
  });

  it('строит токены для CBA-Z33 и DBA-NZE141', () => {
    expect(frameTokens('CBA-Z33-123456')).toEqual(expect.arrayContaining(['Z33', 'CBAZ33123456']));
    expect(frameTokens('DBA-NZE141-123456')).toEqual(expect.arrayContaining(['NZE141', 'DBANZE141123456']));
  });
});

describe('frame decoder', () => {
  it('находит все варианты одного кода кузова', async () => {
    await insertNze141();
    const result = await resolveFrame(database.db, 'NZE141-6051234');
    expect(result.chassisCode).toBe('NZE141');
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates.map((item) => item.model).sort()).toEqual(['Corolla Axio', 'Corolla Fielder']);
    expect(result.candidates[0]?.source).toBe('frame');
    expect(result.candidates[0]?.confidence).toBe('probable');
    expect(result.candidates[0]?.characteristics.some((item) => item.key === 'engine')).toBe(true);
  });

  it('срезает регламентный префикс CBA у Z33', async () => {
    await database.db.insert(vehicleFramePrefixes).values({
      prefix: 'Z33',
      make: 'Nissan',
      model: '350Z',
      generation: 'Z33',
      fapiModelName: '350Z',
      fapiGenerationCode: 'Z33',
    });
    const result = await resolveFrame(database.db, 'CBA-Z33-123456');
    expect(result.chassisCode).toBe('Z33');
    expect(result.candidates[0]).toMatchObject({ make: 'Nissan', model: '350Z', fapiModelName: '350Z' });
  });

  it('не выдумывает автомобиль для неизвестного кода', async () => {
    const result = await resolveFrame(database.db, 'XXXX999-1');
    expect(result.candidates).toEqual([]);
    expect(result.chassisCode).toBeNull();
  });
});

describe('VIN decoder', () => {
  it('маппит ответ NHTSA в кандидата с характеристиками', () => {
    const candidate = mapNhtsaVin({
      Results: [
        {
          Make: 'TOYOTA',
          Model: 'Corolla',
          ModelYear: '2011',
          BodyClass: 'Sedan/Saloon',
          DriveType: 'FWD/Front-Wheel Drive',
          DisplacementL: '1.8',
          EngineCylinders: '4',
          FuelTypePrimary: 'Gasoline',
          TransmissionStyle: 'Automatic',
          Series: 'S',
          Trim: 'LE',
          PlantCountry: 'JAPAN',
          VehicleType: 'PASSENGER CAR',
          Doors: '4',
        },
      ],
    });
    expect(candidate).toMatchObject({
      source: 'vin',
      make: 'Toyota',
      model: 'Corolla',
      yearsFrom: 2011,
      yearsTo: 2011,
      drive: 'FF',
      confidence: 'decoded',
    });
    expect(candidate?.characteristics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'engine', value: expect.stringContaining('1.8') }),
        expect.objectContaining({ key: 'plant', value: 'JAPAN' }),
      ]),
    );
  });

  it('возвращает null, если NHTSA не дал ни марки, ни модели, ни года', () => {
    expect(mapNhtsaVin({ Results: [{ Make: '', Model: '', ModelYear: '', ErrorCode: '7' }] })).toBeNull();
  });

  it('использует Auto.dev для EU VIN, если ключ задан, и кэширует ответ', async () => {
    await database.db.insert(companies).values({ id: COMPANY_ID, name: 'Test Company' });
    const autoDevPayload = {
      vin: '000DEMAB6T0000002',
      vinValid: true,
      wmi: '000',
      origin: 'United Kingdom',
      checksum: true,
      yearEncoded: false,
      year: 2007,
      ambiguous: false,
      yearAmbiguous: false,
      make: 'Toyota',
      model: 'Auris',
      body: '5 Doors Hatchback',
      engine: '1.6L L4 DOHC 16V FWD',
      drive: 'Front Wheel Drive',
      transmission: '5-Speed Manual',
      fuel: 'Gasoline',
      doors: 4,
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(autoDevPayload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const first = await resolveVehicle({
      db: database.db,
      companyId: COMPANY_ID,
      query: '000DEMAB6T0000002',
      fetchImpl: fetchMock as unknown as typeof fetch,
      autoDevApiKey: 'test-key',
    });
    expect(first.candidates[0]).toMatchObject({
      make: 'Toyota',
      model: 'Auris',
      yearsFrom: 2007,
      bodyType: '5 Doors Hatchback',
      engine: '1.6L L4 DOHC 16V FWD',
      drive: 'FF',
    });
    expect(first.candidates[0]?.notes).toContain('не закодирован');

    const second = await resolveVehicle({
      db: database.db,
      companyId: COMPANY_ID,
      query: '000DEMAB6T0000002',
      fetchImpl: fetchMock as unknown as typeof fetch,
      autoDevApiKey: 'test-key',
    });
    expect(second.candidates[0]).toMatchObject({ make: 'Toyota', model: 'Auris' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('кэширует VIN: второй запрос не идёт в сеть', async () => {
    await database.db.insert(companies).values({ id: COMPANY_ID, name: 'Test Company' });
    const fetchMock = vi.fn(async () => nhtsaResponse());
    const first = await resolveVehicle({
      db: database.db,
      companyId: COMPANY_ID,
      query: '000DEMAC7T0000003',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(first.candidates[0]).toMatchObject({ make: 'Toyota', model: 'Corolla', yearsFrom: 2011 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = await resolveVehicle({
      db: database.db,
      companyId: COMPANY_ID,
      query: '000DEMAC7T0000003',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(second.candidates[0]).toMatchObject({ make: 'Toyota', model: 'Corolla' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('attachFapiMakes', () => {
  it('подставляет id марки FAPI без изменения остальных полей', async () => {
    const candidate = mapNhtsaVin({
      Results: [{ Make: 'NISSAN', Model: 'Serena', ModelYear: '2012' }],
    });
    expect(candidate).not.toBeNull();
    const [attached] = await attachFapiMakes(candidate === null ? [] : [candidate], [
      { id: 42, name: 'NISSAN' },
    ]);
    expect(attached).toMatchObject({ make: 'Nissan', fapiMakeId: 42, fapiMakeName: 'NISSAN' });
  });
});
