/**
 * Server-side SSRF and cloud-metadata guard for AI upstream URLs using Node DNS resolution.
 */
import { lookup as dnsLookupCallback, type LookupAddress, type LookupOptions } from 'node:dns';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import type { HttpRequestOptions, HttpResponse, HttpStreamResponse, HttpTransport } from '@yijing/ai';

const DEFAULT_AI_RESPONSE_MAX_BYTES = 32 * 1024 * 1024;

const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254'
]);

const METADATA_IPV4 = new Set(['169.254.169.254', '169.254.170.2', '100.100.100.200']);
const METADATA_IPV6_GROUPS: ReadonlyArray<readonly number[]> = [
  [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254]
];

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

interface IpClassification {
  metadata: boolean;
  privateOrLoopback: boolean;
}

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function parseIpv6Groups(rawIp: string): number[] | null {
  let text = rawIp;
  const lastColon = text.lastIndexOf(':');
  if (lastColon === -1) return null;

  // Support embedded IPv4 tail (e.g. ::ffff:127.0.0.1 or 64:ff9b::192.168.1.1).
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = parseIpv4Octets(tail);
    if (!octets) return null;
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonIndex = text.indexOf('::');
  if (doubleColonIndex !== -1 && text.indexOf('::', doubleColonIndex + 2) !== -1) return null;

  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const pieces = part.split(':');
    const groups: number[] = [];
    for (const piece of pieces) {
      if (!/^[0-9a-f]{1,4}$/i.test(piece)) return null;
      groups.push(Number.parseInt(piece, 16));
    }
    return groups;
  };

  if (doubleColonIndex === -1) {
    const groups = parseGroups(text);
    return groups && groups.length === 8 ? groups : null;
  }

  const head = parseGroups(text.slice(0, doubleColonIndex));
  const tailGroups = parseGroups(text.slice(doubleColonIndex + 2));
  if (!head || !tailGroups) return null;
  const missing = 8 - head.length - tailGroups.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tailGroups];
}

function isPrivateIpv4(octets: number[]): boolean {
  const [a = 0, b = 0, c = 0] = octets;
  return a === 0
    || a === 10
    || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && c === 0) // 192.0.0.0/24 IETF protocol assignments
    || (a === 192 && b === 0 && c === 2) // 192.0.2.0/24 TEST-NET-1
    || (a === 192 && b === 88 && c === 99) // 192.88.99.0/24 6to4 relay anycast
    || (a === 198 && (b === 18 || b === 19)) // 198.18.0.0/15 benchmarking
    || (a === 198 && b === 51 && c === 100) // 198.51.100.0/24 TEST-NET-2
    || (a === 203 && b === 0 && c === 113) // 203.0.113.0/24 TEST-NET-3
    || a >= 224; // multicast (224/4), reserved (240/4), broadcast
}

function groupsToIpv4(hi: number, lo: number): number[] {
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

/**
 * Extract an embedded IPv4 address from IPv4-mapped, IPv4-translated, IPv4-compatible,
 * NAT64 (64:ff9b::/96) and 6to4 (2002::/16) IPv6 forms.
 */
function extractEmbeddedIpv4(groups: number[]): number[] | null {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  // IPv4-mapped ::ffff:0:0/96 (including compressed/hex forms such as ::ffff:7f00:1)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return groupsToIpv4(g6, g7);
  }
  // IPv4-translated ::ffff:0:0:0/96
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return groupsToIpv4(g6, g7);
  }
  // IPv4-compatible ::/96 (deprecated, e.g. ::127.0.0.1)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && (g6 !== 0 || g7 !== 0)) {
    return groupsToIpv4(g6, g7);
  }
  // NAT64 well-known prefix 64:ff9b::/96
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return groupsToIpv4(g6, g7);
  }
  // 6to4 2002::/16 embeds IPv4 in groups 1-2
  if (g0 === 0x2002) {
    return groupsToIpv4(g1, g2);
  }
  return null;
}

function isMetadataIpv6(groups: number[]): boolean {
  return METADATA_IPV6_GROUPS.some((meta) => meta.every((segment, index) => groups[index] === segment));
}

function isPrivateIpv6(groups: number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 0) {
    return true; // :: unspecified
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
    return true; // ::1 loopback
  }
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true; // 64:ff9b:1::/48 local-use NAT64
  if (g0 === 0x2001 && (g1 & 0xfe00) === 0) return true; // 2001::/23 IETF special (Teredo etc.)
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32 documentation
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // 100::/64 discard-only
  if (g0 === 0x3fff && (g1 & 0xf000) === 0xf000) return true; // 3fff::/20 documentation
  return false;
}

/**
 * Classify an IPv4/IPv6 literal (with optional brackets or zone id) as cloud metadata
 * and/or non-public (loopback, private, link-local, site-local, multicast, reserved).
 *
 * IPv4-mapped / translated / compatible / NAT64 / 6to4 IPv6 forms are unwrapped so that
 * `::ffff:7f00:1`, `::ffff:127.0.0.1`, `::ffff:c0a8:101`, etc. inherit IPv4 policy.
 */
export function classifyIpAddress(rawIp: string): IpClassification {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] || '';
  if (!ip) return { metadata: false, privateOrLoopback: false };

  const version = isIP(ip);
  if (version === 4) {
    const octets = parseIpv4Octets(ip);
    if (!octets) return { metadata: false, privateOrLoopback: false };
    const metadata = METADATA_IPV4.has(octets.join('.'));
    return { metadata, privateOrLoopback: metadata || isPrivateIpv4(octets) };
  }

  if (version === 6) {
    const groups = parseIpv6Groups(ip);
    // Fail closed if an address is recognized as IPv6 but cannot be parsed.
    if (!groups) return { metadata: false, privateOrLoopback: true };
    const metadata = isMetadataIpv6(groups);
    const embedded = extractEmbeddedIpv4(groups);
    if (embedded) {
      const embeddedStr = embedded.join('.');
      const embeddedMetadata = METADATA_IPV4.has(embeddedStr);
      return {
        metadata: metadata || embeddedMetadata,
        privateOrLoopback: metadata || embeddedMetadata || isPrivateIpv4(embedded)
      };
    }
    return { metadata, privateOrLoopback: metadata || isPrivateIpv6(groups) };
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

  const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const host = rawHost.replace(/\.+$/, '');
  if (BLOCKED_METADATA_HOSTS.has(rawHost) || BLOCKED_METADATA_HOSTS.has(host)) {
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
  let records: Array<{ address: string }>;
  try {
    records = await lookup(host, { all: true });
  } catch {
    if (!allowPrivate && requireDnsResolution) {
      throw new HttpStatusError(400, `无法解析 AI 上游域名: ${host}`);
    }
    return parsed;
  }
  if (!Array.isArray(records)) return parsed;
  for (const rec of records) {
    const info = classifyIpAddress(rec.address);
    if (info.metadata) {
      throw new HttpStatusError(400, `AI 上游域名解析到云元数据地址 (${host})，已拦截`);
    }
    if (!allowPrivate && info.privateOrLoopback) {
      throw new HttpStatusError(400, `自定义 AI 上游域名解析到受限内网或元数据地址 (${host})，已拦截`);
    }
  }
  return parsed;
}

function normalizeNodeHeaders(raw: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

function createAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  return new DOMException('AI 请求已中止', 'AbortError');
}

function createSafeLookup(allowPrivate: boolean) {
  return (
    hostname: string,
    options: LookupOptions,
    callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void
  ): void => {
    const wantAll = Boolean(options && typeof options === 'object' && options.all);
    dnsLookupCallback(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) {
        callback(err, wantAll ? [] : '');
        return;
      }
      const list = Array.isArray(addresses) ? addresses : [];
      if (list.length === 0) {
        callback(new HttpStatusError(400, `无法解析 AI 上游域名: ${hostname}`), wantAll ? [] : '');
        return;
      }
      for (const rec of list) {
        const info = classifyIpAddress(rec.address);
        if (info.metadata) {
          callback(new HttpStatusError(400, `AI 上游域名解析到云元数据地址 (${hostname})，已拦截`), wantAll ? [] : '');
          return;
        }
        if (!allowPrivate && info.privateOrLoopback) {
          callback(new HttpStatusError(400, `自定义 AI 上游域名解析到受限内网或元数据地址 (${hostname})，已拦截`), wantAll ? [] : '');
          return;
        }
      }
      if (wantAll) {
        callback(null, list);
      } else {
        callback(null, list[0]!.address, list[0]!.family);
      }
    });
  };
}

function readNodeResponseTextWithLimit(
  res: http.IncomingMessage,
  maxBytes: number,
  signal?: AbortSignal,
  cleanup?: () => void
): Promise<string> {
  const declaredLength = Number(res.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    res.destroy();
    cleanup?.();
    const mb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    return Promise.reject(new Error(`AI 上游响应体超过大小上限（上限约 ${mb}MB）`));
  }
  return new Promise<string>((resolve, reject) => {
    const decoder = new TextDecoder('utf-8');
    let totalBytes = 0;
    let text = '';
    let settled = false;

    const finish = (err?: unknown, value?: string) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      cleanup?.();
      if (err !== undefined) {
        res.destroy();
        reject(err);
      } else {
        resolve(value ?? '');
      }
    };

    const onAbort = () => finish(createAbortError(signal));
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    res.on('data', (chunk: Buffer) => {
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        const mb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
        finish(new Error(`AI 上游响应体超过大小上限（上限约 ${mb}MB）`));
        return;
      }
      text += decoder.decode(chunk, { stream: true });
    });
    res.on('end', () => finish(undefined, text + decoder.decode()));
    res.on('error', (err) => finish(err));
    res.on('aborted', () => finish(createAbortError(signal)));
  });
}

/**
 * Create a zero-dependency Node `http`/`https` `HttpTransport` that validates every resolved IP
 * against cloud metadata (and optionally private/loopback ranges) inside the socket `lookup`
 * callback immediately before TCP connect, rejects all redirects, and enforces `AbortSignal`,
 * timeouts, streaming cancellation, and response byte limits.
 *
 * @param transportOptions Transport policy options (`allowPrivate` defaults to `true` for shared server pool).
 * @returns An `HttpTransport` implementation for server-side AI upstream calls.
 */
export function createSafeNodeAiTransport(transportOptions: { allowPrivate?: boolean } = {}): HttpTransport {
  const allowPrivate = transportOptions.allowPrivate ?? true;
  const safeLookup = createSafeLookup(allowPrivate);

  const openRequest = (
    options: HttpRequestOptions,
    defaultMethod: 'GET' | 'POST'
  ): Promise<{ res: http.IncomingMessage; combinedSignal?: AbortSignal; cleanup: () => void }> => {
    let parsed: URL;
    try {
      parsed = new URL(options.url);
    } catch {
      return Promise.reject(new HttpStatusError(400, `AI 服务 Base URL 格式无效: ${options.url}`));
    }
    if (parsed.username || parsed.password) {
      return Promise.reject(new HttpStatusError(400, 'AI 服务 Base URL 不允许包含用户名或密码'));
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return Promise.reject(new HttpStatusError(400, `不支持的 AI 上游协议: ${parsed.protocol}`));
    }
    if (!allowPrivate && parsed.protocol !== 'https:') {
      return Promise.reject(new HttpStatusError(400, '公网云端模式仅允许 HTTPS 协议的自定义 AI 上游地址'));
    }

    const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const host = rawHost.replace(/\.+$/, '');
    if (BLOCKED_METADATA_HOSTS.has(rawHost) || BLOCKED_METADATA_HOSTS.has(host)) {
      return Promise.reject(new HttpStatusError(400, '出于安全限制，禁止访问云元数据服务地址'));
    }
    if (isIP(host)) {
      const info = classifyIpAddress(host);
      if (info.metadata) {
        return Promise.reject(new HttpStatusError(400, '出于安全限制，禁止访问云元数据 IP 地址'));
      }
      if (!allowPrivate && info.privateOrLoopback) {
        return Promise.reject(new HttpStatusError(400, '公网云端模式禁止普通用户将 AI 上游指向内网或本机回环地址'));
      }
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onExternalAbort = () => {
      if (!controller.signal.aborted) {
        controller.abort(createAbortError(options.signal));
      }
    };
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      options.signal?.removeEventListener('abort', onExternalAbort);
    };

    if (options.signal?.aborted) {
      return Promise.reject(createAbortError(options.signal));
    }
    options.signal?.addEventListener('abort', onExternalAbort, { once: true });
    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!controller.signal.aborted) {
          controller.abort(new DOMException('AI 请求超时', 'TimeoutError'));
        }
      }, options.timeoutMs);
    }

    const mod = parsed.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers['content-length'] = String(Buffer.byteLength(options.body));
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const req = mod.request(
        parsed,
        {
          method: options.method ?? defaultMethod,
          headers,
          lookup: safeLookup,
          signal: controller.signal
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            res.resume();
            res.destroy();
            fail(new HttpStatusError(400, '出于安全限制，禁止跟随 AI 上游重定向'));
            return;
          }
          if (settled) {
            res.destroy();
            return;
          }
          settled = true;
          resolve({ res, combinedSignal: controller.signal, cleanup });
        }
      );
      req.on('error', (err) => {
        if (controller.signal.aborted) {
          fail(createAbortError(controller.signal));
          return;
        }
        fail(err);
      });
      if (options.body !== undefined) {
        req.write(options.body);
      }
      req.end();
    });
  };

  const resolveMaxBytes = (maxBytes?: number): number =>
    typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.floor(maxBytes)
      : DEFAULT_AI_RESPONSE_MAX_BYTES;

  return {
    async request(options: HttpRequestOptions): Promise<HttpResponse> {
      const { res, combinedSignal, cleanup } = await openRequest(options, 'GET');
      const status = res.statusCode ?? 0;
      const headers = normalizeNodeHeaders(res.headers);
      const maxBytes = resolveMaxBytes(options.maxBytes);
      let cachedText: string | null = null;
      const readText = async (): Promise<string> => {
        if (cachedText === null) {
          cachedText = await readNodeResponseTextWithLimit(res, maxBytes, combinedSignal, cleanup);
        }
        return cachedText;
      };
      return {
        status,
        ok: status >= 200 && status < 300,
        headers,
        text: readText,
        async json<T = unknown>(): Promise<T> {
          return JSON.parse(await readText()) as T;
        }
      };
    },

    async stream(options: HttpRequestOptions): Promise<HttpStreamResponse> {
      const { res, combinedSignal, cleanup } = await openRequest(options, 'POST');
      const status = res.statusCode ?? 0;
      const headers = normalizeNodeHeaders(res.headers);
      const maxBytes = resolveMaxBytes(options.maxBytes);
      return {
        status,
        ok: status >= 200 && status < 300,
        headers,
        text: () => readNodeResponseTextWithLimit(res, maxBytes, combinedSignal, cleanup),
        async *stream(): AsyncIterable<string> {
          const decoder = new TextDecoder('utf-8');
          const onAbort = () => {
            res.destroy(createAbortError(combinedSignal));
          };
          combinedSignal?.addEventListener('abort', onAbort, { once: true });
          try {
            if (combinedSignal?.aborted) {
              throw createAbortError(combinedSignal);
            }
            for await (const chunk of res) {
              if (combinedSignal?.aborted) {
                throw createAbortError(combinedSignal);
              }
              const decoded = decoder.decode(chunk as Buffer, { stream: true });
              if (decoded) yield decoded;
            }
            const trailing = decoder.decode();
            if (trailing) yield trailing;
          } finally {
            combinedSignal?.removeEventListener('abort', onAbort);
            res.destroy();
            cleanup();
          }
        }
      };
    }
  };
}
