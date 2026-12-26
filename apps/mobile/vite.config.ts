import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/@capacitor')) {
            return 'vendor-capacitor';
          }
          if (id.includes('node_modules/@radix-ui') || id.includes('node_modules/lucide-react')) {
            return 'vendor-ui';
          }
          if (id.includes('packages/core') || id.includes('@yijing/core')) {
            return 'yijing-core';
          }
          if (
            id.includes('packages/sync') ||
            id.includes('@yijing/sync') ||
            id.includes('packages/contracts') ||
            id.includes('@yijing/contracts') ||
            id.includes('node_modules/zod')
          ) {
            return 'yijing-sync';
          }
          return undefined;
        }
      }
    }
  }
});
