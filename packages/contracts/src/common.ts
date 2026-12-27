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
const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254'
]);

/**
 * 从 IPv4-mapped IPv6 地址（`::ffff:a.b.c.d` 或 `::ffff:xxxx:xxxx`）提取点分 IPv4 地址。
 *
 * @param host 已去除方括号的小写主机名
 * @returns 点分 IPv4 字符串，非映射地址返回 null
 */
function extractMappedIpv4FromIpv6(host: string): string | null {
  const normalized = host.split('%')[0] ?? '';
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(normalized);
  if (dotted) return dotted[1] ?? null;
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (!hex) return null;
  const high = Number.parseInt(hex[1] ?? '', 16);
  const low = Number.parseInt(hex[2] ?? '', 16);
  if (!Number.isFinite(high) || !Number.isFinite(low)) return null;
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
}

/**
 * 判断 IPv6 主机是否属于回环、未指定、ULA 或链路本地私有范围。
 *
 * @param host 已去除方括号的小写 IPv6 主机名
 * @returns 是否属于私有/本地范围
 */
function isPrivateIpv6Host(host: string): boolean {
  const normalized = (host.split('%')[0] ?? '').toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  const mappedIpv4 = extractMappedIpv4FromIpv6(normalized);
  if (mappedIpv4) return PRIVATE_IPV4_RE.test(mappedIpv4);
  const firstHextetText = normalized.startsWith('::') ? '' : (normalized.split(':')[0] ?? '');
  if (!firstHextetText) return false;
  const firstHextet = Number.parseInt(firstHextetText, 16);
  if (!Number.isFinite(firstHextet)) return false;
  return (firstHextet & 0xfe00) === 0xfc00 || (firstHextet & 0xffc0) === 0xfe80;
}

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

  const rawHost = parsed.hostname.toLowerCase();
  const isBracketedIpv6 = rawHost.startsWith('[') && rawHost.endsWith(']');
  const host = isBracketedIpv6 ? rawHost.slice(1, -1) : rawHost.replace(/\.+$/, '');
  if (!host) return false;
  const isIpv6 = isBracketedIpv6 || host.includes(':');
  const mappedIpv4 = isIpv6 ? extractMappedIpv4FromIpv6(host) : null;
  const metadataLookupHost = mappedIpv4 ?? (isIpv6 ? host.split('%')[0] ?? host : host);
  if (BLOCKED_METADATA_HOSTS.has(host) || BLOCKED_METADATA_HOSTS.has(metadataLookupHost)) return false;

  if (parsed.protocol === 'http:' && httpsOnlyForPublic) {
    const isPrivate = isIpv6
      ? isPrivateIpv6Host(host)
      : (host === 'localhost'
        || host.endsWith('.local')
        || !host.includes('.')
        || PRIVATE_IPV4_RE.test(host));
    if (!isPrivate) return false;
  }

  return true;
}
