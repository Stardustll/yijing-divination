import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * 校验并规范化桌面端服务器根地址，仅允许 HTTPS 或回环地址上的 HTTP。
 * @param {unknown} value 待校验的地址
 * @param {{ allowEmpty?: boolean }} [options] 是否允许空地址
 * @returns {string} 规范化后的 origin，或允许时的空字符串
 */
export function normalizeClientServerUrl(value, { allowEmpty = false } = {}) {
  if (typeof value !== 'string') throw new Error('服务器地址必须是字符串或 null');
  const input = value.trim();
  if (!input && allowEmpty) return '';
  if (!input || input.includes('?') || input.includes('#')) {
    throw new Error('服务器地址必须是 HTTPS 根地址，且不能包含查询或片段');
  }

  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('服务器地址不是合法 URL');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = hostname === 'localhost' || hostname === '::1'
    || /^127(?:\.\d{1,3}){3}$/.test(hostname)
      && hostname.split('.').slice(1).every((part) => Number(part) <= 255);
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input) || /[\\\s]/.test(input)
      || url.username || url.password || url.search || url.hash || !/^\/+$/u.test(url.pathname)) {
    throw new Error('服务器地址必须是根地址，且不能包含凭据、路径、查询或片段');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
    throw new Error('服务器地址必须使用 HTTPS；HTTP 仅允许回环地址');
  }
  return url.origin;
}

/**
 * 返回与基础数据库相邻的桌面服务器选择配置文件；内存数据库不创建配置文件。
 * @param {string} baseDbPath 基础数据库路径
 * @returns {string|null} 配置文件路径，或内存库对应的 null
 */
export function getClientServerSettingsPath(baseDbPath) {
  return baseDbPath === ':memory:' ? null : `${resolve(baseDbPath)}.client-server.json`;
}

/**
 * 读取已持久化的自定义服务器地址。
 * @param {string|null} settingsPath 配置文件路径
 * @returns {string|null} 自定义服务器地址；null 表示使用发布默认值
 */
export function loadClientServerSettings(settingsPath) {
  if (!settingsPath) return { serverUrl: null, baseServerUrl: null };
  let raw;
  try {
    raw = readFileSync(settingsPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { serverUrl: null, baseServerUrl: null };
    throw error;
  }
  const saved = JSON.parse(raw);
  return {
    serverUrl: saved.serverUrl === null || saved.serverUrl === undefined ? null : normalizeClientServerUrl(saved.serverUrl),
    baseServerUrl: saved.baseServerUrl === null || saved.baseServerUrl === undefined
      ? null
      : String(saved.baseServerUrl).trim().replace(/\/+$/, '')
  };
}

/**
 * 从已有数据库中的桌面归属或同步状态读取原服务器，供旧版本首次迁移配置映射。
 * @param {string} dbPath 基础数据库路径
 * @returns {string|null} 已记录的服务器地址；内存库或无绑定时返回 null
 */
export function getStoredDesktopServerUrl(dbPath) {
  if (dbPath === ':memory:' || !existsSync(dbPath)) return null;
  const sqlite = new DatabaseSync(resolve(dbPath), { readOnly: true });
  try {
    const tables = new Set(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
    if (tables.has('desktop_sync_owner')) {
      const binding = sqlite.prepare('SELECT remote_url FROM desktop_sync_owner WHERE id=1').get();
      if (binding?.remote_url) return String(binding.remote_url).trim().replace(/[/]+$/, '');
    }
    if (tables.has('sync_state')) {
      const state = sqlite.prepare('SELECT remote_url FROM sync_state WHERE id=1').get();
      if (state?.remote_url) return String(state.remote_url).trim().replace(/[/]+$/, '');
    }
    return null;
  } finally {
    sqlite.close();
  }
}

/**
 * 原子持久化服务器选择与原始数据库服务器映射，不保存账号或凭据。
 * @param {string|null} settingsPath 配置文件路径
 * @param {{serverUrl: string|null, baseServerUrl: string}} settings URL 配置
 */
export function saveClientServerSettings(settingsPath, settings) {
  if (!settingsPath) return;
  const tempPath = `${settingsPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  mkdirSync(dirname(settingsPath), { recursive: true });
  writeFileSync(tempPath, `${JSON.stringify(settings)}\n`, { mode: 0o600, flag: 'wx' });
  try {
    renameSync(tempPath, settingsPath);
  } catch (error) {
    unlinkSync(tempPath);
    throw error;
  }
}

/**
 * 为非原始服务器生成稳定的相邻数据库路径，基础数据库始终绑定首次发布的服务器。
 * @param {string} baseDbPath 原数据库路径
 * @param {string} baseServerUrl 首次运行时绑定基础数据库的服务器地址
 * @param {string} serverUrl 当前生效服务器地址
 * @returns {string} 该服务器对应的 SQLite 路径
 */
export function getClientServerDatabasePath(baseDbPath, baseServerUrl, serverUrl) {
  if (serverUrl === baseServerUrl) return baseDbPath;
  if (baseDbPath === ':memory:') return ':memory:';
  const digest = createHash('sha256').update(serverUrl).digest('hex').slice(0, 24);
  return `${resolve(baseDbPath)}.server-${digest}.db`;
}
