import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    admin: 'src/admin.ts'
  },
  format: ['esm'],
  dts: false,
  sourcemap: true,
  clean: true,
  splitting: true,
  treeshake: true,
  external: [
    'react',
    'react-dom',
    'react/jsx-runtime',
    '@yijing/core',
    '@yijing/contracts',
    '@yijing/ui',
    'lucide-react'
  ]
});
