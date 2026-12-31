/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** База API CRM: по умолчанию /api/v1 в production и отдельный порт 3001 при разработке. */
  readonly VITE_API_BASE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
