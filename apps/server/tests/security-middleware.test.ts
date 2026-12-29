import { afterEach, describe, expect, it } from 'vitest';
import { serve } from '@hono/node-server';
import { createServerApp, type ServerAppInstance } from '../src/app.js';

const apps: ServerAppInstance[] = [];

function spawnApp(opts: Parameters<typeof createServerApp>[0] = {}): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'test-master-key-1234567890abcdef',
    adminUsername: 'rootadmin',
    adminPassword: 'test-admin-password-123456',
    rateLimit: false,
    ...opts
  });
  apps.push(inst);
  return inst;
}

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe('Security middleware: CORS, Vary, preflight, headers', () => {
  it('allows loopback dev origins without credentials and reflects Origin with Vary', async () => {
    const { app } = spawnApp();
    const res = await app.request('http://api.example.test/api/v1/system/info', {
      headers: { Origin: 'http://localhost:5173', Host: 'api.example.test' }
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
    expect(res.headers.get('vary')).toContain('Origin');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');

    const ipLoopback = await app.request('http://api.example.test/api/v1/system/info', {
      headers: { Origin: 'http://127.0.0.1:5173', Host: 'api.example.test' }
    });
    expect(ipLoopback.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173');
    expect(ipLoopback.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('does not attach Allow-Credentials for wildcard or disallowed origins', async () => {
    const { app } = spawnApp({ corsOrigins: ['*'] });
    const wildcard = await app.request('http://api.example.test/api/v1/system/info', {
      headers: { Origin: 'https://random-client.example', Host: 'api.example.test' }
    });
    expect(wildcard.headers.get('access-control-allow-origin')).toBe('https://random-client.example');
    expect(wildcard.headers.get('access-control-allow-credentials')).toBeNull();
    expect(wildcard.headers.get('vary')).toContain('Origin');

    const denied = await spawnApp().app.request('http://api.example.test/api/v1/system/info', {
      headers: { Origin: 'https://evil.example', Host: 'api.example.test' }
    });
    expect(denied.status).toBe(200);
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    expect(denied.headers.get('access-control-allow-credentials')).toBeNull();
    expect(denied.headers.get('vary')).toContain('Origin');
  });

  it('attaches Allow-Credentials for explicit allowlist and same-host origins (mobile HTTPS localhost)', async () => {
    const explicit = spawnApp({ corsOrigins: ['https://app.example', 'https://admin.example'] });
    const allowRes = await explicit.app.request('http://api.example.test/api/v1/system/info', {
      headers: { Origin: 'https://app.example', Host: 'api.example.test' }
    });
    expect(allowRes.headers.get('access-control-allow-origin')).toBe('https://app.example');
    expect(allowRes.headers.get('access-control-allow-credentials')).toBe('true');

    // Same-host origin comparison tolerates case/default-port differences and keeps HTTPS localhost working.
    for (const [url, host, origin] of [
      ['http://localhost:8787/api/v1/system/info', 'localhost', 'https://localhost'],
      ['http://localhost:8787/api/v1/system/info', 'localhost:443', 'https://localhost'],
      ['http://localhost:8787/api/v1/system/info', 'localhost', 'https://localhost:443'],
      ['http://localhost:8787/api/v1/system/info', 'localhost:8787', 'https://localhost:8787'],
      ['http://api.example.test/api/v1/system/info', 'API.EXAMPLE.TEST', 'https://api.example.test']
    ] as const) {
      const sameHost = await explicit.app.request(url, { headers: { Origin: origin, Host: host } });
      expect(sameHost.headers.get('access-control-allow-origin')).toBe(origin);
      expect(sameHost.headers.get('access-control-allow-credentials')).toBe('true');
    }

    const sameHostOther = await explicit.app.request('http://localhost:8787/api/v1/system/info', {
      headers: { Origin: 'https://evil.example', Host: 'localhost' }
    });
    expect(sameHostOther.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('handles OPTIONS preflight with security/CORS headers and Vary', async () => {
    const { app } = spawnApp();
    const preflight = await app.request('http://localhost:8787/api/v1/ai/configs', {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        Host: 'localhost:8787',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type'
      }
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('Authorization');
    expect(preflight.headers.get('access-control-allow-credentials')).toBeNull();
    expect(preflight.headers.get('vary')).toContain('Origin');
    expect(preflight.headers.get('x-content-type-options')).toBe('nosniff');

    const denied = await app.request('http://localhost:8787/api/v1/ai/configs', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', Host: 'localhost:8787' }
    });
    expect(denied.status).toBe(204);
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    expect(denied.headers.get('access-control-allow-credentials')).toBeNull();
    expect(denied.headers.get('vary')).toContain('Origin');
  });

  it('emits Vary: Origin even when no Origin header is present', async () => {
    const { app } = spawnApp();
    const res = await app.request('http://localhost:8787/api/v1/system/info');
    expect(res.headers.get('vary')).toContain('Origin');
  });
});

describe('Security middleware: client IP spoofing / trustProxy and rate limiting', () => {
  it('ignores X-Real-IP when trustProxy is disabled', async () => {
    const { app } = spawnApp({
      trustProxy: false,
      rateLimit: { apiMax: 2, apiWindowMs: 60000 }
    });
    const first = await app.request('/api/v1/system/info', { headers: { 'x-real-ip': '1.1.1.1' } });
    expect(first.status).toBe(200);
    const second = await app.request('/api/v1/system/info', { headers: { 'x-real-ip': '2.2.2.2' } });
    expect(second.status).toBe(200);
    const third = await app.request('/api/v1/system/info', { headers: { 'x-real-ip': '3.3.3.3' } });
    expect(third.status).toBe(429);
    expect(third.headers.get('retry-after')).toBeTruthy();
  });

  it('uses X-Forwarded-For only when trustProxy is enabled and keys per resolved IP', async () => {
    const { app } = spawnApp({
      trustProxy: true,
      rateLimit: { apiMax: 2, apiWindowMs: 60000 }
    });
    const mkReq = (xff: string) =>
      app.request('/api/v1/system/info', { headers: { 'x-forwarded-for': xff } });

    expect((await mkReq('10.0.0.1, 10.0.0.99')).status).toBe(200);
    expect((await mkReq('10.0.0.2')).status).toBe(200);
    expect((await mkReq('10.0.0.3')).status).toBe(200);
    expect((await mkReq('10.0.0.1')).status).toBe(200);
    expect((await mkReq('10.0.0.1')).status).toBe(429);
  });

  it('prefers X-Real-IP over X-Forwarded-For when trustProxy is enabled', async () => {
    const { app } = spawnApp({
      trustProxy: true,
      rateLimit: { apiMax: 1, apiWindowMs: 60000 }
    });
    const mkReq = (realIp: string, xff: string) =>
      app.request('/api/v1/system/info', { headers: { 'x-real-ip': realIp, 'x-forwarded-for': xff } });
    expect((await mkReq('1.1.1.1', '2.2.2.2')).status).toBe(200);
    expect((await mkReq('1.1.1.1', '3.3.3.3')).status).toBe(429);
    expect((await mkReq('4.4.4.4', '2.2.2.2')).status).toBe(200);
  });

  it('reads socket peer IP via @hono/node-server conninfo for distinct clients when app.request has a fake Node env', async () => {
    const inst = spawnApp({
      trustProxy: false,
      rateLimit: { apiMax: 2, apiWindowMs: 60000 }
    });
    const envFor = (address: string) => ({
      incoming: { socket: { remoteAddress: address, remotePort: 40000, remoteFamily: 'IPv4' } }
    });
    const mkReq = (address: string, spoofedRealIp: string) =>
      inst.app.request(
        '/api/v1/system/info',
        { headers: { 'x-real-ip': spoofedRealIp, 'x-forwarded-for': spoofedRealIp } },
        envFor(address) as never
      );
    expect((await mkReq('10.0.0.11', '1.1.1.1')).status).toBe(200);
    expect((await mkReq('10.0.0.11', '2.2.2.2')).status).toBe(200);
    expect((await mkReq('10.0.0.11', '3.3.3.3')).status).toBe(429);
    expect((await mkReq('10.0.0.12', '1.1.1.1')).status).toBe(200);
  });

  it('returns the real loopback socket IP on a live @hono/node-server HTTP request and ignores spoofed headers when trustProxy is off', async () => {
    const inst = spawnApp({
      trustProxy: false,
      rateLimit: { apiMax: 1, apiWindowMs: 60000 }
    });
    const server = serve({ fetch: inst.app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await new Promise<void>((resolve) => server.once('listening', () => resolve()));
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const url = `http://127.0.0.1:${port}/api/v1/system/info`;
      const first = await fetch(url, { headers: { 'x-real-ip': '8.8.8.8', 'x-forwarded-for': '8.8.8.8' } });
      expect(first.status).toBe(200);
      const second = await fetch(url, { headers: { 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '9.9.9.9' } });
      expect(second.status).toBe(429);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
