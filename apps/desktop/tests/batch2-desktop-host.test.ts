// @vitest-environment node
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createDesktopHost } from '../src/host/desktopHost';
import {
  createTauriBridge,
  type RustHttpRequest,
  type RustHttpResponse,
  type RustStreamChunk,
  type RustStreamRequest
} from '../src/host/tauriBridge';

function createMockDesktopBackend() {
  const db = new DatabaseSync(':memory:');
  const vault = new Map<string, string>();
  const sqlLog: string[] = [];
  let streamSeq = 1;

  const toParams = (raw: unknown): SQLInputValue[] => {
    if (!Array.isArray(raw)) return [];
    return raw.map((item) => {
      if (item === null || item === undefined) return null;
      if (typeof item === 'boolean') return item ? 1 : 0;
      if (typeof item === 'number' || typeof item === 'string') return item;
      if (Array.isArray(item)) return new Uint8Array(item as number[]);
      return String(item);
    });
  };

  const bridge = createTauriBridge({
    createChannel: (onMessage) => ({ onmessage: onMessage }),
    invokeImpl: async <T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> => {
      if (cmd === 'db_query') {
        const sql = String(args.sql);
        sqlLog.push(sql);
        const rows = db.prepare(sql).all(...toParams(args.params)) as Record<string, unknown>[];
        return rows.map((row) => ({ ...row })) as T;
      }
      if (cmd === 'db_execute') {
        const sql = String(args.sql);
        sqlLog.push(sql);
        const res = db.prepare(sql).run(...toParams(args.params));
        return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) } as T;
      }
      if (cmd === 'db_batch_transaction') {
        const statements = (args.statements as Array<{ sql: string; params?: unknown[] }>) ?? [];
        db.exec('BEGIN IMMEDIATE');
        try {
          const results = statements.map((statement) => {
            sqlLog.push(statement.sql);
            const res = db.prepare(statement.sql).run(...toParams(statement.params));
            return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) };
          });
          db.exec('COMMIT');
          return results as T;
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      }
      if (cmd === 'vault_get') return (vault.get(String(args.key)) ?? null) as T;
      if (cmd === 'vault_set') {
        vault.set(String(args.key), String(args.value));
        return undefined as T;
      }
      if (cmd === 'vault_delete') return vault.delete(String(args.key)) as T;
      if (cmd === 'http_request') {
        const res: RustHttpResponse = { status: 204, ok: true, headers: {}, body: '', bodyBase64: '' };
        return res as T;
      }
      if (cmd === 'http_stream_start') {
        const req = args.req as RustStreamRequest;
        const streamId = req.streamId || `mock-stream-${streamSeq++}`;
        const ch = args.onEvent as { onmessage: (chunk: RustStreamChunk) => void };
        ch.onmessage({ type: 'done', streamId });
        return { streamId } as T;
      }
      if (cmd === 'http_stream_abort') return false as T;
      if (cmd === 'desktop_window_minimize' || cmd === 'desktop_window_close') return undefined as T;
      if (cmd === 'desktop_window_toggle_maximize') return false as T;
      if (cmd === 'desktop_window_state') return { maximized: false, alwaysOnTop: false } as T;
      throw new Error(`Unhandled mock Tauri command: ${cmd} (${(args.req as RustHttpRequest | undefined)?.url ?? ''})`);
    }
  });

  return { db, vault, sqlLog, bridge };
}

function isoAt(seconds: number, dayOffset = 0): string {
  return new Date(Date.UTC(2026, 0, 1 + dayOffset, 0, 0, seconds)).toISOString();
}

function chartIdOf(index: number): string {
  return `dchart-${String(index).padStart(4, '0')}`;
}

function insertReadingRow(db: DatabaseSync, index: number, includeMarker: boolean): void {
  const mode = index % 2 === 0 ? 'liuyao' : 'meihua';
  const categoryId = index % 3 === 0 ? 'health' : 'general';
  const question = `桌面案例 ${index}${includeMarker ? ' 专有标记' : ''}`;
  db.prepare(
    `INSERT INTO sync_readings (
      owner_id, chart_id, created_at, updated_at, deleted_at, cleared, sync_seq,
      mode, method, question, category_id, category_name, ben_name, bian_name,
      rule_summary, strategy_version, chart_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'local',
    chartIdOf(index),
    isoAt(index % 60),
    isoAt(index % 60),
    null,
    0,
    null,
    mode,
    mode === 'liuyao' ? 'coins' : 'numbers',
    question,
    categoryId,
    categoryId,
    '乾为天',
    '',
    `摘要 ${index}`,
    1,
    '{}'
  );
}

function insertVerificationRow(db: DatabaseSync, index: number): void {
  db.prepare(
    `INSERT INTO sync_verifications (
      owner_id, chart_id, outcome, accuracy_score, timing_match, actual_event,
      feedback_tags_json, user_notes, created_at, updated_at, deleted_at, sync_seq
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'local',
    chartIdOf(index),
    index % 10 === 0 ? 'accurate' : 'partial',
    4,
    'exact',
    `事件 ${index}`,
    '[]',
    '',
    isoAt(index % 60),
    isoAt(index % 60, 1),
    null,
    null
  );
}

function insertInterpretationRow(
  db: DatabaseSync,
  index: number,
  role: 'user' | 'assistant',
  suffix: string
): void {
  db.prepare(
    `INSERT INTO sync_interpretations (
      owner_id, client_uid, chart_id, role, content, provider_name, model,
      strategy_version, prompt_snapshot, usage_json, created_at, sync_seq
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'local',
    `${chartIdOf(index)}-${suffix}`,
    chartIdOf(index),
    role,
    `正文 ${role} ${index}`,
    'test',
    'test-model',
    1,
    `prompt ${index}`,
    null,
    isoAt(index % 60),
    null
  );
}

async function seedDesktopHost(host: ReturnType<typeof createDesktopHost>, db: DatabaseSync, count: number) {
  await host.storage.listStrategies();
  db.exec('BEGIN');
  try {
    for (let i = 0; i < count; i += 1) {
      insertReadingRow(db, i, i % 4 === 0);
      if (i % 5 === 0) insertVerificationRow(db, i);
      if (i % 3 === 1) insertInterpretationRow(db, i, 'assistant', `a${i % 10}`);
      else if (i % 3 === 2) {
        insertInterpretationRow(db, i, 'user', `u${i % 10}`);
        insertInterpretationRow(db, i, 'assistant', `a${i % 10}`);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

describe('desktop host batch2 listReadings pushdown and analytics completeness', () => {
  it('pushes filters to SQL, loads turns only for the returned page, and preserves list structure', async () => {
    const mock = createMockDesktopBackend();
    const host = createDesktopHost({ bridge: mock.bridge });
    await seedDesktopHost(host, mock.db, 60);

    mock.sqlLog.length = 0;
    const res = await host.storage.listReadings({
      mode: 'liuyao',
      category: 'general',
      search: '专有标记',
      limit: 3,
      offset: 1
    });

    const readingQueries = mock.sqlLog.filter((sql) => /FROM sync_readings\b/.test(sql));
    expect(readingQueries.some((sql) => sql.includes('mode = ?') && sql.includes('category_id = ?'))).toBe(true);
    const interpretationQueries = mock.sqlLog.filter((sql) => /FROM sync_interpretations\b/.test(sql));
    expect(interpretationQueries.length).toBe(3);
    expect(interpretationQueries.every((sql) => sql.includes('chart_id = ?'))).toBe(true);

    expect(res.total).toBe(10);
    expect(res.limit).toBe(3);
    expect(res.offset).toBe(1);
    expect(res.items.map((item) => item.chartId)).toEqual([
      'dchart-0052',
      'dchart-0044',
      'dchart-0040'
    ]);
    expect(res.items[0]).toMatchObject({
      interpretationCount: 1,
      hasAiInterpretation: true,
      followUpCount: 0,
      verification: null,
      strategyName: '正统基线策略 v1'
    });
    expect(res.items[1]).toMatchObject({
      interpretationCount: 2,
      hasAiInterpretation: true,
      followUpCount: 1
    });
    expect(res.items[2]?.verification?.outcome).toBe('accurate');

    const boundary = await host.storage.listReadings({ search: 'dchart-0004 桌面案例' });
    expect(boundary.total).toBe(1);
    expect(boundary.items[0]?.chartId).toBe('dchart-0004');
  });

  it('keeps followUp/outcome/sort totals exact and exposes full analytics plus true sampleCount', async () => {
    const mock = createMockDesktopBackend();
    const host = createDesktopHost({ bridge: mock.bridge });
    await seedDesktopHost(host, mock.db, 60);

    const withAi = await host.storage.listReadings({ followUp: 'with_ai', limit: 5, offset: 0 });
    expect(withAi.total).toBe(40);
    expect(withAi.items.map((item) => item.chartId)).toEqual([
      'dchart-0059',
      'dchart-0058',
      'dchart-0056',
      'dchart-0055',
      'dchart-0053'
    ]);
    const needsVerification = await host.storage.listReadings({ followUp: 'needs_verification' });
    expect(needsVerification.total).toBe(48);
    const verifiedDesc = await host.storage.listReadings({ sort: 'verified_desc', limit: 2 });
    expect(verifiedDesc.items.map((item) => item.chartId)).toEqual(['dchart-0055', 'dchart-0050']);
    const asc = await host.storage.listReadings({ sort: 'created_asc', limit: 2 });
    expect(asc.items.map((item) => item.chartId)).toEqual(['dchart-0000', 'dchart-0001']);

    const largeMock = createMockDesktopBackend();
    const largeHost = createDesktopHost({ bridge: largeMock.bridge });
    await largeHost.storage.listStrategies();
    largeMock.db.exec('BEGIN');
    try {
      for (let i = 0; i < 5010; i += 1) {
        insertReadingRow(largeMock.db, i, false);
        insertVerificationRow(largeMock.db, i);
      }
      largeMock.db.exec('COMMIT');
    } catch (err) {
      largeMock.db.exec('ROLLBACK');
      throw err;
    }

    const analytics = await largeHost.storage.getAnalytics();
    expect(analytics.totalReadings).toBe(5010);
    expect(analytics.verifiedCount).toBe(5010);

    const run = await largeHost.storage.runOptimization({
      triggerType: 'manual',
      apply: false,
      preferAi: false,
      focusNote: ''
    });
    expect(run.sampleCount).toBe(500);
    expect(run.sampleCount).toBeLessThan(analytics.verifiedCount);
    expect(run.metrics.verifiedCount).toBe(5010);
  });
});
