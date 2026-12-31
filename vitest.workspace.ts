/**
 * Канонический список Vitest-проектов монорепозитория AutoPartsDemo CRM Next.
 *
 * ВАЖНО: начиная с Vitest 4 магический файл `vitest.workspace.ts` больше не
 * читается фреймворком — рабочее пространство задаётся полем `test.projects`
 * в корневом `vitest.config.ts`. Мы сохранили это имя файла как единую точку
 * правды о списке проектов: его импортирует корневой конфиг, поэтому список
 * не дублируется. Запуск:
 *
 *   pnpm exec vitest run                 # все проекты
 *   pnpm exec vitest run --project api   # один проект
 *
 * Пакетные прогоны (`pnpm --filter @autopartsdemo/ui test`) работают через
 * локальные `vitest.config.ts` пакетов, где для ui/crm включён jsdom.
 *
 * Окружения по контракту среза 1:
 * - node  — packages/config, packages/core, packages/db, packages/integrations, apps/api;
 * - jsdom — packages/ui, apps/crm (React-компоненты и DOM).
 */
import type { TestProjectConfiguration } from 'vitest/config'

export const projects: TestProjectConfiguration[] = [
  { root: 'packages/config', test: { name: 'config', environment: 'node' } },
  { root: 'packages/core', test: { name: 'core', environment: 'node' } },
  { root: 'packages/db', test: { name: 'db', environment: 'node' } },
  { root: 'packages/integrations', test: { name: 'integrations', environment: 'node' } },
  { root: 'packages/ui', test: { name: 'ui', environment: 'jsdom' } },
  {
    root: 'apps/api',
    test: {
      name: 'api',
      environment: 'node',
      // Тесты API пишут в общую БД и чистят таблицы: файлы должны идти
      // последовательно и в корневом прогоне, а не только через пакетный конфиг.
      fileParallelism: false,
      testTimeout: 20_000,
      hookTimeout: 30_000,
    },
  },
  { root: 'apps/crm', test: { name: 'crm', environment: 'jsdom' } },
]
