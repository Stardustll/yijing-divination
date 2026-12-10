import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Return an injective Android versionCode within the shared MSI/Android version range. */
export function versionCode(version) {
  if (typeof version !== 'string' || !/^(0|[1-9]\d{0,2})\.(0|[1-9]\d?)\.(0|[1-9]\d?)$/.test(version) || /\s/.test(version)) {
    throw new Error('版本号必须为规范的 MAJOR.MINOR.PATCH');
  }
  const [major, minor, patch] = version.split('.').map(Number);
  const code = major * 10000 + minor * 100 + patch;
  if (major > 255 || !code) throw new Error('发行版本超出 MSI/Android 共享范围');
  return code;
}

/** Validate a public build-time origin before writing it to an output file or bundled config. */
export function cloudOrigin(value, { local = false } = {}) {
  if (value === '') return '';
  if (typeof value !== 'string' || /[\s\x00-\x1f\x7f\\?#@%]/u.test(value) || !/^https?:\/\/[^/]+\/*$/u.test(value)) {
    throw new Error('云地址必须是无凭据、路径、查询或片段的 HTTPS 源');
  }
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(local && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('云地址需要 HTTPS；本地调试仅允许回环 HTTP');
  }
  return url.origin;
}

/** Resolve explicit offline-only releases; a missing URL must not silently disable account sync. */
export function releaseCloudOrigin(url, offlineOnly) {
  if (offlineOnly) return '';
  const origin = cloudOrigin(url);
  if (!origin) throw new Error('联网发行必须设置 RELEASE_CLOUD_URL / cloud_url；纯离线发行须显式选择 offline_only');
  return origin;
}

/** Bind the checked-out source and the remote lightweight or annotated tag to the event commit. */
export function verifyRelease({ version, inputVersion = '', ref, sha, cloudUrl = '', cwd = '.' }) {
  const code = versionCode(version);
  const tag = 'v' + version;
  if ((inputVersion && inputVersion !== version) || ref !== 'refs/tags/' + tag) {
    throw new Error('发行必须选择与 package.json 和输入版本一致的现有 tag');
  }
  const origin = cloudOrigin(cloudUrl);
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  const refs = execFileSync('git', ['ls-remote', '--exit-code', 'origin', ref, ref + '^{}'], { cwd, encoding: 'utf8' });
  const remote = new Map(refs.trim().split(/\r?\n/).map(line => line.split('\t').reverse()));
  if (head !== sha || (remote.get(ref + '^{}') ?? remote.get(ref)) !== head) {
    throw new Error('远端标签、事件 SHA 和构建提交不一致');
  }
  return { version, tag, commit: head, version_code: code, cloud_url: origin };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const meta = verifyRelease({
    version: JSON.parse(readFileSync('package.json', 'utf8')).version,
    inputVersion: process.env.INPUT_VERSION,
    ref: process.env.GITHUB_REF,
    sha: process.env.GITHUB_SHA,
    cloudUrl: releaseCloudOrigin(process.env.INPUT_CLOUD_URL || '', process.env.OFFLINE_ONLY === 'true')
  });
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(meta).map(([k, v]) => k + '=' + v + '\n').join(''));
}
