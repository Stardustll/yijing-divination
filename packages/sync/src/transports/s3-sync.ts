import {
  S3TargetConfigSchema,
  type S3TargetConfig
} from '@yijing/contracts';
import {
  bytesToHex,
  hmacSha256,
  sha256Hex,
  utf8ToBytes
} from '../crypto/e2ee.js';
import {
  CloudPreconditionError,
  type CloudBlobStore,
  type CloudGetResult,
  type CloudObjectEntry,
  type CloudPutOptions,
  type CloudPutResult
} from './cloud-types.js';

export interface S3SignRequestParams {
  method: string;
  url: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  date?: Date;
}

export interface S3SignedRequest {
  url: string;
  headers: Record<string, string>;
  canonicalRequest: string;
  signature: string;
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8)
  };
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function assertSafePathSegments(path: string, label: string): void {
  for (const segment of path.split('/')) {
    if (segment === '.' || segment === '..') {
      throw new Error(`非法 S3 路径（禁止相对跳转段）: ${label}`);
    }
    if (segment.includes('\0')) {
      throw new Error(`非法 S3 路径（禁止控制字符）: ${label}`);
    }
  }
}

function normalizePrefix(prefix: string): string {
  const clean = prefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  assertSafePathSegments(clean, prefix);
  return clean ? `${clean}/` : '';
}

/**
 * Sign an S3-compatible HTTP request using pure Web Crypto AWS Signature Version 4 (`AWS4-HMAC-SHA256`).
 * Compatible with AWS S3, Cloudflare R2, Aliyun OSS (S3 endpoint), and MinIO.
 *
 * @param params Request method, URL, credentials, region, headers, body, and timestamp.
 * @returns Signed headers including `Authorization`, `x-amz-date`, and `x-amz-content-sha256`.
 */
export async function signS3Request(params: S3SignRequestParams): Promise<S3SignedRequest> {
  const parsedUrl = new URL(params.url);
  const { amzDate, dateStamp } = formatAmzDate(params.date ?? new Date());
  const bodyBytes = params.body === undefined
    ? new Uint8Array(0)
    : (typeof params.body === 'string' ? utf8ToBytes(params.body) : params.body);
  const payloadHash = await sha256Hex(bodyBytes);

  const canonicalHeadersMap = new Map<string, string>();
  canonicalHeadersMap.set('host', parsedUrl.host);
  canonicalHeadersMap.set('x-amz-content-sha256', payloadHash);
  canonicalHeadersMap.set('x-amz-date', amzDate);

  for (const [k, v] of Object.entries(params.headers ?? {})) {
    const lower = k.toLowerCase().trim();
    if (lower === 'authorization') continue;
    canonicalHeadersMap.set(lower, v.trim().replace(/\s+/g, ' '));
  }

  const sortedHeaderNames = [...canonicalHeadersMap.keys()].sort();
  const canonicalHeaders = sortedHeaderNames
    .map((name) => `${name}:${canonicalHeadersMap.get(name)!}\n`)
    .join('');
  const signedHeaders = sortedHeaderNames.join(';');

  const canonicalUri = parsedUrl.pathname
    .split('/')
    .map((segment) => encodeRfc3986(decodeURIComponent(segment)))
    .join('/') || '/';

  const queryPairs: Array<[string, string]> = [];
  parsedUrl.searchParams.forEach((value, key) => {
    queryPairs.push([encodeRfc3986(key), encodeRfc3986(value)]);
  });
  queryPairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const canonicalQueryString = queryPairs.map(([k, v]) => `${k}=${v}`).join('&');

  const canonicalRequest = [
    params.method.toUpperCase(),
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest)
  ].join('\n');

  const kDate = await hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, params.region);
  const kService = await hmacSha256(kRegion, 's3');
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = bytesToHex(await hmacSha256(kSigning, stringToSign));

  const authorization = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const finalHeaders: Record<string, string> = {};
  for (const name of sortedHeaderNames) {
    if (name !== 'host') finalHeaders[name] = canonicalHeadersMap.get(name)!;
  }
  finalHeaders.Authorization = authorization;

  return {
    url: parsedUrl.toString(),
    headers: finalHeaders,
    canonicalRequest,
    signature
  };
}

export interface S3SyncTransportOptions {
  config: S3TargetConfig;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  now?: () => Date;
}

/**
 * S3-compatible object storage personal cloud transport using pure Web Crypto AWS SigV4 signing.
 * Supports `GET`, `PUT`, `DELETE`, `ListObjectsV2`, and ETag CAS (`If-Match` / `If-None-Match`).
 */
export class S3SyncTransport implements CloudBlobStore {
  readonly targetKey: string;
  private readonly endpointUrl: string;
  private readonly region: string;
  private readonly bucket: string;
  private readonly prefix: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly forcePathStyle: boolean;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(options: S3SyncTransportOptions) {
    const parsed = S3TargetConfigSchema.parse(options.config);
    if (!parsed.secretAccessKey) {
      throw new Error('S3 同步需要提供 Secret Access Key');
    }
    this.endpointUrl = parsed.endpointUrl.replace(/\/+$/, '');
    this.region = parsed.region;
    this.bucket = parsed.bucket;
    this.prefix = normalizePrefix(parsed.prefix);
    this.targetKey = `s3|${this.endpointUrl}|${this.bucket}|${this.prefix}`;
    this.accessKeyId = parsed.accessKeyId;
    this.secretAccessKey = parsed.secretAccessKey;
    this.forcePathStyle = parsed.forcePathStyle;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 30000;
    this.now = options.now ?? (() => new Date());
  }

  private buildObjectUrl(objectKey?: string, query?: Record<string, string>): string {
    const base = new URL(this.endpointUrl);
    const encodedKey = objectKey
      ? objectKey
        .replace(/^\/+/, '')
        .split('/')
        .map((seg) => encodeRfc3986(seg))
        .join('/')
      : '';

    let target: URL;
    if (this.forcePathStyle) {
      const basePath = base.pathname.replace(/\/+$/, '');
      const fullPath = encodedKey
        ? `${basePath}/${encodeRfc3986(this.bucket)}/${encodedKey}`
        : `${basePath}/${encodeRfc3986(this.bucket)}`;
      target = new URL(`${base.origin}${fullPath}`);
    } else {
      const basePath = base.pathname.replace(/\/+$/, '');
      const virtualOrigin = `${base.protocol}//${this.bucket}.${base.host}`;
      target = new URL(`${virtualOrigin}${basePath}/${encodedKey}`);
    }

    if (query) {
      for (const [k, v] of Object.entries(query)) {
        target.searchParams.set(k, v);
      }
    }
    return target.toString();
  }

  private fullKey(relativePath: string): string {
    const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    assertSafePathSegments(cleanRel, relativePath);
    return `${this.prefix}${cleanRel}`;
  }

  private async sendSigned(
    method: string,
    url: string,
    headers: Record<string, string> = {},
    body?: string | Uint8Array<ArrayBuffer>
  ): Promise<Response> {
    const signed = await signS3Request({
      method,
      url,
      region: this.region,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
      headers,
      body,
      date: this.now()
    });
    return this.fetchImpl(signed.url, {
      method,
      headers: signed.headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs)
    });
  }

  async ensureLayout(): Promise<void> {}

  async getObject(relativePath: string): Promise<CloudGetResult | null> {
    const url = this.buildObjectUrl(this.fullKey(relativePath));
    const res = await this.sendSigned('GET', url);
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`S3 GET ${relativePath} 失败 (HTTP ${res.status})`);
    }
    return {
      body: await res.text(),
      etag: res.headers.get('etag')
    };
  }

  async putObject(
    relativePath: string,
    body: string | Uint8Array,
    options: CloudPutOptions = {}
  ): Promise<CloudPutResult> {
    const headers: Record<string, string> = {
      'content-type': options.contentType ?? 'application/octet-stream'
    };
    if (options.ifMatch) headers['if-match'] = options.ifMatch;
    if (options.ifNoneMatch) headers['if-none-match'] = options.ifNoneMatch;

    const payload = typeof body === 'string' ? body : new Uint8Array(body);
    const url = this.buildObjectUrl(this.fullKey(relativePath));
    const res = await this.sendSigned('PUT', url, headers, payload);
    if (res.status === 412 || res.status === 409) {
      throw new CloudPreconditionError(`S3 PUT ${relativePath} 触发 ETag 乐观锁冲突 (HTTP ${res.status})`);
    }
    if (!res.ok) {
      throw new Error(`S3 PUT ${relativePath} 失败 (HTTP ${res.status})`);
    }
    return { etag: res.headers.get('etag') };
  }

  async deleteObject(relativePath: string): Promise<void> {
    const url = this.buildObjectUrl(this.fullKey(relativePath));
    const res = await this.sendSigned('DELETE', url);
    if (res.status === 404) return;
    if (!res.ok) {
      throw new Error(`S3 DELETE ${relativePath} 失败 (HTTP ${res.status})`);
    }
  }

  async listObjects(prefix: string): Promise<CloudObjectEntry[]> {
    const cleanSubPrefix = prefix.replace(/\\/g, '/').replace(/^\/+/, '');
    assertSafePathSegments(cleanSubPrefix, prefix);
    const fullPrefix = `${this.prefix}${cleanSubPrefix}`;
    const entries: CloudObjectEntry[] = [];
    const maxPages = 500;
    const seenTokens = new Set<string>();
    let continuationToken: string | undefined;

    for (let page = 0; page < maxPages; page += 1) {
      const query: Record<string, string> = {
        'list-type': '2',
        prefix: fullPrefix
      };
      if (continuationToken) query['continuation-token'] = continuationToken;

      const url = this.buildObjectUrl(undefined, query);
      const res = await this.sendSigned('GET', url);
      if (res.status === 404) return [];
      if (!res.ok) {
        throw new Error(`S3 ListObjectsV2 (${cleanSubPrefix}) 失败 (HTTP ${res.status})`);
      }

      const xml = await res.text();
      const contentsRe = /<Contents\b[^>]*>([\s\S]*?)<\/Contents>/gi;
      let match: RegExpExecArray | null;
      while ((match = contentsRe.exec(xml)) !== null) {
        const block = match[1]!;
        const keyMatch = /<Key>([\s\S]*?)<\/Key>/i.exec(block);
        if (!keyMatch) continue;
        const rawKey = decodeXmlEntities(keyMatch[1]!.trim());
        const relPath = this.prefix && rawKey.startsWith(this.prefix)
          ? rawKey.slice(this.prefix.length)
          : rawKey;
        if (!relPath) continue;

        const etagMatch = /<ETag>([\s\S]*?)<\/ETag>/i.exec(block);
        const sizeMatch = /<Size>([\s\S]*?)<\/Size>/i.exec(block);
        const modMatch = /<LastModified>([\s\S]*?)<\/LastModified>/i.exec(block);

        entries.push({
          path: relPath,
          ...(etagMatch ? { etag: decodeXmlEntities(etagMatch[1]!.trim()) } : {}),
          ...(sizeMatch && Number.isFinite(Number(sizeMatch[1])) ? { sizeBytes: Number(sizeMatch[1]) } : {}),
          ...(modMatch ? { lastModified: decodeXmlEntities(modMatch[1]!.trim()) } : {})
        });
      }

      const truncatedMatch = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
      const tokenMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/i.exec(xml);
      if (truncatedMatch && tokenMatch) {
        const nextToken = decodeXmlEntities(tokenMatch[1]!.trim());
        if (!nextToken || seenTokens.has(nextToken)) {
          throw new Error(`S3 ListObjectsV2 (${cleanSubPrefix}) 返回重复或空分页游标`);
        }
        seenTokens.add(nextToken);
        continuationToken = nextToken;
        if (page === maxPages - 1) {
          throw new Error(`S3 ListObjectsV2 (${cleanSubPrefix}) 分页超过上限 (${maxPages})`);
        }
      } else {
        break;
      }
    }

    return entries;
  }
}
