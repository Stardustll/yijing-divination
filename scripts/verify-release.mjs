#!/usr/bin/env node
/**
 * @fileoverview 发布版本一致性校验（零第三方依赖，仅 node:fs / node:path）。
 *
 * 覆盖 AGENTS.md「版本管理与发版」列出的全部位置：
 * 1. 11 个 package.json（根目录 + 6 个 packages/* + 4 个 apps/*）
 * 2. apps/desktop/src-tauri/tauri.conf.json、Cargo.toml、Cargo.lock（yijing-divination-desktop 条目）
 * 3. apps/server/src/app.ts（健康探针与 OpenAPI 版本）
 * 4. apps/web/public/sw.js（CACHE_NAME）
 * 5. 四端宿主默认 appVersion（memoryHost / webHost / desktopHost / mobileHost）
 * 6. CHANGELOG.md 对应版本段与 README.md 版本说明
 * 7. 各包 package.json 的 main / types / exports 目标文件已在 dist 构建产物中存在
 *
 * 用法：
 *   node scripts/verify-release.mjs                     # 以根 package.json 为基准校验一致性
 *   node scripts/verify-release.mjs 2.1.1               # 额外要求基准版本等于 2.1.1（v 前缀会被去掉）
 *   node scripts/verify-release.mjs --expect=2.1.1      # 同上
 *   EXPECTED_VERSION=2.1.1 node scripts/verify-release.mjs
 *   node scripts/verify-release.mjs --skip-dist         # 跳过 dist 产物检查（未构建时使用）
 *   node scripts/verify-release.mjs --github-output     # 校验通过后写入 GITHUB_OUTPUT（version / version_code / tag / commit / build_time）
 */
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 全部 workspace 包（6 个 packages/* + 4 个 apps/*）。 */
const WORKSPACE_PACKAGES = [
  'packages/core',
  'packages/contracts',
  'packages/ui',
  'packages/ai',
  'packages/sync',
  'packages/app-features',
  'apps/server',
  'apps/web',
  'apps/desktop',
  'apps/mobile',
];

/** 四端宿主目录与期望的默认 appVersion 来源文件。 */
const HOST_TARGETS = [
  { name: 'memoryHost', dir: 'packages/app-features/src/host', file: 'packages/app-features/src/host/memoryHost.ts' },
  { name: 'webHost', dir: 'apps/web/src/host', file: 'apps/web/src/host/webHost.ts' },
  { name: 'desktopHost', dir: 'apps/desktop/src/host', file: 'apps/desktop/src/host/desktopHost.ts' },
  { name: 'mobileHost', dir: 'apps/mobile/src/host', file: 'apps/mobile/src/host/mobileHost.ts' },
];

/** 三段无前导零语义化版本（与 release.yml 的 Android versionCode 约束一致）。 */
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const results = [];

/**
 * 记录一条校验结果。
 * @param {boolean} ok 是否通过
 * @param {string} label 检查项名称
 * @param {string} detail 说明或失败原因
 */
function record(ok, label, detail) {
  results.push({ ok, label, detail });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${label}${detail ? ` — ${detail}` : ''}`);
}

/**
 * 读取仓库相对路径文本文件。
 * @param {string} rel 仓库根相对路径
 * @returns {string} 文件内容
 */
function readText(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

/**
 * 解析命令行参数：位置参数或 --expect=<v> 或 EXPECTED_VERSION 作为期望版本，--skip-dist 跳过产物检查，--github-output 输出元信息。
 * @returns {{ expected: string | null, skipDist: boolean, githubOutput: boolean }} 解析结果
 */
function parseArgs() {
  let expected = process.env.EXPECTED_VERSION ? process.env.EXPECTED_VERSION.trim() : null;
  let skipDist = false;
  let githubOutput = false;
  for (const arg of process.argv.slice(2)) {
    if (arg === '--skip-dist') {
      skipDist = true;
    } else if (arg === '--github-output') {
      githubOutput = true;
    } else if (arg.startsWith('--expect=')) {
      expected = arg.slice('--expect='.length).trim();
    } else if (!arg.startsWith('-')) {
      expected = arg.trim();
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  if (expected) expected = expected.replace(/^v/, '');
  return { expected, skipDist, githubOutput };
}

/**
 * 递归收集 package.json exports 中的相对目标路径（支持字符串与 types/import/development 等嵌套对象）。
 * @param {unknown} value exports 节点
 * @param {string[]} out 收集结果
 */
function collectExportTargets(value, out) {
  if (typeof value === 'string') {
    if (value.startsWith('./')) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectExportTargets(item, out);
    return;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectExportTargets(item, out);
  }
}

/**
 * 递归扫描目录下所有 .ts 文件，寻找 `appVersion ?? '<version>'` 默认值（兼容默认值下沉到共享模块后的写法）。
 * @param {string} dir 仓库根相对目录
 * @returns {string[]} 匹配到的版本号列表
 */
function scanHostDefaults(dir) {
  const found = [];
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...scanHostDefaults(rel));
    } else if (entry.name.endsWith('.ts')) {
      const text = readText(rel);
      for (const match of text.matchAll(/appVersion\s*\?\?\s*['"]([^'"]+)['"]/g)) found.push(match[1]);
    }
  }
  return found;
}

const { expected, skipDist, githubOutput } = parseArgs();

// 1. 根 package.json 作为版本基准
const rootPkg = JSON.parse(readText('package.json'));
const version = String(rootPkg.version ?? '').trim();
const formatOk = VERSION_RE.test(version);
record(formatOk, '根 package.json 版本格式', `version=${version}（期望三段无前导零语义化版本）`);

let rangeOk = false;
let versionCode = 0;
if (formatOk) {
  const [major, minor, patch] = version.split('.').map(Number);
  versionCode = major * 10000 + minor * 100 + patch;
  rangeOk = major <= 255 && minor < 100 && patch < 100 && versionCode !== 0;
  record(rangeOk, 'Android versionCode 取值范围', `versionCode=${versionCode}（major<=255, minor<100, patch<100, 非 0.0.0）`);
}

if (expected) {
  record(version === expected, '期望版本比对', `期望 ${expected}，实际 ${version}`);
}

const tag = `v${version}`;
if (process.env.GITHUB_REF_TYPE === 'tag') {
  record(
    process.env.GITHUB_REF_NAME === tag,
    'Git 标签版本比对',
    `标签 ${process.env.GITHUB_REF_NAME}，期望 ${tag}`,
  );
}

// 2. 11 个 package.json
const packageVersions = [['package.json', version]];
for (const pkgDir of WORKSPACE_PACKAGES) {
  const rel = `${pkgDir}/package.json`;
  const pkg = JSON.parse(readText(rel));
  packageVersions.push([rel, String(pkg.version ?? '').trim()]);
}
const mismatchedPackages = packageVersions.filter(([, v]) => v !== version);
record(
  mismatchedPackages.length === 0,
  `package.json 版本一致性（${packageVersions.length} 个）`,
  mismatchedPackages.length === 0
    ? packageVersions.map(([rel]) => rel).join(', ')
    : mismatchedPackages.map(([rel, v]) => `${rel}=${v} != ${version}`).join('; '),
);

// 3. tauri.conf.json / Cargo.toml / Cargo.lock
const tauriConf = JSON.parse(readText('apps/desktop/src-tauri/tauri.conf.json'));
record(
  String(tauriConf.version ?? '').trim() === version,
  'apps/desktop/src-tauri/tauri.conf.json',
  `version=${tauriConf.version}`,
);

const cargoToml = readText('apps/desktop/src-tauri/Cargo.toml');
const cargoPackageSection = cargoToml.split(/^\[/m).find((section) => section.startsWith('package]')) ?? '';
const cargoTomlMatch = cargoPackageSection.match(/^version\s*=\s*"([^"]+)"/m);
record(
  Boolean(cargoTomlMatch) && cargoTomlMatch[1] === version,
  'apps/desktop/src-tauri/Cargo.toml [package] version',
  `version=${cargoTomlMatch?.[1] ?? '(未找到)'}`,
);

const cargoLock = readText('apps/desktop/src-tauri/Cargo.lock');
const cargoLockMatch = cargoLock.match(
  /\[\[package\]\]\s*\nname = "yijing-divination-desktop"\s*\nversion = "([^"]+)"/,
);
record(
  Boolean(cargoLockMatch) && cargoLockMatch[1] === version,
  'apps/desktop/src-tauri/Cargo.lock yijing-divination-desktop 条目',
  `version=${cargoLockMatch?.[1] ?? '(未找到)'}`,
);

// 4. 服务端健康探针与 OpenAPI 版本（app.ts 中所有 `version: '...'` 均需一致）
const appTs = readText('apps/server/src/app.ts');
const appVersions = [...appTs.matchAll(/version:\s*'([^']+)'/g)].map((m) => m[1]);
const appVersionLines = [...appTs.matchAll(/version:\s*'([^']+)'/g)].map((m) => {
  const line = appTs.slice(0, m.index).split('\n').length;
  return `L${line}=${m[1]}`;
});
record(
  appVersions.length >= 2 && appVersions.every((v) => v === version),
  `apps/server/src/app.ts 健康探针与 OpenAPI 版本（${appVersions.length} 处）`,
  appVersionLines.join(', ') || '(未找到 version 字面量)',
);

// 5. Service Worker CACHE_NAME
const swJs = readText('apps/web/public/sw.js');
const swMatch = swJs.match(/CACHE_NAME\s*=\s*CACHE_PREFIX\s*\+\s*'([^']+)'/) ?? swJs.match(/CACHE_NAME\s*=\s*'([^']+)'/);
record(
  Boolean(swMatch) && swMatch[1] === version,
  'apps/web/public/sw.js CACHE_NAME',
  `CACHE_NAME 版本段=${swMatch?.[1] ?? '(未找到)'}`,
);

// 6. 四端宿主默认 appVersion
for (const target of HOST_TARGETS) {
  const text = readText(target.file);
  const direct = text.match(/appVersion\s*=\s*options\.appVersion\s*\?\?\s*['"]([^'"]+)['"]/);
  if (direct) {
    record(direct[1] === version, `${target.name} 默认 appVersion`, `${target.file} → ${direct[1]}`);
    continue;
  }
  // 默认值下沉到共享模块时，回退到宿主目录内搜索，仍要求匹配当前版本
  const relocated = scanHostDefaults(target.dir).filter((v) => v === version);
  record(
    relocated.length > 0,
    `${target.name} 默认 appVersion`,
    relocated.length > 0
      ? `${target.file} 未直接声明，宿主目录 ${target.dir} 内共享默认值=${relocated[0]}`
      : `${target.file} 未找到 options.appVersion ?? '...'，且 ${target.dir} 内无匹配 ${version} 的默认值`,
  );
}

// 7. CHANGELOG 版本段与 README 版本说明
const changelog = readText('CHANGELOG.md');
const changelogSection = new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\]`, 'm').test(changelog);
const changelogUnreleased = /^## \[Unreleased\]/m.test(changelog);
record(changelogSection, `CHANGELOG.md 版本段 [${version}]`, changelogSection ? '已归档版本段存在' : `缺少 "## [${version}]" 标题`);
record(changelogUnreleased, 'CHANGELOG.md [Unreleased] 段', changelogUnreleased ? '存在' : '缺少 "## [Unreleased]" 标题');

const readme = readText('README.md');
const readmeLines = readme
  .split('\n')
  .map((line, index) => ({ line, no: index + 1 }))
  .filter(({ line }) => line.includes(`v${version}`))
  .map(({ no }) => `L${no}`);
record(readmeLines.length > 0, 'README.md 版本说明', readmeLines.length > 0 ? `包含 v${version}（${readmeLines.join(', ')}）` : `未找到 v${version}`);

// 8. dist 产物：main / module / types / exports 目标文件必须存在
if (skipDist) {
  record(true, 'dist 产物检查', '已通过 --skip-dist 跳过');
} else {
  let targetCount = 0;
  const missing = [];
  for (const pkgDir of WORKSPACE_PACKAGES) {
    const pkg = JSON.parse(readText(`${pkgDir}/package.json`));
    const targets = [];
    for (const field of ['main', 'module', 'types']) {
      if (typeof pkg[field] === 'string' && pkg[field].startsWith('./')) targets.push(`${field}:${pkg[field]}`);
    }
    if (pkg.exports !== undefined) {
      const exportTargets = [];
      collectExportTargets(pkg.exports, exportTargets);
      for (const target of exportTargets) targets.push(`exports:${target}`);
    }
    for (const entry of targets) {
      const [field, targetPath] = [entry.slice(0, entry.indexOf(':')), entry.slice(entry.indexOf(':') + 1)];
      const abs = join(ROOT, pkgDir, targetPath);
      targetCount += 1;
      if (!existsSync(abs) || !statSync(abs).isFile()) {
        const distDir = join(ROOT, pkgDir, 'dist');
        const built = existsSync(distDir) && statSync(distDir).isDirectory();
        missing.push(
          built
            ? `${pkgDir} ${field} → ${targetPath} 缺失`
            : `${pkgDir} ${field} → ${targetPath} 缺失（dist 未构建，请先运行 pnpm build，或加 --skip-dist）`,
        );
      }
    }
  }
  record(missing.length === 0, `dist 产物目标存在性（${targetCount} 个入口）`, missing.length === 0 ? '全部存在' : missing.join('; '));
}

// 汇总
const failed = results.filter((r) => !r.ok);
console.log('');
console.log(`检查项：${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项。`);
if (failed.length > 0) {
  console.error(`发布校验失败：${failed.map((r) => r.label).join('、')}`);
  process.exit(1);
}
console.log(`发布校验通过：版本 ${version}（versionCode ${versionCode}）。`);
if (githubOutput && process.env.GITHUB_OUTPUT) {
  const commit = process.env.GITHUB_SHA ?? '';
  const buildTime = new Date().toISOString();
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `version=${version}\nversion_code=${versionCode}\ntag=${tag}\ncommit=${commit}\nbuild_time=${buildTime}\n`,
  );
  console.log('已写入 GITHUB_OUTPUT：', { version, versionCode, tag, commit, buildTime });
}
