import { readFileSync } from 'node:fs';

import { ConfigError } from '@autopartsdemo/config';

export interface ResolvedTlsConfig {
  readonly scheme: 'http' | 'https';
  readonly https: { readonly cert: Buffer; readonly key: Buffer } | null;
}

/**
 * TLS_CERT_PATH/TLS_KEY_PATH (PEM, both-or-none). По умолчанию HTTP:
 * HTTPS включается только явной парой env, dev/CI остаются прежними.
 */
export function resolveTlsConfig(
  env: NodeJS.ProcessEnv = process.env,
  readFile: (path: string) => Buffer = readFileSync,
): ResolvedTlsConfig {
  const certPath = env['TLS_CERT_PATH']?.trim() ?? '';
  const keyPath = env['TLS_KEY_PATH']?.trim() ?? '';

  if (certPath.length === 0 && keyPath.length === 0) {
    return { scheme: 'http', https: null };
  }
  if (certPath.length === 0 || keyPath.length === 0) {
    throw new ConfigError(['TLS_CERT_PATH и TLS_KEY_PATH задаются только вместе']);
  }

  let cert: Buffer;
  let key: Buffer;

  try {
    cert = readFile(certPath);
    key = readFile(keyPath);
  } catch {
    throw new ConfigError(['Не удалось прочитать TLS-сертификат или ключ']);
  }
  if (cert.length === 0 || key.length === 0) {
    throw new ConfigError(['TLS-сертификат или ключ пуст']);
  }

  return { scheme: 'https', https: { cert, key } };
}
