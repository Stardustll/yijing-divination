> [返回首页](../README.md) &nbsp;│&nbsp; [v2 架构指南](v2-architecture.md) &nbsp;│&nbsp; [使用与部署](usage.md) &nbsp;│&nbsp; [发布规则](release-policy.md) &nbsp;│&nbsp; **发布验收** &nbsp;│&nbsp; [变更日志](../CHANGELOG.md)

# 发布验收：容器、桌面安装包、Android 真机

验收针对候选发布包和隔离数据库。记录 tag、commit、安装包 SHA-256、设备或操作系统版本及实测结果。能打包、能安装、能同步是三项不同的结论。

| 平台 | 通过条件 | 自动化位置 |
| --- | --- | --- |
| Docker Compose | 镜像构建通过；`/api/v1/system/health`、`/api/v1/system/ready`、`/openapi.json` 与 `/` SPA 正常响应；重建容器后数据可按原 ID 读回 | [CI 的 docker 作业](../.github/workflows/ci.yml)；持久化重建仍需人工验收 |
| 桌面端（Tauri 2 零 Sidecar） | 在干净系统中安装启动；离线可排盘与查阅 64 卦经传；Rust SQLite 与系统 Keyring 可读写凭据；关闭及卸载后主程序清除 | [发布工作流](../.github/workflows/release.yml) + 各平台人工验收 |
| Android（Capacitor 7） | 签名校验与包元数据通过；物理设备安装后离线可排盘、重启可读；联网发行还要确认同一账号跨端同步一致 | [build-android 作业](../.github/workflows/release.yml) + 真机验收 |

## 正式签名与放行

发布工作流只收集 `release` 变体。仓库 Actions Secrets 需配置 `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`；在 Actions Variables 配置 **`ANDROID_RELEASE_CERT_SHA256`**（独立留存的发行签名证书 SHA-256 指纹，非 APK 文件哈希）。不要在仓库、工单或联调记录中保存私钥或口令。

流程验证 APK 签名、证书指纹、应用 ID、版本及不可调试标志，不用 debug 包替代。`apps/mobile/scripts/verify-android-release.sh` 会自动验证 APK 签名证书唯一性、包名 `com.yijing.divination`、`versionCode` / `versionName`、非 debuggable 标志及 `assets/public/index.html` 完整性。放行人应在正式发布前下载 Release 产物（或通过 `workflow_dispatch` 指定 `draft: true` 先创建草稿），核对 `SHA256SUMS.txt`，并记录桌面安装/启动/卸载、Android 真机离线重启与跨端同步结果；验收通过后再正式发布。签名校验不能代替 Android 真机安装、离线重启与跨端同步验收。

## Android 真机联调（Debug 测试包）

1. 使用测试机和临时账号。准备 **JDK 21**、Gradle 8.10.2 与 Android SDK Platform 35；Windows 下建议将工程置于**纯英文路径**。
2. 构建 Web 资源、生成 Capacitor 7 Android 原生工程并打包 debug APK：

   ```sh
   pnpm --filter @yijing/mobile... build
   pnpm --filter @yijing/mobile run android:prepare
   cd apps/mobile/android
   ./gradlew --no-daemon assembleDebug
   ```

   验证完成后清理生成的 `apps/mobile/android/`（该目录已 gitignore）。`http://127.0.0.1:3864` 仅允许在 debug 构建变体（`app-debug.apk`）下通过 USB 转发联调；release 候选包必须使用设备可达的 HTTPS 测试服务和相应发布签名。WebView 内直接 `fetch` 的 SSE 路径从 `https://localhost` 请求 `http://127.0.0.1` 时可能受混合内容策略限制，需要覆盖该场景时应使用 HTTPS 联调。
3. 若需联调本机服务，启动隔离测试服务端并打开端口转发：

   ```sh
   export YIJING_ADMIN_PASSWORD="$(node -p "require('node:crypto').randomUUID()")"
   export YIJING_MASTER_KEY="$(node -p "require('node:crypto').randomUUID()")"
   YIJING_SERVER_MODE=cloud-server HOST=127.0.0.1 PORT=3864 YIJING_DB_PATH=:memory: pnpm start
   ```

4. 设备开启 USB 调试后执行 `adb devices -l` 选择目标序列号安装：

   ```powershell
   $adb = Join-Path $env:ANDROID_HOME 'platform-tools/adb.exe'
   $device = Read-Host '目标测试机序列号'
   & $adb -s $device reverse tcp:3864 tcp:3864
   & $adb -s $device install apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk
   & $adb -s $device shell am start -W -n com.yijing.divination/com.yijing.divination.MainActivity
   ```

5. 创建唯一标题的离线卦录，强退重开应用确认读回；联网发行验收改用设备可达的 HTTPS 测试服务，注册测试账号并登录，确认同账号的桌面浏览器能读到该标题，另一个测试账号不能读到。联调结束后移除端口转发（`adb -s <SERIAL> reverse --remove tcp:3864`）。安装记录、截图和服务端读回结果均不应含令牌或密码。

## 桌面端验收要点

在干净的测试机、虚拟机或托管 runner 内运行安装和卸载。Windows NSIS/MSI、macOS arm64/x64 DMG、Linux AppImage/DEB 各自独立验收：确认首次启动无额外 Node 进程（纯 Rust 零 Sidecar）、离线排盘正常、系统 Keyring 可持久化 AI Key 及同步令牌、关闭及卸载干净无残留。解包或静默安装结果不能替代实际安装、启动与卸载验收。
