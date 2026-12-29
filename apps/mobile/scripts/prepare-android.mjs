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

// 密文以 AES-GCM 加密后存放在应用私有 SharedPreferences；Keystore 仅保存不可导出的对称密钥句柄。
const SECURE_STORAGE_PLUGIN_JAVA = `package __PACKAGE__;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.Key;
import java.security.KeyStore;
import java.util.Map;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "SecureStoragePlugin")
public class SecureStoragePlugin extends Plugin {

    private static final String PREFS_NAME = "yijing_secure_vault";
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String KEY_ALIAS = "com.yijing.divination.vault";
    private static final String KEY_PREFIX = "yijing.vault.";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;
    private static final int IV_BYTES = 12;

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private String requireScopedKey(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty()) {
            call.reject("缺少安全存储键名", "INVALID_KEY");
            return null;
        }
        if (!key.startsWith(KEY_PREFIX)) {
            call.reject("安全存储键名必须以 " + KEY_PREFIX + " 开头", "INVALID_KEY");
            return null;
        }
        return key;
    }

    private synchronized SecretKey loadKey(boolean create) throws GeneralSecurityException, IOException {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
        keyStore.load(null);
        if (keyStore.containsAlias(KEY_ALIAS)) {
            Key key = keyStore.getKey(KEY_ALIAS, null);
            if (key instanceof SecretKey) {
                return (SecretKey) key;
            }
            throw new GeneralSecurityException("安全存储密钥类型异常");
        }
        if (!create) {
            throw new GeneralSecurityException("安全存储密钥不存在");
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build();
        generator.init(spec);
        return generator.generateKey();
    }

    @PluginMethod
    public void get(PluginCall call) {
        String key = requireScopedKey(call);
        if (key == null) {
            return;
        }
        String encoded = prefs().getString(key, null);
        if (encoded == null) {
            JSObject result = new JSObject();
            result.put("value", JSONObject.NULL);
            call.resolve(result);
            return;
        }
        try {
            byte[] packed = Base64.decode(encoded, Base64.NO_WRAP);
            if (packed.length <= IV_BYTES) {
                throw new GeneralSecurityException("密文长度异常");
            }
            byte[] iv = new byte[IV_BYTES];
            System.arraycopy(packed, 0, iv, 0, IV_BYTES);
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, loadKey(false), new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] plain = cipher.doFinal(packed, IV_BYTES, packed.length - IV_BYTES);
            JSObject result = new JSObject();
            result.put("value", new String(plain, StandardCharsets.UTF_8));
            call.resolve(result);
        } catch (AEADBadTagException | KeyPermanentlyInvalidatedException | IllegalArgumentException err) {
            // Never auto-delete the database encryption secret even on fatal keystore errors.
            if (!key.endsWith(".encryptionSecret")) {
                prefs().edit().remove(key).commit();
            }
            call.reject("安全存储密文已失效，请重新登录或重新填写凭据", "DECRYPT_FAILED", err);
        } catch (GeneralSecurityException | IOException err) {
            call.reject("安全存储暂时不可用，请重试", "CRYPTO_ERROR", err);
        }
    }

    @PluginMethod
    public void set(PluginCall call) {
        String key = requireScopedKey(call);
        if (key == null) {
            return;
        }
        String value = call.getString("value");
        if (value == null) {
            call.reject("缺少安全存储值", "INVALID_VALUE");
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, loadKey(true));
            byte[] iv = cipher.getIV();
            byte[] ciphertext = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            byte[] packed = new byte[iv.length + ciphertext.length];
            System.arraycopy(iv, 0, packed, 0, iv.length);
            System.arraycopy(ciphertext, 0, packed, iv.length, ciphertext.length);
            String encoded = Base64.encodeToString(packed, Base64.NO_WRAP);
            boolean committed = prefs().edit().putString(key, encoded).commit();
            if (!committed) {
                call.reject("安全存储写入失败", "WRITE_FAILED");
                return;
            }
            call.resolve();
        } catch (GeneralSecurityException | IOException err) {
            call.reject("安全存储加密失败", "CRYPTO_ERROR", err);
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String key = requireScopedKey(call);
        if (key == null) {
            return;
        }
        boolean committed = prefs().edit().remove(key).commit();
        if (!committed) {
            call.reject("安全存储删除失败", "DELETE_FAILED");
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void keys(PluginCall call) {
        JSONArray keys = new JSONArray();
        for (Map.Entry<String, ?> entry : prefs().getAll().entrySet()) {
            if (entry.getKey().startsWith(KEY_PREFIX) && entry.getValue() instanceof String) {
                keys.put(entry.getKey());
            }
        }
        JSObject result = new JSObject();
        result.put("value", keys);
        call.resolve(result);
    }
}
`;

/**
 * Locate the generated Capacitor `MainActivity.java` in the Android project.
 *
 * @param {string} androidDir Absolute path to the generated Android project.
 * @returns {string} Absolute path to `MainActivity.java`.
 */
function findMainActivityPath(androidDir) {
  const javaRoot = join(androidDir, 'app', 'src', 'main', 'java');
  const candidates = readdirSync(javaRoot, { recursive: true })
    .map((entry) => String(entry))
    .filter((entry) => entry.endsWith('MainActivity.java'));
  if (candidates.length === 0) {
    throw new Error(`Missing MainActivity.java under ${javaRoot}`);
  }
  return join(javaRoot, candidates[0]);
}

/**
 * Generate the Android Keystore AES-GCM `SecureStoragePlugin` and register it in
 * `MainActivity` before `super.onCreate` so Capacitor `PluginHeaders` expose it.
 * Idempotent across repeated `android:prepare` runs.
 *
 * @param {string} androidDir Absolute path to the generated Android project.
 * @returns {{ pluginPath: string, mainActivityPath: string }} Generated file paths.
 */
export function writeSecureStoragePlugin(androidDir) {
  const mainActivityPath = findMainActivityPath(androidDir);
  const mainSource = readFileSync(mainActivityPath, 'utf8');
  const packageMatch = mainSource.match(/^\s*package\s+([\w.]+)\s*;/m);
  if (!packageMatch) {
    throw new Error(`Missing package declaration in ${mainActivityPath}`);
  }
  const packageName = packageMatch[1];
  const pluginDir = join(androidDir, 'app', 'src', 'main', 'java', ...packageName.split('.'));
  mkdirSync(pluginDir, { recursive: true });
  const pluginPath = join(pluginDir, 'SecureStoragePlugin.java');
  writeFileSync(
    pluginPath,
    SECURE_STORAGE_PLUGIN_JAVA.replace('__PACKAGE__', packageName),
    'utf8'
  );

  if (mainSource.includes('registerPlugin(SecureStoragePlugin.class)')) {
    return { pluginPath, mainActivityPath };
  }

  let nextMain = mainSource;
  if (!/import\s+android\.os\.Bundle\s*;/.test(nextMain)) {
    nextMain = nextMain.replace(
      /(package\s+[\w.]+\s*;\s*\r?\n)/,
      '$1import android.os.Bundle;\n'
    );
  }
  const emptyClassPattern = /public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{\s*\}\s*$/m;
  const registrationBody = [
    'public class MainActivity extends BridgeActivity {',
    '',
    '    @Override',
    '    public void onCreate(Bundle savedInstanceState) {',
    '        registerPlugin(SecureStoragePlugin.class);',
    '        super.onCreate(savedInstanceState);',
    '    }',
    '}',
    ''
  ].join('\n');
  if (emptyClassPattern.test(nextMain)) {
    nextMain = nextMain.replace(emptyClassPattern, registrationBody);
  } else if (/public\s+class\s+MainActivity\s+extends\s+BridgeActivity/.test(nextMain)) {
    const lastBrace = nextMain.lastIndexOf('}');
    if (lastBrace < 0) {
      throw new Error(`Unterminated MainActivity class in ${mainActivityPath}`);
    }
    const onCreateBlock =
      '\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n' +
      '        registerPlugin(SecureStoragePlugin.class);\n' +
      '        super.onCreate(savedInstanceState);\n' +
      '    }\n';
    nextMain = `${nextMain.slice(0, lastBrace)}${onCreateBlock}${nextMain.slice(lastBrace)}`;
  } else {
    throw new Error(`Unsupported MainActivity declaration in ${mainActivityPath}`);
  }
  writeFileSync(mainActivityPath, nextMain, 'utf8');
  return { pluginPath, mainActivityPath };
}

// 原生 HTTP 流式插件：基于 HttpURLConnection + 后台线程池 + 增量 UTF-8 CharsetDecoder 实现真 SSE 流式读取。
const STREAMING_HTTP_PLUGIN_JAVA = `package __PACKAGE__;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CoderResult;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

@CapacitorPlugin(name = "StreamingHttpPlugin")
public class StreamingHttpPlugin extends Plugin {

    private static final int MAX_STREAM_BYTES = 32 * 1024 * 1024;
    private static final int CHUNK_BUFFER_BYTES = 4096;
    private static final int DEFAULT_CONNECT_TIMEOUT_MS = 15000;
    private static final int DEFAULT_READ_TIMEOUT_MS = 120000;

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, HttpURLConnection> activeConnections = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, AtomicBoolean> abortedFlags = new ConcurrentHashMap<>();
    private final AtomicLong streamCounter = new AtomicLong(1);

    @PluginMethod
    public void startStream(PluginCall call) {
        String rawUrl = call.getString("url");
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("缺少流式请求 URL", "INVALID_URL");
            return;
        }
        String trimmedUrl = rawUrl.trim();
        URL targetUrl;
        try {
            targetUrl = new URL(trimmedUrl);
            String protocol = targetUrl.getProtocol();
            if (!"http".equalsIgnoreCase(protocol) && !"https".equalsIgnoreCase(protocol)) {
                call.reject("仅支持 http/https 协议", "INVALID_SCHEME");
                return;
            }
        } catch (IOException err) {
            call.reject("流式请求 URL 格式无效", "INVALID_URL", err);
            return;
        }

        String requestedId = call.getString("streamId");
        final String streamId = (requestedId != null && !requestedId.trim().isEmpty())
            ? requestedId.trim()
            : "cap-stream-" + streamCounter.getAndIncrement();
        final String method = call.getString("method", "POST");
        final JSObject headersObj = call.getObject("headers", new JSObject());
        final String body = call.getString("body");
        final int connectTimeout = clampTimeout(call.getInt("connectTimeout"), DEFAULT_CONNECT_TIMEOUT_MS);
        final int readTimeout = clampTimeout(call.getInt("readTimeout"), DEFAULT_READ_TIMEOUT_MS);
        final AtomicBoolean aborted = new AtomicBoolean(false);
        abortedFlags.put(streamId, aborted);

        JSObject ack = new JSObject();
        ack.put("streamId", streamId);
        call.resolve(ack);

        executor.execute(() -> runStream(streamId, targetUrl, method, headersObj, body, connectTimeout, readTimeout, aborted));
    }

    @PluginMethod
    public void abortStream(PluginCall call) {
        String streamId = call.getString("streamId");
        if (streamId == null || streamId.trim().isEmpty()) {
            JSObject res = new JSObject();
            res.put("aborted", false);
            call.resolve(res);
            return;
        }
        String cleanId = streamId.trim();
        AtomicBoolean flag = abortedFlags.remove(cleanId);
        if (flag != null) {
            flag.set(true);
        }
        HttpURLConnection conn = activeConnections.remove(cleanId);
        if (conn != null) {
            try {
                conn.disconnect();
            } catch (Exception ignored) {
                // Ignore disconnect errors during abort teardown.
            }
        }
        JSObject res = new JSObject();
        res.put("aborted", conn != null || flag != null);
        call.resolve(res);
    }

    @Override
    protected void handleOnDestroy() {
        for (Map.Entry<String, AtomicBoolean> entry : abortedFlags.entrySet()) {
            entry.getValue().set(true);
        }
        abortedFlags.clear();
        for (Map.Entry<String, HttpURLConnection> entry : activeConnections.entrySet()) {
            try {
                entry.getValue().disconnect();
            } catch (Exception ignored) {
                // Ignore disconnect errors during plugin teardown.
            }
        }
        activeConnections.clear();
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private static int clampTimeout(Integer raw, int fallback) {
        if (raw == null || raw <= 0) {
            return fallback;
        }
        return Math.max(1000, Math.min(raw, 600000));
    }

    private void runStream(
        String streamId,
        URL targetUrl,
        String method,
        JSObject headersObj,
        String body,
        int connectTimeout,
        int readTimeout,
        AtomicBoolean aborted
    ) {
        HttpURLConnection conn = null;
        try {
            if (aborted.get()) {
                return;
            }
            conn = (HttpURLConnection) targetUrl.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod(method);
            conn.setConnectTimeout(connectTimeout);
            conn.setReadTimeout(readTimeout);
            conn.setDoInput(true);

            Iterator<String> headerKeys = headersObj.keys();
            while (headerKeys.hasNext()) {
                String key = headerKeys.next();
                String val = headersObj.optString(key, null);
                if (val != null) {
                    conn.setRequestProperty(key, val);
                }
            }

            activeConnections.put(streamId, conn);
            if (aborted.get()) {
                return;
            }

            if (body != null && !"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                byte[] bodyBytes = body.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(bodyBytes.length);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(bodyBytes);
                    out.flush();
                }
            }

            int status = conn.getResponseCode();
            JSObject metaHeaders = new JSObject();
            for (Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
                if (entry.getKey() == null || entry.getValue() == null || entry.getValue().isEmpty()) {
                    continue;
                }
                metaHeaders.put(entry.getKey().toLowerCase(), String.join(", ", entry.getValue()));
            }
            JSObject meta = new JSObject();
            meta.put("streamId", streamId);
            meta.put("status", status);
            meta.put("headers", metaHeaders);
            notifyListeners("streamMeta", meta);

            InputStream rawStream = (status >= 200 && status < 400) ? conn.getInputStream() : conn.getErrorStream();
            if (rawStream != null) {
                streamUtf8Chunks(streamId, rawStream, aborted);
            }
            if (!aborted.get()) {
                JSObject end = new JSObject();
                end.put("streamId", streamId);
                notifyListeners("streamEnd", end);
            }
        } catch (IOException err) {
            if (!aborted.get()) {
                JSObject errPayload = new JSObject();
                errPayload.put("streamId", streamId);
                errPayload.put("message", err.getMessage() != null ? err.getMessage() : "流式连接异常");
                notifyListeners("streamError", errPayload);
            }
        } finally {
            abortedFlags.remove(streamId);
            activeConnections.remove(streamId);
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Exception ignored) {
                    // Ignore disconnect errors during cleanup.
                }
            }
        }
    }

    private void streamUtf8Chunks(String streamId, InputStream input, AtomicBoolean aborted) throws IOException {
        CharsetDecoder decoder = StandardCharsets.UTF_8
            .newDecoder()
            .onMalformedInput(CodingErrorAction.REPLACE)
            .onUnmappableCharacter(CodingErrorAction.REPLACE);
        byte[] readBuf = new byte[CHUNK_BUFFER_BYTES];
        byte[] pendingBytes = new byte[0];
        CharBuffer charBuf = CharBuffer.allocate(CHUNK_BUFFER_BYTES * 2);
        long totalBytes = 0;

        try (InputStream stream = input) {
            int n;
            while (!aborted.get() && (n = stream.read(readBuf)) != -1) {
                totalBytes += n;
                if (totalBytes > MAX_STREAM_BYTES) {
                    throw new IOException("流式响应大小超过上限 (32 MiB)");
                }
                byte[] combined = new byte[pendingBytes.length + n];
                System.arraycopy(pendingBytes, 0, combined, 0, pendingBytes.length);
                System.arraycopy(readBuf, 0, combined, pendingBytes.length, n);
                ByteBuffer byteBuf = ByteBuffer.wrap(combined);
                StringBuilder chunkText = new StringBuilder();
                while (true) {
                    charBuf.clear();
                    CoderResult result = decoder.decode(byteBuf, charBuf, false);
                    charBuf.flip();
                    if (charBuf.hasRemaining()) {
                        chunkText.append(charBuf);
                    }
                    if (result.isOverflow()) {
                        continue;
                    }
                    break;
                }
                int remaining = byteBuf.remaining();
                pendingBytes = new byte[remaining];
                if (remaining > 0) {
                    byteBuf.get(pendingBytes);
                }
                if (chunkText.length() > 0 && !aborted.get()) {
                    JSObject payload = new JSObject();
                    payload.put("streamId", streamId);
                    payload.put("data", chunkText.toString());
                    notifyListeners("streamChunk", payload);
                }
            }

            if (!aborted.get() && pendingBytes.length > 0) {
                ByteBuffer tailBuf = ByteBuffer.wrap(pendingBytes);
                charBuf.clear();
                decoder.decode(tailBuf, charBuf, true);
                decoder.flush(charBuf);
                charBuf.flip();
                if (charBuf.hasRemaining()) {
                    JSObject payload = new JSObject();
                    payload.put("streamId", streamId);
                    payload.put("data", charBuf.toString());
                    notifyListeners("streamChunk", payload);
                }
            }
        }
    }
}
`;

/**
 * Generate the Android `HttpURLConnection`-backed `StreamingHttpPlugin` for true incremental
 * SSE streaming and register it in `MainActivity.java` alongside `SecureStoragePlugin`.
 * Idempotent across repeated `android:prepare` runs.
 *
 * @param {string} androidDir Absolute path to the generated Android project.
 * @returns {{ pluginPath: string, mainActivityPath: string }} Generated file paths.
 */
export function writeStreamingHttpPlugin(androidDir) {
  const mainActivityPath = findMainActivityPath(androidDir);
  const mainSource = readFileSync(mainActivityPath, 'utf8');
  const packageMatch = mainSource.match(/^\s*package\s+([\w.]+)\s*;/m);
  if (!packageMatch) {
    throw new Error(`Missing package declaration in ${mainActivityPath}`);
  }
  const packageName = packageMatch[1];
  const pluginDir = join(androidDir, 'app', 'src', 'main', 'java', ...packageName.split('.'));
  mkdirSync(pluginDir, { recursive: true });
  const pluginPath = join(pluginDir, 'StreamingHttpPlugin.java');
  writeFileSync(
    pluginPath,
    STREAMING_HTTP_PLUGIN_JAVA.replace('__PACKAGE__', packageName),
    'utf8'
  );

  if (mainSource.includes('registerPlugin(StreamingHttpPlugin.class)')) {
    return { pluginPath, mainActivityPath };
  }

  let nextMain = mainSource;
  if (nextMain.includes('registerPlugin(SecureStoragePlugin.class);')) {
    nextMain = nextMain.replace(
      'registerPlugin(SecureStoragePlugin.class);',
      'registerPlugin(SecureStoragePlugin.class);\n        registerPlugin(StreamingHttpPlugin.class);'
    );
  } else {
    if (!/import\s+android\.os\.Bundle\s*;/.test(nextMain)) {
      nextMain = nextMain.replace(
        /(package\s+[\w.]+\s*;\s*\r?\n)/,
        '$1import android.os.Bundle;\n'
      );
    }
    const emptyClassPattern = /public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{\s*\}\s*$/m;
    const registrationBody = [
      'public class MainActivity extends BridgeActivity {',
      '',
      '    @Override',
      '    public void onCreate(Bundle savedInstanceState) {',
      '        registerPlugin(StreamingHttpPlugin.class);',
      '        super.onCreate(savedInstanceState);',
      '    }',
      '}',
      ''
    ].join('\n');
    if (emptyClassPattern.test(nextMain)) {
      nextMain = nextMain.replace(emptyClassPattern, registrationBody);
    } else if (/public\s+class\s+MainActivity\s+extends\s+BridgeActivity/.test(nextMain)) {
      const lastBrace = nextMain.lastIndexOf('}');
      if (lastBrace < 0) {
        throw new Error(`Unterminated MainActivity class in ${mainActivityPath}`);
      }
      const onCreateBlock =
        '\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n' +
        '        registerPlugin(StreamingHttpPlugin.class);\n' +
        '        super.onCreate(savedInstanceState);\n' +
        '    }\n';
      nextMain = `${nextMain.slice(0, lastBrace)}${onCreateBlock}${nextMain.slice(lastBrace)}`;
    } else {
      throw new Error(`Unsupported MainActivity declaration in ${mainActivityPath}`);
    }
  }
  writeFileSync(mainActivityPath, nextMain, 'utf8');
  return { pluginPath, mainActivityPath };
}

/**
 * Idempotently update `versionCode` and `versionName` inside an Android `app/build.gradle`
 * string regardless of whether the Yijing marker block is already present.
 *
 * @param {string} gradleContent Current `app/build.gradle` contents.
 * @param {string} defaultVersion Semantic version string (e.g. `2.1.1`).
 * @param {number} defaultVersionCode Numeric Android `versionCode`.
 * @returns {string} Updated Gradle script contents.
 */
export function updateGradleVersion(gradleContent, defaultVersion, defaultVersionCode) {
  return gradleContent
    .replace(
      /^\s*versionCode\b.*$/m,
      `        versionCode((project.findProperty('versionCode') ?: '${defaultVersionCode}').toInteger())`
    )
    .replace(
      /^\s*versionName\b.*$/m,
      `        versionName(project.findProperty('versionName')?.toString() ?: '${defaultVersion}')`
    );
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
  let gradleContent = updateGradleVersion(
    readFileSync(appGradlePath, 'utf8'),
    defaultVersion,
    defaultVersionCode
  );

  if (!gradleContent.includes(GRADLE_MARKER)) {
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
  }
  writeFileSync(appGradlePath, gradleContent, 'utf8');

  const resDir = join(androidDir, 'app', 'src', 'main', 'res');
  const xmlDir = join(resDir, 'xml');
  mkdirSync(xmlDir, { recursive: true });
  writeFileSync(join(xmlDir, 'data_extraction_rules.xml'), DATA_EXTRACTION_RULES_XML, 'utf8');

  const manifestPath = join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  hardenMainAndroidManifest(manifestPath);
  writeDebugCleartextManifest(androidDir);
  writeSecureStoragePlugin(androidDir);
  writeStreamingHttpPlugin(androidDir);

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
