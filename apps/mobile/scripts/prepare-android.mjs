import { execSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const MOBILE_ROOT = resolve(SCRIPT_DIR, '..');
const REPO_ROOT = resolve(MOBILE_ROOT, '..', '..');
const GRADLE_MARKER = '// yijing-android-config';

// Capacitor 7 模板只包含 main source set；debug 变体专用 manifest 由本脚本幂等写入，
// 仅 debug 构建允许通过 adb reverse 访问 http://127.0.0.1 联调，main/release 保持禁用明文。
const DEBUG_CLEARTEXT_MANIFEST_XML = `<?xml version="1.0" encoding="utf-8"?>
<!-- 仅 debug 构建变体：允许 adb reverse http://127.0.0.1 本地联调；main/release 保持 usesCleartextTraffic=false -->
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:tools="http://schemas.android.com/tools">
    <application
        android:usesCleartextTraffic="true"
        tools:replace="android:usesCleartextTraffic" />
</manifest>
`;

const DATA_EXTRACTION_RULES_XML = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
    <cloud-backup>
        <exclude domain="root" />
        <exclude domain="database" />
        <exclude domain="sharedpref" />
        <exclude domain="external" />
    </cloud-backup>
    <device-transfer>
        <exclude domain="root" />
        <exclude domain="database" />
        <exclude domain="sharedpref" />
        <exclude domain="external" />
    </device-transfer>
</data-extraction-rules>
`;

const ICON_BACKGROUND_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path
        android:fillColor="#A93529"
        android:pathData="M0,0h108v108h-108z" />
</vector>
`;

const ICON_FOREGROUND_XML = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <!-- 朱砂印章内框 -->
    <path
        android:fillColor="#00000000"
        android:pathData="M24,24 L84,24 L84,84 L24,84 Z"
        android:strokeWidth="3.2"
        android:strokeColor="#FAF6EE" />
    <!-- 篆意「易」字上部（日） -->
    <path
        android:fillColor="#00000000"
        android:pathData="M39,33 L69,33 L69,50 L39,50 Z"
        android:strokeWidth="3.4"
        android:strokeColor="#FAF6EE"
        android:strokeLineJoin="round" />
    <path
        android:fillColor="#00000000"
        android:pathData="M39,41.5 L69,41.5"
        android:strokeWidth="3.0"
        android:strokeColor="#FAF6EE" />
    <!-- 篆意「易」字下部（勿） -->
    <path
        android:fillColor="#00000000"
        android:pathData="M45,50 L35,61 M42,57 L73,57 C73,67 70,74 63,76 L58,76 M52,57 L41,73 M62,57 L50,75"
        android:strokeWidth="3.4"
        android:strokeColor="#FAF6EE"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
</vector>
`;

const ADAPTIVE_ICON_XML = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`;

const ICON_BACKGROUND_VALUES_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#A93529</color>
</resources>
`;

/**
 * Compute Android integer `versionCode` from a strict three-part semver string
 * using `major * 10000 + minor * 100 + patch`.
 *
 * @param {string} version Semantic version string (e.g. `2.1.0`).
 * @returns {number} Android `versionCode` integer.
 */
export function computeVersionCode(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version).trim());
  if (!match) {
    throw new Error(`Invalid Android release version (expected major.minor.patch): ${version}`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major > 255 || minor >= 100 || patch >= 100 || (major === 0 && minor === 0 && patch === 0)) {
    throw new Error(`Android version out of range (major<=255, minor<100, patch<100): ${version}`);
  }
  return major * 10000 + minor * 100 + patch;
}

/**
 * Harden the main AndroidManifest.xml application attributes (backup exclusion and
 * cleartext traffic disabled for release/main security). Idempotent.
 *
 * @param {string} manifestPath Absolute path to app/src/main/AndroidManifest.xml.
 * @returns {string} The rewritten manifest XML.
 */
export function hardenMainAndroidManifest(manifestPath) {
  let manifest = readFileSync(manifestPath, 'utf8');
  const appTagMatch = manifest.match(/<application\b[^>]*>/);
  if (!appTagMatch) {
    throw new Error(`Missing <application> tag in ${manifestPath}`);
  }
  let appTag = appTagMatch[0];
  const attrs = [
    ['android:allowBackup', 'false'],
    ['android:fullBackupContent', 'false'],
    ['android:dataExtractionRules', '@xml/data_extraction_rules'],
    ['android:usesCleartextTraffic', 'false']
  ];
  for (const [key, value] of attrs) {
    const attrRegex = new RegExp(`${key}="[^"]*"`);
    if (attrRegex.test(appTag)) {
      appTag = appTag.replace(attrRegex, `${key}="${value}"`);
    } else {
      appTag = appTag.replace(/>$/, `\n        ${key}="${value}">`);
    }
  }
  manifest = manifest.replace(appTagMatch[0], appTag);
  writeFileSync(manifestPath, manifest, 'utf8');
  return manifest;
}

/**
 * Idempotently write the debug-variant AndroidManifest.xml that enables cleartext traffic
 * only for debug builds (adb reverse over http://127.0.0.1). Release/main stays false.
 *
 * @param {string} androidDir Absolute path to the generated Android project.
 * @returns {string} Path to app/src/debug/AndroidManifest.xml.
 */
export function writeDebugCleartextManifest(androidDir) {
  const debugManifestDir = join(androidDir, 'app', 'src', 'debug');
  const debugManifestPath = join(debugManifestDir, 'AndroidManifest.xml');
  mkdirSync(debugManifestDir, { recursive: true });
  writeFileSync(debugManifestPath, DEBUG_CLEARTEXT_MANIFEST_XML, 'utf8');
  return debugManifestPath;
}

/**
 * Generate or sync the Capacitor 7 Android native project and idempotently apply
 * Yijing signing, JDK 21, packaging, backup-exclusion, and adaptive icon config.
 */
export function prepareAndroidProject() {
  const distIndex = join(MOBILE_ROOT, 'dist', 'index.html');
  if (!existsSync(distIndex)) {
    throw new Error(`Missing built mobile bundle: ${distIndex}. Run "pnpm --filter @yijing/mobile... build" first.`);
  }

  const pkg = JSON.parse(readFileSync(join(MOBILE_ROOT, 'package.json'), 'utf8'));
  const defaultVersion = String(pkg.version);
  const defaultVersionCode = computeVersionCode(defaultVersion);

  const androidDir = join(MOBILE_ROOT, 'android');
  const capCommand = existsSync(androidDir) ? 'pnpm exec cap sync android' : 'pnpm exec cap add android';
  execSync(capCommand, { cwd: MOBILE_ROOT, stdio: 'inherit' });

  const appGradlePath = join(androidDir, 'app', 'build.gradle');
  let gradleContent = readFileSync(appGradlePath, 'utf8');
  if (!gradleContent.includes(GRADLE_MARKER)) {
    gradleContent = gradleContent
      .replace(/^\s*versionCode\s+\d+\s*$/m, `        versionCode((project.findProperty('versionCode') ?: '${defaultVersionCode}').toInteger())`)
      .replace(/^\s*versionName\s+"[^"]+"\s*$/m, `        versionName(project.findProperty('versionName')?.toString() ?: '${defaultVersion}')`);

    const androidBlockExtra = `
    ${GRADLE_MARKER}
    compileOptions {
        sourceCompatibility JavaVersion.VERSION_21
        targetCompatibility JavaVersion.VERSION_21
    }
    packaging {
        resources {
            excludes += ['build-data.properties', '/META-INF/{AL2.0,LGPL2.1}']
        }
    }
    signingConfigs {
        if (System.getenv('ANDROID_KEYSTORE_PATH')) {
            release {
                storeFile file(System.getenv('ANDROID_KEYSTORE_PATH'))
                storePassword System.getenv('ANDROID_KEYSTORE_PASSWORD') ?: ''
                keyAlias System.getenv('ANDROID_KEY_ALIAS') ?: ''
                keyPassword System.getenv('ANDROID_KEY_PASSWORD') ?: ''
            }
        }
    }`;

    gradleContent = gradleContent.replace(
      /(buildTypes\s*\{\s*release\s*\{)/,
      `$1\n            if (System.getenv('ANDROID_KEYSTORE_PATH')) {\n                signingConfig signingConfigs.release\n            }`
    );
    gradleContent = gradleContent.replace(/\n\s*buildTypes\s*\{/, `${androidBlockExtra}\n\n    buildTypes {`);
    writeFileSync(appGradlePath, gradleContent, 'utf8');
  }

  const resDir = join(androidDir, 'app', 'src', 'main', 'res');
  const xmlDir = join(resDir, 'xml');
  mkdirSync(xmlDir, { recursive: true });
  writeFileSync(join(xmlDir, 'data_extraction_rules.xml'), DATA_EXTRACTION_RULES_XML, 'utf8');

  const manifestPath = join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  hardenMainAndroidManifest(manifestPath);
  writeDebugCleartextManifest(androidDir);

  mkdirSync(join(resDir, 'drawable'), { recursive: true });
  mkdirSync(join(resDir, 'mipmap-anydpi-v26'), { recursive: true });
  mkdirSync(join(resDir, 'values'), { recursive: true });

  writeFileSync(join(resDir, 'drawable', 'ic_launcher_background.xml'), ICON_BACKGROUND_XML, 'utf8');
  writeFileSync(join(resDir, 'drawable', 'ic_launcher_foreground.xml'), ICON_FOREGROUND_XML, 'utf8');
  rmSync(join(resDir, 'drawable-v24', 'ic_launcher_foreground.xml'), { force: true });
  writeFileSync(join(resDir, 'mipmap-anydpi-v26', 'ic_launcher.xml'), ADAPTIVE_ICON_XML, 'utf8');
  writeFileSync(join(resDir, 'mipmap-anydpi-v26', 'ic_launcher_round.xml'), ADAPTIVE_ICON_XML, 'utf8');
  writeFileSync(join(resDir, 'values', 'ic_launcher_background.xml'), ICON_BACKGROUND_VALUES_XML, 'utf8');

  const fallbackIcon = join(REPO_ROOT, 'apps', 'desktop', 'src-tauri', 'icons', '128x128.png');
  for (const entry of readdirSync(resDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^mipmap-(?:mdpi|hdpi|xhdpi|xxhdpi|xxxhdpi)$/.test(entry.name)) continue;
    const mipmapDir = join(resDir, entry.name);
    copyFileSync(fallbackIcon, join(mipmapDir, 'ic_launcher.png'));
    copyFileSync(fallbackIcon, join(mipmapDir, 'ic_launcher_round.png'));
  }

  console.log(`Prepared Capacitor 7 Android project at ${androidDir} (v${defaultVersion} / ${defaultVersionCode})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepareAndroidProject();
}
