import type { FastifyInstance } from 'fastify';

/**
 * Контекст запроса: requestId доступен клиенту в заголовке `x-request-id`
 * и в каждом error-конверте. Идентификатор приходит из заголовка (если валиден)
 * или генерируется Fastify.
 */
export function registerRequestContext(app: FastifyInstance): void {
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
}
