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
  <a href="#quick-start"><img src="https://img.shields.io/badge/Node.js-%3E%3D24.0-2B6B50?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24+" /></a>
  <a href="docs/usage.md#quick-start"><img src="https://img.shields.io/badge/Desktop-Tauri_2.0-2E5266?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2 desktop app" /></a>
  <a href="#connect"><img src="https://img.shields.io/badge/Mobile-Android_APK_%7C_PWA-2B6B50?style=flat-square&logo=android&logoColor=white" alt="Android APK and PWA" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-1D1C1A?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <strong>六爻、梅花易数和周易古筮，放在一个工作台里。</strong><br />
  <sub>在浏览器、桌面或手机上起卦、查经文、记录验卦。排盘可离线使用；账号同步和 AI 解读按需配置。</sub>
</p>

<p>
  <a href="#screenshots">界面预览</a> &nbsp;·&nbsp;
  <a href="#features">排盘方式</a> &nbsp;·&nbsp;
  <a href="#quick-start">快速开始</a> &nbsp;·&nbsp;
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
      <sub><strong>起卦与排盘</strong><br />手动录爻、三种排盘方式与真太阳时设置</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <a href="docs/assets/preview-workbench-dark.png"><img src="docs/assets/preview-workbench-dark.png" alt="曜墨主题的排盘与解卦工作台" width="100%" /></a>
      <br />
      <sub><strong>解卦工作台</strong><br />并排查看卦盘、经文和 AI 解读</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="middle">
      <a href="docs/assets/preview-admin-dashboard.png"><img src="docs/assets/preview-admin-dashboard.png" alt="管理后台的用户与策略管理页面" width="100%" /></a>
      <br />
      <sub><strong>管理后台</strong><br />用户、策略与操作记录</sub>
    </td>
    <td width="50%" align="center" valign="middle">
      <a href="docs/assets/preview-mobile-showcase.png"><img src="docs/assets/preview-mobile-showcase.png" alt="Android 与移动浏览器界面" width="34%" /></a>
      <br />
      <sub><strong>移动端</strong><br />手机屏幕上的排盘与卦录</sub>
    </td>
  </tr>
</table>

---

<a id="features"></a>
## 排盘方式与功能

<div align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/assets/feature-cards-mobile-dark.svg" />
    <source media="(max-width: 600px) and (prefers-color-scheme: light)" srcset="docs/assets/feature-cards-mobile-light.svg" />
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/feature-cards-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/feature-cards-light.svg" />
    <img alt="排盘方式、历法计算、本地使用、AI 解读与账号功能" src="docs/assets/feature-cards-light.svg" width="100%" />
  </picture>
</div>

- **京房纳甲六爻**：模拟摇钱或手动录爻，查看世应、纳甲、六亲、六神等信息。
- **梅花易数**：按时间、数字或汉字笔画起卦，查看本卦、互卦、变卦和体用关系。
- **周易古筮**：按大衍筮法模拟十八变，并查阅卦爻辞与《十翼》传文。

规则出处与计算说明见[典籍与算法规范](research/classical-books-and-rules.md)。

---

<a id="quick-start"></a>
## 快速开始

需要 Node.js 24 或更高版本。在仓库根目录启动服务：

```sh
npm start
```

浏览器打开 <http://127.0.0.1:3864>。主程序不需要安装第三方 npm 依赖。

<details>
<summary><strong>自检、测试与命令行</strong></summary>

```sh
npm run selfcheck && npm test
```

查看已应用的策略提案：

```sh
node src/cli.mjs --proposals --status applied
```

CLI 还支持查经、排盘、保存卦录、验卦和策略调整。详见[命令行说明](docs/usage.md#quick-start)。

</details>

---

<a id="connect"></a>
## 多端使用

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>浏览器与 PWA</h3>
      <p>连接 Node 服务时使用服务端 SQLite；静态离线版使用浏览器本机的 IndexedDB。</p>
    </td>
    <td width="50%" valign="top">
      <h3>Android</h3>
      <p>项目提供 Android WebView 工程，可按<a href="docs/usage.md#quick-start">构建说明</a>生成 APK。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Tauri 桌面版</h3>
      <p>桌面端通过本地 Node Sidecar 与 SQLite 运行。构建步骤见<a href="docs/usage.md#quick-start">桌面端说明</a>。</p>
    </td>
    <td width="50%" valign="top">
      <h3>云端部署</h3>
      <p>可使用 Docker Compose 和 Nginx。配置管理员密码及 <code>YIJING_MASTER_KEY</code> 后，再启用账号同步。</p>
    </td>
  </tr>
</table>

<p>本地排盘不需要登录。跨端同步和 AI 解读需要配置相应服务；使用外部 AI 服务时，卦例内容会按所选服务商的配置发送。</p>

<details>
<summary><strong>连接与部署说明</strong></summary>

<ul>
  <li>手机上的 <code>127.0.0.1</code> 指向手机本身。移动端应使用手机可访问的服务根地址，不要在地址后追加 <code>/api</code>。</li>
  <li>独立托管的静态前端应通过 HTTP(S) 提供；若与 API 不同源，请将前端来源加入 <code>YIJING_CORS_ORIGINS</code>。</li>
  <li>升级已有云端部署时保留原来的 <code>YIJING_MASTER_KEY</code>。仅当服务位于可信反向代理之后时，才启用 <code>YIJING_TRUST_PROXY</code>。</li>
  <li>访客记录不会自动上传。登录后，浏览器按服务地址和用户区分本地缓存；合并记录前请先确认数据归属。</li>
</ul>

<p>配置文件见 <a href=".env.example">环境变量模板</a> 和 <a href="deploy/nginx.conf.example">Nginx 示例</a>。完整步骤见<a href="docs/usage.md#enterprise">部署手册</a>。</p>
</details>

---

<a id="architecture"></a>
## 工作原理

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/assets/cards/architecture-mobile-dark.svg" />
  <source media="(max-width: 600px) and (prefers-color-scheme: light)" srcset="docs/assets/cards/architecture-mobile-light.svg" />
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/architecture-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/architecture-light.svg" />
  <img alt="客户端、本地排盘与数据存储结构图" src="docs/assets/cards/architecture-light.svg" width="100%" />
</picture>

排盘可在本机运行。登录同步和 AI 解读属于可选服务，按需配置。

---

<a id="docs"></a>
## 文档

<p align="center">
  <a href="docs/usage.md#quick-start"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/pin-usage-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/pin-usage-light.svg" /><img alt="使用与构建手册" src="docs/assets/cards/pin-usage-light.svg" width="400" /></picture></a>&nbsp;<a href="research/classical-books-and-rules.md"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/pin-classics-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/pin-classics-light.svg" /><img alt="典籍与排盘规则" src="docs/assets/cards/pin-classics-light.svg" width="400" /></picture></a>
</p>
<p align="center">
  <a href="docs/usage.md#enterprise"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/pin-enterprise-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/pin-enterprise-light.svg" /><img alt="部署与账号管理" src="docs/assets/cards/pin-enterprise-light.svg" width="400" /></picture></a>&nbsp;<a href="docs/usage.md#agent-skill"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/pin-skill-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/pin-skill-light.svg" /><img alt="Agent Skill 安装指南" src="docs/assets/cards/pin-skill-light.svg" width="400" /></picture></a>
</p>
<p align="center">
  <a href="docs/acceptance.md"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/pin-acceptance-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/pin-acceptance-light.svg" /><img alt="发布与验收清单" src="docs/assets/cards/pin-acceptance-light.svg" width="400" /></picture></a>&nbsp;<a href="research/online-skills-and-projects.md"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/cards/pin-research-dark.svg" /><source media="(prefers-color-scheme: light)" srcset="docs/assets/cards/pin-research-light.svg" /><img alt="开源项目调研" src="docs/assets/cards/pin-research-light.svg" width="400" /></picture></a>
</p>

[发行包说明](docs/usage.md#downloads)

---

<div align="center">

[贡献指南](CONTRIBUTING.md) &nbsp;·&nbsp;
[变更日志](CHANGELOG.md) &nbsp;·&nbsp;
[安全策略](SECURITY.md) &nbsp;·&nbsp;
[MIT 许可证](LICENSE)

<sub>排盘与解读用于易学文化学习和个人记录，不替代专业意见。</sub>

</div>
