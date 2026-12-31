> [返回首页](../README.md) &nbsp;│&nbsp; [v2 架构指南](v2-architecture.md) &nbsp;│&nbsp; [使用与部署](usage.md) &nbsp;│&nbsp; **发布规则** &nbsp;│&nbsp; [发布验收](acceptance.md) &nbsp;│&nbsp; [变更日志](../CHANGELOG.md)

# 发布规则

一次正式发布对应一个已推送的 `v<major>.<minor>.<patch>` Git 标签及其指向的提交。推送 tag 后由 [`.github/workflows/release.yml`](../.github/workflows/release.yml) 自动校验版本一致性、跑通 CI 门禁、构建各端发行包、创建 GitHub Release 并联动推送 Docker Hub 多架构镜像；工作流不会代替人工验收。

## 版本与标签一致性

正式发版前，以下位置的版本号必须完全一致，且与 Git 标签 `v<version>` 精确匹配。Release `verify` 作业直接运行 `node scripts/verify-release.mjs --skip-dist --github-output` 强制校验 Git 标签与下列完整版本清单并输出发行元数据；CI `monorepo-linux` 作业在 `pnpm build` 之后运行 `node scripts/verify-release.mjs`，同时校验各包 `dist` 出口产物：

1. 11 个 `package.json`（根目录 + 6 个 `packages/*` + 4 个 `apps/*`）
2. `apps/desktop/src-tauri/tauri.conf.json`（`version` 指向根 `package.json`）、`apps/desktop/src-tauri/Cargo.toml`、`apps/desktop/src-tauri/Cargo.lock`（仅 `yijing-divination-desktop` 条目）
3. 构建期注入的 `APP_VERSION`：`packages/core/src/version.ts` 在构建时读取根 `package.json` 版本并由 `@yijing/contracts` 复导出；`apps/server/src/app.ts`（健康探针与 OpenAPI 版本）引用该常量，`verify-release` 同时校验 `@yijing/core` 构建产物
4. `apps/web/public/sw.js` 保留 `__APP_VERSION__` 占位符，构建时由 `apps/web/vite.config.ts` 写入 `dist/sw.js`
5. 4 端宿主默认 `appVersion`（`memoryHost.ts`、`webHost.ts`、`desktopHost.ts`、`mobileHost.ts`）引用 `APP_VERSION`
6. `CHANGELOG.md`（从 `Unreleased` 归档至新版本段）与 `README.md` 版本说明
7. 各包 `package.json` 的 `main` / `module` / `types` / `exports` 目标文件已在 `dist` 构建产物中存在

校验脚本 [scripts/verify-release.mjs](../scripts/verify-release.mjs) 为零第三方依赖的纯 Node 脚本，以根 `package.json` 版本为基准；可传入期望版本（`node scripts/verify-release.mjs 2.2.0`、`--expect=2.2.0` 或 `EXPECTED_VERSION` 环境变量，`v` 前缀会被去掉）额外比对，未构建 `dist` 时用 `--skip-dist` 只校验版本清单，`--github-output` 在全部校验通过后写入 `GITHUB_OUTPUT`。发版前可用 `node scripts/bump-version.mjs <version> [--release-date YYYY-MM-DD]` 批量同步 11 个 `package.json`、Cargo 版本与文档中的当前版本说明，并可选归档 CHANGELOG；`turbo.json` 的 `globalDependencies` 包含根 `package.json` 与 `scripts/version.mjs`，版本变化会触发缓存失效。

版本号使用三段无前导零的十进制数字（主版本 `0–255`，次版本和修订号 `0–99`，不得为 `0.0.0`），用于自动计算 Android 整数 `versionCode`：

```text
versionCode = major * 10000 + minor * 100 + patch   （例：2.2.0 → 20200）
```

轻量标签、附注标签都支持。管理员应为 `v*` 配置仓库标签规则，限制创建并禁止移动或删除；工作流检查不能替代服务端保护。同一标签的推送和手动触发共享并发组，不取消当前运行；已有同名草稿或正式发行时，新运行失败，不覆盖旧资产。若验收失败，保留失败原因，修订后用新版本构建。

## 构建输入

| 输入 | 约束 |
| --- | --- |
| 版本 | 根 `package.json` 是唯一版本基准；Tauri 配置、`APP_VERSION` 构建注入与 `sw.js` 占位符从根版本派生，其余清单由 `verify` 作业与 `scripts/verify-release.mjs` 强制校验一致，CI 构建后同时校验 `dist` 出口产物与注入结果。 |
| 平台与运行时 | Windows x64（NSIS/MSI）、macOS arm64 与 Intel x64（DMG）、Linux x64（AppImage/DEB）、Android（签名 APK）和 Web/PWA 静态包。桌面端为 Tauri 2 零 Node Sidecar；Android 使用 JDK 21 与 Capacitor 7 工程。 |
| 依赖 | 使用固定提交的 Action、`pnpm-lock.yaml` 与 `Cargo.lock`。升级依赖需同步更新锁文件并验证所有目标；runner 镜像、系统软件包仍可能变化。 |
| 签名 | Android 密钥通过 Secrets 提供，信任的证书指纹通过仓库变量独立配置。缺失或不匹配时阻断发布，详见[签名与放行](acceptance.md)。 |
| 默认服务器 | 仓库变量 `RELEASE_CLOUD_URL`（可选）在 Release 构建时注入为 `VITE_DEFAULT_SERVER_URL`，作为桌面 / Web / 移动端首次启动且未配置持久化服务器时的默认自建服务器地址；未配置时为空字符串，客户端回退无默认服务器行为。 |

## 构建与发布产物

1. **CI 门禁**：复用 `.github/workflows/ci.yml`（传入 `skip_android: true` 避免与 Release 签名 APK 重复构建；在 `workflow_call`、`workflow_dispatch`、每周定时任务及推送 `main`/`master` 时执行全矩阵），覆盖 `monorepo-linux`（带 `.turbo` 缓存的构建、版本与 `dist` 入口校验、类型检查、Lint 与测试）、`monorepo-cross-os`（Windows / macOS 构建与测试）、动态矩阵 `desktop-rust` 单元测试、Buildx 缓存加速的 `docker` 冒烟检查与按需 `android-apk`。
2. **四平台桌面端（Tauri 2 零 Sidecar）**：Windows x64（`.exe` / `.msi`）、macOS arm64（`.dmg`）、macOS x64（`.dmg`）、Linux x64（`.AppImage` / `.deb`）。
3. **Android 签名 APK（Capacitor 7）**：基于 **JDK 21** 与 Gradle Wrapper 构建，通过 `apps/mobile/scripts/prepare-android.mjs` 生成原生工程，并使用仓库 Secrets 签名，随后由 `apps/mobile/scripts/verify-android-release.sh` 校验签名证书唯一且精确匹配 `ANDROID_RELEASE_CERT_SHA256`、拒绝 debuggable 变体并校验 `assets/public/index.html` 存在。
4. **Web / PWA 静态包**：归档 `apps/web/dist` 为 `yijing-divination-v<version>-web-pwa.zip`。
5. **完整性校验与发布**：收集全部 **8 个发行资产**，生成并校验 `SHA256SUMS.txt` 后创建 GitHub Release（`workflow_dispatch` 可选 `draft` / `prerelease`）。
6. **Docker Hub 多架构镜像**：非草稿 Release 发布成功后，自动调用 [`.github/workflows/docker-publish.yml`](../.github/workflows/docker-publish.yml) 构建并推送 `linux/amd64` 与 `linux/arm64` 镜像。

标签校验通过后，发布复用 CI 的 Monorepo 构建/类型检查/Lint/测试、桌面端 Rust 测试与 Docker 冒烟（调用 CI 时固定传入 `skip_android: true`，跳过 Android debug 作业；签名 APK 由独立的 Release 作业构建）。所有构建成功后，只收集该次运行的预期资产，检查名称、数量和非空内容，生成并校验 `SHA256SUMS.txt`，然后创建 GitHub Release。校验和不能代替 APK 签名、桌面安装或 Android 真机验收。

## 本地预检（不推送标签、不发布）

```sh
pnpm build
node scripts/verify-release.mjs
pnpm typecheck
pnpm lint
pnpm exec turbo run test --concurrency=4
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
```

发版改版本号时可先执行 `node scripts/bump-version.mjs <version> --release-date YYYY-MM-DD`（或 `pnpm version:bump <version> ...`），再运行 `pnpm build` 与 `node scripts/verify-release.mjs` 复核。

标签、版本号与签名密钥校验由 Release 工作流的 `verify` 作业（`node scripts/verify-release.mjs --skip-dist --github-output`）、CI `monorepo-linux` 作业（`node scripts/verify-release.mjs`，含 `dist` 出口产物）和 Android 发布步骤执行；这些检查不读取开发者本机签名密钥，也不向远端推送。
