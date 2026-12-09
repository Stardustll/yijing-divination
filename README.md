<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg" />
  <img alt="易道卷宗 · Yijing Divination" src="docs/assets/banner-light.svg" width="100%" />
</picture>

<br />

<h3>「 代码管排盘 · 模型管推演 · 古籍管依据 · 验卦促演进 」</h3>

<p>
  <strong>零外部运行依赖的正统易学排盘解卦引擎与企业级多端平台</strong><br />
  集京房纳甲六爻 · 梅花易数 · 周易古筮 · 天文节气历法 · 多模型 AI 策略自优化闭环 · Tauri 2 无边框桌面壳 · Android APK · AI Agent Skill 于一体
</p>

<p>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D24.0-2B6B50?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js >= 24.0" />
  <img src="https://img.shields.io/badge/Tauri-2.0_Desktop-2E5266?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2 Desktop" />
  <img src="https://img.shields.io/badge/Database-Native_SQLite-2E5266?style=flat-square&logo=sqlite&logoColor=white" alt="Native SQLite" />
  <img src="https://img.shields.io/badge/Mobile-Android_APK_%7C_PWA-2B6B50?style=flat-square&logo=android&logoColor=white" alt="Android APK and PWA" />
  <img src="https://img.shields.io/badge/Deploy-Docker_%26_Nginx-2E5266?style=flat-square&logo=docker&logoColor=white" alt="Docker Ready" />
  <br />
  <img src="https://img.shields.io/badge/Core-Zero_npm_Dependencies-8B6424?style=flat-square&logo=javascript&logoColor=white" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Selfcheck-15%2F15_Verified-A93226?style=flat-square" alt="Selfcheck 15/15 Verified" />
  <img src="https://img.shields.io/badge/Tests-51%2F51_PASS-2E5266?style=flat-square" alt="Tests 51/51 PASS" />
  <img src="https://img.shields.io/badge/Rust-6%2F6_PASS-A93226?style=flat-square&logo=rust&logoColor=white" alt="Rust 6/6 PASS" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-1D1C1A?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="#features">核心特性</a> &nbsp;·&nbsp;
  <a href="#screenshots">实机界面</a> &nbsp;·&nbsp;
  <a href="#architecture">系统架构</a> &nbsp;·&nbsp;
  <a href="#quick-start">快速开始</a> &nbsp;·&nbsp;
  <a href="#agent-skill">AI Agent Skill</a> &nbsp;·&nbsp;
  <a href="#enterprise">企业部署与安全</a> &nbsp;·&nbsp;
  <a href="#downloads">跨平台下载</a>
</p>

</div>

---

<a id="features"></a>
## 核心特性与护城河

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/feature-cards-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/feature-cards-light.svg" />
    <img alt="易道卷宗六大核心特性总览" src="docs/assets/feature-cards-light.svg" width="100%" />
  </picture>
</div>

<br />

### 为什么比常见「AI 算命」更可信？

市面多数 AI 算命与单脚本工具普遍存在 **LLM 心算排盘幻觉、农历初一误作节气月建、大衍概率写反、六爻与梅花混派、机械百分比打分与两头堵鸡汤** 等硬伤。易道卷宗以 **四层零幻觉同源架构** 从数学与典籍底座彻底根治：

| 评估维度 | 常见纯 Prompt AI 算命 | 传统开源单术数脚本 | 易道卷宗 Enterprise Edition |
| :--- | :--- | :--- | :--- |
| **天文历法与节气月建** | 模型心算，常错干支或以农历初一换月 | 部分依赖外部 C++/Py 库，真太阳时缺失 | **Jean Meeus 视黄经解析式**精确求 24 节气：立春 315° 换年、十二节换月，支持真太阳时 `EoT` 与早晚子时切换 |
| **真随机与起卦数学** | 伪随机或编造卦象，大衍概率常写错 | 仅支持单一金钱卦或随机数近似 | **CSPRNG 真随机源**，大衍严格收敛 `1:5:7:3`（老阳 18.75% / 少阴 43.75% / 少阳 31.25% / 老阴 6.25%），金钱卦 `12.5:37.5:37.5:12.5` |
| **三派正统与流派隔离** | 常见六亲、体用、八字术语大杂烩 | 仅覆盖单一体系 | **六爻 / 梅花 / 周易古筮三大独立计算核**，严守梅花禁混六亲世应、乾坤无互互其变卦、变爻六亲依本宫等铁律 |
| **古籍语料与实证回归** | 大模型默写经文，频繁错字串爻 | 缺少系统回归测试 | `src/data/` **64 卦 384 爻 + 乾用九/坤用六**全量不变量校验 + **6 大《增删卜易》《卜筮正宗》古例**自动化回归 |
| **AI 推演与持续演进** | 无验卦闭环，同盘复问结论漂移 | 仅输出静态排盘文本 | 多服务商 **SSE 流式直解 + 同盘追问**（精简现代配置仅保留 `1M/512K` 上下文窗口与思考深度，不设人为输出截断），验卦反馈驱动**有界字段级 Diff 策略提案**、定向下发与一键回滚 |
| **企业级用户治理与安全** | 明文存 Key、无鉴权、无审计与限流 | 本地命令行工具，无多用户管理 | **5 档注册策略**、原子核销邀请码与审核队列、**四页签用户中心 + 无感 B/S 实时自动同步**、**AES-256-GCM 静态加密**、`scrypt` 加盐、多设备吊销、限流 `429`、六子页签 RBAC 后台与全链路审计日志 |
| **跨端交付与 Agent 生态** | 仅单一网页壳 | 需自行配环境与依赖 | **零外部 npm 依赖**：Web/PWA + **Tauri 2 无边框桌面端** + Android APK + Docker + **9 大本机 AI Harness 一键装 Skill** |

### 三大正统易学体系（严格流派隔离）

- **京房纳甲六爻（文王卦）**：依《京氏易传》《火珠林》《黄金策》《增删卜易》《卜筮正宗》，展开八宫世应、纳甲干支、本宫定六亲（**变爻六亲严依本卦本宫五行**）、本宫纯卦寻飞伏神、日干起六神、月建旺衰与月破、日辰暗动 vs 日破（**动爻不言散**）、水土共长生于申、真空/假空、回头生克、8 组化进/化退神、反伏吟、10 六冲 / 8 六合卦、三合局及 10 大分类用神与应期规则。
- **梅花易数**：依明刊《梅花易数》《皇极经世》，支持时间、报数、汉字起卦；完整计算体用、本/互/变/错/综五卦，严格落地 **「乾坤无互，互其变卦」** 古法特例，结合四季月令卦气旺衰、八卦万物类象与先天数动静应期，**绝对禁止混入六亲、六神、世应、旬空等六爻概念**。
- **周易古筮（大衍筮法）**：依《周易》本经、《十翼》与朱熹《周易本义·筮仪》《易学启蒙》，完整模拟五十策「分二、挂一、揲四、归奇」十八变成卦，严格执行朱熹 **0~6 爻变占七法**（含三爻变「前十卦初爻不变主贞 / 后十卦初爻变主悔」及六爻变乾用九 / 坤用六）。

---

<a id="screenshots"></a>
## 实机界面画廊

采用 **FlClash 现代无边框桌面壳 × 新中式宣纸松烟 / 曜墨素银** 视觉体系：可折叠侧栏、20px Bento 柔和浮卡、原生矢量六爻卦画、左右粘性排盘直解工作台与完整手机端适配。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/preview-cast-light.png" alt="FlClash 风格宣纸日间起卦首屏" width="100%" />
      <br />
      <sub><strong>宣纸日间 · FlClash 风格诚心起卦首屏</strong><br />可折叠侧栏 · 胶囊流派分段器 · 三派起卦与真太阳时校正</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/preview-workbench-dark.png" alt="曜墨暗夜排盘与 AI 流式直解工作台" width="100%" />
      <br />
      <sub><strong>曜墨暗夜 · 左盘粘性 + AI 宗师流式直解工作台</strong><br />本/互/变矢量卦画 · 完整纳甲盘面 · SSE 实时直解与同盘追问</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/preview-admin-dashboard.png" alt="企业管理后台：4 格全站 KPI 与 6 大管理子页签（用户管理 / 用户审核 / 邀请码管理 / 用户数据稽核 / 选定样本决策更新 / 安全审计日志）" width="100%" />
      <br />
      <sub><strong>企业管理后台 · 全站用户治理与定向决策中枢</strong><br />4 格全站 KPI（含待审核高亮）· 6 大管理子页签（用户管理 / 用户审核 / 邀请码管理 / 数据稽核 / 定向决策 / 审计日志）</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/preview-mobile-showcase.png" alt="390px 手机移动端与底部固定导航" width="100%" />
      <br />
      <sub><strong>移动端 &amp; Android APK · 390px 竖屏与底部固定导航</strong><br />单手流式排盘 · 离线 IndexedDB 持久保存 · 云端自动静默重连同步</sub>
    </td>
  </tr>
</table>

> [!TIP]
> **工程级交互与无障碍体验**：Tauri 2 原生无边框窗口内置 **置顶 / 最小化 / 最大化 / 关闭** 四键控制组；全站严守 **0 处 `backdrop-filter`**、**0 处原生 `confirm/alert/prompt`**（统一内置宣纸/曜墨模态确认对话框）、**`CLS = 0`** 抽屉与弹窗过渡，以及 `1440px / 1024px / 768px / 390px` 全视口 **`0px` 横向溢出**。

---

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
- **开源生态深度调研**：[research/online-skills-and-projects.md](research/online-skills-and-projects.md) —— 经 GitHub REST API 实时核验 **50 个术数仓库、MCP Server 与头部 Agent Skill**，系统剖析行业八大「伪算命」顽疾。
- **易学典籍考据与算法规范**：[research/classical-books-and-rules.md](research/classical-books-and-rules.md) —— 考订周易古筮、京房纳甲六爻、梅花易数、历法天文四大谱系权威版本、完整数学公式与古例断言。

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

内置轻量 Alpine Node 24 非 root 安全镜像（[Dockerfile](Dockerfile)）、生产加固编排（[docker-compose.yml](docker-compose.yml)：启用只读根文件系统 `read_only: true`、`cap_drop: ALL`、`no-new-privileges`、持久化 `/data` 卷与内置健康探针）、完整配置模板（[.env.example](.env.example)）以及支持 SSE 无缓冲透传的反代配置（[deploy/nginx.conf.example](deploy/nginx.conf.example)）：

```bash
cd yijing-divination

# 1. 复制环境变量模板，并务必生成强随机 YIJING_MASTER_KEY 与 YIJING_ADMIN_PASSWORD
cp .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

# 2. 一键构建并后台启动生产容器（默认绑定 127.0.0.1:3864 供反向代理接入）
docker compose up -d --build

# 3. 验证服务健康探针与就绪状态
curl -fsS http://127.0.0.1:3864/api/health
curl -fsS http://127.0.0.1:3864/api/ready
```

> [!TIP]
> 生产环境接入 HTTPS 时，请直接参考 [deploy/nginx.conf.example](deploy/nginx.conf.example)（已为 `POST /api/ai/interpret` 显式配置 `proxy_buffering off`、`gzip off`、`X-Accel-Buffering: no` 与 `300s` 长超时，防止反向代理缓冲破坏 AI 逐字 SSE 流式输出，并将 `client_max_body_size 2m` 与服务端 2 MiB `413` 防护严格对齐）。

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

> 亦可在 Web 或 Tauri 2 桌面客户端进入 **「策略演进 → Skill 安装」** 图形界面一键扫描、安装、更新与卸载。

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
> **默认初始管理员凭据与生产改密提醒**：首次初始化空数据库时，系统将自动引导一名初始管理员账号（默认用户名 `admin`、默认初始密码 `admin123456`，可通过 `YIJING_ADMIN_USERNAME` / `YIJING_ADMIN_PASSWORD` / `YIJING_ADMIN_NAME` 在首次启动前自定义）。**面向团队或公网部署前，请务必第一时间修改默认密码并配置强随机 `YIJING_MASTER_KEY`！**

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
  - **选定样本决策更新**：严格隔离所选用户/卦录样本，生成带字段级 Diff 的策略优化提案，审阅后支持按三档范围下发：**全局新用户默认（`global_default`）**、**仅选定用户（`selected_users`）** 或 **全站全部用户（`all_users`）**，全链路留痕且支持随时回滚。
  - **安全审计日志与全站备份**：覆盖认证、待审、邀请码签发/核销/吊销、批量治理、会话强踢、单用户导出/清理与自注销等全套安全审计事件检索，并支持一键导出不含密码哈希与会话令牌的全站脱敏快照（`GET /api/admin/backup`）。

### 2. 企业级安全基线（详见 [SECURITY.md](SECURITY.md)）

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
<summary><strong>展开查看完整环境变量配置表（对应 <a href=".env.example"><code>.env.example</code></a>）</strong></summary>

<br />

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | 服务端监听地址（容器内监听 `0.0.0.0`，宿主机反代建议 `127.0.0.1`） |
| `PORT` | `3864` | HTTP / SSE 服务监听端口 |
| `YIJING_PUBLISH_HOST` | `127.0.0.1` | Docker Compose 宿主机端口绑定地址（默认仅绑定回环供 Nginx 反代） |
| `YIJING_SERVER_MODE` | `web-server` | 运行模式：`web-server`（本地默认）、`cloud-server`（生产多用户，强制鉴权并关闭本机 Skill 安装）、`desktop`、`local-app` |
| `YIJING_DB_PATH` | `./data/yijing.db` | SQLite 数据库文件路径（容器默认 `/data/yijing.db`，支持 `:memory:` 内存库） |
| `YIJING_CLOUD_URL` | *(留空)* | 可选预置远程云端同步服务器基址（供桌面/离线发行构建注入） |
| `YIJING_TRUST_PROXY` | `0`（Docker 为 `1`） | 位于 Nginx/Caddy/Traefik 反向代理后设为 `1` 以可信解析 `X-Forwarded-For` |
| `YIJING_CORS_ORIGINS` | *(回环、Tauri 与 Android)* | 逗号分隔的额外跨域白名单（如 `https://yijing.example.com,https://admin.example.com`） |
| `YIJING_MASTER_KEY` | *(留空)* | **生产强烈建议配置**：以 `scrypt` 派生密钥并采用 `AES-256-GCM` 静态加密库内 AI API Key |
| `YIJING_ADMIN_USERNAME` | `admin` | 空库首次引导时创建的默认管理员用户名 |
| `YIJING_ADMIN_PASSWORD` | `admin123456` | 空库首次引导时的初始管理员密码（**生产环境务必覆盖为强随机口令**） |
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
| **个人策略演进** | `GET\|PUT /api/strategy/current` · `GET /api/strategy/versions` · `POST /api/strategy/versions/:id/activate` · `GET /api/strategy/optimizations` · `POST /api/strategy/optimize` · `POST /api/strategy/optimizations/:id/(apply\|reject)` | 有界策略微调、历史版本一键回滚、提案生成、审阅与采纳/驳回 |
| **账号、邀请与数据管理** | `GET /api/auth/policy` · `POST /api/auth/register` · `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me` · `PUT /api/auth/profile` · `GET /api/auth/sessions` · `POST /api/auth/sessions/revoke-others` · `DELETE /api/auth/sessions/:id` · `GET\|POST\|DELETE /api/account/invites` · `GET /api/account/export` · `POST /api/account/import` · `POST /api/account/clear-data` · `DELETE /api/account` | 5 档策略与邀请码预检、待审核流、改密踢他端与多设备会话管理、个人配额邀请、个人全量导出/导入合并、密码确认清数据与自注销 |
| **无感多端云同步** | `POST /api/sync/merge` · `GET /api/sync/status` · `POST /api/sync/connect` · `POST /api/sync/run` · `POST /api/sync/disconnect` | `protocolVersion: 2` 无感 B/S 自动同步与跨端幂等增量合并（Last-Write-Wins + 软删除墓碑 + 远程待审核优雅回执） |
| **本机 Skill 安装** | `GET /api/skill/harnesses` · `POST /api/skill/install` · `POST\|DELETE /api/skill/uninstall` | 9 大本机 AI Harness 探测、一键安装（含 `--selfcheck`）与安全卸载（仅非 `cloud-server` 模式开放） |
| **管理员治理（RBAC）** | `GET /api/admin/overview` · `GET\|PUT /api/admin/settings` · `GET /api/admin/reviews` · `GET\|POST /api/admin/users` · `POST /api/admin/users/batch-action` · `POST /api/admin/users/:id/(approve\|reject)` · `GET\|DELETE /api/admin/users/:id/data` · `DELETE /api/admin/users/:id/sessions` · `GET /api/admin/users/:id/export` · `PUT\|DELETE /api/admin/users/:id` · `GET\|POST\|PUT\|DELETE /api/admin/invites` · `GET /api/admin/readings` · `POST /api/admin/readings/(batch-delete\|export)` · `GET\|DELETE /api/admin/readings/:chartId` · `PUT /api/admin/readings/:chartId/verify` · `GET /api/admin/strategy/optimizations` · `POST /api/admin/strategy/optimize` · `POST /api/admin/strategy/optimizations/:id/(apply\|reject)` · `GET /api/admin/audit-logs` · `GET /api/admin/backup` | 全站 KPI 总览、5 档注册策略配置、用户审核与批量治理、单用户强踢/导出/清数据、邀请码全生命周期管理、跨用户数据稽核与筛选导出、选定样本定向策略优化下发、全套安全审计日志及脱敏备份 |

</details>

---

<a id="downloads"></a>
## 跨平台原生安装包与 CI/CD 自动发布

仓库内置两套开箱即用的 GitHub Actions 工作流：
- **持续集成（[.github/workflows/ci.yml](.github/workflows/ci.yml)）**：在 `ubuntu-latest`、`windows-latest`、`macos-latest` 三平台自动执行全量 `npm test`、`npm run selfcheck`、脱离仓库便携 Skill 校验、`web-offline` 离线包校验及 Tauri 2 Rust `cargo check`。
- **四端自动发布（[.github/workflows/release.yml](.github/workflows/release.yml)）**：推送 `v*.*.*` Tag 或手动触发 `workflow_dispatch`（支持可选 `version`、`cloud_url` 预置同步地址与 `prerelease`），自动下载官方校验版便携 Node 24 注入 Tauri 2 资源目录、构建全平台原生安装包、编译 Android APK、打包独立便携 Skill 并生成统一 `SHA256SUMS.txt`：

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
│   └── release.yml                                  # Win/macOS/Linux 原生包 + Android APK + Skill 自动发布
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

---

## 社区文档、扩展卡片与合规声明

<div align="center">

| 贡献指南 | 安全策略 | 变更日志 | 开源协议 |
| :---: | :---: | :---: | :---: |
| [CONTRIBUTING.md](CONTRIBUTING.md) | [SECURITY.md](SECURITY.md) | [CHANGELOG.md](CHANGELOG.md) | [MIT License](LICENSE) |

</div>

<details>
<summary><strong>发布至 GitHub 后：一行启用 Star History、贡献者墙与仓库动态徽章模板</strong></summary>

<br />

为保证离线与未绑定公开远端仓库时 100% 永不挂图，本 README 主体默认采用自托管双主题 SVG 视觉卡片与静态徽章。推送至公开 GitHub 仓库后，将下方 `<owner>/<repo>` 替换为实际仓库路径即可零配置启用动态社区卡片：

```markdown
<!-- 动态仓库徽章（可追加至顶部徽章行） -->
![GitHub Release](https://img.shields.io/github/v/release/<owner>/<repo>?style=flat-square&color=A93226)
![GitHub Stars](https://img.shields.io/github/stars/<owner>/<repo>?style=flat-square&color=8B6424)
![CI Status](https://img.shields.io/github/actions/workflow/status/<owner>/<repo>/ci.yml?style=flat-square&logo=githubactions&logoColor=white)

<!-- 双主题自适应 Star History 曲线卡片 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=<owner>/<repo>&type=Date&theme=dark" />
  <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=<owner>/<repo>&type=Date" />
  <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=<owner>/<repo>&type=Date" width="100%" />
</picture>

<!-- 贡献者头像墙（contrib.rocks） -->
<a href="https://github.com/<owner>/<repo>/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=<owner>/<repo>" alt="Contributors" />
</a>
```

</details>

> [!IMPORTANT]
> **古礼四律与现代理性声明**
> - **传统占筮古礼**：严守 **不诚不占**（诚心专念）、**不义不占**（合于道义法规）、**不疑不占**（决疑而占）、**一事不二占**（《周易·蒙》「初筮告，再三渎，渎则不告」）。
> - **文化研究与理性决策边界**：本项目基于《周易》《增删卜易》《卜筮正宗》《梅花易数》及现代天文历算规范构建，旨在传承中华传统易学文化、提供严谨的古典象数研习工具与多视角辅助决策参考。所有排盘与 AI 解卦结果**不构成医疗诊断、法律意见、金融投资建议或绝对宿命预言**；现实重大决策请始终结合客观事实、科学依据与专业人士意见独立审慎判断。
