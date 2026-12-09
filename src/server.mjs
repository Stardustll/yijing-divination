import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { castSingleStep } from './core/casting.mjs';
import { divine, exportChartHtml, getHexagramDetail, getMeta } from './core/divine.mjs';
import { createDatabase, getDefaultDbPath } from './db/database.mjs';
import {
  buildSessionCookie,
  extractAuthToken,
  generateSessionToken,
  hashPassword,
  verifyPassword
} from './auth/auth.mjs';
import {
  connectRemoteAccount,
  mergeSyncPayload,
  syncLocalDbWithRemote
} from './sync/sync-engine.mjs';
import {
  detectHarnesses,
  installSkillToHarnesses,
  uninstallSkillFromHarness
} from './installer/harness-installer.mjs';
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
  applyAdminOptimizationProposal,
  applyOptimizationProposal,
  rejectAdminOptimizationProposal,
  rejectOptimizationProposal,
  runAdminTargetedOptimization,
  runStrategyOptimization
} from './ai/optimizer.mjs';

const WEB_DIR = resolve(fileURLToPath(new URL('../web', import.meta.url)));
const DATA_DIR = resolve(fileURLToPath(new URL('./data', import.meta.url)));
const SESSION_MAX_AGE_SEC = 30 * 86400;
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

/**
 * 读取 HTTP POST/PUT/DELETE 请求的 JSON 请求体（限制 4 MB 以支持批量导入与全量同步载荷）。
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
 * 基于请求 Origin 构造支持移动端 APK、独立静态网页与自建同步服务器的 CORS 响应头。
 *
 * @param {import('node:http').IncomingMessage} req HTTP 请求对象
 * @returns {Record<string, string>} CORS 响应头字典
 */
function buildCorsHeaders(req) {
  const origin = req.headers.origin;
  if (origin) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      Vary: 'Origin'
    };
  }
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS'
  };
}

/**
 * 发送带 CORS 头的 JSON 响应。
 *
 * @param {import('node:http').ServerResponse} res HTTP 响应对象
 * @param {number} status HTTP 状态码
 * @param {object} payload 响应体对象
 * @param {Record<string, string>} [extraHeaders={}] 附加响应头（含 CORS / Set-Cookie）
 */
function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...extraHeaders,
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
 * 汇总当前租户生效的 AI 服务接入状态与现代化模型参数（不暴露明文 API Key）。
 *
 * @param {object} db 数据库实例或租户作用域句柄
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
 * 创建易学排盘、多租户 SQLite、账号认证、双向云同步、本机 Harness Skill 安装与 AI 直解 HTTP 服务实例。
 * 支持注入 dbPath（默认 getDefaultDbPath()）、runtimeMode（'web-server' | 'desktop' | 'local-app' | 'cloud-server'）
 * 与部署预配置的 cloudServerUrl（默认读取环境变量 YIJING_CLOUD_URL），并在 server.close() 时优雅关闭数据库。
 *
 * @param {object} [options] 服务配置选项
 * @param {string} [options.dbPath] 可选 SQLite 数据库文件路径
 * @param {'web-server'|'desktop'|'local-app'|'cloud-server'} [options.runtimeMode] 运行模式（默认 web-server；桌面启动器传 desktop；YIJING_SERVER_MODE=cloud 时为 cloud-server）
 * @param {string} [options.cloudServerUrl] 可选部署预配置云端同步服务器基址
 * @returns {import('node:http').Server} Node HTTP Server 实例（附带 server.db、server.runtimeMode 与 server.cloudServerUrl）
 */
export function createAppServer(options = {}) {
  const db = createDatabase(options.dbPath || getDefaultDbPath());
  const rawEnvMode = String(process.env.YIJING_SERVER_MODE || '').trim();
  const envMode = rawEnvMode === 'cloud' || rawEnvMode === 'cloud-server'
    ? 'cloud-server'
    : (rawEnvMode === 'desktop' ? 'desktop' : (rawEnvMode === 'local-app' ? 'local-app' : 'web-server'));
  const runtimeMode = options.runtimeMode || envMode;
  const cloudServerUrl = String(options.cloudServerUrl ?? process.env.YIJING_CLOUD_URL ?? '').trim().replace(/\/+$/, '');

  const server = createServer(async (req, res) => {
    const corsHeaders = buildCorsHeaders(req);
    const method = req.method;
    if (method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = decodeURIComponent(url.pathname);
    const replyJson = (status, payload, extra = {}) => sendJson(res, status, payload, { ...corsHeaders, ...extra });

    const authToken = extractAuthToken(req);
    const authUser = authToken ? db.getSessionUser(authToken) : null;
    const ownerId = authUser ? authUser.id : 'local';
    const scopedDb = db.forOwner(ownerId);

    try {
      // 1. 基础健康检查、元数据与静态卦辞查询
      if (method === 'GET' && pathname === '/api/health') {
        replyJson(200, { ok: true, service: 'yijing-divination', dbPath: db.dbPath, runtimeMode });
        return;
      }
      if (method === 'GET' && pathname === '/api/meta') {
        replyJson(200, {
          ...getMeta(),
          runtimeMode,
          cloudServerUrl,
          auth: { authenticated: Boolean(authUser), user: authUser },
          sync: db.getSyncState(),
          supportsLocalHarnessInstall: runtimeMode !== 'cloud-server',
          feedbackTags: FEEDBACK_TAGS,
          providerPresets: PROVIDER_PRESETS,
          aiPresets: {
            contextWindows: CONTEXT_WINDOW_PRESETS,
            maxOutputs: MAX_OUTPUT_PRESETS,
            reasoningEfforts: REASONING_EFFORT_PRESETS
          },
          immutableLaws: IMMUTABLE_LAWS,
          strategyBounds: STRATEGY_BOUNDS,
          activeStrategy: scopedDb.getActiveStrategy(),
          aiStatus: buildAiStatus(scopedDb)
        });
        return;
      }
      if (method === 'GET' && pathname.startsWith('/api/hexagram/')) {
        const id = pathname.slice('/api/hexagram/'.length);
        replyJson(200, getHexagramDetail(id));
        return;
      }
      if (method === 'POST' && pathname === '/api/cast-step') {
        const body = await readJsonBody(req);
        replyJson(200, castSingleStep(body.method || 'coins', body.linePosition ?? 1, body.seed));
        return;
      }

      // 2. 账号认证与个人资料 API
      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        const email = body.email && String(body.email).trim() ? String(body.email).trim() : null;
        if (username.length < 2 || username.length > 32 || /\s/.test(username)) {
          replyJson(400, { error: '用户名须为 2~32 位非空白字符' });
          return;
        }
        if (password.length < 6) {
          replyJson(400, { error: '密码长度不能少于 6 位' });
          return;
        }
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          replyJson(400, { error: '邮箱格式不正确' });
          return;
        }
        const passwordHash = hashPassword(password);
        const user = db.createUser({
          username,
          email,
          displayName: body.displayName || username,
          passwordHash
        });
        const claimed = body.claimLocalData === true ? db.claimLocalDataToUser(user.id) : null;
        const { token, tokenHash } = generateSessionToken();
        db.createSession(user.id, { tokenHash, deviceLabel: body.deviceLabel || 'web' });
        replyJson(200, { ok: true, user, token, claimed }, { 'Set-Cookie': buildSessionCookie(token, SESSION_MAX_AGE_SEC) });
        return;
      }
      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const account = String(body.account || body.username || body.email || '').trim();
        const password = String(body.password || '');
        const found = db.findUserByAccount(account);
        if (!found || !verifyPassword(password, found.passwordHash)) {
          replyJson(401, { error: '账号或密码错误' });
          return;
        }
        if (found.status !== 'active') {
          replyJson(403, { error: '该账号已被管理员禁用，请联系系统管理员处理' });
          return;
        }
        const claimed = body.claimLocalData === true ? db.claimLocalDataToUser(found.id) : null;
        const { token, tokenHash } = generateSessionToken();
        db.createSession(found.id, { tokenHash, deviceLabel: body.deviceLabel || 'web' });
        const user = db.getUserById(found.id);
        replyJson(200, { ok: true, user, token, claimed }, { 'Set-Cookie': buildSessionCookie(token, SESSION_MAX_AGE_SEC) });
        return;
      }
      if (method === 'POST' && pathname === '/api/auth/logout') {
        if (authToken) db.deleteSession(authToken);
        replyJson(200, { ok: true }, { 'Set-Cookie': buildSessionCookie('', 0) });
        return;
      }
      if (method === 'GET' && pathname === '/api/auth/me') {
        replyJson(200, {
          authenticated: Boolean(authUser),
          user: authUser,
          runtimeMode,
          sync: db.getSyncState()
        });
        return;
      }
      if (method === 'PUT' && pathname === '/api/auth/profile') {
        const body = await readJsonBody(req);
        if (!authUser) {
          const curSync = runtimeMode !== 'cloud-server' ? db.getSyncState({ includeToken: true }) : null;
          if (curSync?.connected && curSync.remoteUrl && curSync.authToken) {
            const remoteRes = await fetch(`${curSync.remoteUrl.replace(/\/+$/, '')}/api/auth/profile`, {
              method: 'PUT',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${curSync.authToken}`
              },
              body: JSON.stringify(body),
              signal: AbortSignal.timeout(15000)
            });
            const remoteData = await remoteRes.json();
            if (!remoteRes.ok) {
              replyJson(remoteRes.status, { error: remoteData.error || '修改资料失败' });
              return;
            }
            if (remoteData.user) db.setSyncState({ user: remoteData.user });
            replyJson(200, remoteData);
            return;
          }
          replyJson(401, { error: '请先登录账号' });
          return;
        }
        let passwordHash;
        if (body.newPassword !== undefined && String(body.newPassword).length > 0) {
          const newPwd = String(body.newPassword);
          if (newPwd.length < 6) {
            replyJson(400, { error: '新密码长度不能少于 6 位' });
            return;
          }
          const fullUser = db.getUserById(authUser.id, { includePasswordHash: true });
          if (!verifyPassword(String(body.currentPassword || ''), fullUser.passwordHash)) {
            replyJson(400, { error: '当前密码不正确' });
            return;
          }
          passwordHash = hashPassword(newPwd);
        }
        if (body.email !== undefined && String(body.email || '').trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email).trim())) {
          replyJson(400, { error: '邮箱格式不正确' });
          return;
        }
        const updated = db.updateUserProfile(authUser.id, {
          displayName: body.displayName,
          email: body.email,
          passwordHash
        });
        replyJson(200, { ok: true, user: updated });
        return;
      }

      // 3. 双向云同步与桌面本地数据库远端同步控制 API
      if (method === 'POST' && pathname === '/api/sync/merge') {
        if (!authUser) {
          replyJson(401, { error: '云端同步需要先登录账号' });
          return;
        }
        const body = await readJsonBody(req);
        replyJson(200, mergeSyncPayload(db, authUser.id, body));
        return;
      }
      if (method === 'GET' && pathname === '/api/sync/status') {
        replyJson(200, { ok: true, runtimeMode, ...db.getSyncState() });
        return;
      }
      if (method === 'POST' && pathname === '/api/sync/connect') {
        if (runtimeMode === 'cloud-server') {
          replyJson(400, { error: '云端服务模式不支持作为本地客户端连接远程同步服务器' });
          return;
        }
        const body = await readJsonBody(req);
        const result = await connectRemoteAccount(db, body);
        replyJson(200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/sync/run') {
        if (runtimeMode === 'cloud-server') {
          replyJson(400, { error: '云端服务模式不支持本地数据库主动同步' });
          return;
        }
        const body = await readJsonBody(req);
        const result = await syncLocalDbWithRemote(db, { syncAiKeys: body.syncAiKeys });
        replyJson(200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/sync/disconnect') {
        const body = await readJsonBody(req);
        const cur = db.getSyncState({ includeToken: true });
        if (cur.connected && cur.remoteUrl && cur.authToken && body.logoutRemote !== false) {
          await fetch(`${cur.remoteUrl.replace(/\/+$/, '')}/api/auth/logout`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${cur.authToken}` },
            signal: AbortSignal.timeout(5000)
          }).catch(() => {});
        }
        const sync = db.clearSyncState();
        replyJson(200, { ok: true, sync });
        return;
      }

      // 4. 本机 AI Harness Skill 检测与一键安装/卸载 API
      if (method === 'GET' && pathname === '/api/skill/harnesses') {
        if (runtimeMode === 'cloud-server') {
          replyJson(200, {
            supported: false,
            reason: '仅桌面/本地运行版支持检测与安装本机 Harness Skill',
            harnesses: []
          });
          return;
        }
        replyJson(200, detectHarnesses({ cwd: process.cwd() }));
        return;
      }
      if (method === 'POST' && pathname === '/api/skill/install') {
        if (runtimeMode === 'cloud-server') {
          replyJson(400, { supported: false, error: '仅桌面/本地运行版支持检测与安装本机 Harness Skill' });
          return;
        }
        const body = await readJsonBody(req);
        const result = installSkillToHarnesses({
          targets: body.targets,
          customDir: body.customDir,
          cwd: process.cwd(),
          runSelfcheck: body.runSelfcheck !== false
        });
        replyJson(200, result);
        return;
      }
      if ((method === 'POST' || method === 'DELETE') && pathname === '/api/skill/uninstall') {
        if (runtimeMode === 'cloud-server') {
          replyJson(400, { supported: false, error: '仅桌面/本地运行版支持卸载本机 Harness Skill' });
          return;
        }
        const body = await readJsonBody(req);
        const targetId = body.targetId || body.target || body.id || url.searchParams.get('targetId') || url.searchParams.get('target') || '';
        const customDir = body.customDir || url.searchParams.get('customDir') || '';
        const result = uninstallSkillFromHarness({ targetId, customDir, cwd: process.cwd() });
        replyJson(200, result);
        return;
      }

      // 5. 排盘与离线卷宗 HTML 导出（云端模式未登录仅允许无状态排盘，本地运行版默认落库至 local）
      if (method === 'POST' && pathname === '/api/divine') {
        const body = await readJsonBody(req);
        const activeStrategy = scopedDb.getActiveStrategy();
        const chart = divine({ ...body, strategy: body.strategy || activeStrategy });
        const canPersist = runtimeMode !== 'cloud-server' || Boolean(authUser);
        const shouldSave = body.save !== false && canPersist;
        if (shouldSave) {
          scopedDb.saveReading(chart, activeStrategy?.id ?? chart.strategy?.id ?? null);
        }
        replyJson(200, { ...chart, saved: shouldSave });
        return;
      }
      if (method === 'POST' && pathname === '/api/export-html') {
        const body = await readJsonBody(req);
        const stored = body?.chartId ? scopedDb.getReading(body.chartId) : null;
        const chartInput = body?.hexagrams ? body : (stored?.chart || body);
        const html = exportChartHtml(chartInput, {
          aiReading: body?.aiReading || null,
          interpretations: body?.interpretations || stored?.interpretations || [],
          verification: body?.verification || stored?.verification || null
        });
        res.writeHead(200, {
          ...corsHeaders,
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html)
        });
        res.end(html);
        return;
      }

      // 云端服务模式对私密持久化数据接口强制要求登录认证
      if (
        runtimeMode === 'cloud-server'
        && !authUser
        && (pathname.startsWith('/api/readings') || pathname === '/api/analytics' || pathname.startsWith('/api/ai/') || pathname.startsWith('/api/strategy/'))
      ) {
        replyJson(401, { error: '云端服务模式请先登录账号' });
        return;
      }

      // 6. SQLite 多租户卦簿、批量迁移、验卦与统计分析 API
      if (method === 'GET' && pathname === '/api/readings') {
        const result = scopedDb.listReadings({
          mode: url.searchParams.get('mode') || undefined,
          category: url.searchParams.get('category') || undefined,
          outcome: url.searchParams.get('outcome') || undefined,
          search: url.searchParams.get('search') || undefined,
          limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 50,
          offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
        });
        replyJson(200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/readings/import') {
        const body = await readJsonBody(req);
        const items = Array.isArray(body) ? body : (body.items || body.readings);
        replyJson(200, scopedDb.importReadings(items));
        return;
      }
      const verifyMatch = pathname.match(/^\/api\/readings\/([^/]+)\/verify$/);
      if (method === 'PUT' && verifyMatch) {
        const chartId = verifyMatch[1];
        const body = await readJsonBody(req);
        const timingMatch = body.timingMatch === 'on_time' ? 'exact' : body.timingMatch;
        const verification = scopedDb.upsertVerification(chartId, { ...body, timingMatch });
        const analytics = scopedDb.getVerificationAnalytics();
        replyJson(200, {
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
          const detail = scopedDb.getReading(chartId);
          if (!detail) {
            replyJson(404, { error: `未找到对应卦盘记录: ${chartId}` });
            return;
          }
          replyJson(200, detail);
          return;
        }
        if (method === 'DELETE') {
          const result = scopedDb.deleteReading(chartId);
          if (!result.deleted) {
            replyJson(404, { error: `未找到对应卦盘记录: ${chartId}` });
            return;
          }
          replyJson(200, result);
          return;
        }
      }
      if (method === 'GET' && pathname === '/api/analytics') {
        replyJson(200, scopedDb.getVerificationAnalytics());
        return;
      }

      // 7. AI 服务配置、连通性探测与实时流式/同步直接解卦 API
      if (method === 'GET' && pathname === '/api/ai/configs') {
        const items = scopedDb.listAiConfigs();
        replyJson(200, {
          items,
          configs: items,
          presets: PROVIDER_PRESETS,
          aiPresets: {
            contextWindows: CONTEXT_WINDOW_PRESETS,
            maxOutputs: MAX_OUTPUT_PRESETS,
            reasoningEfforts: REASONING_EFFORT_PRESETS
          },
          aiStatus: buildAiStatus(scopedDb)
        });
        return;
      }
      if (method === 'POST' && pathname === '/api/ai/configs') {
        const body = await readJsonBody(req);
        const config = scopedDb.upsertAiConfig(body);
        const items = scopedDb.listAiConfigs();
        replyJson(200, { config, items, aiStatus: buildAiStatus(scopedDb) });
        return;
      }
      const aiActivateMatch = pathname.match(/^\/api\/ai\/configs\/(\d+)\/activate$/);
      if (method === 'POST' && aiActivateMatch) {
        const config = scopedDb.activateAiConfig(Number(aiActivateMatch[1]));
        const items = scopedDb.listAiConfigs();
        replyJson(200, { config, items, aiStatus: buildAiStatus(scopedDb) });
        return;
      }
      const aiDeleteMatch = pathname.match(/^\/api\/ai\/configs\/(\d+)$/);
      if (method === 'DELETE' && aiDeleteMatch) {
        const result = scopedDb.deleteAiConfig(Number(aiDeleteMatch[1]));
        if (!result.deleted) {
          replyJson(404, { error: `未找到 AI 配置 ID: ${aiDeleteMatch[1]}` });
          return;
        }
        const items = scopedDb.listAiConfigs();
        replyJson(200, { ...result, items, aiStatus: buildAiStatus(scopedDb) });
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
        const targetConfig = resolveActiveAiConfig(scopedDb, overrideTarget);
        const result = await fetchProviderModels(targetConfig);
        replyJson(200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/ai/test') {
        const body = await readJsonBody(req);
        const hasOverride = body && (body.id || body.configId || body.provider || body.baseUrl || body.model || body.name);
        const overrideTarget = hasOverride
          ? (body.id || body.configId ? (body.provider || body.baseUrl || body.model ? { ...body, id: body.id ?? body.configId } : (body.id ?? body.configId)) : body)
          : undefined;
        const targetConfig = resolveActiveAiConfig(scopedDb, overrideTarget);
        const result = await testAiConnection(targetConfig);
        replyJson(200, result);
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
            ...corsHeaders,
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

          const activeStrategy = scopedDb.getActiveStrategy();
          const aiStatus = buildAiStatus(scopedDb);
          const resolvedTarget = resolveActiveAiConfig(scopedDb, aiConfigOverride);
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
            const result = await interpretReading(scopedDb, {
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

        const result = await interpretReading(scopedDb, {
          chartId: body.chartId,
          chart: body.chart,
          followUpQuestion: body.followUpQuestion || '',
          aiConfigOverride,
          allowLocalFallback: Boolean(body.allowLocalFallback),
          stream: false
        });
        replyJson(200, formatInterpretResult(result));
        return;
      }

      // 8. 策略版本管控与基于本地验卦反馈的 AI 自优化 API
      if (method === 'GET' && pathname === '/api/strategy/current') {
        replyJson(200, {
          strategy: scopedDb.getActiveStrategy(),
          immutableLaws: IMMUTABLE_LAWS,
          bounds: STRATEGY_BOUNDS,
          defaultConfig: DEFAULT_STRATEGY_CONFIG
        });
        return;
      }
      if (method === 'PUT' && pathname === '/api/strategy/current') {
        const body = await readJsonBody(req);
        const current = scopedDb.getActiveStrategy();
        const patchObj = body.patch || body.config || body;
        const validated = validateAndClampStrategyPatch(current.config, patchObj);
        const diff = computeStrategyDiff(current.config, validated.config);
        if (diff.length === 0) {
          replyJson(200, {
            strategy: current,
            diff,
            warnings: validated.warnings,
            clampedFields: validated.clampedFields,
            unchanged: true
          });
          return;
        }
        const created = scopedDb.createStrategyVersion({
          name: body.name || `手工微调策略 v${Math.max(...scopedDb.listStrategies().map((s) => s.version), 0) + 1}`,
          config: validated.config,
          changeSummary: body.changeSummary || `手工调整 ${diff.length} 项策略参数`,
          rationale: body.rationale || '用户基于本地使用与验卦体验手工微调策略配置',
          evidenceChartIds: Array.isArray(body.evidenceChartIds) ? body.evidenceChartIds : [],
          createdBy: 'user',
          parentVersionId: current.id,
          activate: true
        });
        replyJson(200, {
          strategy: created,
          diff,
          warnings: validated.warnings,
          clampedFields: validated.clampedFields,
          unchanged: false
        });
        return;
      }
      if (method === 'GET' && pathname === '/api/strategy/versions') {
        const versions = scopedDb.listStrategies();
        replyJson(200, { items: versions, versions, activeStrategy: scopedDb.getActiveStrategy() });
        return;
      }
      const stratActivateMatch = pathname.match(/^\/api\/strategy\/versions\/(\d+)\/activate$/);
      if (method === 'POST' && stratActivateMatch) {
        const strategy = scopedDb.activateStrategyVersion(Number(stratActivateMatch[1]));
        const versions = scopedDb.listStrategies();
        replyJson(200, { strategy, versions });
        return;
      }
      if (method === 'GET' && pathname === '/api/strategy/optimizations') {
        const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 30;
        const items = scopedDb.listOptimizationRuns(limit);
        replyJson(200, { items, runs: items });
        return;
      }
      if (method === 'POST' && pathname === '/api/strategy/optimize') {
        const body = await readJsonBody(req);
        const result = await runStrategyOptimization(scopedDb, {
          triggerType: body.triggerType || 'manual',
          apply: Boolean(body.apply),
          preferAi: body.preferAi !== false,
          focusNote: body.focusNote || '',
          aiConfigOverride: body.aiConfigId ?? body.aiConfig
        });
        replyJson(200, result);
        return;
      }
      const optApplyMatch = pathname.match(/^\/api\/strategy\/optimizations\/(\d+)\/apply$/);
      if (method === 'POST' && optApplyMatch) {
        const result = applyOptimizationProposal(scopedDb, Number(optApplyMatch[1]));
        replyJson(200, { ...result, versions: scopedDb.listStrategies() });
        return;
      }
      const optRejectMatch = pathname.match(/^\/api\/strategy\/optimizations\/(\d+)\/reject$/);
      if (method === 'POST' && optRejectMatch) {
        replyJson(200, rejectOptimizationProposal(scopedDb, Number(optRejectMatch[1])));
        return;
      }

      // 8.5 管理员后台 RBAC 鉴权、用户/数据管理与选定用户样本定向策略更新 API
      if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
        if (!authUser) {
          replyJson(401, { error: '请先使用管理员账号登录' });
          return;
        }
        if (authUser.role !== 'admin' || authUser.status !== 'active') {
          replyJson(403, { error: '无权访问管理后台，仅限活跃管理员操作' });
          return;
        }

        if (method === 'GET' && pathname === '/api/admin/overview') {
          replyJson(200, db.getAdminOverview());
          return;
        }
        if (method === 'GET' && pathname === '/api/admin/users') {
          const users = db.listUsersAdmin({
            search: url.searchParams.get('search') || undefined,
            role: url.searchParams.get('role') || undefined,
            status: url.searchParams.get('status') || undefined
          });
          replyJson(200, { items: users, users, total: users.length });
          return;
        }
        if (method === 'POST' && pathname === '/api/admin/users') {
          const body = await readJsonBody(req);
          const user = db.adminCreateUser(body);
          replyJson(200, { ok: true, user });
          return;
        }
        const adminUserDataMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/data$/);
        if (method === 'GET' && adminUserDataMatch) {
          const userId = adminUserDataMatch[1];
          const user = db.getUserById(userId);
          if (!user) {
            replyJson(404, { error: `未找到用户账号: ${userId}` });
            return;
          }
          const readingsRes = db.listReadings({ ownerId: userId, limit: 200, offset: 0 });
          replyJson(200, {
            user,
            readings: readingsRes.items,
            readingsTotal: readingsRes.total,
            analytics: db.getVerificationAnalytics(userId),
            activeStrategy: db.getActiveStrategy(userId),
            strategies: db.listStrategies(userId)
          });
          return;
        }
        const adminUserMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
        if (adminUserMatch) {
          const userId = adminUserMatch[1];
          if (method === 'PUT') {
            const body = await readJsonBody(req);
            const user = db.adminUpdateUser(userId, body, { operatorId: authUser.id });
            replyJson(200, { ok: true, user });
            return;
          }
          if (method === 'DELETE') {
            const result = db.adminDeleteUser(userId, { operatorId: authUser.id });
            replyJson(200, { ok: true, ...result });
            return;
          }
        }
        if (method === 'GET' && pathname === '/api/admin/readings') {
          const onlyVerifiedParam = url.searchParams.get('onlyVerified');
          const result = db.listReadingsAdmin({
            userIds: url.searchParams.get('userIds') || undefined,
            chartIds: url.searchParams.get('chartIds') || undefined,
            mode: url.searchParams.get('mode') || undefined,
            category: url.searchParams.get('category') || undefined,
            outcome: url.searchParams.get('outcome') || undefined,
            onlyVerified: onlyVerifiedParam === 'true' || onlyVerifiedParam === '1',
            search: url.searchParams.get('search') || undefined,
            limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 50,
            offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : 0
          });
          replyJson(200, result);
          return;
        }
        const adminVerifyMatch = pathname.match(/^\/api\/admin\/readings\/([^/]+)\/verify$/);
        if (method === 'PUT' && adminVerifyMatch) {
          const chartId = adminVerifyMatch[1];
          const body = await readJsonBody(req);
          const timingMatch = body.timingMatch === 'on_time' ? 'exact' : body.timingMatch;
          const verification = db.adminUpsertVerification(chartId, body.ownerId || null, {
            ...body,
            timingMatch
          });
          replyJson(200, { ok: true, verification });
          return;
        }
        const adminReadingMatch = pathname.match(/^\/api\/admin\/readings\/([^/]+)$/);
        if (adminReadingMatch) {
          const chartId = adminReadingMatch[1];
          const targetOwnerId = url.searchParams.get('ownerId') || null;
          if (method === 'GET') {
            const detail = db.getReadingAdmin(chartId, targetOwnerId);
            if (!detail) {
              replyJson(404, { error: `未找到对应卦盘记录: ${chartId}` });
              return;
            }
            replyJson(200, detail);
            return;
          }
          if (method === 'DELETE') {
            const result = db.adminDeleteReading(chartId, targetOwnerId);
            if (!result.deleted) {
              replyJson(404, { error: `未找到对应卦盘记录: ${chartId}` });
              return;
            }
            replyJson(200, { ok: true, ...result });
            return;
          }
        }
        if (method === 'GET' && pathname === '/api/admin/strategy/optimizations') {
          const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 50;
          const items = db.listAdminOptimizationRuns(limit);
          replyJson(200, { items, runs: items, globalStrategy: db.getGlobalDefaultStrategy() });
          return;
        }
        if (method === 'POST' && pathname === '/api/admin/strategy/optimize') {
          const body = await readJsonBody(req);
          const result = await runAdminTargetedOptimization(db, {
            adminUserId: authUser.id,
            userIds: body.userIds,
            chartIds: body.chartIds,
            targetScope: body.targetScope || 'global_default',
            apply: Boolean(body.apply),
            preferAi: body.preferAi !== false,
            focusNote: body.focusNote || '',
            aiConfigOverride: body.aiConfigId ?? body.aiConfig
          });
          replyJson(200, result);
          return;
        }
        const adminOptApplyMatch = pathname.match(/^\/api\/admin\/strategy\/optimizations\/(\d+)\/apply$/);
        if (method === 'POST' && adminOptApplyMatch) {
          const body = await readJsonBody(req);
          const result = applyAdminOptimizationProposal(db, Number(adminOptApplyMatch[1]), {
            targetScope: body.targetScope,
            userIds: body.userIds
          });
          replyJson(200, { ok: true, ...result, globalStrategy: db.getGlobalDefaultStrategy() });
          return;
        }
        const adminOptRejectMatch = pathname.match(/^\/api\/admin\/strategy\/optimizations\/(\d+)\/reject$/);
        if (method === 'POST' && adminOptRejectMatch) {
          const result = rejectAdminOptimizationProposal(db, Number(adminOptRejectMatch[1]));
          replyJson(200, { ok: true, ...result });
          return;
        }

        replyJson(404, { error: 'Not Found', path: pathname });
        return;
      }

      // 9. 托管静态 /data/*.json（供纯浏览器离线排盘引擎加载经文与干支规则）与 web/ 静态资源
      if (method === 'GET' && pathname.startsWith('/data/')) {
        const relData = pathname.slice('/data/'.length);
        const fullDataPath = resolve(DATA_DIR, normalize(relData));
        if (fullDataPath.startsWith(DATA_DIR) && extname(fullDataPath).toLowerCase() === '.json' && existsSync(fullDataPath) && statSync(fullDataPath).isFile()) {
          const content = readFileSync(fullDataPath);
          res.writeHead(200, {
            ...corsHeaders,
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': content.length
          });
          res.end(content);
          return;
        }
      }
      if (method === 'GET' && !pathname.startsWith('/api/')) {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const fullPath = resolve(WEB_DIR, normalize(relPath));
        if (fullPath.startsWith(WEB_DIR) && existsSync(fullPath) && statSync(fullPath).isFile()) {
          const content = readFileSync(fullPath);
          const ext = extname(fullPath).toLowerCase();
          const mime = MIME_TYPES[ext] || 'application/octet-stream';
          const cacheHeaders = relPath === 'sw.js' ? { 'Cache-Control': 'no-cache' } : {};
          res.writeHead(200, {
            ...corsHeaders,
            ...cacheHeaders,
            'Content-Type': mime,
            'Content-Length': content.length
          });
          res.end(content);
          return;
        }
      }

      replyJson(404, { error: 'Not Found', path: pathname });
    } catch (err) {
      const msg = err.message || '请求处理失败';
      const status = msg.includes('已被注册') || msg.includes('已被其他账号使用')
        ? 409
        : (msg.includes('未找到')
          ? 404
          : (msg.includes('无权')
            ? 403
            : (msg.includes('请先登录') || msg.includes('会话已过期') ? 401 : 400)));
      if (!res.headersSent) {
        replyJson(status, { error: msg });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  server.db = db;
  server.runtimeMode = runtimeMode;
  server.cloudServerUrl = cloudServerUrl;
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
 * 解析端口、主机、运行模式、云端同步地址与数据库路径并启动 HTTP 服务（默认 127.0.0.1:3864，模式 web-server）。
 *
 * @param {object} [options] 启动配置
 * @param {number} [options.port] 监听端口
 * @param {string} [options.host] 监听主机
 * @param {string} [options.dbPath] 可选 SQLite 数据库文件路径
 * @param {'web-server'|'desktop'|'local-app'|'cloud-server'} [options.runtimeMode] 可选服务运行模式
 * @param {string} [options.cloudServerUrl] 可选预配置云端服务器地址
 * @returns {import('node:http').Server} 运行中的服务实例
 */
export function startServer(options = {}) {
  const argv = process.argv.slice(2);
  let cliPort;
  let cliHost;
  let cliDbPath;
  let cliMode;
  let cliCloudUrl;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port') cliPort = Number(argv[++i]);
    else if (argv[i].startsWith('--port=')) cliPort = Number(argv[i].slice(7));
    else if (argv[i] === '--host') cliHost = argv[++i];
    else if (argv[i].startsWith('--host=')) cliHost = argv[i].slice(7);
    else if (argv[i] === '--db') cliDbPath = argv[++i];
    else if (argv[i].startsWith('--db=')) cliDbPath = argv[i].slice(5);
    else if (argv[i] === '--mode') cliMode = argv[++i];
    else if (argv[i].startsWith('--mode=')) cliMode = argv[i].slice(7);
    else if (argv[i] === '--cloud-url') cliCloudUrl = argv[++i];
    else if (argv[i].startsWith('--cloud-url=')) cliCloudUrl = argv[i].slice(12);
  }
  const port = options.port ?? cliPort ?? Number(process.env.PORT || 3864);
  const host = options.host ?? cliHost ?? process.env.HOST ?? '127.0.0.1';
  const dbPath = options.dbPath ?? cliDbPath ?? getDefaultDbPath();
  const normalizedCliMode = cliMode === 'cloud' || cliMode === 'cloud-server'
    ? 'cloud-server'
    : (cliMode === 'desktop'
      ? 'desktop'
      : (cliMode === 'local-app'
        ? 'local-app'
        : (cliMode === 'web' || cliMode === 'web-server' ? 'web-server' : undefined)));
  const rawEnvMode = String(process.env.YIJING_SERVER_MODE || '').trim();
  const envMode = rawEnvMode === 'cloud' || rawEnvMode === 'cloud-server'
    ? 'cloud-server'
    : (rawEnvMode === 'desktop' ? 'desktop' : (rawEnvMode === 'local-app' ? 'local-app' : 'web-server'));
  const runtimeMode = options.runtimeMode ?? normalizedCliMode ?? envMode;
  const cloudServerUrl = options.cloudServerUrl ?? cliCloudUrl;

  const server = createAppServer({ dbPath, runtimeMode, cloudServerUrl });
  server.listen(port, host, () => {
    console.log(`yijing-divination 服务已启动：http://${host}:${port}（模式: ${runtimeMode}，SQLite: ${dbPath}）`);
  });
  return server;
}

const isDirectRun = Boolean(process.argv[1]) && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isDirectRun) {
  startServer();
}
