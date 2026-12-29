import {
  WebDavTargetConfigSchema,
  type WebDavTargetConfig
} from '@yijing/contracts';
import { bytesToBase64, utf8ToBytes } from '../crypto/e2ee.js';
import {
  CloudPreconditionError,
  type CloudBlobStore,
  type CloudGetResult,
  type CloudObjectEntry,
  type CloudPutOptions,
  type CloudPutResult
} from './cloud-types.js';

export interface WebDavSyncTransportOptions {
  config: WebDavTargetConfig;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:getetag/>
    <d:getcontentlength/>
    <d:getlastmodified/>
  </d:prop>
</d:propfind>`;

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function normalizePath(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  for (const segment of normalized.split('/')) {
    if (segment === '.' || segment === '..') {
      throw new Error(`非法 WebDAV 路径（禁止相对跳转段）: ${path}`);
    }
    if (segment.includes('\0')) {
      throw new Error(`非法 WebDAV 路径（禁止控制字符）: ${path}`);
    }
  }
  return normalized;
}

/**
 * WebDAV personal cloud transport supporting `GET`, `PUT`, `MKCOL`, `PROPFIND`, `DELETE`, and `If-Match` ETag CAS.
 */
export class WebDavSyncTransport implements CloudBlobStore {
  readonly targetKey: string;
  private readonly endpointUrl: string;
  private readonly basePath: string;
  private readonly authHeader: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly timeoutMs: number;

  constructor(options: WebDavSyncTransportOptions) {
    const parsed = WebDavTargetConfigSchema.parse(options.config);
    if (!parsed.password) {
      throw new Error('WebDAV 同步需要提供密码或应用专用口令');
    }
    this.endpointUrl = parsed.endpointUrl.replace(/\/+$/, '');
    const cleanBase = normalizePath(parsed.basePath || 'yijing-sync');
    this.basePath = cleanBase ? `/${cleanBase}` : '/yijing-sync';
    this.targetKey = `webdav|${this.endpointUrl}|${this.basePath}`;
    this.authHeader = `Basic ${bytesToBase64(utf8ToBytes(`${parsed.username}:${parsed.password}`))}`;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 30000;
  }

  private resolveUrl(relativePath: string, trailingSlash = false): string {
    const cleanRel = normalizePath(relativePath);
    const fullPath = cleanRel ? `${this.basePath}/${cleanRel}` : this.basePath;
    const encoded = fullPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `${this.endpointUrl}${encoded}${trailingSlash ? '/' : ''}`;
  }

  private async request(
    method: string,
    url: string,
    headers: Record<string, string> = {},
    body?: string | Uint8Array<ArrayBuffer>
  ): Promise<Response> {
    return this.fetchImpl(url, {
      method,
      headers: {
        Authorization: this.authHeader,
        ...headers
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs)
    });
  }

  /**
   * Ensure `/yijing-sync`, `/yijing-sync/snapshots`, and `/yijing-sync/deltas` collections exist via `MKCOL`.
   */
  async ensureLayout(): Promise<void> {
    const baseSegments = normalizePath(this.basePath).split('/').filter(Boolean);
    const dirsToEnsure: string[] = [];
    for (let i = 0; i < baseSegments.length; i += 1) {
      dirsToEnsure.push(`/${baseSegments.slice(0, i + 1).join('/')}`);
    }
    dirsToEnsure.push(`${this.basePath}/snapshots`, `${this.basePath}/deltas`);

    for (const dir of dirsToEnsure) {
      const encoded = dir.split('/').map((s) => encodeURIComponent(s)).join('/');
      const res = await this.request('MKCOL', `${this.endpointUrl}${encoded}/`);
      if (!res.ok && res.status !== 405 && res.status !== 301 && res.status !== 409) {
        throw new Error(`WebDAV MKCOL ${dir} 失败 (HTTP ${res.status})`);
      }
    }
  }

  async getObject(relativePath: string): Promise<CloudGetResult | null> {
    const res = await this.request('GET', this.resolveUrl(relativePath));
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`WebDAV GET ${relativePath} 失败 (HTTP ${res.status})`);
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
      'Content-Type': options.contentType ?? 'application/octet-stream'
    };
    if (options.ifMatch) headers['If-Match'] = options.ifMatch;
    if (options.ifNoneMatch) headers['If-None-Match'] = options.ifNoneMatch;

    const payload = typeof body === 'string' ? body : new Uint8Array(body);
    const res = await this.request('PUT', this.resolveUrl(relativePath), headers, payload);
    if (res.status === 412) {
      throw new CloudPreconditionError(`WebDAV PUT ${relativePath} 触发 ETag 乐观锁冲突 (HTTP 412)`);
    }
    if (!res.ok) {
      throw new Error(`WebDAV PUT ${relativePath} 失败 (HTTP ${res.status})`);
    }
    return { etag: res.headers.get('etag') };
  }

  async deleteObject(relativePath: string): Promise<void> {
    const res = await this.request('DELETE', this.resolveUrl(relativePath));
    if (res.status === 404) return;
    if (!res.ok) {
      throw new Error(`WebDAV DELETE ${relativePath} 失败 (HTTP ${res.status})`);
    }
  }

  async listObjects(prefix: string): Promise<CloudObjectEntry[]> {
    const cleanPrefix = normalizePath(prefix);
    const url = this.resolveUrl(cleanPrefix, true);
    const res = await this.request(
      'PROPFIND',
      url,
      { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      PROPFIND_BODY
    );
    if (res.status === 404) return [];
    if (!res.ok && res.status !== 207) {
      throw new Error(`WebDAV PROPFIND ${cleanPrefix} 失败 (HTTP ${res.status})`);
    }

    const xml = await res.text();
    const endpointPathname = new URL(this.endpointUrl).pathname.replace(/\/+$/, '');
    const fullBasePrefix = `${endpointPathname}${this.basePath}/`;
    const entries: CloudObjectEntry[] = [];

    const responseRe = /<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi;
    let match: RegExpExecArray | null;
    while ((match = responseRe.exec(xml)) !== null) {
      const block = match[1]!;
      const hrefMatch = /<(?:[\w-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?href>/i.exec(block);
      if (!hrefMatch) continue;
      let href = decodeXmlEntities(hrefMatch[1]!.trim());
      if (href.startsWith('http://') || href.startsWith('https://')) {
        href = new URL(href).pathname;
      }
      const decodedHref = decodeURIComponent(href);
      if (decodedHref.endsWith('/')) continue;

      const idx = decodedHref.indexOf(fullBasePrefix);
      const relPath = idx >= 0
        ? normalizePath(decodedHref.slice(idx + fullBasePrefix.length))
        : normalizePath(decodedHref.replace(new RegExp(`^.*${this.basePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), ''));
      if (!relPath || relPath === cleanPrefix) continue;
      if (cleanPrefix && !relPath.startsWith(`${cleanPrefix}/`) && relPath !== cleanPrefix) continue;

      const etagMatch = /<(?:[\w-]+:)?getetag\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?getetag>/i.exec(block);
      const sizeMatch = /<(?:[\w-]+:)?getcontentlength\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?getcontentlength>/i.exec(block);
      const modMatch = /<(?:[\w-]+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?getlastmodified>/i.exec(block);

      entries.push({
        path: relPath,
        ...(etagMatch ? { etag: decodeXmlEntities(etagMatch[1]!.trim()) } : {}),
        ...(sizeMatch && Number.isFinite(Number(sizeMatch[1])) ? { sizeBytes: Number(sizeMatch[1]) } : {}),
        ...(modMatch ? { lastModified: decodeXmlEntities(modMatch[1]!.trim()) } : {})
      });
    }

    return entries;
  }
}
