#!/usr/bin/env node
/**
 * 易道卷宗跨平台桌面运行版启动器。
 * 自动定位 OS 标准本地持久化 SQLite 路径，启动内嵌本地 HTTP 服务（端口冲突自动回退随机端口），
 * 并以独立桌面应用窗口打开界面（支持 --no-browser / --port / --db 参数供 CI 冒烟与脚本调用）。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../../src/server.mjs';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3864;
const BUNDLED_APP_CONFIG_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'app-config.json');

/**
 * 按当前操作系统规范解析桌面版默认本地 SQLite 数据库路径（支持 CLI --db 与 YIJING_DB_PATH 覆盖）。
 *
 * @param {string} [overridePath] 显式传入的数据库路径
 * @returns {string} 最终 SQLite 数据库文件路径
 */
export function resolveDesktopDbPath(overridePath) {
  const configured = overridePath || process.env.YIJING_DB_PATH;
  if (configured) {
    return configured === ':memory:' ? ':memory:' : resolve(configured);
  }
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(base, 'YijingDivination', 'yijing.db');
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'YijingDivination', 'yijing.db');
  }
  const xdgDataHome = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  return join(xdgDataHome, 'yijing-divination', 'yijing.db');
}

/**
 * 解析桌面启动器命令行参数（支持 --port、--host、--db、--cloud-url、--no-browser）。
 *
 * @param {string[]} argv 命令行参数切片
 * @returns {{ host: string, port: number, dbPath: string, cloudServerUrl: string, openBrowser: boolean }} 解析后的启动配置
 */
function parseLauncherArgs(argv) {
  let cliPort;
  let cliHost;
  let cliDbPath;
  let cliCloudUrl;
  let openBrowser = true;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-browser') openBrowser = false;
    else if (arg === '--port') cliPort = Number(argv[++i]);
    else if (arg.startsWith('--port=')) cliPort = Number(arg.slice(7));
    else if (arg === '--host') cliHost = argv[++i];
    else if (arg.startsWith('--host=')) cliHost = arg.slice(7);
    else if (arg === '--db') cliDbPath = argv[++i];
    else if (arg.startsWith('--db=')) cliDbPath = arg.slice(5);
    else if (arg === '--cloud-url') cliCloudUrl = argv[++i];
    else if (arg.startsWith('--cloud-url=')) cliCloudUrl = arg.slice(12);
  }

  let bundledCloudUrl = '';
  if (!cliCloudUrl && !process.env.YIJING_CLOUD_URL && existsSync(BUNDLED_APP_CONFIG_PATH)) {
    const parsedCfg = JSON.parse(readFileSync(BUNDLED_APP_CONFIG_PATH, 'utf8'));
    bundledCloudUrl = String(parsedCfg?.cloudServerUrl || '').trim();
  }

  const envPort = process.env.PORT !== undefined && process.env.PORT !== '' ? Number(process.env.PORT) : undefined;
  return {
    host: cliHost || process.env.HOST || DEFAULT_HOST,
    port: cliPort !== undefined ? cliPort : (envPort !== undefined ? envPort : DEFAULT_PORT),
    dbPath: resolveDesktopDbPath(cliDbPath),
    cloudServerUrl: String(cliCloudUrl ?? process.env.YIJING_CLOUD_URL ?? bundledCloudUrl).trim().replace(/\/+$/, ''),
    openBrowser
  };
}

/**
 * 监听指定主机与端口；当默认端口被占用时自动回退至端口 0（系统分配可用随机端口），确保桌面版永不因端口冲突启动失败。
 *
 * @param {import('node:http').Server} server HTTP 服务实例
 * @param {string} host 监听主机
 * @param {number} requestedPort 首选端口
 * @returns {Promise<number>} 实际绑定的监听端口
 */
function listenWithPortFallback(server, host, requestedPort) {
  return new Promise((resolvePort, rejectPort) => {
    const onListening = () => {
      server.off('error', onError);
      const addr = server.address();
      resolvePort(typeof addr === 'object' && addr ? addr.port : requestedPort);
    };

    const onError = (err) => {
      if (err?.code === 'EADDRINUSE' && requestedPort !== 0) {
        process.stdout.write(`端口 ${requestedPort} 已被占用，自动切换至系统可用端口...\n`);
        server.listen(0, host);
        return;
      }
      server.off('listening', onListening);
      rejectPort(err);
    };

    server.once('listening', onListening);
    server.on('error', onError);
    server.listen(requestedPort, host);
  });
}

/**
 * 以独立桌面应用窗口打开指定本地 URL（Windows 优先 Edge/Chrome `--app`，macOS 用 `open`，Linux 用 `xdg-open`）。
 *
 * @param {string} url 本地工作台访问地址
 * @returns {void}
 */
export function openDesktopWindow(url) {
  if (process.platform === 'win32') {
    const candidates = [
      join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')
    ];
    const appBrowser = candidates.find((exePath) => exePath && existsSync(exePath));
    if (appBrowser) {
      const child = spawn(appBrowser, [`--app=${url}`, '--new-window'], { detached: true, stdio: 'ignore' });
      child.unref();
      return;
    }
    const fallback = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
    fallback.unref();
    return;
  }

  if (process.platform === 'darwin') {
    const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
    return;
  }

  const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
  child.unref();
}

/**
 * 启动易道卷宗桌面运行版：初始化数据目录、拉起本地服务（runtimeMode: 'desktop'）、注册优雅退出信号并按需弹出桌面窗口。
 *
 * @param {object} [options] 可选编程启动参数
 * @param {string} [options.host] 监听主机
 * @param {number} [options.port] 首选端口
 * @param {string} [options.dbPath] SQLite 数据库路径
 * @param {string} [options.cloudServerUrl] 可选部署预配置云端同步服务器基址
 * @param {boolean} [options.openBrowser] 是否自动打开桌面窗口
 * @returns {Promise<{ server: import('node:http').Server, host: string, port: number, url: string, dbPath: string }>} 运行句柄
 */
export async function launchDesktopApp(options = {}) {
  const parsed = parseLauncherArgs(process.argv.slice(2));
  const host = options.host ?? parsed.host;
  const requestedPort = options.port ?? parsed.port;
  const dbPath = options.dbPath ? resolveDesktopDbPath(options.dbPath) : parsed.dbPath;
  const cloudServerUrl = options.cloudServerUrl ?? parsed.cloudServerUrl;
  const openBrowser = options.openBrowser ?? parsed.openBrowser;

  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const server = createAppServer({
    host,
    port: requestedPort,
    dbPath,
    runtimeMode: 'desktop',
    cloudServerUrl
  });

  const actualPort = await listenWithPortFallback(server, host, requestedPort);
  const url = `http://${host}:${actualPort}`;
  process.stdout.write(`YIJING_DESKTOP_URL=${url}\n`);
  process.stdout.write(`易道卷宗桌面版已启动：${url}（本地数据库：${dbPath}）\n`);

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`收到 ${signal}，正在保存并关闭易道卷宗本地服务...\n`);
    const forceTimer = setTimeout(() => process.exit(0), 3000);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  if (openBrowser) {
    openDesktopWindow(url);
  }

  return { server, host, port: actualPort, url, dbPath };
}

const isDirectRun = Boolean(process.argv[1]) &&
  resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isDirectRun) {
  launchDesktopApp();
}
