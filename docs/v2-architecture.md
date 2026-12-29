> [返回首页](../README.md) &nbsp;│&nbsp; **v2 架构指南** &nbsp;│&nbsp; [使用与部署](usage.md) &nbsp;│&nbsp; [发布规则](release-policy.md) &nbsp;│&nbsp; [发布验收](acceptance.md) &nbsp;│&nbsp; [变更日志](../CHANGELOG.md)

# 易道卷宗（Yijing Divination）v2.1 架构指南

本文档描述 v2.x 全平台重构后的双仓库拓扑、pnpm Monorepo 分层架构、多通道同步与端到端加密协议、无感 v1.4.3 迁移、三端宿主设计、视觉主题令牌体系及 5 大管理工作区。

---

## 1. 双仓库拓扑（职责解耦）

v2.0 彻底拆分「易学排盘与多端应用平台」与「AI Agent 技能分发」两条产品线：

| 仓库 | 定位 | 包含内容 | 明确不包含 |
| --- | --- | --- | --- |
| **`yijing-divination`（本仓库）** | 跨平台本地优先易学排盘、AI 解卦、验卦演进与自托管同步平台 | Web SPA/PWA、Node 22 API 服务端、Tauri 2 桌面端、Capacitor 7 移动端、纯 TypeScript 核心引擎与共享 UI | **零 CLI 工具、零 Agent Skill 安装器、零宿主机 Harness 扫描** |
| **[`yijing-divination-skill`](https://github.com/Stardustll/yijing-divination-skill)** | 面向 Claude Code / Codex / OpenClaw 等 Agent 的独立技能包仓库 | `SKILL.md`、精简典籍参考与独立 CLI 排盘脚本 | Web UI、数据库、自托管服务、桌面/移动客户端 |

---

## 2. pnpm Monorepo 工程结构

项目基于 `pnpm 11` + `Turborepo` + `TypeScript 5.9`（`pnpm-lock.yaml` 实装 `5.9.3`）构建，所有共享包保持严格同构（无 Node 原生编译依赖，纯 ESM 输出）：

```text
packages/
├── core/          # @yijing/core —— 零依赖天文历法（真太阳时、24节气）、京房纳甲六爻、梅花易数、周易古筮、64卦典籍与策略安全边界
├── contracts/     # @yijing/contracts —— 全量 Zod v3 Schema & TypeScript 契约（Readings / AI SSE / Sync v3 / E2EE / Admin 5 工作区）
├── ui/            # @yijing/ui —— 4 套语义 Design Tokens + Tailwind v4 + 交互式 SVG 卦盘（三派视觉严格隔离）+ 基础组件
├── app-features/  # @yijing/app-features —— 跨平台统一应用壳层 <YijingApp host={...} />（起卦/工作台/卦录/典籍/设置 + 懒加载 AdminShell）
├── ai/            # @yijing/ai —— 同构多服务商协议适配（OpenAI/DeepSeek/Gemini/Anthropic/Ollama）、SSE 解析、零幻觉提示词与双引擎策略优化器
└── sync/          # @yijing/sync —— LocalRepository（IndexedDB / SQLite / Memory）、确定性合并引擎、Sync v3、WebDAV/S3 E2EE 与 .yijing 编解码

apps/
├── web/           # @yijing/web —— Vite 7 + React 19 SPA/PWA（IndexedDbLocalRepository + ServerSyncEngine + CloudSyncEngine + @yijing/ai）
├── server/        # @yijing/server —— Hono + @hono/zod-openapi + Drizzle ORM（Node 22 内置 node:sqlite WAL）+ 静态 Web SPA 托管
├── desktop/       # @yijing/desktop —— Tauri 2 零 Sidecar 桌面客户端（Rust rusqlite WAL + OS Keyring + CORS-free HTTP/SSE 代理）
└── mobile/        # @yijing/mobile —— Capacitor 7 Android/iOS 客户端（@capacitor-community/sqlite + 安全密库 + CapacitorHttp + SAF/Share）

Dockerfile               # 仓库根唯一镜像构建来源：多阶段 Node 22 Alpine 非 root 镜像（内置 node:sqlite，零原生编译）
deploy/
└── docker-compose.yml   # 基于根 Dockerfile 的源码构建编排模板（强制 >=12 位管理员初始密码与 /data 持久化卷）
```

---

## 3. 本地优先存储与多通道同步体系

所有客户端默认**零配置离线可用**，本地写入即刻落盘并标记脏变更（`dirtyChanges`），支持 3 种互补的跨端同步与迁移路径：

### 3.1 自建服务器双向同步（Sync Protocol v3）

- **单调游标（`syncSeq`）**：以服务端每租户单调递增整数序列替代墙钟时间戳，彻底消除跨设备时钟偏移导致的漏同步。
- **统一内容哈希预检（`GET/POST /api/v1/sync/preflight`）**：`apps/server` 与 `@yijing/sync` 共享同一套规范化 JSON（`canonicalJson`）与 SHA-256 摘要算法（剥离 `updatedAt`/`syncSeq`/`deletedAt` 易变字段），在传输完整负载前精准计算推/拉数量与并发冲突对。
- **确定性合并与冲突仲裁（`POST /api/v1/sync/push-pull`）**：
  - 常规更新按 `updatedAt` 执行 LWW（时间等价时删除墓碑优先，再按 `contentHash` 字典序裁决）；AI 解卦对话按 `clientUid` 实现幂等去重；
  - 冲突支持显式决策：`local`（保留本地）、`cloud`（采纳云端）、`both`（无损保留双方副本）；`both` 的副本 ID 与策略版本由服务端单一权威分配并受 64 字符长度上限约束，响应通过 `duplicatedKeys` 告知客户端；
  - 软删除通过 `deletedAt` 墓碑跨端传播（墓碑只升不降、清空回执 `cleared` 粘性保留）；清空账号历史通过 `cleared` 回执确保远端不再复活已清空记录，但不会覆盖离线产生的新编辑；
  - 游标绑定服务器地址（`cursorServerUrl`），云端水位按 WebDAV / S3 目标身份隔离（`cloudTargetKey`），切换目标后不会漏拉；
  - 个人 AI API Key 在服务端密库中以 AES-256-GCM 静态加密，同步时仅在本人授权通道内按需解密流转（管理员托管渠道永不进入个人同步集）；
  - 响应附带服务端定向下发的 `strategyDeployment` 策略版本回执。

### 3.2 无服务器个人云端到端加密同步（WebDAV / S3 E2EE）

面向不愿部署后端的用户，`CloudSyncEngine` 直接对接任意 WebDAV（Nextcloud / 坚果云等）或 S3 兼容对象存储（Cloudflare R2 / AWS S3 / MinIO / OSS）：

- **零明文泄漏**：客户端使用 `PBKDF2-SHA256`（默认 310,000 迭代）派生 `AES-256-GCM` 密钥，并将对象路径绑定为 AAD，云端仅见 `EncryptedBlobEnvelope` 密文。
- **对象布局与无冲突并发**：
  - `manifest.json`：记录 KDF 参数、固定 `keyCheck` 口令校验器、最新压缩快照指针及各设备水位线，通过 HTTP `ETag`（`If-Match` / `If-None-Match`）乐观锁 CAS 更新；每次派生密钥后先校验 `keyCheck`，口令不匹配立即停止同步且不写入任何对象；旧空间（无 `keyCheck`）先用已有快照/增量试解验证口令，验证通过后才 CAS 补写 `keyCheck` 再推送；
  - `deltas/<deviceId>-<seq>.enc`：每台设备独立追加增量密文包，避免覆盖冲突；
  - `snapshots/snap-<epoch>.enc`：增量达到阈值后自动压缩为带 SHA-256 校验的加密全量快照并清理旧增量。

### 3.3 `.yijing` v2 便携归档与 v1.4.3 兼容

- 支持导出纯 JSON（含规范化 SHA-256 校验和）或口令加密（`AES-256-GCM`）的 `.yijing` v2 归档，可按 `full` / `readings` / `strategies` / `account` 范围裁剪并控制是否携带个人 AI 密钥。
- 导入器自动识别 4 种格式：`.yijing` v2 明文、`.yijing` v2 加密、旧版 v1.4.3 `backup-crypto.js` 加密备份、旧版 v1.4.3 明文账号导出包，通过确定性合并引擎无损合入本地仓库。

---

## 4. 自动零 CLI 的 v1.4.3 Schema v5 无损迁移

服务端启动时若检测到挂载路径下存在旧版 `v1.4.3`（Schema v5）SQLite 数据库，**无需任何 CLI 命令或手动脚本**：

1. **自动热备份**：迁移前自动在同目录保留只读快照备份，失败可完整回退；
2. **结构与游标补齐**：在同一 SQLite WAL 事务内升级表结构、回填 `sync_seq` 单调序号与 `client_uid`，无损保留全部用户、会话策略、卦录、验卦、AI 对话、策略版本、公告与审计记录；
3. **密库兼容**：沿用与 v1.4.3 字节级兼容的 AES-256-GCM 密库格式（`enc:v1:...`），既有的个人与托管 AI 密钥无需重新录入。

---

## 5. 三端客户端架构（统一 `<YijingApp>` 宿主抽象）

Web、Desktop、Mobile 三端共享 `@yijing/app-features` 中的同一 `<YijingApp host={...} />`，仅通过注入薄宿主适配器 `AppHostAdapter` 桥接平台能力：

| 维度 | Web SPA/PWA (`apps/web`) | Desktop (`apps/desktop`) | Mobile (`apps/mobile`) |
| --- | --- | --- | --- |
| **运行形态** | Vite 7 SPA + Service Worker（`/api/*` 永不缓存），可由 `apps/server` 原生托管静态产物 | **Tauri 2 零 Node Sidecar**（纯 Rust 原生宿主 + WebView） | **Capacitor 7** Android / iOS 原生壳 |
| **本地存储** | `@yijing/sync` `IndexedDbLocalRepository` | `SqlLocalRepository` → Rust `rusqlite` SQLite WAL | `SqlLocalRepository` → `@capacitor-community/sqlite` |
| **凭据安全** | 运行时内存令牌 + `HttpOnly` Cookie | OS 原生 Keyring（Windows Credential Manager / macOS Keychain / Linux Secret Service） | 系统安全存储（Android Keystore / iOS Keychain） |
| **网络与流式 AI** | `createFetchTransport` + 同源/CORS SSE | Rust 原生 CORS-free HTTP & SSE `Channel` 代理（支持 `AbortSignal` 实时中止） | 原生 `CapacitorHttp` 通道 + 流式适配 |
| **文件/外链安全** | 浏览器下载 / FileReader | 受白名单约束的 `desktop_open_url` 与原生文件对话框 | Android SAF / 系统 Share 文件桥接 |
| **管理后台分包** | `React.lazy` 独立异步 `AdminShell` chunk | 同构异步 `AdminShell` chunk | 同构异步 `AdminShell` chunk |

### 服务端静态 SPA 托管（`apps/server`）

`apps/server` 在检测到已构建的 `apps/web/dist`（可通过 `YIJING_WEB_DIST_DIR` 指定）时自动提供单端口同源托管：

- `/api/*` 与 `/openapi.json` 永远优先命中 API 路由，绝不被前端回退覆盖；
- `/assets/*` 哈希静态资源返回 `Cache-Control: public, max-age=31536000, immutable`；
- `index.html` 与 `sw.js` 返回 `Cache-Control: no-cache`；
- 严格校验原始路径与 `realpath`，拦截一切目录穿越（`..`、`%2e%2e`、反斜杠、空字节及符号链接逃逸）并返回 `403`。

---

## 6. 四套语义 Design Tokens 与三派视觉隔离

`@yijing/ui` 通过 `data-theme` 驱动全部色彩与层次令牌，组件层禁止硬编码色值，并在渲染层严格隔离六爻（世应/纳甲/六亲/旬空/月破/飞伏）、梅花（体用/本互变/四季卦气）与周易古筮（变占七法/经传爻辞）的术语与视觉元素：

| Theme ID | 名称 | 明暗模式 | 风格定位 |
| --- | --- | --- | --- |
| `xuanzhi` | 宣纸朱砂 | Light | 新中式现代极简浅色，宣纸基底配朱砂与黛青语义点缀 |
| `yaomo` | 暗夜曜墨 | Dark | 曜墨深色护眼工作台，柔暖羊皮墨文与高对比朱砂标记 |
| `minimal-light` | 极简素白 | Light | 中性现代单色素白界面，零复古装饰 |
| `minimal-dark` | 极简石墨 | Dark | 中性石墨深色界面，冷静高可读性排盘视图 |

---

## 7. 五大整合管理工作区与安全红线

管理后台仅对已登录的活跃 `admin` 角色挂载（异步懒加载 `AdminShell`，普通用户与离线用户永不下载管理代码），服务端对应 5 组严格 RBAC 保护的 `/api/v1/admin/*` 路由域：

1. **用户与准入治理（`/api/v1/admin/users-access/*`）**：用户目录与批量 RBAC（保护最后一位活跃管理员）、5 种注册治理模式（`open` / `approval` / `invite_only` / `invite_or_approval` / `closed`）、待审队列审批、邀请码管理、全站访问门禁与有限次访客访问码（隔离 `guest_<sessionId>` 沙盒及吊销即清）。
2. **托管 AI 枢纽（`/api/v1/admin/managed-ai/*`）**：站点统一托管渠道池 CRUD、分发范围（`all_users` / `selected_users` / `admins_only`，可由管理员搜索并分页选择目标用户）、健康探测、每日每用户配额与并发槽位守卫（默认并发上限 `3`，覆盖解卦、追问、策略优化与 `YIJING_AI_*` 环境变量兜底渠道，超限 `429` `MANAGED_AI_CONCURRENCY_EXCEEDED`）、调用统计与明细（含 `aborted` 状态，失败/中止调用同样计额）。**严格隐私红线：管理员接口与全站备份绝不暴露普通用户的私有 AI 配置与密钥。**
3. **策略与群组演进（`/api/v1/admin/strategy-cohort/*`）**：跨用户脱敏验卦群组分析、全局默认策略管理、手动或双引擎优化提案定向下发（`global_default` / `all_users` / `selected_users`）及原子回滚（返回实际恢复的 `restoredVersion` / `restoredVersions`）；无合格样本时返回 `400` `NO_ELIGIBLE_SAMPLES`。
4. **公告与安全审计（`/api/v1/admin/announcements-audit/*`）**：全站定时/置顶/分级公告管理，以及按 `requestId`、操作者、动作、状态精确检索的安全审计日志。
5. **系统健康与数据治理（`/api/v1/admin/system-data/*`）**：站点概览、运行与密库诊断、孤立记录与游标对账、零明文脱敏全站备份导出、显式口令确认恢复（`RESTORE_CONFIRMED`，支持 `merge` / `replace` 与 `dryRun`，恢复用户/邀请码/访问码/托管渠道元数据；新用户为不可登录哨兵密码待管理员重置，新托管渠道 Key 为空待重填，孤儿归属返回 `400` `ORPHAN_OWNER` 并回滚）以及旧版 v1.4.3 导入（`IMPORT_LEGACY_V1_CONFIRMED`，跨实例需提供 `sourceMasterKey`）。
