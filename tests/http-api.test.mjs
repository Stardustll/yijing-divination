import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = join(HERE, '..', 'src', 'server.mjs');
const TEST_PORT = 3874;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

/**
 * 启动测试用 HTTP 服务器并轮询就绪。
 * @returns {Promise<import('node:child_process').ChildProcess>} 子进程句柄
 */
async function startTestServer() {
  const child = spawn(process.execPath, [SERVER_PATH, '--port', String(TEST_PORT)], {
    env: { ...process.env, PORT: String(TEST_PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 120));
    const res = await fetch(`${BASE_URL}/api/meta`).catch(() => null);
    if (res && res.ok) return child;
  }
  child.kill('SIGKILL');
  throw new Error(`Test server failed to start on ${BASE_URL}`);
}

test('门禁5A：HTTP API 全端点契约与离线卷宗导出校验', async (t) => {
  const server = await startTestServer();
  t.after(() => {
    server.kill('SIGKILL');
  });

  const homeRes = await fetch(`${BASE_URL}/`);
  assert.equal(homeRes.status, 200);
  const homeHtml = await homeRes.text();
  assert.ok(homeHtml.includes('<!DOCTYPE html>') || homeHtml.includes('<html'), '首页应返回合法 HTML');

  const metaRes = await fetch(`${BASE_URL}/api/meta`);
  assert.equal(metaRes.status, 200);
  const meta = await metaRes.json();
  assert.equal(meta.categories.length, 10, '应返回 10 大占问类别');
  assert.equal(meta.trigrams.length, 8, '应返回 8 经卦');
  assert.equal(meta.hexagramsSummary.length, 64, '应返回 64 卦摘要');
  assert.ok(Array.isArray(meta.classics) && meta.classics.length > 0, '应返回典籍书目');

  const hex1Res = await fetch(`${BASE_URL}/api/hexagram/1`);
  assert.equal(hex1Res.status, 200);
  const hex1 = await hex1Res.json();
  assert.equal(hex1.fullName || hex1.hexagram?.fullName, '乾为天');
  assert.ok(JSON.stringify(hex1).includes('见群龙无首'), '乾卦详情必须含用九');

  const stepCoinRes = await fetch(`${BASE_URL}/api/cast-step`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'coins', linePosition: 1 })
  });
  assert.equal(stepCoinRes.status, 200);
  const stepCoin = await stepCoinRes.json();
  assert.ok([6, 7, 8, 9].includes(stepCoin.value));

  const stepDayanRes = await fetch(`${BASE_URL}/api/cast-step`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'dayan', linePosition: 2 })
  });
  assert.equal(stepDayanRes.status, 200);
  const stepDayan = await stepDayanRes.json();
  assert.ok([6, 7, 8, 9].includes(stepDayan.value));

  const liuyaoRes = await fetch(`${BASE_URL}/api/divine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'liuyao',
      method: 'manual',
      lines: [8, 6, 7, 7, 7, 7],
      question: 'HTTP古例1自占病',
      category: 'health',
      ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' }
    })
  });
  assert.equal(liuyaoRes.status, 200);
  const liuyaoData = await liuyaoRes.json();
  assert.ok(liuyaoData.chartId);
  assert.equal(liuyaoData.hexagrams.ben.fullName, '天山遁');
  assert.equal(liuyaoData.hexagrams.bian.fullName, '天风姤');
  assert.ok(liuyaoData.textChart && liuyaoData.aiPrompt);

  const meihuaRes = await fetch(`${BASE_URL}/api/divine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'meihua',
      method: 'numbers',
      numbers: [1, 1, 3],
      question: 'HTTP梅花纯乾测试'
    })
  });
  assert.equal(meihuaRes.status, 200);
  const meihuaData = await meihuaRes.json();
  assert.equal(meihuaData.hexagrams.ben.fullName, '乾为天');
  assert.equal(meihuaData.hexagrams.hu.fullName, '风火家人');
  assert.equal(meihuaData.liuyao, null);

  const exportRes = await fetch(`${BASE_URL}/api/export-html`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(liuyaoData)
  });
  assert.equal(exportRes.status, 200);
  const exportHtml = await exportRes.text();
  assert.ok(exportHtml.includes('天山遁') && exportHtml.includes('天风姤'), '导出离线卷宗 HTML 必须包含本卦与变卦名');
});
