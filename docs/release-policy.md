> [返回首页](../README.md) &nbsp;│&nbsp; [v2 架构指南](v2-architecture.md) &nbsp;│&nbsp; [使用与部署](usage.md) &nbsp;│&nbsp; **发布规则** &nbsp;│&nbsp; [发布验收](acceptance.md) &nbsp;│&nbsp; [变更日志](../CHANGELOG.md)

# 发布候选包规则

一次发布对应一个已有的 Git 标签及其指向的提交。Release 工作流只负责构建并创建草稿，不会替你完成最终发布；公开发布前按[发行验收](acceptance.md)核对安装包。草稿的 Release notes 由两部分组成：工作流写入的安装、产物和 SHA-256 说明，以及 `gh release create --generate-notes` 根据该标签生成的提交/PR 摘要。`CHANGELOG.md` 不会被工作流自动读入这段说明，需要维护者在需要时手动补充。

## 版本与标签

- 根目录 `package.json` 是发行版本来源。标签名必须是 `v` 加该版本，例如 `1.2.3` 对应 `v1.2.3`。推送 tag 会自动触发；手动运行时也必须在 GitHub Actions 的 ref 选择器中选择这个已有 tag。版本输入可以留空，留空时读取 `package.json`；填写后必须与包版本完全相同。
- 使用三段无前导零的十进制数字：主版本 0–255，次版本和修订号 0–99，不使用 `0.0.0`、后缀或构建元数据。草稿可以单独标记为预发行版。Android 的 `versionCode = major × 10000 + minor × 100 + patch`，例如 `1.2.3 → 10203`。需要可升级的不同构建时，递增版本，不复用标签。
- 轻量标签、附注标签都支持。工作流在构建前和创建草稿前检查远端标签最终指向的提交、事件 SHA 和签出的 HEAD。管理员应为 `v*` 配置仓库标签规则，限制创建并禁止移动或删除；工作流的两次检查不能替代服务端保护。
- 同一标签的推送和手动触发共享并发组，不取消当前运行。已有同名草稿或正式发行时，新运行失败，不覆盖旧资产。若验收失败，保留失败原因，修订后用新版本构建。

## 构建输入

| 输入 | 约束 |
| --- | --- |
| 云地址 | 手动输入 `cloud_url` 优先，否则使用仓库变量 `RELEASE_CLOUD_URL`。联网版两者均空则停止构建。主动选择 `offline_only` 或将仓库变量 `RELEASE_OFFLINE_ONLY` 设为 `true` 时不打入云地址，发布说明明确标为纯离线；签名后还会核对 APK 内的 `app-config.json`。仅接受 HTTPS 源，例如 `https://sync.example.org:8443`，不带账号、口令、路径、查询或片段。仅本地调试允许回环 HTTP，不可作为发布参数。 |
| 平台与运行时 | Windows x64、Linux x64、macOS arm64 和 Intel x64 分别使用指定的 runner 标签。内嵌 Node 按确切版本下载并与工作流记录的逐平台 SHA-256 比较。升级时从 Node 官方发行清单独立核对四个摘要。 |
| 依赖 | 使用不可变的 Action 提交、固定 Rust 工具链、Cargo.lock 和 Tauri 的 package-lock.json。升级依赖需同步更新锁文件并验证所有目标；runner 镜像、系统软件包仍可能变化。 |
| 签名 | Android 密钥通过 Secrets 提供，信任的证书指纹通过仓库变量独立配置。缺失或不匹配时阻断发布，详见[签名与放行](acceptance.md)。 |

标签校验通过后，发布复用 CI 的跨平台单测、自检、隔离 Skill、Tauri 检查和 Compose 持久化检查。所有构建成功后，只收集该次运行的八个预期资产，检查名称、数量和非空内容，生成并校验 `SHA256SUMS.txt`，然后创建 GitHub Release 草稿。草稿创建作业拥有仓库写权限；把草稿手动标记为 published 后，`docker-publish.yml` 才会构建并推送 Docker 镜像。校验和不能代替 APK 签名、桌面安装或 Android 真机验收。

本地验证门禁而不发布：

```sh
node --test tests/release-policy.test.mjs
```

测试在系统临时目录创建 Git 对象和标签，不读取开发者的签名密钥，也不向远端推送。
