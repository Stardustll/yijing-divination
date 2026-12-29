import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'repository/index': 'src/repository/index.ts',
    merge: 'src/merge.ts',
    'crypto/e2ee': 'src/crypto/e2ee.ts',
    'transports/server-sync': 'src/transports/server-sync.ts',
    'transports/webdav-sync': 'src/transports/webdav-sync.ts',
    'transports/s3-sync': 'src/transports/s3-sync.ts',
    'transports/cloud-sync': 'src/transports/cloud-sync.ts',
    archive: 'src/archive.ts'
  },
  format: ['esm'],
  dts: false,
  clean: true,
  splitting: true,
  sourcemap: true,
  target: 'es2024',
  platform: 'neutral',
  treeshake: true,
  external: ['@yijing/contracts', 'zod']
});
