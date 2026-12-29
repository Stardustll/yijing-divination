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
          // 仅固定 React 单实例，其余模块交给 Rollup 沿动态 import 边界自然分包
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
            return 'vendor-react';
          }
          return undefined;
        }
      }
    }
  }
});
