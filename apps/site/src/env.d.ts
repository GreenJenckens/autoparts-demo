/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Ссылка на канал MAX, если магазин её настроил. Без настройки блок скрыт. */
  readonly VITE_MAX_URL?: string
  /** Базовый URL публичного API сайта; по умолчанию локальный /api/site/v1. */
  readonly VITE_SITE_API_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
