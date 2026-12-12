# 使用与部署

[返回项目首页](../README.md) · [快速开始](#quick-start) · [配置](#env) · [部署](#deployment) · [发行包](#downloads)

---

<a id="architecture"></a>
## 架构

```mermaid
flowchart LR
    subgraph Clients["客户端"]
        W["Web / PWA<br/>IndexedDB + Service Worker"]
        D["Tauri 2 桌面端<br/>Windows / macOS / Linux"]
        M["Android APK<br/>Kotlin WebView"]
        C["CLI / Agent Skill"]
    end

    subgraph Server["服务端（src/server.mjs）"]
        S1["安全响应头、CORS 白名单<br/>请求体上限 2 MB"]
        S2["滑动窗口限流<br/>429 + Retry-After"]
        S3["scrypt 鉴权、会话、RBAC<br/>审计日志"]
        S4["/api/health、/api/ready<br/>备份导出"]
    end

    subgraph Core["计算与存储"]
        E1["历法：二十四节气、真太阳时、农历"]
        E2["六爻 / 梅花 / 周易古筮"]
        E3["经文与纳甲静态数据"]
        DB[("SQLite（WAL）<br/>AES-256-GCM 加密的 AI Key")]
    end

    subgraph AI["AI 解卦"]
        A1["多服务商 SSE 流式输出"]
        A2["验卦反馈"]
        A3["策略优化（可审阅、可回滚）"]
    end

    W & D & M --> S1 --> S2 --> S3 --> Core
    C --> Core
    E1 & E2 & E3 <--> DB
    DB --> A1 --> A2 --> A3 --> DB
```

主程序是纯 ESM，运行时不依赖外部 npm 包；启动需要 Node 24 提供的 `node:sqlite`、`node:crypto` 等内置模块。开发和桌面打包仍会用到测试、Tauri 等开发依赖。

### 规则与数据来源

- [典籍与算法规范](../research/classical-books-and-rules.md)：周易古筮、京房纳甲六爻、梅花易数、历法四部分的版本依据、公式与古例。
- [开源生态调研](../research/online-skills-and-projects.md)：同类术数项目、MCP Server 与 Agent Skill 的横向对比。

| 校验项 | 依据 | 自动化检查 |
| :--- | :--- | :--- |
| 经文与卦象 | 《十三经注疏·周易正义》、朱熹《周易本义》、黄寿祺/张善文《周易译注》 | 64 卦 384 爻编码、卦序、纳甲、世应、错综关系 |
| 节气与历法 | 《钦定协纪辨方书》、许剑伟《寿星天文历》、Jean Meeus《Astronomical Algorithms》 | 立春换年、交节换月、1900–2100 农历、日干支、均时差 |
| 起卦概率 | 《周易·系辞上》、朱熹《筮仪》、《火珠林》 | 大衍 `6:1/16, 7:5/16, 8:7/16, 9:3/16`；三钱 `1:3:3:1` |
| 古例回归 | 《增删卜易》《卜筮正宗》《黄金策》 | 6 个古例：飞伏、进退神、真空假空、暗动、三合局、回头生克 |
| 持续集成 | `node:test`、`cargo test`、便携 Skill 自检 | `npm test`、`npm run selfcheck` |

---

<a id="quick-start"></a>


## 快速开始


### 1. 本地 Web 服务

```bash
cd yijing-divination
npm start                 # http://127.0.0.1:3864，数据库 data/yijing.db
npm run desktop           # 轻量桌面启动器，不需要 Rust
npm run build:offline     # 纯静态离线版，输出到 dist/web-offline/
```

`npm start` 默认使用仓库根目录下的 `data/yijing.db`。可以用 `YIJING_DB_PATH` 或 `--db` 指定其他 SQLite 文件；如果设置了相对路径，它相对于当前工作目录解析。

Windows PowerShell 如果运行 `npm start` 时出现 `StandardOutputEncoding is only supported when standard output is redirected`，使用 `npm.cmd` 绕过 PowerShell 的 `npm.ps1` 包装器：

```powershell
npm.cmd start
```

服务器会在当前终端前台运行，日志显示在该终端，按 `Ctrl+C` 停止。不要用 `Start-Process` 或 `start` 命令启动。

常用参数：

```bash
npm start -- --host 0.0.0.0 --port 3864 --db ./data/yijing.db
npm start -- --mode cloud-server     # 多用户模式；需先设置 YIJING_ADMIN_PASSWORD（至少 12 位）
```

### 2. Docker Compose

Compose 使用 Alpine + Node 24 镜像，进程以 uid 1001 运行，数据只写 `/data` 卷。

从仓库源码构建：

```bash
cp .env.example .env
# 在 .env 里填 YIJING_ADMIN_PASSWORD（至少 12 位）

docker build -t stardustll/yijing-divination:latest .
docker compose up -d
curl -fsS http://127.0.0.1:3864/api/health
curl -fsS http://127.0.0.1:3864/api/ready

# 需要局域网访问：把 .env 的 HOST 改成 0.0.0.0
docker compose up -d --force-recreate
```

只部署已发布镜像时，新建一个 `compose.yaml`，不用克隆仓库：

```yaml
services:
  yijing-divination:
    image: stardustll/yijing-divination:latest
    container_name: yijing-divination
    user: "1001:1001"
    ports:
      - "127.0.0.1:3864:3864"
    environment:
      YIJING_ADMIN_PASSWORD: "替换成至少 12 位的密码"
      YIJING_TRUST_PROXY: "0"
    volumes:
      - yijing_data:/data

volumes:
  yijing_data:
```

```bash
docker compose pull
docker compose up -d
curl -fsS http://127.0.0.1:3864/api/ready
```

`YIJING_ADMIN_PASSWORD` 只在空库首次启动时用来创建管理员；`cloud-server` 模式每次启动都会要求它至少 12 位，但不会重置已有账号密码。本地/桌面模式不设置它时不会自动创建管理员。需要局域网直接访问时把端口改成 `"3864:3864"`，或在外层放反向代理。

容器以 uid 1001 写 `/data`。复用了 root 属主的旧卷或 bind mount 时，先修一次权限，否则会报 `unable to open database file`：

```bash
docker run --rm --user root --entrypoint chown -v yijing-divination_yijing_data:/data stardustll/yijing-divination:latest -R 1001:1001 /data
sudo chown -R 1001:1001 /path/to/host-data   # bind mount 时在宿主机执行
```

AI 主密钥不需要手填：首次启动会自动生成，用宿主密钥包装后写入数据库。宿主密钥默认与数据库放在同一目录，Docker 中是 `/data/.yijing-keyring.key`；也可以用 `YIJING_KEY_FILE` 指定位置。备份时要同时保留数据库和宿主密钥文件。

> [!TIP]
> HTTPS 反代参考 [deploy/nginx.conf.example](../deploy/nginx.conf.example)。里面已经给 `POST /api/ai/interpret` 配好 `proxy_buffering off`、`gzip off`、`X-Accel-Buffering: no`，否则 AI 的 SSE 流会被缓冲成一次性输出。

### 3. Tauri 2 桌面端

桌面端用系统 WebView（WebView2 / WKWebView / WebKitGTK）加载本地 sidecar，自带托盘、中文菜单和单实例锁。发布包会优先使用随包提供的 Node 运行时；开发环境找不到随包运行时时才回退到系统中的 Node。桌面数据默认放在系统应用数据目录：Windows 为 `%LOCALAPPDATA%\YijingDivination\yijing.db`，macOS 为 `~/Library/Application Support/YijingDivination/yijing.db`，Linux 为 `$XDG_DATA_HOME/yijing-divination/yijing.db`（未设置时通常是 `~/.local/share/yijing-divination/yijing.db`）。可用 `YIJING_DB_PATH` 或启动参数 `--db` 覆盖。

需要 Node 24 和 Rust stable。Ubuntu / Debian 先装系统依赖：

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

```bash
npm run desktop:tauri:install    # 安装 Tauri CLI（依赖隔离在 packaging/tauri/）
npm run desktop:tauri            # 开发模式
npm run build:tauri              # 打包：Windows .exe/.msi、macOS .dmg、Linux .AppImage/.deb
```

### 4. CLI

```bash
# 内置自检：节气边界、大衍/三钱概率、梅花乾坤互变、周易七法、6 个古例
npm run selfcheck
# 全 64 卦不变量等断言在 npm test 里（tests/liuyao-cases.test.mjs）

# 六爻：摇钱或手动录爻
node src/cli.mjs --mode liuyao --method coins --category career -q "本月岗位应聘走势"
node src/cli.mjs --mode liuyao --method manual --lines 7,8,9,7,6,8 --category wealth \
  --datetime "2026-05-12T15:30:00+08:00" --true-solar --longitude 104.07 -q "合作项目下季度能否盈利"

# 梅花与周易
node src/cli.mjs --mode meihua --method time -q "下午客户拜访是否顺利"
node src/cli.mjs --mode meihua --method numbers --numbers 18,27 -q "遗失证件在何方"
node src/cli.mjs --mode zhouyi --method dayan -q "未来一年是否适合转行创业" --format prompt

# 查经、落库、AI 直解、验卦、策略调整
node src/cli.mjs --lookup 水山蹇
node src/cli.mjs --mode liuyao --method coins --category career -q "晋升答辩走势" --save --ai
node src/cli.mjs --verify partial --chart-id YJ-20260512-A1B2C3 --score 4 --timing late \
  --tags "用神准确,应期偏晚" --actual "延后一周落实"
node src/cli.mjs --strategy-tune '{"liuyaoWeights":{"xunkongPenalty":1.6}}' --name "直断策略"
node src/cli.mjs --proposals --search "旬空" --format json
node src/cli.mjs --proposal-rollback 1

# 运维
node src/cli.mjs --create-admin ops_admin "StrongPass#2026" --display-name "运维管理员"
node src/cli.mjs --promote-admin alice
node src/cli.mjs --create-invite 3 --prefix VIP --format json
node src/cli.mjs --list-pending-users --format json
node src/cli.mjs --audit-logs 30 --action auth --format json
node src/cli.mjs --backup ./backup-snapshot.json
```

本地/桌面未设置 `YIJING_ADMIN_PASSWORD` 时不会自动创建管理员；需要管理后台时用 `node src/cli.mjs --create-admin <用户名> <密码>` 建号。

完整参数见 `node src/cli.mjs --help`。

<a id="agent-skill"></a>
### 5. Agent Skill

把便携版 Skill 安装到本机已检测到的 AI 工具，安装后会脱离仓库跑一次自检：

```bash
npm run detect-harnesses
npm run install-skill

node src/cli.mjs --install-skill claude-code,codex,antigravity-agents
node src/cli.mjs --install-skill --custom-dir /path/to/custom/skills
node src/cli.mjs --uninstall-skill claude-code
```

| Harness ID | 工具 | 安装路径 |
| :--- | :--- | :--- |
| `antigravity-agents` | Antigravity / 通用 Agent Skills | `~/.agents/skills/yijing-divination` |
| `antigravity-gemini` | Antigravity Gemini | `~/.gemini/antigravity/skills/yijing-divination` |
| `claude-code` | Claude Code | `~/.claude/skills/yijing-divination` |
| `codex` | OpenAI Codex | `~/.codex/skills/yijing-divination` |
| `cursor` | Cursor | `~/.cursor/skills/yijing-divination` |
| `openclaw` | OpenClaw | `~/.openclaw/skills/yijing-divination` |
| `windsurf` | Windsurf / Codeium | `~/.codeium/windsurf/skills/yijing-divination` |
| `cline` | Cline / Roo Code | `~/.cline/skills/yijing-divination` |
| `project-agents` | 当前项目 | `<cwd>/.agents/skills/yijing-divination` |

检测只做 `fs.existsSync`，不读任何工具的配置或密钥。`cloud-server` 模式下本机安装入口直接关闭。桌面端和本地应用可以在「策略演进 → Skill 安装」里图形化操作。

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
| `YIJING_CLOUD_URL` | 空 | 预置的云端同步地址 |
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

- **个人数据备份**：设置页按范围导出卦录、验卦、AI 解卦、策略版本和 AI 配置。默认导出加密备份，也可以明确选择明文 JSON；只有同时勾选 AI 配置时才会把明文 API Key 放进备份。登录账号后走 `/api/account/export`，桌面或本地运行版未登录时走仅限回环同源的 `/api/account/local-export`。导入会按更新时间合并数据，不是覆盖整个 SQLite 文件。
- **管理员全站备份**：`GET /api/admin/backup` 和 `node src/cli.mjs --backup` 导出用户、邀请、卦录、验卦、解卦、策略、全局 AI 配置和最近审计日志；不包含密码哈希、会话令牌或用户私有 AI 配置，也不能单独恢复密钥环。

如果要做完整的实例迁移或灾备，先停服务，再同时复制 SQLite 数据库和宿主密钥文件；只复制 JSON 备份或只复制数据库，都不足以恢复已加密的 AI Key。

### HTTP API

协议版本 `protocolVersion: 2`。所有接口都返回 `X-Request-Id`，管理接口要求 `role === 'admin'`。

<details>
<summary><strong>展开查看端点表</strong></summary>

<br />

| 分类 | 接口 |
| :--- | :--- |
| 探针 | `GET /api/health`、`GET /api/ready` |
| 元数据 | `GET /api/meta`、`GET /data/:file.json`、`GET /api/hexagram/:number` |
| 排盘与导出 | `POST /api/cast-step`、`POST /api/divine`、`POST /api/export-html` |
| 卦录与验卦 | `GET /api/readings`、`GET\|DELETE /api/readings/:chartId`、`POST /api/readings/import`、`PUT /api/readings/:chartId/verify`、`GET /api/analytics` |
| AI | `GET /api/ai/presets`、`GET\|POST /api/ai/configs`、`POST /api/ai/configs/:id/activate`、`DELETE /api/ai/configs/:id`、`POST /api/ai/models`、`POST /api/ai/test`、`POST /api/ai/interpret` |
| 策略 | `GET\|PUT /api/strategy/current`、`POST /api/strategy/manual`、`GET /api/strategy/versions`、`POST /api/strategy/versions/:id/activate`、`GET /api/strategy/optimizations`、`POST /api/strategy/optimize`、`POST /api/strategy/optimizations/:id/(apply\|reject\|rollback)` |
| 账号 | `GET /api/auth/policy`、`POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`、`PUT /api/auth/profile`、`GET /api/auth/sessions`、`POST /api/auth/sessions/revoke-others`、`DELETE /api/auth/sessions/:id`、`GET\|POST /api/account/invites`、`DELETE /api/account/invites/:id`、`GET /api/account/export`、`POST /api/account/import`、`POST /api/account/clear-data`、`DELETE /api/account` |
| 同步 | `POST /api/sync/merge`、`GET /api/sync/snapshot`、`GET /api/sync/status`、`POST /api/sync/connect`、`POST /api/sync/preview`、`POST /api/sync/run`、`POST /api/sync/disconnect` |
| Skill | `GET /api/skill/harnesses`、`POST /api/skill/install`、`POST\|DELETE /api/skill/uninstall` |
| 管理员 | `GET /api/admin/overview`、`GET\|PUT /api/admin/settings`、`GET /api/admin/reviews`、`GET\|POST /api/admin/users`、`POST /api/admin/users/batch-action`、`POST /api/admin/users/:id/(approve\|reject)`、`GET\|DELETE /api/admin/users/:id/data`、`DELETE /api/admin/users/:id/sessions`、`GET /api/admin/users/:id/export`、`PUT\|DELETE /api/admin/users/:id`、`GET\|POST /api/admin/invites`、`PUT\|DELETE /api/admin/invites/:id`、`GET /api/admin/readings`、`POST /api/admin/readings/(batch-delete\|export)`、`GET\|DELETE /api/admin/readings/:chartId`、`PUT /api/admin/readings/:chartId/verify`、`GET /api/admin/strategy/optimizations`、`POST /api/admin/strategy/optimize`、`POST /api/admin/strategy/manual`、`POST /api/admin/strategy/optimizations/:id/(apply\|reject\|rollback)`、`GET /api/admin/audit-logs`、`GET /api/admin/backup` |

</details>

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
6. **审计**：定期看 `audit_logs`，关注高频 `auth.login_failed`；用 `GET /api/admin/backup` 或 `node src/cli.mjs --backup` 归档快照。

### Docker Hub 自动发布

Docker 镜像不会在创建 Release 草稿时推送。只有把 GitHub Release 手动标记为 **published** 后，`docker-publish.yml` 才会启动，构建并推送 `linux/amd64` 和 `linux/arm64` 两个平台的镜像。这里的镜像构建使用发布 tag 对应的源码，并再次校验 tag 与 `package.json` 版本一致。

1. 在 Docker Hub 建仓库 `stardustll/yijing-divination`。Public 仓库可匿名拉取；Private 仓库需要服务器使用只读令牌登录。
2. 在仓库 **Settings → Secrets and variables → Actions** 添加 Secret `DOCKERHUB_TOKEN`：Docker Hub 账号 `stardustll` 的 Access Token，权限至少需要推送镜像。
3. 按 [发布规则](release-policy.md) 推送版本 tag 或手动运行 Release 工作流。Release 工作流会先创建草稿；完成[发布验收](acceptance.md)后手动发布该草稿，Docker 工作流才会推送：
   - 稳定版：`stardustll/yijing-divination:<版本号>` 和 `:latest`；
   - 预发行版：只推 `:<版本号>`，不更新 `:latest`。
4. 发布前确认 `package.json` 版本与 Release tag 一致。Docker 工作流会再次校验 `v<版本号>` 与 `package.json`，不一致时直接失败。

服务器直接用上面的单文件 Compose 拉取：

```yaml
image: stardustll/yijing-divination:latest
```

```bash
docker compose pull
docker compose up -d
```

推送镜像不会自动更新正在运行的服务器，升级时保留数据卷。使用 `YIJING_MASTER_KEY` 恢复旧库时，确认密钥环记录已写入并完成验证后，再从长期运行配置中移除这个变量；不要在未知原密钥的情况下覆盖已有密钥环。

---

<a id="downloads"></a>
## 发行包

三个工作流共同完成验证、构建和发布：

- [ci.yml](../.github/workflows/ci.yml)：PR 时 Linux 跑全量测试、Windows/macOS 跑平台子集；推送到 `main` / `master` 时三平台跑全量。另外执行 `selfcheck`、便携 Skill 校验、`web-offline` 构建、Tauri Rust 测试、Android debug 构建，以及相关文件改动时的 Compose 持久化冒烟检查。
- [release.yml](../.github/workflows/release.yml)：推送与 `package.json` 版本一致的 `v*.*.*` tag，或在 Actions 中选择已有 tag 手动触发。流程会校验 tag、事件提交和远端 tag 指向同一提交，按仓库内置的 SHA-256 校验值下载便携 Node 24，构建各平台安装包和 Android APK，打包便携 Skill，生成 `SHA256SUMS.txt`，最后创建 GitHub Release 草稿。草稿的 Release notes 包含固定的产物与校验说明，并追加 GitHub 根据标签生成的提交/PR 摘要；`CHANGELOG.md` 不会自动合并进去。按[发布验收](acceptance.md)核对后，需要人工把草稿发布为正式 Release。
- [docker-publish.yml](../.github/workflows/docker-publish.yml)：只监听 `release.published` 事件。正式 Release 发布后，校验 tag 与 `package.json` 版本一致，构建并推送 amd64 + arm64 镜像；稳定版同时更新 `latest`，预发行版不更新 `latest`。

| 平台 | 产物 |
| :--- | :--- |
| Windows x64 | `yijing-divination-v<ver>-win-x64-setup.exe`（NSIS）、`.msi` |
| macOS Apple Silicon | `yijing-divination-v<ver>-macos-arm64.dmg` |
| macOS Intel | `yijing-divination-v<ver>-macos-x64.dmg` |
| Linux x64 | `yijing-divination-v<ver>-linux-x64.AppImage`、`.deb` |
| Android | `yijing-divination-v<ver>-android.apk`（minSdk 24 / targetSdk 35） |
| Agent Skill | `yijing-divination-skill-v<ver>.zip` |
| 校验 | `SHA256SUMS.txt` |

```bash
# 校验产物
sha256sum -c SHA256SUMS.txt --ignore-missing                 # Linux / macOS
Get-FileHash .\yijing-divination-v1.0.0-win-x64-setup.exe    # Windows PowerShell
```

---

## 项目结构

```text
yijing-divination/
├── Dockerfile / docker-compose.yml / .env.example   # 容器镜像、编排、配置模板
├── deploy/nginx.conf.example                        # HTTPS 与 SSE 反代配置
├── .github/workflows/                               # CI 与发布
├── docs/
│   ├── assets/                                      # 横幅、功能卡片与截图
│   ├── acceptance.md                                # 发布验收
│   ├── release-policy.md                            # 标签与签名规则
│   └── usage.md                                     # 本文
├── research/                                        # 典籍考据与生态调研
├── src/
│   ├── core/                                        # 历法、起卦、六爻、梅花、周易
│   ├── data/                                        # 经传、纳甲、干支静态数据
│   ├── db/                                          # SQLite 数据层
│   ├── auth/                                        # scrypt 密码哈希与会话
│   ├── server/                                      # 密钥加密、限流、路由
│   ├── sync/                                        # 增量同步
│   ├── ai/                                          # 模型调用、解卦、策略优化
│   ├── installer/                                   # 本机 Skill 安装
│   └── cli.mjs / server.mjs                         # 入口
├── web/                                             # 前端工作台与 PWA
├── packaging/
│   ├── tauri/                                       # Tauri 2 桌面壳
│   ├── desktop/launcher.mjs                         # 轻量桌面启动器
│   ├── android/                                     # Android 工程
│   └── scripts/build-release.mjs                    # 打包脚本
├── skill/                                           # Agent Skill 源码
└── tests/                                           # node:test 测试
```

## 测试

```bash
npm test                                                               # 全部单元与集成测试
npm run selfcheck                                                      # 历法、概率与古例自检
cargo test --manifest-path packaging/tauri/src-tauri/Cargo.toml        # Tauri Rust 测试
```
