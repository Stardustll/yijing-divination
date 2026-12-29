> [返回首页](../README.md) &nbsp;│&nbsp; [v2 架构指南](v2-architecture.md) &nbsp;│&nbsp; **使用与部署** &nbsp;│&nbsp; [发布规则](release-policy.md) &nbsp;│&nbsp; [发布验收](acceptance.md) &nbsp;│&nbsp; [变更日志](../CHANGELOG.md)

# 使用与部署

[架构](#architecture) · [快速开始](#quick-start) · [配置](#env) · [部署](#deployment) · [发行包](#downloads)

---

<a id="architecture"></a>
## 架构

```mermaid
flowchart LR
    subgraph Clients["客户端（共享 @yijing/app-features）"]
        W["Web / PWA<br/>IndexedDB + Service Worker"]
        D["Tauri 2 桌面端<br/>纯 Rust rusqlite + OS Keyring"]
        M["Capacitor 7 移动端<br/>SQLite + 系统安全密库"]
    end

    subgraph Server["服务端（apps/server · Hono + Zod OpenAPI）"]
        S1["安全响应头、CORS、SSRF 与静态路径守卫<br/>请求体上限 2 MB（413 PAYLOAD_TOO_LARGE）"]
        S2["滑动窗口限流 + 登录失败锁定<br/>429 + Retry-After"]
        S3["scrypt 鉴权、会话、门禁与访问码<br/>RBAC、公告与审计日志"]
        S4["/api/v1/system/{health,ready}、/openapi.json<br/>脱敏全站备份"]
    end

    subgraph Shared["同构共享包（packages/*）"]
        E1["@yijing/core<br/>天文历法 · 三派排盘 · 64 卦经传"]
        E2["@yijing/ai<br/>多服务商适配 · SSE · 策略优化"]
        E3["@yijing/sync<br/>Sync v3 · WebDAV/S3 E2EE · .yijing v2"]
        DB[("SQLite（WAL）<br/>AES-256-GCM 密库")]
    end

    subgraph AI["AI 解卦与托管"]
        A1["多服务商 / 统一托管 SSE 流式输出"]
        A2["3 步验卦复盘与偏差校准"]
        A3["策略优化（人工/样本定向，可回滚）"]
    end

    W & D & M --> S1 --> S2 --> S3 --> DB
    W & D & M --> E1
    E1 & E2 & E3 <--> DB
    DB --> A1 --> A2 --> A3 --> DB
```

服务端基于纯 ESM 的 Hono + Drizzle ORM，使用 Node 22 内置的 `node:sqlite`、`node:crypto` 等模块；部署时由 `pnpm deploy` 打入生产依赖。桌面端为 Rust 原生宿主，不依赖 Node 运行时。本仓库不含 CLI 命令行入口与本机 Agent Skill 安装器；如需面向 Claude Code / Codex / Cursor 的独立技能包，请访问 [`Stardustll/yijing-divination-skill`](https://github.com/Stardustll/yijing-divination-skill)。

### 规则与数据来源

- [典籍与算法规范](../research/classical-books-and-rules.md)：周易古筮、京房纳甲六爻、梅花易数、历法四部分的版本依据、公式与古例。
- [开源生态调研](../research/online-skills-and-projects.md)：同类术数项目、MCP Server 与 Agent Skill 的横向对比。

| 校验项 | 依据 | 自动化检查 |
| :--- | :--- | :--- |
| 经文与卦象 | 《十三经注疏·周易正义》、朱熹《周易本义》、黄寿祺/张善文《周易译注》 | 64 卦 384 爻编码、卦序、纳甲、世应、错综关系 |
| 节气与历法 | 《钦定协纪辨方书》、许剑伟《寿星天文历》、Jean Meeus《Astronomical Algorithms》 | 立春换年、交节换月、1900–2100 农历、日干支、均时差 |
| 起卦概率 | 《周易·系辞上》、朱熹《筮仪》、《火珠林》 | 大衍 `6:1/16, 7:5/16, 8:7/16, 9:3/16`；三钱 `1:3:3:1` |
| 古例回归 | 《增删卜易》《卜筮正宗》《黄金策》 | 6 个古例：飞伏、进退神、真空假空、暗动、三合局、回头生克 |
| 持续集成 | Vitest、`cargo test`、Docker 冒烟、Android Debug APK | `pnpm exec turbo run test --concurrency=4`、`pnpm test:rust` |

---

<a id="quick-start"></a>
## 快速开始

### 1. Docker Compose 自托管（推荐）

镜像内置 Node 22、Hono API 服务端与 React 19 Web SPA，进程以非 root 用户 `1001:1001` 运行，数据只写 `/data` 卷，Web 端打开后同源自动识别在线协作模式。

从仓库源码构建（`docker compose up -d` 默认使用根 `docker-compose.yml`；`deploy/docker-compose.yml` 基于根 `Dockerfile` 本地构建，两份文件共用 `name: yijing-divination` 项目名与 `yijing_data` 卷，切换不会挂空卷）：

```sh
cp .env.example .env
# 在 .env 中设置至少 12 位的 YIJING_ADMIN_PASSWORD
docker compose up -d
curl -fsS http://127.0.0.1:3864/api/v1/system/health
curl -fsS http://127.0.0.1:3864/api/v1/system/ready
```

> [!IMPORTANT]
> Compose 默认只将端口发布到宿主机 `127.0.0.1:3864`（由 `.env` 的 `HOST` 控制左侧绑定地址）；公网暴露请通过 Nginx/Caddy 等反向代理接入，或显式把 `HOST` 改为 `0.0.0.0` 并自行确保 TLS。容器内监听地址固定为 `HOST=0.0.0.0`（Compose `environment` 显式指定，不受 `.env` 中 `HOST` 影响）。

> [!NOTE]
> 若曾用旧版 `deploy/docker-compose.yml` 部署，旧项目名 `deploy` 会创建独立卷 `deploy_yijing_data`。升级后统一使用项目名 `yijing-divination`（卷 `yijing-divination_yijing_data`），请先停服务再将旧卷数据复制到新卷：`docker run --rm -v deploy_yijing_data:/from -v yijing-divination_yijing_data:/to alpine sh -c 'cp -a /from/. /to/'`；确认新卷可正常启动后，再按需用 `docker volume rm deploy_yijing_data` 删除旧卷。

直接拉取已发布镜像部署（无需克隆仓库）：

```yaml
services:
  yijing-divination:
    image: stardustll/yijing-divination:latest
    container_name: yijing-divination
    user: "1001:1001"
    ports:
      - "127.0.0.1:3864:3864"
    environment:
      HOST: "0.0.0.0"
      YIJING_ADMIN_PASSWORD: "替换成至少 12 位的密码"
      YIJING_TRUST_PROXY: "0" # 位于 Nginx/Caddy 等可信反代后改为 "1"
      # 其余安全/限流/主密钥变量按下方环境变量表逐项加入 environment（Compose 不会自动注入未列出的 .env 变量）
    volumes:
      - yijing_data:/data

volumes:
  yijing_data:
```

```sh
docker compose pull
docker compose up -d
curl -fsS http://127.0.0.1:3864/api/v1/system/ready
```

> [!TIP]
> HTTPS 反代参考 [deploy/nginx.conf.example](../deploy/nginx.conf.example)，已为 `/api/v1/ai/interpret` 与 `/api/v1/ai/followup` 关闭代理缓冲和 gzip，确保 SSE 实时流式输出。

若复用 root 属主的已有卷或 bind mount，请先修复 `/data` 写权限：

```sh
docker run --rm --user root --entrypoint chown -v yijing-divination_yijing_data:/data stardustll/yijing-divination:latest -R 1001:1001 /data
sudo chown -R 1001:1001 /path/to/host-data   # bind mount 场景在宿主机执行
```

### 2. 从源码构建运行（Node `>= 22.13.0` + pnpm `>= 11`）

```sh
git clone https://github.com/Stardustll/yijing-divination.git
cd yijing-divination
corepack enable
pnpm install
pnpm build
pnpm start
```

打开 `http://127.0.0.1:3864` 即可使用（健康探针：`/api/v1/system/health`；就绪探针：`/api/v1/system/ready`；OpenAPI 3.1 契约：`/openapi.json`）。`pnpm start` 通过 `YIJING_DB_PATH` 指定 SQLite 文件；未设置时回退到仓库根目录的 `data/yijing.db`。

常用环境变量：

```sh
HOST=0.0.0.0 PORT=3864 YIJING_DB_PATH=./data/yijing.db pnpm start
YIJING_SERVER_MODE=cloud-server YIJING_ADMIN_PASSWORD='至少12位密码' pnpm start
```

### 3. Tauri 2 零 Sidecar 桌面端

桌面端采用纯 Rust 原生宿主（`rusqlite` SQLite WAL + 系统 Keyring + CORS-free HTTP/SSE 代理），无内嵌 Node Sidecar。需要 Node `>= 22.13.0`、pnpm 11 与 Rust stable；Ubuntu / Debian 需先安装系统库：

```sh
sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

```sh
pnpm install
pnpm dev:desktop                 # 开发模式（先构建共享包再启动 Tauri 2）
pnpm build:desktop               # 打包：Windows .exe/.msi、macOS .dmg、Linux .AppImage/.deb
```

桌面数据由 Rust `rusqlite` 存放在系统应用数据目录；AI Key 等凭据写入系统 Keyring，出站 HTTP/SSE 经 Rust 原生代理并受 SSRF/URL 白名单约束。

### 4. Capacitor 7 移动端（Android / iOS）

移动端原生工程目录（`apps/mobile/android/` 与 `apps/mobile/ios/`）为生成目录且不入库；Android 构建要求 **JDK 21** 与 Android SDK Platform 35：

```sh
pnpm build:mobile
pnpm --filter @yijing/mobile run android:prepare
cd apps/mobile/android && ./gradlew --no-daemon assembleDebug
```

---

<a id="env"></a>
## 配置

### 环境变量

> [!NOTE]
> Docker Compose 只会把 compose 文件 `environment:` 中显式列出的变量注入容器；写进 `.env` 但未在 compose 引用的变量会被静默忽略。**不要改用 `env_file: .env`**：`.env` 中用于宿主机端口绑定的 `HOST=127.0.0.1` 会覆盖容器内必须保持的 `HOST=0.0.0.0`，导致端口映射不可达。根 `docker-compose.yml` 与 `deploy/docker-compose.yml` 已显式透传下表中标「✅ 透传」的所有变量，其余变量仅在裸进程（`pnpm start`）或手动编辑 compose `environment` 时生效。

<details>
<summary><strong>展开查看变量表（对应 <a href="../.env.example"><code>.env.example</code></a>，以 <code>apps/server/src</code> 实际读取为准）</strong></summary>

<br />

| 变量 | 默认值 | Compose | 说明 |
| :--- | :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | 宿主机绑定 | Compose 中仅作宿主机端口发布地址；容器内固定 `HOST=0.0.0.0`，裸进程时为服务端监听地址 |
| `PORT` | `3864` | 宿主机端口 | 宿主机发布端口；容器内固定 `PORT=3864` |
| `YIJING_SERVER_MODE` | `web-server`（镜像/Compose 为 `cloud-server`） | ✅ 透传 | 运行模式：`web-server` / `cloud-server` / `desktop` / `local-app` |
| `YIJING_ADMIN_PASSWORD` | `cloud-server` 必填 | ✅ 透传 | 空库首次启动时创建管理员；`cloud-server` 校验至少 12 位，不会重置已有管理员密码 |
| `YIJING_ADMIN_USERNAME` | `admin` | ✅ 透传 | 初始管理员用户名 |
| `YIJING_ADMIN_NAME` | `系统管理员` | ✅ 透传 | 初始管理员显示名 |
| `YIJING_DB_PATH` | `data/yijing.db`（镜像/Compose 为 `/data/yijing.db`） | ✅ 透传 | SQLite 数据库路径 |
| `YIJING_KEY_FILE` | 数据库同目录 `.yijing-keyring.key` | ✅ 透传 | 宿主密钥文件路径（空值回退默认位置） |
| `YIJING_MASTER_KEY` | 自动生成 | ✅ 透传 | 外部主密钥（仅迁移或恢复时使用；不一致会拒绝启动；空串等同未设） |
| `YIJING_WEB_DIST_DIR` | 自动检测 `apps/web/dist`（镜像为 `/app/apps/web/dist`） | 容器固定 | 同源托管的 Web SPA 静态目录 |
| `YIJING_TRUST_PROXY` | `0` | ✅ 透传 | 位于可信反向代理后设为 `1`（或 `true`）以优先按 `X-Real-IP` / `X-Forwarded-For` 取真实 IP |
| `YIJING_CORS_ORIGINS` | 空 | ✅ 透传 | 额外允许的跨域来源，逗号分隔 |
| `YIJING_REGISTRATION_MODE` | `open` | ✅ 透传 | 初始注册策略：`open` / `approval` / `invite_only` / `invite_or_approval` / `closed` |
| `YIJING_REQUIRE_LOGIN_TO_ACCESS` | `0` | ✅ 透传 | 设为 `1` 默认开启强制登录访问门禁 |
| `YIJING_ALLOW_ACCESS_CODE` | `0` | ✅ 透传 | 设为 `1` 允许使用限次访客访问码进入 |
| `YIJING_ALLOW_PRIVATE_AI_URLS` | `0` | ✅ 透传 | 设为 `1` 允许访问内网 AI 上游地址（需注意 SSRF 风险；空库/直连默认关闭） |
| `YIJING_RATE_LIMIT_WINDOW_MS` | `60000` | ✅ 透传 | 滑动窗口限流时长（毫秒） |
| `YIJING_RATE_LIMIT_AUTH_MAX` | `30` | ✅ 透传 | 认证端点每窗口允许请求数 |
| `YIJING_RATE_LIMIT_API_MAX` | `300` | ✅ 透传 | 普通 API 每窗口允许请求数 |
| `YIJING_LOGIN_LOCK_MAX` | `10` | ✅ 透传 | 单账号连续登录失败锁定阈值 |
| `YIJING_LOGIN_LOCK_WINDOW_MS` | `900000` | ✅ 透传 | 登录失败锁定窗口（毫秒） |
| `YIJING_DISABLE_RATE_LIMIT` | `0` | ✅ 透传 | 设为 `1` 关闭限流（仅建议本地调试使用，切勿在生产开启） |
| `YIJING_AI_PROVIDER` / `YIJING_AI_BASE_URL` / `YIJING_AI_API_KEY` / `YIJING_AI_MODEL` / `YIJING_AI_CONTEXT_WINDOW` / `YIJING_AI_REASONING_EFFORT` | 空 | ✅ 透传 | 默认 AI 兜底配置（全部留空时不启用；启用后按托管渠道计入并发槽位与每日配额） |

</details>

请求体默认由服务端全局 `bodyLimit` 强制限制为 **2 MB**（覆盖 `Content-Length` 与 chunked，超限返回 `413` + `code: 'PAYLOAD_TOO_LARGE'`）；管理员全站恢复（`POST /api/v1/admin/system-data/restore`）与旧版导入（`POST /api/v1/admin/system-data/import-legacy-v1`）路由单独放宽至 **32 MB**。

自动生成的主密钥经 `AES-256-GCM` 包装后存入 `system_settings`，备份实例时必须**同时保留 SQLite 数据库和宿主密钥文件**（Docker 默认为 `/data/.yijing-keyring.key`）。

### 备份、同步与恢复

- **个人便携归档（`.yijing` v2）**：在设置页按范围导出纯 JSON（含 SHA-256 校验）或口令加密（`AES-256-GCM`）归档，导入通过确定性合并引擎无损合入。
- **跨端实时同步**：支持自建服务器 **Sync v3**（单调 `syncSeq` 游标 + 内容哈希预检 + 三态冲突仲裁，支持自动/手动切换），以及无需自建服务器的 **WebDAV / S3 端到端加密同步**（`PBKDF2-SHA256` 310k + `AES-256-GCM` + `ETag` CAS + `keyCheck` 口令校验）。更换自建服务器地址会重置同步游标并重新全量拉取；切换 WebDAV / S3 目标会重置该目标对应的云端水位，不会沿用旧目标进度。
- **管理员全站备份**：通过 `GET /api/v1/admin/system-data/backup` 导出脱敏快照（自动排除密码哈希、会话令牌与普通用户私有 AI 配置）。恢复走 `POST /api/v1/admin/system-data/restore`，需要显式口令确认，并支持 `mode: 'merge' | 'replace'` 与 `dryRun`：
  - 恢复范围包含管理员策略/设置、用户、邀请码与核销记录、访问码与使用记录、托管 AI 渠道、公告、策略、卦录、验卦与 AI 解读，返回的 `restored` 计数含 `users / invitations / accessCodes / managedAiConfigs / announcements / readings / verifications / interpretations / strategies`。
  - 脱敏备份不含密码哈希：**已有账号保留原密码**（仅更新非凭据资料），**新建账号写入不可登录的哨兵密码，须由管理员重置密码后才能登录**。
  - 托管 AI 渠道只恢复元数据（名称、服务商、Base URL、模型、分发范围等）；脱敏备份无法恢复密钥，新建渠道的 Key 为空，已有渠道仅在 `baseUrl` 与 `provider` 均未变时保留原 Key，否则清空，**恢复后需管理员重新填写 API Key**。
  - 备份中策略/卦录等归属用户若不存在于目标库且无法映射，恢复返回 `400` + `code: 'ORPHAN_OWNER'` 并整体回滚，不会写入孤儿记录；`replace` 模式会清空非访客公告与卦录，并清理对应的清空回执。
  - `merge` 模式按 `(owner_id, chart_id)` 等业务主键 UPSERT，不删除备份之后新增的验卦/解读，并保留已有策略激活态。
- **旧版 v1.4.3 导入**：`POST /api/v1/admin/system-data/import-legacy-v1` 支持旧版 SQLite 库与 JSON 备份，同样需要显式口令确认与 `dryRun`。
  - 源库若含 `enc:v1:` 加密的 AI Key，必须提供源实例主密钥：在请求顶层传 `sourceMasterKey`（兼容旧版 `payload.sourceMasterKey`）。缺失返回 `400` + `SOURCE_MASTER_KEY_REQUIRED`，解密失败返回 `400` + `SOURCE_MASTER_KEY_INVALID`；导入成功后会用目标实例主密钥重新加密入库，源密钥不写入审计日志。
  - 用户按 `id` → 同名（忽略大小写）→ 同邮箱映射到目标库既有账号，不重复建号；无法映射的业务记录若未指定 `targetOwnerId` 则返回 `400` + `UNMAPPED_LEGACY_OWNER` 并整体回滚。
  - JSON 导入补齐策略、验卦、解读与卦录关联，所有业务记录统一归属 `targetOwnerId`（忽略载荷内自带的 `ownerId`）。

如果要做完整的实例迁移或灾备，先停服务，再同时复制 SQLite 数据库和宿主密钥文件；只复制 JSON 备份或只复制数据库，都不足以恢复已加密的 AI Key。

### 托管 AI 与策略优化

- **并发与配额**：托管渠道（含 `YIJING_AI_*` 环境变量兜底渠道）统一受并发槽位与每日每用户配额约束。默认每用户并发上限为 `3`（`AiPolicy.maxConcurrentPerUser`，范围 1–100），超限返回 `429` + `code: 'MANAGED_AI_CONCURRENCY_EXCEEDED'` 与 `Retry-After: 2`；日配额超限返回 `429` + `code: 'MANAGED_AI_QUOTA_EXCEEDED'`。
- **用量统计**：每日配额按调用次数计，**失败与客户端中止的调用同样计入当日用量**；用量状态含 `ok` / `error` / `aborted`，中止/失败调用的 token 数为估算值。
- **群组优化**：`POST /api/v1/admin/strategy-cohort/optimize` 在所选样本内没有任何已验卦或反馈时返回 `400` + `code: 'NO_ELIGIBLE_SAMPLES'`，不再返回 `200` 空结果；回滚接口返回实际恢复的 `restoredVersion`（及逐目标 `restoredVersions`）。

### HTTP API（`/api/v1/*`）

全部 REST / SSE 契约由 `@hono/zod-openapi` 自动生成，启动服务后直接访问 **`GET /openapi.json`**（OpenAPI 3.1.0）查看完整接口定义与参数 Schema。协议版本为 `protocolVersion: 2`，同步采用 Sync Protocol v3；所有接口都返回 `X-Request-Id`，管理接口要求 `role === 'admin'`。

| 前缀 | 说明 |
| :--- | :--- |
| `/api/v1/system/*` | 健康、就绪、信息、公告、元数据与 64 卦数据 |
| `/api/v1/readings/*` | 卦录 CRUD、排盘、验卦、解卦记录、分析与 HTML 导出 |
| `/api/v1/ai/*` | AI 配置、模型发现、连通性测试与 `POST /interpret`、`POST /followup`（SSE） |
| `/api/v1/strategies/*` | 当前策略、版本、激活、优化提案与回滚 |
| `/api/v1/auth/*` | 注册、登录、会话、资料、邀请、安全日志、门禁与访问码 |
| `/api/v1/sync/*` | `preflight` 与 `push-pull` 双向同步 |
| `/api/v1/admin/*` | 5 大管理工作区（严格 RBAC） |

已登录用户开启跨端同步后，首次同步会全量带上 AI 配置和 API Key，之后只传增量变更；服务端收到后按主密钥加密存储（纯本地 / 未登录访客模式不会上传同步数据）。公网部署请使用 HTTPS。

---

<a id="deployment"></a>
## 部署

### 生产检查清单

1. **管理员密码**：`YIJING_ADMIN_PASSWORD` 至少 12 位，不与其他服务复用。
2. **备份密钥环**：数据库和 `.yijing-keyring.key`（或 `YIJING_KEY_FILE` 指定文件）同时备份。
3. **HTTPS 与 SSE**：使用 [deploy/nginx.conf.example](../deploy/nginx.conf.example) 或 Caddy / Traefik 终结 TLS，后端监听 `127.0.0.1` 并设 `YIJING_TRUST_PROXY=1`。
4. **CORS**：按需将 `YIJING_CORS_ORIGINS` 收紧到实际域名。
5. **容器权限**：镜像默认以 UID 1001 运行，仅挂载 `/data`；复用已有卷时确认宿主目录允许 UID 1001 写入。
6. **审计与巡检**：定期通过 `GET /api/v1/admin/system-data/backup` 归档脱敏快照并关注审计日志中的高频失败登录。
7. **请求体上限**：应用默认限制 2 MB（超限 `413` `PAYLOAD_TOO_LARGE`），管理员恢复/旧版导入路由为 32 MB；使用 Nginx 时保持示例配置中 `client_max_body_size` 与应用上限对齐。

---

<a id="downloads"></a>
## 发行包

推送 `v*.*.*` 标签后，`.github/workflows/release.yml` 自动完成 CI 门禁、多端构建、签名校验、Release 发布与 Docker Hub 多架构镜像推送：

| 平台 | 产物 |
| :--- | :--- |
| Windows x64 | `yijing-divination-v<ver>-win-x64-setup.exe`（NSIS）、`.msi` |
| macOS Apple Silicon | `yijing-divination-v<ver>-macos-arm64.dmg` |
| macOS Intel | `yijing-divination-v<ver>-macos-x64.dmg` |
| Linux x64 | `yijing-divination-v<ver>-linux-x64.AppImage`、`.deb` |
| Android（签名 APK） | `yijing-divination-v<ver>-android.apk`（Capacitor 7 · JDK 21） |
| Web / PWA | `yijing-divination-v<ver>-web-pwa.zip` |
| 校验 | `SHA256SUMS.txt` |

```sh
# Linux / macOS
sha256sum -c SHA256SUMS.txt --ignore-missing
# Windows PowerShell
Get-FileHash .\yijing-divination-v2.1.1-win-x64-setup.exe -Algorithm SHA256
```

---

## 项目结构

```text
yijing-divination/
├── packages/
│   ├── core/            # 历法、六爻/梅花/周易排盘与 64 卦经传
│   ├── contracts/       # Zod Schema 与全量 API/Sync/Admin 契约
│   ├── ui/              # Design Tokens、组件库与 SVG 卦盘
│   ├── app-features/    # 跨平台统一应用壳层与 5 大 Admin 工作区
│   ├── ai/              # 多服务商协议适配、SSE 解析与策略优化
│   └── sync/            # LocalRepository、Sync v3、WebDAV/S3 E2EE 与 .yijing 归档
├── apps/
│   ├── server/          # Hono + Zod OpenAPI + Drizzle ORM（Node 22 node:sqlite WAL）
│   ├── web/             # Vite 7 + React 19 Web SPA / PWA
│   ├── desktop/         # Tauri 2 零 Sidecar 桌面端（Rust rusqlite + OS Keyring）
│   │   └── src-tauri/   # Rust 宿主与 Tauri 配置
│   └── mobile/          # Capacitor 7 Android / iOS 客户端与 scripts/
├── Dockerfile           # 唯一镜像构建来源（根目录）
├── deploy/              # docker-compose.yml（源码构建）与 nginx.conf.example
├── docs/                # 架构指南、使用部署、发布规则与验收清单
├── scripts/             # 发布校验脚本 verify-release.mjs（零依赖）
├── .github/workflows/   # CI、Release 与 Docker 发布工作流
└── research/            # 典籍考据与生态调研
```

## 测试

```sh
pnpm build                                   # 按依赖拓扑构建全部 packages 与 apps
node scripts/verify-release.mjs              # 发布版本清单与 dist 出口产物一致性校验
pnpm typecheck                               # 全仓 TypeScript 严格类型检查
pnpm lint                                    # 全仓 Lint 检查（Biome）
pnpm exec turbo run test --concurrency=4     # 全部单元、契约与跨端回归测试
pnpm test:rust                               # Tauri 2 Rust 宿主单元测试
```
