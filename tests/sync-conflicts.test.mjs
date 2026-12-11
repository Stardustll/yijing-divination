import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createDatabase } from '../src/db/database.mjs';
import { mergeSyncPayload } from '../src/sync/sync-engine.mjs';
import { bumpSyncSnapshot, filterSyncSnapshot, findSyncConflicts } from '../web/sync-batches.mjs';

process.env.YIJING_MASTER_KEY = randomUUID();

const CONFLICT_KEYS = { readings: ['c1'], verifications: [], aiConfigs: [] };

/**
 * 构造一条最小可用的同步卦录。
 * @param {string} question 占问文本
 * @param {string} updatedAt 更新时间
 * @returns {object} 同步记录
 */
function reading(question, updatedAt) {
  return {
    chartId: 'c1',
    question,
    mode: 'liuyao',
    method: 'manual',
    categoryId: 'general',
    categoryName: '综合占问',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
    deletedAt: null,
    chart: { chartId: 'c1', mode: 'liuyao', question }
  };
}

test('同步冲突：快照对比、云端过滤与本机时间戳推进', () => {
  const local = { readings: [reading('本机版本', '2026-01-01T00:00:00.000Z')], verifications: [], aiConfigs: [] };
  const remote = { readings: [reading('云端版本', '2026-01-02T00:00:00.000Z')], verifications: [], aiConfigs: [] };
  const conflicts = findSyncConflicts(local, remote);
  assert.equal(conflicts.total, 1);
  assert.deepEqual(conflicts.keys.readings, ['c1']);

  const cloudOnly = filterSyncSnapshot(local, conflicts);
  assert.equal(cloudOnly.readings.length, 0, '保留云端时应过滤本机冲突记录');

  const bumped = bumpSyncSnapshot(local, conflicts, '2026-02-01T00:00:00.000Z');
  assert.equal(bumped.readings[0].updatedAt, '2026-02-01T00:00:00.000Z');
  assert.equal(bumped.readings[0].question, '本机版本');
});

test('同步冲突：服务端按策略强制本机或保留云端', (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'yijing-conflict-'));
  const db = createDatabase(join(workDir, 'conflict.db'));
  t.after(() => {
    try { db.close(); } catch {}
    rmSync(workDir, { recursive: true, force: true });
  });

  db.applySyncRecords('usr_conflict', { readings: [reading('云端版本', '2026-01-02T00:00:00.000Z')] });

  mergeSyncPayload(db, 'usr_conflict', {
    conflictPolicy: 'local',
    conflictKeys: CONFLICT_KEYS,
    items: { readings: [reading('本机版本', '2026-01-01T00:00:00.000Z')] }
  });
  assert.equal(
    db.exportSyncSnapshot('usr_conflict', null).readings.find((r) => r.chartId === 'c1').question,
    '本机版本',
    '保留本机时应覆盖较旧的本地时间戳'
  );

  const cloudPolicy = mergeSyncPayload(db, 'usr_conflict', {
    conflictPolicy: 'cloud',
    conflictKeys: CONFLICT_KEYS,
    items: { readings: [reading('本机新版本', '2026-03-01T00:00:00.000Z')] }
  });
  assert.equal(
    db.exportSyncSnapshot('usr_conflict', null).readings.find((r) => r.chartId === 'c1').question,
    '本机版本',
    '保留云端时服务端不应采纳本机冲突记录'
  );
  assert.ok(
    cloudPolicy.changes.readings.some((r) => r.chartId === 'c1' && r.question === '本机版本'),
    '保留云端时应把云端版本回传给客户端'
  );
});
