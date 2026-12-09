#!/usr/bin/env node
/**
 * AI Agent Skill 统一排盘执行入口（薄封装）。
 * 优先调用独立打包后的 `./core/cli.mjs`；在项目仓库开发态下自动回退至 `../../src/cli.mjs`。
 */
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 解析同源 CLI 入口路径并透传全部命令行参数与退出码执行。
 *
 * @returns {void}
 */
function runSkillCli() {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const bundledCliPath = resolve(scriptDir, 'core', 'cli.mjs');
  const workspaceCliPath = resolve(scriptDir, '..', '..', 'src', 'cli.mjs');
  const targetCliPath = existsSync(bundledCliPath) ? bundledCliPath : workspaceCliPath;

  if (!existsSync(targetCliPath)) {
    process.stderr.write(`未找到排盘引擎入口：已检查 ${bundledCliPath} 与 ${workspaceCliPath}\n`);
    process.exit(1);
  }

  const result = spawnSync(process.execPath, [targetCliPath, ...process.argv.slice(2)], {
    stdio: 'inherit'
  });

  if (result.error) {
    process.stderr.write(`启动排盘引擎失败：${result.error.message}\n`);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

runSkillCli();
