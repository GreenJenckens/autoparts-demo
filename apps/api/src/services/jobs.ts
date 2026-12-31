import { randomUUID } from 'node:crypto';

import type { Database, JobQueueEntry } from '@autopartsdemo/db';
import { DEFAULT_MAX_ATTEMPTS, jobQueue, workerHeartbeats } from '@autopartsdemo/db';
import { and, eq, lt, sql } from 'drizzle-orm';

/**
 * OPS-03: очередь фоновых задач и воркер.
 *
 * Гарантии:
 * - клейм через `FOR UPDATE SKIP LOCKED` — два воркера не возьмут одну задачу;
 * - `lease_expires_at` возвращает задачи «мёртвого» воркера;
 * - `attempts/max_attempts` + `last_error` — честная история попыток;
 * - `idempotency_key` уникален в рамках kind: повторная постановка не создаёт
 *   вторую задачу и не даёт двойного эффекта;
 * - heartbeat в `worker_heartbeats` позволяет health отличить живой воркер
 *   от незапущенного/зависшего.
 */

export const DEFAULT_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_LEASE_MS = 60_000;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 5_000;
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

/** Heartbeat старше этого значения считается протухшим (health → degraded). */
export const WORKER_HEARTBEAT_STALE_MS = 30_000;

const MAX_ERROR_LENGTH = 2_000;

export interface EnqueueJobInput {
  readonly kind: string;
  /** Компания-владелец: нужна обработчикам, пишущим аудит. */
  readonly companyId?: string | null;
  readonly payload?: Record<string, unknown>;
  readonly runAt?: Date;
  readonly maxAttempts?: number;
  readonly idempotencyKey?: string | null;
}

export interface EnqueuedJob {
  readonly job: JobQueueEntry;
  /** false — задача с таким idempotencyKey уже существовала (эффект не дублируется). */
  readonly created: boolean;
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);

  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH)}…` : message;
}

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function toDateOrNull(value: unknown): Date | null {
  return value === null || value === undefined ? null : toDate(value);
}

function toTextOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function mapRawJobRow(row: Record<string, unknown>): JobQueueEntry {
  return {
    id: String(row.id),
    companyId: toTextOrNull(row.company_id),
    kind: String(row.kind),
    payload: (row.payload ?? {}) as Record<string, unknown>,
    status: String(row.status),
    runAt: toDate(row.run_at),
    lockedAt: toDateOrNull(row.locked_at),
    lockedBy: toTextOrNull(row.locked_by),
    leaseExpiresAt: toDateOrNull(row.lease_expires_at),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    lastError: toTextOrNull(row.last_error),
    idempotencyKey: toTextOrNull(row.idempotency_key),
    finishedAt: toDateOrNull(row.finished_at),
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}

/** Ставит задачу в очередь. Повтор с тем же idempotencyKey возвращает существующую. */
export async function enqueueJob(db: Database, input: EnqueueJobInput): Promise<EnqueuedJob> {
  const kind = input.kind.trim();

  if (kind.length === 0) {
    throw new Error('kind задачи не может быть пустым');
  }

  const maxAttempts = input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;

  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error('maxAttempts должен быть целым числом ≥ 1');
  }

  const idempotencyKey = input.idempotencyKey?.trim() ?? null;

  const values = {
    companyId: input.companyId ?? null,
    kind,
    payload: input.payload ?? {},
    status: 'pending',
    runAt: input.runAt ?? new Date(),
    attempts: 0,
    maxAttempts,
    idempotencyKey,
    updatedAt: new Date(),
  };

  if (idempotencyKey === null) {
    const inserted = await db.insert(jobQueue).values(values).returning();
    const job = inserted[0];

    if (job === undefined) {
      throw new Error('Не удалось поставить задачу в очередь');
    }

    return { job, created: true };
  }

  const inserted = await db
    .insert(jobQueue)
    .values(values)
    .onConflictDoNothing({ target: [jobQueue.kind, jobQueue.idempotencyKey] })
    .returning();

  if (inserted[0] !== undefined) {
    return { job: inserted[0], created: true };
  }

  const existing = await db
    .select()
    .from(jobQueue)
    .where(and(eq(jobQueue.kind, kind), eq(jobQueue.idempotencyKey, idempotencyKey)))
    .limit(1);
  const job = existing[0];

  if (job === undefined) {
    throw new Error('Задача с таким idempotencyKey не найдена после конфликта');
  }

  return { job, created: false };
}

export interface ClaimJobParams {
  readonly workerId: string;
  readonly leaseMs?: number;
}

/**
 * Атомарно клеймит одну задачу: `FOR UPDATE SKIP LOCKED` пропускает строки,
 * заблокированные другими транзакциями; протухший lease возвращает задачу.
 */
export async function claimJob(
  db: Database,
  params: ClaimJobParams,
): Promise<JobQueueEntry | undefined> {
  const leaseMs = Math.max(1, Math.floor(params.leaseMs ?? DEFAULT_LEASE_MS));
  const leaseInterval = `${leaseMs} milliseconds`;

  const result = (await db.execute(sql`
    update job_queue
    set status = 'running',
        attempts = attempts + 1,
        locked_at = now(),
        locked_by = ${params.workerId},
        lease_expires_at = now() + ${leaseInterval}::interval,
        updated_at = now()
    where id = (
      select id
      from job_queue
      where attempts < max_attempts
        and (
          (status = 'pending' and run_at <= now())
          or (status = 'running' and lease_expires_at < now())
        )
      order by run_at asc, created_at asc
      for update skip locked
      limit 1
    )
    returning id, company_id, kind, payload, status, run_at, locked_at, locked_by,
              lease_expires_at, attempts, max_attempts, last_error, idempotency_key,
              finished_at, created_at, updated_at
  `)) as unknown as Array<Record<string, unknown>>;

  const row = result[0];

  return row === undefined ? undefined : mapRawJobRow(row);
}

/** Помечает succeeded и снимает lease. */
export async function completeJob(
  db: Database,
  jobId: string,
  now: Date = new Date(),
): Promise<JobQueueEntry | undefined> {
  const rows = await db
    .update(jobQueue)
    .set({
      status: 'succeeded',
      leaseExpiresAt: null,
      lockedBy: null,
      lastError: null,
      finishedAt: now,
      updatedAt: now,
    })
    .where(eq(jobQueue.id, jobId))
    .returning();

  return rows[0];
}

/**
 * Фиксирует ошибку обработчика: пока попытки остались — pending с backoff,
 * иначе — failed (честный отказ, не «успех»).
 */
export async function failJob(
  db: Database,
  job: JobQueueEntry,
  error: string,
  now: Date = new Date(),
): Promise<JobQueueEntry | undefined> {
  const retryable = job.attempts < job.maxAttempts;
  const backoffMs = Math.min(60_000, 1_000 * 2 ** Math.max(0, job.attempts - 1));

  const rows = await db
    .update(jobQueue)
    .set({
      status: retryable ? 'pending' : 'failed',
      runAt: retryable ? new Date(now.getTime() + backoffMs) : job.runAt,
      leaseExpiresAt: null,
      lockedBy: null,
      lastError: error.length > MAX_ERROR_LENGTH ? `${error.slice(0, MAX_ERROR_LENGTH)}…` : error,
      finishedAt: retryable ? null : now,
      updatedAt: now,
    })
    .where(eq(jobQueue.id, job.id))
    .returning();

  return rows[0];
}

/**
 * «Мёртвые» задачи с истёкшим lease и исчерпанными попытками → failed.
 * Задачи с оставшимися попытками вернёт следующий `claimJob`.
 */
export async function failExpiredLeases(
  db: Database,
  now: Date = new Date(),
): Promise<number> {
  const rows = await db
    .update(jobQueue)
    .set({
      status: 'failed',
      leaseExpiresAt: null,
      lockedBy: null,
      lastError: 'lease expired: воркер не завершил задачу вовремя',
      finishedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(jobQueue.status, 'running'),
        lt(jobQueue.leaseExpiresAt, now),
        sql`${jobQueue.attempts} >= ${jobQueue.maxAttempts}`,
      ),
    )
    .returning({ id: jobQueue.id });

  return rows.length;
}

/** Пишет/обновляет heartbeat воркера (одна строка на workerId). */
export async function writeWorkerHeartbeat(
  db: Database,
  workerId: string,
  now: Date = new Date(),
): Promise<void> {
  await db
    .insert(workerHeartbeats)
    .values({ workerId, lastHeartbeatAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: workerHeartbeats.workerId,
      set: { lastHeartbeatAt: now, updatedAt: now },
    });
}

/** Последний heartbeat любого воркера (или null, если воркер не запускался). */
export async function readLatestWorkerHeartbeat(db: Database): Promise<Date | null> {
  const rows = await db
    .select({ last: sql<Date | null>`max(${workerHeartbeats.lastHeartbeatAt})` })
    .from(workerHeartbeats);
  const value = rows[0]?.last ?? null;

  if (value === null) {
    return null;
  }

  return value instanceof Date ? value : new Date(String(value));
}

export interface WorkerHealthDto {
  readonly status: 'ok' | 'degraded' | 'disabled';
  readonly lastHeartbeatAt: string | null;
}

/**
 * Честное состояние воркера для health:
 * disabled — явно отключён; degraded — не запускался/завис/нет БД; ok — свежий heartbeat.
 */
export async function readWorkerHealth(
  db: Database | undefined,
  options: { readonly disabled?: boolean; readonly staleMs?: number; readonly now?: Date } = {},
): Promise<WorkerHealthDto> {
  if (options.disabled === true) {
    return { status: 'disabled', lastHeartbeatAt: null };
  }

  if (db === undefined) {
    return { status: 'degraded', lastHeartbeatAt: null };
  }

  try {
    const last = await readLatestWorkerHeartbeat(db);

    if (last === null) {
      return { status: 'degraded', lastHeartbeatAt: null };
    }

    const staleMs = options.staleMs ?? WORKER_HEARTBEAT_STALE_MS;
    const now = options.now ?? new Date();
    const fresh = now.getTime() - last.getTime() <= staleMs;

    return { status: fresh ? 'ok' : 'degraded', lastHeartbeatAt: last.toISOString() };
  } catch {
    return { status: 'degraded', lastHeartbeatAt: null };
  }
}

// ---------------------------------------------------------------------------
// Обработчики и воркер
// ---------------------------------------------------------------------------

export interface WorkerLogEntry {
  readonly level: 'info' | 'warn' | 'error';
  readonly msg: string;
  readonly [key: string]: unknown;
}

export type WorkerLogger = (entry: WorkerLogEntry) => void;

/** Логгер по умолчанию — тишина (CLI передаёт JSON-логгер, тесты — свой). */
export const silentWorkerLogger: WorkerLogger = () => {};

/** Структурные JSON-логи воркера: одна строка = один JSON-объект. */
export function createJsonWorkerLogger(
  write: (line: string) => void = (line) => {
    process.stdout.write(line);
  },
): WorkerLogger {
  return (entry) => {
    write(`${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`);
  };
}

export interface JobHandlerContext {
  readonly db: Database;
  readonly job: JobQueueEntry;
  readonly logger: WorkerLogger;
  readonly workerId: string;
  readonly now: Date;
}

export type JobHandler = (context: JobHandlerContext) => Promise<void>;

export interface JobHandlerRegistry {
  get(kind: string): JobHandler | undefined;
  kinds(): readonly string[];
}

/** Реестр обработчиков: неизвестный kind честно уходит в failed, без «тихого успеха». */
export function createJobHandlerRegistry(
  handlers: Readonly<Record<string, JobHandler>>,
): JobHandlerRegistry {
  const registry = new Map<string, JobHandler>(Object.entries(handlers));

  return {
    get: (kind) => registry.get(kind),
    kinds: () => [...registry.keys()],
  };
}

export interface JobRunResult {
  readonly job: JobQueueEntry;
  readonly status: 'succeeded' | 'failed' | 'retry';
  readonly durationMs: number;
  readonly error: string | null;
}

export interface JobWorkerOptions {
  readonly db: Database;
  readonly handlers: JobHandlerRegistry;
  readonly workerId?: string;
  readonly pollIntervalMs?: number;
  readonly leaseMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly shutdownTimeoutMs?: number;
  readonly logger?: WorkerLogger;
  readonly now?: () => Date;
}

/**
 * Воркер: цикл «клейм → обработчик → succeeded/failed». Graceful shutdown
 * перестаёт клеймить новые задачи и ждёт текущую с таймаутом.
 */
export class JobWorker {
  readonly workerId: string;
  private readonly db: Database;
  private readonly handlers: JobHandlerRegistry;
  private readonly pollIntervalMs: number;
  private readonly leaseMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly logger: WorkerLogger;
  private readonly now: () => Date;
  private running = false;
  private stopped = false;
  private loopPromise: Promise<void> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private wake: (() => void) | null = null;

  constructor(options: JobWorkerOptions) {
    this.db = options.db;
    this.handlers = options.handlers;
    this.workerId = options.workerId ?? `worker-${randomUUID()}`;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
    this.logger = options.logger ?? silentWorkerLogger;
    this.now = options.now ?? (() => new Date());
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Запускает цикл; промис завершается после stop(). */
  async start(): Promise<void> {
    if (this.running || this.stopped) {
      return;
    }

    this.running = true;
    this.logger({ level: 'info', msg: 'worker.started', workerId: this.workerId, pid: process.pid });

    await this.beat();
    this.heartbeatTimer = setInterval(() => {
      void this.beat();
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();

    this.loopPromise = this.loop();
    await this.loopPromise;
  }

  /**
   * Один цикл: maintenance протухших lease, клейм одной задачи, выполнение.
   * Возвращает null, если задач нет.
   */
  async runOnce(): Promise<JobRunResult | null> {
    try {
      await failExpiredLeases(this.db, this.now());
    } catch (error) {
      this.logger({ level: 'warn', msg: 'worker.maintenance_error', error: errorMessage(error) });
    }

    const job = await claimJob(this.db, { workerId: this.workerId, leaseMs: this.leaseMs });

    if (job === undefined) {
      return null;
    }

    this.logger({
      level: 'info',
      msg: 'job.claimed',
      jobId: job.id,
      kind: job.kind,
      attempts: job.attempts,
      workerId: this.workerId,
    });

    return this.execute(job);
  }

  /**
   * Graceful shutdown: новые задачи не клеймятся, текущая доводится до конца
   * (с таймаутом). Возвращает true, если удалось дождаться.
   */
  async stop(timeoutMs: number = this.shutdownTimeoutMs): Promise<boolean> {
    if (this.stopped) {
      return true;
    }

    this.stopped = true;
    this.running = false;

    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    this.wake?.();

    let finished = true;
    const loop = this.loopPromise;

    if (loop !== null) {
      const timeout = new Promise<'timeout'>((resolve) => {
        setTimeout(() => resolve('timeout'), Math.max(1, timeoutMs)).unref?.();
      });
      const outcome = await Promise.race([loop.then(() => 'done' as const), timeout]);
      finished = outcome === 'done';

      if (!finished) {
        this.logger({
          level: 'warn',
          msg: 'worker.shutdown_timeout',
          workerId: this.workerId,
          timeoutMs,
        });
      }
    }

    this.logger({
      level: 'info',
      msg: 'worker.stopped',
      workerId: this.workerId,
      inFlightFinished: finished,
    });

    return finished;
  }

  private async loop(): Promise<void> {
    while (this.running) {
      let result: JobRunResult | null = null;

      try {
        result = await this.runOnce();
      } catch (error) {
        this.logger({ level: 'error', msg: 'worker.loop_error', error: errorMessage(error) });
      }

      if (!this.running) {
        break;
      }

      if (result === null) {
        await this.waitForPoll();
      }
    }
  }

  private waitForPoll(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null;
        resolve();
      }, this.pollIntervalMs);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
    });
  }

  private async execute(job: JobQueueEntry): Promise<JobRunResult> {
    const startedAt = Date.now();
    const handler = this.handlers.get(job.kind);

    if (handler === undefined) {
      return this.fail(job, `Нет обработчика для задачи «${job.kind}»`, startedAt);
    }

    try {
      await handler({
        db: this.db,
        job,
        logger: this.logger,
        workerId: this.workerId,
        now: this.now(),
      });
      await completeJob(this.db, job.id, this.now());

      const durationMs = Date.now() - startedAt;
      this.logger({
        level: 'info',
        msg: 'job.processed',
        jobId: job.id,
        kind: job.kind,
        status: 'succeeded',
        attempts: job.attempts,
        durationMs,
      });

      return { job, status: 'succeeded', durationMs, error: null };
    } catch (error) {
      return this.fail(job, errorMessage(error), startedAt);
    }
  }

  private async fail(
    job: JobQueueEntry,
    message: string,
    startedAt: number,
  ): Promise<JobRunResult> {
    let updated: JobQueueEntry | undefined;

    try {
      updated = await failJob(this.db, job, message, this.now());
    } catch (error) {
      this.logger({
        level: 'error',
        msg: 'worker.fail_update_error',
        jobId: job.id,
        error: errorMessage(error),
      });
    }

    const status: JobRunResult['status'] = updated?.status === 'failed' ? 'failed' : 'retry';
    const durationMs = Date.now() - startedAt;

    this.logger({
      level: status === 'failed' ? 'error' : 'warn',
      msg: 'job.processed',
      jobId: job.id,
      kind: job.kind,
      status,
      attempts: updated?.attempts ?? job.attempts,
      durationMs,
      error: message,
    });

    return { job: updated ?? job, status, durationMs, error: message };
  }

  private async beat(): Promise<void> {
    try {
      await writeWorkerHeartbeat(this.db, this.workerId, this.now());
    } catch (error) {
      this.logger({
        level: 'warn',
        msg: 'worker.heartbeat_error',
        workerId: this.workerId,
        error: errorMessage(error),
      });
    }
  }
}
