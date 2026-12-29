import { defineConfig } from 'vitest/config';
import { APP_VERSION_DEFINE } from '../../scripts/version.mjs';

export default defineConfig({
  define: APP_VERSION_DEFINE,
  test: {
    include: ['tests/**/*.test.ts'],
    // 最慢用例（蒙特卡洛 17,000 卦）实测约 0.3s，全包单文件最慢约 0.4s；
    // 15s 上限相对慢 CI 仍留约 40 倍余量，同时避免异常慢测试被 120s 掩盖（CD-12）。
    testTimeout: 15000
  }
});
