#!/usr/bin/env node
/**
 * 独立便携 Agent Skill 一键打包脚本。
 * 将 `skill/`（SKILL.md、references/、scripts/divine.mjs）与 `src/cli.mjs`、`src/core/`、`src/data/`、`src/db/`、`src/ai/`
 * 打包至 `dist/yijing-divination-skill/`，生成完全自包含、零外部依赖的便携 Skill 目录。
 */
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 打包生成完全自包含的 `dist/yijing-divination-skill/` 便携技能包。
 * 保持 `scripts/core/` 内与 `src/` 相同的相对目录结构（`cli.mjs` + `core/` + `data/` + `db/` + `ai/`），
 * 确保全部 ESM 相对导入、SQLite 持久化、AI 解卦、策略自优化与静态 JSON 数据路径零修改独立运行。
 *
 * @returns {string} 生成的独立技能包根目录绝对路径
 */
function bundlePortableSkill() {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const skillDir = resolve(scriptDir, '..');
  const projectRoot = resolve(skillDir, '..');
  const srcDir = resolve(projectRoot, 'src');
  const outDir = resolve(projectRoot, 'dist', 'yijing-divination-skill');

  const requiredEntries = [
    resolve(skillDir, 'SKILL.md'),
    resolve(skillDir, 'references'),
    resolve(scriptDir, 'divine.mjs'),
    resolve(srcDir, 'cli.mjs'),
    resolve(srcDir, 'core'),
    resolve(srcDir, 'data'),
    resolve(srcDir, 'db'),
    resolve(srcDir, 'ai')
  ];
  for (const entryPath of requiredEntries) {
    if (!existsSync(entryPath)) {
      throw new Error(`打包失败，缺少必需源文件或目录：${entryPath}`);
    }
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(resolve(outDir, 'scripts', 'core'), { recursive: true });

  cpSync(resolve(skillDir, 'SKILL.md'), resolve(outDir, 'SKILL.md'));
  cpSync(resolve(skillDir, 'references'), resolve(outDir, 'references'), { recursive: true });
  cpSync(resolve(scriptDir, 'divine.mjs'), resolve(outDir, 'scripts', 'divine.mjs'));

  cpSync(resolve(srcDir, 'cli.mjs'), resolve(outDir, 'scripts', 'core', 'cli.mjs'));
  cpSync(resolve(srcDir, 'core'), resolve(outDir, 'scripts', 'core', 'core'), { recursive: true });
  cpSync(resolve(srcDir, 'data'), resolve(outDir, 'scripts', 'core', 'data'), { recursive: true });
  cpSync(resolve(srcDir, 'db'), resolve(outDir, 'scripts', 'core', 'db'), { recursive: true });
  cpSync(resolve(srcDir, 'ai'), resolve(outDir, 'scripts', 'core', 'ai'), { recursive: true });

  const skillBytes = statSync(resolve(outDir, 'SKILL.md')).size;
  process.stdout.write(`独立便携 Skill 打包完成：${outDir}\n`);
  process.stdout.write(`- SKILL.md (${skillBytes} B)\n`);
  process.stdout.write(`- references/ (5 份典籍与流派参考手册)\n`);
  process.stdout.write(`- scripts/divine.mjs + scripts/core/ (cli.mjs + core/ + data/ + db/ + ai/ 零依赖自包含)\n`);
  process.stdout.write(`验证命令：node "${resolve(outDir, 'scripts', 'divine.mjs')}" --selfcheck\n`);
  return outDir;
}

bundlePortableSkill();
