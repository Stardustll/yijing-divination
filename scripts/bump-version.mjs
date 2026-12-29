#!/usr/bin/env node
/**
 * @fileoverview 批量同步版本号：以根 package.json 为基准更新 11 个 package.json、Tauri Cargo 版本与文档中的当前版本说明，
 * 可选按 `--release-date` 归档 CHANGELOG 的 Unreleased 段。
 *
 * 用法：
 *   node scripts/bump-version.mjs 2.2.0
 *   node scripts/bump-version.mjs 2.2.0 --release-date 2026-12-30
 *   node scripts/bump-version.mjs 2.2.0 --dry-run
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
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
  'apps/mobile'
];
const DOC_FILES = ['AGENTS.md', 'SECURITY.md', 'README.md', 'docs/usage.md', 'docs/release-policy.md'];
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/**
 * 解析命令行参数。
 * @returns {{ newVersion: string, releaseDate: string | null, dryRun: boolean }} 参数
 */
function parseArgs() {
  let newVersion = '';
  let releaseDate = null;
  let dryRun = false;
  for (let index = 2; index < process.argv.length; index += 1) {
    const arg = process.argv[index];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--release-date') {
      releaseDate = process.argv[index + 1] ?? '';
      index += 1;
    } else if (!arg.startsWith('-')) {
      newVersion = arg.trim().replace(/^v/, '');
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  if (!VERSION_RE.test(newVersion)) throw new Error(`版本号格式无效：${newVersion || '(缺失)'}`);
  const [major, minor, patch] = newVersion.split('.').map(Number);
  if (major > 255 || minor >= 100 || patch >= 100 || (major === 0 && minor === 0 && patch === 0)) {
    throw new Error(`版本号超出 Android versionCode 范围：${newVersion}（major<=255, minor<100, patch<100, 非 0.0.0）`);
  }
  if (releaseDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) {
    throw new Error(`--release-date 需要 YYYY-MM-DD 格式：${releaseDate || '(缺失)'}`);
  }
  return { newVersion, releaseDate, dryRun };
}

/**
 * 计算 Android versionCode。
 * @param {string} version 三段语义化版本
 * @returns {number} versionCode
 */
function versionCodeOf(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return major * 10000 + minor * 100 + patch;
}

/**
 * 生成并应用全部版本号更新：先在内存收集变更，根据 --dry-run 决定是否写入磁盘。
 */
function main() {
  const { newVersion, releaseDate, dryRun } = parseArgs();
  const oldVersion = String(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version).trim();
  const oldVersionCode = versionCodeOf(oldVersion);
  const newVersionCode = versionCodeOf(newVersion);
  const updates = new Map();

  /** 读取文件、执行转换并记录差异；内容未变化时不写入。 */
  const stage = (rel, transform) => {
    const before = readFileSync(join(ROOT, rel), 'utf8');
    const after = transform(before);
    if (after !== before) updates.set(rel, after);
  };

  for (const pkgDir of ['', ...WORKSPACE_PACKAGES]) {
    const rel = pkgDir ? `${pkgDir}/package.json` : 'package.json';
    stage(rel, (text) => {
      const next = text.replace(/^(\s*"version"\s*:\s*")[^"]+(")/m, `$1${newVersion}$2`);
      if (JSON.parse(next).version !== newVersion) throw new Error(`${rel} 版本字段更新失败`);
      return next;
    });
  }

  stage('apps/desktop/src-tauri/Cargo.toml', (text) => {
    if (!/(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m.test(text)) {
      throw new Error('Cargo.toml 未找到 [package] version');
    }
    return text.replace(/(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m, `$1${newVersion}$2`);
  });

  stage('apps/desktop/src-tauri/Cargo.lock', (text) => {
    if (!/(\[\[package\]\]\s*\nname = "yijing-divination-desktop"\s*\nversion = ")[^"]+(")/.test(text)) {
      throw new Error('Cargo.lock 未找到 yijing-divination-desktop 条目');
    }
    return text.replace(
      /(\[\[package\]\]\s*\nname = "yijing-divination-desktop"\s*\nversion = ")[^"]+(")/,
      `$1${newVersion}$2`
    );
  });

  for (const rel of DOC_FILES) {
    stage(rel, (text) =>
      text.replaceAll(oldVersion, newVersion).replaceAll(String(oldVersionCode), String(newVersionCode))
    );
  }

  if (releaseDate) {
    stage('CHANGELOG.md', (text) => {
      if (new RegExp(`^## \\[${newVersion.replace(/\./g, '\\.')}\\]`, 'm').test(text)) {
        throw new Error(`CHANGELOG.md 已存在 [${newVersion}] 版本段`);
      }
      const marker = '## [Unreleased]\n\n---\n';
      if (!text.includes(marker)) throw new Error('CHANGELOG.md 未找到 Unreleased 分隔结构');
      return text.replace(marker, `${marker}\n## [${newVersion}] - ${releaseDate}\n\n---\n`);
    });
  }

  const changed = [...updates.keys()];
  if (changed.length === 0) {
    console.log(`[bump-version] 已是目标版本 ${newVersion}，无需修改。`);
    return;
  }
  if (dryRun) {
    console.log(`[bump-version] dry-run：将更新 ${changed.length} 个文件（${oldVersion} → ${newVersion}，versionCode ${newVersionCode}）：`);
    for (const rel of changed) console.log(`  - ${rel}`);
    return;
  }
  for (const [rel, text] of updates) writeFileSync(join(ROOT, rel), text, 'utf8');
  console.log(`[bump-version] 已更新 ${changed.length} 个文件：${oldVersion} → ${newVersion}（versionCode ${newVersionCode}）。`);
  if (!releaseDate) console.log('[bump-version] 提示：CHANGELOG.md 尚未归档，请补充版本段与日期后运行 node scripts/verify-release.mjs。');
}

main();
