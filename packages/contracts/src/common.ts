import { z } from 'zod';

/**
 * RFC 3339 / ISO 8601 date-time string with timezone offset or trailing Z.
 */
export const IsoDateTimeSchema = z.string().datetime({ offset: true });
export type IsoDateTime = z.infer<typeof IsoDateTimeSchema>;

/**
 * Three strictly isolated traditional divination schools.
 */
export const DivinationModeSchema = z.enum(['liuyao', 'meihua', 'zhouyi']);
export type DivinationMode = z.infer<typeof DivinationModeSchema>;

/**
 * Supported casting methods across all three divination schools.
 */
export const CastingMethodSchema = z.enum(['coins', 'dayan', 'time', 'numbers', 'text', 'manual']);
export type CastingMethod = z.infer<typeof CastingMethodSchema>;

/**
 * Canonical divination inquiry categories matching yongshen-categories.json.
 */
export const CategoryIdSchema = z.enum([
  'wealth',
  'career',
  'relationship',
  'marriage_male',
  'marriage_female',
  'cooperation',
  'document',
  'exam',
  'health',
  'fertility',
  'travel',
  'missing',
  'competition',
  'lawsuit',
  'house',
  'general',
  'custom'
]);
export type CategoryId = z.infer<typeof CategoryIdSchema>;

/**
 * Zi-hour day boundary convention (23:00 vs 00:00).
 */
export const DayBoundarySchema = z.enum(['zi_23', 'midnight_00']);
export type DayBoundary = z.infer<typeof DayBoundarySchema>;

/**
 * Standard API error response payload.
 */
export const ApiErrorSchema = z.object({
  error: z.string().min(1),
  code: z.string().min(1).max(64).optional(),
  requestId: z.string().min(1).max(64).optional(),
  retryAfterSec: z.number().int().positive().optional(),
  details: z.unknown().optional()
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

const PRIVATE_IPV4_RE = /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/;
const PRIVATE_IPV6_RE = /^(::1|f[cd][0-9a-f]{2}:|fe80:)/i;
const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254'
]);

/**
 * Validate an HTTP(S) endpoint URL, forbidding embedded credentials and cloud metadata hosts.
 * When `httpsOnlyForPublic` is true, plain `http:` is only allowed for loopback and private-network hosts.
 *
 * @param rawUrl Candidate URL string.
 * @param httpsOnlyForPublic Whether public hosts must use HTTPS.
 * @returns True when the URL satisfies protocol and host safety rules.
 */
export function isSafeEndpointUrl(rawUrl: string, httpsOnlyForPublic = false): boolean {
  if (!URL.canParse(rawUrl)) return false;
  const parsed = new URL(rawUrl);
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || BLOCKED_METADATA_HOSTS.has(host)) return false;

  if (parsed.protocol === 'http:' && httpsOnlyForPublic) {
    const isPrivate = host === 'localhost'
      || host.endsWith('.local')
      || !host.includes('.')
      || PRIVATE_IPV4_RE.test(host)
      || PRIVATE_IPV6_RE.test(host);
    if (!isPrivate) return false;
  }

  return true;
}
