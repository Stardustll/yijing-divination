import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createDatabaseClient, getDefaultDbPath, resolveDefaultDbPath } from '../src/db/client.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('getDefaultDbPath / resolveDefaultDbPath', () => {
  it('resolves to <workspace root>/data/yijing.db from source paths regardless of cwd', () => {
    const expected = join(repoRoot, 'data', 'yijing.db');
    const sourceModuleUrl = pathToFileURL(join(repoRoot, 'apps', 'server', 'src', 'db', 'client.ts')).href;
    const otherCwd = makeTempDir('yijing-cwd-');

    expect(resolveDefaultDbPath({ moduleUrl: sourceModuleUrl, cwd: repoRoot, envPath: null })).toBe(expected);
    expect(resolveDefaultDbPath({ moduleUrl: sourceModuleUrl, cwd: join(repoRoot, 'apps', 'server'), envPath: null })).toBe(expected);
    expect(resolveDefaultDbPath({ moduleUrl: sourceModuleUrl, cwd: otherCwd, envPath: null })).toBe(expected);
  });

  it('resolves to the same workspace data path from tsup dist entry and split chunks', () => {
    const expected = join(repoRoot, 'data', 'yijing.db');
    const otherCwd = makeTempDir('yijing-dist-cwd-');
    for (const file of ['main.js', 'index.js', 'chunk-ABC123.js']) {
      const distModuleUrl = pathToFileURL(join(repoRoot, 'apps', 'server', 'dist', file)).href;
      expect(resolveDefaultDbPath({ moduleUrl: distModuleUrl, cwd: repoRoot, envPath: null })).toBe(expected);
      expect(resolveDefaultDbPath({ moduleUrl: distModuleUrl, cwd: join(repoRoot, 'apps', 'server'), envPath: null })).toBe(expected);
      expect(resolveDefaultDbPath({ moduleUrl: distModuleUrl, cwd: otherCwd, envPath: null })).toBe(expected);
    }
  });

  it('handles deployed layout (/app/dist/main.js) via package root and honors YIJING_DB_PATH', () => {
    const root = makeTempDir('yijing-deploy-');
    const appRoot = join(root, 'app');
    mkdirSync(join(appRoot, 'dist'), { recursive: true });
    writeFileSync(join(appRoot, 'package.json'), JSON.stringify({ name: '@yijing/server' }));
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    const distModuleUrl = pathToFileURL(join(appRoot, 'dist', 'main.js')).href;

    // Without pnpm-workspace.yaml, fall back to nearest package root, not the caller cwd.
    expect(resolveDefaultDbPath({ moduleUrl: distModuleUrl, cwd: elsewhere, envPath: null })).toBe(
      join(appRoot, 'data', 'yijing.db')
    );
    // Docker runtime sets YIJING_DB_PATH=/data/yijing.db (WORKDIR /app); env always wins.
    expect(resolveDefaultDbPath({ moduleUrl: distModuleUrl, cwd: appRoot, envPath: '/data/yijing.db' })).toBe('/data/yijing.db');
    expect(resolveDefaultDbPath({ moduleUrl: distModuleUrl, cwd: appRoot, envPath: '  /data/custom.db  ' })).toBe('/data/custom.db');
  });

  it('falls back to <cwd>/data/yijing.db only when neither workspace nor package markers exist', () => {
    const cwd = makeTempDir('yijing-fallback-');
    expect(resolveDefaultDbPath({ moduleUrl: 'https://example.invalid/dist/main.js', cwd, envPath: null })).toBe(
      join(cwd, 'data', 'yijing.db')
    );
  });

  it('preserves YIJING_DB_PATH semantics (relative, :memory:, whitespace fallback) and getDefaultDbPath default', () => {
    const saved = process.env.YIJING_DB_PATH;
    try {
      process.env.YIJING_DB_PATH = './relative/yijing.db';
      expect(getDefaultDbPath()).toBe('./relative/yijing.db');
      expect(resolveDefaultDbPath({ envPath: '  :memory:  ' })).toBe(':memory:');
      process.env.YIJING_DB_PATH = '   ';
      expect(getDefaultDbPath()).toBe(join(repoRoot, 'data', 'yijing.db'));
      delete process.env.YIJING_DB_PATH;
      expect(getDefaultDbPath()).toBe(join(repoRoot, 'data', 'yijing.db'));
    } finally {
      if (saved === undefined) delete process.env.YIJING_DB_PATH;
      else process.env.YIJING_DB_PATH = saved;
    }
  });

  it('keeps explicit options.dbPath and YIJING_DB_PATH behavior in createDatabaseClient', () => {
    const saved = process.env.YIJING_DB_PATH;
    try {
      const memory = createDatabaseClient({ dbPath: ':memory:', keyring: false, masterKey: 'test-default-db-path-key' });
      expect(memory.dbPath).toBe(':memory:');
      memory.close();

      const root = makeTempDir('yijing-db-client-');
      const explicitPath = join(root, 'explicit', 'custom.db');
      const explicit = createDatabaseClient({ dbPath: explicitPath, keyring: false, masterKey: 'test-default-db-path-key' });
      expect(explicit.dbPath).toBe(explicitPath);
      expect(existsSync(explicitPath)).toBe(true);
      explicit.close();

      const envPath = join(root, 'from-env', 'env.db');
      process.env.YIJING_DB_PATH = envPath;
      const fromEnv = createDatabaseClient({ keyring: false, masterKey: 'test-default-db-path-key' });
      expect(fromEnv.dbPath).toBe(envPath);
      expect(existsSync(envPath)).toBe(true);
      fromEnv.close();
    } finally {
      if (saved === undefined) delete process.env.YIJING_DB_PATH;
      else process.env.YIJING_DB_PATH = saved;
    }
  });
});
