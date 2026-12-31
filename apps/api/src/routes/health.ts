import { pingDatabase } from '@autopartsdemo/db';
import type { FastifyInstance } from 'fastify';

import { API_VERSION } from '../lib/version.js';
import { readWorkerHealth } from '../services/jobs.js';
import type { AppDeps } from '../types.js';

/**
 * Публичный health. Честно сообщает `db: 'down'`, если БД нет или она
 * недоступна, но сам процесс при этом жив (`status: 'ok'`).
 *
 * `worker` — состояние фонового воркера по heartbeat (OPS-03):
 * `ok` только при свежем heartbeat, `degraded` — воркер не запускался/завис
 * или БД недоступна, `disabled` — воркер явно отключён.
 */
export async function healthRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/health', async (_request, reply) => {
    const db = deps.db === undefined ? 'down' : (await pingDatabase(deps.db) ? 'ok' : 'down');
    const worker = await readWorkerHealth(deps.db, {
      disabled: deps.workerDisabled === true,
    });

    return reply.send({ status: 'ok', db, version: API_VERSION, worker });
  });
}
