import { defineConfig } from 'tsup';
import { APP_VERSION_DEFINE } from '../../scripts/version.mjs';

export default defineConfig({
  define: APP_VERSION_DEFINE,
  entry: [
    'src/index.ts',
    'src/calendar.ts',
    'src/casting.ts',
    'src/liuyao.ts',
    'src/meihua.ts',
    'src/zhouyi.ts',
    'src/divine.ts',
    'src/strategy.ts',
    'src/meta.ts',
    'src/question-classifier.ts',
    'src/crypto.ts',
    'src/types.ts'
  ],
  format: ['esm'],
  dts: true,
  clean: true,
  splitting: true,
  sourcemap: true,
  target: 'es2024',
  platform: 'neutral',
  treeshake: true
});
