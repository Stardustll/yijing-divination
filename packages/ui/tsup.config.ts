import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: false,
  sourcemap: true,
  clean: true,
  treeshake: true,
  external: [
    'react',
    'react-dom',
    'react/jsx-runtime',
    '@radix-ui/react-dialog',
    '@radix-ui/react-scroll-area',
    '@radix-ui/react-select',
    '@radix-ui/react-separator',
    '@radix-ui/react-slot',
    '@radix-ui/react-switch',
    '@radix-ui/react-tabs',
    '@radix-ui/react-toast',
    '@radix-ui/react-tooltip',
    'clsx',
    'lucide-react',
    'tailwind-merge'
  ],
  async onSuccess() {
    mkdirSync(resolve('dist/styles'), { recursive: true });
    copyFileSync(resolve('src/styles/tokens.css'), resolve('dist/styles/tokens.css'));
    copyFileSync(resolve('src/styles/base.css'), resolve('dist/styles/base.css'));
  }
});
