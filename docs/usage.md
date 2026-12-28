> [返回首页](../README.md) &nbsp;│&nbsp; [v2 架构指南](v2-architecture.md) &nbsp;│&nbsp; **使用与部署** &nbsp;│&nbsp; [发布规则](release-policy.md) &nbsp;│&nbsp; [发布验收](acceptance.md) &nbsp;│&nbsp; [变更日志](../CHANGELOG.md)

# 使用与部署

[快速开始](#quick-start) · [配置](#env) · [部署](#deployment) · [发行包](#downloads)

---

<a id="architecture"></a>
## 架构

```mermaid
flowchart LR
    subgraph Clients["客户端"]
        W["Web / PWA<br/>IndexedDB + Service Worker"]
        D["Tauri 2 桌面端<br/>Windows / macOS / Linux"]
        M["Capacitor 7 原生壳<br/>Android / iOS"]
    end

    subgraph Server["服务端（apps/server/src/*）"]
        S1["安全响应头、CORS 白名单、SSRF 守卫<br/>请求体上限 2 MB"]
        S2["滑动窗口限流（认证/API 分域）<br/>429 + Retry-After"]
        S3["scrypt 鉴权、会话、门禁与访问码<br/>RBAC、公告与审计日志"]
        S4["/api/v1/system/health、/api/v1/system/ready<br/>全站脱敏备份导出"]
    end

    subgraph Core["计算与存储"]
        E1["历法：二十四节气、真太阳时、农历"]
        E2["六爻 / 梅花 / 周易古筮"]
        E3["经文与纳甲静态数据"]
        DB[("SQLite（WAL）<br/>AES-256-GCM 加密的 AI Key")]
    end

    subgraph AI["AI 解卦与托管"]
        A1["多服务商 / 统一托管 SSE 流式输出"]
        A2["3 步验卦复盘与偏差校准"]
        A3["策略优化（人工/样本定向，可回滚）"]
    end

    W & D & M --> S1 --> S2 --> S3 --> Core
    E1 & E2 & E3 <--> DB
    DB --> A1 --> A2 --> A3 --> DB
```

服务端基于纯 ESM 的 Hono + Drizzle ORM，使用 Node 22 内置的 `node:sqlite`、`node:crypto` 等模块；部署时由 `pnpm deploy` 打入生产依赖。桌面端为 Rust 原生宿主，不依赖 Node 运行时。

### 规则与数据来源

- [典籍与算法规范](../research/classical-books-and-rules.md)：周易古筮、京房纳甲六爻、梅花易数、历法四部分的版本依据、公式与古例。
- [开源生态调研](../research/online-skills-and-projects.md)：同类术数项目、MCP Server 与 Agent Skill 的横向对比。

| 校验项 | 依据 | 自动化检查 |
| :--- | :--- | :--- |
| 经文与卦象 | 《十三经注疏·周易正义》、朱熹《周易本义》、黄寿祺/张善文《周易译注》 | 64 卦 384 爻编码、卦序、纳甲、世应、错综关系 |
| 节气与历法 | 《钦定协纪辨方书》、许剑伟《寿星天文历》、Jean Meeus《Astronomical Algorithms》 | 立春换年、交节换月、1900–2100 农历、日干支、均时差 |
| 起卦概率 | 《周易·系辞上》、朱熹《筮仪》、《火珠林》 | 大衍 `6:1/16, 7:5/16, 8:7/16, 9:3/16`；三钱 `1:3:3:1` |
| 古例回归 | 《增删卜易》《卜筮正宗》《黄金策》 | 6 个古例：飞伏、进退神、真空假空、暗动、三合局、回头生克 |
| 持续集成 | Vitest、`cargo test`、GitHub Actions | `pnpm exec turbo run test --concurrency=4`、`pnpm test:rust` |

---

<a id="quick-start"></a>


## 快速开始


### 1. 本地 Web 服务

```bash
cd yijing-divination
pnpm install
pnpm build                # 构建全部 packages 与 apps
pnpm start                # http://127.0.0.1:3864
pnpm dev:web              # Web 前端热重载
pnpm dev:server           # 构建服务端依赖并启动本地服务
```

`pnpm start` 通过 `YIJING_DB_PATH` 指定 SQLite 文件（未设置时回退到仓库根目录的 `data/yijing.db`）；相对路径按当前工作目录解析。

常用环境变量：

```bash
HOST=0.0.0.0 PORT=3864 YIJING_DB_PATH=./data/yijing.db pnpm start
YIJING_SERVER_MODE=cloud-server YIJING_ADMIN_PASSWORD='至少12位密码' pnpm start   # 多用户模式
```

### 2. Docker Compose

Compose 使用 Alpine + Node 22 镜像，进程以 uid 1001 运行，数据只写 `/data` 卷。

从仓库源码构建：

```bash
cp .env.example .env
# 在 .env 里填 YIJING_ADMIN_PASSWORD（至少 12 位）

docker build -t stardustll/yijing-divination:latest .
docker compose up -d
curl -fsS http://127.0.0.1:3864/api/v1/system/health
curl -fsS http://127.0.0.1:3864/api/v1/system/ready

# 需要局域网访问：把 .env 的 HOST 改成 0.0.0.0
docker compose up -d --force-recreate
```

只部署已发布镜像时，新建一个 `compose.yaml`，不用克隆仓库：

```yaml
services:
  yijing-divination:
    image: stardustll/yijing-divination:latest
    container_name: yijing-divination
# 用管理员身份 user: "0:0" 省事，但风险较大，自行斟酌
    user: "1001:1001"
    ports:
      - "3864:3864"
    environment:
      YIJING_ADMIN_PASSWORD: "替换成至少 12 位的密码"
# 使用反向代理将此项改为1
      YIJING_TRUST_PROXY: "0"
    volumes:
      - yijing_data:/data

volumes:
  yijing_data:
```

```bash
docker compose pull
docker compose up -d
curl -fsS http://127.0.0.1:3864/api/v1/system/ready
```

容器以 uid 1001 写 `/data`。复用了 root 属主的旧卷或 bind mount 时，先修一次权限，否则会报 `unable to open database file`：

```bash
docker run --rm --user root --entrypoint chown -v yijing-divination_yijing_data:/data stardustll/yijing-divination:latest -R 1001:1001 /data
sudo chown -R 1001:1001 /path/to/host-data   # bind mount 时在宿主机执行
```

AI 主密钥不需要手填：首次启动会自动生成，用宿主密钥包装后写入数据库。宿主密钥默认与数据库放在同一目录，Docker 中是 `/data/.yijing-keyring.key`；也可以用 `YIJING_KEY_FILE` 指定位置。备份时要同时保留数据库和宿主密钥文件。

> [!TIP]
> HTTPS 反代参考 [deploy/nginx.conf.example](../deploy/nginx.conf.example)。里面已经给 `POST /api/v1/ai/interpret` 配好 `proxy_buffering off`、`gzip off`、`X-Accel-Buffering: no`，否则 AI 的 SSE 流会被缓冲成一次性输出。

### 3. Tauri 2 桌面端

桌面端使用 Tauri 2 + 系统 WebView（WebView2 / WKWebView / WebKitGTK），零 Node Sidecar，自带托盘、中文菜单和单实例锁。本地数据由 Rust `rusqlite`（SQLite WAL）存放在系统应用数据目录（按 `com.yijing.divination.desktop` 分目录）的 `yijing-v2.db`；AI Key 等凭据写入系统 Keyring（Windows Credential Manager / macOS Keychain / Linux Secret Service）；出站 HTTP/SSE 经 Rust 原生代理并受 SSRF/URL 白名单约束。

需要 Node 22.12.0、pnpm 11 与 Rust stable。Ubuntu / Debian 先装系统依赖：

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

```bash
pnpm install
pnpm dev:desktop                 # 开发模式（先构建共享包再启动 Tauri 2）
pnpm build:desktop               # 打包：Windows .exe/.msi、macOS .dmg、Linux .AppImage/.deb
```

### 4. CLI 与 Agent Skill

v2.x 已移除仓库内 CLI（`src/cli.mjs`）与 Agent Skill 安装器；排盘、卦录与管理后台通过 Web / 桌面 / Android 客户端完成，管理员首次初始化使用环境变量。面向 AI Agent 的独立技能包见 [`yijing-divination-skill`](https://github.com/Stardustll/yijing-divination-skill)。

---

<a id="env"></a>
## 配置

### 环境变量

<details>
<summary><strong>展开查看变量表（对应 <a href="../.env.example"><code>.env.example</code></a>）</strong></summary>

<br />

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Compose 宿主机发布地址，默认仅本机；容器内固定监听 `0.0.0.0` |
| `PORT` | `3864` | Compose 宿主机发布端口；容器内端口固定 `3864` |
| `YIJING_TRUST_PROXY` | `0` | 在可信反向代理后设 `1`，按 `X-Forwarded-For` 取客户端 IP；直连保持 `0` |
| `YIJING_MASTER_KEY` | 自动生成 | 正常不用配；迁移/恢复旧库时临时加到 compose 的 `environment`，启动一次后写回密钥环 |
| `YIJING_ADMIN_PASSWORD` | cloud-server 必填 | 空库首次启动时创建管理员；cloud-server 每次启动校验至少 12 位，但不会重置已有管理员密码。本地/桌面不设置时不会自动创建管理员 |

镜像固定 `cloud-server` 模式，数据库路径 `/data/yijing.db`。同源部署不需要配 CORS。以下变量都有默认值，一般不用动，需要时在 Compose 的 `environment` 里显式添加：

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `YIJING_SERVER_MODE` | `web-server` | 运行模式：`web-server` / `cloud-server` / `desktop` / `local-app` |
| `YIJING_DB_PATH` | 本地为 `data/yijing.db`；镜像为 `/data/yijing.db` | SQLite 数据库路径；相对路径按当前工作目录解析 |
| `YIJING_KEY_FILE` | 数据库同目录 | 宿主密钥文件路径；未设置时使用数据库同目录的 `.yijing-keyring.key` |
| `YIJING_CORS_ORIGINS` | 空 | 额外允许的跨域来源，逗号分隔 |
| `YIJING_REGISTRATION_MODE` | `open` | 初始注册策略：`open` / `approval` / `invite_only` / `invite_or_approval` / `closed` |
| `YIJING_ADMIN_USERNAME` | `admin` | 初始管理员用户名 |
| `YIJING_ADMIN_NAME` | `系统管理员` | 初始管理员显示名 |
| `YIJING_RATE_LIMIT_WINDOW_MS` | `60000` | 限流窗口长度 |
| `YIJING_RATE_LIMIT_AUTH_MAX` | `30` | 认证端点每窗口允许次数 |
| `YIJING_RATE_LIMIT_API_MAX` | `300` | 普通 API 每窗口允许次数 |
| `YIJING_DISABLE_RATE_LIMIT` | `0` | 设为 `1` 关闭限流，只建议本地调试用 |
| `YIJING_AI_*` | 空 | AI 兜底配置，仅在数据库没有激活配置时生效：`PROVIDER` / `BASE_URL` / `API_KEY` / `MODEL` / `CONTEXT_WINDOW` / `REASONING_EFFORT` |

</details>

自动生成的主密钥用 `AES-256-GCM` 加密后写入 `system_settings`，解开它需要宿主密钥文件：

- Docker、本地 Web 与桌面新库首次启动都会生成宿主密钥；备份时必须同时保留数据库和 `.yijing-keyring.key`，或保留 `YIJING_KEY_FILE` 指定的文件；
- 数据库记录和宿主密钥不匹配时服务会拒绝启动，不会静默换钥；
- 迁移或恢复旧库时可以设置原来的 `YIJING_MASTER_KEY` 启动一次，之后再改回密钥环文件方式。

### 备份与恢复

项目里有两种 JSON 备份，作用不同：

- **个人数据备份**：客户端设置页按范围导出卦录、验卦、AI 解卦、策略版本和 AI 配置（客户端本地导出/导入）。默认导出加密备份，也可以明确选择明文 JSON；只有同时勾选 AI 配置时才会把明文 API Key 放进备份。导入会按更新时间合并数据，不是覆盖整个 SQLite 文件。
- **管理员全站备份**：`GET /api/v1/admin/system-data/backup` 导出用户、邀请码、访问码、卦录、验卦、解卦、策略、托管/全局 AI 配置、系统公告和最近审计日志；已自动排除密码哈希、会话令牌、用户私有 AI 配置与临时 `guest_acs_*` 访客记录，也不能单独恢复密钥环。恢复走 `POST /api/v1/admin/system-data/restore`（需显式口令确认）。

如果要做完整的实例迁移或灾备，先停服务，再同时复制 SQLite 数据库和宿主密钥文件；只复制 JSON 备份或只复制数据库，都不足以恢复已加密的 AI Key。

### HTTP API

协议版本 `protocolVersion: 2`（同步采用 Sync Protocol v3）。所有接口都返回 `X-Request-Id`，管理接口要求 `role === 'admin'`。全部接口位于 `/api/v1/*`，完整字段与响应定义以运行中服务的 `/openapi.json` 为准：

| 前缀 | 说明 |
| :--- | :--- |
| `/api/v1/system/*` | `GET /health`、`GET /ready`、`GET /info`、`GET /announcements`、`GET /meta`、`GET /hexagrams/:number` |
| `/api/v1/readings/*` | 卦录 CRUD、验卦、解卦记录、分析与 HTML 导出 |
| `/api/v1/ai/*` | AI 配置、模型发现、连通性测试与 `POST /interpret`、`POST /followup`（SSE） |
| `/api/v1/strategies/*` | 当前策略、版本、激活、优化提案与回滚 |
| `/api/v1/auth/*` | 注册、登录、会话、资料、邀请、安全日志、门禁与访问码 |
| `/api/v1/sync/*` | `preflight` 与 `push-pull` 同步 |
| `/api/v1/admin/*` | 5 大管理工作区（严格 RBAC） |

跨端同步首次会全量带上 AI 配置和 API Key，之后只传变更；服务端收到后按主密钥加密存储。登录时若本机与云端存在同名但内容不同的记录，会弹一次选择：保留云端或保留本机；之后按时间戳增量同步。公网部署请使用 HTTPS。

---

<a id="deployment"></a>
## 部署

### 生产检查清单

1. **管理员密码**：`YIJING_ADMIN_PASSWORD` 至少 12 位，且不要和别的服务复用。它用于 cloud-server 启动校验和空库初始化，不会在后续启动时重置已有管理员密码。
2. **备份密钥环**：数据库和 `.yijing-keyring.key` 一起备份；只备份数据库的话，加密的 AI Key 恢复不了。若配置了 `YIJING_KEY_FILE`，同时备份该路径的文件。
3. **HTTPS**：用 [deploy/nginx.conf.example](../deploy/nginx.conf.example) 或 Caddy / Traefik 终结 TLS，应用只监听 `127.0.0.1`，并设 `YIJING_TRUST_PROXY=1`。
4. **CORS**：需要跨域时把 `YIJING_CORS_ORIGINS` 收紧到实际域名。
5. **容器权限**：仓库镜像默认以 UID 1001 的非 root 用户运行，Compose 只挂载 `/data`。复用旧卷或 bind mount 时，先确认宿主目录允许 UID 1001 写入。需要额外的只读根文件系统、`cap_drop` 或 `no-new-privileges` 时，请在自己的部署文件中单独验证 SQLite 和日志行为。
6. **审计**：定期查看 `GET /api/v1/admin/announcements-audit/audit-logs` 中的登录失败与敏感操作；用 `GET /api/v1/admin/system-data/backup` 归档脱敏快照。


<a id="downloads"></a>
## 发行包

三个工作流共同完成验证、构建和发布：


| 平台 | 产物 |
| :--- | :--- |
| Windows x64 | `yijing-divination-v<ver>-win-x64-setup.exe`（NSIS）、`.msi` |
| macOS Apple Silicon | `yijing-divination-v<ver>-macos-arm64.dmg` |
| macOS Intel | `yijing-divination-v<ver>-macos-x64.dmg` |
| Linux x64 | `yijing-divination-v<ver>-linux-x64.AppImage`、`.deb` |
| Android | `yijing-divination-v<ver>-android.apk`（minSdk 24 / targetSdk 35） |
| Web / PWA | `yijing-divination-v<ver>-web-pwa.zip` |
| 校验 | `SHA256SUMS.txt` |

```bash
# 校验产物
sha256sum -c SHA256SUMS.txt --ignore-missing                 # Linux / macOS
Get-FileHash .\yijing-divination-v2.1.1-win-x64-setup.exe    # Windows PowerShell
```

---

## 项目结构

```text
yijing-divination/
├── packages/
│   ├── core/            # 历法、六爻/梅花/周易排盘与 64 卦经传
│   ├── contracts/       # Zod Schema 与全量 API/Sync/Admin 契约
│   ├── ui/              # Design Tokens、Tailwind v4 与组件库
│   ├── app-features/    # 跨平台统一应用壳层与 5 大 Admin 工作区
│   ├── ai/              # 多服务商协议适配、SSE 解析与策略优化
│   └── sync/            # LocalRepository、Sync v3、WebDAV/S3 E2EE 与 .yijing 归档
├── apps/
│   ├── server/          # Hono + Zod OpenAPI + Drizzle ORM（Node 22 node:sqlite WAL）
│   ├── web/             # Vite 7 + React 19 Web SPA / PWA
│   ├── desktop/         # Tauri 2 零 Sidecar 桌面端（Rust rusqlite + OS Keyring）
│   │   └── src-tauri/   # Rust 宿主与 Tauri 配置
│   └── mobile/          # Capacitor 7 Android / iOS 客户端与 scripts/
├── deploy/              # Dockerfile、docker-compose.yml 与 nginx.conf.example
├── docs/                # 架构指南、使用部署、发布规则与验收清单
├── .github/workflows/   # CI、Release 与 Docker 发布工作流
└── research/            # 典籍考据与生态调研
```

## 测试

```bash
pnpm exec turbo run test --concurrency=4                              # 全仓单元与集成测试
pnpm typecheck                                                         # 全仓 TypeScript 类型检查
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml  # 桌面端 Rust 测试
```
