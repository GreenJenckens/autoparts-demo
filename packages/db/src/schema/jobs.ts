import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { companies } from './companies.js';

/** Статусы фоновой задачи (OPS-03). */
export const JOB_STATUSES = ['pending', 'running', 'succeeded', 'failed'] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

/** Попыток по умолчанию: задача, упавшая больше раз, честно уходит в failed. */
export const DEFAULT_MAX_ATTEMPTS = 3;

/**
 * Очередь фоновых задач (OPS-03, план 6 H2).
 *
 * Клейм — `FOR UPDATE SKIP LOCKED` в сервисе воркера. `lease_expires_at`
 * ограничивает время выполнения: задача «мёртвого» воркера возвращается
 * следующему процессу. `idempotency_key` (уникален в рамках kind) не даёт
 * повторной постановке создать двойной эффект.
 */
export const jobQueue = pgTable(
  'job_queue',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Компания-владелец задачи (null — системная задача без аудита компании). */
    companyId: uuid('company_id').references(() => companies.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('pending'),
    runAt: timestamp('run_at', { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    /** Идентификатор воркера, взявшего задачу (для наблюдаемости). */
    lockedBy: text('locked_by'),
    /** Дедлайн lease: после него задача считается брошенной и возвращается. */
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(DEFAULT_MAX_ATTEMPTS),
    lastError: text('last_error'),
    /** Ключ идемпотентности постановки: уникален в рамках kind. */
    idempotencyKey: text('idempotency_key'),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('job_queue_run_at_idx').on(table.runAt),
    index('job_queue_status_run_at_idx').on(table.status, table.runAt),
    // NULLS DISTINCT по умолчанию: задачи без ключа не конфликтуют между собой.
    uniqueIndex('job_queue_kind_idempotency_uq').on(table.kind, table.idempotencyKey),
    index('job_queue_lease_idx')
      .on(table.leaseExpiresAt)
      .where(sql`${table.status} = 'running'`),
    check(
      'job_queue_status_check',
      sql`${table.status} in ('pending', 'running', 'succeeded', 'failed')`,
    ),
    check('job_queue_attempts_check', sql`${table.attempts} >= 0`),
    check('job_queue_max_attempts_check', sql`${table.maxAttempts} >= 1`),
    check('job_queue_attempts_max_check', sql`${table.attempts} <= ${table.maxAttempts}`),
    // running всегда с lease, остальные статусы — без lease.
    check(
      'job_queue_lease_check',
      sql`(${table.status} = 'running') = (${table.leaseExpiresAt} is not null)`,
    ),
    check(
      'job_queue_idempotency_key_not_empty_check',
      sql`${table.idempotencyKey} is null or length(btrim(${table.idempotencyKey})) > 0`,
    ),
  ],
);

export type JobQueueEntry = typeof jobQueue.$inferSelect;
export type NewJobQueueEntry = typeof jobQueue.$inferInsert;

/**
 * Heartbeat воркера: health API честно различает «воркер жив» и «воркер не
 * запускался/завис». Строка на процесс (worker_id), health берёт максимум.
 */
export const workerHeartbeats = pgTable(
  'worker_heartbeats',
  {
    workerId: text('worker_id').primaryKey(),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('worker_heartbeats_last_at_idx').on(table.lastHeartbeatAt)],
);

export type WorkerHeartbeat = typeof workerHeartbeats.$inferSelect;
export type NewWorkerHeartbeat = typeof workerHeartbeats.$inferInsert;
