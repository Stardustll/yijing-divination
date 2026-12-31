import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
  // 清理 localStorage / sessionStorage，避免 yijing:default_server_disabled 等标记跨测试泄漏
  try {
    if (typeof window !== 'undefined' && window.localStorage) window.localStorage.clear();
  } catch {
    // Ignore
  }
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) window.sessionStorage.clear();
  } catch {
    // Ignore
  }
});
