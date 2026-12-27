> [返回首页](../README.md) &nbsp;│&nbsp; [v2 架构指南](v2-architecture.md) &nbsp;│&nbsp; [使用与部署](usage.md) &nbsp;│&nbsp; **发布规则** &nbsp;│&nbsp; [发布验收](acceptance.md) &nbsp;│&nbsp; [变更日志](../CHANGELOG.md)

# 发布候选包规则

一次发布对应一个已有的 Git 标签及其指向的提交。Release 工作流负责校验版本、构建产物并创建 GitHub Release（`workflow_dispatch` 提供 `draft` 输入），不会代替人工验收；公开发布前按[发行验收](acceptance.md)核对安装包。

## 版本与标签

- 根目录 `package.json` 是发行版本来源。标签名必须是 `v` 加该版本，例如 `1.2.3` 对应 `v1.2.3`。推送 tag 会自动触发；手动运行时也必须在 GitHub Actions 的 ref 选择器中选择这个已有 tag。`verify` 作业会校验标签、`tauri.conf.json`、`Cargo.toml` 与全部 workspace `package.json` 的版本一致。
- 使用三段无前导零的十进制数字：主版本 0–255，次版本和修订号 0–99，不使用 `0.0.0`、后缀或构建元数据。草稿可以单独标记为预发行版。Android 的 `versionCode = major × 10000 + minor × 100 + patch`，例如 `1.2.3 → 10203`。需要可升级的不同构建时，递增版本，不复用标签。
- 轻量标签、附注标签都支持。`verify` 作业会校验标签名与 `package.json` 版本一致。管理员应为 `v*` 配置仓库标签规则，限制创建并禁止移动或删除；工作流检查不能替代服务端保护。
- 同一标签的推送和手动触发共享并发组，不取消当前运行。已有同名草稿或正式发行时，新运行失败，不覆盖旧资产。若验收失败，保留失败原因，修订后用新版本构建。

## 构建输入

| 输入 | 约束 |
| --- | --- |
| 版本 | 根 `package.json` 是唯一版本来源；`v` 标签与 `tauri.conf.json`、`Cargo.toml`、全部 workspace `package.json` 版本由 `verify` 作业校验一致。 |
| 平台与运行时 | Windows x64（NSIS/MSI）、macOS arm64 与 Intel x64（DMG）、Linux x64（AppImage/DEB）、Android（签名 APK）和 Web/PWA 静态包。桌面端为 Tauri 2 零 Node Sidecar，不内嵌 Node 运行时；Android 使用 JDK 21 与 Capacitor 7 工程。 |
| 依赖 | 使用固定提交的 Action、`pnpm-lock.yaml` 与 `Cargo.lock`。升级依赖需同步更新锁文件并验证所有目标；runner 镜像、系统软件包仍可能变化。 |
| 签名 | Android 密钥通过 Secrets 提供，信任的证书指纹通过仓库变量独立配置。缺失或不匹配时阻断发布，详见[签名与放行](acceptance.md)。 |

标签校验通过后，发布复用 CI 的 Monorepo 构建/类型检查/Lint/测试、桌面端 Rust 测试、Docker 冒烟与 Android debug 构建（传入 `skip_android: true` 时跳过 Android debug 作业）。所有构建成功后，只收集该次运行的八个预期资产，检查名称、数量和非空内容，生成并校验 `SHA256SUMS.txt`，然后创建 GitHub Release（`workflow_dispatch` 可用 `draft: true` 生成草稿）。发布作业拥有仓库写权限；Release 发布后，`docker-publish.yml` 构建并推送 Docker 镜像。校验和不能代替 APK 签名、桌面安装或 Android 真机验收。

本地预检（不推送标签、不发布）：

```sh
pnpm exec turbo run test --concurrency=4
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
```

标签、版本号与签名密钥校验由 Release 工作流的 `verify` 作业和 Android 发布步骤执行；这些检查不读取开发者本机签名密钥，也不向远端推送。
