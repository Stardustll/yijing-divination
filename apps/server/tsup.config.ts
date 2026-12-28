import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/main.ts'],
  format: ['esm'],
  dts: { entry: 'src/index.ts' },
  clean: true,
  splitting: true,
  sourcemap: true,
  target: 'node24',
  platform: 'node',
  removeNodeProtocol: false,
  external: ['node:sqlite']
});
