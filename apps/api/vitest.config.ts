import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Тесты пишут в общую локальную БД и чистят таблицы перед каждым тестом:
    // файлы запускаются последовательно, без гонки за TRUNCATE.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
