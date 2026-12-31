import { explicitLiveMode, explicitSupplierOrders, assertDemoListenHost, assertSafeDemoDatabase, installDemoNetworkGuard } from "@autopartsdemo/db";
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigError, loadEnv, type Env } from '@autopartsdemo/config';
import { createDb } from '@autopartsdemo/db';
import {
  createFapiClient,
  createHttpTransport,
  createSupplierRegistryFromEnv,
  readLiveCredentials,
  readOnlyRegistry,
} from '@autopartsdemo/integrations';
import { config as loadDotenv } from 'dotenv';

import { buildApp } from './app.js';
import { resolveTlsConfig } from './lib/tls.js';
import { initFapiRuntime } from './lib/fapi-runtime.js';
import { initSupplierRuntime } from './lib/supplier-runtime.js';

/** Корневой `.env` монорепозитория (секреты не хранятся в коде). */
const ROOT_ENV_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env');
/** Живые ключи внешних источников: файла нет в git, в production не читается. */
const LIVE_ENV_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env.live');

function readEnv(): Env {
  // dotenv не перезаписывает уже заданные переменные окружения.
  loadDotenv({ path: ROOT_ENV_PATH, quiet: true });

  if (explicitLiveMode(process.env) && process.env.NODE_ENV !== 'production') {
    loadDotenv({ path: LIVE_ENV_PATH, quiet: true });
  }

  return loadEnv(process.env);
}

async function main(): Promise<void> {
  let env: Env;

  try {
    env = readEnv();
    assertSafeDemoDatabase(env.DATABASE_URL);
    assertDemoListenHost(env.API_HOST);
    installDemoNetworkGuard();
  } catch (error) {
    console.error(error instanceof ConfigError ? error.message : 'Не удалось прочитать конфигурацию');
    process.exitCode = 1;
    return;
  }

  const db = createDb(env.DATABASE_URL);
  // Живые ключи включаются только флагом LIVE_MODE=1 и только вне production;
  // без них fallback-реестр собирается из несекретных env-флагов, и каждый
  // источник честно остаётся blocked_external (см. packages/integrations).
  const live = explicitLiveMode() ? readLiveCredentials(process.env, env.NODE_ENV) : null;
  // Транспорт нужен и для env/live-режима, и для адаптеров, чьи секреты лежат
  // в зашифрованном хранилище компании (10A2); создания объекта сеть не делает.
  const transport = createHttpTransport();
  let suppliers = createSupplierRegistryFromEnv(process.env, transport, live?.suppliers);

  if (!explicitSupplierOrders() || (live !== null && !live.allowOrders)) {
    suppliers = readOnlyRegistry(suppliers);
  }

  // Per-company runtime: расшифрованные секреты из `integration_secrets`
  // приоритетнее env/live-fallback; кэш сбрасывается после PUT/DELETE секрета
  // и PATCH поставщика, поэтому рестарт не нужен. В живом режиме «только
  // чтение» обёртка применяется и к реестрам из БД.
  initSupplierRuntime({
    transport,
    ...(!explicitSupplierOrders() || (live !== null && !live.allowOrders) ? { wrapRegistry: readOnlyRegistry } : {}),
  });
  initFapiRuntime({ transport });

  const fapi =
    live?.fapi === undefined
      ? createFapiClient()
      : createFapiClient({ config: live.fapi, transport });

  let tls;
  try {
    tls = resolveTlsConfig(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Не удалось прочитать TLS-конфигурацию');
    process.exitCode = 1;
    return;
  }

  const app = await buildApp({
    env,
    db,
    suppliers,
    fapi,
    ...(tls.https !== null ? { https: tls.https } : {}),
  });

  // Только счётчики и имена переменных: значения секретов в лог не попадают.
  app.log.info(
    { suppliers: suppliers.list().length, live: live !== null, secrets: 'encrypted-db' },
    'Реестр поставщиков: зашифрованные секреты компании + env/live fallback',
  );

  if (live !== null) {
    // Только имена переменных: значения секретов в лог не попадают.
    app.log.warn(
      { live: true, readOnly: !live.allowOrders, present: live.present },
      'Живой режим внешних источников включён',
    );
  }

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Останавливаем API');
    await app.close();
    await db.$client.end();
  };

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void shutdown(signal);
    });
  }

  try {
    await app.listen({ host: env.API_HOST, port: env.API_PORT });
    // Только схема/адрес: пути сертификатов и ключей в лог не попадают.
    app.log.info({ scheme: tls.scheme, host: env.API_HOST, port: env.API_PORT }, 'API listener');
  } catch (error) {
    app.log.error({ err: error }, 'Не удалось запустить API');
    process.exitCode = 1;
    await app.close();
    await db.$client.end();
  }
}

await main();
