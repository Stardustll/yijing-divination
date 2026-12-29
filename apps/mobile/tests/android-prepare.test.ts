// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error Node ESM helper script without generated TypeScript declarations
import { hardenMainAndroidManifest, updateGradleVersion, writeDebugCleartextManifest, writeSecureStoragePlugin, writeStreamingHttpPlugin } from '../scripts/prepare-android.mjs';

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

  it('生成 Android Keystore AES-GCM SecureStoragePlugin 并在 MainActivity 注册且幂等', () => {
    const androidDir = createTempAndroidProject();
    const packageDir = join(
      androidDir,
      'app',
      'src',
      'main',
      'java',
      'com',
      'yijing',
      'divination'
    );
    mkdirSync(packageDir, { recursive: true });
    const mainActivityPath = join(packageDir, 'MainActivity.java');
    writeFileSync(
      mainActivityPath,
      `package com.yijing.divination;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n`,
      'utf8'
    );

    const first = writeSecureStoragePlugin(androidDir);
    expect(first.pluginPath).toBe(join(packageDir, 'SecureStoragePlugin.java'));
    expect(first.mainActivityPath).toBe(mainActivityPath);

    const pluginSource = readFileSync(first.pluginPath, 'utf8');
    expect(pluginSource).toContain('package com.yijing.divination;');
    expect(pluginSource).toContain('@CapacitorPlugin(name = "SecureStoragePlugin")');
    expect(pluginSource).toContain('"AndroidKeyStore"');
    expect(pluginSource).toContain('"AES/GCM/NoPadding"');
    expect(pluginSource).toContain('"yijing.vault."');
    expect(pluginSource).toContain('public void get(PluginCall call)');
    expect(pluginSource).toContain('public void set(PluginCall call)');
    expect(pluginSource).toContain('public void remove(PluginCall call)');
    expect(pluginSource).toContain('public void keys(PluginCall call)');
    expect(pluginSource).toContain('result.put("value", JSONObject.NULL)');
    expect(pluginSource).toContain('commit()');
    // P0-5: transient GeneralSecurityException / IOException must not delete stored entries,
    // and `.encryptionSecret` must never be auto-deleted even on fatal keystore errors.
    expect(pluginSource).toContain('import android.security.keystore.KeyPermanentlyInvalidatedException;');
    expect(pluginSource).toContain('import javax.crypto.AEADBadTagException;');
    expect(pluginSource).toContain('if (!key.endsWith(".encryptionSecret"))');
    expect(pluginSource).toContain(
      'catch (AEADBadTagException | KeyPermanentlyInvalidatedException | IllegalArgumentException err)'
    );
    expect(pluginSource).toContain('catch (GeneralSecurityException | IOException err)');

    const mainSource = readFileSync(mainActivityPath, 'utf8');
    expect(mainSource).toContain('import android.os.Bundle;');
    expect(mainSource).toContain('registerPlugin(SecureStoragePlugin.class);');
    expect(mainSource.indexOf('registerPlugin(SecureStoragePlugin.class)')).toBeLessThan(
      mainSource.indexOf('super.onCreate(savedInstanceState)')
    );

    writeSecureStoragePlugin(androidDir);
    expect(readFileSync(first.pluginPath, 'utf8')).toBe(pluginSource);
    expect(readFileSync(mainActivityPath, 'utf8')).toBe(mainSource);
  });

  it('幂等更新已有 app/build.gradle 的 versionCode 与 versionName（即使已包含标记）', () => {
    const existing = [
      'android {',
      '    defaultConfig {',
      "        versionCode((project.findProperty('versionCode') ?: '20100').toInteger())",
      "        versionName(project.findProperty('versionName')?.toString() ?: '2.1.0')",
      '    }',
      '    // yijing-android-config',
      '}'
    ].join('\n');

    const bumped = updateGradleVersion(existing, '2.2.3', 20203);
    expect(bumped).toContain("versionCode((project.findProperty('versionCode') ?: '20203').toInteger())");
    expect(bumped).toContain("versionName(project.findProperty('versionName')?.toString() ?: '2.2.3')");
    expect(bumped).toContain('// yijing-android-config');
    expect(updateGradleVersion(bumped, '2.2.3', 20203)).toBe(bumped);
  });

  it('生成 StreamingHttpPlugin 并在 MainActivity 与 SecureStoragePlugin 并列注册且幂等', () => {
    const androidDir = createTempAndroidProject();
    const packageDir = join(
      androidDir,
      'app',
      'src',
      'main',
      'java',
      'com',
      'yijing',
      'divination'
    );
    mkdirSync(packageDir, { recursive: true });
    const mainActivityPath = join(packageDir, 'MainActivity.java');
    writeFileSync(
      mainActivityPath,
      `package com.yijing.divination;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n`,
      'utf8'
    );

    writeSecureStoragePlugin(androidDir);
    const first = writeStreamingHttpPlugin(androidDir);
    expect(first.pluginPath).toBe(join(packageDir, 'StreamingHttpPlugin.java'));
    expect(first.mainActivityPath).toBe(mainActivityPath);

    const pluginSource = readFileSync(first.pluginPath, 'utf8');
    expect(pluginSource).toContain('package com.yijing.divination;');
    expect(pluginSource).toContain('@CapacitorPlugin(name = "StreamingHttpPlugin")');
    expect(pluginSource).toContain('public void startStream(PluginCall call)');
    expect(pluginSource).toContain('public void abortStream(PluginCall call)');
    expect(pluginSource).toContain('conn.setInstanceFollowRedirects(false);');
    expect(pluginSource).toContain('private static final int MAX_STREAM_BYTES = 32 * 1024 * 1024;');
    expect(pluginSource).toContain('protected void handleOnDestroy()');

    const mainSource = readFileSync(mainActivityPath, 'utf8');
    expect(mainSource).toContain('registerPlugin(SecureStoragePlugin.class);');
    expect(mainSource).toContain('registerPlugin(StreamingHttpPlugin.class);');
    expect(mainSource.indexOf('registerPlugin(StreamingHttpPlugin.class)')).toBeLessThan(
      mainSource.indexOf('super.onCreate(savedInstanceState)')
    );

    writeStreamingHttpPlugin(androidDir);
    expect(readFileSync(first.pluginPath, 'utf8')).toBe(pluginSource);
    expect(readFileSync(mainActivityPath, 'utf8')).toBe(mainSource);
  });
});
