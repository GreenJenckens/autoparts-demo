/**
 * Общий валидатор публичного origin.
 * strict (default): публичный HTTPS-origin, без порта/path/query/учётных данных/IP/localhost.
 * allowInsecure: opt-in для локального стенда — http/https, IP-литерал (включая RFC1918),
 * localhost, любой порт; path/query/fragment/учётные данные запрещены всегда.
 */

export function allowInsecurePublicOrigin(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env['AUTOPARTS_DEMO_ALLOW_INSECURE_PUBLIC_ORIGIN']?.trim().toLowerCase() ?? '';

  return value === '1' || value === 'true';
}

function parseCommon(raw: string): URL | null {
  if (raw.length === 0 || raw.length > 1_000 || raw !== raw.trim()) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0 ||
    url.pathname !== '/'
  ) {
    return null;
  }

  return url;
}

/** Явный allowlist двух адресов стенда AutoPartsDemo (фото/CRM); не общий публичный диапазон. */

/** Только RFC1918 + loopback: 10/8, 172.16/12, 192.168/16, 127/8 (+ адреса стенда). */
function isPrivateIpv4Host(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  if (match === null || !match.slice(1).every((part) => Number(part) <= 255)) return false;
  const first = Number(match[1]);
  const second = Number(match[2]);

  const privateIpv4 =
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    first === 127;

  return privateIpv4;
}

export function normalizeAllowedOrigin(raw: string, allowInsecure = false): string | null {
  const url = parseCommon(raw);
  if (url === null) return null;
  const host = url.hostname.toLowerCase();

  if (!allowInsecure) {
    const strictHostAllowed =
      url.protocol === 'https:' &&
      (url.port.length === 0 || url.port === '443') &&
      host.includes('.') &&
      !host.endsWith('.') &&
      /^[a-z0-9.-]+$/u.test(host) &&
      !/^\d+(?:\.\d+){3}$/u.test(host) &&
      !/(?:^|\.)(?:localhost|local|internal|localdomain|home|lan)$/u.test(host);

    return strictHostAllowed ? url.origin : null;
  }

  const hostAllowed =
    isPrivateIpv4Host(host) ||
    host === 'localhost' ||
    host === '[::1]' ||
    (url.protocol === 'https:' && host.includes('.') && !host.endsWith('.'));
  if (!hostAllowed) return null;
  if (url.port.length > 0) {
    const port = Number(url.port);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  }

  return url.origin;
}
