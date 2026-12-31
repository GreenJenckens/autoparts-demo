/** Подсказка брендов по артикулу: опрашиваем доступные источники, ничего не сохраняем. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { parseWithSchema } from '../lib/validation.js';
import { supplierRegistryFor } from '../lib/supplier-runtime.js';
import type { AppDeps } from '../types.js';

const querySchema = z.object({ article: z.string().trim().min(2).max(128) }).strict();

const OVERALL_TIMEOUT_MS = 8000;

export async function catalogBrandsRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get('/catalog/brands', { preHandler: requirePermission(deps, 'catalog:read') }, async (request) => {
    const auth = requireAuth(request);
    const query = parseWithSchema(querySchema, request.query);
    const registry = await supplierRegistryFor(deps, auth.company.id);

    const searches = registry
      .list()
      .filter((adapter) => adapter.status() === 'ready')
      .map(async (adapter) => {
        const result = await adapter.searchByArticle({ article: query.article, exactOnly: true });
        if (result.status !== 'ready') return [] as string[];
        return result.offers.map((offer) => offer.brand);
      });

    const timeout = new Promise<string[]>((resolve) => setTimeout(() => resolve([]), OVERALL_TIMEOUT_MS));
    const settled = await Promise.allSettled(searches.map((promise) => Promise.race([promise, timeout])));

    const counts = new Map<string, number>();
    for (const outcome of settled) {
      if (outcome.status !== 'fulfilled') continue;
      for (const brand of outcome.value) {
        const key = brand.trim();
        if (key.length === 0) continue;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }

    const items = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru'))
      .slice(0, 30)
      .map(([brand, count]) => ({ brand, count }));

    return { items };
  });
}
