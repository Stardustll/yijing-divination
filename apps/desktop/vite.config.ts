import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  clearScreen: false,
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // 固定 React 单实例与 Tauri 桥接，并按稳定边界拆出第三方库与共享包
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/@tauri-apps/')) {
            return 'vendor-tauri';
          }
          if (id.includes('node_modules/@radix-ui/')) {
            return 'vendor-radix';
          }
          if (id.includes('node_modules/lucide-react/')) {
            return 'vendor-icons';
          }
          if (id.includes('node_modules/zod/')) {
            return 'vendor-zod';
          }
          if (id.includes('/packages/ui/') || id.includes('\\packages\\ui\\')) {
            return 'vendor-yijing-ui';
          }
          if (id.includes('/packages/sync/') || id.includes('\\packages\\sync\\')) {
            return 'vendor-yijing-sync';
          }
          if (id.includes('/packages/ai/') || id.includes('\\packages\\ai\\')) {
            return 'vendor-yijing-ai';
          }
          return undefined;
        }
      }
    }
  }
});
