import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { APP_VERSION } from '../../scripts/version.mjs';

const rootDir = dirname(fileURLToPath(import.meta.url));

/**
 * 将 public/sw.js 中的 `__APP_VERSION__` 占位符替换为根 package.json 版本后写入 dist/sw.js。
 *
 * @returns Vite 构建插件
 */
function stampServiceWorker(): Plugin {
  return {
    name: 'yijing-stamp-service-worker',
    apply: 'build',
    closeBundle() {
      const template = readFileSync(resolve(rootDir, 'public/sw.js'), 'utf8');
      writeFileSync(resolve(rootDir, 'dist/sw.js'), template.replaceAll('__APP_VERSION__', APP_VERSION), 'utf8');
    }
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), stampServiceWorker()],
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // 固定 React 单实例，并按稳定边界拆出第三方库与共享包，消除 >500 kB 主包告警
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
            return 'vendor-react';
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
