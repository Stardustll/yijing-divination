/**
 * Sliding-window in-memory rate limiter and IP-scoped login brute-force lock tracker.
 */

export interface RateLimitCheck {
  allowed: boolean;
  remaining: number;
  resetAt: number;
  retryAfterSec: number;
}

export interface RateLimiter {
  check(key: string): RateLimitCheck;
  clear(): void;
}

/**
 * Create a sliding-window rate limiter with lazy expired-bucket reclamation.
 *
 * @param options Window duration in ms and maximum requests allowed per key.
 * @returns RateLimiter instance.
 */
export function createRateLimiter(options: { windowMs?: number; maxRequests?: number } = {}): RateLimiter {
  const safeWindowMs = Number(options.windowMs) > 0 ? Number(options.windowMs) : 60000;
  const safeMaxRequests = Math.max(1, Math.floor(Number(options.maxRequests) || 300));
  const buckets = new Map<string, number[]>();
  let lastSweepAt = Date.now();

  const sweepExpired = (now: number, cutoff: number) => {
    lastSweepAt = now;
    for (const [bucketKey, stamps] of buckets.entries()) {
      let firstValid = 0;
      while (firstValid < stamps.length && stamps[firstValid]! <= cutoff) firstValid += 1;
      if (firstValid >= stamps.length) buckets.delete(bucketKey);
      else if (firstValid > 0) stamps.splice(0, firstValid);
    }
  };

  return {
    check(key: string): RateLimitCheck {
      const now = Date.now();
      const cutoff = now - safeWindowMs;
      if (now - lastSweepAt >= safeWindowMs || buckets.size > 2048) {
        sweepExpired(now, cutoff);
      }
      const bucketKey = String(key || 'anonymous');
      const stamps = buckets.get(bucketKey) || [];
      let firstValid = 0;
      while (firstValid < stamps.length && stamps[firstValid]! <= cutoff) firstValid += 1;
      if (firstValid > 0) stamps.splice(0, firstValid);

      if (stamps.length >= safeMaxRequests) {
        const resetAt = stamps[0]! + safeWindowMs;
        const retryAfterSec = Math.max(1, Math.ceil((resetAt - now) / 1000));
        buckets.set(bucketKey, stamps);
        return { allowed: false, remaining: 0, resetAt, retryAfterSec };
      }

      stamps.push(now);
      buckets.set(bucketKey, stamps);
      return {
        allowed: true,
        remaining: Math.max(0, safeMaxRequests - stamps.length),
        resetAt: stamps[0]! + safeWindowMs,
        retryAfterSec: 0
      };
    },
    clear(): void {
      buckets.clear();
      lastSweepAt = Date.now();
    }
  };
}

export interface AccountLockGuard {
  check(keys: Array<string | null | undefined>, clientIp?: string): { locked: boolean; retryAfterSec: number };
  recordFailure(keys: Array<string | null | undefined>, clientIp?: string): void;
  clear(keys: Array<string | null | undefined>, clientIp?: string | null): void;
}

/**
 * Create an IP-scoped failed-login lockout tracker matching v1.4.3 security parity.
 *
 * @param options Lock threshold, window duration, and optional disabled switch.
 * @returns AccountLockGuard instance.
 */
export function createAccountLockGuard(options: {
  disabled?: boolean;
  maxFailures?: number;
  windowMs?: number;
} = {}): AccountLockGuard {
  const disabled = Boolean(options.disabled);
  const maxFailures = Math.max(1, Number(options.maxFailures) || 10);
  const windowMs = Number(options.windowMs) > 0 ? Number(options.windowMs) : 15 * 60 * 1000;
  const failures = new Map<string, { count: number; firstAt: number; lockedUntil: number }>();

  return {
    check(keys, clientIp = '') {
      if (disabled) return { locked: false, retryAfterSec: 0 };
      const now = Date.now();
      const ipSuffix = String(clientIp || '').trim();
      for (const rawKey of keys) {
        const k = String(rawKey || '').trim().toLowerCase();
        if (!k) continue;
        const scopedKey = ipSuffix ? `${k}@${ipSuffix}` : k;
        const entry = failures.get(scopedKey);
        if (!entry) continue;
        if (entry.lockedUntil > now) {
          return { locked: true, retryAfterSec: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)) };
        }
        if (now - entry.firstAt > windowMs) failures.delete(scopedKey);
      }
      return { locked: false, retryAfterSec: 0 };
    },
    recordFailure(keys, clientIp = '') {
      if (disabled) return;
      const now = Date.now();
      const ipSuffix = String(clientIp || '').trim();
      if (failures.size > 4096) {
        for (const [k, v] of failures.entries()) {
          if (v.lockedUntil <= now && now - v.firstAt > windowMs) failures.delete(k);
        }
      }
      const uniqueKeys = new Set<string>();
      for (const rawKey of keys) {
        const k = String(rawKey || '').trim().toLowerCase();
        if (k) uniqueKeys.add(ipSuffix ? `${k}@${ipSuffix}` : k);
      }
      for (const k of uniqueKeys) {
        const cur = failures.get(k);
        if (!cur || now - cur.firstAt > windowMs) {
          failures.set(k, { count: 1, firstAt: now, lockedUntil: maxFailures <= 1 ? now + windowMs : 0 });
        } else {
          cur.count += 1;
          if (cur.count >= maxFailures) cur.lockedUntil = now + windowMs;
        }
      }
    },
    clear(keys, clientIp = null) {
      const ipSuffix = String(clientIp || '').trim();
      for (const rawKey of keys) {
        const k = String(rawKey || '').trim().toLowerCase();
        if (!k) continue;
        if (ipSuffix) {
          failures.delete(`${k}@${ipSuffix}`);
          failures.delete(k);
        } else {
          failures.delete(k);
          const prefix = `${k}@`;
          for (const existing of failures.keys()) {
            if (existing.startsWith(prefix)) failures.delete(existing);
          }
        }
      }
    }
  };
}
