import { afterEach, describe, expect, it, vi } from 'vitest';

const dnsMocks = vi.hoisted(() => ({
  lookup: vi.fn<(host: string, opts: { all: true }) => Promise<Array<{ address: string }>>>()
}));

vi.mock('node:dns/promises', () => ({
  lookup: dnsMocks.lookup
}));

import { HttpStatusError, classifyIpAddress, validateAiUpstreamUrl } from '../src/security/ssrf.js';
import {
  ACCESS_PASS_COOKIE_NAME,
  DUMMY_PASSWORD_HASH,
  SESSION_COOKIE_NAME,
  buildAccessPassCookie,
  buildSessionCookie,
  extractAccessPassToken,
  extractAuthToken,
  hashPassword,
  hashToken,
  verifyPassword
} from '../src/security/auth-crypto.js';
import { createAccountLockGuard, createRateLimiter } from '../src/security/rate-limiter.js';
import {
  decryptSecret,
  encryptSecret,
  hasVaultKey,
  isEncryptedSecret,
  setRuntimeMasterKey
} from '../src/security/vault.js';

afterEach(() => {
  vi.useRealTimers();
  dnsMocks.lookup.mockReset();
  setRuntimeMasterKey(null);
});

async function expectRejected(
  url: string,
  options: { allowPrivate?: boolean; requireDnsResolution?: boolean },
  messagePart?: string
): Promise<HttpStatusError> {
  try {
    await validateAiUpstreamUrl(url, options);
  } catch (err) {
    expect(err).toBeInstanceOf(HttpStatusError);
    const statusErr = err as HttpStatusError;
    expect(statusErr.statusCode).toBe(400);
    if (messagePart) expect(statusErr.message).toContain(messagePart);
    return statusErr;
  }
  throw new Error(`Expected URL to be rejected: ${url}`);
}

describe('SSRF address classification and validateAiUpstreamUrl', () => {
  it('classifies IPv4-mapped IPv6 (hex/compressed/dotted) and reserved IPv6 as non-public', () => {
    for (const ip of [
      '::ffff:7f00:1',
      '::ffff:127.0.0.1',
      '::ffff:c0a8:101',
      '::ffff:192.168.1.1',
      '0:0:0:0:0:ffff:7f00:1',
      '::1',
      '::',
      'fe80::1',
      'febf::1',
      'fec0::1',
      'fd00::1',
      'fc00::1',
      'ff02::1',
      '[fe80::1%eth0]',
      '0.0.0.0',
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '192.168.1.1',
      '100.64.0.1',
      '169.254.1.1',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255'
    ]) {
      const info = classifyIpAddress(ip);
      expect(info.privateOrLoopback, `${ip} should be non-public`).toBe(true);
    }
  });

  it('flags cloud metadata IPv4/IPv6 and embedded metadata forms explicitly', () => {
    for (const ip of [
      '169.254.169.254',
      '169.254.170.2',
      '100.100.100.200',
      'fd00:ec2::254',
      '::ffff:a9fe:a9fe',
      '::ffff:169.254.169.254'
    ]) {
      const info = classifyIpAddress(ip);
      expect(info.metadata, `${ip} should be metadata`).toBe(true);
      expect(info.privateOrLoopback).toBe(true);
    }
  });

  it('allows public IPv4/IPv6 literals', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
      const info = classifyIpAddress(ip);
      expect(info, `${ip} should be public`).toEqual({ metadata: false, privateOrLoopback: false });
    }
  });

  it('blocks non-public addresses in cloud (allowPrivate=false) mode for every IPv6/IPv4 form', async () => {
    for (const url of [
      'https://[::ffff:7f00:1]/v1',
      'https://[::ffff:127.0.0.1]/v1',
      'https://[::ffff:c0a8:101]/v1',
      'https://[0:0:0:0:0:ffff:7f00:1]/v1',
      'https://[::1]/v1',
      'https://[fe80::1]/v1',
      'https://[fec0::1]/v1',
      'https://[fc00::1]/v1',
      'https://[ff02::1]/v1',
      'https://[64:ff9b::7f00:1]/v1',
      'https://[2002:7f00:1::]/v1',
      'https://[::127.0.0.1]/v1',
      'https://0.0.0.0/v1',
      'https://127.0.0.1/v1',
      'https://10.1.2.3/v1',
      'https://172.16.0.1/v1',
      'https://192.168.1.1/v1',
      'https://100.64.0.1/v1',
      // WHATWG URL normalizes decimal/octal/hex/short IPv4 forms to dotted IPv4.
      'https://2130706433/v1',
      'https://0x7f000001/v1',
      'https://0177.0.0.1/v1',
      'https://127.1/v1'
    ]) {
      await expectRejected(url, { allowPrivate: false }, '公网云端模式禁止');
    }
  });

  it('rejects metadata endpoints with an explicit metadata message regardless of mode', async () => {
    for (const url of [
      'https://169.254.169.254/latest',
      'https://[::ffff:a9fe:a9fe]/latest',
      'https://[fd00:ec2::254]/latest',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://metadata.google.internal./computeMetadata/v1/',
      'https://0xa9fea9fe/latest',
      'http://169.254.169.254/latest',
      'http://metadata.google.internal/computeMetadata/v1/'
    ]) {
      await expectRejected(url, { allowPrivate: true }, '云元数据');
    }
    for (const url of [
      'https://169.254.169.254/latest',
      'https://[::ffff:a9fe:a9fe]/latest',
      'https://[fd00:ec2::254]/latest',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://metadata.google.internal./computeMetadata/v1/'
    ]) {
      await expectRejected(url, { allowPrivate: false }, '云元数据');
    }
    // In cloud mode plain HTTP is rejected before host classification by design.
    await expectRejected('http://169.254.169.254/latest', { allowPrivate: false }, '仅允许 HTTPS');
  });

  it('blocks localhost/internal hostnames including trailing-dot variants in cloud mode', async () => {
    for (const url of [
      'https://localhost/',
      'https://localhost./',
      'https://app.localhost/',
      'https://printer.local/',
      'https://service.internal/'
    ]) {
      await expectRejected(url, { allowPrivate: false }, '内网域名');
    }
  });

  it('allows public IP URLs in cloud mode', async () => {
    for (const url of [
      'https://8.8.8.8/v1',
      'https://1.1.1.1/v1',
      'https://[2606:4700:4700::1111]/v1',
      'https://[::ffff:8.8.8.8]/v1'
    ]) {
      const parsed = await validateAiUpstreamUrl(url, { allowPrivate: false });
      expect(parsed.protocol).toBe('https:');
    }
  });

  it('blocks DNS hostnames resolving to cloud metadata IPs even when allowPrivate=true', async () => {
    dnsMocks.lookup.mockResolvedValueOnce([{ address: '169.254.169.254' }]);
    await expectRejected('http://rebind-aws.example/v1', { allowPrivate: true }, '云元数据');

    dnsMocks.lookup.mockResolvedValueOnce([{ address: '100.100.100.200' }]);
    await expectRejected('https://rebind-aliyun.example/v1', { allowPrivate: true }, '云元数据');

    dnsMocks.lookup.mockResolvedValueOnce([{ address: '10.0.0.5' }]);
    const allowed = await validateAiUpstreamUrl('http://intranet-ollama.example/v1', { allowPrivate: true });
    expect(allowed.hostname).toBe('intranet-ollama.example');

    dnsMocks.lookup.mockResolvedValueOnce([{ address: '127.0.0.1' }]);
    await expectRejected('https://rebind-loopback.example/v1', { allowPrivate: false }, '受限内网或元数据');
    dnsMocks.lookup.mockResolvedValueOnce([{ address: '10.0.0.5' }]);
    await expectRejected('https://rebind-rfc1918.example/v1', { allowPrivate: false }, '受限内网或元数据');
  });

  it('preserves local/admin allowPrivate policy while still rejecting metadata', async () => {
    dnsMocks.lookup.mockResolvedValueOnce([{ address: '127.0.0.1' }]);
    for (const url of [
      'http://127.0.0.1:11434/v1',
      'http://[::ffff:7f00:1]:11434/v1',
      'http://192.168.1.10:8080/v1',
      'http://localhost:11434/v1'
    ]) {
      const parsed = await validateAiUpstreamUrl(url, { allowPrivate: true });
      expect(parsed.protocol).toBe('http:');
    }
    await expectRejected('http://169.254.169.254/latest', { allowPrivate: true }, '云元数据');
  });

  it('rejects non-http(s) protocols and embedded credentials', async () => {
    for (const url of ['file:///etc/passwd', 'ftp://8.8.8.8/v1', 'ws://8.8.8.8/v1']) {
      await expectRejected(url, { allowPrivate: true }, '不支持的');
    }
    for (const url of ['https://user:secret@8.8.8.8/v1', 'https://user@8.8.8.8/v1']) {
      await expectRejected(url, { allowPrivate: true }, '用户名或密码');
      await expectRejected(url, { allowPrivate: false }, '用户名或密码');
    }
    await expectRejected('', { allowPrivate: false }, '缺少 Base URL');
    await expectRejected('not a url', { allowPrivate: false }, '格式无效');
  });
});

describe('auth-crypto hardening checks', () => {
  it('hashes with scrypt$<16-byte salt hex>$<64-byte derived hex> and verifies in constant time path', async () => {
    const hash = await hashPassword('CorrectHorseBatteryStaple');
    const parts = hash.split('$');
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe('scrypt');
    expect(parts[1]).toMatch(/^[0-9a-f]{32}$/);
    expect(parts[2]).toMatch(/^[0-9a-f]{128}$/);
    expect(await verifyPassword('CorrectHorseBatteryStaple', hash)).toBe(true);
    expect(await verifyPassword('WrongPassword', hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
    expect(await verifyPassword('anything', DUMMY_PASSWORD_HASH)).toBe(false);
    expect(await hashPassword('CorrectHorseBatteryStaple')).not.toBe(hash);
  });

  it('rejects malformed stored hashes without throwing', async () => {
    const valid = await hashPassword('Password123');
    const [, salt, derived] = valid.split('$');
    for (const bad of [
      null,
      undefined,
      '',
      'plain-text',
      `bcrypt$${salt}$${derived}`,
      `scrypt$${salt}`,
      `scrypt$${salt}$zzzz`,
      `scrypt$${salt}$${derived}0`,
      'scrypt$$'
    ]) {
      expect(await verifyPassword('Password123', bad as string | null | undefined)).toBe(false);
    }
  });

  it('keeps cookie names/flags intact and toggles Secure only when requested', () => {
    expect(SESSION_COOKIE_NAME).toBe('yijing_session');
    expect(ACCESS_PASS_COOKIE_NAME).toBe('yijing_access_pass');
    const session = buildSessionCookie('abc123', 3600);
    expect(session).toContain('yijing_session=abc123;');
    expect(session).toContain('HttpOnly');
    expect(session).toContain('Path=/');
    expect(session).toContain('SameSite=Lax');
    expect(session).toContain('Max-Age=3600');
    expect(session).not.toContain('Secure');
    expect(buildSessionCookie('abc123', 3600, { secure: true })).toContain('; Secure');
    expect(buildSessionCookie('', 3600, { secure: true })).toBe(
      'yijing_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Secure'
    );
    const pass = buildAccessPassCookie('deadbeef', 0);
    expect(pass).toBe('yijing_access_pass=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
  });

  it('extracts only well-formed session/access-pass tokens', () => {
    const token = 'a'.repeat(64);
    expect(extractAuthToken(`Bearer ${token}`)).toBe(token);
    expect(extractAuthToken(null, `yijing_session=${token}; other=1`)).toBe(token);
    expect(extractAuthToken(null, `yijing_session=${'a'.repeat(63)}`)).toBeNull();
    expect(extractAuthToken('Bearer ', `yijing_session=${'a'.repeat(63)}`)).toBeNull();
    expect(extractAccessPassToken('B'.repeat(64))).toBe('b'.repeat(64));
    expect(extractAccessPassToken(null, `yijing_access_pass=${'AB'.repeat(32)}`)).toBe('ab'.repeat(32));
    expect(extractAccessPassToken('short')).toBeNull();
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).not.toBe(hashToken(`${token}0`));
  });
});

describe('rate-limiter and account lock guard', () => {
  it('enforces a sliding window independently per key and supports clear', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const limiter = createRateLimiter({ windowMs: 1000, maxRequests: 2 });
    expect(limiter.check('api:1.1.1.1')).toMatchObject({ allowed: true, remaining: 1 });
    expect(limiter.check('api:1.1.1.1')).toMatchObject({ allowed: true, remaining: 0 });
    const blocked = limiter.check('api:1.1.1.1');
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSec).toBe(1);
    expect(limiter.check('api:2.2.2.2')).toMatchObject({ allowed: true, remaining: 1 });

    vi.advanceTimersByTime(1001);
    expect(limiter.check('api:1.1.1.1')).toMatchObject({ allowed: true });
    expect(limiter.check('auth:1.1.1.1')).toMatchObject({ allowed: true });
    limiter.clear();
    expect(limiter.check('api:1.1.1.1')).toMatchObject({ allowed: true, remaining: 1 });
  });

  it('scopes account lockouts per account@IP and expires them', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const guard = createAccountLockGuard({ maxFailures: 3, windowMs: 60000 });
    guard.recordFailure(['Alice', 'alice@example.com'], '1.1.1.1');
    guard.recordFailure(['Alice', 'alice@example.com'], '1.1.1.1');
    expect(guard.check(['Alice'], '1.1.1.1').locked).toBe(false);
    guard.recordFailure(['Alice', 'alice@example.com'], '1.1.1.1');
    expect(guard.check(['alice'], '1.1.1.1').locked).toBe(true);
    // Different IP or different account must not be locked.
    expect(guard.check(['Alice'], '2.2.2.2').locked).toBe(false);
    expect(guard.check(['bob'], '1.1.1.1').locked).toBe(false);

    guard.clear(['Alice'], '1.1.1.1');
    expect(guard.check(['Alice'], '1.1.1.1').locked).toBe(false);

    for (let i = 0; i < 3; i += 1) guard.recordFailure(['bob'], '1.1.1.1');
    expect(guard.check(['bob'], '1.1.1.1').locked).toBe(true);
    vi.advanceTimersByTime(60001);
    expect(guard.check(['bob'], '1.1.1.1').locked).toBe(false);

    const disabled = createAccountLockGuard({ disabled: true, maxFailures: 1 });
    disabled.recordFailure(['carol'], '1.1.1.1');
    expect(disabled.check(['carol'], '1.1.1.1').locked).toBe(false);
  });
});

describe('vault AES-256-GCM envelope', () => {
  it('roundtrips secrets with enc:v1:<iv>:<tag>:<cipher> format and random IVs', () => {
    const key = 'unit-test-master-key';
    const enc1 = encryptSecret('sk-secret-中文-123', key);
    const enc2 = encryptSecret('sk-secret-中文-123', key);
    expect(isEncryptedSecret(enc1)).toBe(true);
    expect(enc1).not.toBe(enc2);
    const parts = enc1.split(':');
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe('enc');
    expect(parts[1]).toBe('v1');
    expect(parts[2]).toMatch(/^[0-9a-f]{24}$/);
    expect(parts[3]).toMatch(/^[0-9a-f]{32}$/);
    expect(parts[4]).toMatch(/^[0-9a-f]+$/);
    expect(decryptSecret(enc1, key)).toBe('sk-secret-中文-123');
    expect(decryptSecret(enc2, key)).toBe('sk-secret-中文-123');
  });

  it('passes through empty/already-encrypted/plaintext values and fails on wrong key or tampering', () => {
    const key = 'unit-test-master-key';
    expect(encryptSecret('', key)).toBe('');
    expect(encryptSecret('enc:v1:aa:bb:cc', key)).toBe('enc:v1:aa:bb:cc');
    expect(decryptSecret('legacy-plain', key)).toBe('legacy-plain');
    const enc = encryptSecret('top-secret', key);
    const parts = enc.split(':');
    const tamperedTag = `${parts[3]![0] === '0' ? '1' : '0'}${parts[3]!.slice(1)}`;
    const tampered = [parts[0], parts[1], parts[2], tamperedTag, parts[4]].join(':');
    expect(() => decryptSecret(tampered, key)).toThrow();
    expect(() => decryptSecret(enc, 'another-master-key')).toThrow();
    expect(() => decryptSecret('enc:v1:zz:zz:zz', key)).toThrow();
    expect(() => decryptSecret('enc:v1:aa:bb', key)).toThrow();
    // Strict envelope validation: iv must be 12 bytes, tag 16 bytes, ciphertext even hex.
    expect(() => decryptSecret(`enc:v1:${'00'.repeat(11)}:${'00'.repeat(16)}:00`, key)).toThrow();
    expect(() => decryptSecret(`enc:v1:${'00'.repeat(12)}:${'00'.repeat(15)}:00`, key)).toThrow();
    expect(() => decryptSecret(`enc:v1:${'00'.repeat(12)}:${'00'.repeat(16)}:0`, key)).toThrow();
  });

  it('respects runtime/env key resolution and stays functional beyond the 16-key cache boundary', () => {
    const savedEnv = process.env.YIJING_MASTER_KEY;
    try {
      delete process.env.YIJING_MASTER_KEY;
      setRuntimeMasterKey(null);
      expect(hasVaultKey()).toBe(false);
      expect(() => encryptSecret('plaintext')).toThrow('主密钥');
      expect(encryptSecret('')).toBe('');
      expect(decryptSecret('plaintext')).toBe('plaintext');
      expect(() => decryptSecret('enc:v1:000000000000000000000000:00000000000000000000000000000000:00')).toThrow();

      setRuntimeMasterKey('runtime-key');
      expect(hasVaultKey()).toBe(true);
      expect(hasVaultKey('')).toBe(true);
      const runtimeEnc = encryptSecret('runtime-secret');
      expect(decryptSecret(runtimeEnc)).toBe('runtime-secret');

      setRuntimeMasterKey(null);
      for (let i = 0; i < 20; i += 1) {
        const key = `key-${i}`;
        const cipher = encryptSecret(`secret-${i}`, key);
        expect(decryptSecret(cipher, key)).toBe(`secret-${i}`);
      }
      // Key 0 was evicted from the derived-key cache but still decrypts via re-derivation.
      const first = encryptSecret('secret-0', 'key-0');
      expect(decryptSecret(first, 'key-0')).toBe('secret-0');
    } finally {
      if (savedEnv === undefined) delete process.env.YIJING_MASTER_KEY;
      else process.env.YIJING_MASTER_KEY = savedEnv;
      setRuntimeMasterKey(null);
    }
  });
});
