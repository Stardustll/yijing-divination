// @vitest-environment node
import { existsSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';

const webRoot = fileURLToPath(new URL('..', import.meta.url));
const uiStylesDir = fileURLToPath(new URL('../../../packages/ui/dist/styles', import.meta.url));

describe('web dev stylesheet pipeline', () => {
  let server: ViteDevServer | undefined;
  let backupDir: string | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
    if (backupDir && existsSync(backupDir) && !existsSync(uiStylesDir)) {
      renameSync(backupDir, uiStylesDir);
    }
    backupDir = undefined;
  });

  it('compiles styles.css from source exports even when dist/styles is absent', async () => {
    if (existsSync(uiStylesDir)) {
      backupDir = `${uiStylesDir}.test-backup-${process.pid}-${Date.now()}`;
      renameSync(uiStylesDir, backupDir);
    }

    server = await createServer({
      root: webRoot,
      configFile: false,
      logLevel: 'silent',
      plugins: [tailwindcss()],
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null
      }
    });

    const result = await server.transformRequest('/src/styles.css');

    expect(result).not.toBeNull();
    expect(result?.code).toContain('--surface-canvas: #F4EFE6');
    expect(result?.code).toContain('.yijing-range');
  });
});
