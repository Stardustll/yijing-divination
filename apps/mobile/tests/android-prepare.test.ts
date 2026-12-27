import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error Node ESM helper script without generated TypeScript declarations
import { hardenMainAndroidManifest, writeDebugCleartextManifest } from '../scripts/prepare-android.mjs';

// Capacitor 7 `android-template.tar.gz` 的 app/src/main/AndroidManifest.xml 原始结构
const CAPACITOR_TEMPLATE_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:roundIcon="@mipmap/ic_launcher_round"
        android:supportsRtl="true"
        android:theme="@style/AppTheme">

        <activity
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode|navigation"
            android:name=".MainActivity"
            android:label="@string/title_activity_main"
            android:theme="@style/AppTheme.NoActionBarLaunch"
            android:launchMode="singleTask"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>

    <uses-permission android:name="android.permission.INTERNET" />
</manifest>
`;

const tempDirs: string[] = [];

function createTempAndroidProject(): string {
  const androidDir = mkdtempSync(join(tmpdir(), 'yijing-android-prepare-'));
  tempDirs.push(androidDir);
  const mainDir = join(androidDir, 'app', 'src', 'main');
  mkdirSync(mainDir, { recursive: true });
  writeFileSync(join(mainDir, 'AndroidManifest.xml'), CAPACITOR_TEMPLATE_MANIFEST, 'utf8');
  return androidDir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Android prepare script manifest handling', () => {
  it('main manifest 禁用明文与备份并保持幂等', () => {
    const androidDir = createTempAndroidProject();
    const manifestPath = join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');

    const first = hardenMainAndroidManifest(manifestPath);
    const firstOnDisk = readFileSync(manifestPath, 'utf8');

    expect(firstOnDisk).toContain('android:usesCleartextTraffic="false"');
    expect(firstOnDisk).toContain('android:allowBackup="false"');
    expect(firstOnDisk).toContain('android:fullBackupContent="false"');
    expect(firstOnDisk).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
    // 原始模板属性/Activity 不能被破坏
    expect(firstOnDisk).toContain('android:icon="@mipmap/ic_launcher"');
    expect(firstOnDisk).toContain('android:name=".MainActivity"');
    expect(firstOnDisk).not.toContain('usesCleartextTraffic="true"');

    const second = hardenMainAndroidManifest(manifestPath);
    expect(second).toBe(first);
    expect(readFileSync(manifestPath, 'utf8')).toBe(firstOnDisk);
  });

  it('debug 变体 manifest 允许明文并通过 tools:replace 覆盖 main，release/main 保持禁用', () => {
    const androidDir = createTempAndroidProject();
    const mainPath = join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
    hardenMainAndroidManifest(mainPath);
    const mainBefore = readFileSync(mainPath, 'utf8');

    const debugManifestPath = writeDebugCleartextManifest(androidDir);
    expect(debugManifestPath).toBe(join(androidDir, 'app', 'src', 'debug', 'AndroidManifest.xml'));
    expect(existsSync(debugManifestPath)).toBe(true);

    const debugXml = readFileSync(debugManifestPath, 'utf8');
    expect(debugXml).toContain('xmlns:android="http://schemas.android.com/apk/res/android"');
    expect(debugXml).toContain('xmlns:tools="http://schemas.android.com/tools"');
    expect(debugXml).toMatch(/<application\b[^>]*android:usesCleartextTraffic="true"/);
    expect(debugXml).toContain('tools:replace="android:usesCleartextTraffic"');
    // 只覆盖 cleartext 属性，不复制/覆盖 main 中的 Activity 声明
    expect(debugXml).not.toContain('MainActivity');
    // 不生成 release source set 覆盖，release 继续继承 main 的 false
    expect(existsSync(join(androidDir, 'app', 'src', 'release', 'AndroidManifest.xml'))).toBe(
      false
    );

    // 幂等重复执行
    writeDebugCleartextManifest(androidDir);
    expect(readFileSync(debugManifestPath, 'utf8')).toBe(debugXml);
    // main manifest 不被 debug 写入影响
    expect(readFileSync(mainPath, 'utf8')).toBe(mainBefore);
    expect(mainBefore).toContain('android:usesCleartextTraffic="false"');
  });
});
