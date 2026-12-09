import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { castSingleStep } from './core/casting.mjs';
import { divine, exportChartHtml, getHexagramDetail, getMeta } from './core/divine.mjs';
import { createDatabase, getDefaultDbPath } from './db/database.mjs';
import {
  computeStrategyDiff,
  DEFAULT_STRATEGY_CONFIG,
  FEEDBACK_TAGS,
  IMMUTABLE_LAWS,
  STRATEGY_BOUNDS,
  validateAndClampStrategyPatch
} from './ai/strategy-schema.mjs';
import {
  CONTEXT_WINDOW_PRESETS,
  MAX_OUTPUT_PRESETS,
  PROVIDER_PRESETS,
  REASONING_EFFORT_PRESETS,
  fetchProviderModels,
  resolveActiveAiConfig,
  testAiConnection
} from './ai/provider.mjs';
import { interpretReading } from './ai/interpreter.mjs';
import {
  applyOptimizationProposal,
  rejectOptimizationProposal,
  runStrategyOptimization
} from './ai/optimizer.mjs';

const WEB_DIR = resolve(fileURLToPath(new URL('../web', import.meta.url)));
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

/**
 * 读取 HTTP POST/PUT 请求的 JSON 请求体（限制 4 MB 以支持批量导入历史卦簿）。
 *
 * @param {import('node:http').IncomingMessage} req HTTP 请求对象
 * @returns {Promise<any>} 解析后的 JSON 数据
 */
function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 4194304) {
        rejectBody(new Error('请求体超过 4MB 限制'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) { resolveBody({}); return; }
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        rejectBody(new Error('请求体不是合法的 JSON 格式'));
      }
    });
    req.on('error', rejectBody);
  });
}

/**
 * 发送 JSON 响应。
 *
 * @param {import('node:http').ServerResponse} res HTTP 响应对象
 * @param {number} status HTTP 状态码
 * @param {object} payload 响应体对象
 */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

/**
 * 向 SSE 响应流写入单条命名事件帧。
 *
 * @param {import('node:http').ServerResponse} res HTTP 响应对象
 * @param {string} event 事件名（meta / delta / done / error）
 * @param {object} data 事件载荷对象
 */
function sendSseEvent(res, event, data) {
  if (!res.writableEnded) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

/**
 * 汇总当前生效的 AI 服务接入状态与现代化模型参数（不暴露明文 API Key）。
 *
 * @param {object} db 数据库实例
 * @returns {{ configured: boolean, provider: string|null, model: string, name: string, id: number|null, isLocalRule: boolean, contextWindow: number, maxOutputTokens: number, reasoningEffort: string }} AI 状态摘要
 */
function buildAiStatus(db) {
  const active = resolveActiveAiConfig(db);
  if (!active) {
    return {
      configured: false,
      provider: null,
      model: '',
      name: '',
      id: null,
      isLocalRule: false,
      contextWindow: 1048576,
      maxOutputTokens: 8192,
      reasoningEffort: 'auto'
    };
  }
  const preset = PROVIDER_PRESETS[active.provider] || PROVIDER_PRESETS.custom;
  const isLocalRule = active.provider === 'local-rule';
  const configured = !isLocalRule && (!preset.requiresApiKey || Boolean(active.apiKey));
  return {
    configured,
    provider: active.provider,
    model: active.model || '',
    name: active.name || '',
    id: active.id ?? null,
    isLocalRule,
    contextWindow: active.contextWindow,
    maxOutputTokens: active.maxOutputTokens,
    reasoningEffort: active.reasoningEffort
  };
}

/**
 * 创建易学排盘、SQLite 持久化、AI 流式直解与策略自优化 HTTP 服务实例。
 * 支持注入 dbPath（默认 getDefaultDbPath()，测试可传临时文件或 ':memory:'），并在 server.close() 时优雅关闭数据库。
 *
 * @param {object} [options] 服务配置选项
 * @param {string} [options.dbPath] 可选 SQLite 数据库文件路径
 * @returns {import('node:http').Server} Node HTTP Server 实例（附带 server.db 句柄）
 */
export function createAppServer(options = {}) {
  const db = createDatabase(options.dbPath || getDefaultDbPath());

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = decodeURIComponent(url.pathname);
    const method = req.method;

    try {
      // 1. 基础健康检查、元数据与静态卦辞查询
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, service: 'yijing-divination', dbPath: db.dbPath });
        return;
      }
      if (method === 'GET' && pathname === '/api/meta') {
        sendJson(res, 200, {
          ...getMeta(),
          feedbackTags: FEEDBACK_TAGS,
          providerPresets: PROVIDER_PRESETS,
          aiPresets: {
            contextWindows: CONTEXT_WINDOW_PRESETS,
            maxOutputs: MAX_OUTPUT_PRESETS,
            reasoningEfforts: REASONING_EFFORT_PRESETS
          },
          immutableLaws: IMMUTABLE_LAWS,
          strategyBounds: STRATEGY_BOUNDS,
          activeStrategy: db.getActiveStrategy(),
          aiStatus: buildAiStatus(db)
        });
        return;
      }
      if (method === 'GET' && pathname.startsWith('/api/hexagram/')) {
        const id = pathname.slice('/api/hexagram/'.length);
        sendJson(res, 200, getHexagramDetail(id));
        return;
      }
      if (method === 'POST' && pathname === '/api/cast-step') {
        const body = await readJsonBody(req);
        sendJson(res, 200, castSingleStep(body.method || 'coins', body.linePosition ?? 1, body.seed));
        return;
      }

      // 2. 排盘与离线卷宗 HTML 导出（自动遵循当前激活策略并默认持久化至 SQLite）
      if (method === 'POST' && pathname === '/api/divine') {
        const body = await readJsonBody(req);
        const activeStrategy = db.getActiveStrategy();
        const chart = divine({ ...body, strategy: body.strategy || activeStrategy });
        const shouldSave = body.save !== false;
        if (shouldSave) {
          db.saveReading(chart, activeStrategy?.id ?? chart.strategy?.id ?? null);
        }
        sendJson(res, 200, { ...chart, saved: shouldSave });
        return;
      }
      if (method === 'POST' && pathname === '/api/export-html') {
        const body = await readJsonBody(req);
        const stored = body?.chartId ? db.getReading(body.chartId) : null;
        const chartInput = body?.hexagrams ? body : (stored?.chart || body);
        const html = exportChartHtml(chartInput, {
          aiReading: body?.aiReading || null,
          interpretations: body?.interpretations || stored?.interpretations || [],
          verification: body?.verification || stored?.verification || null
        });
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html)
        });
        res.end(html);
        return;
      }

      // 3. SQLite 卦簿、批量迁移、验卦与统计分析 API
      if (method === 'GET' && pathname === '/api/readings') {
        const result = db.listReadings({
          mode: url.searchParams.get('mode') || undefined,
          category: url.searchParams.get('category') || undefined,
          outcome: url.searchParams.get('outcome') || undefined,
          search: url.searchParams.get('search') || undefined,
          limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 50,
          offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
        });
        sendJson(res, 200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/readings/import') {
        const body = await readJsonBody(req);
        const items = Array.isArray(body) ? body : (body.items || body.readings);
        sendJson(res, 200, db.importReadings(items));
        return;
      }
      const verifyMatch = pathname.match(/^\/api\/readings\/([^/]+)\/verify$/);
      if (method === 'PUT' && verifyMatch) {
        const chartId = verifyMatch[1];
        const body = await readJsonBody(req);
        const timingMatch = body.timingMatch === 'on_time' ? 'exact' : body.timingMatch;
        const verification = db.upsertVerification(chartId, { ...body, timingMatch });
        const analytics = db.getVerificationAnalytics();
        sendJson(res, 200, {
          verification,
          analytics,
          suggestOptimize: analytics.suggestOptimize
        });
        return;
      }
      const readingMatch = pathname.match(/^\/api\/readings\/([^/]+)$/);
      if (readingMatch) {
        const chartId = readingMatch[1];
        if (method === 'GET') {
          const detail = db.getReading(chartId);
          if (!detail) {
            sendJson(res, 404, { error: `未找到对应卦盘记录: ${chartId}` });
            return;
          }
          sendJson(res, 200, detail);
          return;
        }
        if (method === 'DELETE') {
          const result = db.deleteReading(chartId);
          if (!result.deleted) {
            sendJson(res, 404, { error: `未找到对应卦盘记录: ${chartId}` });
            return;
          }
          sendJson(res, 200, result);
          return;
        }
      }
      if (method === 'GET' && pathname === '/api/analytics') {
        sendJson(res, 200, db.getVerificationAnalytics());
        return;
      }

      // 4. AI 服务配置、连通性探测与实时流式/同步直接解卦 API
      if (method === 'GET' && pathname === '/api/ai/configs') {
        const items = db.listAiConfigs();
        sendJson(res, 200, {
          items,
          configs: items,
          presets: PROVIDER_PRESETS,
          aiPresets: {
            contextWindows: CONTEXT_WINDOW_PRESETS,
            maxOutputs: MAX_OUTPUT_PRESETS,
            reasoningEfforts: REASONING_EFFORT_PRESETS
          },
          aiStatus: buildAiStatus(db)
        });
        return;
      }
      if (method === 'POST' && pathname === '/api/ai/configs') {
        const body = await readJsonBody(req);
        const config = db.upsertAiConfig(body);
        const items = db.listAiConfigs();
        sendJson(res, 200, { config, items, aiStatus: buildAiStatus(db) });
        return;
      }
      const aiActivateMatch = pathname.match(/^\/api\/ai\/configs\/(\d+)\/activate$/);
      if (method === 'POST' && aiActivateMatch) {
        const config = db.activateAiConfig(Number(aiActivateMatch[1]));
        const items = db.listAiConfigs();
        sendJson(res, 200, { config, items, aiStatus: buildAiStatus(db) });
        return;
      }
      const aiDeleteMatch = pathname.match(/^\/api\/ai\/configs\/(\d+)$/);
      if (method === 'DELETE' && aiDeleteMatch) {
        const result = db.deleteAiConfig(Number(aiDeleteMatch[1]));
        if (!result.deleted) {
          sendJson(res, 404, { error: `未找到 AI 配置 ID: ${aiDeleteMatch[1]}` });
          return;
        }
        const items = db.listAiConfigs();
        sendJson(res, 200, { ...result, items, aiStatus: buildAiStatus(db) });
        return;
      }
      if (method === 'POST' && pathname === '/api/ai/models') {
        const body = await readJsonBody(req);
        const refId = body?.id ?? body?.configId;
        const hasOverride = body && (refId || body.provider || body.baseUrl || body.apiKey || body.name);
        const overrideTarget = hasOverride
          ? (refId && !(body.provider || body.baseUrl || body.apiKey)
            ? refId
            : { ...body, id: refId })
          : undefined;
        const targetConfig = resolveActiveAiConfig(db, overrideTarget);
        const result = await fetchProviderModels(targetConfig);
        sendJson(res, 200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/ai/test') {
        const body = await readJsonBody(req);
        const hasOverride = body && (body.id || body.configId || body.provider || body.baseUrl || body.model || body.name);
        const overrideTarget = hasOverride
          ? (body.id || body.configId ? (body.provider || body.baseUrl || body.model ? { ...body, id: body.id ?? body.configId } : (body.id ?? body.configId)) : body)
          : undefined;
        const targetConfig = resolveActiveAiConfig(db, overrideTarget);
        const result = await testAiConnection(targetConfig);
        sendJson(res, 200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/ai/interpret') {
        const body = await readJsonBody(req);
        const aiConfigOverride = body.aiConfigId ?? body.aiConfig;
        const formatInterpretResult = (resObj) => ({
          ...resObj,
          interpretationRecord: resObj.interpretation,
          interpretation: typeof resObj.interpretation === 'object' && resObj.interpretation
            ? resObj.interpretation.content
            : String(resObj.interpretation || '')
        });
        if (body.stream === true) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no'
          });
          const abortController = new AbortController();
          const handleClientAbort = () => {
            if (!res.writableEnded) {
              abortController.abort();
            }
          };
          req.on('aborted', handleClientAbort);
          res.on('close', handleClientAbort);

          const activeStrategy = db.getActiveStrategy();
          const aiStatus = buildAiStatus(db);
          const resolvedTarget = resolveActiveAiConfig(db, aiConfigOverride);
          sendSseEvent(res, 'meta', {
            chartId: body.chartId || body.chart?.chartId || null,
            strategy: activeStrategy
              ? { id: activeStrategy.id, version: activeStrategy.version, name: activeStrategy.name }
              : null,
            aiStatus,
            provider: resolvedTarget?.provider || 'local-rule',
            model: resolvedTarget?.model || 'classical-rule-engine',
            contextWindow: resolvedTarget?.contextWindow ?? 1048576,
            maxOutputTokens: resolvedTarget?.maxOutputTokens ?? 0,
            reasoningEffort: resolvedTarget?.reasoningEffort ?? 'off'
          });
          try {
            const result = await interpretReading(db, {
              chartId: body.chartId,
              chart: body.chart,
              followUpQuestion: body.followUpQuestion || '',
              aiConfigOverride,
              allowLocalFallback: Boolean(body.allowLocalFallback),
              stream: true,
              signal: abortController.signal,
              onDelta: (text) => sendSseEvent(res, 'delta', { text })
            });
            if (!abortController.signal.aborted) {
              sendSseEvent(res, 'done', formatInterpretResult(result));
            }
          } catch (err) {
            if (!abortController.signal.aborted && err?.name !== 'AbortError') {
              sendSseEvent(res, 'error', { error: err.message || 'AI 流式解卦失败' });
            }
          } finally {
            req.off('aborted', handleClientAbort);
            res.off('close', handleClientAbort);
            if (!res.writableEnded) res.end();
          }
          return;
        }

        const result = await interpretReading(db, {
          chartId: body.chartId,
          chart: body.chart,
          followUpQuestion: body.followUpQuestion || '',
          aiConfigOverride,
          allowLocalFallback: Boolean(body.allowLocalFallback),
          stream: false
        });
        sendJson(res, 200, formatInterpretResult(result));
        return;
      }

      // 5. 策略版本管控与基于本地验卦反馈的 AI 自优化 API
      if (method === 'GET' && pathname === '/api/strategy/current') {
        sendJson(res, 200, {
          strategy: db.getActiveStrategy(),
          immutableLaws: IMMUTABLE_LAWS,
          bounds: STRATEGY_BOUNDS,
          defaultConfig: DEFAULT_STRATEGY_CONFIG
        });
        return;
      }
      if (method === 'PUT' && pathname === '/api/strategy/current') {
        const body = await readJsonBody(req);
        const current = db.getActiveStrategy();
        const patchObj = body.patch || body.config || body;
        const validated = validateAndClampStrategyPatch(current.config, patchObj);
        const diff = computeStrategyDiff(current.config, validated.config);
        if (diff.length === 0) {
          sendJson(res, 200, {
            strategy: current,
            diff,
            warnings: validated.warnings,
            clampedFields: validated.clampedFields,
            unchanged: true
          });
          return;
        }
        const created = db.createStrategyVersion({
          name: body.name || `手工微调策略 v${Math.max(...db.listStrategies().map((s) => s.version), 0) + 1}`,
          config: validated.config,
          changeSummary: body.changeSummary || `手工调整 ${diff.length} 项策略参数`,
          rationale: body.rationale || '用户基于本地使用与验卦体验手工微调策略配置',
          evidenceChartIds: Array.isArray(body.evidenceChartIds) ? body.evidenceChartIds : [],
          createdBy: 'user',
          parentVersionId: current.id,
          activate: true
        });
        sendJson(res, 200, {
          strategy: created,
          diff,
          warnings: validated.warnings,
          clampedFields: validated.clampedFields,
          unchanged: false
        });
        return;
      }
      if (method === 'GET' && pathname === '/api/strategy/versions') {
        const versions = db.listStrategies();
        sendJson(res, 200, { items: versions, versions, activeStrategy: db.getActiveStrategy() });
        return;
      }
      const stratActivateMatch = pathname.match(/^\/api\/strategy\/versions\/(\d+)\/activate$/);
      if (method === 'POST' && stratActivateMatch) {
        const strategy = db.activateStrategyVersion(Number(stratActivateMatch[1]));
        const versions = db.listStrategies();
        sendJson(res, 200, { strategy, versions });
        return;
      }
      if (method === 'GET' && pathname === '/api/strategy/optimizations') {
        const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 30;
        const items = db.listOptimizationRuns(limit);
        sendJson(res, 200, { items, runs: items });
        return;
      }
      if (method === 'POST' && pathname === '/api/strategy/optimize') {
        const body = await readJsonBody(req);
        const result = await runStrategyOptimization(db, {
          triggerType: body.triggerType || 'manual',
          apply: Boolean(body.apply),
          preferAi: body.preferAi !== false,
          focusNote: body.focusNote || '',
          aiConfigOverride: body.aiConfigId ?? body.aiConfig
        });
        sendJson(res, 200, result);
        return;
      }
      const optApplyMatch = pathname.match(/^\/api\/strategy\/optimizations\/(\d+)\/apply$/);
      if (method === 'POST' && optApplyMatch) {
        const result = applyOptimizationProposal(db, Number(optApplyMatch[1]));
        sendJson(res, 200, { ...result, versions: db.listStrategies() });
        return;
      }
      const optRejectMatch = pathname.match(/^\/api\/strategy\/optimizations\/(\d+)\/reject$/);
      if (method === 'POST' && optRejectMatch) {
        sendJson(res, 200, rejectOptimizationProposal(db, Number(optRejectMatch[1])));
        return;
      }

      // 6. 托管 web/ 静态前端资源
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const fullPath = resolve(WEB_DIR, normalize(relPath));
        if (fullPath.startsWith(WEB_DIR) && existsSync(fullPath) && statSync(fullPath).isFile()) {
          const content = readFileSync(fullPath);
          const mime = MIME_TYPES[extname(fullPath).toLowerCase()] || 'application/octet-stream';
          res.writeHead(200, { 'Content-Type': mime, 'Content-Length': content.length });
          res.end(content);
          return;
        }
      }

      sendJson(res, 404, { error: 'Not Found', path: pathname });
    } catch (err) {
      const msg = err.message || '请求处理失败';
      const status = msg.includes('未找到') ? 404 : 400;
      if (!res.headersSent) {
        sendJson(res, status, { error: msg });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  server.db = db;
  const origClose = server.close.bind(server);
  server.close = (cb) => {
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    return origClose((err) => {
      db.close();
      if (typeof cb === 'function') cb(err);
    });
  };
  server.on('close', () => {
    db.close();
  });
  return server;
}

/**
 * 解析端口、主机与数据库路径并启动 HTTP 服务（默认 127.0.0.1:3864）。
 *
 * @param {object} [options] 启动配置
 * @param {number} [options.port] 监听端口
 * @param {string} [options.host] 监听主机
 * @param {string} [options.dbPath] 可选 SQLite 数据库文件路径
 * @returns {import('node:http').Server} 运行中的服务实例
 */
export function startServer(options = {}) {
  const argv = process.argv.slice(2);
  let cliPort;
  let cliHost;
  let cliDbPath;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port') cliPort = Number(argv[++i]);
    else if (argv[i].startsWith('--port=')) cliPort = Number(argv[i].slice(7));
    else if (argv[i] === '--host') cliHost = argv[++i];
    else if (argv[i].startsWith('--host=')) cliHost = argv[i].slice(7);
    else if (argv[i] === '--db') cliDbPath = argv[++i];
    else if (argv[i].startsWith('--db=')) cliDbPath = argv[i].slice(5);
  }
  const port = options.port ?? cliPort ?? Number(process.env.PORT || 3864);
  const host = options.host ?? cliHost ?? process.env.HOST ?? '127.0.0.1';
  const dbPath = options.dbPath ?? cliDbPath ?? getDefaultDbPath();

  const server = createAppServer({ dbPath });
  server.listen(port, host, () => {
    console.log(`yijing-divination 服务已启动：http://${host}:${port}（SQLite: ${dbPath}）`);
  });
  return server;
}

const isDirectRun = Boolean(process.argv[1]) && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isDirectRun) {
  startServer();
}
