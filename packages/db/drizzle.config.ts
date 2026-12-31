import { defineConfig } from 'drizzle-kit';

// Пароль ниже — только локальный dev-контейнер из docker-compose.yml,
// он не является секретом и совпадает с .env.example.
const DEFAULT_DEV_DATABASE_URL = "postgresql://127.0.0.1:55492/autoparts_demo";

export default defineConfig({
  schema: './src/schema/index.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? DEFAULT_DEV_DATABASE_URL,
  },
  strict: true,
  verbose: true,
});
