import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { APP_VERSION } from '../src/version';

const rootPkg = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8')
) as { version: string };

describe('APP_VERSION', () => {
  it('matches the root package.json version injected at build time', () => {
    expect(APP_VERSION).toBe(rootPkg.version);
  });
});
