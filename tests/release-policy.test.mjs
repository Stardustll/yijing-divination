import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudOrigin, releaseCloudOrigin, verifyRelease, versionCode } from '../packaging/scripts/release-policy.mjs';

test('发行版本、MSI 上限和 Android 编码进位', () => {
  assert.equal(versionCode('255.99.99'), 2559999);
  assert.equal(versionCode('0.99.99') + 1, versionCode('1.0.0'));
  for (const v of ['0.0.0', '01.2.3', 'v1.2.3', '1.0.0-rc.1', '1.2.3+meta', '256.0.1',
    '1.100.0', '1.2.100', '1.2.3\n', '../1.2.3', '', undefined]) assert.throws(() => versionCode(v));
});

test('云地址发布与本地 USB 调试分离，拒绝工作流输出注入', () => {
  assert.equal(cloudOrigin(''), '');
  assert.equal(cloudOrigin('https://Example.org:443/'), 'https://example.org');
  assert.equal(cloudOrigin('https://example.org:444'), 'https://example.org:444');
  assert.equal(cloudOrigin('http://127.0.0.1:3864', { local: true }), 'http://127.0.0.1:3864');
  for (const url of ['http://127.0.0.1:3864', 'http://example.org', 'https://a.test/path', 'file:///tmp',
    'https://a.test?', 'https://a.test#', 'https://u:p@a.test', 'https://a.test\nkey=value',
    'https://a.test\\evil', 'https://a.test/%0a']) assert.throws(() => cloudOrigin(url));
  assert.throws(() => cloudOrigin('http://example.org', { local: true }));
});

test('临时仓库：轻量和附注标签指向 HEAD；缺失、移动、错误事件或版本不能构建', t => {
  const dir = mkdtempSync(join(tmpdir(), 'yijing-release-policy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid.test',
    '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', ...args], {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
  // 生成隔离的 Git 对象，不依赖开发者仓库、网络、签名或全局身份。
  git('init', '--quiet');
  const tree = git('write-tree');
  git('update-ref', 'HEAD', git('commit-tree', tree, '-m', 'fixture'));
  git('remote', 'add', 'origin', '.');
  const sha = git('rev-parse', 'HEAD');
  const opts = { cwd: dir, version: '1.2.3', ref: 'refs/tags/v1.2.3', sha };
  assert.throws(() => verifyRelease(opts));
  git('tag', 'v1.2.3', sha);
  assert.deepEqual(verifyRelease(opts), { version: '1.2.3', tag: 'v1.2.3', commit: sha, version_code: 10203, cloud_url: '' });
  git('tag', '--force', '-a', 'v1.2.3', '-m', 'annotated fixture', sha);
  assert.equal(verifyRelease(opts).commit, sha);
  for (const bad of [{ ref: 'refs/heads/main' }, { sha: '0'.repeat(40) }, { inputVersion: '1.2.4' }]) {
    assert.throws(() => verifyRelease({ ...opts, ...bad }));
  }
  git('update-ref', opts.ref, git('commit-tree', tree, '-p', sha, '-m', 'other commit'));
  assert.throws(() => verifyRelease(opts));
});

test('联网发行缺少服务地址时报错，只有显式离线才允许空配置', () => {
  assert.throws(() => releaseCloudOrigin('', false), /联网发行/);
  assert.equal(releaseCloudOrigin('https://qa.example.org', false), 'https://qa.example.org');
  assert.equal(releaseCloudOrigin('https://qa.example.org', true), '');
});
