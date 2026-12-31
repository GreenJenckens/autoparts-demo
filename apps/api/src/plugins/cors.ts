import type { FastifyInstance } from 'fastify';

/**
 * Минимальный CORS без внешней зависимости: разрешены origins CRM и сайта
 * (`CRM_ORIGIN`, `SITE_ORIGIN`), с credentials — оба контура ходят с cookie.
 * Остальные origins не получают CORS-заголовков, браузер блокирует ответ.
 */
export function registerCors(app: FastifyInstance, allowedOrigins: readonly string[]): void {
  const allowed = new Set(allowedOrigins);

  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;

    if (typeof origin !== 'string' || !allowed.has(origin)) {
      return;
    }

    reply
      .header('access-control-allow-origin', origin)
      .header('access-control-allow-credentials', 'true')
      .header('vary', 'Origin');
  });

  app.options('/*', async (request, reply) => {
    const origin = request.headers.origin;

    if (typeof origin === 'string' && allowed.has(origin)) {
      reply
        .header('access-control-allow-origin', origin)
        .header('access-control-allow-credentials', 'true')
        .header('access-control-allow-methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS')
        .header(
          'access-control-allow-headers',
          'authorization,content-type,x-csrf-token,x-site-csrf-token,x-request-id',
        )
        .header('access-control-max-age', '600')
        .header('vary', 'Origin');
    }

    return reply.code(204).send();
  });
}
