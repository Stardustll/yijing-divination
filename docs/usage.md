# 易道卷宗 · 使用与部署手册

[返回项目首页](../README.md) · [运行方式](#quick-start) · [部署与安全](#enterprise) · [发行包](#downloads)

<a id="architecture"></a>
## 系统架构与典籍考据

### 全链路企业级系统架构

```mermaid
flowchart LR
    subgraph Clients["全端统一入口（同源体验）"]
        W["Web / PWA 离线工作台<br/>IndexedDB + SW"]
        D["Tauri 2 无边框桌面端<br/>Win / macOS / Linux"]
        M["Android APK<br/>Kotlin WebView"]
        C["CLI / AI Agent Skill<br/>9 大本机 Harness"]
    end

    subgraph Gateway["企业安全与治理网关（src/server.mjs）"]
        G1["安全响应头 &amp; X-Request-Id<br/>白名单 CORS · 413 体积上限"]
        G2["滑动窗口限流器<br/>429 + Retry-After"]
        G3["scrypt 鉴权 · 5 档注册与邀请审核<br/>多设备会话 · 6 域 RBAC 守卫 · 审计落库"]
        G4["探针 /api/health &amp; /api/ready<br/>数据导出 &amp; 脱敏全站备份"]
    end

    subgraph Core["零幻觉核心引擎与原生持久化"]
        E1["Meeus 天文历法底座<br/>24 节气 · 真太阳时 · 子时口径"]
        E2["三派正统独立计算核<br/>六爻 · 梅花 · 周易古筮"]
        E3["静态古籍真值库<br/>64 卦 384 爻 · 用神古诀"]
        DB[("Node 24 原生 SQLite<br/>WAL 模式 + AES-256-GCM 密钥库<br/>无感 B/S 实时自动同步协议 v2")]
    end

    subgraph AI["AI 推演与有界自优化闭环"]
        A1["多服务商 SSE 流式直解<br/>DeepSeek / OpenAI / Claude / Gemini / Ollama"]
        A2["用户验卦复盘 &amp; 管理员数据稽核<br/>准确度 · 应期偏差 · 反馈标签"]
        A3["有界策略优化器<br/>字段级 Diff · 审阅采纳 · 定向下发 · 回滚"]
    end

    W & D & M --> G1 --> G2 --> G3 --> Core
    C --> Core
    G3 --> G4
    E1 & E2 & E3 <--> DB
    DB --> A1 --> A2 --> A3 --> DB
```

### 典籍考据与程序化准确性背书

项目沉淀了两份可随时审计的底层调研与古籍考据文档：
- **开源生态深度调研**：[research/online-skills-and-projects.md](../research/online-skills-and-projects.md) —— 经 GitHub REST API 实时核验 **50 个术数仓库、MCP Server 与头部 Agent Skill**，系统剖析行业八大「伪算命」顽疾。
- **易学典籍考据与算法规范**：[research/classical-books-and-rules.md](../research/classical-books-and-rules.md) —— 考订周易古筮、京房纳甲六爻、梅花易数、历法天文四大谱系权威版本、完整数学公式与古例断言。

| 校验维度 | 权威典籍 / 算法依据 | 自动化验证基准 |
| :--- | :--- | :--- |
| **经文与卦象真值层** | 《十三经注疏·周易正义》、朱熹《周易本义》、黄寿祺/张善文《周易译注》 | `64 卦 384 爻 + 乾用九 / 坤用六` 编码、卦序、纳甲、世应、互错综全量不变量校验 |
| **天文节气与历法** | 《钦定协纪辨方书》、许剑伟《寿星天文历》、Jean Meeus《Astronomical Algorithms》 | 立春 315° 交节换年、十二节交节换月、1900–2100 农历对照、JDN 日干支与均时差 `EoT` |
| **起卦数学精确分布** | 《周易·系辞上》、朱熹《筮仪》、《火珠林》三钱古法 | CSPRNG 大衍收敛 `6: 6.25% (1/16) · 7: 31.25% (5/16) · 8: 43.75% (7/16) · 9: 18.75% (3/16)`（老阳:少阴:少阳:老阴 = **`3:7:5:1`**）；三钱收敛 `12.5% : 37.5% : 37.5% : 12.5%` |
| **经典古例回归测试** | 野鹤老人《增删卜易》、王洪绪《卜筮正宗》、《黄金策》 | **6 大真实历史古例**（飞伏神、化进退神、真空/假空、暗动 vs 日破、三合局、回头生克）端到端自动化断言 |
| **持续质量门禁** | Node 24 `node:test` + Rust `cargo test` + 脱离仓库便携 Skill 验证 | `npm test` **51/51 PASS**、Rust `cargo test` **6/6 PASS**、`npm run selfcheck` 与便携 Skill 双 **15/15 PASS** |

---

<a id="quick-start"></a>
## 快速开始（五种开箱即用方式）

### 方式 1：Web 在线服务（纯 Node.js >= 24，零 `npm install`）

主程序 **零外部 npm 依赖**，克隆仓库后无需安装任何第三方包即可直接运行：

```bash
cd yijing-divination

# 1. 启动标准本地 Web / API 服务（默认 http://127.0.0.1:3864，SQLite 存 ./data/yijing.db）
npm start

# 2. 轻量本地桌面启动器模式（零 Rust 依赖，自动写入 OS 标准数据目录并打开独立窗口）
npm run desktop

# 3. 构建纯浏览器静态离线版（输出至 dist/web-offline/，内置同源离线引擎与 IndexedDB）
npm run build:offline
```

### 方式 2：Tauri 2 原生无边框桌面客户端

桌面端采用 **Tauri 2（Rust）+ 内嵌本地 Node 24 SQLite Sidecar** 双层架构：复用系统原生 WebView2 / WKWebView / WebKitGTK 4.1，内置 FlClash 风格无边框窗口控制、原生中文菜单栏、系统托盘、单实例锁与 `stdin-EOF` 防僵尸退出机制。

> [!NOTE]
> 前置依赖：**Node.js >= 24** 与 **Rust stable**（[rustup.rs](https://rustup.rs/)）。Ubuntu / Debian 开发构建需安装系统 WebView 依赖：
> `sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf`

```bash
cd yijing-divination

# 首次安装独立隔离的 Tauri 2 CLI（位于 packaging/tauri/，主项目仍保持零依赖）
npm run desktop:tauri:install

# 启动 Tauri 2 原生无边框桌面开发模式
npm run desktop:tauri

# 编译当前平台原生安装包（Windows: .exe/.msi，macOS: .dmg，Linux: .AppImage/.deb）
npm run build:tauri
```

### 方式 3：Docker Compose 企业生产一键部署

内置轻量 Alpine Node 24 非 root 安全镜像（[Dockerfile](../Dockerfile)）、生产加固编排（[docker-compose.yml](../docker-compose.yml)：启用只读根文件系统 `read_only: true`、`cap_drop: ALL`、`no-new-privileges`、持久化 `/data` 卷与内置健康探针）、完整配置模板（[.env.example](../.env.example)）以及支持 SSE 无缓冲透传的反代配置（[deploy/nginx.conf.example](../deploy/nginx.conf.example)）：

```bash
cd yijing-divination

# 1. 复制环境变量模板，并务必生成强随机 YIJING_MASTER_KEY 与 YIJING_ADMIN_PASSWORD
cp .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

# 将两次独立生成的随机值分别写入 .env 的 YIJING_MASTER_KEY 和 YIJING_ADMIN_PASSWORD，替换示例口令后继续。

# 2. 一键构建并后台启动生产容器（默认绑定 127.0.0.1:3864 供反向代理接入）
docker compose up -d --build

# 3. 验证服务健康探针与就绪状态
curl -fsS http://127.0.0.1:3864/api/health
curl -fsS http://127.0.0.1:3864/api/ready
```

> [!TIP]
> 生产环境接入 HTTPS 时，请直接参考 [deploy/nginx.conf.example](../deploy/nginx.conf.example)（已为 `POST /api/ai/interpret` 显式配置 `proxy_buffering off`、`gzip off`、`X-Accel-Buffering: no` 与 `300s` 长超时，防止反向代理缓冲破坏 AI 逐字 SSE 流式输出，并将 `client_max_body_size 2m` 与服务端 2 MiB `413` 防护严格对齐）。

### Docker Hub 自动发布

可以让 GitHub Actions 在正式 GitHub Release 发布后自动构建并推送 Docker 镜像，无需在本机执行 `docker build` 或 `docker push`。

1. 在 [Docker Hub](https://hub.docker.com/) 创建仓库 `yijing-divination`。选择 Public 后，服务器可以匿名拉取；Private 仓库需要服务器使用只读访问令牌登录。
2. 在 GitHub 仓库 **Settings → Secrets and variables → Actions** 中配置：
   - **Repository variable** `DOCKERHUB_USERNAME`：Docker Hub 用户名或组织名，使用小写形式。
   - **Repository secret** `DOCKERHUB_TOKEN`：Docker Hub Access Token，权限选择 Read & Write。令牌只供 Action 登录 Docker Hub，不要提交到仓库或写入 Dockerfile。
3. 按现有 [Release 工作流](../.github/workflows/release.yml) 创建发行标签并等待 CI 完成。工作流会先创建 Draft Release；检查候选产物后发布正式 Release，随后 `docker-publish.yml` 自动构建并推送：
   - 稳定版：`<DOCKERHUB_USERNAME>/yijing-divination:<版本号>` 和 `:latest`。
   - 预发行版：只推送对应版本标签，不更新 `latest`。
   - 镜像包含 `linux/amd64` 与 `linux/arm64` 两种平台。

镜像推送成功后，在服务器把 Compose 的 `image` 改为自己的 Docker Hub 地址，再拉取运行：

```yaml
image: 你的DockerHub用户名/yijing-divination:1.0.0
```

```bash
docker compose pull yijing-divination
docker compose up -d --no-build
```

镜像构建只在 GitHub Release **正式发布**后触发，上传不会自动更新正在运行的服务器。服务器仍需在 `.env` 配置 `YIJING_MASTER_KEY` 与至少 12 位的 `YIJING_ADMIN_PASSWORD`；升级时保留原密钥和 Docker 数据卷。触发定义及固定版本的 Docker Actions 见 [docker-publish.yml](../.github/workflows/docker-publish.yml)。

### 方式 4：终端 CLI 排盘与企业运维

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
node src/cli.mjs --mode meihua --method time -q "下午客户拜访是否顺利"
node src/cli.mjs --mode meihua --method numbers --numbers 18,27 -q "遗失证件在何方"
node src/cli.mjs --mode zhouyi --method dayan -q "未来一年是否适合转行创业" --format prompt

# 3. 经文查询、导出宣纸卷宗离线 HTML、SQLite 持久化 + AI 直解 + 验卦策略演进
node src/cli.mjs --lookup 水山蹇
node src/cli.mjs --mode liuyao --method coins --category career -q "晋升答辩走势" --save --ai
node src/cli.mjs --verify partial --chart-id YJ-20260512-A1B2C3 --score 4 --timing late --tags "用神准确,应期偏晚" --actual "延后一周落实"
node src/cli.mjs --optimize --focus "校准近期应期偏晚与空破反馈"
node src/cli.mjs --strategy-tune '{"liuyaoWeights":{"xunkongPenalty":1.6},"aiReadingStyle":{"directness":"decisive"}}' --name "直断策略" --summary "手动强化旬空"
node src/cli.mjs --proposals --search "旬空" --source manual --format json
node src/cli.mjs --proposal-rollback 1

# 4. 企业运维：创建/提权管理员、签发邀请码、查看待审核队列、安全审计日志与导出脱敏备份
node src/cli.mjs --create-admin ops_admin "StrongPass#2026" --display-name "运维管理员"
node src/cli.mjs --promote-admin alice
node src/cli.mjs --create-invite 3 --prefix VIP --format json
node src/cli.mjs --list-pending-users --format json
node src/cli.mjs --audit-logs 30 --action auth --format json
node src/cli.mjs --backup ./backup-snapshot.json
```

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
node src/cli.mjs --install-skill claude-code,codex,antigravity-agents
node src/cli.mjs --install-skill --custom-dir /path/to/custom/skills
node src/cli.mjs --uninstall-skill claude-code
```

> 桌面客户端及本地应用模式可进入 **「策略演进 → Skill 安装」** 图形界面一键扫描、安装、更新与卸载。Android、普通 Web 和离线网页不显示该入口。

| Harness ID | 工具名称 | 默认探测与安装路径 |
| :--- | :--- | :--- |
| `antigravity-agents` | Antigravity / 通用 Agent Skills | `~/.agents/skills/yijing-divination` |
| `antigravity-gemini` | Antigravity Gemini | `~/.gemini/antigravity/skills/yijing-divination` |
| `claude-code` | Claude Code | `~/.claude/skills/yijing-divination` |
| `codex` | OpenAI Codex | `~/.codex/skills/yijing-divination` |
| `cursor` | Cursor | `~/.cursor/skills/yijing-divination` |
| `openclaw` | OpenClaw | `~/.openclaw/skills/yijing-divination` |
| `windsurf` | Windsurf / Codeium | `~/.codeium/windsurf/skills/yijing-divination` |
| `cline` | Cline / Roo Code | `~/.cline/skills/yijing-divination` |
| `project-agents` | 当前项目 `.agents/skills` | `<cwd>/.agents/skills/yijing-divination` |

> [!NOTE]
> **隐私与安全边界**：本机 Harness 探测仅通过 `fs.existsSync` 检查上述公开标准目录是否存在，**绝不读取任何第三方配置文件、密钥或无关个人目录内容**；云端多用户模式（`YIJING_SERVER_MODE=cloud-server`）下自动关闭本机安装入口。

---

<a id="enterprise"></a>
## 企业级治理、安全基线与配置参考

### 1. 新一代企业级用户管理、无感 B/S 同步与定向决策

> [!WARNING]
> **首次启动云端服务前**：必须设置至少 12 位的随机 `YIJING_ADMIN_PASSWORD` 和非空的 `YIJING_MASTER_KEY`。这也适用于不通过 Compose 启动的 `cloud-server`。已存在管理员时不会重置密码；升级请保留原加密密钥。

- **标准 B/S 无感实时自动同步 & 四页签用户中心**：
  - 彻底移除传统手工「立即同步」按钮与“尚未同步”状态卡；登录后起卦、验卦、AI 解卦、模型配置与策略演进全部防抖静默自动同步并直连服务端落库，顶栏与侧栏状态胶囊实时显示云端在线延迟，联动网络恢复、窗口聚焦与后台心跳。
  - 支持 `?invite=CODE` 邀请链接自动接管注册（自动展开抽屉、预填并核验邀请码、展示动态注册策略与受邀横幅），待审核申请清晰呈现回执面板而不伪造登录态。
  - 已登录用户中心升级为四大页签：**概览与数据**（4 格个人 Bento 统计、全量 JSON 导出/导入合并恢复、密码确认清空个人数据与自注销，严格保护唯一管理员）、**资料与安全**（昵称/邮箱/Bio、改密自动下线其他设备、AI 密钥同步高级隐私开关）、**我的邀请**（个人邀请码配额、一键生成/复制链接/吊销与受邀易友追踪）、**在线设备**（单台下线与一键下线其他全部设备）。
- **精简现代 AI 模型配置**：遵循最新推理与旗舰大模型规范，移除过时的 `temperature` 与人为「最大输出上限」截断参数，仅保留 **上下文窗口（`1M / 512K / 256K / 128K / 64K / 32K`）** 与 **思考深度（`自动 / 轻度 / 均衡 / 深度 / 关闭`）**；OpenAI 与 Gemini 协议发包不传输出截断字段，Anthropic 内部自动补齐协议必填 `max_tokens`。
- **六大子页签 Web 管理后台（RBAC + 最后活跃管理员保护）**：管理员登录后自动切入管理后台，顶部 4 格全站 KPI 实时高亮待审核申请数与有效邀请码数，并提供六大治理模块：
  - **用户管理**：4 状态筛选、批量启禁与改角色（保护自身与最后活跃管理员）、内联用户详情与数据治理面板（在线会话强踢、邀请链溯源、单用户数据导出与清理、内置弹窗重置密码）。
  - **用户审核**：5 档全站注册准入策略分段器（`开放注册` / `注册需审核` / `仅限邀请码` / `邀请直通·无码审核` / `暂停注册`）、4 项开关与个人邀请配额即时保存，以及单条/批量审批通过与附理由驳回队列。
  - **邀请码管理**：单/批量签发（支持自定义前缀、分配角色、免审直通、次数上限、有效期与绑定邮箱）、防并发超发原子核销、使用进度与核销明细追踪、一键复制邀请链接与吊销/恢复/删除。
  - **用户数据稽核**：按选定用户、流派、占问类别、验卦结果筛选全站卦录，支持人工复核验卦、批量删卦录、按选定范围导出 JSON 及精准圈定高价值样本 `chartId`。
  - **选定样本决策更新与手动策略微调**：支持在「基于验卦样本智能分析（AI/统计）」与「手动策略微调（免验卦样本）」之间切换，生成带字段级 Diff 的策略提案并按三档范围下发：**全局新用户默认（`global_default`）**、**仅选定用户（`selected_users`）** 或 **全站全部用户（`all_users`）**；提案列表支持按编号、摘要、目标用户、卦号、状态、范围与来源多维检索及「仅看可撤回」筛选，原子回退遇到目标版本漂移时返回 HTTP `409` 并列出具体冲突目标清单。
  - **安全审计日志与全站备份**：覆盖认证、待审、邀请码签发/核销/吊销、批量治理、会话强踢、单用户导出/清理与自注销等全套安全审计事件检索，并支持一键导出不含密码哈希与会话令牌的全站脱敏快照（`GET /api/admin/backup`）。

**手机上为什么仍是 v1？** 「分析样本」不是接收人数。「更新全局默认策略」不会升级已有账号；要升级指定账号，选「推送至所选用户」。账号用新版 APK 同步时才消费管理员的部署回执并切换版本；尚未登录、未连接或仍在使用旧 APK 的设备不会因为后台写入成功就显示 v2。后台人数是服务器修改的账号数，不是设备签收数。

**客户端服务器设置：**桌面版与 Android APK 的「登录 / 用户中心」顶部提供「服务器设置」。首次使用默认连接发行时注入的 `RELEASE_CLOUD_URL` / `cloud_url`；也可以填写自己的 HTTPS 服务根地址，点击「测试连接」核对，再「保存并切换」。不需要重新打包。自定义地址独立保存，升级不会覆盖；「恢复默认」重新采用当前发行版的预置地址。地址不要附加 `/api`、路径、查询参数或账号密码。本机开发允许回环 HTTP，正式连接使用 HTTPS。

浏览器版不显示服务器设置，始终以打开网页的当前站点为服务器，不使用安装客户端保存的地址覆盖值。

切换服务器会退出当前账号并要求重新登录。Android 的账号缓存按「服务器地址 + 用户」隔离；桌面端会使用独立的本地 SQLite 数据空间，原服务器的卦录、策略和配置仍保留，切回后重新登录即可继续使用。旧服务器数据不会自动上传到新服务器；需要迁移时请先导出，再显式导入。

**桌面换账号与升级：** 同一个服务器的数据空间仍绑定一个用户 ID。若要在同一服务器切换账号，请先导出数据，使用独立的 `YIJING_DB_PATH` 启动；断开连接不会解除数据归属。旧版数据库若无法确定历史归属，会保留原数据并停止自动上传。不要删除原库；可在核对归属后通过个人数据导出/导入显式迁移。

**回退管理员决策：** 打开「管理后台 → 选定样本决策更新」，可通过搜索框（按提案编号 `#id`、摘要、目标用户名/昵称、卦号或参数字段）与「仅看可撤回」快速定位原提案，点「撤回本次下发」并确认。系统恢复下发时每个目标各自使用的版本，不删除卦录、策略历史，也不改动下发后才注册的账号。若某个目标已切换策略或历史版本缺失，整次回退严格原子中止（不会只改一部分用户），并弹出具体版本漂移清单以便定位。个人「策略演进」页同样支持免验卦「手动微调」、多维提案检索与单条提案一键撤回。

### 2. 企业级安全基线（详见 [SECURITY.md](../SECURITY.md)）

| 安全控制域 | 实现方案 |
| :--- | :--- |
| **身份认证与密码学存储** | 随机 16 字节盐 `scrypt` 单向哈希 + `crypto.timingSafeEqual` 常量时间比对；会话表仅保存高熵 Token 的 **SHA-256 摘要**，`HttpOnly; SameSite=Lax` Cookie 保护 |
| **多设备会话管理与吊销** | 记录各端会话标识、来源 IP 与最近活跃时间；用户中心与 `GET /api/auth/sessions` 支持查看当前及全部在线设备，`DELETE /api/auth/sessions/:id` 精准下线指定设备 |
| **AI 密钥静态加密（Vault）** | 配置 `YIJING_MASTER_KEY` 后，数据库中的 `api_key` 自动采用 **AES-256-GCM**（随机 12 字节 IV + AuthTag，格式 `enc:v1:<iv>:<tag>:<cipher>`）加密存储，且无缝向下兼容历史记录；跨端云同步默认不同步明文 API Key |
| **流量限流与畸形请求防护** | 零依赖滑动窗口限流器（认证/高危接口与普通 API 分级限流，触发返回 `429 Too Many Requests` + `Retry-After`）；请求体默认严格限制 `2 MiB`（超限返回 `413 Payload Too Large`），畸形 JSON 统一返回 `400` |
| **HTTP 安全头与 CORS 白名单** | 全量响应自动注入 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: strict-origin-when-cross-origin`、`Permissions-Policy` 与 `X-Request-Id` 请求追踪；支持 `YIJING_CORS_ORIGINS` 精确白名单 |
| **可观测性、备份与优雅停机** | 提供 `/api/health` 与 `/api/ready` 探针、全自动 `audit_logs` 审计落库、个人数据可携带导出（`/api/account/export`）与管理员脱敏备份（`/api/admin/backup`）；`SIGTERM`/`SIGINT` 优雅退出时自动清理过期会话并执行 SQLite `PRAGMA wal_checkpoint(TRUNCATE)` |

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

---

<a id="downloads"></a>
## 跨平台原生安装包与 CI/CD 候选发布

仓库内置两套开箱即用的 GitHub Actions 工作流：
- **持续集成（[.github/workflows/ci.yml](../.github/workflows/ci.yml)）**：在 `ubuntu-24.04`、`windows-2025`、`macos-15` 三平台自动执行全量 `npm test`、`npm run selfcheck`、脱离仓库便携 Skill 校验、`web-offline` 离线包校验及 Tauri 2 Rust 编译与单测；另跑 Android debug 构建与 lint、容器重建与持久化检查。
- **四端候选构建（[.github/workflows/release.yml](../.github/workflows/release.yml)）**：推送与根包版本对应的 `v*.*.*` Tag，或手动选择同一个已有标签触发 `workflow_dispatch`（支持可选 `version`、`cloud_url` 预置同步地址与 `prerelease`），自动下载官方校验版便携 Node 24 注入 Tauri 2 资源目录、构建全平台原生安装包、编译 Android APK、打包独立便携 Skill 并生成统一 `SHA256SUMS.txt`。工作流创建 **草稿**；详见[标签、签名和云地址规则](release-policy.md)。根据[原生验收清单](acceptance.md)核对同一批产物后再人工发布：

| 终端平台与架构 | 发行产物文件名 | 运行形态与核心特性 |
| :--- | :--- | :--- |
| **Windows x64（安装向导）** | `yijing-divination-v<ver>-win-x64-setup.exe` | Tauri 2 NSIS 中文向导，复用系统 WebView2，内置便携 Node 24 与本地 SQLite |
| **Windows x64（企业静默）** | `yijing-divination-v<ver>-win-x64.msi` | Windows Installer（MSI），适合组织批量分发与组策略部署 |
| **macOS Apple Silicon** | `yijing-divination-v<ver>-macos-arm64.dmg` | 原生 ARM64 DMG 镜像，系统 WKWebView，内置 `darwin-arm64` Node 24 |
| **macOS Intel (x64)** | `yijing-divination-v<ver>-macos-x64.dmg` | 原生 x64 DMG 镜像，系统 WKWebView，内置 `darwin-x64` Node 24 |
| **Linux x64（便携镜像）** | `yijing-divination-v<ver>-linux-x64.AppImage` | 单文件便携运行，系统 WebKitGTK 4.1，内置 `linux-x64` Node 24 |
| **Linux x64（Debian/Ubuntu）** | `yijing-divination-v<ver>-linux-x64.deb` | 标准 `.deb` 安装包（`sudo apt install ./yijing-divination-*.deb`） |
| **Android APK** | `yijing-divination-v<ver>-android.apk` | Kotlin + AndroidX WebKit（minSdk 24 / targetSdk 35），离线排盘与云端双向同步 |
| **独立便携 Agent Skill** | `yijing-divination-skill-v<ver>.zip` | 零外部依赖，适配 Antigravity / Claude Code / Codex / Cursor / OpenClaw 等 9 大工具 |
| **完整性摘要清单** | `SHA256SUMS.txt` | 全部发行产物的统一 SHA-256 校验值 |

```bash
# 下载后验证发行包完整性
sha256sum -c SHA256SUMS.txt --ignore-missing                 # Linux / macOS
Get-FileHash .\yijing-divination-v1.0.0-win-x64-setup.exe    # Windows PowerShell
```

<details>
<summary><strong>展开查看仓库目录结构与全量自动化测试命令</strong></summary>

```text
yijing-divination/
├── Dockerfile / docker-compose.yml / .env.example   # 生产容器化镜像、编排与配置模板
├── deploy/nginx.conf.example                        # HTTPS 与 AI SSE 无缓冲反向代理配置
├── LICENSE / SECURITY.md / CHANGELOG.md / CONTRIBUTING.md
├── .github/workflows/
│   ├── ci.yml                                       # 三平台 Node 24 单测 + Skill 校验 + Tauri 2 Rust 检查
│   └── release.yml                                  # Win/macOS/Linux 原生包 + Android APK + Skill 发布草稿
├── docs/assets/                                     # 自托管深浅主题 SVG 视觉卡片与实机画廊截图
├── research/                                        # 50 仓库开源生态调研 & 正统易学典籍考据规范
├── src/
│   ├── core/                                        # 同源纯 ESM 计算核（calendar/casting/liuyao/meihua/zhouyi/divine）
│   ├── data/                                        # 100% 不变量校验的四大静态古籍与干支 JSON 底座
│   ├── db/                                          # Node 24 原生多租户 SQLite（含审计日志、多设备会话与备份）
│   ├── auth/                                        # scrypt 随机盐密码哈希与 SHA-256 会话鉴权
│   ├── server/                                      # AES-256-GCM 静态密钥加密库与零依赖滑动窗口限流器
│   ├── sync/                                        # 跨端增量双向同步引擎（protocolVersion: 2）
│   ├── ai/                                          # 多服务商现代化 AI 直解、策略安全边界与闭环优化器
│   ├── installer/                                   # 9 大本机 AI Harness 探测与一键 Skill 安装器
│   ├── cli.mjs & server.mjs                         # CLI 入口与企业级 HTTP/SSE 服务网关
├── web/                                             # FlClash × 宣纸松烟/曜墨素银原生前端（含离线引擎与 PWA）
├── packaging/
│   ├── tauri/                                       # Tauri 2 原生无边框桌面壳（Rust + 托盘/菜单 + Sidecar 管理）
│   ├── desktop/launcher.mjs                         # 轻量化桌面启动器与 Tauri Sidecar（stdin-EOF 防僵尸看门狗）
│   ├── android/                                     # 原生 Android Kotlin WebView APK 工程
│   └── scripts/build-release.mjs                    # 离线静态包、Android 资源与便携 Skill 打包器
├── skill/                                           # AI Agent Skill 源码（SKILL.md + 5 册古籍 references）
└── tests/                                           # Node.js 原生 node:test 全量与企业安全加固测试套件
```

```bash
cd yijing-divination
npm test                                                               # 全量单元与企业安全集成测试
npm run selfcheck                                                      # 15 项天文历法、概率与 6 大古例自检
cargo test --manifest-path packaging/tauri/src-tauri/Cargo.toml        # Tauri 2 Rust Sidecar 与安全 ACL 测试
```

</details>
