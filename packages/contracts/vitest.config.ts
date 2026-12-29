import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // CI 上 2 个包并发 × 每包 2 个 fork = 4 vCPU，避免与 turbo --concurrency 叠加超卖
    maxWorkers: process.env.CI ? 2 : undefined,
    testTimeout: 30000,
    hookTimeout: 30000
  }
});
