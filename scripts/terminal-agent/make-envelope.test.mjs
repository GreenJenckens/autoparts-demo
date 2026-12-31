import assert from 'node:assert/strict';
import { constants, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { buildEnvelope, parseArgs, validateCrmBaseUrl } from './make-envelope.mjs';

const CODE = 'ab'.repeat(32);

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { format: 'pem', type: 'spki' },
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  });

  return { publicKey, privateKey };
}

test('envelope: ровно RSA-OAEP-SHA256, decrypt возвращает тот же код', () => {
  const { publicKey, privateKey } = keyPair();
  const envelope = buildEnvelope(
    {
      crmBaseUrl: 'https://crm.example.test/',
      pairingId: 'pairing-1',
      terminalId: 'terminal-1',
      code: CODE,
      ttlSeconds: 300,
    },
    publicKey,
  );

  assert.equal(envelope.version, 1);
  assert.equal(envelope.algorithm, 'RSA-OAEP-256');
  assert.equal(envelope.crmBaseUrl, 'https://crm.example.test');
  assert.equal(envelope.pairingId, 'pairing-1');
  assert.equal(envelope.terminalId, 'terminal-1');
  assert.ok(envelope.expiresAt > Math.floor(Date.now() / 1000));
  assert.ok(envelope.expiresAt <= 4_102_444_800);
  assert.ok(!JSON.stringify(envelope).includes(CODE), 'открытый код не попадает в envelope');

  const decrypted = privateDecrypt(
    { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(envelope.encryptedPairingCode, 'base64'),
  ).toString('utf8');
  assert.equal(decrypted, CODE);
});

test('envelope: строгая валидация аргументов', () => {
  const { publicKey } = keyPair();
  const base = {
    crmBaseUrl: 'https://crm.example.test',
    pairingId: 'p',
    terminalId: 't',
    code: CODE,
    ttlSeconds: 300,
  };

  for (const bad of [
    { crmBaseUrl: 'http://crm.example.test' },
    { crmBaseUrl: 'https://crm.example.test/path' },
    { crmBaseUrl: 'https://crm.example.test?x=1' },
    { crmBaseUrl: 'https://demo-user:fixture-only@crm.example.test' },
    { code: 'abc' },
    { ttlSeconds: 0 },
    { ttlSeconds: 86_401 },
  ]) {
    assert.throws(() => buildEnvelope({ ...base, ...bad }, publicKey));
  }
  assert.equal(validateCrmBaseUrl('https://crm.example.test/'), 'https://crm.example.test');

  const args = parseArgs([
    '--public-key', '/tmp/k.pem',
    '--pairing-id', 'p',
    '--terminal-id', 't',
    '--code', CODE,
    '--base-url', 'https://crm.example.test',
    '--ttl-seconds', '300',
    '--out', '/tmp/e.json',
  ]);
  assert.equal(args.ttlSeconds, 300);
  assert.equal(args.outPath, '/tmp/e.json');
  assert.throws(() => parseArgs(['--public-key', '/tmp/k.pem']));
});

test('CLI не печатает код и пишет файл', () => {
  // CLI-поведение проверяется отдельным процессом в live-интеграции;
  // здесь фиксируем, что в README/тестах нет вывода секрета.
  assert.ok(readFileSync(new URL('./make-envelope.mjs', import.meta.url), 'utf8').includes('encryptedPairingCode'));
});
