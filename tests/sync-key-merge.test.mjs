import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../src/db/database.mjs';

process.env.YIJING_MASTER_KEY = randomUUID();

test('同步仓储：API Key 加密落库、同时间戳补齐与空值保护', (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-sync-key-'));
  const dbPath = join(workDir, 'sync.db');
  const db = createDatabase(dbPath);
  t.after(() => {
    try {
      db.close();
    } catch {
      // 已关闭时忽略
    }
    rmSync(workDir, { recursive: true, force: true });
  });

  const scoped = db.forOwner('local');
  const created = scoped.upsertAiConfig({
    name: 'key-merge',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-first-key',
    model: 'gpt-4.1',
    isActive: true
  });
  assert.ok(created.id);

  const exported = scoped.exportSyncSnapshot(null).aiConfigs.find((c) => c.name === 'key-merge');
  assert.equal(exported.apiKey, 'sk-first-key', '同步导出应带明文 Key');

  assert.equal(
    scoped.exportSyncSnapshot(exported.updatedAt).aiConfigs.some((c) => c.name === 'key-merge'),
    false,
    '增量导出不应重复包含未变化的配置'
  );
  assert.equal(
    scoped.exportSyncSnapshot(exported.updatedAt, { fullAiConfigs: true }).aiConfigs.some((c) => c.name === 'key-merge'),
    true,
    '补全阶段应全量导出配置'
  );

  const raw = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = raw.prepare('SELECT api_key FROM ai_configs WHERE owner_id = ? AND name = ?').get('local', 'key-merge');
    assert.ok(row.api_key.startsWith('enc:v1:'), '数据库中的 Key 必须加密存储');
  } finally {
    raw.close();
  }

  const baseRecord = {
    name: 'key-merge',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1',
    createdAt: exported.createdAt,
    updatedAt: exported.updatedAt,
    deletedAt: null
  };

  const applied = scoped.applySyncRecords({ aiConfigs: [{ ...baseRecord, apiKey: 'sk-second-key' }] });
  assert.ok(applied.acceptedKeys.aiConfigs.has('key-merge'), '同时间戳应补上更新的 Key');
  assert.equal(scoped.getActiveAiConfig({ includeSecret: true }).apiKey, 'sk-second-key');

  scoped.applySyncRecords({ aiConfigs: [{ ...baseRecord, apiKey: 'sk-****' }] });
  assert.equal(scoped.getActiveAiConfig({ includeSecret: true }).apiKey, 'sk-second-key', '掩码不能覆盖已有 Key');

  const withoutKey = scoped.applySyncRecords({ aiConfigs: [baseRecord] });
  assert.equal(withoutKey.acceptedKeys.aiConfigs.has('key-merge'), false, '未带 Key 不应计为已应用');
  assert.equal(scoped.getActiveAiConfig({ includeSecret: true }).apiKey, 'sk-second-key');

  const smaller = scoped.applySyncRecords({ aiConfigs: [{ ...baseRecord, apiKey: 'sk-aaa' }] });
  assert.equal(smaller.acceptedKeys.aiConfigs.has('key-merge'), false, '时间戳相同时按字典序收敛');
  const converged = scoped.exportSyncSnapshot(null).aiConfigs.find((c) => c.name === 'key-merge');
  assert.equal(converged.apiKey, 'sk-second-key', '未采纳的配置应随快照回传服务端 Key');

  db.upsertGlobalAiConfig({
    name: 'global-key',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-global',
    model: 'gpt-4.1'
  });
  assert.equal(
    scoped.exportSyncSnapshot(null).aiConfigs.some((c) => c.name === 'global-key'),
    false,
    '全局配置不参与用户同步'
  );
});
