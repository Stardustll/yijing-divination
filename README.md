# 易经正统占卜排盘引擎与 AI Agent Skill（Yijing Divination / 易道卷宗）

> **“代码管排盘，模型管推演，古籍管依据，验卦促演进。”**  
> 一套**主程序零外部运行依赖**（纯 Node.js 24 ESM + 原生 `node:sqlite` + 原生 HTML5/CSS3/SVG）、严格考据正统易学典籍的全链路排盘解卦系统，集成 **Tauri 2 原生跨平台桌面壳**（Windows / macOS / Linux）、**多服务商 AI 直接流式解卦**、**账号系统与多端双向云同步**、**纯浏览器离线 IndexedDB 模式**、**移动端/PWA 与 Android APK 深度适配**、**本机 AI Harness Skill 一键安装** 以及 **四端原生安装包 GitHub Actions 自动发布**。

---

## 一、项目定位与核心特性

市面大量“AI 算命 / 解卦工具”存在纯 LLM 心算排盘幻觉、农历初一误作节气月建、大衍筮法概率写错（甚至老阳老阴比例颠倒）、梅花与六爻规则杂糅、机械打分与巴纳姆鸡汤两头堵等顽疾。本项目基于对 **50 个开源术数项目与头部 Agent Skills**（`bazi-skill`、`mingyu`、`meihua-yishu`、`fortune-liuyao-skill`、`liuyao-divination`、`HeiGe-SuanMing`、`liuyao-engine`、`liuyao-tool` 等）的深度调研，以及对正统易学典籍的严谨考据，以**四层零幻觉同源架构**予以根治：

1. **三大正统易学体系，严格流派隔离、绝不混派**：
   - **京房纳甲六爻（文王卦）**：依《京氏易传》《火珠林》《黄金策》《增删卜易》《卜筮正宗》，完整展开八宫世应、纳甲干支、本宫定六亲（**变爻六亲严依本卦本宫五行**）、本宫纯卦寻飞伏神、日干起六神、月建旺衰与月破、日辰暗动 vs 日破（铭记“动爻不言散”）、水土共长生于申、真空/假空、回头生克、8 组化进/化退神、反伏吟、10 六冲卦 / 8 六合卦、三合局及 10 大分类取用神与应期规则。
   - **梅花易数**：依明刊《梅花易数》《皇极经世》，支持时间、报数、汉字起卦；完整计算体用、本/互/变/错/综五卦，严格落地**“乾坤无互，互其变卦”**古法特例，结合四季月令卦气旺衰、八卦万物类象与先天数动静应期，**绝对禁止混入六亲、六神、世应、旬空等六爻概念**。
   - **周易古筮（大衍筮法）**：依《周易》本经、《十翼》与朱熹《周易本义·筮仪》《易学启蒙》，真实模拟五十策“分二、挂一、揲四、归奇”十八变成卦，严格执行朱熹 **0~6 爻变占七法**（含 3 爻变“前十卦初爻不变主贞 / 后十卦初爻变主悔”及 6 爻变乾用九 / 坤用六）。
2. **天文级精准历法底座**：
   - 基于 Jean Meeus 太阳视黄经解析式精确求解 24 节气交节时刻：**立春（315°）换年柱，十二节（每 30°）换月建**，绝不误用农历初一；
   - 儒略日 JDN 零误差日干支 + 五虎遁月干 + 五鼠遁时干 + 1900–2100 农历对照（含闰月）；
   - 支持**真太阳时校正**（经度时差 + Spencer/Meeus 均时差 `EoT`）与**早晚子时换日口径切换**（`zi_23` 子初 23:00 换日 vs `midnight_00` 子正 00:00 换日）。
3. **忠于古法的真随机起卦数学**：
   - 全部起卦基于 `node:crypto`（或浏览器 `window.crypto.getRandomValues`）密码学安全随机源（CSPRNG），大衍筮法严格收敛于 **`6: 6.25% (1/16), 7: 31.25% (5/16), 8: 43.75% (7/16), 9: 18.75% (3/16)`**；三钱金钱卦严格遵循正统古法（背=阳3、字=阴2：一背单7、两背拆8、三背重9、三字交6），严格收敛于 **`12.5% : 37.5% : 37.5% : 12.5%`**；支持线下手摇录爻自下而上防录反回显。
4. **经过程序校验的零幻觉古籍语料**：
   - 内置 `src/data/` 四大静态 JSON 底座（八卦类象与纳甲、64 卦 384 爻 + 乾用九/坤用六经传原文与古注白话精解、60 甲子与干支规则、10 大占问类别用神与古诀），经全量不变量验证与 **6 个《增删卜易》/《卜筮正宗》真实古例**端到端自动化回归。
5. **直连 AI 深度解卦 + 策略自优化闭环**：
   - **多服务商现代化 AI 直解与同盘追问**：原生支持 DeepSeek、OpenAI、Google Gemini、Anthropic Claude、通义千问、智谱 GLM、Kimi、Ollama 本地模型与任意 OpenAI 兼容网关；遵循现代旗舰/推理模型接口规范（默认不发送过时 `temperature`，支持在线拉取模型列表、`1M / 512K / 256K / 128K / 64K / 32K` 上下文窗口预设、`自动 / 4K~64K` 输出上限与思考深度 400 优雅降级、SSE 流式实时输出与中断停止），以及离线本地策略规则深度推演兜底；
   - **基于验卦反馈的策略针对性优化**：统计各流派/占类准确率、应期偏早/吻合/偏晚分布与高频反馈标签，生成带字段级 Diff 对比的策略优化提案，经安全上下界裁剪后支持先审阅再采纳与任意历史版本一键回滚，**绝对锁定古籍经文、纳甲世应、起卦概率、节气天文与流派隔离铁律不可篡改**。
6. **三模式自由存储 + 账号系统与多端双向云同步**：
   - **纯浏览器离线模式（IndexedDB）**：无需启动服务器、无需注册账号，前端内嵌同源离线排盘引擎与 IndexedDB 持久化卦簿，所有数据仅留在本地浏览器；
   - **桌面运行版 / 本机数据库模式（SQLite）**：基于 Node 24 原生 `node:sqlite`，桌面版自动保存至系统标准数据目录（无需联网即可使用全部功能）；
   - **多租户账号与双向增量云同步**：密码采用 `scrypt` 随机盐哈希与 `timingSafeEqual` 校验，会话表仅存 Token SHA-256 哈希，多用户数据与策略版本完全隔离；支持桌面 SQLite、纯浏览器 IndexedDB 或 Android APK 登录自建/远程服务器实现基于 `updated_at` 的 Last-Write-Wins 双向合并与软删除墓碑传播（**默认不同步明文 AI API 密钥**，隐私开关可自主控制）。
7. **全端形态与本机 AI Harness Skill 一键安装**：
   - **移动端与 PWA 深度适配**：针对 `360px–480px` 手机竖屏与 `768px` 平板定制底部固定 5 格导航栏、大触控目标、单列流式排盘、手机列表↔详情切换与 Service Worker 离线缓存，严守 0 横向溢出与 0 滚动闪烁；
   - **一键安装本机 AI Harness Skill**：自动扫描本机已安装的 Antigravity（`.agents` / `.gemini/antigravity`）、Claude Code、Codex、Cursor、OpenClaw、Windsurf、Cline 与当前项目目录，支持 Web 界面与 CLI 一键安装/更新/卸载并自动运行独立 `--selfcheck` 验证；
   - **Tauri 2 原生桌面壳与四端 CI/CD 自动发布**：桌面端基于 **Tauri 2** 构建原生轻量壳（复用系统 WebView2 / WKWebView / WebKitGTK 4.1，内嵌便携 Node 24 与本地 SQLite Sidecar，具备系统托盘、原生中文菜单栏、单实例锁与 `stdin-EOF` 防僵尸退出机制），同时配备 Android WebView 原生 APK 工程与独立便携 Skill；推送 `v*.*.*` Tag 或手动触发 `workflow_dispatch`（支持可选 `cloud_url` 预置）即可自动构建并发布四端原生安装包与 `SHA256SUMS.txt`。

---

## 二、典籍考据与调研底座

项目前期沉淀了两份完整的考据与调研报告，均存放于 `research/` 目录供随时查阅：
- **开源生态与 Skill 工程调研**：[research/online-skills-and-projects.md](research/online-skills-and-projects.md)（实测核验 50 个 GitHub 术数仓库、MCP Server 与高星 Agent Skill，剖析八大“伪算命”顽疾）
- **易学典籍考据与算法规范**：[research/classical-books-and-rules.md](research/classical-books-and-rules.md)（考订四大谱系核心典籍版本年代、完整数学公式、不变量清单及 6 大经典古例回归断言）

核心典籍依据：
- **周易古筮系**：《周易》本经与《十翼》（《十三经注疏·周易正义》）、朱熹《周易本义》《易学启蒙》、尚秉和《周易尚氏学》、高岛吞象《高岛易断》、黄寿祺/张善文《周易译注》
- **京房纳甲六爻系**：《京氏易传》、《火珠林》、《黄金策》、《易林补遗》、野鹤老人《增删卜易》、王洪绪《卜筮正宗》
- **梅花易数系**：明刊《梅花易数》、邵雍《皇极经世》
- **历法天文系**：《钦定协纪辨方书》、许剑伟《寿星天文历》、Jean Meeus《Astronomical Algorithms》

---

## 三、快速开始：Web / 桌面工作台、账号同步与离线使用

### 3.1 从源码启动（Node.js >= 24，零外部依赖）

无需执行 `npm install`，直接运行：

```bash
cd yijing-divination

# 启动标准本地 Web / API 服务（默认 http://127.0.0.1:3864，本地数据存 ./data/yijing.db）
npm start

# 以轻量化本地桌面启动器模式启动（零 Rust 依赖，自动存 OS 标准本地 SQLite、自动弹出独立浏览器窗口）
npm run desktop
# 仅启动服务不自动弹浏览器（适合自动化脚本 / 冒烟测试）：
node packaging/desktop/launcher.mjs --no-browser --port 0

# 启动真正的 Tauri 2 原生桌面壳（需本机安装 Rust stable；首次执行前运行 npm run desktop:tauri:install）
npm run desktop:tauri:install
npm run desktop:tauri
# 本地构建当前平台的 Tauri 2 原生安装包：
npm run build:tauri

# 部署为远程多用户云端同步服务器（关闭本机 Harness 安装入口，支持浏览器/桌面/Android 跨域同步）
YIJING_SERVER_MODE=cloud node src/server.mjs --host 0.0.0.0 --port 3864 --db ./data/cloud.db
```

### 3.2 存储模式、账号系统与双向云同步

点击顶栏右侧 **「账号 / 存储」胶囊** 即可滑出 **「账号与数据同步」抽屉**：

1. **纯浏览器离线模式（IndexedDB）**：
   - 直接静态部署 `npm run build:offline` 生成的 `dist/web-offline/`，或在工作台内主动切换为「浏览器本地存储 (IndexedDB)」；
   - 基于浏览器内置 `offline-engine.js` 与静态 `./data/*.json` 完成六爻、梅花、周易古筮排盘、64 卦查经、验卦复盘与离线统计策略优化，**零数据上传服务器**。
2. **本地软件数据库（SQLite）**：
   - **Tauri 2 原生桌面端**默认保存至系统标准应用数据目录（`com.yijing.divination.desktop/yijing.db`，可通过菜单「文件 → 打开本地数据目录」直达，并支持 `YIJING_DB_PATH` 环境变量覆盖）；轻量化 `npm run desktop` 启动器默认路径如下（支持 `YIJING_DB_PATH` 或 `--db` 覆盖）：
     - **Windows**：`%APPDATA%\com.yijing.divination.desktop\yijing.db`（Tauri 2）/ `%LOCALAPPDATA%\YijingDivination\yijing.db`（桌面启动器）
     - **macOS**：`~/Library/Application Support/com.yijing.divination.desktop/yijing.db`（Tauri 2）/ `~/Library/Application Support/YijingDivination/yijing.db`（桌面启动器）
     - **Linux**：`${XDG_DATA_HOME:-~/.local/share}/com.yijing.divination.desktop/yijing.db`（Tauri 2）/ `${XDG_DATA_HOME:-~/.local/share}/yijing-divination/yijing.db`（桌面启动器）
3. **登录账号与多端双向云同步**：
   - 未登录时所有卦盘安全保存在本地；随时可注册/登录账号（桌面版、Android APK 或纯静态页面可填写自建同步服务器地址，如 `https://your-server.example.com`）；
   - 登录时支持勾选 **「合并当前本地离线数据到账号」**，并支持随时点击 **「立即双向同步」** 执行增量推送/拉取与 Last-Write-Wins 冲突合并（默认关闭「同步 AI API 密钥」，保护本地密钥不外传）。

### 3.3 移动端与 PWA 支持

- 在手机浏览器（`360px–480px` 竖屏）或安装为 PWA 后，自动切换为**底部 5 格固定导航栏**（起卦 / 排盘 / 典籍 / 卦簿 / 演进）、紧凑单行顶栏、三列微缩卦画、列表↔详情单手视图切换与安全区适配；
- 支持浏览器「添加到主屏幕」离线运行（内置 `manifest.webmanifest` 与 `sw.js`，跳过 `/api/*` 缓存确保数据实时准确）。

---

## 四、AI Agent Skill 一键安装到本机常用 Harness

本项目支持零依赖一键将自包含便携 Skill 安装到本机检测到的主流 AI Harness 工具，并在安装后自动执行脱离原项目的 `--selfcheck` 验证。

### 4.1 支持的本机 AI Harness 列表

| Harness ID | 工具名称 | 默认探测与安装目录 |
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

> **安全边界说明**：本机 Harness 探测仅通过 `fs.existsSync` 检查上述公开标准目录是否存在，**绝不读取任何用户配置文件、密钥或无关个人目录内容**。

### 4.2 图形界面与 CLI 一键安装

- **Web / 桌面工作台一键安装**：进入 **「策略演进 → Skill 安装」** 子页签，自动列出本机检测到的 Harness 与安装状态，点击 **「一键安装到全部已检测工具」** 或单独安装/更新/卸载，并实时展示 `--selfcheck` 校验结果；亦支持填写自定义目录安装。
- **CLI 一键检测与安装**：

```bash
cd yijing-divination

# 1. 扫描本机已安装的常用 AI Harness
npm run detect-harnesses
# 或：node src/cli.mjs --detect-harnesses

# 2. 一键安装到全部已检测到的本机 Harness（自动重新打包最新自包含副本并执行 --selfcheck）
npm run install-skill
# 或：node src/cli.mjs --install-skill detected

# 3. 精准安装到指定 Harness 或自定义目录
node src/cli.mjs --install-skill claude-code,codex,antigravity-agents
node src/cli.mjs --install-skill all
node src/cli.mjs --install-skill --custom-dir /path/to/custom/skills

# 4. 安全卸载指定 Harness 下的 Skill（严格校验末级目录名，绝不误删父目录）
node src/cli.mjs --uninstall-skill claude-code

# 5. 单独生成便携目录包与验证脱离仓库独立运行
npm run bundle-skill
node dist/yijing-divination-skill/scripts/divine.mjs --selfcheck
```

---

## 五、Tauri 2 原生桌面壳、跨平台打包与 GitHub Actions CI/CD

### 5.1 Tauri 2 原生桌面壳架构（`packaging/tauri/`）

本项目桌面端采用 **Tauri 2（Rust）+ 内嵌本地 Node 24 SQLite Sidecar** 双层原生架构，兼顾轻量化安装包体积与本地数据主权：

- **轻量级系统原生 WebView**：直接复用 Windows WebView2、macOS WKWebView 与 Linux WebKitGTK 4.1，无需捆绑数百 MB Chromium，启动轻快、内存占用低，启动期内置宣纸色过渡页杜绝白屏闪烁。
- **原生系统托盘与中文菜单栏**：内置原生顶部中文菜单（文件 / 视图 / 工具）与系统托盘右键菜单，一键直达起卦、排盘、六十四卦典籍、卦簿验卦、策略演进、AI 快捷配置、用户中心、本机 Harness Skill 一键安装以及系统资源管理器打开本地数据目录。
- **单实例锁（Single Instance）**：集成 `tauri-plugin-single-instance`，重复点击桌面图标时自动恢复并聚焦已有主窗口，防止多开争抢本地数据库。
- **`stdin-EOF` 防僵尸 Sidecar 生命周期**：Rust 主进程以 `packaging/desktop/launcher.mjs --tauri-sidecar` 启动本地排盘与 SQLite 服务（Windows 自动注入 `CREATE_NO_WINDOW` 彻底无黑框），绑定 `127.0.0.1` 随机空闲端口并通过 `YIJING_READY={...}` 完成握手；Sidecar 持续监听 `stdin` 管道断开（EOF/Close），无论应用正常退出还是异常崩溃，子进程均在 3 秒内优雅刷盘 SQLite WAL 并自动退出，零残留僵尸进程。
- **开箱即用与多端协同**：CI 发布包自动内嵌官方便携 Node 24 运行时，终端用户无需预装 Node.js；支持本地 SQLite 断网可用、登录后与自建/云端服务器双向增量同步（支持发布期预置 `cloud_url`），并支持本机 AI Harness Skill 一键安装。

#### 本地开发与构建 Tauri 2 桌面壳

1. 安装 **Node.js >= 24** 与 **Rust stable**（通过 [rustup.rs](https://rustup.rs/) 安装）；Linux（Ubuntu 24.04）需额外安装 WebKitGTK 4.1 与托盘系统库：
   ```bash
   sudo apt-get update
   sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
   ```
2. 在 `yijing-divination/` 目录执行：
   ```bash
   cd yijing-divination

   # 首次安装 Tauri 2 CLI（独立隔离在 packaging/tauri/，主项目保持零外部依赖）
   npm run desktop:tauri:install

   # 仅生成全套 PNG/ICO/ICNS 图标、宣纸过渡页与资源包（支持可选 --node-dir 与 --cloud-url）
   npm run desktop:tauri:prepare

   # 启动 Tauri 2 原生桌面开发窗口
   npm run desktop:tauri

   # 编译打包当前平台的 Tauri 2 原生安装包（Win: .exe/.msi，macOS: .dmg，Linux: .AppImage/.deb）
   npm run build:tauri
   ```

### 5.2 静态离线包、Android 与便携 Skill 构建脚本（`packaging/scripts/build-release.mjs`）

```bash
cd yijing-divination

# 1. 构建纯浏览器静态离线包（dist/web-offline/，支持可选 --cloud-url）
npm run build:offline

# 2. 构建并同步 Android WebView 离线资源（packaging/android/app/src/main/assets/www/）
npm run build:android-assets
# 预置云端同步地址：
node packaging/scripts/build-release.mjs --target android-assets --cloud-url https://your-server.example.com

# 3. 构建独立便携 Skill ZIP 发行包（dist/releases/yijing-divination-skill-v<ver>.zip）
node packaging/scripts/build-release.mjs --target skill
```

- **Android APK**（`packaging/android/`）：Kotlin + AndroidX WebKit（minSdk 24 / targetSdk 35 / compileSdk 35），通过 `WebViewAssetLoader` 映射 `https://appassets.androidplatform.net/assets/www/index.html`，支持离线排盘、IndexedDB 持久保存、明暗主题状态栏联动、物理返回键与自建/云端服务器账号双向同步。

### 5.3 GitHub Actions 自动测试与四端原生安装包发布

仓库内置两套开箱即用的 GitHub Actions 工作流：

1. **持续集成（`.github/workflows/ci.yml`）**：
   - `verify` 矩阵（`ubuntu-latest` / `windows-latest` / `macos-latest`）：自动运行 Node 24 `npm test`、`npm run selfcheck`、`npm run bundle-skill`、隔离临时目录 `--selfcheck` 验证及 `web-offline` 静态离线包校验；
   - `tauri-check` 矩阵（`ubuntu-latest` / `windows-latest` / `macos-latest`）：在三平台自动安装 Rust stable 与系统依赖，运行 `node packaging/tauri/scripts/prepare-assets.mjs` 与 `cargo check --manifest-path packaging/tauri/src-tauri/Cargo.toml`，确保每次提交均通过三端真实 Rust 编译校验。
2. **四端原生安装包自动发布（`.github/workflows/release.yml`）**：
   - 推送语义化版本标签（如 `git tag v1.0.0 && git push origin v1.0.0`）或在 GitHub Actions 页面手动触发 `workflow_dispatch`（支持可选 `version`、`cloud_url` 与 `prerelease` 输入参数）；
   - 自动依次完成全量测试校验、下载对应架构官方便携 Node 24（含 SHA-256 校验）注入 Tauri 2 资源目录、四平台矩阵构建原生安装包、使用 JDK 17 + Gradle 8.10 编译 Android APK（透传 `cloud_url`）、打包独立便携 Skill ZIP，最后汇总生成统一 `SHA256SUMS.txt` 并自动发布完整 GitHub Release：

| 终端平台 | 发行产物文件名 | 核心特性 |
| :--- | :--- | :--- |
| **Windows x64（NSIS）** | `yijing-divination-v<ver>-win-x64-setup.exe` | Tauri 2 中文安装向导、系统 WebView2、内置便携 Node 24 与本地 SQLite |
| **Windows x64（MSI）** | `yijing-divination-v<ver>-win-x64.msi` | Windows Installer 标准企业部署包 |
| **macOS Apple Silicon** | `yijing-divination-v<ver>-macos-arm64.dmg` | Tauri 2 原生 ARM64 DMG 镜像、系统 WKWebView、内置 `darwin-arm64` Node 24 |
| **macOS Intel (x64)** | `yijing-divination-v<ver>-macos-x64.dmg` | Tauri 2 原生 x64 DMG 镜像、系统 WKWebView、内置 `darwin-x64` Node 24 |
| **Linux x64（AppImage）** | `yijing-divination-v<ver>-linux-x64.AppImage` | 便携单文件镜像、系统 WebKitGTK 4.1、内置 `linux-x64` Node 24 |
| **Linux x64（DEB）** | `yijing-divination-v<ver>-linux-x64.deb` | Debian / Ubuntu 标准安装包 |
| **Android APK** | `yijing-divination-v<ver>-android.apk` | 原生 WebView 离线运行、IndexedDB 持久保存与云端双向同步 |
| **独立便携 Agent Skill** | `yijing-divination-skill-v<ver>.zip` | 零外部依赖，适配 9 大主流本机 AI Harness |
| **SHA-256 校验清单** | `SHA256SUMS.txt` | 全部发行产物的统一完整性摘要 |

- **可选 Android 正式签名 Secrets**：未配置签名密钥时自动构建并发布可安装的 Debug APK；在仓库 Secrets 中配置 `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD` 后自动构建并发布正式签名 Release APK。

---

## 六、CLI 命令行与 HTTP API 使用文档

### 6.1 CLI 命令行用法

可通过 `node src/cli.mjs` 或 Skill 封装入口 `node skill/scripts/divine.mjs` 调用：

```bash
# 运行内置自检（节气边界、大衍/铜钱概率、64卦不变量与6大古例）
node src/cli.mjs --selfcheck

# 1. 京房纳甲六爻 · 三钱摇卦（输出对齐文本排盘）
node src/cli.mjs --mode liuyao --method coins --category career \
  --question "本月应聘某核心岗位能否顺利录用" --format text

# 2. 京房纳甲六爻 · 手动录爻（自下而上：初爻→上爻）+ 成都真太阳时
node src/cli.mjs --mode liuyao --method manual --lines 7,8,9,7,6,8 --category wealth \
  --datetime "2026-05-12T15:30:00+08:00" --true-solar --longitude 104.07 \
  --question "该合作项目下季度能否回本盈利" --format json

# 3. 梅花易数 · 时间 / 报数 / 汉字起卦
node src/cli.mjs --mode meihua --method time --question "下午客户拜访是否顺利" --format text
node src/cli.mjs --mode meihua --method numbers --numbers 18,27 --question "遗失证件在何方" --format text
node src/cli.mjs --mode meihua --method text --text "春风得意" --question "此次出差走势" --format text

# 4. 周易古筮 · 严格大衍筮法（输出零幻觉 AI 解卦提示词）
node src/cli.mjs --mode zhouyi --method dayan --question "未来一年是否适合转行创业" --format prompt

# 5. 导出宣纸卷宗离线 HTML 与直接查经
node src/cli.mjs --mode liuyao --method coins --category career --question "晋升评估" --format html --out chart.html
node src/cli.mjs --lookup 水山蹇

# 6. 排盘入库 SQLite、直连 AI 解卦、验卦与策略优化
node src/cli.mjs --mode liuyao --method coins --category career -q "晋升答辩能否顺利通过" --save --ai
node src/cli.mjs --verify partial --chart-id YJ-20260512-A1B2C3 --score 4 --timing late --tags "用神准确,应期偏晚" --actual "延后一周尘埃落定"
node src/cli.mjs --optimize --focus "针对近期应期偏晚与空破反馈校准"
node src/cli.mjs --strategy-list
node src/cli.mjs --strategy-rollback 1

# 7. 本机 Harness Skill 检测/安装/卸载 与 云端双向同步
node src/cli.mjs --detect-harnesses
node src/cli.mjs --install-skill detected
node src/cli.mjs --uninstall-skill claude-code
node src/cli.mjs --sync-status
node src/cli.mjs --sync-run
```

### 6.2 HTTP API 端点一览（`node src/server.mjs`，默认 `http://127.0.0.1:3864`）

| 方法与路径 | 用途说明 |
| :--- | :--- |
| `GET /api/health` | 服务健康检查 |
| `GET /api/meta` | 返回占问类别、八卦、64 卦摘要、典籍、AI/策略预设、当前策略、AI 状态，以及 `runtimeMode`、`auth`、`sync`、`supportsLocalHarnessInstall` |
| `GET /data/:file.json` | 静态提供 `src/data/` 四大古籍与历法 JSON（供纯浏览器本地模式离线引擎使用） |
| `GET /api/hexagram/:number` | 返回文王序 `1..64` 指定卦的完整经传原文、静态纳甲排盘及互/错/综卦摘要 |
| `POST /api/cast-step` | 单爻 CSPRNG 真随机摇钱/大衍分策过程 |
| `POST /api/divine` | 依当前账号/本地激活策略排盘并默认落盘 SQLite |
| `POST /api/export-html` | 导出宣纸卷宗离线 HTML（自动附带同卦 AI 解卦与验卦记录） |
| `GET /api/readings` / `GET\|DELETE /api/readings/:chartId` | 多维检索、查看或软删除当前归属账号的卦簿记录 |
| `POST /api/readings/import` | 批量迁移旧版 `localStorage` 卦簿至 SQLite |
| `PUT /api/readings/:chartId/verify` | 保存/更新结构化验卦结果与反馈标签 |
| `GET /api/analytics` | 返回全量验卦统计、流派/占类准确率与策略版本对比 |
| `GET\|POST /api/ai/configs` / `POST /api/ai/configs/:id/activate` / `DELETE /api/ai/configs/:id` | 多租户隔离的 AI 服务配置管理（API Key 掩码脱敏） |
| `POST /api/ai/models` / `POST /api/ai/test` / `POST /api/ai/interpret` | 在线拉取模型列表、连通性探测与 SSE 流式/同步直解追问 |
| `GET\|PUT /api/strategy/current` / `GET /api/strategy/versions` / `POST /api/strategy/versions/:id/activate` | 当前策略查看、人工微调与任意历史版本一键回滚 |
| `GET /api/strategy/optimizations` / `POST /api/strategy/optimize` / `POST /api/strategy/optimizations/:id/(apply\|reject)` | 基于验卦反馈的策略诊断、提案审阅与采纳/驳回 |
| `POST /api/auth/register` / `POST /api/auth/login` / `POST /api/auth/logout` / `GET /api/auth/me` / `PUT /api/auth/profile` | 账号注册、登录（支持 `claimLocalData` 合并本地数据）、登出、身份查询与资料/密码修改 |
| `POST /api/sync/merge` | 客户端（浏览器/桌面/Android）与已登录账号服务器的双向增量合并接口 |
| `GET /api/sync/status` / `POST /api/sync/connect` / `POST /api/sync/run` / `POST /api/sync/disconnect` | 桌面运行版/本机 SQLite 连接远程服务器账号并执行双向云同步 |
| `GET /api/skill/harnesses` / `POST /api/skill/install` / `POST /api/skill/uninstall` | 本机 AI Harness 目录探测、一键安装（含 `--selfcheck` 验证）与安全卸载（仅本地运行版开放） |

---

## 七、项目目录结构与自动化测试

```text
yijing-divination/
├── package.json                     # 纯 ESM 配置与构建/桌面/安装/测试脚本
├── .gitignore                       # 屏蔽运行态 DB、构建缓存与 Android/发行中间产物
├── README.md                        # 本项目总览与全端使用文档
├── .github/workflows/
│   ├── ci.yml                       # 三平台 Node 24 回归测试 + 三平台 Tauri 2 Rust cargo check
│   └── release.yml                  # Tauri 2 全平台原生安装包（Win/macOS/Linux）+ Android APK + Skill 自动发布
├── research/                        # 调研与典籍考据报告
├── src/
│   ├── data/                        # 经过 100% 不变量校验的四大正统静态 JSON 底座
│   ├── core/                        # 同源纯 ESM 计算核（calendar/casting/liuyao/meihua/zhouyi/divine）
│   ├── db/                          # Node 24 原生多租户 SQLite 持久化层（database.mjs）
│   ├── auth/                        # scrypt 密码哈希与 Session Token 鉴权（auth.mjs）
│   ├── sync/                        # 跨端增量双向同步引擎（sync-engine.mjs）
│   ├── installer/                   # 本机 AI Harness Skill 探测与一键安装器（harness-installer.mjs）
│   ├── ai/                          # 多服务商 AI 调用、零幻觉直解、策略安全边界与闭环优化器
│   ├── cli.mjs                      # 命令行排盘、入库、AI 解卦、验卦、同步与 Skill 安装入口
│   └── server.mjs                   # 零依赖本地/云端 HTTP/SSE API、CORS 与静态托管服务
├── web/                             # 宣纸松烟美学交互前端（含 IndexedDB 本地层、离线引擎、移动端适配与 PWA）
├── packaging/
│   ├── desktop/launcher.mjs         # 跨平台桌面启动器与 Tauri 2 Sidecar（--tauri-sidecar 握手 + stdin-EOF 看门狗）
│   ├── tauri/                       # Tauri 2 原生桌面壳工程（Rust + 图标/资源准备脚本 + 系统托盘与中文菜单）
│   ├── scripts/build-release.mjs    # 跨平台静态离线包、Android 资源与便携 Skill 打包器
│   └── android/                     # 原生 Android Gradle Kotlin WebView APK 工程（minSdk 24 / targetSdk 35）
├── skill/                           # AI Agent Skill 源码（SKILL.md + 5 册 references + scripts）
├── dist/                            # 便携 Skill 包（dist/yijing-divination-skill/）与本地构建发行目录
└── tests/                           # Node.js 原生 node:test 自动化测试套件
```

### 运行全套自动化验证测试

```bash
cd yijing-divination
npm test
npm run selfcheck
```

---

## 八、古礼原则与现代理性声明

- **传统占筮古礼四律**：**不诚不占**（诚心专念）、**不义不占**（合于道义法规）、**不疑不占**（决疑而占）、**一事不二占**（《周易·蒙》“初筮告，再三渎，渎则不告”）。
- **文化研究与理性决策边界声明**：本项目严格遵循《周易》《增删卜易》《卜筮正宗》《梅花易数》及现代天文历算规范构建，旨在传承中华传统易学文化、提供古典象数研习工具与多视角辅助决策框架。所有排盘与解卦内容**不构成医疗诊断、法律意见、金融投资建议或绝对宿命预言**；重大现实抉择请始终结合客观事实、科学依据与专业人士意见独立审慎判断。
