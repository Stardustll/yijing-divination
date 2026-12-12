# 使用与部署

[返回项目首页](../README.md) · [运行方式](#quick-start) · [配置](#env) · [部署](#enterprise) · [发行包](#downloads)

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

主程序是纯 ESM，没有外部 npm 依赖：跑起来只需要 Node 24 内置的 `node:sqlite`、`node:crypto`、`node:test`。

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
<<<<<<< HEAD
## 运行方式
=======
## 快速开始
>>>>>>> 59860e1037339bbdf9302e72405e23d45b3da5c2

### 1. 本地 Web 服务

```bash
cd yijing-divination
npm start                 # http://127.0.0.1:3864，数据库 ./data/yijing.db
npm run desktop           # 轻量桌面启动器，不需要 Rust
npm run build:offline     # 纯静态离线版，输出到 dist/web-offline/
```

常用参数：

```bash
npm start -- --host 0.0.0.0 --port 3864 --db ./data/yijing.db
npm start -- --mode cloud-server     # 多用户模式；需先设置 YIJING_ADMIN_PASSWORD（至少 12 位）
```

<<<<<<< HEAD
### 2. Docker Compose

Compose 使用 Alpine + Node 24 镜像，进程以非 root 用户运行，根文件系统只读，只挂载 `/data` 数据卷。
=======
### 方式 3：Docker Compose 部署
>>>>>>> 59860e1037339bbdf9302e72405e23d45b3da5c2

```bash
cp .env.example .env
# 在 .env 里填 YIJING_ADMIN_PASSWORD（至少 12 位）

docker compose up -d --build
curl -fsS http://127.0.0.1:3864/api/health
curl -fsS http://127.0.0.1:3864/api/ready

# 需要局域网访问：把 .env 的 HOST 改成 0.0.0.0，再重建
docker compose up -d --force-recreate
```

AI 主密钥不需要手填：首次启动自动生成，用宿主密钥包装后存入数据库，宿主密钥在 `/data/.yijing-keyring.key`。

> [!TIP]
<<<<<<< HEAD
> HTTPS 反代参考 [deploy/nginx.conf.example](../deploy/nginx.conf.example)。里面已经给 `POST /api/ai/interpret` 配好 `proxy_buffering off`、`gzip off`、`X-Accel-Buffering: no`，否则 AI 的 SSE 流会被缓冲成一次性输出。

### 3. Tauri 2 桌面端

桌面端用系统 WebView（WebView2 / WKWebView / WebKitGTK）加一个内置的 Node 24 sidecar，自带托盘、中文菜单、单实例锁。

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
=======
> 生产环境接入 HTTPS 时，请直接参考 [deploy/nginx.conf.example](../deploy/nginx.conf.example)。

### 方式 4：终端 CLI 排盘

可通过 `npm run cli -- ...` 或直接运行 `node src/cli.mjs` 调用全部排盘、查经、入库直解、验卦演进与企业运维能力：

```bash
cd yijing-divination

# 内置 15 项权威自检（节气边界、大衍/三钱概率、64 卦不变量与 6 大古例）
npm run selfcheck

# 1. 京房纳甲六爻 · 三钱摇卦 / 手动录爻 + 真太阳时
node src/cli.mjs --mode liuyao --method coins --category career -q "本月核心岗位应聘走势" --format text
node src/cli.mjs --mode liuyao --method manual --lines 7,8,9,7,6,8 --category wealth \
  --datetime "2026-05-12T15:30:00+08:00" --true-solar --longitude 104.07 -q "合作项目下季度能否盈利" --format json

# 2. 梅花易数（时间 / 报数 / 汉字）与 周易古筮（大衍十八变）
>>>>>>> 59860e1037339bbdf9302e72405e23d45b3da5c2
node src/cli.mjs --mode meihua --method time -q "下午客户拜访是否顺利"
node src/cli.mjs --mode meihua --method numbers --numbers 18,27 -q "遗失证件在何方"
node src/cli.mjs --mode zhouyi --method dayan -q "未来一年是否适合转行创业" --format prompt

<<<<<<< HEAD
# 查经、落库、AI 直解、验卦、策略调整
node src/cli.mjs --lookup 水山蹇
node src/cli.mjs --mode liuyao --method coins --category career -q "晋升答辩走势" --save --ai
node src/cli.mjs --verify partial --chart-id YJ-20260512-A1B2C3 --score 4 --timing late \
  --tags "用神准确,应期偏晚" --actual "延后一周落实"
node src/cli.mjs --strategy-tune '{"liuyaoWeights":{"xunkongPenalty":1.6}}' --name "直断策略"
node src/cli.mjs --proposals --search "旬空" --format json
node src/cli.mjs --proposal-rollback 1

# 运维
=======
# 3. 经文查询、导出宣纸卷宗离线 HTML、SQLite 持久化 + AI 直解 + 验卦策略演进
node src/cli.mjs --lookup 水山蹇
node src/cli.mjs --mode liuyao --method coins --category career -q "晋升答辩走势" --save --ai
node src/cli.mjs --verify partial --chart-id YJ-20260512-A1B2C3 --score 4 --timing late --tags "用神准确,应期偏晚" --actual "延后一周落实"
node src/cli.mjs --optimize --focus "校准近期应期偏晚与空破反馈"
node src/cli.mjs --strategy-tune '{"liuyaoWeights":{"xunkongPenalty":1.6},"aiReadingStyle":{"directness":"decisive"}}' --name "直断策略" --summary "手动强化旬空"
node src/cli.mjs --proposals --search "旬空" --source manual --format json
node src/cli.mjs --proposal-rollback 1

# 4. 企业运维：创建/提权管理员、签发邀请码、查看待审核队列、安全审计日志与导出脱敏备份
>>>>>>> 59860e1037339bbdf9302e72405e23d45b3da5c2
node src/cli.mjs --create-admin ops_admin "StrongPass#2026" --display-name "运维管理员"
node src/cli.mjs --promote-admin alice
node src/cli.mjs --create-invite 3 --prefix VIP --format json
node src/cli.mjs --list-pending-users --format json
node src/cli.mjs --audit-logs 30 --action auth --format json
node src/cli.mjs --backup ./backup-snapshot.json
```

<<<<<<< HEAD
本地/桌面未设置 `YIJING_ADMIN_PASSWORD` 时不会自动创建管理员；需要管理后台时用 `node src/cli.mjs --create-admin <用户名> <密码>` 建号。

完整参数见 `node src/cli.mjs --help`。

<a id="agent-skill"></a>
### 5. Agent Skill

把便携版 Skill 安装到本机已检测到的 AI 工具，安装后会脱离仓库跑一次自检：

```bash
npm run detect-harnesses
npm run install-skill

=======
---

<a id="agent-skill"></a>
### 方式 5：一键安装 AI Agent Skill 到本机常用 Harness

无需配置 Python 或 MCP 依赖，一键即可将自包含便携 Skill 安装至本机已检测到的全部主流 AI 编程/对话工具，并在安装后自动运行脱离原仓库的 `--selfcheck` 验证：

```bash
cd yijing-divination

# 1. 扫描本机已安装的常用 AI Harness 工具与 Skill 状态
npm run detect-harnesses

# 2. 一键打包并安装到全部已检测工具（自动脱离仓库运行 15/15 --selfcheck）
npm run install-skill

# 3. 精准安装到指定工具 / 自定义目录 / 安全卸载
>>>>>>> 59860e1037339bbdf9302e72405e23d45b3da5c2
node src/cli.mjs --install-skill claude-code,codex,antigravity-agents
node src/cli.mjs --install-skill --custom-dir /path/to/custom/skills
node src/cli.mjs --uninstall-skill claude-code
```

<<<<<<< HEAD
| Harness ID | 工具 | 安装路径 |
=======
> 桌面客户端及本地应用模式可进入 **「策略演进 → Skill 安装」** 图形界面一键扫描、安装、更新与卸载。Android、普通 Web 和离线网页不显示该入口。

| Harness ID | 工具名称 | 默认探测与安装路径 |
>>>>>>> 59860e1037339bbdf9302e72405e23d45b3da5c2
| :--- | :--- | :--- |
| `antigravity-agents` | Antigravity / 通用 Agent Skills | `~/.agents/skills/yijing-divination` |
| `antigravity-gemini` | Antigravity Gemini | `~/.gemini/antigravity/skills/yijing-divination` |
| `claude-code` | Claude Code | `~/.claude/skills/yijing-divination` |
| `codex` | OpenAI Codex | `~/.codex/skills/yijing-divination` |
| `cursor` | Cursor | `~/.cursor/skills/yijing-divination` |
| `openclaw` | OpenClaw | `~/.openclaw/skills/yijing-divination` |
| `windsurf` | Windsurf / Codeium | `~/.codeium/windsurf/skills/yijing-divination` |
| `cline` | Cline / Roo Code | `~/.cline/skills/yijing-divination` |
<<<<<<< HEAD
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
| `YIJING_MASTER_KEY` | 可选 | 外部主密钥，仅用于迁移/恢复；留空则首次启动自动生成 |
| `YIJING_ADMIN_PASSWORD` | 必填 | 初始管理员密码，至少 12 位；cloud-server 每次启动都会校验，初始化后不要删。本地/桌面不设则不会自动建管理员 |

镜像固定 `cloud-server` 模式，数据库路径 `/data/yijing.db`。同源部署不需要配 CORS。以下变量都有默认值，一般不用动，需要时在 Compose 的 `environment` 里显式添加：

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `YIJING_SERVER_MODE` | `web-server` | 运行模式：`web-server` / `cloud-server` / `desktop` / `local-app` |
| `YIJING_DB_PATH` | `data/yijing.db` | SQLite 路径，镜像内为 `/data/yijing.db` |
| `YIJING_KEY_FILE` | 数据库同目录 | 宿主密钥路径，镜像内为 `/data/.yijing-keyring.key` |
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

自动生成的主密钥用 AES-256-GCM 加密后写入 `system_settings`，解开它需要数据库同目录的宿主密钥：

- Docker、本地 Web 与桌面新库首次启动都会生成宿主密钥；备份时必须同时保留数据库和 `.yijing-keyring.key`；
- 两者不一致时服务拒绝启动，不会静默换钥；
- 迁移时可以用 `YIJING_MASTER_KEY` 显式覆盖，启动一次后会写回密钥环。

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

<a id="enterprise"></a>
## 部署

### 生产检查清单

1. **管理员密码**：`YIJING_ADMIN_PASSWORD` 至少 12 位，且不要和别的服务复用。
2. **备份密钥环**：数据库和 `.yijing-keyring.key` 一起备份；只备份数据库的话，加密的 AI Key 恢复不了。
3. **HTTPS**：用 [deploy/nginx.conf.example](../deploy/nginx.conf.example) 或 Caddy / Traefik 终结 TLS，应用只监听 `127.0.0.1`，并设 `YIJING_TRUST_PROXY=1`。
4. **CORS**：需要跨域时把 `YIJING_CORS_ORIGINS` 收紧到实际域名。
5. **最小权限**：直接用仓库里的 Dockerfile 和 Compose，不要改成 root 运行或放开根文件系统写权限。
6. **审计**：定期看 `audit_logs`，关注高频 `auth.login_failed`；用 `GET /api/admin/backup` 或 `node src/cli.mjs --backup` 归档快照。

### Docker Hub 自动发布

GitHub Release 正式发布后，`docker-publish.yml` 会自动构建 amd64 + arm64 镜像并推送。

1. 在 Docker Hub 建仓库 `yijing-divination`。Public 可匿名拉取；Private 需要服务器用只读令牌登录。
2. 仓库 **Settings → Secrets and variables → Actions**：
   - Variable `DOCKERHUB_USERNAME`：用户名或组织名，小写。
   - Secret `DOCKERHUB_TOKEN`：Access Token，权限 Read & Write。
3. 按 [release.yml](../.github/workflows/release.yml) 打 tag 并等 CI 完成。发布正式 Release 后自动推送：
   - 稳定版：`:版本号` 和 `:latest`；
   - 预发行版：只推版本号，不动 `latest`。

服务器上把 Compose 的 `image` 换成自己的地址再拉取：

```yaml
image: 你的DockerHub用户名/yijing-divination:1.0.0
```

```bash
docker compose pull yijing-divination
docker compose up -d --no-build
```

推送镜像不会自动更新正在运行的服务器，升级时保留数据卷。原本设置过 `YIJING_MASTER_KEY` 的部署，保留启动一次后系统会把它写进密钥环，之后可以删掉这个变量。
=======
| `project-agents` | 当前项目 `.agents/skills` | `<cwd>/.agents/skills/yijing-divination` |

> [!NOTE]
> **隐私与安全边界**：本机 Harness 探测仅通过 `fs.existsSync` 检查上述公开标准目录是否存在，**绝不读取任何第三方配置文件、密钥或无关个人目录内容**；云端多用户模式（`YIJING_SERVER_MODE=cloud-server`）下自动关闭本机安装入口。

---

### 3. 环境变量与 API 完整参考

<details>
<summary><strong>展开查看完整环境变量配置表（对应 <a href="../.env.example"><code>.env.example</code></a>）</strong></summary>

<br />

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | 服务端监听地址（容器内监听 `0.0.0.0`，宿主机反代建议 `127.0.0.1`） |
| `PORT` | `3864` | HTTP / SSE 服务监听端口 |
| `YIJING_PUBLISH_HOST` | `127.0.0.1` | Docker Compose 宿主机端口绑定地址（默认仅绑定回环供 Nginx 反代） |
| `YIJING_SERVER_MODE` | `web-server` | 运行模式：`web-server`（本地默认）、`cloud-server`（生产多用户，强制鉴权并关闭本机 Skill 安装）、`desktop`、`local-app` |
| `YIJING_DB_PATH` | `./data/yijing.db` | SQLite 数据库文件路径（容器默认 `/data/yijing.db`，支持 `:memory:` 内存库） |
| `YIJING_CLOUD_URL` | *(留空)* | 可选预置远程云端同步服务器基址（供桌面/离线发行构建注入） |
| `YIJING_TRUST_PROXY` | `0` | 位于 Nginx/Caddy/Traefik 反向代理后设为 `1`，仅当请求只能来自可信代理且代理覆盖转发头时启用 |
| `YIJING_CORS_ORIGINS` | *(回环、Tauri 与 Android)* | 逗号分隔的额外跨域白名单（如 `https://yijing.example.com,https://admin.example.com`） |
| `YIJING_MASTER_KEY` | *(留空)* | **云端必填**：以 `scrypt` 派生密钥并采用 `AES-256-GCM` 静态加密库内 AI API Key |
| `YIJING_ADMIN_USERNAME` | `admin` | 空库首次引导时创建的默认管理员用户名 |
| `YIJING_ADMIN_PASSWORD` | 云端必填 | 云端服务启动时要求至少 12 位，仅用于首次建管理员；不重置已有账号。 |
| `YIJING_ADMIN_NAME` | `系统管理员` | 默认初始管理员展示昵称 |
| `YIJING_DISABLE_RATE_LIMIT` | `0` | 设为 `1` 关闭滑动窗口限流（仅建议用于隔离压测或自动化测试） |
| `YIJING_RATE_LIMIT_WINDOW_MS` | `60000` | 滑动窗口限流时长（毫秒，默认 1 分钟） |
| `YIJING_RATE_LIMIT_AUTH_MAX` | `30` | 单 IP 每窗口 `POST /api/auth/login` 与 `/register` 最大尝试次数 |
| `YIJING_RATE_LIMIT_API_MAX` | `300` | 单 IP 每窗口常规 `/api/*` 最大请求数（`/api/health` 与 `/api/ready` 豁免） |
| `YIJING_AI_PROVIDER` / `BASE_URL` / `API_KEY` / `MODEL` | *(留空)* | 可选服务端兜底 AI 配置（仅当用户账号库内无激活 AI 配置时生效） |
| `YIJING_AI_CONTEXT_WINDOW` / `YIJING_AI_REASONING_EFFORT` | `1048576` / `auto` | 可选服务端兜底 AI 上下文窗口与思考深度默认值（遵循现代模型规范，不设人为输出截断） |

</details>

<details>
<summary><strong>展开查看核心 REST / SSE HTTP API 端点速查表（<code>protocolVersion: 2</code>）</strong></summary>

<br />

| 分类 | 方法与路径 | 用途说明 |
| :--- | :--- | :--- |
| **探针与元数据** | `GET /api/health` · `GET /api/ready` | 生产健康状态、加密库指标、版本号、就绪探针 |
| **元数据与离线库** | `GET /api/meta` · `GET /data/:file.json` · `GET /api/hexagram/:number` | 运行态能力协商、四大静态古籍 JSON 与 64 卦经传/纳甲详查 |
| **排盘与导出** | `POST /api/cast-step` · `POST /api/divine` · `POST /api/export-html` | CSPRNG 单爻起卦、三派同源排盘落库、宣纸卷宗离线 HTML 导出 |
| **卦簿与验卦** | `GET /api/readings` · `GET\|DELETE /api/readings/:chartId` · `POST /api/readings/import` · `PUT /api/readings/:chartId/verify` · `GET /api/analytics` | 多维检索、旧数据导入、结构化验卦反馈与准确率分析 |
| **AI 直解** | `GET /api/ai/presets` · `GET\|POST /api/ai/configs` · `POST /api/ai/configs/:id/activate` · `DELETE /api/ai/configs/:id` · `POST /api/ai/models` · `POST /api/ai/test` · `POST /api/ai/interpret` | 现代预设（上下文窗口/思考深度，无最大输出截断）、多租户隔离配置（掩码/静态加密）、在线拉取模型、连通测试与 SSE 流式直解追问 |
| **个人策略演进** | `GET\|PUT /api/strategy/current` · `POST /api/strategy/manual` · `GET /api/strategy/versions` · `POST /api/strategy/versions/:id/activate` · `GET /api/strategy/optimizations` · `POST /api/strategy/optimize` · `POST /api/strategy/optimizations/:id/(apply\|reject\|rollback)` | 免验卦有界手动微调、历史版本一键回滚、多维检索提案、审阅采纳/驳回与一键撤回 |
| **账号、邀请与数据管理** | `GET /api/auth/policy` · `POST /api/auth/register` · `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me` · `PUT /api/auth/profile` · `GET /api/auth/sessions` · `POST /api/auth/sessions/revoke-others` · `DELETE /api/auth/sessions/:id` · `GET\|POST\|DELETE /api/account/invites` · `GET /api/account/export` · `POST /api/account/import` · `POST /api/account/clear-data` · `DELETE /api/account` | 5 档策略与邀请码预检、待审核流、改密踢他端与多设备会话管理、个人配额邀请、个人全量导出/导入合并、密码确认清数据与自注销 |
| **无感多端云同步** | `POST /api/sync/merge` · `GET /api/sync/status` · `POST /api/sync/connect` · `POST /api/sync/run` · `POST /api/sync/disconnect` | `protocolVersion: 2` 无感 B/S 自动同步与跨端幂等增量合并（Last-Write-Wins + 软删除墓碑 + 远程待审核优雅回执） |
| **本机 Skill 安装** | `GET /api/skill/harnesses` · `POST /api/skill/install` · `POST\|DELETE /api/skill/uninstall` | 9 大本机 AI Harness 探测、一键安装（含 `--selfcheck`）与安全卸载（仅 `desktop` 和 `local-app` 模式开放） |
| **管理员治理（RBAC）** | `GET /api/admin/overview` · `GET\|PUT /api/admin/settings` · `GET /api/admin/reviews` · `GET\|POST /api/admin/users` · `POST /api/admin/users/batch-action` · `POST /api/admin/users/:id/(approve\|reject)` · `GET\|DELETE /api/admin/users/:id/data` · `DELETE /api/admin/users/:id/sessions` · `GET /api/admin/users/:id/export` · `PUT\|DELETE /api/admin/users/:id` · `GET\|POST\|PUT\|DELETE /api/admin/invites` · `GET /api/admin/readings` · `POST /api/admin/readings/(batch-delete\|export)` · `GET\|DELETE /api/admin/readings/:chartId` · `PUT /api/admin/readings/:chartId/verify` · `GET /api/admin/strategy/optimizations` · `POST /api/admin/strategy/optimize` · `POST /api/admin/strategy/manual` · `POST /api/admin/strategy/optimizations/:id/(apply\|reject\|rollback)` · `GET /api/admin/audit-logs` · `GET /api/admin/backup` | 全站 KPI 总览、5 档注册策略配置、用户审核与批量治理、单用户强踢/导出/清数据、邀请码全生命周期管理、跨用户数据稽核与筛选导出、选定样本与免验卦手动策略下发、多维检索与原子回退（含409冲突清单）、全套安全审计日志及脱敏备份 |

</details>
>>>>>>> 59860e1037339bbdf9302e72405e23d45b3da5c2

---

<a id="downloads"></a>
## 发行包

两个工作流：

- [ci.yml](../.github/workflows/ci.yml)：PR 时 Linux 跑全量测试、Windows/macOS 跑平台子集；main 和 release 三平台跑全量。另外执行 `selfcheck`、便携 Skill 校验、`web-offline` 构建、Tauri Rust 测试、Android debug 构建，以及相关文件改动时的 Compose 冒烟检查。
- [release.yml](../.github/workflows/release.yml)：推送与 `package.json` 版本一致的 `v*.*.*` tag，或手动选择已有 tag 触发。流程会按仓库内置的 SHA-256 校验值下载便携 Node 24，构建各平台安装包和 Android APK，打包便携 Skill，生成 `SHA256SUMS.txt`。产物先进入草稿，按[发布验收](acceptance.md)核对后再人工发布。标签和签名规则见[发布规则](release-policy.md)。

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
npm run selfcheck                                                      # 15 项历法、概率与古例自检
cargo test --manifest-path packaging/tauri/src-tauri/Cargo.toml        # Tauri Rust 测试
```
