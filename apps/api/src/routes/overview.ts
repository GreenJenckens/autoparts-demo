import type { FastifyInstance } from 'fastify';

import { requireDb } from '../lib/db.js';
import { requireAuth } from '../plugins/auth.js';
import { buildOverview } from '../services/overview.js';
import type { AppDeps } from '../types.js';

export async function overviewRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/overview', async (request, reply) => {
    const auth = requireAuth(request);
    const db = requireDb(deps);
    const overview = await buildOverview(db, deps, {
      companyId: auth.company.id,
      role: auth.user.role,
    });

    return reply.send(overview);
  });
}
