/**
 * Определение автомобиля по VIN или номеру кузова.
 *
 * VIN — бесплатный NHTSA vPIC (без ключа), с кэшем в vehicle_vin_cache.
 * Кузов — собственный справочник vehicle_frame_prefixes. Один код кузова
 * может давать несколько вариантов, поэтому наружу отдаётся список кандидатов,
 * а не «единственно верный» автомобиль.
 */
import type { Database } from '@autopartsdemo/db';
import { vehicleFramePrefixes, vehicleVinCache } from '@autopartsdemo/db';
import { and, eq, gt } from 'drizzle-orm';

import { sha256Hex } from '../lib/crypto.js';
import { decodeAutoDevVin, type AutoDevVin } from './auto-dev.js';

export const VEHICLE_RESOLVE_VALIDATION = 'VEHICLE_RESOLVE_VALIDATION';
export const VEHICLE_RESOLVE_UNAVAILABLE = 'VEHICLE_RESOLVE_UNAVAILABLE';

export class VehicleResolveError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = 'VehicleResolveError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export type VehicleInputKind = 'vin' | 'frame';
export type VehicleCandidateConfidence = 'decoded' | 'verified' | 'probable';

export interface VehicleCharacteristic {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

export interface VehicleCandidate {
  readonly id: string;
  readonly source: VehicleInputKind;
  readonly make: string;
  readonly model: string;
  readonly generation: string | null;
  readonly bodyType: string | null;
  readonly yearsFrom: number | null;
  readonly yearsTo: number | null;
  readonly engine: string | null;
  readonly drive: string | null;
  readonly transmission: string | null;
  readonly confidence: VehicleCandidateConfidence;
  readonly sourceUrl: string | null;
  readonly chassisCode: string | null;
  readonly notes: string | null;
  readonly fapiMakeId: number | null;
  readonly fapiMakeName: string | null;
  readonly fapiModelName: string | null;
  readonly fapiGenerationCode: string | null;
  readonly characteristics: readonly VehicleCharacteristic[];
}

export interface VehicleResolveResult {
  readonly input: {
    readonly kind: VehicleInputKind;
    readonly label: string;
    readonly hash: string;
  };
  readonly candidates: readonly VehicleCandidate[];
  readonly warnings: readonly string[];
}

export interface ResolveVehicleOptions {
  readonly db: Database;
  readonly companyId: string;
  readonly query: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly autoDevApiKey?: string;
}

export interface NormalizedVehicleQuery {
  readonly kind: VehicleInputKind;
  readonly normalized: string;
  readonly vin?: string;
  readonly frame?: string;
}

const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/u;
const VIN_CHARS_RE = /^[A-Z0-9]{17}$/u;
const FRAME_INPUT_RE = /^[A-Z0-9-]{4,40}$/u;
const VIN_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1_000;
const NHTSA_URL = 'https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues';

const MAKE_DISPLAY: Readonly<Record<string, string>> = {
  TOYOTA: 'Toyota',
  NISSAN: 'Nissan',
  HONDA: 'Honda',
  MAZDA: 'Mazda',
  SUBARU: 'Subaru',
  MITSUBISHI: 'Mitsubishi',
  SUZUKI: 'Suzuki',
  DAIHATSU: 'Daihatsu',
  LEXUS: 'Lexus',
  ISUZU: 'Isuzu',
  INFINITI: 'Infiniti',
  ACURA: 'Acura',
  BMW: 'BMW',
  'MERCEDES-BENZ': 'Mercedes-Benz',
  VOLKSWAGEN: 'Volkswagen',
  AUDI: 'Audi',
  PORSCHE: 'Porsche',
  VOLVO: 'Volvo',
  FORD: 'Ford',
  CHEVROLET: 'Chevrolet',
  HYUNDAI: 'Hyundai',
  KIA: 'Kia',
  LADA: 'LADA',
  UAZ: 'UAZ',
  GAZ: 'GAZ',
};

function displayMake(raw: string): string {
  const trimmed = raw.trim();
  return MAKE_DISPLAY[trimmed.toUpperCase()] ?? trimmed;
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function int(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value !== 'string') return null;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function maskTail(value: string): string {
  const compact = value.replace(/-/gu, '');
  return compact.length <= 4 ? '••••' : `••••${compact.slice(-4)}`;
}

/** Нормализует ввод: VIN 17 символов либо номер кузова. */
export function normalizeVehicleQuery(raw: string): NormalizedVehicleQuery {
  const compact = raw.trim().toUpperCase().replace(/\s+/gu, '');
  if (compact.length === 0) {
    throw new VehicleResolveError(VEHICLE_RESOLVE_VALIDATION, 'Укажите VIN или номер кузова', 400);
  }
  if (compact.length > 40 || !FRAME_INPUT_RE.test(compact)) {
    throw new VehicleResolveError(
      VEHICLE_RESOLVE_VALIDATION,
      'VIN или номер кузова содержит недопустимые символы',
      400,
    );
  }

  if (compact.length === 17 && VIN_CHARS_RE.test(compact)) {
    if (!VIN_RE.test(compact)) {
      throw new VehicleResolveError(
        VEHICLE_RESOLVE_VALIDATION,
        'VIN не должен содержать буквы I, O, Q',
        400,
      );
    }
    return { kind: 'vin', normalized: compact, vin: compact };
  }

  const frame = compact.replace(/-/gu, '');
  if (frame.length < 4) {
    throw new VehicleResolveError(VEHICLE_RESOLVE_VALIDATION, 'Слишком короткий номер кузова', 400);
  }
  return { kind: 'frame', normalized: compact, frame };
}

function candidateId(source: VehicleInputKind, parts: readonly (string | null)[]): string {
  return sha256Hex(`${source}|${parts.map((part) => part ?? '').join('|')}`).slice(0, 16);
}

function vinInputHash(vin: string): string {
  // v3: не использовать старый частичный кэш NHTSA и кэш без новых полей.
  return sha256Hex(`vehicle:vin:v3:${vin}`);
}

function frameInputHash(frame: string): string {
  return sha256Hex(`vehicle:frame:${frame}`);
}

function frameInputLabel(prefix: string, frame: string): string {
  const serial = frame.startsWith(prefix) ? frame.slice(prefix.length) : '';
  return `Кузов ${prefix}${serial.length > 0 ? `-${maskTail(serial)}` : ''}`;
}

export function vinInputLabel(vin: string): string {
  return `VIN ${maskTail(vin)}`;
}

/**
 * Приводит DriveType из декодеров (NHTSA vPIC / Auto.dev) к обозначениям
 * справочника кузовов: FF / FR / 4WD / 2WD. Важно: «4x2» — это 4 колеса и
 * 2 ведущих, а не полный привод; старый regex /(all|4|awd)/ ошибочно ловил
 * «4» в «4x2» и превращал его в 4WD. FWD/RWD проверяются раньше 4x2.
 */
export function mapDriveType(raw: string | null): string | null {
  if (raw === null) return null;
  const value = raw.trim();
  if (value.length === 0) return null;
  if (/front|fwd|передн/iu.test(value)) return 'FF';
  if (/rear|rwd|задн/iu.test(value)) return 'FR';
  if (/^(?:4\s*[x×]\s*2|2wd|two[\s-]*wheel)/iu.test(value)) return '2WD';
  if (
    /(?:^|[^a-z0-9])(?:awd|4wd|4\s*[x×]\s*4)(?:$|[^a-z0-9])|all[\s-]*wheel|four[\s-]*wheel|4[\s-]*wheel|полный/iu.test(
      value,
    )
  ) {
    return '4WD';
  }
  return value;
}

/** Собирает человекочитаемые характеристики из ответа NHTSA. */
export function mapNhtsaVin(payload: unknown): VehicleCandidate | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const results = (payload as { Results?: unknown }).Results;
  if (!Array.isArray(results) || results.length === 0) return null;
  const raw = results[0];
  if (typeof raw !== 'object' || raw === null) return null;
  const row = raw as Record<string, unknown>;

  const make = text(row['Make']);
  const model = text(row['Model']);
  const parsedYear = int(row['ModelYear']);
  const year = parsedYear !== null && parsedYear >= 1900 ? parsedYear : null;
  if (make === null && model === null && year === null) return null;

  const bodyType = text(row['BodyClass']);
  const driveRaw = text(row['DriveType']);
  const drive = mapDriveType(driveRaw);
  const transmission = text(row['TransmissionStyle']);
  const fuel = text(row['FuelTypePrimary']);
  const displacement = text(row['DisplacementL']);
  const cylinders = int(row['EngineCylinders']);
  const engineModel = text(row['EngineModel']);
  const engineParts = [
    engineModel,
    displacement === null ? null : `${displacement} л`,
    cylinders === null ? null : `${cylinders} цил.`,
    fuel,
  ].filter((part): part is string => part !== null);
  const engine = engineParts.length > 0 ? engineParts.join(', ') : null;

  const displayMakeName = make === null ? 'Неизвестная марка' : displayMake(make);
  const displayModel = model ?? 'Модель не определена';
  const characteristics: VehicleCharacteristic[] = [];
  const add = (key: string, label: string, value: string | null): void => {
    if (value !== null && value.length > 0) characteristics.push({ key, label, value });
  };
  add('make', 'Марка', make === null ? null : displayMakeName);
  add('model', 'Модель', model);
  add('year', 'Год выпуска', year === null ? null : String(year));
  add('body', 'Кузов', bodyType);
  add('engine', 'Двигатель', engine);
  add('drive', 'Привод', drive);
  add('transmission', 'КПП', transmission);
  add('fuel', 'Топливо', fuel);
  add('series', 'Серия', text(row['Series']));
  add('trim', 'Комплектация', text(row['Trim']));
  add('plant', 'Страна сборки', text(row['PlantCountry']));
  add('vehicleType', 'Тип ТС', text(row['VehicleType']));
  add('doors', 'Двери', text(row['Doors']));

  return {
    id: candidateId('vin', [displayMakeName, displayModel, year === null ? null : String(year), bodyType]),
    source: 'vin',
    make: displayMakeName,
    model: displayModel,
    generation: null,
    bodyType,
    yearsFrom: year,
    yearsTo: year,
    engine,
    drive,
    transmission,
    confidence: 'decoded',
    sourceUrl: 'https://vpic.nhtsa.dot.gov/decoder/',
    chassisCode: null,
    notes:
      make === null || model === null || year === null
        ? 'NHTSA расшифровал VIN частично — проверьте марку, модель и год.'
        : 'Данные бесплатного декодера NHTSA vPIC. Для JDM/EU VIN возможна неполная расшифровка.',
    fapiMakeId: null,
    fapiMakeName: null,
    fapiModelName: model,
    fapiGenerationCode: null,
    characteristics,
  };
}

function autoDevCandidate(data: AutoDevVin): VehicleCandidate {
  const drive = mapDriveType(data.drive);
  const characteristics: VehicleCharacteristic[] = [];
  const add = (key: string, label: string, value: string | null): void => {
    if (value !== null && value.length > 0) characteristics.push({ key, label, value });
  };
  add('make', 'Марка', data.make);
  add('model', 'Модель', data.model);
  add('year', 'Год выпуска', data.year === null ? null : String(data.year));
  add('body', 'Кузов', data.body);
  add('engine', 'Двигатель', data.engine);
  add('drive', 'Привод', drive);
  add('transmission', 'КПП', data.transmission);
  add('fuel', 'Топливо', data.fuel);
  add('trim', 'Комплектация', data.trim);
  add('style', 'Исполнение', data.style);
  add('origin', 'Страна происхождения', data.origin);

  const notes = [
    'Данные Auto.dev Global VIN Decode.',
    data.yearEncoded === false ? 'Год определён декодером, а не закодирован в VIN.' : null,
    data.checksum === false ? 'Контрольная цифра не совпадает — для европейских VIN это допустимо.' : null,
    data.ambiguous || data.yearAmbiguous ? 'Есть неоднозначность, подтвердите автомобиль по документам.' : null,
  ]
    .filter((item): item is string => item !== null)
    .join(' ');

  return {
    id: candidateId('vin', [data.make, data.model, data.year === null ? null : String(data.year), data.body]),
    source: 'vin',
    make: data.make,
    model: data.model,
    generation: null,
    bodyType: data.body,
    yearsFrom: data.year,
    yearsTo: data.year,
    engine: data.engine,
    drive,
    transmission: data.transmission,
    confidence: 'decoded',
    sourceUrl: 'https://www.auto.dev/vin',
    chassisCode: null,
    notes,
    fapiMakeId: null,
    fapiMakeName: null,
    fapiModelName: data.model,
    fapiGenerationCode: null,
    characteristics,
  };
}

async function decodeVin(
  vin: string,
  fetchImpl: typeof fetch,
): Promise<VehicleCandidate | null> {
  const url = `${NHTSA_URL}/${encodeURIComponent(vin)}?format=json`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new VehicleResolveError(
      VEHICLE_RESOLVE_UNAVAILABLE,
      'Бесплатный VIN-декодер временно недоступен. Попробуйте позже или введите номер кузова.',
      503,
    );
  }
  if (!response.ok) {
    throw new VehicleResolveError(
      VEHICLE_RESOLVE_UNAVAILABLE,
      'Бесплатный VIN-декодер временно недоступен. Попробуйте позже.',
      503,
    );
  }
  try {
    return mapNhtsaVin(await response.json());
  } catch {
    throw new VehicleResolveError(
      VEHICLE_RESOLVE_UNAVAILABLE,
      'VIN-декодер вернул некорректный ответ. Попробуйте позже.',
      503,
    );
  }
}

interface VinCachePayload {
  readonly candidate: VehicleCandidate;
}

async function readVinCache(
  db: Database,
  companyId: string,
  hash: string,
  now: Date,
): Promise<VehicleCandidate | null> {
  const rows = await db
    .select({ payload: vehicleVinCache.payload })
    .from(vehicleVinCache)
    .where(
      and(
        eq(vehicleVinCache.companyId, companyId),
        eq(vehicleVinCache.vinHash, hash),
        gt(vehicleVinCache.expiresAt, now),
      ),
    )
    .limit(1);
  const payload = rows[0]?.payload as unknown as VinCachePayload | undefined;
  return payload?.candidate ?? null;
}

async function writeVinCache(
  db: Database,
  companyId: string,
  hash: string,
  provider: string,
  candidate: VehicleCandidate,
  now: Date,
): Promise<void> {
  const payload: VinCachePayload = { candidate };
  await db
    .insert(vehicleVinCache)
    .values({
      companyId,
      vinHash: hash,
      provider,
      payload: payload as unknown as Record<string, unknown>,
      fetchedAt: now,
      expiresAt: new Date(now.getTime() + VIN_CACHE_TTL_MS),
    })
    .onConflictDoUpdate({
      target: [vehicleVinCache.companyId, vehicleVinCache.vinHash],
      set: {
        payload: payload as unknown as Record<string, unknown>,
        fetchedAt: now,
        expiresAt: new Date(now.getTime() + VIN_CACHE_TTL_MS),
      },
    });
}

/** Все токены, которые могут быть кодом кузова: `CBA-Z33-123` → Z33, CBAZ33123, … */
export function frameTokens(normalized: string): string[] {
  const parts = normalized.split('-').filter((part) => part.length > 0);
  const tokens = new Set<string>();
  tokens.add(normalized.replace(/-/gu, ''));
  for (let index = 0; index < parts.length; index += 1) {
    tokens.add(parts.slice(index).join(''));
    tokens.add(parts[index] ?? '');
  }
  return [...tokens].filter((token) => token.length >= 2).sort((a, b) => b.length - a.length);
}

function matchFramePrefix(
  normalized: string,
  prefixes: readonly string[],
): { prefix: string; rows: string[] } | null {
  const byPrefix = new Map<string, string[]>();
  for (const prefix of prefixes) {
    const rows = byPrefix.get(prefix) ?? [];
    rows.push(prefix);
    byPrefix.set(prefix, rows);
  }
  const tokens = frameTokens(normalized);
  for (const token of tokens) {
    if (byPrefix.has(token)) return { prefix: token, rows: [token] };
  }
  const compact = normalized.replace(/-/gu, '');
  const longest = [...prefixes]
    .filter((prefix) => compact.startsWith(prefix))
    .sort((a, b) => b.length - a.length)[0];
  return longest === undefined ? null : { prefix: longest, rows: [longest] };
}

function frameCandidate(row: typeof vehicleFramePrefixes.$inferSelect): VehicleCandidate {
  const years =
    row.yearsFrom === null && row.yearsTo === null
      ? null
      : row.yearsFrom === row.yearsTo
        ? String(row.yearsFrom)
        : `${row.yearsFrom ?? '…'}–${row.yearsTo ?? '…'}`;
  const characteristics: VehicleCharacteristic[] = [
    { key: 'make', label: 'Марка', value: row.make },
    { key: 'model', label: 'Модель', value: row.model },
    ...(row.generation.length > 0
      ? [{ key: 'generation', label: 'Поколение', value: row.generation }]
      : []),
    ...(years === null ? [] : [{ key: 'years', label: 'Годы', value: years }]),
    ...(row.bodyType === null ? [] : [{ key: 'body', label: 'Кузов', value: row.bodyType }]),
    ...(row.engine === null ? [] : [{ key: 'engine', label: 'Двигатель', value: row.engine }]),
    ...(row.drive === null ? [] : [{ key: 'drive', label: 'Привод', value: row.drive }]),
    ...(row.transmission === null
      ? []
      : [{ key: 'transmission', label: 'КПП', value: row.transmission }]),
  ];

  return {
    id: candidateId('frame', [row.prefix, row.make, row.model, row.generation]),
    source: 'frame',
    make: row.make,
    model: row.model,
    generation: row.generation.length > 0 ? row.generation : null,
    bodyType: row.bodyType,
    yearsFrom: row.yearsFrom,
    yearsTo: row.yearsTo,
    engine: row.engine,
    drive: row.drive,
    transmission: row.transmission,
    confidence: row.confidence === 'verified' ? 'verified' : 'probable',
    sourceUrl: row.sourceUrl,
    chassisCode: row.prefix,
    notes: row.notes,
    fapiMakeId: null,
    fapiMakeName: null,
    fapiModelName: row.fapiModelName,
    fapiGenerationCode: row.fapiGenerationCode,
    characteristics,
  };
}

/** Ищет кандидатов по номеру кузова в локальном справочнике. */
export async function resolveFrame(
  db: Database,
  normalized: string,
): Promise<{ candidates: VehicleCandidate[]; chassisCode: string | null }> {
  const rows = await db
    .select()
    .from(vehicleFramePrefixes)
    .where(eq(vehicleFramePrefixes.enabled, true));
  const byPrefix = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = byPrefix.get(row.prefix) ?? [];
    list.push(row);
    byPrefix.set(row.prefix, list);
  }
  const match = matchFramePrefix(
    normalized,
    [...byPrefix.keys()],
  );
  if (match === null) return { candidates: [], chassisCode: null };
  const matchedRows = (byPrefix.get(match.prefix) ?? []).sort((a, b) =>
    `${a.make} ${a.model}`.localeCompare(`${b.make} ${b.model}`, 'ru'),
  );
  return {
    candidates: matchedRows.map(frameCandidate),
    chassisCode: match.prefix,
  };
}

export async function resolveVehicle(options: ResolveVehicleOptions): Promise<VehicleResolveResult> {
  const now = options.now?.() ?? new Date();
  const normalized = normalizeVehicleQuery(options.query);
  const fetchImpl = options.fetchImpl ?? fetch;

  if (normalized.kind === 'vin' && normalized.vin !== undefined) {
    const hash = vinInputHash(normalized.vin);
    const cached = await readVinCache(options.db, options.companyId, hash, now);
    if (cached !== null) {
      return {
        input: { kind: 'vin', label: vinInputLabel(normalized.vin), hash },
        candidates: [cached],
        warnings: [],
      };
    }
    let candidate: VehicleCandidate | null = null;
    let provider = 'nhtsa';
    if (options.autoDevApiKey !== undefined && options.autoDevApiKey.trim().length > 0) {
      const autoDev = await decodeAutoDevVin(normalized.vin, options.autoDevApiKey, fetchImpl);
      if (autoDev.status === 'ok') {
        candidate = autoDevCandidate(autoDev.data);
        provider = 'auto.dev';
      }
    }
    if (candidate === null) {
      candidate = await decodeVin(normalized.vin, fetchImpl);
    }
    if (candidate === null) {
      return {
        input: { kind: 'vin', label: vinInputLabel(normalized.vin), hash },
        candidates: [],
        warnings: [
          'VIN не распознан бесплатным декодером. Проверьте номер или введите номер кузова.',
        ],
      };
    }
    await writeVinCache(options.db, options.companyId, hash, provider, candidate, now);
    return {
      input: { kind: 'vin', label: vinInputLabel(normalized.vin), hash },
      candidates: [candidate],
      warnings: [],
    };
  }

  const frame = normalized.frame ?? normalized.normalized;
  const hash = frameInputHash(frame);
  const resolved = await resolveFrame(options.db, normalized.normalized);
  if (resolved.candidates.length === 0) {
    return {
      input: {
        kind: 'frame',
        label: `Кузов ${maskTail(frame)}`,
        hash,
      },
      candidates: [],
      warnings: [
        'Код кузова не найден в справочнике. Выберите автомобиль вручную по марке и модели.',
      ],
    };
  }
  return {
    input: {
      kind: 'frame',
      label: frameInputLabel(resolved.chassisCode ?? '', frame),
      hash,
    },
    candidates: resolved.candidates,
    warnings: [],
  };
}

/** Сопоставляет кандидатов с марками FAPI (без платных modelList). */
export async function attachFapiMakes(
  candidates: readonly VehicleCandidate[],
  makes: readonly { id: number; name: string }[],
): Promise<VehicleCandidate[]> {
  const byName = new Map<string, { id: number; name: string }>();
  for (const make of makes) byName.set(make.name.trim().toUpperCase(), make);
  return candidates.map((candidate) => {
    const match = byName.get(candidate.make.trim().toUpperCase());
    if (match === undefined) return candidate;
    return { ...candidate, fapiMakeId: match.id, fapiMakeName: match.name };
  });
}
