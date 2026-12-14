#!/usr/bin/env node
/**
 * 易道卷宗跨平台统一构建与发行打包脚本。
 * 零外部 npm 依赖，支持：
 *   --target web-offline      构建静态离线前端包（dist/web-offline/）
 *   --target android-assets   同步离线静态资源至 Android APK assets/www/
 *   --target skill            打包独立自包含 Agent Skill 归档（dist/releases/yijing-divination-skill-v<ver>.zip）
 *   --target win-x64          打包 Windows 绿色运行版（支持 --node-dir 嵌入便携 Node 24）
 *   --target macos-arm64      打包 macOS Apple Silicon .app 运行版
 *   --target macos-x64        打包 macOS Intel .app 运行版
 *   --target linux-x64        打包 Linux 桌面运行版（含 .desktop 与安装脚本）
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudOrigin, versionCode } from './release-policy.mjs';
import { bundleSkill } from '../../src/installer/harness-installer.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..', '..');
const DIST_DIR = join(PROJECT_ROOT, 'dist');
const RELEASES_DIR = join(DIST_DIR, 'releases');
const STAGE_ROOT = join(DIST_DIR, '.stage');

/**
 * 读取 package.json 中的语义化版本号。
 *
 * @returns {string} 版本号（如 1.0.0）
 */
function readPackageVersion() {
  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8'));
  return pkg.version;
}

/**
 * 解析命令行参数（--target、--node-dir、--version、--cloud-url）。
 *
 * @param {string[]} argv 命令行参数切片
 * @returns {{ target: string, nodeDir: string, version: string, cloudUrl: string }} 解析结果
 */
function parseBuildArgs(argv) {
  let target = '';
  let nodeDir = '';
  let version = readPackageVersion();
  let cloudUrl = process.env.YIJING_CLOUD_URL || '';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target') target = argv[++i] || '';
    else if (arg.startsWith('--target=')) target = arg.slice(9);
    else if (arg === '--node-dir') nodeDir = argv[++i] || '';
    else if (arg.startsWith('--node-dir=')) nodeDir = arg.slice(11);
    else if (arg === '--version') version = argv[++i] ?? '';
    else if (arg.startsWith('--version=')) version = arg.slice(10);
    else if (arg === '--cloud-url') cloudUrl = argv[++i] || '';
    else if (arg.startsWith('--cloud-url=')) cloudUrl = arg.slice(12);
  }

  if (!target) {
    throw new Error(
      '请指定 --target 参数：web-offline | android-assets | skill | win-x64 | macos-arm64 | macos-x64 | linux-x64'
    );
  }
  return {
    target,
    nodeDir: nodeDir ? resolve(nodeDir) : '',
    version,
    cloudUrl
  };
}

/**
 * 扫描 dist/releases/ 下的发行归档并写出标准 SHA256SUMS.txt 校验清单。
 *
 * @returns {string} SHA256SUMS.txt 绝对路径
 */
export function writeReleaseChecksums() {
  mkdirSync(RELEASES_DIR, { recursive: true });
  const files = readdirSync(RELEASES_DIR)
    .filter((name) => /\.(zip|tar\.gz|apk)$/i.test(name))
    .sort();
  const lines = files.map((name) => {
    const digest = createHash('sha256').update(readFileSync(join(RELEASES_DIR, name))).digest('hex');
    return `${digest}  ${name}`;
  });
  const sumsPath = join(RELEASES_DIR, 'SHA256SUMS.txt');
  writeFileSync(sumsPath, lines.length ? `${lines.join('\n')}\n` : '', 'utf8');
  return sumsPath;
}

/**
 * 将指定目录打包为跨平台兼容 ZIP 归档（Windows 使用 PowerShell Compress-Archive 保障 UTF-8 文件名兼容，POSIX 使用 zip）。
 *
 * @param {string} parentDir 归档根所在父目录
 * @param {string} entryName 归档顶层目录名
 * @param {string} outZipPath 输出 .zip 文件路径
 * @returns {void}
 */
function createZipArchive(parentDir, entryName, outZipPath) {
  mkdirSync(dirname(outZipPath), { recursive: true });
  rmSync(outZipPath, { force: true });

  if (process.platform === 'win32') {
    const srcPath = join(parentDir, entryName).replace(/'/g, "''");
    const dstPath = outZipPath.replace(/'/g, "''");
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Compress-Archive -LiteralPath '${srcPath}' -DestinationPath '${dstPath}' -CompressionLevel Optimal -Force`
      ],
      { stdio: 'inherit' }
    );
    return;
  }

  execFileSync('zip', ['-rq', outZipPath, entryName], { cwd: parentDir, stdio: 'inherit' });
}

/**
 * 将指定目录打包为 `.tar.gz` 归档，保留 POSIX 可执行权限位。
 *
 * @param {string} parentDir 归档根所在父目录
 * @param {string} entryName 归档顶层目录名
 * @param {string} outTarGzPath 输出 .tar.gz 文件路径
 * @returns {void}
 */
function createTarGzArchive(parentDir, entryName, outTarGzPath) {
  mkdirSync(dirname(outTarGzPath), { recursive: true });
  rmSync(outTarGzPath, { force: true });
  execFileSync('tar', ['-czf', outTarGzPath, '-C', parentDir, entryName], { stdio: 'inherit' });
}

/**
 * 生成纯浏览器静态离线包 `dist/web-offline/`（复制 web/ 全部静态文件、src/data/*.json 到 data/，并写入 app-config.json）。
 *
 * @param {string} [cloudUrl=''] 可选部署方预配置的云端同步服务器基址
 * @param {string} [version=readPackageVersion()] 发行版本号，写入 app-config.json 供离线端展示版本
 * @returns {string} 生成的离线包目录绝对路径
 */
export function buildWebOffline(cloudUrl = '', version = readPackageVersion()) {
  const outDir = join(DIST_DIR, 'web-offline');
  const webDir = join(PROJECT_ROOT, 'web');
  const dataDir = join(PROJECT_ROOT, 'src', 'data');
  const normalizedCloudUrl = cloudOrigin(cloudUrl, { local: true });

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, 'data'), { recursive: true });

  cpSync(webDir, outDir, { recursive: true });
  for (const fileName of readdirSync(dataDir)) {
    if (fileName.endsWith('.json')) {
      cpSync(join(dataDir, fileName), join(outDir, 'data', fileName));
    }
  }
  writeFileSync(
    join(outDir, 'app-config.json'),
    `${JSON.stringify({ cloudServerUrl: normalizedCloudUrl, appVersion: version }, null, 2)}\n`,
    'utf8'
  );

  process.stdout.write(`静态离线前端构建完成：${outDir}\n`);
  return outDir;
}

/**
 * 构建静态离线资源并同步至 Android APK 工程目录 `packaging/android/app/src/main/assets/www/`。
 *
 * @param {string} [cloudUrl=''] 可选部署方预配置的云端同步服务器基址
 * @param {string} [version=readPackageVersion()] 发行版本号，随离线资源写入 app-config.json
 * @returns {string} Android WebView 资源目录绝对路径
 */
export function buildAndroidAssets(cloudUrl = '', version = readPackageVersion()) {
  const offlineDir = buildWebOffline(cloudUrl, version);
  const androidWwwDir = join(PROJECT_ROOT, 'packaging', 'android', 'app', 'src', 'main', 'assets', 'www');
  rmSync(androidWwwDir, { recursive: true, force: true });
  mkdirSync(dirname(androidWwwDir), { recursive: true });
  cpSync(offlineDir, androidWwwDir, { recursive: true });
  process.stdout.write(`Android WebView 资源同步完成：${androidWwwDir}\n`);
  return androidWwwDir;
}

/**
 * 清理单个构建暂存目录；若总暂存根 `dist/.stage` 已空则一并移除，保持 dist 目录洁净。
 *
 * @param {string} stageDir 待清理的暂存子目录
 * @returns {void}
 */
function cleanupStageDir(stageDir) {
  rmSync(stageDir, { recursive: true, force: true });
  if (existsSync(STAGE_ROOT) && readdirSync(STAGE_ROOT).length === 0) {
    rmSync(STAGE_ROOT, { recursive: true, force: true });
  }
}

/**
 * 重新打包完全自包含便携 Skill 并产出版本化 ZIP 发行包与 SHA256SUMS.txt。
 *
 * @param {string} version 语义化版本号
 * @returns {string} 生成的 Skill ZIP 绝对路径
 */
export function buildSkillRelease(version) {
  versionCode(version);
  const { outDir } = bundleSkill({ projectRoot: PROJECT_ROOT });
  const stageDir = join(STAGE_ROOT, 'skill');
  const packagedSkillDir = join(stageDir, 'yijing-divination');
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });
  cpSync(outDir, packagedSkillDir, { recursive: true });

  const zipPath = join(RELEASES_DIR, `yijing-divination-skill-v${version}.zip`);
  createZipArchive(stageDir, 'yijing-divination', zipPath);
  cleanupStageDir(stageDir);
  writeReleaseChecksums();

  process.stdout.write(`独立便携 Skill 归档完成：${zipPath}\n`);
  return zipPath;
}

/**
 * 复制桌面运行版共享的应用内核目录（src/、web/、skill/、packaging/desktop/launcher.mjs、package.json、README.md），并按需写入预置 app-config.json。
 *
 * @param {string} appTargetDir 目标 app 目录路径
 * @param {string} [cloudUrl=''] 可选预配置云端同步服务器基址
 * @returns {void}
 */
function copyDesktopAppPayload(appTargetDir, cloudUrl = '') {
  mkdirSync(join(appTargetDir, 'packaging', 'desktop'), { recursive: true });
  const copyFilter = (srcPath) => {
    const name = srcPath.split(/[/\\]/).pop() || '';
    if (name === 'node_modules' || name === '.git' || name === '.DS_Store' || name === 'Thumbs.db') return false;
    if (/\.(db|db-wal|db-shm|log)$/i.test(name)) return false;
    return true;
  };
  cpSync(join(PROJECT_ROOT, 'src'), join(appTargetDir, 'src'), { recursive: true, filter: copyFilter });
  cpSync(join(PROJECT_ROOT, 'web'), join(appTargetDir, 'web'), { recursive: true, filter: copyFilter });
  cpSync(join(PROJECT_ROOT, 'skill'), join(appTargetDir, 'skill'), { recursive: true, filter: copyFilter });
  cpSync(
    join(PROJECT_ROOT, 'packaging', 'desktop', 'launcher.mjs'),
    join(appTargetDir, 'packaging', 'desktop', 'launcher.mjs')
  );
  cpSync(join(PROJECT_ROOT, 'package.json'), join(appTargetDir, 'package.json'));
  if (existsSync(join(PROJECT_ROOT, 'README.md'))) {
    cpSync(join(PROJECT_ROOT, 'README.md'), join(appTargetDir, 'README.md'));
  }
  const normalizedCloudUrl = cloudOrigin(cloudUrl, { local: true });
  if (normalizedCloudUrl) {
    writeFileSync(
      join(appTargetDir, 'web', 'app-config.json'),
      `${JSON.stringify({ cloudServerUrl: normalizedCloudUrl }, null, 2)}\n`,
      'utf8'
    );
  }
}

/**
 * 当传入 `--node-dir` 时，将对应平台便携 Node 24 可执行文件精准复制到发行包 `runtime/` 目录。
 *
 * @param {string} nodeDir 便携 Node 解压目录
 * @param {string} runtimeDir 目标 runtime 目录
 * @param {'win'|'posix'} flavor 平台类型
 * @returns {boolean} 是否成功嵌入便携 Node 运行时
 */
function copyPortableNodeRuntime(nodeDir, runtimeDir, flavor) {
  if (!nodeDir) return false;
  if (!existsSync(nodeDir)) {
    throw new Error(`指定的 --node-dir 不存在：${nodeDir}`);
  }

  if (flavor === 'win') {
    const candidates = [join(nodeDir, 'node.exe'), join(nodeDir, 'bin', 'node.exe')];
    const nodeExe = candidates.find((p) => existsSync(p) && statSync(p).isFile());
    if (!nodeExe) {
      throw new Error(`在 ${nodeDir} 中未找到 node.exe`);
    }
    mkdirSync(runtimeDir, { recursive: true });
    cpSync(nodeExe, join(runtimeDir, 'node.exe'));
    const license = join(nodeDir, 'LICENSE');
    if (existsSync(license)) cpSync(license, join(runtimeDir, 'LICENSE'));
    return true;
  }

  const candidates = [join(nodeDir, 'bin', 'node'), join(nodeDir, 'node')];
  const nodeBin = candidates.find((p) => existsSync(p) && statSync(p).isFile());
  if (!nodeBin) {
    throw new Error(`在 ${nodeDir} 中未找到 bin/node 或 node 可执行文件`);
  }
  const destBinDir = join(runtimeDir, 'bin');
  mkdirSync(destBinDir, { recursive: true });
  const destNode = join(destBinDir, 'node');
  cpSync(nodeBin, destNode);
  if (process.platform !== 'win32') chmodSync(destNode, 0o755);
  const license = join(nodeDir, 'LICENSE');
  if (existsSync(license)) cpSync(license, join(runtimeDir, 'LICENSE'));
  return true;
}

/**
 * 写入可执行脚本文件（POSIX 平台自动赋予 0755 权限）。
 *
 * @param {string} filePath 文件路径
 * @param {string} content 文件文本内容
 * @param {boolean} executable 是否标记可执行
 * @returns {void}
 */
function writeScriptFile(filePath, content, executable = false) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
  if (executable && process.platform !== 'win32') {
    chmodSync(filePath, 0o755);
  }
}

/**
 * 构建 Windows x64 绿色运行版压缩包（含启动脚本、无黑框 VBS、一键安装 Skill 脚本及可选内嵌 Node 24）。
 *
 * @param {string} version 语义化版本号
 * @param {string} nodeDir 可选便携 Node 目录
 * @param {string} [cloudUrl=''] 可选预配置云端服务器基址
 * @returns {string} 生成的 zip 绝对路径
 */
function buildWindowsDesktopRelease(version, nodeDir, cloudUrl = '') {
  const folderName = `yijing-divination-v${version}-win-x64`;
  const stageParent = join(STAGE_ROOT, 'win-x64');
  const pkgRoot = join(stageParent, folderName);

  rmSync(stageParent, { recursive: true, force: true });
  mkdirSync(pkgRoot, { recursive: true });

  copyDesktopAppPayload(join(pkgRoot, 'app'), cloudUrl);
  const embeddedNode = copyPortableNodeRuntime(nodeDir, join(pkgRoot, 'runtime'), 'win');

  const startCmd = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal',
    'set "ROOT=%~dp0"',
    'if exist "%ROOT%runtime\\node.exe" (',
    '  set "NODE_EXE=%ROOT%runtime\\node.exe"',
    ') else (',
    '  set "NODE_EXE=node"',
    ')',
    '"%NODE_EXE%" "%ROOT%app\\packaging\\desktop\\launcher.mjs" %*',
    'endlocal',
    ''
  ].join('\r\n');
  writeScriptFile(join(pkgRoot, '启动易道卷宗.cmd'), startCmd, false);

  const vbsLauncher = [
    'Set fso = CreateObject("Scripting.FileSystemObject")',
    'Set shell = CreateObject("WScript.Shell")',
    'root = fso.GetParentFolderName(WScript.ScriptFullName)',
    'runtimeNode = root & "\\runtime\\node.exe"',
    'If fso.FileExists(runtimeNode) Then',
    '  nodeExe = """" & runtimeNode & """"',
    'Else',
    '  nodeExe = "node"',
    'End If',
    'launcher = """" & root & "\\app\\packaging\\desktop\\launcher.mjs"""',
    'shell.Run nodeExe & " " & launcher, 0, False',
    ''
  ].join('\r\n');
  writeScriptFile(join(pkgRoot, 'YijingDivination.vbs'), vbsLauncher, false);

  const installSkillCmd = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal',
    'set "ROOT=%~dp0"',
    'if exist "%ROOT%runtime\\node.exe" (',
    '  set "NODE_EXE=%ROOT%runtime\\node.exe"',
    ') else (',
    '  set "NODE_EXE=node"',
    ')',
    '"%NODE_EXE%" "%ROOT%app\\src\\cli.mjs" --install-skill detected',
    'echo.',
    'pause',
    'endlocal',
    ''
  ].join('\r\n');
  writeScriptFile(join(pkgRoot, 'install-skill.cmd'), installSkillCmd, false);

  const readmeTxt = [
    `易道卷宗（Yijing Divination）Windows x64 运行版 v${version}`,
    '====================================================',
    '1. 推荐双击 YijingDivination.vbs 无控制台黑框直接启动桌面工作台；',
    '   或运行 启动易道卷宗.cmd 查看运行日志（支持传入 --port / --no-browser）。',
    '2. 本地持久化数据库默认保存于：%LOCALAPPDATA%\\YijingDivination\\yijing.db',
    '   支持完全离线使用；点击右上角「登录」即可登录云端账号实现多端同步。',
    '3. 双击 install-skill.cmd 可将易学排盘 Skill 一键安装到本机检测到的 AI Harness。',
    embeddedNode ? '4. 本包已内置便携 Node.js 24 运行时，无需系统预先安装 Node。' : '4. 未嵌入便携 Node 时将自动调用系统 PATH 中的 Node.js 24。',
    ''
  ].join('\r\n');
  writeScriptFile(join(pkgRoot, 'README-运行说明.txt'), readmeTxt, false);

  const zipPath = join(RELEASES_DIR, `${folderName}.zip`);
  createZipArchive(stageParent, folderName, zipPath);
  cleanupStageDir(stageParent);
  writeReleaseChecksums();

  process.stdout.write(`Windows 桌面发行包构建完成：${zipPath}\n`);
  return zipPath;
}

/**
 * 构建 macOS `.app` Bundle 发行压缩包（支持 arm64 / x64）。
 *
 * @param {'arm64'|'x64'} arch 目标 CPU 架构
 * @param {string} version 语义化版本号
 * @param {string} nodeDir 可选便携 Node 目录
 * @param {string} [cloudUrl=''] 可选预配置云端服务器基址
 * @returns {string} 生成的 tar.gz 绝对路径
 */
function buildMacosDesktopRelease(arch, version, nodeDir, cloudUrl = '') {
  const folderName = `yijing-divination-v${version}-macos-${arch}`;
  const stageParent = join(STAGE_ROOT, `macos-${arch}`);
  const pkgRoot = join(stageParent, folderName);
  const appBundle = join(pkgRoot, '易道卷宗.app');
  const contentsDir = join(appBundle, 'Contents');
  const macosDir = join(contentsDir, 'MacOS');
  const resourcesDir = join(contentsDir, 'Resources');

  rmSync(stageParent, { recursive: true, force: true });
  mkdirSync(macosDir, { recursive: true });
  mkdirSync(resourcesDir, { recursive: true });

  copyDesktopAppPayload(join(resourcesDir, 'app'), cloudUrl);
  copyPortableNodeRuntime(nodeDir, join(resourcesDir, 'runtime'), 'posix');

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>易道卷宗</string>
  <key>CFBundleExecutable</key>
  <string>YijingDivination</string>
  <key>CFBundleIdentifier</key>
  <string>com.yijing.divination</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>易道卷宗</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${version}</string>
  <key>CFBundleVersion</key>
  <string>${version}</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
  writeScriptFile(join(contentsDir, 'Info.plist'), infoPlist, false);

  const macosExec = `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RESOURCES_DIR="$(cd "$SCRIPT_DIR/../Resources" && pwd)"
if [ -x "$RESOURCES_DIR/runtime/bin/node" ]; then
  NODE_BIN="$RESOURCES_DIR/runtime/bin/node"
else
  NODE_BIN="$(command -v node)"
fi
exec "$NODE_BIN" "$RESOURCES_DIR/app/packaging/desktop/launcher.mjs" "$@"
`;
  writeScriptFile(join(macosDir, 'YijingDivination'), macosExec, true);

  const installSkillCommand = `#!/usr/bin/env bash
set -euo pipefail
BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
RESOURCES_DIR="$BASE_DIR/易道卷宗.app/Contents/Resources"
if [ -x "$RESOURCES_DIR/runtime/bin/node" ]; then
  NODE_BIN="$RESOURCES_DIR/runtime/bin/node"
else
  NODE_BIN="$(command -v node)"
fi
"$NODE_BIN" "$RESOURCES_DIR/app/src/cli.mjs" --install-skill detected
`;
  writeScriptFile(join(pkgRoot, 'install-skill.command'), installSkillCommand, true);

  const tarPath = join(RELEASES_DIR, `${folderName}.tar.gz`);
  createTarGzArchive(stageParent, folderName, tarPath);
  cleanupStageDir(stageParent);
  writeReleaseChecksums();

  process.stdout.write(`macOS (${arch}) 桌面发行包构建完成：${tarPath}\n`);
  return tarPath;
}

/**
 * 构建 Linux x64 桌面运行版压缩包（含启动脚本、一键 Skill 安装脚本、.desktop 菜单文件与安装脚本）。
 *
 * @param {string} version 语义化版本号
 * @param {string} nodeDir 可选便携 Node 目录
 * @param {string} [cloudUrl=''] 可选预配置云端服务器基址
 * @returns {string} 生成的 tar.gz 绝对路径
 */
function buildLinuxDesktopRelease(version, nodeDir, cloudUrl = '') {
  const folderName = `yijing-divination-v${version}-linux-x64`;
  const stageParent = join(STAGE_ROOT, 'linux-x64');
  const pkgRoot = join(stageParent, folderName);

  rmSync(stageParent, { recursive: true, force: true });
  mkdirSync(pkgRoot, { recursive: true });

  copyDesktopAppPayload(join(pkgRoot, 'app'), cloudUrl);
  copyPortableNodeRuntime(nodeDir, join(pkgRoot, 'runtime'), 'posix');

  const startSh = `#!/usr/bin/env bash
set -euo pipefail
APP_ROOT="$(cd "$(dirname "$0")" && pwd)"
if [ -x "$APP_ROOT/runtime/bin/node" ]; then
  NODE_BIN="$APP_ROOT/runtime/bin/node"
else
  NODE_BIN="$(command -v node)"
fi
exec "$NODE_BIN" "$APP_ROOT/app/packaging/desktop/launcher.mjs" "$@"
`;
  writeScriptFile(join(pkgRoot, 'yijing-divination.sh'), startSh, true);

  const installSkillSh = `#!/usr/bin/env bash
set -euo pipefail
APP_ROOT="$(cd "$(dirname "$0")" && pwd)"
if [ -x "$APP_ROOT/runtime/bin/node" ]; then
  NODE_BIN="$APP_ROOT/runtime/bin/node"
else
  NODE_BIN="$(command -v node)"
fi
"$NODE_BIN" "$APP_ROOT/app/src/cli.mjs" --install-skill detected
`;
  writeScriptFile(join(pkgRoot, 'install-skill.sh'), installSkillSh, true);

  const desktopEntry = `[Desktop Entry]
Type=Application
Name=易道卷宗
GenericName=Yijing Divination
Comment=正统易学排盘、本地 SQLite 卦簿与云端账号同步桌面工作台
Exec=__APP_ROOT__/yijing-divination.sh
Icon=yijing-divination
Terminal=false
Categories=Utility;Education;
StartupNotify=true
`;
  writeScriptFile(join(pkgRoot, 'yijing-divination.desktop'), desktopEntry, false);

  const installDesktopSh = `#!/usr/bin/env bash
set -euo pipefail
APP_ROOT="$(cd "$(dirname "$0")" && pwd)"
APPS_DIR="\${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICONS_DIR="\${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/apps"
mkdir -p "$APPS_DIR" "$ICONS_DIR"
sed "s|__APP_ROOT__|$APP_ROOT|g" "$APP_ROOT/yijing-divination.desktop" > "$APPS_DIR/yijing-divination.desktop"
if [ -f "$APP_ROOT/app/web/icon.svg" ]; then
  cp "$APP_ROOT/app/web/icon.svg" "$ICONS_DIR/yijing-divination.svg"
fi
echo "已安装桌面启动项至 $APPS_DIR/yijing-divination.desktop"
`;
  writeScriptFile(join(pkgRoot, 'install-desktop-entry.sh'), installDesktopSh, true);

  const tarPath = join(RELEASES_DIR, `${folderName}.tar.gz`);
  createTarGzArchive(stageParent, folderName, tarPath);
  cleanupStageDir(stageParent);
  writeReleaseChecksums();

  process.stdout.write(`Linux x64 桌面发行包构建完成：${tarPath}\n`);
  return tarPath;
}

/**
 * 统一调度指定目标构建任务。
 *
 * @param {{ target: string, nodeDir?: string, version?: string, cloudUrl?: string }} options 构建选项
 * @returns {string} 产物路径
 */
export function runBuildTarget(options) {
  const version = options.version ?? readPackageVersion();
  versionCode(version);
  const nodeDir = options.nodeDir || '';
  const cloudUrl = cloudOrigin(options.cloudUrl ?? '', { local: true });

  switch (options.target) {
    case 'web-offline':
      return buildWebOffline(cloudUrl, version);
    case 'android-assets':
      return buildAndroidAssets(cloudUrl, version);
    case 'skill':
      return buildSkillRelease(version);
    case 'win-x64':
      return buildWindowsDesktopRelease(version, nodeDir, cloudUrl);
    case 'macos-arm64':
      return buildMacosDesktopRelease('arm64', version, nodeDir, cloudUrl);
    case 'macos-x64':
      return buildMacosDesktopRelease('x64', version, nodeDir, cloudUrl);
    case 'linux-x64':
      return buildLinuxDesktopRelease(version, nodeDir, cloudUrl);
    default:
      throw new Error(`不支持的构建目标：${options.target}`);
  }
}

const isDirectRun = Boolean(process.argv[1]) &&
  resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isDirectRun) {
  runBuildTarget(parseBuildArgs(process.argv.slice(2)));
}
