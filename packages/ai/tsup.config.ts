import { defineConfig } from 'tsup';

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/transport.ts',
    'src/presets.ts',
    'src/adapter.ts',
    'src/sse-client.ts',
    'src/prompt-builder.ts',
    'src/optimizer.ts'
  ],
  format: ['esm'],
  dts: false,
  clean: true,
  splitting: true,
  sourcemap: true,
  target: 'es2024',
  platform: 'neutral',
  treeshake: true
});
