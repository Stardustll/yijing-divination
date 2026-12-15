<div align="center">

<h1>
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/assets/banner-mobile-dark.svg" />
  <source media="(max-width: 600px) and (prefers-color-scheme: light)" srcset="docs/assets/banner-mobile-light.svg" />
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg" />
  <img alt="易道卷宗 · Yijing Divination" src="docs/assets/banner-light.svg" width="100%" />
</picture>
</h1>

<p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%3E%3D24-2B6B50?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24+" /></a>
  <a href="docker-compose.yml"><img src="https://img.shields.io/badge/Docker-Compose-2E5266?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose" /></a>
  <a href="packaging/tauri"><img src="https://img.shields.io/badge/Desktop-Tauri%202-2E5266?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" /></a>
  <a href="packaging/android"><img src="https://img.shields.io/badge/Android-APK%20%2F%20PWA-2B6B50?style=flat-square&logo=android&logoColor=white" alt="Android" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-1D1C1A?style=flat-square" alt="MIT" /></a>
</p>
<p>
  <a href="https://github.com/Stardustll/yijing-divination/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Stardustll/yijing-divination/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/Stardustll/yijing-divination/releases"><img src="https://img.shields.io/github/v/tag/Stardustll/yijing-divination?style=flat-square&label=tag" alt="Latest tag" /></a>
</p>

<p>
  <strong>六爻、梅花易数和周易古筮，排盘、查经和解卦都在同一个本地工作台完成。</strong><br />
  <sub>排盘、历法和经文都在本地算，离线可用；跨端同步和 AI 解卦按需开启。</sub>
</p>

<p>
  <a href="#screenshots">界面预览</a> &nbsp;·&nbsp;
  <a href="#features">功能</a> &nbsp;·&nbsp;
  <a href="#quick-start">快速开始</a> &nbsp;·&nbsp;
  <a href="#development">开发</a> &nbsp;·&nbsp;
  <a href="#docs">文档</a>
</p>

</div>

---

<a id="screenshots"></a>
## 界面预览

截图用的是默认的宣纸主题；曜墨主题放在最后，点开可看。

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <a href="docs/assets/preview-cast-light.webp"><img src="docs/assets/preview-cast-light.webp" alt="宣纸主题的起卦与排盘页面" width="100%" /></a>
      <br />
      <sub><strong>起卦与排盘</strong><br />手动录爻、三种排盘方式、真太阳时</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <a href="docs/assets/preview-admin-dashboard.webp"><img src="docs/assets/preview-admin-dashboard.webp" alt="管理后台的用户与策略管理页面" width="100%" /></a>
      <br />
      <sub><strong>管理后台</strong><br />用户、策略与操作审计</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center" valign="middle">
      <a href="docs/assets/preview-mobile-showcase.webp"><img src="docs/assets/preview-mobile-showcase.webp" alt="Android 与移动浏览器界面" width="34%" /></a>
      <br />
      <sub><strong>移动端</strong><br />手机上的排盘与卦录</sub>
    </td>
  </tr>
</table>

<details>
<summary><strong>看看曜墨主题下的解卦工作台</strong></summary>

<br />

<p align="center">
  <a href="docs/assets/preview-workbench-dark.webp"><img src="docs/assets/preview-workbench-dark.webp" alt="曜墨主题的排盘与解卦工作台" width="100%" /></a>
</p>
<p align="center"><sub>卦盘、经文和 AI 解读并排看；主题可在「宣纸 / 曜墨」之间切换。</sub></p>

</details>

---

<a id="features"></a>
## 功能

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/features-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/features-light.svg" />
  <img alt="功能卡片：三派排盘、天文历法、经文与古例、多端、账号同步、AI 解卦" src="docs/assets/cards/features-light.svg" width="100%" />
</picture>
</div>

- **三派排盘与引导**：京房纳甲六爻、梅花易数与周易古筮纯本地计算；内置 18 类问事精细分类、「自占 / 代占」区分与精简版小白友好验卦指南。
- **个性设置与多端**：支持「宣纸 / 曜墨」双主题、8 套古典预设或本地上传头像、按范围导出加密/明文备份；覆及 Web/PWA、Tauri 2 桌面端、Android APK、CLI 与 Agent Skill。
- **门禁、托管 AI 与后台**：9 大后台面板覆盖 RBAC、注册审核、邀请码、**强制登录门禁与限次访问码**、平台统一 AI 下发、系统公告、数据稽核、定向策略优化及带追踪 ID 的操作审计；全站备份自动脱敏。
- **模块化零依赖工程**：核心零第三方运行时依赖，服务端与前端按业务域模块化拆分；Docker 镜像以非 root 用户运行并持久化 `/data` 卷，CI 覆盖 Linux / Windows / macOS / Android。

<details>
<summary><strong>展开看每项能力的具体实现</strong></summary>

<br />

- **京房纳甲六爻**：摇钱或手动录爻，输出世应、纳甲、六亲、六神、旬空、月破、三合局及进退神，支持自占/代占取用区分。
- **梅花易数**：时间、数字或汉字笔画起卦，看本卦、互卦（含乾坤互变规则）、变卦与体用生克权衡。
- **周易古筮**：大衍十八变，按朱熹七法取占，附本变互错综、卦爻辞与《十翼》传文。
- **历法**：Meeus 太阳视黄经算二十四节气，立春换年、交节换月；真太阳时含经度差与均时差；支持早/晚子时两种换日口径。
- **经文与分类**：64 卦 384 爻、彖传、大象、纳甲装卦数据全部内置；支持 18 类精细问事分类（含综合/其他）及自动识别，并配有清晰度提示与小白 3 步验卦复盘。
- **多端与离线**：浏览器 / PWA（Service Worker `v24`，不预缓存动态权限数据）、Tauri 2 桌面端（系统 WebView + Node sidecar）、Android WebView（原生文件选择与 SAF 导出）、CLI 与 Agent Skill。
- **账号与门禁**：开放/审核/邀请/关闭 5 种注册策略、个人邀请码与头像自定义（8 种预设 + 160×160 画布安全上传）；支持**强制登录访问门禁**与**限次访问码**（访客会话独立沙箱隔离，到期或注销自动销毁）。
- **同步与备份**：Last-Write-Wins 增量合并，删除走墓碑，重复请求幂等；AI 配置连同 API Key 加密同步（首次全量、后续增量），登录时支持一次冲突决策。
- **AI 与托管**：支持平台统一托管 AI 下发（含并发槽位与权限守卫）或用户自配（DeepSeek / OpenAI / Gemini / Claude / 通义千问 / 智谱 / Kimi / Ollama 等 SSE 流式输出），支持同盘追问与人工/样本定向策略演进。
- **密钥与安全**：主密钥配合宿主密钥环与 `AES-256-GCM` 静态加密（`ai_configs.api_key` 与 `sync_state.auth_token`）；列表与默认备份只返回掩码，明文导出需显式确认与令牌/回环校验；管理员不可读取用户私有配置。

</details>


规则出处和公式推导见 [研究文档](research/classical-books-and-rules.md)。

---

<a id="quick-start"></a>
## 快速开始

需要 Node.js 24 或更高版本。Docker 镜像已经内置 Node，不需要在宿主机安装 Node。

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>本地运行</h3>
      <p><code>npm start</code></p>
      <p>打开 <code>http://127.0.0.1:3864</code>，数据写入 <code>data/yijing.db</code>。</p>
    </td>
    <td width="50%" valign="top">
      <h3>Docker</h3>
      <p><code>cp .env.example .env</code><br /><code>docker compose up -d</code></p>
      <p>先在 <code>.env</code> 里填一个至少 12 位的 <code>YIJING_ADMIN_PASSWORD</code>。镜像地址：<code>stardustll/yijing-divination</code>。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>桌面端</h3>
      <p><code>npm run desktop</code></p>
      <p>轻量启动器，不需要 Rust。Tauri 2 版见 <a href="docs/usage.md#quick-start">快速开始</a>。</p>
    </td>
    <td width="50%" valign="top">
      <h3>离线静态版</h3>
      <p><code>npm run build:offline</code></p>
      <p>输出到 <code>dist/web-offline/</code>，用 IndexedDB 存数据，可放到任意静态服务器。</p>
    </td>
  </tr>
</table>

从源码开始使用：

```sh
git clone https://github.com/Stardustll/yijing-divination.git
cd yijing-divination
npm start
```

启动后打开 `http://127.0.0.1:3864`，可以直接起卦、查经和保存本机卦录；AI 解卦需要先在设置中添加服务商和 API Key。需要登录、多设备同步或远程访问时，再按[部署说明](docs/usage.md#deployment)配置云端服务。Compose 默认只向本机发布端口；需要局域网访问时，把 `.env` 中的 `HOST` 改为 `0.0.0.0`，然后执行 `docker compose up -d --force-recreate`。

环境变量、数据目录、备份方式和同步限制统一写在 [docs/usage.md](docs/usage.md#env)。

> 跨端同步会把 AI 配置和 API Key 一起发到服务器，公网部署请使用 HTTPS。

---

<a id="development"></a>
## 开发

```sh
npm test            # 全部单元与集成测试
npm run selfcheck   # 历法、概率与古例自检
```

其他常用脚本：

| 命令 | 作用 |
| :--- | :--- |
| `npm run cli -- --help` | 命令行排盘、查经、验卦、运维（含门禁/访问码） |
| `npm run build:offline` | 构建纯静态离线版到 `dist/web-offline/` |
| `npm run build:android-assets` | 同步离线前端资源到 Android 工程 |
| `npm run desktop` | 轻量桌面启动器（不需要 Rust） |
| `npm run desktop:tauri` | Tauri 2 桌面端开发模式 |
| `npm run build:release -- --target win-x64` | 按目标平台打包（`win-x64` / `macos-arm64` / `macos-x64` / `linux-x64` / `skill`） |
| `npm run check:skill-bundle` | 打包并校验 `dist/yijing-divination-skill` 是否与仓库一致 |
| `npm run install-skill` | 打包并安装 Agent Skill 到已检测的工具 |

要求：

- Node `>= 24`，主程序不允许引入第三方运行时依赖。
- 顶层函数写 JSDoc；前端保持原生 HTML/CSS/ESM，不引入构建步骤。
- 改动 `packaging/tauri/` 时需要 Rust stable，并额外跑 `cargo test`。

提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

<a id="docs"></a>
## 文档

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/usage.md"><strong>使用与部署</strong></a><br />
      <sub>运行方式、环境变量、HTTP API、发行包、目录结构</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/acceptance.md"><strong>发布验收</strong></a><br />
      <sub>Docker、Windows 安装包、Android 真机的验收步骤</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/release-policy.md"><strong>发布规则</strong></a><br />
      <sub>标签、版本号、签名与草稿发布规则</sub>
    </td>
    <td width="50%" valign="top">
      <a href="SECURITY.md"><strong>安全策略</strong></a><br />
      <sub>鉴权、加密、多租户边界与生产部署清单</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="CONTRIBUTING.md"><strong>贡献指南</strong></a><br />
      <sub>环境准备、古法约束、代码风格与提交前检查</sub>
    </td>
    <td width="50%" valign="top">
      <a href="CHANGELOG.md"><strong>变更日志</strong></a><br />
      <sub>各版本的改动记录</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="research/classical-books-and-rules.md"><strong>典籍与算法</strong></a><br />
      <sub>经文版本、排盘规则、概率分布与古例依据</sub>
    </td>
    <td width="50%" valign="top">
      <a href="research/online-skills-and-projects.md"><strong>生态调研</strong></a><br />
      <sub>同类开源项目与 Agent Skill 的横向调研</sub>
    </td>
  </tr>
</table>

发行包下载和 CI/CD 说明见 [docs/usage.md#downloads](docs/usage.md#downloads)。

<details>
<summary><strong>项目结构</strong></summary>

```text
yijing-divination/
├── src/
│   ├── core/          # 历法、起卦、六爻、梅花、周易计算核与问事分类
│   ├── data/          # 64 卦经文、纳甲、干支等静态数据
│   ├── db/            # SQLite 数据层（Schema v5、多租户、审计、同步、访问码）
│   ├── ai/            # 多服务商调用、解卦提示词、策略优化
│   ├── auth/          # scrypt 密码哈希、会话与头像校验
│   ├── server/        # 路由分域（auth / ai-strategy / admin）、密钥加密、限流、模式
│   ├── sync/          # 跨端增量同步
│   ├── installer/     # 本机 AI 工具探测与 Skill 安装
│   ├── cli.mjs        # 命令行入口（含运维与门禁指令）
│   └── server.mjs     # HTTP / SSE 入口、安全中间件与静态分发
├── web/               # 模块化原生前端工作台（workbench/ledger/strategy/admin/skill + PWA sw.js）
├── packaging/
│   ├── tauri/         # Tauri 2 桌面壳
│   ├── android/       # Android WebView 工程
│   ├── desktop/       # 轻量桌面启动器
│   └── scripts/       # 离线包、安装包与发布构建
├── skill/             # Agent Skill 源码与古籍参考
├── docs/              # 使用、验收、发布文档与图片资源
├── research/          # 典籍考据与生态调研
└── tests/             # node:test 测试
```

</details>

---

<div align="center">

[贡献指南](CONTRIBUTING.md) &nbsp;·&nbsp;
[变更日志](CHANGELOG.md) &nbsp;·&nbsp;
[安全策略](SECURITY.md) &nbsp;·&nbsp;
[MIT 许可证](LICENSE)

<sub>排盘与解读用于易学文化学习和个人记录，不替代专业意见。</sub>

</div>
