import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..');
const WORKSPACE_TEMP_PARENT = resolve(PROJECT_ROOT, '..', 'temp');
const TAURI_ROOT = join(PROJECT_ROOT, 'packaging', 'tauri');
const SRC_TAURI_DIR = join(TAURI_ROOT, 'src-tauri');
const LAUNCHER_SCRIPT = join(PROJECT_ROOT, 'packaging', 'desktop', 'launcher.mjs');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * 创建测试专属隔离临时目录（优先落在工作区 temp/tauri-verifier，CI 无上层 temp 时回退系统临时目录）。
 *
 * @param {string} prefix 目录前缀
 * @returns {string} 新建隔离临时目录绝对路径
 */
function createVerifierTempDir(prefix) {
  const baseDir = existsSync(WORKSPACE_TEMP_PARENT)
    ? join(WORKSPACE_TEMP_PARENT, 'tauri-verifier')
    : tmpdir();
  mkdirSync(baseDir, { recursive: true });
  return mkdtempSync(join(baseDir, `${prefix}-`));
}

/**
 * 读取并解析 PNG 文件魔数与 IHDR 宽高尺寸。
 *
 * @param {string} filePath PNG 文件路径
 * @returns {{ width: number, height: number, bitDepth: number, colorType: number }} 解析后的 IHDR 信息
 */
function readPngInfo(filePath) {
  const buf = readFileSync(filePath);
  assert.ok(buf.length >= 33, `${filePath} 字节长度不足有效 PNG`);
  assert.ok(buf.subarray(0, 8).equals(PNG_SIGNATURE), `${filePath} 缺少标准 PNG 魔数`);
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', `${filePath} 首个块必须为 IHDR`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25]
  };
}

/**
 * 启动 Tauri 2 Sidecar 进程并等待其 stdout 输出单行 `YIJING_READY={...}` 握手载荷。
 *
 * @param {string} dbPath 隔离临时 SQLite 数据库路径
 * @returns {Promise<{ child: import('node:child_process').ChildProcess, ready: { url: string, port: number, dbPath: string, runtimeMode: string }, stderrLines: string[] }>} 运行句柄与握手信息
 */
function startTauriSidecar(dbPath) {
  return new Promise((resolveReady, rejectReady) => {
    const child = spawn(process.execPath, [LAUNCHER_SCRIPT, '--tauri-sidecar'], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, YIJING_DB_PATH: dbPath },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdoutBuffer = '';
    const stderrLines = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      rejectReady(new Error(`等待 YIJING_READY 超时；stderr=${stderrLines.join(' | ')}`));
    }, 8000);

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderrLines.push(chunk.trim());
    });

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() || '';
      for (const line of lines) {
        if (!settled && line.startsWith('YIJING_READY=')) {
          settled = true;
          clearTimeout(timer);
          resolveReady({ child, ready: JSON.parse(line.slice('YIJING_READY='.length)), stderrLines });
          return;
        }
      }
    });

    child.once('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectReady(new Error(`Sidecar 在握手前提前退出（code=${code}, signal=${signal}）；stderr=${stderrLines.join(' | ')}`));
    });
  });
}

test('门禁1A：Tauri 2 工程静态契约、v2 Schema 与 Rust 源码严谨审计', () => {
  assert.equal(existsSync(join(PROJECT_ROOT, 'packaging', 'electron')), false, '工作区不得残留 packaging/electron 目录');

  const tauriConf = JSON.parse(readFileSync(join(SRC_TAURI_DIR, 'tauri.conf.json'), 'utf8'));
  assert.equal(tauriConf.$schema, 'https://schema.tauri.app/config/2', '$schema 必须指向 Tauri v2');
  assert.equal(tauriConf.identifier, 'com.yijing.divination.desktop');
  assert.equal(tauriConf.mainBinaryName, 'yijing-divination-desktop');
  assert.equal(tauriConf.build?.frontendDist, '../dist');
  assert.equal(tauriConf.bundle?.active, true);
  assert.ok(Array.isArray(tauriConf.bundle?.resources) && tauriConf.bundle.resources.includes('resources/**/*'));
  for (const icon of ['icons/32x32.png', 'icons/128x128.png', 'icons/128x128@2x.png', 'icons/icon.icns', 'icons/icon.ico']) {
    assert.ok(tauriConf.bundle?.icon?.includes(icon), `bundle.icon 必须包含 ${icon}`);
  }
  assert.ok(tauriConf.bundle?.windows?.nsis?.languages?.includes('SimpChinese'), 'NSIS 必须配置 SimpChinese');
  assert.equal(tauriConf.tauri, undefined, '严禁包含 Tauri v1 废弃顶层 tauri 字段');
  assert.equal(tauriConf.package, undefined, '严禁包含 Tauri v1 废弃顶层 package 字段');

  const capability = JSON.parse(readFileSync(join(SRC_TAURI_DIR, 'capabilities', 'default.json'), 'utf8'));
  assert.equal(capability.identifier, 'default');
  assert.ok(Array.isArray(capability.windows) && capability.windows.includes('main'));
  for (const perm of ['core:default', 'core:window:default', 'core:app:default', 'core:event:default']) {
    assert.ok(capability.permissions?.includes(perm), `capabilities/default.json 缺少 ${perm}`);
  }

  const cargoToml = readFileSync(join(SRC_TAURI_DIR, 'Cargo.toml'), 'utf8');
  assert.match(cargoToml, /name\s*=\s*"yijing_divination_desktop_lib"/, 'Cargo.toml [lib] 名称必须与 main.rs 匹配');
  assert.match(cargoToml, /tauri\s*=\s*\{[^}]*version\s*=\s*"2"[^}]*tray-icon[^}]*image-png/, 'Cargo.toml 必须启用 tauri v2 + tray-icon + image-png');
  assert.match(cargoToml, /tauri-build\s*=\s*\{[^}]*version\s*=\s*"2"/, 'Cargo.toml 必须声明 tauri-build v2');
  assert.match(cargoToml, /tauri-plugin-single-instance\s*=\s*"2"/, 'Cargo.toml 必须声明 tauri-plugin-single-instance v2');

  const buildRs = readFileSync(join(SRC_TAURI_DIR, 'build.rs'), 'utf8');
  assert.match(buildRs, /tauri_build::build\(\)/);

  const mainRs = readFileSync(join(SRC_TAURI_DIR, 'src', 'main.rs'), 'utf8');
  assert.match(mainRs, /windows_subsystem\s*=\s*"windows"/);
  assert.match(mainRs, /yijing_divination_desktop_lib::run\(\)/);

  const libRs = readFileSync(join(SRC_TAURI_DIR, 'src', 'lib.rs'), 'utf8');
  for (const requiredToken of [
    '#[cfg(target_os = "windows")]',
    'CommandExt',
    'CREATE_NO_WINDOW',
    'tauri_plugin_single_instance::init',
    'TrayIconBuilder',
    'MenuBuilder',
    'SubmenuBuilder',
    'RunEvent::Exit',
    'child.stdin.take()',
    'child.kill()',
    'child.wait()',
    'YIJING_READY=',
    'window.navigate(',
    'desktop_open_url',
    'url.dll,FileProtocolHandler'
  ]) {
    assert.ok(libRs.includes(requiredToken), `lib.rs 缺少必需逻辑标识：${requiredToken}`);
  }
  assert.match(libRs, /"desktop_open_url",/, '远程回环页面必须允许调用 desktop_open_url');
  assert.match(libRs, /fn desktop_open_url\(url: String\)/, '桌面外链命令必须校验入参');
  assert.doesNotMatch(libRs, /window\.eval\(&script\)/, 'Tauri v2 WebviewWindow::eval 接受 impl Into<String>，禁止传 &String 触发 E0277');
  assert.match(libRs, /pub fn run\(\)[\s\S]*?let mut context = tauri::generate_context!\(\);/, '生产入口必须保留默认 Context，正常嵌入 macOS Info.plist');
  assert.match(libRs, /fn remote_loopback_acl_allows_window_and_custom_commands\(\)[\s\S]*?tauri::generate_context!\(\s*test\s*=\s*true\s*\)/, 'ACL 测试必须使用 test = true，避免 macOS 重复嵌入 _EMBED_INFO_PLIST');
});

test('门禁1B：prepare-assets.mjs 生成全套多分辨率图标（PNG/ICO/ICNS）与 app-bundle / runtime 资源', (t) => {
  const tempDir = createVerifierTempDir('assets');
  const fakeNodeDir = join(tempDir, 'fake-node');
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const project = join(tempDir, 'fixture');
  const tauri = join(project, 'packaging', 'tauri');
  const prepare = join(tauri, 'scripts', 'prepare-assets.mjs');
  const resourcesDir = join(tauri, 'src-tauri', 'resources');
  const distDir = join(tauri, 'dist');
  for (const file of ['src', 'web', 'skill', 'package.json', 'packaging/desktop/launcher.mjs',
    'packaging/scripts/release-policy.mjs', 'packaging/tauri/scripts/prepare-assets.mjs']) {
    const target = join(project, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(PROJECT_ROOT, file), target, { recursive: true });
  }

  mkdirSync(fakeNodeDir, { recursive: true });
  const fakeNodeBin = process.platform === 'win32'
    ? join(fakeNodeDir, 'node.exe')
    : join(fakeNodeDir, 'bin', 'node');
  mkdirSync(dirname(fakeNodeBin), { recursive: true });
  writeFileSync(fakeNodeBin, 'fake-portable-node-binary', 'utf8');

  execFileSync(
    process.execPath,
    [prepare, '--cloud-url', 'https://sync.yijing.test/', '--node-dir', fakeNodeDir],
    { cwd: project, encoding: 'utf8' }
  );

  const iconsDir = join(tauri, 'src-tauri', 'icons');
  const pngSpecs = [
    ['32x32.png', 32],
    ['128x128.png', 128],
    ['128x128@2x.png', 256],
    ['icon.png', 512]
  ];
  for (const [name, expectedSize] of pngSpecs) {
    const info = readPngInfo(join(iconsDir, name));
    assert.equal(info.width, expectedSize, `${name} 宽度应为 ${expectedSize}`);
    assert.equal(info.height, expectedSize, `${name} 高度应为 ${expectedSize}`);
    assert.equal(info.colorType, 6, `${name} 必须为 RGBA 32-bit PNG`);
  }

  const icoBuf = readFileSync(join(iconsDir, 'icon.ico'));
  assert.equal(icoBuf.readUInt16LE(0), 0, 'ICO reserved 必须为 0');
  assert.equal(icoBuf.readUInt16LE(2), 1, 'ICO type 必须为 1');
  const icoCount = icoBuf.readUInt16LE(4);
  assert.ok(icoCount >= 4, `ICO 帧数应 >= 4，实际 ${icoCount}`);
  for (let i = 0; i < icoCount; i++) {
    const entryOffset = 6 + i * 16;
    const sizeBytes = icoBuf.readUInt32LE(entryOffset + 8);
    const dataOffset = icoBuf.readUInt32LE(entryOffset + 12);
    assert.ok(icoBuf.subarray(dataOffset, dataOffset + 8).equals(PNG_SIGNATURE), `ICO 第 ${i + 1} 帧必须是有效 PNG`);
    assert.ok(sizeBytes > 32);
  }

  const icnsBuf = readFileSync(join(iconsDir, 'icon.icns'));
  assert.equal(icnsBuf.subarray(0, 4).toString('ascii'), 'icns', 'icon.icns 必须包含标准 icns 魔数');
  assert.equal(icnsBuf.readUInt32BE(4), icnsBuf.length, 'icon.icns 头长度字段必须等于实际字节数');
  const foundTypes = new Set();
  let pos = 8;
  while (pos + 8 <= icnsBuf.length) {
    const blockType = icnsBuf.subarray(pos, pos + 4).toString('ascii');
    const blockLen = icnsBuf.readUInt32BE(pos + 4);
    assert.ok(blockLen > 16 && pos + blockLen <= icnsBuf.length, `ICNS 块 ${blockType} 长度非法`);
    assert.ok(icnsBuf.subarray(pos + 8, pos + 16).equals(PNG_SIGNATURE), `ICNS 块 ${blockType} 内载荷必须为有效 PNG`);
    foundTypes.add(blockType);
    pos += blockLen;
  }
  for (const requiredType of ['ic07', 'ic08', 'ic09']) {
    assert.ok(foundTypes.has(requiredType), `icon.icns 缺少必需高分块 ${requiredType}`);
  }

  const bundleDir = join(resourcesDir, 'app-bundle');
  for (const rel of [
    'package.json',
    'src/server.mjs',
    'web/index.html',
    'web/app.js',
    'skill/SKILL.md',
    'packaging/desktop/launcher.mjs',
    'web/app-config.json'
  ]) {
    assert.ok(existsSync(join(bundleDir, rel)), `app-bundle 缺少 ${rel}`);
  }
  const appConfig = JSON.parse(readFileSync(join(bundleDir, 'web', 'app-config.json'), 'utf8'));
  assert.equal(appConfig.cloudServerUrl, 'https://sync.yijing.test');

  const stagedNode = join(resourcesDir, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
  assert.ok(existsSync(stagedNode), 'runtime 目录应包含复制后的便携 Node 可执行文件');

  const bootHtml = readFileSync(join(distDir, 'index.html'), 'utf8');
  assert.ok(bootHtml.includes('#F6F1E7') && bootHtml.includes('__yijingShowBootError'), 'dist/index.html 必须含宣纸背景与错误回调');

  // 验证 --preserve-staged 不会误删已注入的 runtime 与 app-config.json
  execFileSync(process.execPath, [prepare, '--preserve-staged'], { cwd: project, encoding: 'utf8' });
  assert.ok(existsSync(stagedNode), '--preserve-staged 不应删除已有 runtime');
  const preservedCfg = JSON.parse(readFileSync(join(bundleDir, 'web', 'app-config.json'), 'utf8'));
  assert.equal(preservedCfg.cloudServerUrl, 'https://sync.yijing.test');
});

test('门禁2A：Sidecar YIJING_READY 握手、SQLite 真实落库与 stdin EOF 3 秒内防僵尸退出', async (t) => {
  const tempDir = createVerifierTempDir('sidecar');
  const dbPath = join(tempDir, 'sidecar-test.db');
  const { child, ready } = await startTauriSidecar(dbPath);

  t.after(() => {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGKILL');
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  assert.match(ready.url, /^http:\/\/127\.0\.0\.1:\d+$/, 'Sidecar 必须绑定 127.0.0.1 随机端口');
  assert.ok(Number.isInteger(ready.port) && ready.port > 0);
  assert.equal(ready.runtimeMode, 'desktop');
  assert.equal(resolve(ready.dbPath), resolve(dbPath));

  const metaRes = await fetch(`${ready.url}/api/meta`);
  assert.equal(metaRes.status, 200);
  const meta = await metaRes.json();
  assert.equal(meta.runtimeMode, 'desktop');
  assert.equal(meta.supportsLocalHarnessInstall, true);

  const divineRes = await fetch(`${ready.url}/api/divine`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'liuyao',
      method: 'manual',
      lines: [8, 6, 7, 7, 7, 7],
      question: 'Tauri Sidecar 落库验证',
      category: 'health',
      ganzhiOverride: { monthBranch: '申', dayGanZhi: '戊午' }
    })
  });
  assert.equal(divineRes.status, 200);
  const divineData = await divineRes.json();
  assert.ok(divineData.chartId, '排盘必须生成 chartId');
  assert.ok(existsSync(dbPath), '排盘落库后必须真实创建临时 SQLite 数据库文件');

  const readingsRes = await fetch(`${ready.url}/api/readings`);
  assert.equal(readingsRes.status, 200);
  const readings = await readingsRes.json();
  assert.ok(
    Array.isArray(readings.items) && readings.items.some((item) => item.chartId === divineData.chartId),
    '落库记录必须可从本地 SQLite 查回'
  );

  // 关闭 stdin 模拟 Tauri 主进程退出/崩溃，断言 3 秒内优雅退出且退出码为 0
  const startedAt = Date.now();
  const exitResult = await new Promise((resolveExit, rejectExit) => {
    const watchdog = setTimeout(() => {
      child.kill('SIGKILL');
      rejectExit(new Error('关闭 stdin 后 Sidecar 未在 3000ms 内退出（存在僵尸进程风险）'));
    }, 3000);
    child.once('exit', (code, signal) => {
      clearTimeout(watchdog);
      resolveExit({ code, signal, elapsedMs: Date.now() - startedAt });
    });
    child.stdin.end();
  });

  assert.equal(exitResult.code, 0, `stdin EOF 后 Sidecar 必须以退出码 0 优雅退出，实际 code=${exitResult.code}, signal=${exitResult.signal}`);
  assert.ok(exitResult.elapsedMs < 3000, `Sidecar 退出耗时过长：${exitResult.elapsedMs}ms`);
});

test('门禁3A：CI/CD 流水线、根脚本、.gitignore 与前端原生菜单桥静态契约', () => {
  const rootPkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8'));
  const tauriPkg = JSON.parse(readFileSync(join(TAURI_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.dependencies, undefined, '主项目 package.json 必须保持零外部运行依赖');
  assert.equal(rootPkg.devDependencies, undefined, '主项目 package.json 不得引入开发依赖污染');
  assert.equal(rootPkg.scripts['desktop:tauri:install'], 'npm --prefix packaging/tauri install');
  assert.equal(rootPkg.scripts['desktop:tauri:prepare'], 'node packaging/tauri/scripts/prepare-assets.mjs');
  assert.equal(rootPkg.scripts['desktop:tauri'], 'npm --prefix packaging/tauri run dev');
  assert.equal(rootPkg.scripts['build:tauri'], 'npm --prefix packaging/tauri run build');
  assert.equal(tauriPkg.scripts?.tauri, 'node ./scripts/run-tauri.mjs');
  assert.equal(tauriPkg.scripts?.dev, 'node ./scripts/run-tauri.mjs dev');
  assert.equal(tauriPkg.scripts?.build, 'node ./scripts/run-tauri.mjs build');
  assert.ok(tauriPkg.devDependencies?.['@tauri-apps/cli']);
  assert.ok(existsSync(join(TAURI_ROOT, 'scripts', 'run-tauri.mjs')), '缺少 Tauri 零摩擦引导脚本 scripts/run-tauri.mjs');

  const gitignore = readFileSync(join(PROJECT_ROOT, '.gitignore'), 'utf8');
  for (const rule of [
    'packaging/tauri/node_modules/',
    'packaging/tauri/dist/',
    'packaging/tauri/src-tauri/target/',
    'packaging/tauri/src-tauri/resources/',
    'packaging/tauri/src-tauri/gen/'
  ]) {
    assert.ok(gitignore.includes(rule), `.gitignore 缺少屏蔽规则 ${rule}`);
  }
  assert.ok(!gitignore.includes('packaging/tauri/src-tauri/icons/'), '.gitignore 不应屏蔽受控的 src-tauri/icons/');

  const ciYml = readFileSync(join(PROJECT_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  for (const token of [
    'tauri-check:',
    'ubuntu-24.04',
    'windows-2025',
    'macos-15',
    'node packaging/tauri/scripts/prepare-assets.mjs',
    'cargo +1.100.1 test --locked --manifest-path packaging/tauri/src-tauri/Cargo.toml'
  ]) {
    assert.ok(ciYml.includes(token), `ci.yml 缺少必需步骤/配置：${token}`);
  }

  const releaseYml = readFileSync(join(PROJECT_ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  for (const token of [
    'bundles: nsis,msi',
    'target: macos-arm64',
    'target: macos-x64',
    'bundles: app',
    'create-macos-dmg.sh',
    'bundles: appimage,deb',
    'uses: ./.github/workflows/ci.yml',
    '--node-dir',
    'build-android:',
    'build-skill:',
    'SHA256SUMS.txt',
    '--generate-notes',
    '本次更新'
  ]) {
    assert.ok(releaseYml.includes(token), `release.yml 缺少必需发行配置：${token}`);
  }

  const dockerPublishYml = readFileSync(join(PROJECT_ROOT, '.github', 'workflows', 'docker-publish.yml'), 'utf8');
  for (const token of [
    'types: [published]',
    'username: stardustll',
    'DOCKERHUB_TOKEN',
    'yijing-divination:',
    'platforms: linux/amd64,linux/arm64',
    'docker/setup-qemu-action@c7c53464625b32c7a7e944ae62b3e17d2b600130',
    'docker/setup-buildx-action@8d2750c68a42422c14e847fe6c8ac0403b4cbd6f',
    'docker/login-action@c94ce9fb468520275223c153574b00df6fe4bcc9',
    'docker/build-push-action@10e90e3645eae34f1e60eeb005ba3a3d33f178e8'
  ]) {
    assert.ok(dockerPublishYml.includes(token), `docker-publish.yml 缺少必需配置：${token}`);
  }
  assert.match(dockerPublishYml, /if \[\[ "\$PRERELEASE" != "true" \]\]/, 'Docker 预发行版本不得覆盖 latest 标签');
  assert.match(dockerPublishYml, /RELEASE_TAG.*package_version/s, 'Docker 镜像发布前必须核对 release tag 与 package.json 版本');
  assert.doesNotMatch(dockerPublishYml, /pull_request:/, 'PR 工作流不得获取 Docker Hub 发布凭据');

  assert.doesNotMatch(releaseYml, /repos\/\$GITHUB_REPOSITORY\/releases\?per_page=/, '创建草稿前不得调用多余的 Releases 列表 API');
  assert.match(releaseYml, /gh release create[\s\S]*--draft[\s\S]*--notes/, '必须由 gh release create 创建草稿并传入说明');

  const appJs = readFileSync(join(PROJECT_ROOT, 'web', 'app.js'), 'utf8');
  assert.ok(appJs.includes('window.__yijingDesktopAction = handleDesktopAction'), 'web/app.js 必须挂载 window.__yijingDesktopAction');
  for (const action of ['view-cast', 'view-workbench', 'view-library', 'view-ledger', 'view-strategy', 'open-ai', 'open-account', 'open-skill-install']) {
    assert.ok(appJs.includes(`'${action}'`), `web/app.js 原生桥缺少动作 ${action}`);
  }
});
