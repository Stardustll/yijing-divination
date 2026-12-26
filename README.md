<div align="center">

<h1>
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/assets/banner-mobile-dark.svg" />
  <source media="(max-width: 600px) and (prefers-color-scheme: light)" srcset="docs/assets/banner-mobile-light.svg" />
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg" />
  <img alt="易道卷宗 · Yijing Divination v2.1" src="docs/assets/banner-light.svg" width="100%" />
</picture>
</h1>

<p>
  <a href="https://yi.303711.xyz"><img src="https://img.shields.io/badge/Live%20Demo-yi.303711.xyz-A93226?style=flat-square" alt="Live Demo" /></a>
  <a href="https://github.com/Stardustll/yijing-divination/releases"><img src="https://img.shields.io/github/v/tag/Stardustll/yijing-divination?style=flat-square&label=version&color=2E5266" alt="Latest tag" /></a>
  <a href="https://github.com/Stardustll/yijing-divination/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Stardustll/yijing-divination/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://hub.docker.com/r/stardustll/yijing-divination"><img src="https://img.shields.io/badge/Docker-stardustll%2Fyijing--divination-2E5266?style=flat-square&logo=docker&logoColor=white" alt="Docker Hub" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-1D1C1A?style=flat-square" alt="MIT License" /></a>
</p>
<p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%3E%3D24-2B6B50?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24+" /></a>
  <a href="https://pnpm.io/"><img src="https://img.shields.io/badge/pnpm-11%20Monorepo-8B6424?style=flat-square&logo=pnpm&logoColor=white" alt="pnpm 11" /></a>
  <a href="apps/desktop"><img src="https://img.shields.io/badge/Desktop-Tauri%202-2E5266?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" /></a>
  <a href="apps/mobile"><img src="https://img.shields.io/badge/Mobile-Capacitor%207-2B6B50?style=flat-square&logo=capacitor&logoColor=white" alt="Capacitor 7" /></a>
  <a href="https://github.com/Stardustll/yijing-divination-skill"><img src="https://img.shields.io/badge/Companion-yijing--divination--skill-A93226?style=flat-square" alt="Independent Skills Repo" /></a>
</p>

<p>
  <strong>京房纳甲六爻 · 梅花易数 · 周易古筮</strong><br />
  <sub>排盘、天文历法与 64 卦 384 爻经传 100% 本地同构计算，离线开箱即用；按需开启 AI 解卦、策略演进与多通道端到端加密同步。</sub>
</p>

<p>
  <a href="#overview">卷宗概览</a> &nbsp;│&nbsp;
  <a href="#features">六宫功能</a> &nbsp;│&nbsp;
  <a href="#schools">三派严隔</a> &nbsp;│&nbsp;
  <a href="#themes">四套主题</a> &nbsp;│&nbsp;
  <a href="#sync">多端同步</a> &nbsp;│&nbsp;
  <a href="#quick-start">快速开始</a> &nbsp;│&nbsp;
  <a href="#docs">文档导航</a>
</p>

</div>

> [!NOTE]
> **v2.1 双仓库解耦说明**：本仓库专注于**跨平台易学排盘应用与自托管同步服务**（Web/PWA、Node 24 API 服务端、Tauri 2 零 Sidecar 桌面端、Capacitor 7 移动端），**不含 CLI 命令行入口与本机 Agent Skill 安装器**。面向 AI Agent 的独立零依赖技能包维护于：[**Stardustll/yijing-divination-skill**](https://github.com/Stardustll/yijing-divination-skill)。

---

<a id="overview"></a>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/stats-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/stats-light.svg" />
  <img alt="卷宗概览与技术栈方阵" src="docs/assets/cards/stats-light.svg" width="100%" />
</picture>

<a id="features"></a>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/features-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/features-light.svg" width="100%" />
  <img alt="六宫格核心能力矩阵" src="docs/assets/cards/features-light.svg" width="100%" />
</picture>

<a id="schools"></a>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/schools-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/schools-light.svg" />
  <img alt="三派理法严格隔离三栏对照表" src="docs/assets/cards/schools-light.svg" width="100%" />
</picture>

<a id="themes"></a>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/themes-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/themes-light.svg" />
  <img alt="四套语义视觉主题色板四宫格" src="docs/assets/cards/themes-light.svg" width="100%" />
</picture>

<a id="sync"></a>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/sync-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/sync-light.svg" />
  <img alt="跨端数据共通与多通道加密同步架构格" src="docs/assets/cards/sync-light.svg" width="100%" />
</picture>

---

<a id="quick-start"></a>
## 快速开始

### 方式一：Docker Compose 自托管（推荐）

镜像内置 Node 24、API 服务端与 React 19 Web SPA，默认非 root 用户（`1001:1001`）运行并持久化 `/data` 卷，同源自动识别在线协作模式：

```sh
cp .env.example .env
# 在 .env 中设置至少 12 位的 YIJING_ADMIN_PASSWORD
docker compose up -d
```

打开 `http://127.0.0.1:3864` 即可使用（健康探针：`/api/v1/system/health`；OpenAPI 文档：`/openapi.json`）。镜像地址：`stardustll/yijing-divination:latest`。

> [!TIP]
> **从 v1.4.3 无感升级**：直接挂载原有 `/data` 卷启动 v2.1 容器，服务端将自动保留时间戳热备份并完成 Schema v5 → v2 无损迁移，原有密库密钥字节级兼容。

### 方式二：从源码构建运行（Node `>= 24` + pnpm `>= 11`）

```sh
git clone https://github.com/Stardustll/yijing-divination.git
cd yijing-divination
corepack enable
pnpm install
pnpm build
pnpm start
```

---

<a id="architecture"></a>
## 工程结构与开发指南

<details>
<summary><b>展开查看 pnpm Monorepo 目录结构</b></summary>

```text
yijing-divination/
├── packages/
│   ├── core/          # @yijing/core —— 零依赖历法、六爻/梅花/周易排盘核、64卦经传与策略边界
│   ├── contracts/     # @yijing/contracts —— Zod v3 Schema & TypeScript 全量 API/Sync/Admin 契约
│   ├── ui/            # @yijing/ui —— 4 套 Design Tokens、MarkdownProse、Radix Select 与三派隔离 SVG 卦盘
│   ├── ai/            # @yijing/ai —— 同构多服务商协议适配、模型发现、SSE 流解析与双引擎策略优化器
│   ├── sync/          # @yijing/sync —— LocalRepository、Sync v3、WebDAV/S3 E2EE 与 .yijing 归档
│   └── app-features/  # @yijing/app-features —— 统一跨端壳层 <YijingApp> 与懒加载 5 大 Admin 工作区
├── apps/
│   ├── server/        # @yijing/server —— Hono + Zod OpenAPI + Drizzle ORM (node:sqlite WAL) + 静态托管
│   ├── web/           # @yijing/web —— Vite 7 + React 19 Web SPA / PWA
│   ├── desktop/       # @yijing/desktop —— Tauri 2 零 Sidecar 桌面端（Rust rusqlite + OS Keyring）
│   └── mobile/        # @yijing/mobile —— Capacitor 7 Android / iOS 客户端
├── deploy/            # 生产 Dockerfile、docker-compose.yml 与 Nginx 反代配置示例
├── docs/              # 架构指南、使用与部署、发布规则、验收清单与方格古典卡片资产
└── research/          # 古籍排盘考据与生态调研
```

</details>

<details>
<summary><b>展开查看常用开发与验证命令</b></summary>

| 命令 | 说明 |
| :--- | :--- |
| `pnpm build` | 通过 Turborepo 按依赖拓扑全量构建所有 packages 与 apps |
| `pnpm typecheck` | 全仓 TypeScript 严格类型检查 |
| `pnpm exec turbo run test --concurrency=4` | 运行全仓单元测试、黄金快照、迁移与跨端 E2E 回归 |
| `pnpm test:rust` | 运行 Tauri 2 Rust 宿主单元测试（SQLite WAL / Keyring / SSRF Proxy） |
| `pnpm start` | 启动已构建的 `@yijing/server`（同源托管 `apps/web/dist`） |
| `pnpm dev:web` / `pnpm dev:server` | 启动 Web 热重载或本地服务端 |
| `pnpm dev:desktop` / `pnpm build:desktop` | 开发或构建 Tauri 2 零 Sidecar 原生桌面安装包 |
| `pnpm dev:mobile` / `pnpm build:mobile` | 开发或构建 Capacitor 7 移动端静态产物 |

</details>

---

<a id="docs"></a>
## 文档与生态导航

| 卷目 | 主题 | 说明 |
| :--- | :--- | :--- |
| [v2 架构指南](docs/v2-architecture.md) | 工程与协议 | 双仓库拓扑、Monorepo 分层、Sync v3、E2EE 与 5 大管理工作区 |
| [使用与部署](docs/usage.md) | 运维与配置 | 环境变量、Docker / Nginx 反代与数据备份说明 |
| [发布规则](docs/release-policy.md) | 发版治理 | 版本号一致性、GitHub Release 与 Docker Hub 多架构发布 |
| [发布验收](docs/acceptance.md) | 质量门禁 | 容器、桌面安装包与移动端真机验收清单 |
| [变更日志](CHANGELOG.md) | 版本沿革 | `v2.1.0` 及历史各版本详细变更记录 |
| [安全策略](SECURITY.md) | 安全边界 | 鉴权、密库加密、SSRF/路径穿越防护与隐私红线 |
| [典籍与算法](research/classical-books-and-rules.md) | 学术考据 | 古籍经文版本、历法公式、概率分布与名例出处 |
| [独立 Skills 仓库](https://github.com/Stardustll/yijing-divination-skill) | 姊妹项目 | 面向 AI Agent 的零依赖独立技能包与命令行排盘工具 |

---

<div align="center">

<p>
  <a href="CONTRIBUTING.md">贡献指南</a> &nbsp;│&nbsp;
  <a href="CHANGELOG.md">变更日志</a> &nbsp;│&nbsp;
  <a href="SECURITY.md">安全策略</a> &nbsp;│&nbsp;
  <a href="LICENSE">MIT 许可证</a> &nbsp;│&nbsp;
  <a href="https://yi.303711.xyz">在线体验</a>
</p>

<sub>排盘与解读仅用于易学文化学习、典籍研习与个人记录，不构成医疗、法律或投资决策建议。</sub>

</div>
