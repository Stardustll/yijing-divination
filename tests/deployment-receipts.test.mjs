import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../src/db/database.mjs';
import { applyAdminOptimizationProposal } from '../src/ai/optimizer.mjs';
import { mergeSyncPayload, syncLocalDbWithRemote } from '../src/sync/sync-engine.mjs';
import { divine } from '../src/core/divine.mjs';

test('管理员下发与回退：桌面服从新的部署，不因重复同步覆盖设备之后的手动选择', async t => {
  const cloud = createDatabase(':memory:');
  const desktop = createDatabase(':memory:');
  t.after(() => { cloud.close(); desktop.close(); });
  const user = cloud.ensureDefaultAdmin().admin.id;
  desktop.setSyncState({ remoteUrl: 'https://fixture.invalid', user: { id: user }, authToken: crypto.randomUUID() });
  t.mock.method(globalThis, 'fetch', async (_url, opts) => Response.json(mergeSyncPayload(cloud, user, JSON.parse(opts.body))));
  const original = desktop.getActiveStrategy();
  const config = structuredClone(original.config);
  config.aiReadingStyle.classicalCitationDepth = 'deep';
  const proposal = cloud.createOptimizationRun({ scopeType: 'admin_cohort', targetScope: 'selected_users',
    selectedUserIds: [user], proposedConfig: config });
  applyAdminOptimizationProposal(cloud, proposal.id);
  assert.equal(cloud.getStrategyDeployment('someone-else'), null);
  await syncLocalDbWithRemote(desktop);
  assert.equal(desktop.getActiveStrategy().version, 2);
  assert.equal(desktop.getActiveStrategy().config.aiReadingStyle.classicalCitationDepth, 'deep');
  desktop.activateStrategyVersion(original.id);
  await syncLocalDbWithRemote(desktop);
  assert.equal(desktop.getActiveStrategy().id, original.id);
  const deployed = desktop.listStrategies().find(s => s.version === 2);
  desktop.activateStrategyVersion(deployed.id);
  cloud.rollbackAdminOptimization(proposal.id);
  await syncLocalDbWithRemote(desktop);
  assert.equal(desktop.getActiveStrategy().id, original.id);
  assert.deepEqual(desktop.getActiveStrategy().config, original.config);
});

test('回退不允许把内容已漂移的旧版本当作原始快照', t => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  const owner = db.ensureDefaultAdmin().admin.id;
  const parent = db.getActiveStrategy(owner);
  const run = db.createOptimizationRun({ scopeType: 'admin_cohort', targetScope: 'selected_users',
    selectedUserIds: [owner], proposedConfig: parent.config });
  applyAdminOptimizationProposal(db, run.id);
  const altered = structuredClone(parent);
  altered.config.aiReadingStyle.classicalCitationDepth = 'deep';
  altered.updatedAt = new Date(Date.now() + 60000).toISOString();
  db.applySyncRecords(owner, { strategies: [altered] });
  assert.throws(() => db.rollbackAdminOptimization(run.id), {statusCode: 409});
  assert.equal(db.getOptimizationRun(run.id).status, 'applied');
});

test('清空账号：旧快照不能复活卦录；仍可显式恢复备份', t => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  const owner = db.ensureDefaultAdmin().admin.id;
  const userDb = db.forOwner(owner);
  const chart = divine({ mode: 'liuyao', method: 'manual', lines: [7,8,9,7,6,8], question: '仅测试用私密正文' });
  userDb.saveReading(chart);
  userDb.upsertVerification(chart.chartId, { outcome: 'partial', actualEvent: '仅测试用验卦正文' });
  userDb.saveInterpretation({ chartId: chart.chartId, role: 'assistant', content: '仅测试用对话正文' });
  const old = db.exportSyncSnapshot(owner);
  const backup = db.exportAccountBundle(owner);
  db.clearUserData(owner);
  old.readings[0].updatedAt = new Date(Date.now()+60000).toISOString();
  const next = mergeSyncPayload(db, owner, {items: old, since: new Date(Date.now()+30000).toISOString()});
  assert.equal(db.getReading(chart.chartId, owner), null);
  assert.equal(next.changes.readings[0].cleared, true);
  assert.doesNotMatch(JSON.stringify(db.exportSyncSnapshot(owner)), /仅测试用/);
  assert.equal(db.exportSyncSnapshot('unrelated').readings.length, 0);
  db.importAccountBundle(owner, backup);
  assert.equal(db.getReading(chart.chartId, owner).reading.question, chart.question);
  assert.equal(db.exportSyncSnapshot(owner).readings.length, 1);
});

test('默认模板只影响之后建立的账号基线，不向已有账号发送全站更新', t => {
  const db = createDatabase(':memory:');
  t.after(() => db.close());
  const existing = db.ensureDefaultAdmin().admin.id;
  db.getActiveStrategy(existing);
  const config = structuredClone(db.getGlobalDefaultStrategy().config);
  config.aiReadingStyle.classicalCitationDepth = 'deep';
  const applied = db.applyStrategyToTargetScope({config, targetScope:'global_default'});
  assert.equal(applied.affectedUserCount, 0);
  assert.equal(db.getStrategyDeployment(existing), null);
  const inherited = db.getActiveStrategy('new-fixture');
  assert.equal(inherited.version, 1);
  assert.deepEqual(db.getStrategyDeployment('new-fixture').strategy.config, config);
});
