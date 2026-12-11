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

c c c
- **设置页**：主题切换、AI 配置入口、运行模式、数据存储与版本信息；登录和账号中心通过顶部账号按钮单独打开。
- **管理后台**：RBAC、用户审核、邀请码、封禁与强踢会话；操作审计带来源 IP 和 `X-Request-Id`；全站备份自动脱敏。
- **工程**：主程序没有 npm 依赖；镜像非 root 并带健康探针，Compose 额外启用只读根文件系统、`cap_drop: ALL`；CI 覆盖 Linux / Windows / macOS / Android。

规则出处和公式推导见 [研究文档](research/classical-books-and-rules.md)。

<details>
<summary><strong>展开看每项能力的具体实现</strong></summary>

<br />

- **京房纳甲六爻**：摇钱或手动录爻，输出世应、纳甲、六亲、六神、旬空、月破。
- **梅花易数**：时间、数字或汉字笔画起卦，看本卦、互卦、变卦与体用生克。
- **周易古筮**：大衍十八变，按朱熹七法取占，附卦爻辞与《十翼》传文。
- **历法**：Meeus 太阳视黄经算二十四节气，立春换年、交节换月；真太阳时含经度差与均时差；支持早/晚子时两种换日口径。
- **经文**：64 卦 384 爻、彖传、大象、纳甲装卦数据全部内置，程序运行中不会修改原典。
- **多端**：浏览器 / PWA、Tauri 2 桌面端（系统 WebView + Node sidecar）、Android WebView、CLI 与 Agent Skill。
- **账号**：注册策略管理，可个人签发邀请码。
- **同步**：Last-Write-Wins 增量合并，删除走墓碑，重复请求幂等；AI 配置连同 API Key 一起同步：首次全量补齐，之后只传变更；服务端收到后加密入库。登录时自动合并本机与云端数据，冲突可一次性选择保留云端或本机。
- **AI**：DeepSeek、OpenAI、Gemini、Claude、通义千问、智谱、Kimi、Ollama 及任意 OpenAI 兼容接口，SSE 流式输出，可同盘追问。
- **密钥**：API Key 同步写入服务端时用 `AES-256-GCM` 加密，主密钥首次启动自动生成；列表、导出和备份只返回掩码，管理员看不到用户私有配置。

</details>

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/stats-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/stats-light.svg" />
  <img alt="项目概览：零 npm 依赖、15 项自检、384 爻内置、6 个古例回归；技术栈 Node 24、SQLite、Tauri 2、Docker、Android、node:test" src="docs/assets/cards/stats-light.svg" width="100%" />
</picture>
</div>

规则出处和公式推导见 [研究文档](research/classical-books-and-rules.md)。

---

<a id="quick-start"></a>
## 快速开始

需要 Node.js 24 或更高版本。

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>本地运行</h3>
      <p><code>npm start</code></p>
      <p>打开 <code>http://127.0.0.1:3864</code>。主程序不需要 <code>npm install</code>，数据写入 <code>data/yijing.db</code>。</p>
    </td>
    <td width="50%" valign="top">
      <h3>Docker</h3>
      <p><code>cp .env.example .env</code><br /><code>docker compose up -d --build</code></p>
      <p>先在 <code>.env</code> 里填一个至少 12 位的 <code>YIJING_ADMIN_PASSWORD</code>。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>桌面端</h3>
      <p><code>npm run desktop</code></p>
      <p>轻量启动器，不需要 Rust。Tauri 2 版见 <a href="docs/usage.md#quick-start">运行方式</a>。</p>
    </td>
    <td width="50%" valign="top">
      <h3>离线静态版</h3>
      <p><code>npm run build:offline</code></p>
      <p>输出到 <code>dist/web-offline/</code>，用 IndexedDB 存数据，可放到任意静态服务器。</p>
    </td>
  </tr>
</table>

手写克隆命令：

```sh
git clone https://github.com/Stardustll/yijing-divination.git
cd yijing-divination && npm start
```

Compose 默认把端口发布到 `127.0.0.1`，只有本机能访问。需要局域网访问时，在 `.env` 里把 `HOST` 改成 `0.0.0.0` 再重建容器。

### 环境变量

Docker 部署常用这几个，其余都有默认值：

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Compose 宿主机发布地址；容器内固定监听 `0.0.0.0` |
| `PORT` | `3864` | Compose 宿主机发布端口；容器内端口固定 `3864` |
| `YIJING_TRUST_PROXY` | `0` | 在 Nginx / Caddy / Traefik 后面设为 `1`，否则保持 `0` |
| `YIJING_ADMIN_PASSWORD` | 必填 | 初始管理员密码，至少 12 位；cloud-server 每次启动都会校验，初始化后也别删。本地/桌面不设则不会自动建管理员 |
| `YIJING_MASTER_KEY` | 可选 | 外部主密钥，仅用于迁移或恢复；留空则自动生成 |

限流、CORS、运行模式等变量见 [docs/usage.md](docs/usage.md#env)。

> 自动生成的主密钥保存在数据库同目录（Docker 为 `/data/.yijing-keyring.key`）；本地和桌面版同样会生成 `.yijing-keyring.key`。备份时要和数据库一起保留，丢了它，已加密的 AI Key 就解不开了。

> 跨端同步会把 AI 配置和 API Key 一起发到你的服务器，公网部署请务必走 HTTPS。

---

<a id="development"></a>
## 开发

```sh
npm test            # 全部单元与集成测试
npm run selfcheck   # 15 项历法、概率与古例自检
```

其他常用脚本：

| 命令 | 作用 |
| :--- | :--- |
| `npm run cli -- --help` | 命令行排盘、查经、验卦、运维 |
| `npm run build:offline` | 构建纯静态离线版到 `dist/web-offline/` |
| `npm run desktop` | 轻量桌面启动器（不需要 Rust） |
| `npm run desktop:tauri` | Tauri 2 桌面端开发模式 |
| `npm run build:release -- --target win-x64` | 按目标平台打包（`win-x64` / `macos-arm64` / `macos-x64` / `linux-x64` / `skill`） |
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
│   ├── core/          # 历法、起卦、六爻、梅花、周易计算核
│   ├── data/          # 64 卦经文、纳甲、干支等静态数据
│   ├── db/            # SQLite 数据层（多租户、审计、同步、策略）
│   ├── ai/            # 多服务商调用、解卦提示词、策略优化
│   ├── auth/          # scrypt 密码哈希与会话
│   ├── server/        # 密钥加密、限流、运行模式
│   ├── sync/          # 跨端增量同步
│   ├── installer/     # 本机 AI 工具探测与 Skill 安装
│   ├── cli.mjs        # 命令行入口
│   └── server.mjs     # HTTP / SSE 服务
├── web/               # 前端工作台（原生 HTML/CSS/ESM + PWA）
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
