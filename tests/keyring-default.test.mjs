import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../src/db/database.mjs';

delete process.env.YIJING_MASTER_KEY;

/**
 * 读取指定配置的原始 api_key 列。
 *
 * @param {string} dbPath SQLite 文件路径
 * @param {string} name 配置名
 * @returns {string} 数据库中的原始值
 */
function readStoredKey(dbPath, name) {
  const raw = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return String(raw.prepare('SELECT api_key FROM ai_configs WHERE owner_id = ? AND name = ?').get('local', name).api_key || '');
  } finally {
    raw.close();
  }
}

test('密钥环：本地新库默认生成并通过宿主密钥恢复，显式关闭时保持明文', (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-keyring-default-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const dbPath = join(workDir, 'default.db');
  const db = createDatabase(dbPath);
  db.forOwner('local').upsertAiConfig({
    name: 'local-key',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-local-default',
    model: 'gpt-4.1',
    isActive: true
  });
  assert.ok(readStoredKey(dbPath, 'local-key').startsWith('enc:v1:'), '本地新库默认应加密 Key');
  assert.ok(existsSync(join(workDir, '.yijing-keyring.key')), '应生成宿主密钥文件');
  db.close();

  const reopened = createDatabase(dbPath);
  assert.equal(
    reopened.forOwner('local').getActiveAiConfig({ includeSecret: true }).apiKey,
    'sk-local-default',
    '重开后应能用宿主密钥解出原 Key'
  );
  reopened.close();

  const offPath = join(workDir, 'off.db');
  const off = createDatabase(offPath, { keyring: false });
  off.forOwner('local').upsertAiConfig({
    name: 'plain-key',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-plain',
    model: 'gpt-4.1',
    isActive: true
  });
  assert.equal(readStoredKey(offPath, 'plain-key'), 'sk-plain', '显式关闭密钥环时应保持明文');
  off.close();
});
