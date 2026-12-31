import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { asc, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { auditLog, jobQueue, printDocuments, workerHeartbeats } from '@autopartsdemo/db';

import {
  JOB_KIND_DOCUMENT_CLEANUP,
  JOB_KIND_SYSTEM_NOOP,
  createDefaultJobHandlers,
} from '../services/job-handlers.js';
import {
  JobWorker,
  claimJob,
  completeJob,
  createJobHandlerRegistry,
  enqueueJob,
  failExpiredLeases,
  writeWorkerHeartbeat,
  type WorkerLogEntry,
} from '../services/jobs.js';
import { getCompany, setupCompany, useTestApp } from '../test/helpers.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function captureLogger(): { readonly entries: WorkerLogEntry[]; readonly logger: (entry: WorkerLogEntry) => void } {
  const entries: WorkerLogEntry[] = [];

  return {
    entries,
    logger: (entry) => {
      entries.push(entry);
    },
  };
}

describe('job_queue: постановка, клейм, идемпотентность (OPS-03)', () => {
  const ctx = useTestApp();

  it('клейм через FOR UPDATE SKIP LOCKED: задача берётся один раз', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const enqueued = await enqueueJob(ctx.db, {
      kind: 'test.once',
      companyId: company.id,
      runAt: new Date(Date.now() - 1_000),
    });

    expect(enqueued.created).toBe(true);
    expect(enqueued.job.status).toBe('pending');

    const first = await claimJob(ctx.db, { workerId: 'worker-a', leaseMs: 60_000 });

    expect(first?.id).toBe(enqueued.job.id);
    expect(first?.status).toBe('running');
    expect(first?.attempts).toBe(1);
    expect(first?.lockedBy).toBe('worker-a');
    expect(first?.leaseExpiresAt).not.toBeNull();

    // Пока lease жив, второй воркер задачу не видит.
    expect(await claimJob(ctx.db, { workerId: 'worker-b', leaseMs: 60_000 })).toBeUndefined();
  });

  it('skip locked пропускает строку, заблокированную другой транзакцией', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const first = await enqueueJob(ctx.db, {
      kind: 'test.skip_locked',
      companyId: company.id,
      runAt: new Date(Date.now() - 3_000),
    });
    const second = await enqueueJob(ctx.db, {
      kind: 'test.skip_locked',
      companyId: company.id,
      runAt: new Date(Date.now() - 2_000),
    });

    await ctx.db.transaction(async (tx) => {
      // Держим блокировку первой строки, пока второй claim ищет работу.
      await tx.execute(sql`select id from job_queue where id = ${first.job.id} for update`);

      const claimed = await claimJob(ctx.db, { workerId: 'worker-skip', leaseMs: 60_000 });

      expect(claimed?.id).toBe(second.job.id);
    });
  });

  it('идемпотентность: повтор с тем же ключом не создаёт вторую задачу', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);

    const first = await enqueueJob(ctx.db, {
      kind: 'test.idem',
      companyId: company.id,
      idempotencyKey: 'key-1',
      runAt: new Date(Date.now() - 2_000),
    });
    const duplicate = await enqueueJob(ctx.db, {
      kind: 'test.idem',
      companyId: company.id,
      idempotencyKey: 'key-1',
    });
    const otherKind = await enqueueJob(ctx.db, {
      kind: 'test.idem.other',
      companyId: company.id,
      idempotencyKey: 'key-1',
    });

    expect(duplicate.created).toBe(false);
    expect(duplicate.job.id).toBe(first.job.id);
    expect(otherKind.created).toBe(true);
    expect(await ctx.db.select().from(jobQueue)).toHaveLength(2);

    // Побочный эффект ровно один: первый runOnce выполняет задачу,
    // повторная «доставка» того же ключа не создаёт вторую задачу.
    let idemCalls = 0;
    const worker = new JobWorker({
      db: ctx.db,
      workerId: 'worker-idem',
      handlers: createJobHandlerRegistry({
        'test.idem': async () => {
          idemCalls += 1;
        },
        'test.idem.other': async () => {},
      }),
    });

    expect((await worker.runOnce())?.status).toBe('succeeded');
    expect(idemCalls).toBe(1);
    expect((await worker.runOnce())?.status).toBe('succeeded');
    expect(idemCalls).toBe(1);
    expect(await worker.runOnce()).toBeNull();
  });
});

describe('job_queue: успех, ошибки и протухший lease', () => {
  const ctx = useTestApp();

  it('успешная задача → succeeded, attempts=1, lease снят, структурный лог', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const { entries, logger } = captureLogger();
    const processed: string[] = [];

    const worker = new JobWorker({
      db: ctx.db,
      workerId: 'worker-ok',
      logger,
      handlers: createJobHandlerRegistry({
        'test.ok': async ({ job }) => {
          processed.push(job.id);
        },
      }),
    });

    const enqueued = await enqueueJob(ctx.db, { kind: 'test.ok', companyId: company.id });
    const result = await worker.runOnce();

    expect(result?.status).toBe('succeeded');
    expect(processed).toEqual([enqueued.job.id]);

    const rows = await ctx.db.select().from(jobQueue);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('succeeded');
    expect(rows[0]?.attempts).toBe(1);
    expect(rows[0]?.finishedAt).not.toBeNull();
    expect(rows[0]?.leaseExpiresAt).toBeNull();
    expect(rows[0]?.lockedBy).toBeNull();

    const processedLog = entries.find((entry) => entry['msg'] === 'job.processed');
    expect(processedLog).toMatchObject({
      level: 'info',
      jobId: enqueued.job.id,
      status: 'succeeded',
      attempts: 1,
    });
  });

  it('ошибка при maxAttempts=1 → failed + attempts + lastError', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const { entries, logger } = captureLogger();

    const worker = new JobWorker({
      db: ctx.db,
      workerId: 'worker-fail',
      logger,
      handlers: createJobHandlerRegistry({
        'test.fail': async () => {
          throw new Error('boom: обработчик упал');
        },
      }),
    });

    await enqueueJob(ctx.db, { kind: 'test.fail', companyId: company.id, maxAttempts: 1 });
    const result = await worker.runOnce();

    expect(result?.status).toBe('failed');
    const rows = await ctx.db.select().from(jobQueue);
    expect(rows[0]?.status).toBe('failed');
    expect(rows[0]?.attempts).toBe(1);
    expect(rows[0]?.lastError).toContain('boom');
    expect(rows[0]?.finishedAt).not.toBeNull();

    const failedLog = entries.find((entry) => entry['msg'] === 'job.processed');
    expect(failedLog).toMatchObject({ level: 'error', status: 'failed', attempts: 1 });
    expect(failedLog).not.toHaveProperty('password');
  });

  it('ошибка при maxAttempts=2 → retry (pending + backoff), затем failed', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    let calls = 0;

    const worker = new JobWorker({
      db: ctx.db,
      workerId: 'worker-retry',
      handlers: createJobHandlerRegistry({
        'test.retry': async () => {
          calls += 1;
          throw new Error(`attempt ${calls} failed`);
        },
      }),
    });

    const enqueued = await enqueueJob(ctx.db, {
      kind: 'test.retry',
      companyId: company.id,
      maxAttempts: 2,
    });

    const first = await worker.runOnce();
    expect(first?.status).toBe('retry');

    let rows = await ctx.db.select().from(jobQueue);
    expect(rows[0]?.status).toBe('pending');
    expect(rows[0]?.attempts).toBe(1);
    expect(rows[0]?.lastError).toContain('attempt 1 failed');
    expect(rows[0]?.runAt.getTime()).toBeGreaterThan(Date.now());

    // Backoff: сразу задача не клеймится.
    expect(await claimJob(ctx.db, { workerId: 'worker-retry' })).toBeUndefined();

    // Ускоряем повтор вручную (runAt в прошлое) — вторая попытка → failed.
    await ctx.db
      .update(jobQueue)
      .set({ runAt: new Date(Date.now() - 1_000) })
      .where(eq(jobQueue.id, enqueued.job.id));

    const second = await worker.runOnce();
    expect(second?.status).toBe('failed');

    rows = await ctx.db.select().from(jobQueue);
    expect(rows[0]?.status).toBe('failed');
    expect(rows[0]?.attempts).toBe(2);
    expect(rows[0]?.lastError).toContain('attempt 2 failed');
  });

  it('протухший lease возвращает задачу следующему воркеру', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const enqueued = await enqueueJob(ctx.db, {
      kind: 'test.lease',
      companyId: company.id,
      maxAttempts: 3,
    });

    const first = await claimJob(ctx.db, { workerId: 'worker-dead', leaseMs: 20 });
    expect(first?.attempts).toBe(1);

    await sleep(40);

    const reclaimed = await claimJob(ctx.db, { workerId: 'worker-alive', leaseMs: 60_000 });
    expect(reclaimed?.id).toBe(enqueued.job.id);
    expect(reclaimed?.attempts).toBe(2);
    expect(reclaimed?.lockedBy).toBe('worker-alive');
  });

  it('протухший lease с исчерпанными попытками → failed (maintenance)', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const enqueued = await enqueueJob(ctx.db, {
      kind: 'test.lease_dead',
      companyId: company.id,
      maxAttempts: 1,
    });

    await claimJob(ctx.db, { workerId: 'worker-dead', leaseMs: 20 });
    await sleep(40);

    const failed = await failExpiredLeases(ctx.db);
    expect(failed).toBe(1);

    const rows = await ctx.db.select().from(jobQueue).where(eq(jobQueue.id, enqueued.job.id));
    expect(rows[0]?.status).toBe('failed');
    expect(rows[0]?.attempts).toBe(1);
    expect(rows[0]?.lastError).toContain('lease expired');
    expect(rows[0]?.leaseExpiresAt).toBeNull();
    expect(await claimJob(ctx.db, { workerId: 'worker-alive' })).toBeUndefined();
  });

  it('completeJob пишет finished_at и снимает lease', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const enqueued = await enqueueJob(ctx.db, { kind: 'test.complete', companyId: company.id });
    const claimed = await claimJob(ctx.db, { workerId: 'worker-x', leaseMs: 60_000 });

    expect(claimed).toBeDefined();
    await completeJob(ctx.db, enqueued.job.id);

    const rows = await ctx.db.select().from(jobQueue);
    expect(rows[0]?.status).toBe('succeeded');
    expect(rows[0]?.finishedAt).not.toBeNull();
  });
});

describe('graceful shutdown воркера', () => {
  const ctx = useTestApp();

  it('дожидается текущей задачи и не клеймит новые', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const { entries, logger } = captureLogger();
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const handlerStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const handled: string[] = [];

    const worker = new JobWorker({
      db: ctx.db,
      workerId: 'worker-shutdown',
      pollIntervalMs: 20,
      heartbeatIntervalMs: 1_000,
      shutdownTimeoutMs: 5_000,
      logger,
      handlers: createJobHandlerRegistry({
        'test.slow': async ({ job }) => {
          handled.push(job.id);
          started();
          await gate;
        },
      }),
    });

    await enqueueJob(ctx.db, {
      kind: 'test.slow',
      companyId: company.id,
      runAt: new Date(Date.now() - 1_000),
    });
    await enqueueJob(ctx.db, {
      kind: 'test.slow',
      companyId: company.id,
      runAt: new Date(Date.now() - 500),
    });

    const startPromise = worker.start();
    await handlerStarted;

    // Heartbeat воркера виден в БД (health может отличить живой воркер).
    const heartbeats = await ctx.db.select().from(workerHeartbeats);
    expect(heartbeats.some((row) => row.workerId === 'worker-shutdown')).toBe(true);

    const stopPromise = worker.stop(5_000);
    let stopResolved = false;
    void stopPromise.then(() => {
      stopResolved = true;
    });

    await sleep(50);
    expect(stopResolved).toBe(false); // текущая задача ещё выполняется

    release();
    const finished = await stopPromise;

    expect(finished).toBe(true);
    await startPromise;

    const rows = await ctx.db.select().from(jobQueue).orderBy(asc(jobQueue.runAt));
    expect(rows[0]?.status).toBe('succeeded');
    // Вторая задача не была взята после начала shutdown.
    expect(rows[1]?.status).toBe('pending');
    expect(handled).toHaveLength(1);

    const stoppedLog = entries.find((entry) => entry['msg'] === 'worker.stopped');
    expect(stoppedLog).toMatchObject({ level: 'info', inFlightFinished: true });
  });

  it('по таймауту возвращает false и не выдаёт успех', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const { logger } = captureLogger();

    const worker = new JobWorker({
      db: ctx.db,
      workerId: 'worker-timeout',
      pollIntervalMs: 20,
      shutdownTimeoutMs: 30,
      logger,
      handlers: createJobHandlerRegistry({
        'test.hang': async () => {
          await sleep(150);
        },
      }),
    });

    await enqueueJob(ctx.db, { kind: 'test.hang', companyId: company.id });

    const startPromise = worker.start();
    await sleep(40); // задача уже клеймлена и выполняется

    const finished = await worker.stop(30);
    expect(finished).toBe(false);

    // Даём обработчику завершиться, чтобы тест не оставлял висящих промисов.
    await startPromise;
  });
});

describe('обработчики по умолчанию: real vs dry-run', () => {
  const ctx = useTestApp();

  it('system.noop пишет аудит job.processed с jobId', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const worker = new JobWorker({
      db: ctx.db,
      workerId: 'worker-noop',
      handlers: createDefaultJobHandlers(),
    });

    const enqueued = await enqueueJob(ctx.db, {
      kind: JOB_KIND_SYSTEM_NOOP,
      companyId: company.id,
      idempotencyKey: 'noop-1',
    });
    const result = await worker.runOnce();

    expect(result?.status).toBe('succeeded');

    const audit = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'job.processed'));
    expect(audit).toHaveLength(1);
    expect(audit[0]?.entity).toBe('job');
    expect(audit[0]?.entityId).toBe(enqueued.job.id);
    expect(audit[0]?.metadata).toMatchObject({ jobId: enqueued.job.id, kind: JOB_KIND_SYSTEM_NOOP });
  });

  it('document.cleanup — dry-run: считает orphan-файлы, ничего не удаляет', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const owner = await ctx.db.execute(
      sql`select id from users where company_id = ${company.id} and role = 'owner' limit 1`,
    );
    const ownerId = String((owner[0] as { id?: unknown } | undefined)?.id ?? '');
    const tempRoot = await mkdtemp(join(tmpdir(), 'autopartsdemo-docs-'));
    const documentsRoot = join(tempRoot, 'var', 'documents');
    const companyDir = join(documentsRoot, company.id);
    const referencedPath = join(companyDir, 'referenced.pdf');
    const orphanPath = join(companyDir, 'orphan.bin');

    try {
      await mkdir(companyDir, { recursive: true });
      await writeFile(referencedPath, 'referenced');
      await writeFile(orphanPath, 'orphan-data');

      await ctx.db.insert(printDocuments).values({
        companyId: company.id,
        templateCode: '02',
        entityType: 'order',
        entityId: null,
        format: 'pdf',
        status: 'failed',
        snapshot: {},
        filePath: `var/documents/${company.id}/referenced.pdf`,
        errorMessage: 'тестовый документ',
        createdBy: ownerId,
      });

      const worker = new JobWorker({
        db: ctx.db,
        workerId: 'worker-cleanup',
        handlers: createDefaultJobHandlers({ documentsRoot }),
      });

      const enqueued = await enqueueJob(ctx.db, {
        kind: JOB_KIND_DOCUMENT_CLEANUP,
        companyId: company.id,
        idempotencyKey: 'cleanup-1',
      });
      const result = await worker.runOnce();

      expect(result?.status).toBe('succeeded');

      const audit = await ctx.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'job.document_cleanup_dry_run'));
      expect(audit).toHaveLength(1);
      expect(audit[0]?.metadata).toMatchObject({
        dryRun: true,
        jobId: enqueued.job.id,
        scannedFiles: 2,
        orphanCount: 1,
        orphanBytes: 'orphan-data'.length,
      });
      expect(audit[0]?.metadata).toHaveProperty('sample');

      // Ничего не удалено: dry-run.
      expect(existsSync(referencedPath)).toBe(true);
      expect(existsSync(orphanPath)).toBe(true);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('document.cleanup с dryRun=false честно уходит в failed (удаление не реализовано)', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const worker = new JobWorker({
      db: ctx.db,
      workerId: 'worker-cleanup-real',
      handlers: createDefaultJobHandlers(),
    });

    await enqueueJob(ctx.db, {
      kind: JOB_KIND_DOCUMENT_CLEANUP,
      companyId: company.id,
      maxAttempts: 1,
      payload: { dryRun: false },
    });

    const result = await worker.runOnce();
    expect(result?.status).toBe('failed');

    const rows = await ctx.db.select().from(jobQueue);
    expect(rows[0]?.lastError).toContain('dry-run');
    const cleanupAudit = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'job.document_cleanup_dry_run'));
    expect(cleanupAudit).toHaveLength(0);
  });

  it('неизвестный kind не выдаётся за успех: failed без обработчика', async () => {
    await setupCompany(ctx.app);
    const company = await getCompany(ctx.db);
    const worker = new JobWorker({
      db: ctx.db,
      workerId: 'worker-unknown',
      handlers: createJobHandlerRegistry({}),
    });

    await enqueueJob(ctx.db, { kind: 'unknown.job', companyId: company.id, maxAttempts: 1 });
    const result = await worker.runOnce();

    expect(result?.status).toBe('failed');
    const rows = await ctx.db.select().from(jobQueue);
    expect(rows[0]?.status).toBe('failed');
    expect(rows[0]?.lastError).toContain('Нет обработчика');
  });

  it('writeWorkerHeartbeat обновляет одну строку на воркер', async () => {
    await writeWorkerHeartbeat(ctx.db, 'worker-hb', new Date(Date.now() - 1_000));
    const first = await ctx.db.select().from(workerHeartbeats);
    expect(first).toHaveLength(1);

    const fresh = new Date();
    await writeWorkerHeartbeat(ctx.db, 'worker-hb', fresh);

    const second = await ctx.db.select().from(workerHeartbeats);
    expect(second).toHaveLength(1);
    expect(second[0]?.lastHeartbeatAt.getTime()).toBe(fresh.getTime());
  });
});
