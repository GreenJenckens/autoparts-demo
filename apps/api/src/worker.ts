import { assertSafeDemoDatabase, installDemoNetworkGuard } from "@autopartsdemo/db";
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigError, loadEnv, type Env } from '@autopartsdemo/config';
import { createDb, jobQueue } from '@autopartsdemo/db';
import { and, eq, lt } from 'drizzle-orm';
import { config as loadDotenv } from 'dotenv';

import {
  createDefaultJobHandlers,
  JOB_KIND_AVITO_REFRESH,
  JOB_KIND_FISCAL_OUTBOX,
  JOB_KIND_FISCAL_SYNC,
  JOB_KIND_PRICE_MAIL_POLL,
} from './services/job-handlers.js';
import { enqueueJob } from './services/jobs.js';
import { JobWorker, createJsonWorkerLogger } from './services/jobs.js';

/**
 * CLI воркера OPS-03: `pnpm --filter @autopartsdemo/api dev:worker`.
 *
 * Структурные JSON-логи (jobId, kind, status, attempts) без секретов.
 * SIGTERM/SIGINT → graceful shutdown: новые задачи не клеймятся, текущая
 * доводится до конца (таймаут 15 с), БД закрывается, exit 0. Если текущую
 * задачу не удалось дождаться — exit 1 (честный отказ, а не «успех»).
 */

const ROOT_ENV_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env');
const SHUTDOWN_TIMEOUT_MS = 15_000;

function readEnv(): Env {
  // dotenv не перезаписывает уже заданные переменные окружения.
  loadDotenv({ path: ROOT_ENV_PATH, quiet: true });

  return loadEnv(process.env);
}

async function main(): Promise<void> {
  let env: Env;

  try {
    env = readEnv();
    assertSafeDemoDatabase(env.DATABASE_URL);
    installDemoNetworkGuard();
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'worker.config_error',
        error: error instanceof ConfigError ? error.message : 'Не удалось прочитать конфигурацию',
      }),
    );
    process.exitCode = 1;
    return;
  }

  const db = createDb(env.DATABASE_URL);
  const logger = createJsonWorkerLogger();
  const handlers = createDefaultJobHandlers();
  const worker = new JobWorker({
    db,
    handlers,
    logger,
    shutdownTimeoutMs: SHUTDOWN_TIMEOUT_MS,
  });

  let shuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }

    shuttingDown = true;
    logger({ level: 'info', msg: 'worker.shutdown_requested', signal, workerId: worker.workerId });

    const finished = await worker.stop(SHUTDOWN_TIMEOUT_MS);

    logger({
      level: 'info',
      msg: 'worker.shutdown_complete',
      signal,
      workerId: worker.workerId,
      inFlightFinished: finished,
    });

    if (fiscalOutboxTimer !== null) {
      clearInterval(fiscalOutboxTimer);
      fiscalOutboxTimer = null;
    }
    if (fiscalSyncTimer !== null) {
      clearInterval(fiscalSyncTimer);
      fiscalSyncTimer = null;
    }
    if (priceMailPollTimer !== null) {
      clearInterval(priceMailPollTimer);
      priceMailPollTimer = null;
    }
    if (avitoDailyTimer !== null) {
      clearInterval(avitoDailyTimer);
      avitoDailyTimer = null;
    }

    await db.$client.end();
    process.exit(finished ? 0 : 1);
  };

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });

  logger({
    level: 'info',
    msg: 'worker.registry',
    workerId: worker.workerId,
    kinds: handlers.kinds(),
  });

  // P0-3: без продюсера outbox чеки уходят только вручную. Ставим задачу
  // периодически; idempotencyKey на 30-секундный бакет не плодит дубли.
  const fiscalOutboxIntervalMs = 30_000;
  let fiscalOutboxTimer: ReturnType<typeof setInterval> | null = null;
  let fiscalSyncTimer: ReturnType<typeof setInterval> | null = null;
  const priceMailPollIntervalMs = 30 * 60 * 1_000;
  let priceMailPollTimer: ReturnType<typeof setInterval> | null = null;
  let avitoDailyTimer: ReturnType<typeof setInterval> | null = null;

  let lastJobCleanupAt = 0;

  const cleanupFinishedJobs = async (): Promise<void> => {
    if (Date.now() - lastJobCleanupAt < 60 * 60 * 1_000) return;
    lastJobCleanupAt = Date.now();
    try {
      const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1_000);
      await db
        .delete(jobQueue)
        .where(and(eq(jobQueue.status, 'succeeded'), lt(jobQueue.finishedAt, cutoff)));
    } catch (error) {
      logger({
        level: 'warn',
        msg: 'job_queue.cleanup_failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const enqueueFiscalOutbox = async (): Promise<void> => {
    try {
      const result = await enqueueJob(db, {
        kind: JOB_KIND_FISCAL_OUTBOX,
        idempotencyKey: `fiscal.outbox:${Math.floor(Date.now() / fiscalOutboxIntervalMs)}`,
      });

      if (result.created) {
        logger({ level: 'info', msg: 'fiscal.outbox_enqueued', jobId: result.job.id });
      }
      await cleanupFinishedJobs();
    } catch (error) {
      logger({
        level: 'error',
        msg: 'fiscal.outbox_enqueue_failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const enqueueFiscalSync = async (): Promise<void> => {
    try {
      const result = await enqueueJob(db, {
        kind: JOB_KIND_FISCAL_SYNC,
        idempotencyKey: `fiscal.sync:${Math.floor(Date.now() / 60_000)}`,
      });

      if (result.created) {
        logger({ level: 'info', msg: 'fiscal.sync_enqueued', jobId: result.job.id });
      }
    } catch (error) {
      logger({
        level: 'error',
        msg: 'fiscal.sync_enqueue_failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const enqueuePriceMailPoll = async (): Promise<void> => {
    try {
      const result = await enqueueJob(db, {
        kind: JOB_KIND_PRICE_MAIL_POLL,
        // Раз в 30 минут; bucket-key не плодит дубли при рестарте.
        idempotencyKey: `price-mail.poll:${Math.floor(Date.now() / priceMailPollIntervalMs)}`,
      });
      if (result.created) {
        logger({ level: 'info', msg: 'price_mail.poll_enqueued', jobId: result.job.id });
      }
    } catch (error) {
      logger({
        level: 'error',
        msg: 'price_mail.poll_enqueue_failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const enqueueAvitoDailyRefresh = async (): Promise<void> => {
    try {
      const now = new Date();
      const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const result = await enqueueJob(db, {
        kind: JOB_KIND_AVITO_REFRESH,
        payload: { reason: 'daily_stock', format: 'stock' },
        idempotencyKey: `avito.refresh:daily:stock:${day}`,
        // Генерация может быть длиннее стандартного lease; не допускаем
        // повторный клейм/двойную генерацию одного фида.
        maxAttempts: 1,
      });
      if (result.created) {
        logger({ level: 'info', msg: 'avito.refresh_daily_enqueued', jobId: result.job.id });
      }
    } catch (error) {
      logger({
        level: 'error',
        msg: 'avito.refresh_daily_enqueue_failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const avitoDailyTick = async (): Promise<void> => {
    // MSK/серверное локальное время: страховочный stock-refresh в 03:0x,
    // один раз в сутки (idempotency key по локальной дате).
    if (new Date().getHours() !== 3) return;
    await enqueueAvitoDailyRefresh();
  };

  try {
    // start() ждёт цикл до stop(), поэтому продюсер запускаем до него.
    void enqueueFiscalOutbox();
    void enqueueFiscalSync();
    fiscalOutboxTimer = setInterval(() => {
      void enqueueFiscalOutbox();
    }, fiscalOutboxIntervalMs);
    fiscalSyncTimer = setInterval(() => {
      void enqueueFiscalSync();
    }, 60_000);
    void enqueuePriceMailPoll();
    void avitoDailyTick();
    priceMailPollTimer = setInterval(() => {
      void enqueuePriceMailPoll();
    }, priceMailPollIntervalMs);
    // Проверяем окно 03:xx каждые 10 минут; idempotency-ключ по локальной дате
    // гарантирует не более одного stock-refresh в сутки.
    avitoDailyTimer = setInterval(() => {
      void avitoDailyTick();
    }, 10 * 60 * 1_000);
    await worker.start();
  } catch (error) {
    logger({
      level: 'error',
      msg: 'worker.fatal_error',
      error: error instanceof Error ? error.message : String(error),
    });
    if (fiscalOutboxTimer !== null) clearInterval(fiscalOutboxTimer);
    if (priceMailPollTimer !== null) clearInterval(priceMailPollTimer);
    if (avitoDailyTimer !== null) clearInterval(avitoDailyTimer);
    await db.$client.end();
    process.exitCode = 1;
  }

  // Останавливаем продюсер вместе с воркером; уже поставленная задача безопасна.
  const stopProducer = (): void => {
    if (fiscalOutboxTimer !== null) {
      clearInterval(fiscalOutboxTimer);
      fiscalOutboxTimer = null;
    }
    if (fiscalSyncTimer !== null) {
      clearInterval(fiscalSyncTimer);
      fiscalSyncTimer = null;
    }
    if (priceMailPollTimer !== null) {
      clearInterval(priceMailPollTimer);
      priceMailPollTimer = null;
    }
    if (avitoDailyTimer !== null) {
      clearInterval(avitoDailyTimer);
      avitoDailyTimer = null;
    }
  };
  process.once('beforeExit', stopProducer);
}

await main();
