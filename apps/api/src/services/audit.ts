import type { Database } from '@autopartsdemo/db';
import { auditLog } from '@autopartsdemo/db';

export interface AuditEntryInput {
  readonly companyId: string;
  readonly actorUserId?: string | null;
  /** Машиночитаемое действие: auth.login, setup.company_created, authz.denied… */
  readonly action: string;
  /** Сущность: company, user, session, permission… */
  readonly entity: string;
  readonly entityId?: string | null;
  /** Только нечувствительные данные: без паролей, токенов и PII сверх нужного. */
  readonly metadata?: Record<string, unknown>;
}

/** Пишет неизменяемую запись аудита. Сбой записи не глотается. */
export async function writeAudit(db: Database, entry: AuditEntryInput): Promise<void> {
  await db.insert(auditLog).values({
    companyId: entry.companyId,
    actorUserId: entry.actorUserId ?? null,
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId ?? null,
    metadata: entry.metadata ?? {},
  });
}
