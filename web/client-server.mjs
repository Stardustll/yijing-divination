export const CLIENT_SERVER_KEY = 'yijing_client_server_v1';

/**
 * 校验客户端自部署服务根地址，正式连接使用 HTTPS，本机调试允许回环 HTTP。
 * @param {string} value 用户输入的服务地址。
 * @returns {string} 规范化后的 origin。
 */
export function validateClientServerUrl(value) {
  const raw = String(value || '').trim();
  if (!raw || !URL.canParse(raw)) throw new Error('请输入完整服务器地址，例如 https://yijing.example.com');
  const url = new URL(raw);
  if (!/^https?:\/\//i.test(raw) || /[\s\\]/.test(raw)
      || url.username || url.password || url.search || url.hash || /[?#]/.test(raw) || !/^\/*$/.test(url.pathname)) {
    throw new Error('请填写服务器根地址，不要附加 /api、路径、账号、查询参数或片段');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new Error('服务器需要 HTTPS；本机调试可使用回环 HTTP 地址');
  }
  return url.origin;
}

/**
 * 解析运行端的服务器选择；普通浏览器始终使用当前站点，不读取客户端覆盖值。
 * @param {object} options 平台、运行模式、发行默认配置与存储。
 * @returns {{editable:boolean, defaultServerUrl:string, serverUrl:string, customServerUrl:string|null, usesDefault:boolean}} 当前设置。
 */
export function resolveClientServerSettings({ platform, runtimeMode, origin, defaultServerUrl = '', desktopSettings, storage = globalThis.localStorage }) {
  const desktop = runtimeMode === 'desktop' || runtimeMode === 'local-app';
  if (desktop) {
    return { editable: true, defaultServerUrl, serverUrl: defaultServerUrl, customServerUrl: null, usesDefault: true, ...desktopSettings };
  }
  if (platform !== 'android-apk') {
    return { editable: false, defaultServerUrl: origin, serverUrl: origin, customServerUrl: null, usesDefault: true };
  }
  const raw = storage.getItem(CLIENT_SERVER_KEY);
  const customServerUrl = raw === null ? null : validateClientServerUrl(JSON.parse(raw).serverUrl);
  return { editable: true, defaultServerUrl, serverUrl: customServerUrl ?? defaultServerUrl, customServerUrl, usesDefault: customServerUrl === null };
}

/**
 * 保存 Android 客户端的地址覆盖；null 删除覆盖值，恢复随发行包配置的默认地址。
 * @param {string|null} serverUrl 服务器地址或恢复默认标记。
 * @param {Storage} [storage] 客户端本地存储。
 * @returns {string|null} 保存后的地址。
 */
export function saveClientServerOverride(serverUrl, storage = globalThis.localStorage) {
  if (serverUrl === null) {
    storage.removeItem(CLIENT_SERVER_KEY);
    return null;
  }
  const normalized = validateClientServerUrl(serverUrl);
  storage.setItem(CLIENT_SERVER_KEY, JSON.stringify({ serverUrl: normalized }));
  return normalized;
}
