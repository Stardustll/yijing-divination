<div align="center">

<h1>
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/assets/banner-mobile-dark.svg" />
  <source media="(max-width: 600px) and (prefers-color-scheme: light)" srcset="docs/assets/banner-mobile-light.svg" />
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg" />
  <img alt="易道卷宗 · Yijing Divination v2.0" src="docs/assets/banner-light.svg" width="100%" />
</picture>
</h1>

<p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%3E%3D24-2B6B50?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24+" /></a>
  <a href="https://pnpm.io/"><img src="https://img.shields.io/badge/pnpm-11%20Monorepo-F69220?style=flat-square&logo=pnpm&logoColor=white" alt="pnpm 11 Monorepo" /></a>
  <a href="docker-compose.yml"><img src="https://img.shields.io/badge/Docker-Compose-2E5266?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose" /></a>
  <a href="apps/desktop"><img src="https://img.shields.io/badge/Desktop-Tauri%202%20Zero--Sidecar-2E5266?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2 Zero-Sidecar" /></a>
  <a href="apps/mobile"><img src="https://img.shields.io/badge/Mobile-Capacitor%207-2B6B50?style=flat-square&logo=capacitor&logoColor=white" alt="Capacitor 7" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-1D1C1A?style=flat-square" alt="MIT" /></a>
</p>
<p>
  <a href="https://github.com/Stardustll/yijing-divination/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Stardustll/yijing-divination/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/Stardustll/yijing-divination/releases"><img src="https://img.shields.io/github/v/tag/Stardustll/yijing-divination?style=flat-square&label=tag" alt="Latest tag" /></a>
</p>

<p>
  <strong>京房纳甲六爻、梅花易数与周易古筮 —— 跨平台本地优先排盘、典籍研习、AI 解卦与多通道加密同步工作台（v2.0）。</strong><br />
  <sub>排盘、历法与 64 卦经文 100% 本地同构计算，离线开箱即用；支持自建同步服务器、WebDAV/S3 端到端加密云盘同步与便携 <code>.yijing</code> 归档。</sub>
</p>

<p>
  <a href="#features">核心特性</a> &nbsp;·&nbsp;
  <a href="#themes">四套主题</a> &nbsp;·&nbsp;
  <a href="#quick-start">快速开始</a> &nbsp;·&nbsp;
  <a href="#architecture">工程架构</a> &nbsp;·&nbsp;
  <a href="#development">开发指南</a> &nbsp;·&nbsp;
  <a href="#docs">文档</a>
</p>

</div>

---

> **v2.0 架构解耦说明**：本仓库专注于**跨平台易学排盘应用与自托管同步服务**（Web/PWA、Node 24 API 服务端、Tauri 2 零 Sidecar 桌面端、Capacitor 7 移动端），**不再包含 CLI 工具或本机 Agent Skill 安装器**。面向 Claude Code / Codex / OpenClaw 等 AI Agent 的独立技能包与命令行排盘脚本已拆分维护于独立仓库：[**Stardustll/yijing-divination-skill**](https://github.com/Stardustll/yijing-divination-skill)。详细设计见 [v2.0 架构指南](docs/v2-architecture.md)。

---

<a id="features"></a>
## 核心特性

- **三派纯本地同构引擎（`@yijing/core`）**：纯 TypeScript 零第三方依赖，100% 通过 v1.4.3 黄金快照与 6 个《增删卜易》《卜筮正宗》古例回归；内置 Meeus 太阳视黄经二十四节气、真太阳时均时差、早晚子时、1900–2100 农历与全本 64 卦 384 爻经传，三派术语与 SVG 卦盘视觉严格隔离。
- **三端统一本地优先客户端（`<YijingApp>`）**：
  - **Web / PWA（`apps/web`）**：React 19 + Vite 7 SPA，IndexedDB 离线存储 + Service Worker（`/api/*` 永不缓存），亦可由 `apps/server` 单端口同源托管。
  - **Tauri 2 零 Sidecar 桌面端（`apps/desktop`）**：彻底告别 Node 24 Sidecar；纯 Rust `rusqlite` SQLite WAL 本地数据库 + 操作系统原生 Keyring（Windows Credential Manager / macOS Keychain / Linux Secret Service）+ CORS-free HTTP/SSE 流式代理。
  - **Capacitor 7 移动端（`apps/mobile`）**：Android / iOS 原生壳，`@capacitor-community/sqlite` + 系统安全密库 + `CapacitorHttp` + SAF / 系统分享桥接。
- **多通道同步、E2EE 云盘与无感升级（`@yijing/sync`）**：
  - **Sync Protocol v3**：服务端每租户单调整数游标 `syncSeq` + 规范化 JSON SHA-256 预检（`preflight`）+ `push-pull` 确定性合并与冲突仲裁（保留本地 / 采纳云端 / 双份保留）。
  - **无服务器 WebDAV / S3 端到端加密（E2EE）**：无需自建后端，直连 Nextcloud / 坚果云 / Cloudflare R2 / AWS S3 / MinIO；客户端 `PBKDF2-SHA256`（310,000 迭代）+ `AES-256-GCM`（对象路径绑定 AAD），`manifest.json` 配合 HTTP `ETag` 乐观锁与设备独立增量包并发无冲突。
  - **`.yijing` v2 便携归档**：支持明文（SHA-256 校验）与口令加密导出导入，原生兼容旧版 v1.4.3 明文及 `backup-crypto.js` 加密备份。
  - **自动零 CLI v1.4.3 迁移**：挂载旧版 Schema v5 `yijing.db` 启动即自动热备份、升级至 v2 Schema、回填单调 `sync_seq` 与 `client_uid`，并保持 `enc:v1:` AES-256-GCM 密库字节级兼容。
- **多服务商 AI 解卦与策略演进（`@yijing/ai`）**：同构支持 OpenAI 兼容 / DeepSeek / Gemini / Anthropic / 通义千问 / 智谱 / Kimi / Ollama 流式 SSE 解卦、同盘追问、零幻觉提示词约束及基于验卦反馈的双引擎策略优化。
- **5 大整合管理工作区（异步按需懒加载）**：仅对已登录 `admin` 角色加载 `AdminShell` 代码块，普通与离线用户零下载开销；覆盖「用户与准入治理」「托管 AI 枢纽」「策略与群组演进」「公告与安全审计」「系统健康与数据治理」，严格守护管理员不可查看普通用户私有 AI 密钥的隐私红线。

---

<a id="themes"></a>
## 四套语义视觉主题

`@yijing/ui` 基于 CSS Design Tokens 与 Tailwind v4 提供 4 套开箱即用的明暗主题，零硬编码色值：

| 主题标识 | 名称 | 模式 | 视觉风格 |
| :--- | :--- | :--- | :--- |
| `xuanzhi` | 宣纸朱砂 | Light | 新中式现代极简浅色，宣纸基底配朱砂与黛青语义点缀 |
| `yaomo` | 暗夜曜墨 | Dark | 曜墨深色护眼工作台，柔暖墨文与高对比朱砂标记 |
| `minimal-light` | 极简素白 | Light | 现代中性素白单色界面，专注高效排盘与阅读 |
| `minimal-dark` | 极简石墨 | Dark | 现代石墨深色界面，冷静低噪的夜间研习视野 |

---

<a id="quick-start"></a>
## 快速开始

### 方式一：Docker Compose 自托管（推荐）

镜像内置 Node 24 与完整构建的 API 服务端 + React 19 Web SPA，以非 root 用户（`1001:1001`）运行并持久化 `/data` 卷：

```sh
cp .env.example .env
# 在 .env 中设置至少 12 位的 YIJING_ADMIN_PASSWORD
docker compose up -d
```

打开 `http://127.0.0.1:3864` 即可使用（API 文档位于 `/openapi.json`，健康探针位于 `/api/v1/system/health`）。镜像地址：`stardustll/yijing-divination:latest`。

> 从 v1.4.3 升级：直接挂载原有 `/data` 卷启动 v2.0 容器，服务端会自动备份旧库并无损完成 Schema v5 → v2 迁移。

### 方式二：从源码运行（Node >= 24 + pnpm >= 11）

```sh
git clone https://github.com/Stardustll/yijing-divination.git
cd yijing-divination
corepack enable
pnpm install
pnpm build
pnpm start
```

启动后访问 `http://127.0.0.1:3864`（服务端自动托管 `apps/web/dist`）。

---

<a id="architecture"></a>
## pnpm Monorepo 工程架构

```text
yijing-divination/
├── packages/
│   ├── core/          # @yijing/core —— 零依赖天文历法、六爻/梅花/周易排盘核、64卦典籍与策略边界
│   ├── contracts/     # @yijing/contracts —— Zod v3 Schema & TypeScript 全量 API/Sync/Admin 契约
│   ├── ui/            # @yijing/ui —— 4 套 Design Tokens、Tailwind v4 与三派隔离 SVG 卦盘组件
│   ├── ai/            # @yijing/ai —— 同构多服务商协议适配、SSE 流解析、提示词与策略优化器
│   ├── sync/          # @yijing/sync —— LocalRepository、确定性合并、Sync v3、WebDAV/S3 E2EE 与 .yijing 归档
│   └── app-features/  # @yijing/app-features —— 统一跨端壳层 <YijingApp> 与懒加载 5 大 Admin 工作区
├── apps/
│   ├── server/        # @yijing/server —— Hono + Zod OpenAPI + Drizzle ORM (node:sqlite WAL) + 静态 SPA 托管
│   ├── web/           # @yijing/web —— Vite 7 + React 19 Web SPA / PWA
│   ├── desktop/       # @yijing/desktop —— Tauri 2 零 Sidecar 桌面端（Rust rusqlite + OS Keyring + HTTP/SSE 代理）
│   └── mobile/        # @yijing/mobile —— Capacitor 7 Android / iOS 客户端
├── deploy/            # 生产 Dockerfile、docker-compose.yml 与 Nginx 反代配置示例
├── docs/              # v2 架构指南、使用与部署、发布规则、验收清单
└── research/          # 古籍排盘考据与生态调研
```

---

<a id="development"></a>
## 开发指南

环境要求：Node.js `>= 24.0.0`、pnpm `>= 11.0.0`；开发或构建 Tauri 2 桌面端需要 Rust stable 工具链。

| 命令 | 作用 |
| :--- | :--- |
| `pnpm build` | 通过 Turborepo 按依赖拓扑全量构建所有 packages 与 apps |
| `pnpm typecheck` | 全仓 TypeScript 严格类型检查 |
| `pnpm lint` | 全仓代码静态校验 |
| `pnpm test` | 运行全仓单元测试、黄金快照回归、v1.4.3 迁移与跨端 E2E 测试 |
| `pnpm test:rust` | 运行 Tauri 2 Rust 宿主单元测试（SQLite WAL / Keyring / SSRF & HTTP Proxy） |
| `pnpm start` | 启动已构建的 `@yijing/server`（含同源托管 `apps/web/dist`） |
| `pnpm dev:server` | 构建并启动本地服务端 |
| `pnpm dev:web` | 启动 Web SPA Vite 热重载开发服务器 |
| `pnpm dev:desktop` | 启动 Tauri 2 桌面端开发模式 |
| `pnpm build:desktop` | 构建当前平台的 Tauri 2 零 Sidecar 原生安装包 |
| `pnpm dev:mobile` | 启动 Mobile Capacitor 前端开发服务器 |
| `pnpm build:mobile` | 构建 Mobile 前端静态产物 |

提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

<a id="docs"></a>
## 文档与生态

| 文档 | 内容 |
| :--- | :--- |
| [v2.0 架构指南](docs/v2-architecture.md) | 双仓库拓扑、Monorepo 分层、Sync v3、WebDAV/S3 E2EE、自动迁移与 5 大后台 |
| [使用与部署](docs/usage.md) | 环境变量、Docker / Nginx 部署与运维说明 |
| [发布规则](docs/release-policy.md) | 版本号一致性、GitHub Release 与 Docker Hub 发布规则 |
| [安全策略](SECURITY.md) | 鉴权、密库加密、SSRF/路径穿越防护与多租户安全边界 |
| [变更日志](CHANGELOG.md) | 各版本完整变更记录 |
| [典籍与算法](research/classical-books-and-rules.md) | 古籍经文版本、历法公式、概率分布与经典卦例依据 |
| [独立 Agent Skill 仓库](https://github.com/Stardustll/yijing-divination-skill) | 面向 AI Agent 的独立技能包与命令行排盘工具 |

---

<div align="center">

[贡献指南](CONTRIBUTING.md) &nbsp;·&nbsp;
[变更日志](CHANGELOG.md) &nbsp;·&nbsp;
[安全策略](SECURITY.md) &nbsp;·&nbsp;
[MIT 许可证](LICENSE)

<sub>排盘与解读用于易学文化学习和个人记录，不替代专业意见。</sub>

</div>
