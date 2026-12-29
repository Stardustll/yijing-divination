#!/usr/bin/env node
/**
 * @fileoverview 发布版本一致性校验（零第三方依赖，仅 node:fs / node:path）。
 *
 * 覆盖 AGENTS.md「版本管理与发版」列出的全部位置：
 * 1. 11 个 package.json（根目录 + 6 个 packages/* + 4 个 apps/*）
 * 2. apps/desktop/src-tauri/tauri.conf.json、Cargo.toml、Cargo.lock（yijing-divination-desktop 条目）
 * 3. apps/server/src/app.ts（健康探针与 OpenAPI 使用注入的 APP_VERSION）
 * 4. apps/web/public/sw.js（CACHE_NAME 使用 __APP_VERSION__ 占位符，dist/sw.js 已替换）
 * 5. 四端宿主默认 appVersion（使用注入的 APP_VERSION）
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
import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
  { name: 'memoryHost', file: 'packages/app-features/src/host/memoryHost.ts' },
  { name: 'webHost', file: 'apps/web/src/host/webHost.ts' },
  { name: 'desktopHost', file: 'apps/desktop/src/host/desktopHost.ts' },
  { name: 'mobileHost', file: 'apps/mobile/src/host/mobileHost.ts' },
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
const tauriVersionRaw = String(tauriConf.version ?? '').trim();
let tauriVersion = tauriVersionRaw;
let tauriDetail = `version=${tauriVersionRaw}`;
if (tauriVersionRaw.endsWith('.json')) {
  const refPath = resolve(join(ROOT, 'apps/desktop/src-tauri'), tauriVersionRaw);
  if (existsSync(refPath)) {
    const refPkg = JSON.parse(readFileSync(refPath, 'utf8'));
    tauriVersion = String(refPkg.version ?? '').trim();
    tauriDetail = `version=${tauriVersionRaw} → ${tauriVersion}`;
  } else {
    tauriVersion = '';
    tauriDetail = `version=${tauriVersionRaw}（引用的 package.json 不存在）`;
  }
}
record(tauriVersion === version, 'apps/desktop/src-tauri/tauri.conf.json', tauriDetail);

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

// 4. 服务端健康探针与 OpenAPI 版本（必须使用编译期注入的 APP_VERSION）
const appTs = readText('apps/server/src/app.ts');
const appVersionRefs = [...appTs.matchAll(/version:\s*APP_VERSION\b/g)].length;
const appHardcodedVersions = [...appTs.matchAll(/version:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
record(
  appVersionRefs >= 2 && appHardcodedVersions.length === 0,
  `apps/server/src/app.ts 版本注入（APP_VERSION × ${appVersionRefs}）`,
  appHardcodedVersions.length === 0
    ? '健康探针与 OpenAPI 均使用 APP_VERSION'
    : `仍存在版本字面量：${appHardcodedVersions.join(', ')}`,
);
if (skipDist) {
  record(true, '构建产物 APP_VERSION', '已通过 --skip-dist 跳过');
} else {
  const coreDistEntry = join(ROOT, 'packages/core/dist/index.js');
  if (existsSync(coreDistEntry)) {
    const coreModule = await import(pathToFileURL(coreDistEntry).href);
    record(
      coreModule.APP_VERSION === version,
      '构建产物 APP_VERSION',
      `@yijing/core → ${String(coreModule.APP_VERSION ?? '(未导出)')}`,
    );
  } else {
    record(false, '构建产物 APP_VERSION', 'packages/core/dist/index.js 缺失（请先运行 pnpm build）');
  }
}

// 5. Service Worker CACHE_NAME 占位符与构建产物替换
const swJs = readText('apps/web/public/sw.js');
const swPlaceholder = /CACHE_NAME\s*=\s*CACHE_PREFIX\s*\+\s*'__APP_VERSION__'/.test(swJs);
record(
  swPlaceholder,
  'apps/web/public/sw.js 版本占位符',
  swPlaceholder ? "CACHE_NAME 使用 '__APP_VERSION__' 占位符" : '未找到 __APP_VERSION__ 占位符',
);
if (skipDist) {
  record(true, 'apps/web/dist/sw.js CACHE_NAME', '已通过 --skip-dist 跳过');
} else {
  const swDistPath = join(ROOT, 'apps/web/dist/sw.js');
  const swDist = existsSync(swDistPath) ? readFileSync(swDistPath, 'utf8') : '';
  const swDistMatch =
    swDist.match(/CACHE_NAME\s*=\s*CACHE_PREFIX\s*\+\s*'([^']+)'/) ?? swDist.match(/CACHE_NAME\s*=\s*'([^']+)'/);
  record(
    Boolean(swDistMatch) && swDistMatch[1] === version,
    'apps/web/dist/sw.js CACHE_NAME',
    swDistMatch ? `版本段=${swDistMatch[1]}` : 'dist/sw.js 缺失或未找到 CACHE_NAME（请先运行 pnpm build）',
  );
}

// 6. 四端宿主默认 appVersion（必须使用编译期注入的 APP_VERSION）
for (const target of HOST_TARGETS) {
  const text = readText(target.file);
  const usesInjected = /appVersion\s*=\s*options\.appVersion\s*\?\?\s*APP_VERSION\b/.test(text);
  const literal = text.match(/appVersion\s*=\s*options\.appVersion\s*\?\?\s*['"]([^'"]+)['"]/);
  record(
    usesInjected && !literal,
    `${target.name} 默认 appVersion`,
    usesInjected
      ? `${target.file} → options.appVersion ?? APP_VERSION`
      : `${target.file} 未使用 APP_VERSION${literal ? `（仍为字面量 ${literal[1]}）` : ''}`,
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
