import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_SKILL_NAME = 'yijing-divination';
const REQUIRED_SRC_MODULES = ['core', 'data', 'db', 'ai'];
const OPTIONAL_SRC_MODULES = ['auth', 'sync', 'installer', 'server'];

export const HARNESS_REGISTRY = [
  {
    id: 'antigravity-agents',
    name: 'Antigravity / 通用 Agent Skills',
    category: 'global',
    parentRel: ['.agents'],
    skillsRel: ['.agents', 'skills'],
    description: '通用 Agent Skills 标准目录（~/.agents/skills，兼容 Antigravity 等客户端）'
  },
  {
    id: 'antigravity-gemini',
    name: 'Antigravity Gemini',
    category: 'global',
    parentRel: ['.gemini', 'antigravity'],
    skillsRel: ['.gemini', 'antigravity', 'skills'],
    description: 'Antigravity Gemini 专用技能目录（~/.gemini/antigravity/skills）'
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    category: 'global',
    parentRel: ['.claude'],
    skillsRel: ['.claude', 'skills'],
    description: 'Anthropic Claude Code 本地技能目录（~/.claude/skills）'
  },
  {
    id: 'codex',
    name: 'OpenAI Codex',
    category: 'global',
    parentRel: ['.codex'],
    skillsRel: ['.codex', 'skills'],
    description: 'OpenAI Codex CLI 本地技能目录（~/.codex/skills）'
  },
  {
    id: 'cursor',
    name: 'Cursor',
    category: 'global',
    parentRel: ['.cursor'],
    skillsRel: ['.cursor', 'skills'],
    description: 'Cursor IDE 本地技能目录（~/.cursor/skills）'
  },
  {
    id: 'openclaw',
    name: 'OpenClaw',
    category: 'global',
    parentRel: ['.openclaw'],
    skillsRel: ['.openclaw', 'skills'],
    description: 'OpenClaw Agent 本地技能目录（~/.openclaw/skills）'
  },
  {
    id: 'windsurf',
    name: 'Windsurf / Codeium',
    category: 'global',
    parentRel: ['.codeium', 'windsurf'],
    skillsRel: ['.codeium', 'windsurf', 'skills'],
    description: 'Windsurf / Codeium 本地技能目录（~/.codeium/windsurf/skills）'
  },
  {
    id: 'cline',
    name: 'Cline / Roo Code',
    category: 'global',
    parentRel: ['.cline'],
    skillsRel: ['.cline', 'skills'],
    description: 'Cline / Roo Code 本地技能目录（~/.cline/skills）'
  },
  {
    id: 'project-agents',
    name: '当前项目 .agents/skills',
    category: 'project',
    parentRel: ['.agents'],
    skillsRel: ['.agents', 'skills'],
    description: '当前工作区项目级技能目录（<cwd>/.agents/skills）'
  }
];

/**
 * 校验技能目录名合法性，禁止包含路径分隔符或相对路径穿越片段。
 *
 * @param {string} skillName 待校验技能名
 * @returns {string} 校验通过后的技能名
 */
function assertValidSkillName(skillName) {
  const cleaned = String(skillName || '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..' || /[\\/:*?"<>|]/.test(cleaned)) {
    throw new Error(`非法的 Skill 目录名称：${skillName}`);
  }
  return cleaned;
}

/**
 * 递归获取指定文件或目录内最新修改时间戳（毫秒），用于判断便携 Skill 包是否过期。
 *
 * @param {string} targetPath 文件或目录路径
 * @returns {number} 最新 mtimeMs
 */
function getLatestMtimeMs(targetPath) {
  if (!existsSync(targetPath)) return 0;
  const st = statSync(targetPath);
  if (!st.isDirectory()) return st.mtimeMs;
  let latest = st.mtimeMs;
  for (const entry of readdirSync(targetPath)) {
    const childLatest = getLatestMtimeMs(join(targetPath, entry));
    if (childLatest > latest) latest = childLatest;
  }
  return latest;
}

/**
 * 定位当前模块所在的项目源码根或已打包 Skill 根，支持源码仓库、桌面发行包与脱离仓库独立 Skill 三种布局。
 *
 * @param {string} [projectRootOverride] 可选显式指定的项目根目录
 * @returns {{ mode: 'workspace'|'bundled', projectRoot: string|null, bundledSkillRoot: string|null }} 运行布局描述
 */
function resolveSkillSourceLayout(projectRootOverride) {
  const candidateWorkspace = projectRootOverride ? resolve(projectRootOverride) : resolve(HERE, '..', '..');
  if (
    existsSync(join(candidateWorkspace, 'skill', 'SKILL.md')) &&
    existsSync(join(candidateWorkspace, 'src', 'cli.mjs'))
  ) {
    return { mode: 'workspace', projectRoot: candidateWorkspace, bundledSkillRoot: null };
  }

  const candidateBundled = resolve(HERE, '..', '..', '..');
  if (
    existsSync(join(candidateBundled, 'SKILL.md')) &&
    existsSync(join(candidateBundled, 'scripts', 'divine.mjs')) &&
    existsSync(join(candidateBundled, 'scripts', 'core', 'cli.mjs'))
  ) {
    return { mode: 'bundled', projectRoot: null, bundledSkillRoot: candidateBundled };
  }

  throw new Error('未找到可用的 Skill 源码目录（skill/ + src/）或已打包便携技能包');
}

/**
 * 打包生成完全自包含的便携 Agent Skill 目录（包含 SKILL.md、references/、scripts/ 及全部 src 运行模块）。
 *
 * @param {object} [options] 打包选项
 * @param {string} [options.projectRoot] 项目根目录（默认自动向上解析）
 * @param {string} [options.outDir] 输出目录（默认 <projectRoot>/dist/yijing-divination-skill）
 * @returns {{ outDir: string, copiedModules: string[], skillBytes: number }} 打包结果摘要
 */
export function bundleSkill(options = {}) {
  const layout = resolveSkillSourceLayout(options.projectRoot);
  if (layout.mode === 'bundled') {
    const outDir = options.outDir ? resolve(options.outDir) : layout.bundledSkillRoot;
    if (outDir !== layout.bundledSkillRoot) {
      rmSync(outDir, { recursive: true, force: true });
      mkdirSync(dirname(outDir), { recursive: true });
      cpSync(layout.bundledSkillRoot, outDir, { recursive: true });
    }
    return {
      outDir,
      copiedModules: [...REQUIRED_SRC_MODULES, ...OPTIONAL_SRC_MODULES].filter((mod) =>
        existsSync(join(outDir, 'scripts', 'core', mod))
      ),
      skillBytes: statSync(join(outDir, 'SKILL.md')).size
    };
  }

  const projectRoot = layout.projectRoot;
  const skillDir = join(projectRoot, 'skill');
  const srcDir = join(projectRoot, 'src');
  const outDir = options.outDir
    ? resolve(options.outDir)
    : join(projectRoot, 'dist', 'yijing-divination-skill');

  const requiredEntries = [
    join(skillDir, 'SKILL.md'),
    join(skillDir, 'references'),
    join(skillDir, 'scripts', 'divine.mjs'),
    join(srcDir, 'cli.mjs'),
    ...REQUIRED_SRC_MODULES.map((mod) => join(srcDir, mod))
  ];
  for (const entryPath of requiredEntries) {
    if (!existsSync(entryPath)) {
      throw new Error(`打包失败，缺少必需源文件或目录：${entryPath}`);
    }
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, 'scripts', 'core'), { recursive: true });

  cpSync(join(skillDir, 'SKILL.md'), join(outDir, 'SKILL.md'));
  cpSync(join(skillDir, 'references'), join(outDir, 'references'), { recursive: true });
  cpSync(join(skillDir, 'scripts', 'divine.mjs'), join(outDir, 'scripts', 'divine.mjs'));
  cpSync(join(srcDir, 'cli.mjs'), join(outDir, 'scripts', 'core', 'cli.mjs'));

  if (existsSync(join(srcDir, 'sync', 'sync-engine.mjs'))) {
    mkdirSync(join(outDir, 'scripts', 'web'), { recursive: true });
    cpSync(join(projectRoot, 'web', 'sync-batches.mjs'), join(outDir, 'scripts', 'web', 'sync-batches.mjs'));
  }
  const copiedModules = [];
  for (const mod of [...REQUIRED_SRC_MODULES, ...OPTIONAL_SRC_MODULES]) {
    const srcModDir = join(srcDir, mod);
    if (existsSync(srcModDir)) {
      cpSync(srcModDir, join(outDir, 'scripts', 'core', mod), { recursive: true });
      copiedModules.push(mod);
    }
  }

  return {
    outDir,
    copiedModules,
    skillBytes: statSync(join(outDir, 'SKILL.md')).size
  };
}

/**
 * 判断规范化后的两个路径是否指向同一目录（Windows 下按大小写不敏感比较）。
 *
 * @param {string} leftPath 路径 A
 * @param {string} rightPath 路径 B
 * @returns {boolean} 是否相同
 */
function isSamePath(leftPath, rightPath) {
  const a = resolve(leftPath);
  const b = resolve(rightPath);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * 探测本机常见 AI Harness 工具的标准目录存在状态及当前 Skill 安装情况。
 * 严守安全边界：仅使用 fs.existsSync 检查公开标准目录是否存在，绝不读取任何用户配置、密钥或个人目录内容。
 *
 * @param {object} [options] 探测参数
 * @param {string} [options.homeDir] 可选用户主目录覆盖（供测试隔离）
 * @param {string} [options.cwd] 可选当前项目目录（非 home 目录时列示 project-agents）
 * @param {string} [options.skillName] 技能目录名（默认 'yijing-divination'）
 * @returns {{ supported: boolean, platform: string, homeDir: string, skillName: string, harnesses: Array<object> }} 探测结果
 */
export function detectHarnesses(options = {}) {
  const resolvedHome = resolve(options.homeDir || homedir());
  const resolvedCwd = options.cwd ? resolve(options.cwd) : null;
  const skillName = assertValidSkillName(options.skillName || DEFAULT_SKILL_NAME);
  const includeProject = Boolean(resolvedCwd) && !isSamePath(resolvedCwd, resolvedHome);

  const harnesses = [];
  for (const item of HARNESS_REGISTRY) {
    if (item.category === 'project' && !includeProject) continue;
    const baseDir = item.category === 'project' ? resolvedCwd : resolvedHome;
    const parentDir = join(baseDir, ...item.parentRel);
    const targetDir = join(baseDir, ...item.skillsRel);
    const installedPath = join(targetDir, skillName);
    const detected = existsSync(parentDir) || existsSync(targetDir);
    const hasSkillMd = existsSync(join(installedPath, 'SKILL.md'));
    const hasScript = existsSync(join(installedPath, 'scripts', 'divine.mjs'));

    harnesses.push({
      id: item.id,
      name: item.name,
      category: item.category,
      parentDir,
      targetDir,
      installedPath,
      detected,
      installed: hasSkillMd && hasScript,
      hasScript,
      description: item.description
    });
  }

  return {
    supported: true,
    platform: process.platform,
    homeDir: resolvedHome,
    skillName,
    harnesses
  };
}

/**
 * 确保获得最新的完全自包含便携 Skill 目录：优先复用/刷新 dist/yijing-divination-skill/，只读安装环境自动回退临时目录。
 *
 * @param {string} [projectRootOverride] 可选项目根目录
 * @returns {{ bundleDir: string, tempRoot: string|null }} 可复制的 Skill 包目录与可选临时清理根
 */
function ensureFreshSkillBundle(projectRootOverride) {
  const layout = resolveSkillSourceLayout(projectRootOverride);
  if (layout.mode === 'bundled') {
    return { bundleDir: layout.bundledSkillRoot, tempRoot: null };
  }

  const projectRoot = layout.projectRoot;
  const defaultOutDir = join(projectRoot, 'dist', 'yijing-divination-skill');
  const expectedModules = [...REQUIRED_SRC_MODULES, ...OPTIONAL_SRC_MODULES].filter((mod) =>
    existsSync(join(projectRoot, 'src', mod))
  );

  let needsRebuild = !existsSync(join(defaultOutDir, 'SKILL.md')) ||
    !existsSync(join(defaultOutDir, 'scripts', 'divine.mjs')) ||
    !existsSync(join(defaultOutDir, 'scripts', 'core', 'cli.mjs'));

  if (!needsRebuild) {
    for (const mod of expectedModules) {
      if (!existsSync(join(defaultOutDir, 'scripts', 'core', mod))) {
        needsRebuild = true;
        break;
      }
    }
  }

  if (!needsRebuild) {
    const bundleStamp = getLatestMtimeMs(join(defaultOutDir, 'scripts', 'core', 'cli.mjs'));
    const sourceLatest = Math.max(
      getLatestMtimeMs(join(projectRoot, 'skill')),
      getLatestMtimeMs(join(projectRoot, 'web', 'sync-batches.mjs')),
      getLatestMtimeMs(join(projectRoot, 'src', 'cli.mjs')),
      ...expectedModules.map((mod) => getLatestMtimeMs(join(projectRoot, 'src', mod)))
    );
    if (sourceLatest > bundleStamp) {
      needsRebuild = true;
    }
  }

  if (!needsRebuild) {
    return { bundleDir: defaultOutDir, tempRoot: null };
  }

  try {
    bundleSkill({ projectRoot, outDir: defaultOutDir });
    return { bundleDir: defaultOutDir, tempRoot: null };
  } catch (err) {
    if (err?.code === 'EACCES' || err?.code === 'EROFS' || err?.code === 'EPERM') {
      const tempRoot = mkdtempSync(join(tmpdir(), 'yijing-skill-bundle-'));
      const stagedDir = join(tempRoot, 'yijing-divination-skill');
      bundleSkill({ projectRoot, outDir: stagedDir });
      return { bundleDir: stagedDir, tempRoot };
    }
    throw err;
  }
}

/**
 * 将完全自包含的便携 Skill 一键安装到一个或多个本机 AI Harness 目录或自定义目录，并可选执行独立 `--selfcheck` 验证。
 *
 * @param {object} [options] 安装配置
 * @param {string[]|string} [options.targets] 目标列表：'detected'（已检测到的全部）、'all'（全部内置 Harness）或具体 ID 数组
 * @param {string} [options.customDir] 可选自定义安装目录（安装至 <customDir>/<skillName>）
 * @param {string} [options.homeDir] 可选用户主目录覆盖（供测试隔离）
 * @param {string} [options.cwd] 可选当前项目目录
 * @param {string} [options.skillName] 技能目录名（默认 'yijing-divination'）
 * @param {boolean} [options.runSelfcheck] 安装后是否执行脱离原项目的 `--selfcheck` 验证（默认 true）
 * @param {string} [options.projectRoot] 可选项目根目录覆盖
 * @returns {{ ok: boolean, installedCount: number, failedCount: number, results: Array<object> }} 安装与校验结果汇总
 */
export function installSkillToHarnesses(options = {}) {
  const skillName = assertValidSkillName(options.skillName || DEFAULT_SKILL_NAME);
  const customDir = String(options.customDir || '').trim();
  const runSelfcheck = options.runSelfcheck !== false;
  const rawTargets = options.targets !== undefined
    ? options.targets
    : (customDir ? [] : ['detected']);
  const requestedTargets = (Array.isArray(rawTargets) ? rawTargets : String(rawTargets).split(','))
    .map((item) => String(item || '').trim())
    .filter(Boolean);

  const detection = detectHarnesses({
    homeDir: options.homeDir,
    cwd: options.cwd,
    skillName
  });
  const harnessById = new Map(detection.harnesses.map((entry) => [entry.id, entry]));

  const resolvedTargets = [];
  const seenPaths = new Set();
  const enqueueTarget = (id, name, targetDir) => {
    const targetPath = join(resolve(targetDir), skillName);
    const key = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
    if (seenPaths.has(key)) return;
    seenPaths.add(key);
    resolvedTargets.push({ id, name, targetDir: resolve(targetDir), targetPath });
  };

  for (const token of requestedTargets) {
    if (token === 'detected') {
      for (const h of detection.harnesses) {
        if (h.detected) enqueueTarget(h.id, h.name, h.targetDir);
      }
    } else if (token === 'all') {
      for (const h of detection.harnesses) {
        enqueueTarget(h.id, h.name, h.targetDir);
      }
    } else if (harnessById.has(token)) {
      const h = harnessById.get(token);
      enqueueTarget(h.id, h.name, h.targetDir);
    } else {
      resolvedTargets.push({
        id: token,
        name: token,
        targetDir: '',
        targetPath: '',
        invalidError: `未识别的 Harness ID：${token}`
      });
    }
  }

  if (customDir) {
    const resolvedCustom = resolve(customDir);
    const customParent = basename(resolvedCustom) === skillName ? dirname(resolvedCustom) : resolvedCustom;
    enqueueTarget('custom', '自定义目录', customParent);
  }

  if (resolvedTargets.length === 0) {
    return {
      ok: false,
      installedCount: 0,
      failedCount: 0,
      results: [],
      error: '未检测到任何已安装的本地 AI Harness，请手动勾选目标工具或指定自定义目录'
    };
  }

  const { bundleDir, tempRoot } = ensureFreshSkillBundle(options.projectRoot);
  const results = [];
  let installedCount = 0;
  let failedCount = 0;

  try {
    for (const target of resolvedTargets) {
      if (target.invalidError) {
        failedCount++;
        results.push({
          id: target.id,
          name: target.name,
          targetPath: target.targetPath,
          ok: false,
          selfcheckPassed: false,
          error: target.invalidError
        });
        continue;
      }

      try {
        mkdirSync(target.targetDir, { recursive: true });
        rmSync(target.targetPath, { recursive: true, force: true });
        cpSync(bundleDir, target.targetPath, { recursive: true });

        let selfcheckPassed = false;
        let selfcheckOutput = '';
        if (runSelfcheck) {
          const scriptPath = join(target.targetPath, 'scripts', 'divine.mjs');
          selfcheckOutput = execFileSync(process.execPath, [scriptPath, '--selfcheck'], {
            cwd: target.targetPath,
            encoding: 'utf8',
            timeout: 30000
          }).trim();
          selfcheckPassed = true;
        }

        installedCount++;
        results.push({
          id: target.id,
          name: target.name,
          targetPath: target.targetPath,
          ok: true,
          selfcheckPassed,
          ...(selfcheckOutput ? { selfcheckOutput } : {})
        });
      } catch (err) {
        failedCount++;
        const stderr = err?.stderr ? String(err.stderr).trim() : '';
        results.push({
          id: target.id,
          name: target.name,
          targetPath: target.targetPath,
          ok: false,
          selfcheckPassed: false,
          error: stderr || err.message || '安装或自检失败'
        });
      }
    }
  } finally {
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }

  return {
    ok: failedCount === 0 && installedCount > 0,
    installedCount,
    failedCount,
    results
  };
}

/**
 * 从指定 Harness 目录或自定义目录安全卸载本 Skill（严格校验末级目录名与 skillName 一致，防止误删父目录）。
 *
 * @param {object} [options] 卸载参数
 * @param {string} [options.targetId] 目标 Harness ID
 * @param {string} [options.customDir] 可选自定义目录路径
 * @param {string} [options.homeDir] 可选用户主目录覆盖（供测试隔离）
 * @param {string} [options.cwd] 可选当前项目目录
 * @param {string} [options.skillName] 技能目录名（默认 'yijing-divination'）
 * @returns {{ ok: boolean, id: string, targetPath: string, removed: boolean }} 卸载结果
 */
export function uninstallSkillFromHarness(options = {}) {
  const skillName = assertValidSkillName(options.skillName || DEFAULT_SKILL_NAME);
  const customDir = String(options.customDir || '').trim();
  const targetId = String(options.targetId || '').trim();

  let id = targetId || 'custom';
  let targetPath = '';

  if (customDir) {
    const resolvedCustom = resolve(customDir);
    targetPath = basename(resolvedCustom) === skillName ? resolvedCustom : join(resolvedCustom, skillName);
  } else {
    if (!targetId) {
      throw new Error('卸载 Skill 必须指定 targetId 或 customDir');
    }
    const detection = detectHarnesses({
      homeDir: options.homeDir,
      cwd: options.cwd,
      skillName
    });
    const matched = detection.harnesses.find((item) => item.id === targetId);
    if (!matched) {
      throw new Error(`未识别的 Harness 目标 ID：${targetId}`);
    }
    id = matched.id;
    targetPath = matched.installedPath;
  }

  const normalizedTarget = resolve(targetPath);
  if (basename(normalizedTarget) !== skillName || dirname(normalizedTarget) === normalizedTarget) {
    throw new Error(`拒绝删除非目标技能目录：${normalizedTarget}`);
  }

  if (!existsSync(normalizedTarget)) {
    return { ok: true, id, targetPath: normalizedTarget, removed: false };
  }

  rmSync(normalizedTarget, { recursive: true, force: true });
  return { ok: true, id, targetPath: normalizedTarget, removed: true };
}
