import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// CRM «AutoParts Demo» — порт 5173 по контракту среза.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  resolve: {
    // Один экземпляр React для приложения и дизайн-системы из packages/ui.
    dedupe: ['react', 'react-dom'],
  },
})
