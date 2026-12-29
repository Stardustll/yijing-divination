import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/main.ts'],
  format: ['esm'],
  dts: false,
  clean: true,
  splitting: true,
  sourcemap: true,
  target: 'node22',
  platform: 'node',
  removeNodeProtocol: false,
  external: ['node:sqlite']
});
