# 易道卷宗

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg" />
  <img alt="易道卷宗 · Yijing Divination" src="docs/assets/banner-light.svg" width="100%" />
</picture>

<strong>京房六爻 · 梅花易数 · 周易古筮</strong>

用同一套排盘规则在浏览器、桌面或手机上起卦、查经文、记验卦。排盘可离线运行，账号同步与 AI 解读按需配置。

[本机运行](#quick-start) · [实机截图](#screenshots) · [多端连接](#connect) · [部署与安全](docs/usage.md#enterprise) · [发行包说明](docs/usage.md#downloads)

</div>

<a id="quick-start"></a>
## 先在本机运行

需要 **Node.js 24 或更高版本**。在仓库根目录运行，无需安装 npm 依赖：

```sh
npm start
```

打开 <http://127.0.0.1:3864>。首次联调时，访问 [就绪检查](http://127.0.0.1:3864/api/ready)，确认返回 JSON 且 `ready` 为 `true`；返回网页首页并不代表 API 可用。

<a id="connect"></a>
## 客户端该连哪个地址？

| 入口 | 数据和请求去哪里 | 如何连接 |
| --- | --- | --- |
| 浏览器访问 Node 服务 | 当前站点的 `/api/*` | 直接打开服务地址，无需另填 API 地址。 |
| Android APK / 静态离线版 | 本机 IndexedDB；配置云端后可登录同步 | 构建资源时运行 `npm run build:android-assets -- --cloud-url https://yijing.example.com`；静态版将脚本名换为 `build:offline`。 |
| Tauri 桌面版 | 随应用启动的本地 Node 服务与 SQLite | 打包前运行 `npm run desktop:tauri:prepare -- --cloud-url https://yijing.example.com`，再按[桌面构建说明](docs/usage.md#quick-start)打包。 |
| Docker + Nginx | 宿主机回环端口 → 容器内 `3864` | 先按[部署说明](docs/usage.md#quick-start)配置管理员密码和主密钥。外部客户端使用反代的 HTTPS 地址。 |

将示例域名换成设备可达的**服务根地址**，不要附加 `/api`。手机上的 `127.0.0.1` 指手机自身。静态客户端请通过 HTTP(S) 提供，不要直接双击 HTML。单独托管静态版时，把网页来源（协议、域名和端口）加入服务端 `YIJING_CORS_ORIGINS`。未绑定云端时，离线排盘不需要账号。

---

### 验证连接

从**客户端所在设备**访问服务根地址下的 `/api/health`：应收到 JSON，其中 `service` 为 `yijing-divination` 且 `ok` 为 `true`。如果看到首页，检查反向代理是否把 `/api/*` 也交给了静态页面的回退规则。

- **不想上传数据？** Android 和静态 Web 在本机 IndexedDB 排盘；未配置云端也可使用。登录后，浏览器按服务地址和用户区分本地记录。访客记录（含旧版未分账号的缓存）不会自动导入，确认归属后再勾选合并。
- **想验证同步？** 在测试账号新建一条有特定标题的卦录，在另一端登录同一服务、同一账号，打开卦簿查找它。仅探针成功不代表账号同步成功。
- **生产部署？** 云端模式（含 Compose）要求设置至少 12 位的管理员初始密码和数据库加密密钥 `YIJING_MASTER_KEY`。两者请独立生成；升级已有部署时，请保留原加密密钥。仅在后端只能经可信反代访问时才开启 `YIJING_TRUST_PROXY`。见[环境变量模板](.env.example)及 [Nginx 示例](deploy/nginx.conf.example)。

<a id="screenshots"></a>
## 界面预览

| 起卦 · 明色 | 解卦工作台 · 暗色 |
| :---: | :---: |
| ![手动录爻与排盘设置](docs/assets/preview-cast-light.png) | ![卦象与解读工作台](docs/assets/preview-workbench-dark.png) |

[查看移动端界面](docs/assets/preview-mobile-showcase.png) · [查看管理后台](docs/assets/preview-admin-dashboard.png)

## 从哪儿继续？

| 想做什么 | 入口 |
| --- | --- |
| 理解三种排盘方法及其典籍依据 | [古籍与规则](research/classical-books-and-rules.md) |
| 查 CLI 命令、运行桌面端、用 Docker 部署 | [使用与部署手册](docs/usage.md#quick-start) |
| 管理账号和邀请，查询 REST / SSE 接口 | [账号、配置与接口参考](docs/usage.md#enterprise) |
| 在本机工具中安装 Agent Skill | [安装指南](docs/usage.md#agent-skill) |
| 验证容器持久化、Windows 安装包与 Android 真机 | [发布验收步骤](docs/acceptance.md) |
| 获取构建说明或参与开发 | [发行产物](docs/usage.md#downloads) · [贡献指南](CONTRIBUTING.md) · [变更日志](CHANGELOG.md) |

开发自检：在仓库根目录运行 `npm test` 和 `npm run selfcheck`。项目采用 [MIT 许可证](LICENSE)；安全问题请参阅[安全策略](SECURITY.md)。

排盘与解读用于传统文化研习，不替代专业医疗、法律或投资意见。
