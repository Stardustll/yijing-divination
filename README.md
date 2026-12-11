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

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <a href="docs/assets/preview-cast-light.png"><img src="docs/assets/preview-cast-light.png" alt="宣纸主题的起卦与排盘页面" width="100%" /></a>
      <br />
      <sub><strong>起卦与排盘</strong><br />手动录爻、三种排盘方式、真太阳时</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <a href="docs/assets/preview-workbench-dark.png"><img src="docs/assets/preview-workbench-dark.png" alt="曜墨主题的排盘与解卦工作台" width="100%" /></a>
      <br />
      <sub><strong>解卦工作台</strong><br />卦盘、经文和 AI 解读并排看</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="middle">
      <a href="docs/assets/preview-admin-dashboard.png"><img src="docs/assets/preview-admin-dashboard.png" alt="管理后台的用户与策略管理页面" width="100%" /></a>
      <br />
      <sub><strong>管理后台</strong><br />用户、策略与操作审计</sub>
    </td>
    <td width="50%" align="center" valign="middle">
      <a href="docs/assets/preview-mobile-showcase.png"><img src="docs/assets/preview-mobile-showcase.png" alt="Android 与移动浏览器界面" width="34%" /></a>
      <br />
      <sub><strong>移动端</strong><br />手机上的排盘与卦录</sub>
    </td>
  </tr>
</table>

---

<a id="features"></a>
## 功能

**排盘**

- 京房纳甲六爻：模拟摇钱或手动录爻，输出世应、纳甲、六亲、六神、旬空、月破。
- 梅花易数：按时间、数字或汉字笔画起卦，看本卦、互卦、变卦与体用生克。
- 周易古筮：大衍筮法十八变，按朱熹七法取占，附卦爻辞与《十翼》传文。

**历法与经文**

- Meeus 太阳视黄经算法计算二十四节气，立春换年、交节换月。
- 真太阳时（经度差 + 均时差）、早/晚子时两种换日口径。
- 1900–2100 年农历与闰月换算。
- 64 卦 384 爻经文、彖传、大象、纳甲装卦数据全部内置，程序运行中不会修改原典数据。

**多端**

- 浏览器与 PWA：连服务端时用 SQLite，纯静态离线版用 IndexedDB。
- Tauri 2 桌面端：系统 WebView + 内置 Node sidecar，支持 Windows / macOS / Linux。
- Android：Kotlin + WebView 工程，可离线排盘，联网后双向同步。
- CLI 与 AI Agent Skill：终端排盘、验卦，安装到本机已检测到的 AI 工具（见 [Harness 列表](docs/usage.md#agent-skill)）。

**账号与同步**

- 多租户隔离，卦录按 `owner_id` 归属，跨用户访问一律返回 404。
- 注册策略五档（`open` / `approval` / `invite_only` / `invite_or_approval` / `closed`），支持个人签发邀请码。
- 增量同步按 Last-Write-Wins 合并，删除走墓碑，重复请求幂等。
- AI 配置只同步元数据，API Key 不上传、不下发。

**AI 解卦**

- 支持 DeepSeek、OpenAI、Gemini、Claude、通义千问、智谱、Kimi、Ollama 和任意 OpenAI 兼容接口。
- SSE 流式输出，同一盘可继续追问；在线拉取模型列表、测试连通性。
- API Key 以 AES-256-GCM 加密存库，主密钥首次启动自动生成。
- 用户可以用验卦结果微调策略，管理员可以下发全局策略，但看不到用户的私有配置。

**管理后台**

- RBAC 分权、用户审核、封禁与强踢会话、全站数据管理。
- 操作审计（登录、改密、同步、导出、策略下发等），含来源 IP 与 `X-Request-Id`。
- 全站备份自动脱敏，导出不含密码哈希、会话令牌和明文 Key。

**工程**

- 主程序没有 npm 依赖，只用 Node 24 内置模块（`node:sqlite` / `node:crypto` / `node:test`）。
- 镜像以非 root 用户运行并带健康探针；Compose 另外启用只读根文件系统、`cap_drop: ALL` 和 `no-new-privileges`。
- CI 覆盖 Linux / Windows / macOS / Android，发布产物附 `SHA256SUMS.txt`。

规则出处和公式推导见 [研究文档](research/classical-books-and-rules.md)。

---

<a id="quick-start"></a>
## 快速开始

需要 Node.js 24 或更高版本。

```sh
git clone https://github.com/Stardustll/yijing-divination.git
cd yijing-divination
npm start
```

打开 <http://127.0.0.1:3864>。主程序没有 npm 依赖，不需要 `npm install`；数据默认写入 `./data/yijing.db`。

Docker 部署：

```sh
cp .env.example .env          # 填一个至少 12 位的 YIJING_ADMIN_PASSWORD
docker compose up -d --build
```

Compose 默认把端口发布到 `127.0.0.1`，只有本机能访问。需要局域网访问时，在 `.env` 里把 `HOST` 改成 `0.0.0.0` 再重建容器。

### 环境变量

Docker 部署常用这几个，其余都有默认值：

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Compose 宿主机发布地址；容器内固定监听 `0.0.0.0` |
| `PORT` | `3864` | Compose 宿主机发布端口；容器内端口固定 `3864` |
| `YIJING_TRUST_PROXY` | `0` | 在 Nginx / Caddy / Traefik 后面设为 `1`，否则保持 `0` |
| `YIJING_ADMIN_PASSWORD` | 必填 | 初始管理员密码，至少 12 位；cloud-server 每次启动都会校验，初始化后也别删 |
| `YIJING_MASTER_KEY` | 可选 | 外部主密钥，仅用于迁移或恢复；留空则自动生成 |

限流、CORS、运行模式等变量见 [docs/usage.md](docs/usage.md#env)。

> 自动生成的主密钥保存在数据库同目录（Docker 为 `/data/.yijing-keyring.key`），备份时要和数据库一起保留。丢了它，已加密的 AI Key 就解不开了。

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

| 文档 | 内容 |
| :--- | :--- |
| [使用与部署](docs/usage.md) | 五种运行方式、环境变量、HTTP API、发行包、目录结构 |
| [发布验收](docs/acceptance.md) | Docker、Windows 安装包、Android 真机的验收步骤 |
| [发布规则](docs/release-policy.md) | 标签、版本号、签名与草稿发布规则 |
| [安全策略](SECURITY.md) | 鉴权、加密、多租户边界与生产部署清单 |
| [贡献指南](CONTRIBUTING.md) | 环境准备、古法约束、代码风格与提交前检查 |
| [变更日志](CHANGELOG.md) | 各版本的改动记录 |
| [典籍与算法](research/classical-books-and-rules.md) | 经文版本、排盘规则、概率分布与古例依据 |
| [生态调研](research/online-skills-and-projects.md) | 同类开源项目与 Agent Skill 的横向调研 |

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
