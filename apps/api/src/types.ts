import type { Env } from '@autopartsdemo/config';
import type { Permission, Role } from '@autopartsdemo/core';
import type { Company, User } from '@autopartsdemo/db';
import type { Database } from '@autopartsdemo/db';
import type {
  FapiCatalogClient,
  FapiClient,
  HttpTransport,
  SupplierRegistry,
} from '@autopartsdemo/integrations';
import type { FastifyServerOptions } from 'fastify';

import type { DocumentRenderer } from './services/documents/render.js';
import type { MailDriver } from './services/price-mail/driver.js';
import type { MailTransport } from './services/mail/transport.js';
import type { PhotoLibraryTransport } from './services/photo-library/transport.js';
import type { DeepSeekFetch } from './services/ai-selection/deepseek.js';
import type { AiAnalogsLoader, SiteOffersLoader } from './services/ai-selection/selection.js';
import type { AiToolkit, AiToolkitOptions } from './services/ai-selection/toolkit.js';

/**
 * Зависимости приложения: env всегда, БД опциональна (health без БД).
 * Внешние интеграции инжектируются: в production buildApp создаёт реальный
 * реестр поставщиков/FAPI (без ключей — blocked_external), в тестах — фейки.
 */
export interface AppDeps {
  readonly env: Env;
  readonly db?: Database;
  /** Реестр 7 поставщиков; по умолчанию `createSupplierRegistry()` без ключей. */
  readonly suppliers?: SupplierRegistry;
  /** Клиент FAPI-аналогов; по умолчанию без ключа → blocked_external. */
  readonly fapi?: FapiClient;
  /** FAPI catalog-клиент для публичного сайта; в тестах — fake. */
  readonly fapiCatalog?: FapiCatalogClient;
  /** Рендерер документов; по умолчанию Playwright/docx/exceljs, в тестах — фейк. */
  readonly documentsRenderer?: DocumentRenderer;
  /**
   * Транспорт КОМТЕТ для read-only проверки доступа к очереди.
   * В тестах инжектируется фейк; чек через него не отправляется.
   */
  readonly fiscalTransport?: HttpTransport;
  /**
   * Явно отключённый фоновый воркер: `/health` честно отдаёт `worker.status:
   * 'disabled'`, а не «ok». По умолчанию false (воркер — отдельный процесс).
   */
  readonly workerDisabled?: boolean;
  /** HTTPS listener (TLS_CERT_PATH/KEY_PATH); null/undefined — обычный HTTP. */
  readonly https?: { readonly cert: Buffer; readonly key: Buffer };
  /** Транспорт фото-сервера: fake в тестах/live fake, real fetch — HTTPS-only. */
  readonly photoLibraryTransport?: PhotoLibraryTransport;
  /** IMAP-драйвер почты прайсов: fake в тестах/live fake, real — blocked_external без imapflow. */
  readonly mailDriver?: MailDriver;
  /** SMTP-транспорт писем CRM; в тестах — fake, production — nodemailer. */
  readonly mailTransport?: MailTransport;
  /**
   * Транспорт DeepSeek для ИИ-подбора запчастей на сайте.
   * В тестах — фейк без сети; production — глобальный fetch (defaultDeepSeekFetch).
   */
  readonly deepseekFetch?: DeepSeekFetch;
  /**
   * Загрузчик офферов кандидатов ИИ-подбора. В тестах — фейк без БД;
   * production — существующий loadSiteOffers (реальные поставщики и кэш).
   */
  readonly aiOffersLoader?: SiteOffersLoader;
  /**
   * Загрузчик офферов для ИИ-подбора в CRM (staff-контур /api/v1/ai-selection).
   * В тестах — фейк без БД; production — loadSiteOffers в контексте компании
   * сотрудника (auth.company.id). Отдельно от aiOffersLoader сайта, чтобы
   * тестовые инжекты site-ai и CRM не влияли друг на друга.
   */
  readonly crmAiOffersLoader?: SiteOffersLoader;
  /**
   * Фабрика toolkit из 5 инструментов ИИ-подбора (decode_vin, web_search, web_fetch,
   * fapi_get_crosses, check_offers). Production — createAiToolkit; в тестах — фейк без сети.
   */
  readonly aiToolkitFactory?: (options: AiToolkitOptions) => AiToolkit;
  /**
   * Транспорт для инструментов агента (VIN-декодеры, веб-поиск/веб-страницы).
   * Отдельно от deepseekFetch, чтобы тестовые инжекты не смешивались; production — глобальный fetch.
   */
  readonly aiToolFetch?: typeof fetch;
  /**
   * Загрузчик аналогов FAPI для оригинальных OEM-номеров ИИ-подбора (сайт и CRM).
   * В тестах — фейк без сети/БД; production — createAiAnalogsLoader({db, fapi, companyId}).
   */
  readonly aiAnalogsLoader?: AiAnalogsLoader;
  /** `false` отключает логгер в тестах. */
  readonly logger?: boolean | FastifyServerOptions['logger'];
}

/** Контекст аутентифицированного запроса. */
export interface AuthContext {
  readonly user: User & { readonly role: Role };
  readonly company: Company;
  readonly permissions: readonly Permission[];
  /** SHA-256 хэш текущего токена сессии (для logout/смены пароля). */
  readonly tokenHash: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}
