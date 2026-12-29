/**
 * @fileoverview 读取根 package.json 版本号，供 Vite / tsup / Vitest 构建配置注入编译期常量。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 根 package.json 声明的应用版本号。 */
export const APP_VERSION = String(JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')).version).trim();

/** esbuild/Vite 编译期替换表：将 `__YIJING_APP_VERSION__` 替换为当前版本字符串。 */
export const APP_VERSION_DEFINE = {
  __YIJING_APP_VERSION__: JSON.stringify(APP_VERSION)
};
