/**
 * Runtime-конфигурация поставщиков из зашифрованного хранилища (срез 10A2).
 *
 * Источник конфигурации — `integration_secrets` (kind='supplier'), значения
 * расшифровываются через `services/integration-secrets#getSecret`. Несекретные
 * параметры подключения (`supplier_connections.settings`, allowlist
 * endpoint/account/note/priority) учитываются там, где нужны адаптеру
 * (например, endpoint Мегароса).
 *
 * Правила:
 * - per-company реестр: у каждой компании свои секреты и настройки;
 * - без секрета — fallback на env/live-реестр (`deps.suppliers`), поведение
 *   прежнее; нет ни того, ни другого — адаптер blocked_external;
 * - секрет есть, но неполный/невалидный или не расшифровывается — поставщик
 *   остаётся `blocked_external` с безопасной причиной (без значений секрета),
 *   fallback НЕ подставляется: сохранённый, но битый секрет не маскируется env;
 * - `supplier_connections.enabled=false` — поставщик blocked_external;
 * - кэш per-app+company с отпечатком (presence: keyVersion/updatedAt +
 *   connections: enabled/updatedAt/settings): правка секрета/настроек из другого
 *   процесса обнаруживается без рестарта; `invalidateSupplierRuntime(companyId)`
 *   сбрасывает кэш сразу после PUT/DELETE секрета и PATCH поставщика;
 * - значения секретов не логируются и не возвращаются: наружу только id,
 *   статусы и безопасные причины.
 *
 * Маппинг полей (совпадает с CRM `integrations-model.ts`):
 *   rossko  {key1, key2, deliveryId?, addressId?}  (deliveryId обязателен для поиска)
 *   voskhod {apiKey}
 *   unicon  {apiKey} | {login, password}
 *   forum   {login, password}
 *   atrust  {token}
 *   tiss    {apiKey, contractId, outletId, legalOrganizationId?}
 *   megaros {endpoint (или settings.endpoint), login, passwordMd5}
 *   armtek  {login, password, vkorg, kunnrRg, kunnrZa?, incoterms?, vbeln?, program?}
 */

import { createHash } from 'node:crypto';

import type { Database, SupplierConnection } from '@autopartsdemo/db';
import type {
  ArmtekConfig,
  ATrustConfig,
  ForumConfig,
  HttpTransport,
  IntegrationStatus,
  MegarosConfig,
  RosskoConfig,
  SupplierAdapter,
  SupplierConfigs,
  SupplierId,
  SupplierOrderBlocked,
  SupplierOrderContext,
  SupplierOrderResult,
  SupplierRegistry,
  SupplierSearchResult,
  TissConfig,
  UniconConfig,
  VoskhodConfig,
} from '@autopartsdemo/integrations';
import {
  SUPPLIER_IDS,
  SUPPLIERS,
  createSupplierRegistry,
  createSupplierRegistryFromAdapters,
} from '@autopartsdemo/integrations';

import { listSupplierConnections } from '../services/catalog-settings.js';
import {
  getSecret,
  listSecretPresence,
  type SecretPresence,
} from '../services/integration-secrets.js';

/** Конфиг одного поставщика, который умеет собрать этот модуль. */
export type SupplierRuntimeConfig =
  | RosskoConfig
  | VoskhodConfig
  | UniconConfig
  | ForumConfig
  | ATrustConfig
  | TissConfig
  | MegarosConfig
  | ArmtekConfig;

export interface SupplierConfigBuildInput {
  /** Расшифрованные секреты по integration_id (только известные поставщики). */
  readonly secrets: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  /** Несекретные настройки подключения по supplier_id. */
  readonly settings?: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
}

export interface SupplierConfigBuildResult {
  /** Валидные конфиги; отсутствующий ключ = нет секрета/секрет неполный. */
  readonly configs: SupplierConfigs;
  /** Безопасные причины, почему секрет не превратился в конфиг (без значений). */
  readonly reasons: ReadonlyMap<string, string>;
}

type ParsedSupplierConfig =
  | { readonly ok: true; readonly config: SupplierRuntimeConfig }
  | { readonly ok: false; readonly reason: string };

const MAX_SECRET_FIELD_LENGTH = 512;
const MD5_PATTERN = /^[a-f0-9]{32}$/u;
const CONTROL_CHARS_PATTERN = /[\u0000-\u001f\u007f\ud800-\udfff\ufffe\uffff]/u;

/** Обязательное непустое значение секрета (trim). */
function secretText(
  secret: Readonly<Record<string, unknown>>,
  key: string,
  maximum = MAX_SECRET_FIELD_LENGTH,
): string | null {
  const value = secret[key];
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length === 0 || text.length > maximum || CONTROL_CHARS_PATTERN.test(text)) return null;
  return text;
}

/** Пароль: не trim-ится (пароли поставщиков могут содержать внешние пробелы). */
function secretPassword(
  secret: Readonly<Record<string, unknown>>,
  key: string,
  maximum = MAX_SECRET_FIELD_LENGTH,
): string | null {
  const value = secret[key];
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > maximum || CONTROL_CHARS_PATTERN.test(value)) return null;
  return value;
}

function missingFields(
  secret: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): string[] {
  return fields.filter((field) => secretText(secret, field) === null);
}

function missingReason(title: string, missing: readonly string[]): ParsedSupplierConfig {
  return {
    ok: false,
    reason: `${title}: в секрете не заполнены обязательные поля: ${missing.join(', ')}.`,
  };
}

function settingsText(
  settings: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string | null {
  if (settings === undefined) return null;
  return secretText(settings, key);
}

function parseRossko(secret: Readonly<Record<string, unknown>>, title: string): ParsedSupplierConfig {
  const missing = missingFields(secret, ['key1', 'key2', 'deliveryId']);
  if (missing.length > 0) return missingReason(title, missing);
  const key1 = secretText(secret, 'key1');
  const key2 = secretText(secret, 'key2');
  const deliveryId = secretText(secret, 'deliveryId');
  if (key1 === null || key2 === null || deliveryId === null) {
    return missingReason(title, ['key1', 'key2', 'deliveryId']);
  }
  const addressId = secretText(secret, 'addressId');
  return {
    ok: true,
    config: { key1, key2, deliveryId, ...(addressId === null ? {} : { addressId }) },
  };
}

function parseVoskhod(secret: Readonly<Record<string, unknown>>, title: string): ParsedSupplierConfig {
  const apiKey = secretText(secret, 'apiKey');
  return apiKey === null ? missingReason(title, ['apiKey']) : { ok: true, config: { apiKey } };
}

function parseUnicon(secret: Readonly<Record<string, unknown>>, title: string): ParsedSupplierConfig {
  const apiKey = secretText(secret, 'apiKey');
  if (apiKey !== null) return { ok: true, config: { apiKey } };
  const missing = missingFields(secret, ['login', 'password']);
  if (missing.length > 0) return missingReason(title, missing);
  const login = secretText(secret, 'login');
  const password = secretPassword(secret, 'password');
  if (login === null || password === null) return missingReason(title, ['login', 'password']);
  return { ok: true, config: { login, password } };
}

function parseForum(secret: Readonly<Record<string, unknown>>, title: string): ParsedSupplierConfig {
  const login = secretText(secret, 'login');
  const password = secretPassword(secret, 'password');
  const missing: string[] = [];
  if (login === null) missing.push('login');
  if (password === null) missing.push('password');
  if (missing.length > 0) return missingReason(title, missing);
  return { ok: true, config: { login: login as string, password: password as string } };
}

function parseATrust(secret: Readonly<Record<string, unknown>>, title: string): ParsedSupplierConfig {
  const token = secretText(secret, 'token');
  return token === null ? missingReason(title, ['token']) : { ok: true, config: { token } };
}

function parseTiss(secret: Readonly<Record<string, unknown>>, title: string): ParsedSupplierConfig {
  const missing = missingFields(secret, ['apiKey', 'contractId', 'outletId']);
  if (missing.length > 0) return missingReason(title, missing);
  const apiKey = secretText(secret, 'apiKey');
  const contractId = secretText(secret, 'contractId');
  const outletId = secretText(secret, 'outletId');
  if (apiKey === null || contractId === null || outletId === null) {
    return missingReason(title, ['apiKey', 'contractId', 'outletId']);
  }
  const legalOrganizationId = secretText(secret, 'legalOrganizationId');
  return {
    ok: true,
    config: {
      apiKey,
      contractId,
      outletId,
      ...(legalOrganizationId === null ? {} : { legalOrganizationId }),
    },
  };
}

function parseMegaros(
  secret: Readonly<Record<string, unknown>>,
  settings: Readonly<Record<string, unknown>> | undefined,
  title: string,
): ParsedSupplierConfig {
  // endpoint — несекретный параметр: сначала секрет, затем настройки подключения.
  const endpoint = secretText(secret, 'endpoint') ?? settingsText(settings, 'endpoint');
  const login = secretText(secret, 'login');
  const rawPasswordMd5 = secretText(secret, 'passwordMd5');
  const rawPassword = secretText(secret, 'password');
  const missing: string[] = [];
  if (endpoint === null) missing.push('endpoint');
  if (login === null) missing.push('login');
  if (rawPasswordMd5 === null && rawPassword === null) missing.push('password');
  if (missing.length > 0) return missingReason(title, missing);
  // ABCP ждёт MD5 пароля: принимаем готовый хэш или считаем из обычного пароля.
  const passwordMd5 = (
    rawPasswordMd5 ?? createHash('md5').update(rawPassword as string, 'utf8').digest('hex')
  ).toLowerCase();
  if (!MD5_PATTERN.test(passwordMd5)) {
    return {
      ok: false,
      reason: `${title}: passwordMd5 должен содержать 32 hex-символа (MD5 пароля API).`,
    };
  }
  return { ok: true, config: { endpoint: endpoint as string, login: login as string, passwordMd5 } };
}

function parseArmtek(secret: Readonly<Record<string, unknown>>, title: string): ParsedSupplierConfig {
  const missing = missingFields(secret, ['login', 'password', 'vkorg', 'kunnrRg']);
  if (missing.length > 0) return missingReason(title, missing);
  const login = secretText(secret, 'login');
  const password = secretPassword(secret, 'password');
  const vkorg = secretText(secret, 'vkorg');
  const kunnrRg = secretText(secret, 'kunnrRg');
  if (login === null || password === null || vkorg === null || kunnrRg === null) {
    return missingReason(title, ['login', 'password', 'vkorg', 'kunnrRg']);
  }
  const kunnrZa = secretText(secret, 'kunnrZa');
  const incoterms = secretText(secret, 'incoterms');
  const vbeln = secretText(secret, 'vbeln');
  const program = secretText(secret, 'program');
  return {
    ok: true,
    config: {
      login,
      password,
      vkorg,
      kunnrRg,
      ...(kunnrZa === null ? {} : { kunnrZa }),
      ...(incoterms === null ? {} : { incoterms }),
      ...(vbeln === null ? {} : { vbeln }),
      ...(program === null ? {} : { program }),
    },
  };
}

function titleOf(id: SupplierId): string {
  return SUPPLIERS[id].title;
}

/**
 * Чистое преобразование расшифрованных секретов в конфиги адаптеров.
 * Экспортируется для тестов маппинга; БД и сеть не использует.
 */
export function buildSupplierConfigs(input: SupplierConfigBuildInput): SupplierConfigBuildResult {
  const configs: Record<string, SupplierRuntimeConfig> = {};
  const reasons = new Map<string, string>();

  for (const id of SUPPLIER_IDS) {
    const secret = input.secrets.get(id);
    if (secret === undefined) continue;
    const settings = input.settings?.get(id);
    const title = titleOf(id);
    let parsed: ParsedSupplierConfig;

    switch (id) {
      case 'rossko':
        parsed = parseRossko(secret, title);
        break;
      case 'voskhod':
        parsed = parseVoskhod(secret, title);
        break;
      case 'unicon':
        parsed = parseUnicon(secret, title);
        break;
      case 'forum':
        parsed = parseForum(secret, title);
        break;
      case 'atrust':
        parsed = parseATrust(secret, title);
        break;
      case 'tiss':
        parsed = parseTiss(secret, title);
        break;
      case 'partkom':
      case 'partkom_alt': {
        const login = secretText(secret, 'login');
        const password = secretText(secret, 'password');
        const miss: string[] = [];
        if (login === null) miss.push('login');
        if (password === null) miss.push('password');
        parsed = miss.length > 0
          ? { ok: false, reason: `${title}: не заданы ${miss.join(', ')}.` }
          : { ok: true, config: { login: login as string, password: password as string } };
        break;
      }
      case 'megaros':
        parsed = parseMegaros(secret, settings, title);
        break;
      case 'armtek':
        parsed = parseArmtek(secret, title);
        break;
      default:
        parsed = { ok: false, reason: 'Неизвестный поставщик.' };
    }

    if (parsed.ok) {
      if (id === 'partkom_alt') {
        configs.partkomAlt = parsed.config;
      } else {
        configs[id] = parsed.config;
      }
    } else {
      reasons.set(id, parsed.reason);
    }
  }

  return { configs: configs as SupplierConfigs, reasons };
}

// ─── Кэш и runtime-настройки ────────────────────────────────────────────────

/** TTL кэша адаптеров; отпечаток проверяется на каждом обращении. */
export const SUPPLIER_RUNTIME_CACHE_TTL_MS = 60_000;

export interface SupplierRuntimeOptions {
  /** Транспорт для сетевых адаптеров; без него валидный конфиг даёт status error. */
  readonly transport?: HttpTransport;
  /** Обёртка реестра (например, live read-only). */
  readonly wrapRegistry?: (registry: SupplierRegistry) => SupplierRegistry;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

export interface SupplierRuntimeDeps {
  readonly db?: Database;
  readonly suppliers?: SupplierRegistry;
}

interface RuntimeCacheEntry {
  readonly registry: SupplierRegistry;
  readonly fingerprint: string;
  readonly expiresAt: number;
}

const runtime: {
  transport: HttpTransport | undefined;
  wrapRegistry: ((registry: SupplierRegistry) => SupplierRegistry) | undefined;
  cacheTtlMs: number;
  now: () => number;
} = {
  transport: undefined,
  wrapRegistry: undefined,
  cacheTtlMs: SUPPLIER_RUNTIME_CACHE_TTL_MS,
  now: () => Date.now(),
};

const registryCache = new Map<string, RuntimeCacheEntry>();
const cacheKeysByCompany = new Map<string, Set<string>>();
const dbNamespaces = new WeakMap<object, number>();
const fallbackNamespaces = new WeakMap<object, number>();
let nextNamespace = 1;

/** Настраивает провайдер (вызывается из server.ts; в тестах — с fake transport). */
export function initSupplierRuntime(options: SupplierRuntimeOptions = {}): void {
  if (options.transport !== undefined) runtime.transport = options.transport;
  if (options.wrapRegistry !== undefined) runtime.wrapRegistry = options.wrapRegistry;
  if (options.cacheTtlMs !== undefined) {
    runtime.cacheTtlMs = Math.max(0, Math.floor(options.cacheTtlMs));
  }
  if (options.now !== undefined) runtime.now = options.now;
}

/** Полный сброс кэша и настроек (для изоляции тестов). */
export function resetSupplierRuntime(): void {
  registryCache.clear();
  cacheKeysByCompany.clear();
  runtime.transport = undefined;
  runtime.wrapRegistry = undefined;
  runtime.cacheTtlMs = SUPPLIER_RUNTIME_CACHE_TTL_MS;
  runtime.now = () => Date.now();
}

/** Сбрасывает кэш компании после изменения секрета/настроек (без рестарта). */
export function invalidateSupplierRuntime(companyId: string): void {
  const keys = cacheKeysByCompany.get(companyId);
  if (keys === undefined) return;
  for (const key of keys) registryCache.delete(key);
  cacheKeysByCompany.delete(companyId);
}

function namespaceOf(
  namespaces: WeakMap<object, number>,
  value: object,
): number {
  const existing = namespaces.get(value);
  if (existing !== undefined) return existing;
  const created = nextNamespace;
  nextNamespace += 1;
  namespaces.set(value, created);
  return created;
}

/**
 * Ключ кэша: экземпляр БД + fallback-реестр (env/live) + компания. Объект deps
 * может создаваться на каждый запрос, поэтому кэш к нему не привязывается.
 */
function cacheKeyFor(db: object, fallback: SupplierRegistry, companyId: string): string {
  return `${namespaceOf(dbNamespaces, db)}:${namespaceOf(fallbackNamespaces, fallback)}:${companyId}`;
}

function rememberCacheKey(companyId: string, key: string): void {
  const keys = cacheKeysByCompany.get(companyId) ?? new Set<string>();
  keys.add(key);
  cacheKeysByCompany.set(companyId, keys);
}

function applyRuntimeWrap(registry: SupplierRegistry): SupplierRegistry {
  return runtime.wrapRegistry === undefined ? registry : runtime.wrapRegistry(registry);
}

function stableSettingsJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return '';
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

/**
 * Отпечаток внешних изменений: версии/время секретов и настройки подключений.
 * Значения секретов сюда не попадают (в presence только метаданные).
 */
function fingerprintOf(
  presence: ReadonlyMap<string, SecretPresence>,
  connections: ReadonlyMap<string, SupplierConnection>,
): string {
  const parts: string[] = [];
  for (const id of [...presence.keys()].sort()) {
    const meta = presence.get(id);
    if (meta === undefined) continue;
    parts.push(`s:${id}:${meta.keyVersion}:${meta.updatedAt}`);
  }
  for (const id of [...connections.keys()].sort()) {
    const connection = connections.get(id);
    if (connection === undefined) continue;
    parts.push(
      `c:${id}:${connection.enabled ? 1 : 0}:${connection.updatedAt.toISOString()}:${stableSettingsJson(connection.settings)}`,
    );
  }
  return parts.join('|');
}

// ─── Адаптеры-заглушки ───────────────────────────────────────────────────────

const SECRET_MISSING = 'SUPPLIER_SECRET';
const DISABLED_MISSING = 'SUPPLIER_DISABLED';

function blockedAdapter(
  base: SupplierAdapter,
  reason: string,
  missing: readonly string[] = [SECRET_MISSING],
): SupplierAdapter {
  const id = base.id;
  const blockedSearch = (): SupplierSearchResult => ({
    status: 'blocked_external',
    supplierId: id,
    reason,
    missing: [...missing],
  });
  const blockedOrder = (): SupplierOrderBlocked => ({
    status: 'blocked_external',
    supplierId: id,
    reason,
    missing: [...missing],
  });
  const blockedContext = (): SupplierOrderContext => ({
    supplierId: id,
    title: base.title,
    status: 'blocked_external',
    reason,
    missing: [...missing],
    currency: 'RUB',
    capabilities: {
      submitOrder: false,
      checkOrder: false,
      partialDelivery: false,
      lineComments: false,
      paymentMethods: false,
    },
    paymentMethods: [],
    deliveryMethods: [],
    addresses: [],
    organizations: [],
    warnings: [],
  });

  return {
    id,
    title: base.title,
    capabilities: base.capabilities,
    status(): IntegrationStatus {
      return 'blocked_external';
    },
    async searchByArticle(): Promise<SupplierSearchResult> {
      return blockedSearch();
    },
    ...(base.submitOrder === undefined
      ? {}
      : {
          async submitOrder(): Promise<SupplierOrderResult> {
            return blockedOrder();
          },
        }),
    ...(base.loadOrderContext === undefined
      ? {}
      : {
          async loadOrderContext(): Promise<SupplierOrderContext> {
            return blockedContext();
          },
        }),
  };
}

function disabledAdapter(base: SupplierAdapter): SupplierAdapter {
  return blockedAdapter(base, 'Поставщик отключён в настройках компании.', [DISABLED_MISSING]);
}

// ─── Сборка реестра ─────────────────────────────────────────────────────────

async function loadSecrets(
  db: Database,
  companyId: string,
  presence: ReadonlyMap<string, SecretPresence>,
): Promise<{ secrets: Map<string, Record<string, unknown>>; undecryptable: Set<string> }> {
  const secrets = new Map<string, Record<string, unknown>>();
  const undecryptable = new Set<string>();

  for (const id of SUPPLIER_IDS) {
    if (!presence.has(id)) continue;
    try {
      const value = await getSecret(db, {
        companyId,
        kind: 'supplier',
        integrationId: id,
      });
      if (value === null) {
        undecryptable.add(id);
      } else {
        secrets.set(id, value);
      }
    } catch {
      // Ключ шифрования отсутствует/не подходит, данные повреждены: fail closed,
      // значения и текст ошибки наружу не выводим.
      undecryptable.add(id);
    }
  }

  return { secrets, undecryptable };
}

function settingsMapOf(
  connections: ReadonlyMap<string, SupplierConnection>,
): Map<string, Readonly<Record<string, unknown>>> {
  const settings = new Map<string, Readonly<Record<string, unknown>>>();
  for (const [id, connection] of connections) {
    settings.set(id, connection.settings ?? {});
  }
  return settings;
}

async function buildRegistry(
  deps: SupplierRuntimeDeps,
  companyId: string,
  connections: ReadonlyMap<string, SupplierConnection>,
  presence: ReadonlyMap<string, SecretPresence>,
): Promise<SupplierRegistry> {
  const db = deps.db as Database;
  const fallback = deps.suppliers ?? createSupplierRegistry();
  const { secrets, undecryptable } = await loadSecrets(db, companyId, presence);
  const { configs, reasons } = buildSupplierConfigs({
    secrets,
    settings: settingsMapOf(connections),
  });
  const configured = createSupplierRegistry({ configs, transport: runtime.transport });

  const adapters = {} as Record<SupplierId, SupplierAdapter>;

  for (const id of SUPPLIER_IDS) {
    const base = fallback.adapters[id] ?? SUPPLIERS[id];
    const connection = connections.get(id);
    const enabled = connection?.enabled ?? true;
    let adapter: SupplierAdapter;

    if (undecryptable.has(id)) {
      adapter = blockedAdapter(
        base,
        `${base.title}: сохранённый секрет не удалось расшифровать; проверьте ключ шифрования и сохраните секрет заново.`,
      );
    } else if (secrets.has(id)) {
      const reason = reasons.get(id);
      adapter = reason === undefined ? configured.adapters[id] : blockedAdapter(base, reason);
    } else {
      // Нет сохранённого секрета — прежний env/live fallback (LIVE_MODE).
      adapter = base;
    }

    adapters[id] = enabled ? adapter : disabledAdapter(adapter);
  }

  return applyRuntimeWrap(createSupplierRegistryFromAdapters(adapters));
}

/**
 * Реестр поставщиков компании на текущий момент.
 *
 * Секреты читаются из БД при каждом промахе кэша; отпечаток проверяется на
 * каждом обращении, поэтому правка из другого процесса видна без рестарта.
 */
export async function supplierRegistryFor(
  deps: SupplierRuntimeDeps,
  companyId: string,
): Promise<SupplierRegistry> {
  const db = deps.db;
  if (db === undefined) {
    return applyRuntimeWrap(deps.suppliers ?? createSupplierRegistry());
  }

  // Fallback нормализуется один раз: от него зависит и ключ кэша, и состав
  // реестра для поставщиков без сохранённого секрета.
  const fallback = deps.suppliers ?? createSupplierRegistry();

  const [connections, presence] = await Promise.all([
    listSupplierConnections(db, companyId),
    listSecretPresence(db, companyId, 'supplier'),
  ]);
  const fingerprint = fingerprintOf(presence, connections);
  const key = cacheKeyFor(db, fallback, companyId);  const cached = registryCache.get(key);
  const nowMs = runtime.now();

  if (cached !== undefined && cached.expiresAt > nowMs && cached.fingerprint === fingerprint) {
    return cached.registry;
  }

  const registry = await buildRegistry(
    { db, suppliers: fallback },
    companyId,
    connections,
    presence,
  );
  registryCache.set(key, {
    registry,
    fingerprint,
    expiresAt: nowMs + runtime.cacheTtlMs,
  });
  rememberCacheKey(companyId, key);
  return registry;
}
