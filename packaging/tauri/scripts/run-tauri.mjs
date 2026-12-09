#!/usr/bin/env node
/**
 * 易道卷宗 Tauri 2 零摩擦本地引导脚本。
 * 自动补齐缺失的 @tauri-apps/cli 依赖与 ~/.cargo/bin 工具链路径，并透传参数与退出码启动本地 Tauri CLI。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TAURI_ROOT = resolve(HERE, '..');

/**
 * 检查本地 Tauri CLI 依赖与 Rust/Cargo 工具链，并透传 CLI 参数启动 Tauri。
 *
 * @param {string[]} [args] 透传给 Tauri CLI 的参数列表（如 `['dev']`、`['build']`）
 * @returns {number} 子进程退出码
 */
export function runTauri(args = process.argv.slice(2)) {
  const isWin = process.platform === 'win32';
  const tauriBin = join(TAURI_ROOT, 'node_modules', '.bin', isWin ? 'tauri.cmd' : 'tauri');
  const tauriEntry = join(TAURI_ROOT, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');

  if (!existsSync(tauriBin)) {
    process.stdout.write('[tauri] 未检测到本地 @tauri-apps/cli，正在自动执行 npm install...\n');
    const installResult = isWin
      ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm install'], {
          cwd: TAURI_ROOT,
          stdio: 'inherit'
        })
      : spawnSync('npm', ['install'], {
          cwd: TAURI_ROOT,
          stdio: 'inherit'
        });
    if (installResult.status !== 0) {
      return installResult.status ?? 1;
    }
  }

  const env = { ...process.env };
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH';
  const cargoName = isWin ? 'cargo.exe' : 'cargo';
  const pathDirs = (env[pathKey] || '').split(delimiter).filter(Boolean);
  const hasCargoInPath = pathDirs.some((dir) => existsSync(join(dir, cargoName)));

  if (!hasCargoInPath) {
    const cargoBinDir = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin');
    if (existsSync(join(cargoBinDir, cargoName))) {
      env[pathKey] = env[pathKey] ? `${cargoBinDir}${delimiter}${env[pathKey]}` : cargoBinDir;
      process.stdout.write(`[tauri] 已自动补充 Rust 工具链路径：${cargoBinDir}\n`);
    } else {
      process.stderr.write(
        '[tauri] 未检测到 Rust / Cargo 工具链，请先安装 Rust：https://rustup.rs/（Windows 可执行 winget install Rustlang.Rustup）。\n'
      );
      return 1;
    }
  }

  if (args[0] === 'dev') {
    const runtimeDir = join(TAURI_ROOT, 'src-tauri', 'resources', 'runtime');
    for (const candidate of [join(runtimeDir, 'node.exe'), join(runtimeDir, 'node')]) {
      if (existsSync(candidate) && statSync(candidate).size < 4096) {
        rmSync(runtimeDir, { recursive: true, force: true });
        process.stdout.write('[tauri] 已清理测试残留的非可执行 runtime 占位文件。\n');
        break;
      }
    }
  }

  const runResult = existsSync(tauriEntry)
    ? spawnSync(process.execPath, [tauriEntry, ...args], {
        cwd: TAURI_ROOT,
        env,
        stdio: 'inherit'
      })
    : spawnSync(tauriBin, args, {
        cwd: TAURI_ROOT,
        env,
        stdio: 'inherit',
        shell: isWin
      });

  return runResult.status ?? 1;
}

const isDirectRun = Boolean(process.argv[1]) &&
  resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isDirectRun) {
  process.exit(runTauri());
}
