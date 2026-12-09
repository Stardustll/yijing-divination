#!/usr/bin/env node
/**
 * 独立便携 Agent Skill 一键打包脚本。
 * 将 `skill/`（SKILL.md、references/、scripts/divine.mjs）与 `src/cli.mjs`、`src/core/`、`src/data/`、`src/db/`、`src/ai/`、`src/auth/`、`src/sync/`、`src/installer/`、`src/server/`
 * 打包至 `dist/yijing-divination-skill/`，生成完全自包含、零外部依赖的便携 Skill 目录。
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bundleSkill } from '../../src/installer/harness-installer.mjs';

/**
 * 打包生成完全自包含的 `dist/yijing-divination-skill/` 便携技能包。
 * 保持 `scripts/core/` 内与 `src/` 相同的相对目录结构（`cli.mjs` + `core/` + `data/` + `db/` + `ai/` + `auth/` + `sync/` + `installer/` + `server/`），
 * 确保全部 ESM 相对导入、SQLite 持久化、AES-256-GCM 密钥加密库、AI 解卦、账号同步、本机安装与策略自优化零修改独立运行。
 *
 * @returns {string} 生成的独立技能包根目录绝对路径
 */
function bundlePortableSkill() {
  const { outDir, copiedModules, skillBytes } = bundleSkill();
  const vaultFile = join(outDir, 'scripts', 'core', 'server', 'crypto-vault.mjs');
  if (!existsSync(vaultFile)) {
    throw new Error(`便携 Skill 打包不完整：缺少 ${vaultFile}`);
  }
  process.stdout.write(`独立便携 Skill 打包完成：${outDir}\n`);
  process.stdout.write(`- SKILL.md (${skillBytes} B)\n`);
  process.stdout.write(`- references/ (5 份典籍与流派参考手册)\n`);
  process.stdout.write(`- scripts/divine.mjs + scripts/core/ (cli.mjs + ${copiedModules.join('/ + ')}/ 零依赖自包含)\n`);
  process.stdout.write(`验证命令：node "${resolve(outDir, 'scripts', 'divine.mjs')}" --selfcheck\n`);
  return outDir;
}

bundlePortableSkill();
