/**
 * Редакция публичных feed-URL Авито в серверных request-логах (D1 10G1).
 * Токен — capability для розничных цен/контактов; в логи он попадать не должен.
 */

const PUBLIC_FEED_PATTERN = /(\/api\/public\/avito\/feeds\/[^/?#]+\/)[^/?#]+(\/feed\.xml)/u;

/** Заменяет сегмент токена в `/api/public/avito/feeds/<profileId>/<token>/feed.xml`. */
export function redactPublicFeedUrl(url: string): string {
  return url.replace(PUBLIC_FEED_PATTERN, '$1<redacted>$2');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Pino-сериализатор FastifyRequest: только method/url/host/remote-адрес,
 * без headers/query; для публичного feed токен заменяется, query отбрасывается.
 */
export function requestLogSerializer(input: unknown): Record<string, unknown> {
  const request = isRecord(input) ? input : {};
  const raw = isRecord(request['raw']) ? request['raw'] : request;
  const method = typeof raw['method'] === 'string' ? raw['method'] : undefined;
  const rawUrl = typeof raw['url'] === 'string' ? raw['url'] : '';
  const isPublicFeed = rawUrl.includes('/api/public/avito/feeds/');
  const url = isPublicFeed
    ? redactPublicFeedUrl(rawUrl.split('?')[0] ?? rawUrl)
    : rawUrl;
  const headers = isRecord(raw['headers']) ? raw['headers'] : undefined;
  const host =
    headers !== undefined && typeof headers['host'] === 'string'
      ? headers['host']
      : typeof raw['hostname'] === 'string'
        ? raw['hostname']
        : undefined;
  const socket = isRecord(raw['socket']) ? raw['socket'] : undefined;
  const remoteAddress =
    typeof raw['ip'] === 'string'
      ? raw['ip']
      : socket !== undefined && typeof socket['remoteAddress'] === 'string'
        ? socket['remoteAddress']
        : undefined;

  return {
    method,
    url,
    host,
    remoteAddress,
  };
}

/** Конфигурация pino для Fastify: сериализатор req + редакция cookie/authorization. */
export function buildRequestLoggerOptions(level: string): Record<string, unknown> {
  return {
    level,
    serializers: { req: requestLogSerializer },
    redact: {
      paths: ['req.headers.cookie', 'res.headers["set-cookie"]', 'req.headers.authorization'],
      censor: '[redacted]',
    },
  };
}
