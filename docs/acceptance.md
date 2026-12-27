> [返回首页](../README.md) &nbsp;│&nbsp; [v2 架构指南](v2-architecture.md) &nbsp;│&nbsp; [使用与部署](usage.md) &nbsp;│&nbsp; [发布规则](release-policy.md) &nbsp;│&nbsp; **发布验收** &nbsp;│&nbsp; [变更日志](../CHANGELOG.md)

# 发布验收：容器、桌面安装包、Android 真机

验收针对候选发布包和隔离数据库。记录 tag、commit、安装包 SHA-256、设备或操作系统版本及实测结果。能打包、能安装、能同步是三项不同的结论。

| 平台 | 通过条件 | 自动化位置 |
| --- | --- | --- |
| Docker Compose | 实际容器就绪；注册并写入一条卦录；重建容器后能按原 ID 读回（CI 的 docker 作业仅做镜像构建与探针冒烟，持久化重建需人工验收） | [CI 的 docker 作业](../.github/workflows/ci.yml) |
| Windows NSIS / MSI | 在干净 Windows 用户中安装；从安装目录启动原生窗口；本地 SQLite（Rust `rusqlite`）可写入并读回；卸载后主程序消失 | [Windows 发布作业](../.github/workflows/release.yml) |
| Android | 物理设备安装指定包；离线可排盘，重启可读；联网发行还要确认同一账号的卦录能在独立 Web 客户端读到，纯离线发行不做同步项验收 | 真机验收，不能用桌面 Chrome 或 APK 签名验证代替 |

## 正式签名与放行

发布工作流只收集 release 变体。仓库 Actions Secrets 需配置 `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`；在 Actions Variables 设置 **`ANDROID_RELEASE_CERT_SHA256`**，取自独立留存的发行签名证书，而不是本次候选 APK。指纹可带冒号，不是 APK 文件的 SHA-256。不要在仓库、工单或联调记录中保存私钥或口令。

流程验证 APK 签名、证书指纹、应用 ID、版本及不可调试标志，不用 debug 包替代。放行人应在正式发布前下载 Release 产物（或通过 `workflow_dispatch` 指定 `draft: true` 先创建草稿），核对 `SHA256SUMS.txt`，并记录 Windows 安装/启动/卸载、Android 真机离线重启与跨端同步结果；验收通过后再正式发布。不重打包、不更换签名。同版本候选包如有替换，重新核对摘要和验收记录。

## Android 真机联调（测试包）

1. 使用测试机和临时账号。构建环境为 Gradle 8.10.2、Android SDK Platform 35；Windows 下将 Android 工程置于**纯英文路径**，避免 Android Gradle Plugin 拒绝构建。
2. 若使用 USB 调试连接本机测试服务，仅使用 **debug** 构建变体（`app-debug.apk`）：先构建移动端 Web 产物并同步 Capacitor 7 Android 工程，再构建 **debug** 包：

  ```sh
  pnpm --filter @yijing/mobile... build
  pnpm --filter @yijing/mobile run android:prepare
  cd apps/mobile/android && ./gradlew assembleDebug
  ```

  `http://127.0.0.1:3864` 仅允许在 debug 构建变体（`app-debug.apk`）下通过 USB 转发联调；release 候选包必须使用设备可达的 HTTPS 测试服务，使用相应发布签名，另做一次验收。已知限制：WebView 内直接 `fetch` 的 SSE 路径从 `https://localhost` 请求 `http://127.0.0.1` 时仍可能受混合内容策略限制；若验收需要覆盖该场景，应使用 HTTPS 联调。
3. 在临时数据库上启动服务（下例为 Bash），保持该终端打开：

   ```sh
   export YIJING_ADMIN_PASSWORD="$(node -p "require('node:crypto').randomUUID()")"
   # :memory: 数据库没有可保存的宿主密钥文件，测试时显式提供临时主密钥
   export YIJING_MASTER_KEY="$(node -p "require('node:crypto').randomUUID()")"
   YIJING_SERVER_MODE=cloud-server HOST=127.0.0.1 PORT=3864 YIJING_DB_PATH=:memory: pnpm start
   ```

4. 设备接受 USB 调试后执行 `adb devices -l`。从状态为 `device` 的真实设备中选定序列号，不要默认选择第一台。PowerShell 下按以下方式安装；若已安装同包名应用，请先确认测试机上的覆盖范围，不要直接删库或卸载。

   ```powershell
   $adb = Join-Path $env:ANDROID_HOME 'platform-tools/adb.exe'
   $device = Read-Host '目标测试机序列号'
   & $adb -s $device reverse tcp:3864 tcp:3864
   & $adb -s $device install apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk
   & $adb -s $device shell am start -W -n com.yijing.divination/com.yijing.divination.MainActivity
   ```

5. 撤销转发（`adb -s SERIAL reverse --remove tcp:3864`），创建一条有唯一标题的访客卦录，关掉应用再打开，确认能读回。联网发行验收不要恢复明文转发，应改用设备可达的 HTTPS 测试服务，注册测试账号并登录（自动合并本机访客记录）；同账号的桌面浏览器应能读到该标题，另一个测试账号不得读到。纯离线发行到这里即可结束。结束后仅移除本次转发。安装记录、截图和服务端读回结果均不应含令牌或密码。

## Windows 验收边界

在干净的测试机/虚拟机或托管 Windows runner 内运行安装和卸载。NSIS 即使指定临时安装目录，也可能写入用户注册表或快捷方式。仓库当前未提供独立的安装包载荷探针脚本，解包或静默安装的结果不能替代实际安装、启动与卸载验收。NSIS、MSI、macOS 和 Linux 安装包各自独立验收。
