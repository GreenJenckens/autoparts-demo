import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { requireDb } from '../lib/db.js';
import { isRealIsoDate } from '../lib/local-date.js';
import { parseWithSchema } from '../lib/validation.js';
import { requireAuth } from '../plugins/auth.js';
import { requirePermission } from '../plugins/rbac.js';
import { writeAudit } from '../services/audit.js';
import {
  SALES_GROUP_BY,
  buildProfitReport,
  buildSalesReport,
  toSalesCsv,
} from '../services/reports.js';
import type { AppDeps } from '../types.js';

const dateSchema = z
  .string()
  .refine(isRealIsoDate, 'Дата должна быть в формате YYYY-MM-DD');

const salesQuerySchema = z
  .object({
    from: dateSchema,
    to: dateSchema,
    groupBy: z.enum(SALES_GROUP_BY).default('day'),
  })
  .strict();

const periodQuerySchema = z
  .object({
    from: dateSchema,
    to: dateSchema,
  })
  .strict();

export async function reportsRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get(
    '/reports/sales',
    { preHandler: requirePermission(deps, 'reports:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(salesQuerySchema, request.query);
      const report = await buildSalesReport(db, {
        companyId: auth.company.id,
        from: query.from,
        to: query.to,
        groupBy: query.groupBy,
      });

      return reply.send(report);
    },
  );

  app.get(
    '/reports/sales/export',
    { preHandler: requirePermission(deps, 'reports:read') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(salesQuerySchema, request.query);
      const report = await buildSalesReport(db, {
        companyId: auth.company.id,
        from: query.from,
        to: query.to,
        groupBy: query.groupBy,
      });

      await writeAudit(db, {
        companyId: auth.company.id,
        actorUserId: auth.user.id,
        action: 'report.exported',
        entity: 'report',
        entityId: null,
        metadata: { report: 'sales', from: query.from, to: query.to },
      });

      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header(
          'Content-Disposition',
          `attachment; filename="sales-${query.from}-${query.to}.csv"`,
        )
        .send(toSalesCsv(report));
    },
  );

  app.get(
    '/reports/profit',
    { preHandler: requirePermission(deps, 'reports:profit') },
    async (request, reply) => {
      const auth = requireAuth(request);
      const db = requireDb(deps);
      const query = parseWithSchema(periodQuerySchema, request.query);
      const report = await buildProfitReport(db, {
        companyId: auth.company.id,
        from: query.from,
        to: query.to,
      });

      return reply.send(report);
    },
  );
}
