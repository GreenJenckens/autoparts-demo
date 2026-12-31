#!/usr/bin/env node
/**
 * Envelope для C# агента 0.6.4: pairing-код шифруется RSA-OAEP-SHA256
 * публичным ключом агента (SPKI PEM). Код/шифртекст никогда не печатаются.
 *
 * Контракт агента: CrmAgent.cs EnrollEnvelope (version=1, algorithm=RSA-OAEP-256,
 * crmBaseUrl https-origin = BaseUri, pairingId/terminalId <=128, expiresAt Unix sec
 * <= 4102444800, encryptedPairingCode = Base64 RSA-OAEP-SHA256) и
 * SecureState.cs DecryptPairingEnvelope.
 */
import { constants, createPublicKey, publicEncrypt } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const ENVELOPE_VERSION = 1;
export const ENVELOPE_ALGORITHM = 'RSA-OAEP-256';
export const MAX_ENVELOPE_EXPIRES = 4_102_444_800;
export const DEFAULT_TTL_SECONDS = 300;
export const MAX_TTL_SECONDS = 86_400;
export const MAX_ENVELOPE_FILE_BYTES = 16_384;

function fail(message) {
  throw new Error(message);
}

export function validateCrmBaseUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2_048) {
    fail('crmBaseUrl: непустой https-origin до 2048 символов');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    fail('crmBaseUrl: некорректный URL');
  }
  if (
    url.protocol !== 'https:' ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0 ||
    url.pathname !== '/'
  ) {
    fail('crmBaseUrl: HTTPS-origin без credentials/path/query/fragment');
  }
  if (url.hostname.length === 0) fail('crmBaseUrl: пустой host');

  return url.origin;
}

export function validatePairingId(value, name) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 128 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    fail(`${name}: непустая строка до 128 символов без control-символов`);
  }

  return value;
}

export function normalizeTtlSeconds(value) {
  if (value === undefined || value === null) return DEFAULT_TTL_SECONDS;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TTL_SECONDS) {
    fail(`ttlSeconds: целое 1..${MAX_TTL_SECONDS}`);
  }

  return value;
}

export function buildEnvelope(options, publicKeyPem, nowMs = Date.now()) {
  const crmBaseUrl = validateCrmBaseUrl(options.crmBaseUrl);
  const pairingId = validatePairingId(options.pairingId, 'pairingId');
  const terminalId = validatePairingId(options.terminalId, 'terminalId');
  const code = options.code;
  if (typeof code !== 'string' || !/^[0-9a-fA-F]{64}$/u.test(code)) {
    fail('pairingCode: 64 hex-символа');
  }
  const ttlSeconds = normalizeTtlSeconds(options.ttlSeconds);
  const expiresAt = Math.floor(nowMs / 1_000) + ttlSeconds;
  if (expiresAt > MAX_ENVELOPE_EXPIRES) fail('expiresAt превышает 4102444800');
  if (typeof publicKeyPem !== 'string' || publicKeyPem.trim().length === 0) {
    fail('publicKey: ожидается PEM SPKI');
  }

  let publicKey;
  try {
    publicKey = createPublicKey(publicKeyPem);
  } catch {
    fail('publicKey: не удалось прочитать PEM');
  }
  if (publicKey.asymmetricKeyType !== 'rsa') fail('publicKey: ожидается RSA-ключ');

  const encryptedPairingCode = publicEncrypt(
    {
      key: publicKey,
      padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    Buffer.from(code, 'utf8'),
  ).toString('base64');

  return {
    version: ENVELOPE_VERSION,
    algorithm: ENVELOPE_ALGORITHM,
    crmBaseUrl,
    pairingId,
    terminalId,
    expiresAt,
    encryptedPairingCode,
  };
}

export function parseArgs(argv) {
  const values = {};
  const known = new Set(['public-key', 'pairing-id', 'terminal-id', 'code', 'base-url', 'ttl-seconds', 'out']);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) fail(`Неизвестный аргумент: ${token}`);
    const name = token.slice(2);
    if (!known.has(name)) fail(`Неизвестный аргумент: ${token}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) fail(`Не задано значение для --${name}`);
    values[name] = value;
    index += 1;
  }
  for (const required of ['public-key', 'pairing-id', 'terminal-id', 'code', 'base-url', 'out']) {
    if (typeof values[required] !== 'string' || values[required].length === 0) {
      fail(`Обязательный аргумент --${required}`);
    }
  }
  let ttlSeconds;
  if (values['ttl-seconds'] !== undefined) {
    if (!/^\d{1,5}$/u.test(values['ttl-seconds'])) fail('ttl-seconds: целое число');
    ttlSeconds = Number(values['ttl-seconds']);
  }

  return {
    publicKeyPath: values['public-key'],
    pairingId: values['pairing-id'],
    terminalId: values['terminal-id'],
    code: values.code,
    crmBaseUrl: values['base-url'],
    ttlSeconds,
    outPath: values.out,
  };
}

export function runCli(argv) {
  const args = parseArgs(argv);
  let publicKeyPem;
  try {
    publicKeyPem = readFileSync(args.publicKeyPath, 'utf8');
  } catch {
    fail('Не удалось прочитать --public-key');
  }
  const envelope = buildEnvelope(args, publicKeyPem);
  const serialized = JSON.stringify(envelope);

  if (Buffer.byteLength(serialized, 'utf8') > MAX_ENVELOPE_FILE_BYTES) {
    fail('Envelope больше 16 КиБ (агент отклоняет файл)');
  }
  writeFileSync(args.outPath, serialized, { encoding: 'utf8', mode: 0o600 });

  // Намеренно не печатаем ни код, ни encryptedPairingCode.
  console.log(
    JSON.stringify({
      written: args.outPath,
      version: envelope.version,
      algorithm: envelope.algorithm,
      crmBaseUrl: envelope.crmBaseUrl,
      pairingId: envelope.pairingId,
      terminalId: envelope.terminalId,
      expiresAt: envelope.expiresAt,
      bytes: Buffer.byteLength(serialized, 'utf8'),
    }),
  );
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Не удалось собрать envelope');
    process.exitCode = 2;
  }
}
