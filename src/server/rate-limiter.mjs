/**
 * 创建零外部依赖的滑动窗口内存限流器，带惰性过期桶回收防止长时间运行内存泄漏。
 *
 * @param {object} [options] 限流配置
 * @param {number} [options.windowMs=60000] 统计时间窗口（毫秒）
 * @param {number} [options.maxRequests=300] 单键在时间窗口内允许的最大请求次数
 * @returns {{ check: (key: string) => { allowed: boolean, remaining: number, resetAt: number, retryAfterSec: number }, clear: () => void }} 限流器实例
 */
export function createRateLimiter({ windowMs = 60000, maxRequests = 300 } = {}) {
  const safeWindowMs = Number(windowMs) > 0 ? Number(windowMs) : 60000;
  const safeMaxRequests = Math.max(1, Math.floor(Number(maxRequests) || 300));
  const buckets = new Map();
  let lastSweepAt = Date.now();

  const sweepExpired = (now, cutoff) => {
    lastSweepAt = now;
    for (const [bucketKey, stamps] of buckets.entries()) {
      let firstValid = 0;
      while (firstValid < stamps.length && stamps[firstValid] <= cutoff) {
        firstValid += 1;
      }
      if (firstValid >= stamps.length) {
        buckets.delete(bucketKey);
      } else if (firstValid > 0) {
        stamps.splice(0, firstValid);
      }
    }
  };

  return {
    check(key) {
      const now = Date.now();
      const cutoff = now - safeWindowMs;
      if (now - lastSweepAt >= safeWindowMs || buckets.size > 2048) {
        sweepExpired(now, cutoff);
      }

      const bucketKey = String(key || 'anonymous');
      const stamps = buckets.get(bucketKey) || [];
      let firstValid = 0;
      while (firstValid < stamps.length && stamps[firstValid] <= cutoff) {
        firstValid += 1;
      }
      if (firstValid > 0) {
        stamps.splice(0, firstValid);
      }

      if (stamps.length >= safeMaxRequests) {
        const resetAt = stamps[0] + safeWindowMs;
        const retryAfterSec = Math.max(1, Math.ceil((resetAt - now) / 1000));
        buckets.set(bucketKey, stamps);
        return { allowed: false, remaining: 0, resetAt, retryAfterSec };
      }

      stamps.push(now);
      buckets.set(bucketKey, stamps);
      return {
        allowed: true,
        remaining: Math.max(0, safeMaxRequests - stamps.length),
        resetAt: stamps[0] + safeWindowMs,
        retryAfterSec: 0
      };
    },
    clear() {
      buckets.clear();
      lastSweepAt = Date.now();
    }
  };
}
