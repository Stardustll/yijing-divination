import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../src/db/database.mjs';
import { SCHEMA_VERSION } from '../src/db/schema.mjs';

process.env.YIJING_MASTER_KEY = randomUUID();

/**
 * 读取数据库的 PRAGMA user_version。
 *
 * @param {string} dbPath SQLite 文件路径
 * @returns {number} schema 版本号
 */
function readUserVersion(dbPath) {
  const raw = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return Number(raw.prepare('PRAGMA user_version').get().user_version) || 0;
  } finally {
    raw.close();
  }
}

test('schema 版本：写入当前版本、升级旧库并拒绝未来版本', (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-schema-version-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const freshPath = join(workDir, 'fresh.db');
  createDatabase(freshPath).close();
  assert.equal(readUserVersion(freshPath), SCHEMA_VERSION, '新库应写入当前 schema 版本');

  const legacyPath = join(workDir, 'legacy.db');
  createDatabase(legacyPath).close();
  const legacy = new DatabaseSync(legacyPath);
  legacy.exec('PRAGMA user_version = 0');
  legacy.close();
  createDatabase(legacyPath).close();
  assert.equal(readUserVersion(legacyPath), SCHEMA_VERSION, '旧库应自动升级到当前版本');

  const futurePath = join(workDir, 'future.db');
  createDatabase(futurePath).close();
  const future = new DatabaseSync(futurePath);
  future.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  future.close();
  assert.throws(() => createDatabase(futurePath), /schema 版本/, '高版本数据库应拒绝启动');
});
