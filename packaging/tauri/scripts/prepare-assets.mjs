#!/usr/bin/env node
/**
 * 易道卷宗 Tauri 2 桌面资源与多分辨率图标准备脚本（零外部依赖）。
 * 1. 基于解析 SDF 抗锯齿渲染朱砂印章「易」纹样，输出 PNG（32/128/256/512）、Windows ICO（6 帧）与 macOS ICNS（6 块）；
 * 2. 清理并同步运行期后端与前端资源至 `src-tauri/resources/app-bundle/`（支持 `--cloud-url` 预写 `app-config.json`）；
 * 3. 可选接收 `--node-dir <path>`（或 `YIJING_NODE_DIR`）将便携 Node 24 可执行文件复制至 `src-tauri/resources/runtime/`；
 * 4. 生成宣纸底色加载过渡页 `packaging/tauri/dist/index.html` 供 Tauri `frontendDist` 零白屏冷启动。
 */
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudOrigin } from '../../scripts/release-policy.mjs';
import { deflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const TAURI_ROOT = resolve(HERE, '..');
const PROJECT_ROOT = resolve(TAURI_ROOT, '..', '..');
const SRC_TAURI_DIR = join(TAURI_ROOT, 'src-tauri');
const ICONS_DIR = join(SRC_TAURI_DIR, 'icons');
const RESOURCES_DIR = join(SRC_TAURI_DIR, 'resources');
const APP_BUNDLE_DIR = join(RESOURCES_DIR, 'app-bundle');
const RUNTIME_DIR = join(RESOURCES_DIR, 'runtime');
const DIST_DIR = join(TAURI_ROOT, 'dist');

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const YI_GLYPH_STROKES = (() => {
  const strokes = [
    // 上部「日」字四框与中横
    { x1: 0.34, y1: 0.23, x2: 0.66, y2: 0.23, r: 0.025 },
    { x1: 0.34, y1: 0.335, x2: 0.66, y2: 0.335, r: 0.022 },
    { x1: 0.34, y1: 0.44, x2: 0.66, y2: 0.44, r: 0.025 },
    { x1: 0.34, y1: 0.23, x2: 0.34, y2: 0.44, r: 0.026 },
    { x1: 0.66, y1: 0.23, x2: 0.66, y2: 0.44, r: 0.026 },
    // 下部「勿」横梁
    { x1: 0.355, y1: 0.525, x2: 0.735, y2: 0.525, r: 0.025 }
  ];
  const curves = [
    // 首撇
    [0.405, 0.445, 0.345, 0.545, 0.245, 0.625, 0.024, 0.019],
    // 右折竖弯
    [0.735, 0.525, 0.72, 0.675, 0.645, 0.768, 0.025, 0.023],
    // 底钩
    [0.645, 0.768, 0.605, 0.78, 0.555, 0.735, 0.023, 0.019],
    // 内第一撇
    [0.475, 0.525, 0.415, 0.64, 0.30, 0.72, 0.023, 0.018],
    // 内第二撇
    [0.605, 0.525, 0.535, 0.67, 0.405, 0.775, 0.023, 0.018]
  ];
  for (const [x0, y0, cx, cy, x2, y2, r0, r1] of curves) {
    const steps = 6;
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps;
      const t1 = (i + 1) / steps;
      const a0 = (1 - t0) * (1 - t0);
      const b0 = 2 * (1 - t0) * t0;
      const c0 = t0 * t0;
      const a1 = (1 - t1) * (1 - t1);
      const b1 = 2 * (1 - t1) * t1;
      const c1 = t1 * t1;
      strokes.push({
        x1: a0 * x0 + b0 * cx + c0 * x2,
        y1: a0 * y0 + b0 * cy + c0 * y2,
        x2: a1 * x0 + b1 * cx + c1 * x2,
        y2: a1 * y0 + b1 * cy + c1 * y2,
        r: r0 + (r1 - r0) * ((t0 + t1) * 0.5)
      });
    }
  }
  return strokes;
})();

/**
 * 使用解析有向距离场（SDF）抗锯齿渲染朱砂印章「易」RGBA 像素缓冲区（与 web/icon.svg 保持一致视觉规范）。
 *
 * @param {number} size 目标正方形边长（像素）
 * @returns {Uint8Array} 长度为 size * size * 4 的 RGBA 字节数组
 */
export function renderSealRgba(size) {
  const rgba = new Uint8Array(size * size * 4);
  const strokeBoost = size <= 24 ? 0.008 : (size <= 48 ? 0.004 : 0);

  for (let py = 0; py < size; py++) {
    const ny = (py + 0.5) / size;
    const cy = Math.abs(ny - 0.5);
    // 印章底色纵向微渐变（#B5382B -> #96291F）
    const gradT = Math.max(0, Math.min(1, (ny - 0.05) / 0.9));
    const baseR = 181 + (150 - 181) * gradT;
    const baseG = 56 + (41 - 56) * gradT;
    const baseB = 43 + (31 - 43) * gradT;

    for (let px = 0; px < size; px++) {
      const nx = (px + 0.5) / size;
      const cx = Math.abs(nx - 0.5);

      // 1. 外圆角印章本体 SDF（范围 [0.047, 0.953]，半宽 0.453，圆角 0.086）
      const qx0 = cx - (0.453 - 0.086);
      const qy0 = cy - (0.453 - 0.086);
      const sdOuter = Math.hypot(Math.max(qx0, 0), Math.max(qy0, 0)) + Math.min(Math.max(qx0, qy0), 0) - 0.086;
      const outerAlpha = Math.max(0, Math.min(1, 0.5 - sdOuter * size));
      if (outerAlpha <= 0) continue;

      // 2. 宣纸素白双层印框 SDF
      const qx1 = cx - (0.398 - 0.055);
      const qy1 = cy - (0.398 - 0.055);
      const sdBorder1 = Math.abs(
        Math.hypot(Math.max(qx1, 0), Math.max(qy1, 0)) + Math.min(Math.max(qx1, qy1), 0) - 0.055
      ) - (0.0135 + strokeBoost * 0.4);
      const border1Alpha = Math.max(0, Math.min(1, 0.5 - sdBorder1 * size)) * 0.88;

      const qx2 = cx - (0.355 - 0.035);
      const qy2 = cy - (0.355 - 0.035);
      const sdBorder2 = Math.abs(
        Math.hypot(Math.max(qx2, 0), Math.max(qy2, 0)) + Math.min(Math.max(qx2, qy2), 0) - 0.035
      ) - (0.0045 + strokeBoost * 0.2);
      const border2Alpha = size >= 32 ? Math.max(0, Math.min(1, 0.5 - sdBorder2 * size)) * 0.45 : 0;

      // 3. 朱印中央「易」字胶囊笔画 SDF 并集
      let minGlyphDist = 1;
      for (let i = 0; i < YI_GLYPH_STROKES.length; i++) {
        const s = YI_GLYPH_STROKES[i];
        const dx = s.x2 - s.x1;
        const dy = s.y2 - s.y1;
        const lenSq = dx * dx + dy * dy;
        const t = Math.max(0, Math.min(1, ((nx - s.x1) * dx + (ny - s.y1) * dy) / lenSq));
        const d = Math.hypot(nx - (s.x1 + dx * t), ny - (s.y1 + dy * t)) - (s.r + strokeBoost);
        if (d < minGlyphDist) minGlyphDist = d;
      }
      const glyphAlpha = Math.max(0, Math.min(1, 0.5 - minGlyphDist * size));

      // 4. 将素白（#FCF9F2）前景按最大覆盖度混合至朱砂印底
      const fgAlpha = Math.max(glyphAlpha, border1Alpha, border2Alpha);
      const r = Math.round(baseR * (1 - fgAlpha) + 252 * fgAlpha);
      const g = Math.round(baseG * (1 - fgAlpha) + 249 * fgAlpha);
      const b = Math.round(baseB * (1 - fgAlpha) + 242 * fgAlpha);

      const idx = (py * size + px) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = Math.round(outerAlpha * 255);
    }
  }
  return rgba;
}

/**
 * 将 RGBA 像素数据编码为标准 32-bit PNG 二进制缓冲区（零外部依赖）。
 *
 * @param {number} width 图像宽度（像素）
 * @param {number} height 图像高度（像素）
 * @param {Uint8Array} rgba 原始 RGBA 像素数组
 * @returns {Buffer} 完整 PNG 文件字节流
 */
export function encodePng(width, height, rgba) {
  const crc32 = (buf) => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type, data) => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, crcInput, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, rowStart + 1);
  }
  const compressed = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * 将多尺寸 PNG 帧封装为标准 Windows ICO 容器（PNG-in-ICO，支持 16/32/48/64/128/256 分辨率）。
 *
 * @param {Array<{ size: number, png: Buffer }>} frames 按尺寸排列的 PNG 帧列表
 * @returns {Buffer} 完整 ICO 文件字节流
 */
export function encodeIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: ICON
  header.writeUInt16LE(frames.length, 4);

  const entries = [];
  let offset = 6 + frames.length * 16;
  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0; // palette colors
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bit count
    entry.writeUInt32LE(frame.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += frame.png.length;
  }
  return Buffer.concat([header, ...entries, ...frames.map((f) => f.png)]);
}

/**
 * 将多尺寸 PNG 帧封装为标准 Apple ICNS 容器（含 icp4/icp5/icp6/ic07/ic08/ic09 PNG 块）。
 *
 * @param {Array<{ ostype: string, png: Buffer }>} blocks Apple ICNS 块类型与 PNG 数据列表
 * @returns {Buffer} 完整 ICNS 文件字节流
 */
export function encodeIcns(blocks) {
  const chunks = blocks.map(({ ostype, png }) => {
    const header = Buffer.alloc(8);
    header.write(ostype, 0, 4, 'ascii');
    header.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([header, png]);
  });
  const totalSize = 8 + chunks.reduce((sum, buf) => sum + buf.length, 0);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(totalSize, 4);
  return Buffer.concat([fileHeader, ...chunks]);
}

/**
 * 仅在字节内容变化时写入文件，避免无意义的 mtime 变化触发 Tauri dev 重建。
 *
 * @param {string} filePath 目标文件路径
 * @param {Buffer|string} data 待写入内容
 * @returns {void}
 */
function writeIfChanged(filePath, data) {
  const next = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (existsSync(filePath) && readFileSync(filePath).equals(next)) return;
  writeFileSync(filePath, next);
}

/**
 * 准备 Tauri 2 构建所需的全部静态图标、宣纸加载过渡页、后端应用资源包与可选便携 Node 24 运行时。
 *
 * @param {object} [options] 可选配置（默认解析命令行 --node-dir、--cloud-url、--preserve-staged 与对应环境变量）
 * @param {string} [options.nodeDir] 可选便携 Node 24 目录路径
 * @param {string} [options.cloudUrl] 可选预配置云端同步服务器基址
 * @param {boolean} [options.preserveStaged] 未显式传参时保留已预置的 runtime 与 app-config.json（供 beforeBuildCommand 调用）
 * @returns {{ iconsDir: string, appBundleDir: string, runtimeDir: string, distDir: string, bundledNodePath: string }} 资源路径汇总
 */
export function prepareTauriAssets(options = {}) {
  const argv = process.argv.slice(2);
  let cliNodeDir = '';
  let cliCloudUrl;
  let cliPreserve = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--preserve-staged') cliPreserve = true;
    else if (arg === '--node-dir') cliNodeDir = argv[++i] || '';
    else if (arg.startsWith('--node-dir=')) cliNodeDir = arg.slice(11);
    else if (arg === '--cloud-url') cliCloudUrl = argv[++i] || '';
    else if (arg.startsWith('--cloud-url=')) cliCloudUrl = arg.slice(12);
  }

  const preserveStaged = options.preserveStaged ?? cliPreserve;
  const nodeDirRaw = options.nodeDir ?? (cliNodeDir || process.env.YIJING_NODE_DIR || '');
  const nodeDir = nodeDirRaw ? resolve(nodeDirRaw) : '';
  const hasExplicitCloudUrl = options.cloudUrl !== undefined
    || cliCloudUrl !== undefined
    || (process.env.YIJING_CLOUD_URL !== undefined && process.env.YIJING_CLOUD_URL !== '');
  const cloudUrl = cloudOrigin(options.cloudUrl ?? cliCloudUrl ?? process.env.YIJING_CLOUD_URL ?? '', { local: true });

  // 1. 生成全套多分辨率 PNG / ICO / ICNS 图标
  mkdirSync(ICONS_DIR, { recursive: true });
  const sizes = [16, 32, 48, 64, 128, 256, 512];
  const pngBySize = new Map();
  for (const s of sizes) {
    pngBySize.set(s, encodePng(s, s, renderSealRgba(s)));
  }

  writeIfChanged(join(ICONS_DIR, '32x32.png'), pngBySize.get(32));
  writeIfChanged(join(ICONS_DIR, '128x128.png'), pngBySize.get(128));
  writeIfChanged(join(ICONS_DIR, '128x128@2x.png'), pngBySize.get(256));
  writeIfChanged(join(ICONS_DIR, 'icon.png'), pngBySize.get(512));
  writeIfChanged(
    join(ICONS_DIR, 'icon.ico'),
    encodeIco([16, 32, 48, 64, 128, 256].map((size) => ({ size, png: pngBySize.get(size) })))
  );
  writeIfChanged(
    join(ICONS_DIR, 'icon.icns'),
    encodeIcns([
      { ostype: 'icp4', png: pngBySize.get(16) },
      { ostype: 'icp5', png: pngBySize.get(32) },
      { ostype: 'icp6', png: pngBySize.get(64) },
      { ostype: 'ic07', png: pngBySize.get(128) },
      { ostype: 'ic08', png: pngBySize.get(256) },
      { ostype: 'ic09', png: pngBySize.get(512) }
    ])
  );

  // 2. 干净复制运行所需应用包至 src-tauri/resources/app-bundle/
  const existingAppConfigPath = join(APP_BUNDLE_DIR, 'web', 'app-config.json');
  const preservedAppConfig = preserveStaged && !hasExplicitCloudUrl && existsSync(existingAppConfigPath)
    ? readFileSync(existingAppConfigPath, 'utf8')
    : null;

  rmSync(APP_BUNDLE_DIR, { recursive: true, force: true });
  mkdirSync(join(APP_BUNDLE_DIR, 'packaging', 'desktop'), { recursive: true });

  const copyFilter = (srcPath) => {
    const name = basename(srcPath);
    if (name === 'node_modules' || name === '.git' || name === '.DS_Store' || name === 'Thumbs.db') return false;
    if (/\.(db|db-wal|db-shm|log)$/i.test(name)) return false;
    return true;
  };
  cpSync(join(PROJECT_ROOT, 'src'), join(APP_BUNDLE_DIR, 'src'), { recursive: true, filter: copyFilter });
  cpSync(join(PROJECT_ROOT, 'web'), join(APP_BUNDLE_DIR, 'web'), { recursive: true, filter: copyFilter });
  cpSync(join(PROJECT_ROOT, 'skill'), join(APP_BUNDLE_DIR, 'skill'), { recursive: true, filter: copyFilter });
  cpSync(
    join(PROJECT_ROOT, 'packaging', 'desktop', 'launcher.mjs'),
    join(APP_BUNDLE_DIR, 'packaging', 'desktop', 'launcher.mjs')
  );
  cpSync(join(PROJECT_ROOT, 'package.json'), join(APP_BUNDLE_DIR, 'package.json'));

  if (hasExplicitCloudUrl && cloudUrl) {
    writeFileSync(
      existingAppConfigPath,
      `${JSON.stringify({ cloudServerUrl: cloudUrl }, null, 2)}\n`,
      'utf8'
    );
  } else if (preservedAppConfig !== null) {
    writeFileSync(existingAppConfigPath, preservedAppConfig, 'utf8');
  }

  // 3. 可选嵌入便携 Node 24 二进制至 src-tauri/resources/runtime/
  let bundledNodePath = '';
  if (nodeDir) {
    const candidates = process.platform === 'win32'
      ? [join(nodeDir, 'node.exe'), join(nodeDir, 'bin', 'node.exe'), join(nodeDir, 'bin', 'node'), join(nodeDir, 'node')]
      : [join(nodeDir, 'bin', 'node'), join(nodeDir, 'node'), join(nodeDir, 'node.exe')];
    const sourceNode = candidates.find((p) => existsSync(p));
    if (!sourceNode) {
      throw new Error(`未在 --node-dir 目录中找到 Node 可执行文件：${nodeDir}`);
    }
    rmSync(RUNTIME_DIR, { recursive: true, force: true });
    mkdirSync(RUNTIME_DIR, { recursive: true });
    const targetName = sourceNode.toLowerCase().endsWith('.exe') ? 'node.exe' : 'node';
    bundledNodePath = join(RUNTIME_DIR, targetName);
    cpSync(sourceNode, bundledNodePath);
    if (process.platform !== 'win32') {
      chmodSync(bundledNodePath, 0o755);
    }
  } else if (!preserveStaged) {
    rmSync(RUNTIME_DIR, { recursive: true, force: true });
  } else {
    const existingWin = join(RUNTIME_DIR, 'node.exe');
    const existingUnix = join(RUNTIME_DIR, 'node');
    bundledNodePath = existsSync(existingWin) ? existingWin : (existsSync(existingUnix) ? existingUnix : '');
  }

  // 4. 生成宣纸底色零白屏启动过渡页 packaging/tauri/dist/index.html
  mkdirSync(DIST_DIR, { recursive: true });
  const bootHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>易道卷宗 · 正在启动</title>
  <style>
    :root {
      color-scheme: light;
      --paper: #F6F1E7;
      --card: #FCF9F2;
      --ink: #1D1C1A;
      --muted: #6C6358;
      --cinnabar: #A93226;
      --border: #DDD2BE;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%;
      height: 100%;
      background: var(--paper);
      color: var(--ink);
      font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "Microsoft YaHei", serif;
      display: flex;
      align-items: center;
      justify-content: center;
      user-select: none;
      overflow: hidden;
    }
    .boot-dragbar {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      height: 40px;
      display: flex;
      align-items: center;
      justify-content: flex-end;
      padding: 0 10px;
    }
    .boot-close {
      width: 30px;
      height: 30px;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--muted);
      font-size: 18px;
      line-height: 1;
      cursor: pointer;
    }
    .boot-close:hover {
      background: rgba(169, 50, 38, 0.12);
      color: var(--cinnabar);
    }
    .boot-card {
      text-align: center;
      padding: 40px 48px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 20px;
      box-shadow: 0 10px 30px rgba(42, 33, 20, 0.06);
      max-width: 560px;
      width: calc(100% - 48px);
    }
    .seal {
      width: 68px;
      height: 68px;
      margin: 0 auto 20px;
      border-radius: 14px;
      background: var(--cinnabar);
      color: #FCF9F2;
      font-size: 36px;
      font-weight: 700;
      line-height: 68px;
      letter-spacing: 0;
      box-shadow: inset 0 0 0 3px rgba(252, 249, 242, 0.78), 0 4px 14px rgba(169, 50, 38, 0.22);
    }
    h1 {
      font-size: 22px;
      font-weight: 700;
      letter-spacing: 0.14em;
      margin-bottom: 10px;
    }
    .subtitle {
      font-size: 14px;
      color: var(--muted);
      line-height: 1.7;
    }
    .progress-bar {
      margin: 22px auto 0;
      width: 168px;
      height: 2px;
      background: rgba(169, 50, 38, 0.16);
      border-radius: 2px;
      overflow: hidden;
      position: relative;
    }
    .progress-bar::after {
      content: "";
      position: absolute;
      inset: 0;
      width: 45%;
      background: var(--cinnabar);
      animation: slide 1.25s ease-in-out infinite;
    }
    .error-box {
      display: none;
      margin-top: 18px;
      padding: 12px 14px;
      border-radius: 10px;
      background: rgba(169, 50, 38, 0.08);
      border: 1px solid rgba(169, 50, 38, 0.28);
      color: var(--cinnabar);
      font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
      font-size: 12px;
      text-align: left;
      line-height: 1.6;
      user-select: text;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 240px;
      overflow-y: auto;
    }
    @keyframes slide {
      0% { transform: translateX(-110%); }
      100% { transform: translateX(250%); }
    }
  </style>
</head>
<body>
  <div class="boot-dragbar" data-tauri-drag-region>
    <button id="boot-close-btn" class="boot-close" type="button" title="关闭窗口" aria-label="关闭窗口">&times;</button>
  </div>
  <main class="boot-card">
    <div class="seal" aria-hidden="true">易</div>
    <h1>易道卷宗</h1>
    <p id="boot-status" class="subtitle">易道卷宗 · 正在启动本地排盘引擎…</p>
    <div id="boot-progress" class="progress-bar" aria-hidden="true"></div>
    <div id="boot-error" class="error-box" role="alert"></div>
  </main>
  <script>
    window.__yijingShowBootError = function showBootError(message) {
      var statusEl = document.getElementById('boot-status');
      var barEl = document.getElementById('boot-progress');
      var errEl = document.getElementById('boot-error');
      if (statusEl) statusEl.textContent = '本地排盘引擎启动失败';
      if (barEl) barEl.style.display = 'none';
      if (errEl) {
        errEl.style.display = 'block';
        errEl.textContent = String(message || '未知错误，请确认 Node 24 运行时完整后重试。');
      }
    };
    if (window.__YIJING_PENDING_BOOT_ERROR__) {
      window.__yijingShowBootError(window.__YIJING_PENDING_BOOT_ERROR__);
    }
    var closeBtn = document.getElementById('boot-close-btn');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) {
          window.__TAURI__.core.invoke('desktop_window_close');
        } else {
          window.close();
        }
      });
    }
  </script>
</body>
</html>
`;
  writeFileSync(join(DIST_DIR, 'index.html'), bootHtml, 'utf8');

  process.stdout.write(`Tauri 2 资源与图标准备完成：\n`);
  process.stdout.write(`  icons:      ${ICONS_DIR}\n`);
  process.stdout.write(`  app-bundle: ${APP_BUNDLE_DIR}\n`);
  process.stdout.write(`  dist:       ${DIST_DIR}\n`);
  if (bundledNodePath) {
    process.stdout.write(`  runtime:    ${bundledNodePath}\n`);
  }
  return { iconsDir: ICONS_DIR, appBundleDir: APP_BUNDLE_DIR, runtimeDir: RUNTIME_DIR, distDir: DIST_DIR, bundledNodePath };
}

const isDirectRun = Boolean(process.argv[1]) &&
  resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isDirectRun) {
  prepareTauriAssets();
}
