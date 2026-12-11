#!/usr/bin/env node
/**
 * 重新打包便携 Skill，并校验仓库里的 dist 是否与当前 src 一致。
 * 新增、修改或删除任何未提交的打包文件都会失败，避免旧包进入发行。
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');

execFileSync(process.execPath, [resolve(root, 'skill', 'scripts', 'bundle-skill.mjs')], {
  cwd: root,
  stdio: 'inherit'
});

const status = execFileSync('git', ['status', '--porcelain', '--', 'dist/yijing-divination-skill'], {
  cwd: root,
  encoding: 'utf8'
}).trim();

if (status) {
  process.stderr.write(`便携 Skill 包与 src 不一致，请重新打包并提交：\n${status}\n`);
  process.exit(1);
}

console.log('便携 Skill 包与 src 一致。');
