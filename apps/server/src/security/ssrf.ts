/**
 * Server-side SSRF and cloud-metadata guard for AI upstream URLs using Node DNS resolution.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254'
]);

export class HttpStatusError extends Error {
  readonly statusCode: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(statusCode: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function classifyIpAddress(rawIp: string): { metadata: boolean; privateOrLoopback: boolean } {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] || '';
  if (ip === '169.254.169.254' || ip === '169.254.170.2' || ip === '100.100.100.200' || ip === 'fd00:ec2::254') {
    return { metadata: true, privateOrLoopback: true };
  }
  const v = isIP(ip);
  if (v === 4) {
    const [a = 0, b = 0] = ip.split('.').map(Number);
    const privateOrLoopback = a === 0 || a === 10 || a === 127
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19))
      || a >= 224;
    return { metadata: false, privateOrLoopback };
  }
  if (v === 6) {
    if (ip.startsWith('::ffff:')) return classifyIpAddress(ip.slice(7));
    const privateOrLoopback = ip === '::' || ip === '::1'
      || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('ff');
    return { metadata: false, privateOrLoopback };
  }
  return { metadata: false, privateOrLoopback: false };
}

/**
 * Validate an AI upstream Base URL against cloud metadata endpoints, embedded credentials,
 * and private/loopback SSRF (including DNS resolution checks in public cloud-server mode).
 *
 * @param rawUrl Candidate upstream URL.
 * @param options Policy flags controlling private IP allowance and DNS verification.
 * @returns Validated URL instance.
 */
export async function validateAiUpstreamUrl(
  rawUrl: string,
  options: { allowPrivate?: boolean; requireDnsResolution?: boolean } = {}
): Promise<URL> {
  const { allowPrivate = true, requireDnsResolution = true } = options;
  const input = String(rawUrl || '').trim();
  if (!input) throw new HttpStatusError(400, 'AI 服务配置缺少 Base URL');

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new HttpStatusError(400, `AI 服务 Base URL 格式无效: ${input}`);
  }
  if (parsed.username || parsed.password) {
    throw new HttpStatusError(400, 'AI 服务 Base URL 不允许包含用户名或密码');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpStatusError(400, `不支持的 AI 上游协议: ${parsed.protocol}`);
  }
  if (!allowPrivate && parsed.protocol !== 'https:') {
    throw new HttpStatusError(400, '公网云端模式仅允许 HTTPS 协议的自定义 AI 上游地址');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (BLOCKED_METADATA_HOSTS.has(host)) {
    throw new HttpStatusError(400, '出于安全限制，禁止访问云元数据服务地址');
  }
  if (isIP(host)) {
    const info = classifyIpAddress(host);
    if (info.metadata) throw new HttpStatusError(400, '出于安全限制，禁止访问云元数据 IP 地址');
    if (!allowPrivate && info.privateOrLoopback) {
      throw new HttpStatusError(400, '公网云端模式禁止普通用户将 AI 上游指向内网或本机回环地址');
    }
    return parsed;
  }
  if (!allowPrivate && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))) {
    throw new HttpStatusError(400, '公网云端模式禁止普通用户将 AI 上游指向本机或内网域名');
  }
  if (!allowPrivate) {
    let records: Array<{ address: string }>;
    try {
      records = await lookup(host, { all: true });
    } catch {
      if (requireDnsResolution) {
        throw new HttpStatusError(400, `无法解析自定义 AI 上游域名: ${host}`);
      }
      return parsed;
    }
    for (const rec of records) {
      const info = classifyIpAddress(rec.address);
      if (info.metadata || info.privateOrLoopback) {
        throw new HttpStatusError(400, `自定义 AI 上游域名解析到受限内网或元数据地址 (${host})，已拦截`);
      }
    }
  }
  return parsed;
}
