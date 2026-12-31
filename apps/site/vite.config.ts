import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Публичный сайт «AutoParts Demo» — отдельное React-приложение, порт 5174.
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test-setup.ts',
    css: false,
    restoreMocks: true,
  },
})
