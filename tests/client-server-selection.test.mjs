import test from 'node:test';
import assert from 'node:assert/strict';
import { CLIENT_SERVER_KEY, resolveClientServerSettings, saveClientServerOverride, validateClientServerUrl } from '../web/client-server.mjs';

/** 创建用于偏好持久化测试的独立 Storage。 */
function memoryStorage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

test('客户端服务器：Android 采用发行默认、记住用户覆盖并可恢复默认', () => {
  const storage = memoryStorage();
  const options = { platform: 'android-apk', runtimeMode: 'offline', origin: 'https://appassets.androidplatform.net', defaultServerUrl: 'https://publisher.example', storage };
  assert.deepEqual(resolveClientServerSettings(options), {
    editable: true, defaultServerUrl: options.defaultServerUrl, serverUrl: options.defaultServerUrl, customServerUrl: null, usesDefault: true
  });
  assert.equal(saveClientServerOverride('https://selfhost.example:8443/', storage), 'https://selfhost.example:8443');
  assert.equal(resolveClientServerSettings(options).serverUrl, 'https://selfhost.example:8443');
  assert.equal(resolveClientServerSettings({ ...options, defaultServerUrl: 'https://publisher-new.example' }).serverUrl, 'https://selfhost.example:8443');
  saveClientServerOverride(null, storage);
  assert.equal(storage.getItem(CLIENT_SERVER_KEY), null);
  assert.equal(resolveClientServerSettings({ ...options, defaultServerUrl: 'https://publisher-new.example' }).serverUrl, 'https://publisher-new.example');
});

test('浏览器服务器：使用打开页面的 origin，不读取发行或客户端自定义地址', () => {
  for (const runtimeMode of ['web-server', 'cloud-server', 'offline']) {
    const settings = resolveClientServerSettings({ runtimeMode, origin: 'https://opened.example:9443', defaultServerUrl: 'https://publisher.example', storage: { getItem() { throw new Error('browser must not read client override'); } } });
    assert.equal(settings.editable, false);
    assert.equal(settings.serverUrl, 'https://opened.example:9443');
    assert.equal(settings.defaultServerUrl, 'https://opened.example:9443');
  }
});

test('桌面服务器：使用本地服务返回的持久化设置，不读取 Android 偏好', () => {
  const desktopSettings = { defaultServerUrl: 'https://publisher.example', serverUrl: 'https://selfhost.example', customServerUrl: 'https://selfhost.example', usesDefault: false };
  const resolved = resolveClientServerSettings({ runtimeMode: 'desktop', origin: 'http://127.0.0.1:35000', defaultServerUrl: desktopSettings.defaultServerUrl, desktopSettings, storage: { getItem() { throw new Error('desktop must use server-side config'); } } });
  assert.deepEqual(resolved, { editable: true, ...desktopSettings });
});

test('自部署地址：只接受 HTTPS 根地址，本机调试允许回环 HTTP', () => {
  assert.equal(validateClientServerUrl(' https://SelfHost.example:8443/// '), 'https://selfhost.example:8443');
  assert.equal(validateClientServerUrl('http://127.0.0.1:3864/'), 'http://127.0.0.1:3864');
  assert.equal(validateClientServerUrl('http://[::1]:3864'), 'http://[::1]:3864');
  for (const url of ['', 'host.example', 'http://192.168.1.2:3864', 'http://host.example', 'https://host.example/api', 'https://user:pass@host.example', 'https://host.example?x=1', 'https://host.example#x', 'https://host.example?', 'https://host.example\\api', 'file:///tmp/data', 'javascript:alert(1)']) {
    assert.throws(() => validateClientServerUrl(url), undefined, url);
  }
});
