# Changelog / 版本演进日志

本项目遵循 [Semantic Versioning](https://semver.org/) 语义化版本规范，记录各核心里程碑的真实工程演进。

---

## [Unreleased] - 决策提案检索撤回、免验卦手动策略微调与全栈模块化重构

### Added — 决策提案多维搜索与一键撤回
- **个人与管理员双端提案检索**：`GET /api/strategy/optimizations`、`GET /api/admin/strategy/optimizations` 与离线 IndexedDB 均支持按关键词（提案 `#id`、摘要、理由、Diff 字段、举证卦号及管理员视角目标用户名/昵称）、状态（`applied`/`proposed`/`rolled_back`/`rejected`）、来源（`manual`/`ai`/`statistical`）与下发范围（`global_default`/`selected_users`/`all_users`）多维筛选，并提供「仅看可撤回」快捷切换与实时分状态计数。
- **个人提案一键撤回与管理员原子回退冲突明细**：新增 `POST /api/strategy/optimizations/:id/rollback` 及离线等价方法，支持已生效提案直接撤回恢复至父策略版本；管理员回退严格保持全有或全无原子校验，若任一目标版本已漂移则拒绝部分写入，并在 HTTP `409` 中返回结构化 `conflicts` 漂移清单（逐条标明目标账号、下发版本与当前版本）以弹窗呈现。

### Added — 免验卦样本可视化手动策略微调（个人 / 管理后台 / 离线 / CLI）
- **可复用可视化策略编辑器（`web/strategy-editor.js`）**：覆盖全部 `STRATEGY_BOUNDS` 参数（起卦默认流派/起卦法/真太阳时/子时换日/占类推荐、六爻 7 项权重与古籍口径、梅花 3 项权重与开关、周易古筮策略、AI 风格、重点模块标签与自定义经验准则增删），实时计算字段级 Diff 并前置拦截触碰古法铁律的条目。
- **个人与管理后台双端落地**：策略演进中心新增「手动微调」子页签（支持载入历史版本/出厂默认作为参考模板，无需任何验卦记录即可「保存并立即生效」或「生成待审阅提案」，并留存可搜索可撤回提案）；管理后台「选定样本决策更新」新增「基于验卦样本分析 / 手动策略微调（免验卦样本）」双模式切换，新增 `POST /api/strategy/manual`、`POST /api/admin/strategy/manual` 及 `PUT /api/strategy/current` `recordProposal` 支持。
- **CLI 增强（`src/cli.mjs`）**：新增 `--strategy-tune <JSON|@文件>`、`--proposals`（支持 `--search`/`--status`/`--source`/`--limit`）与 `--proposal-rollback <id>`。

### Changed & Fixed — 深层模块化重构与系统隐患修复
- **数据层与前端模块化拆分**：将 `src/db/database.mjs` 拆分为 `src/db/schema.mjs`、`src/db/strategy-repo.mjs`、`src/db/sync-repo.mjs` 与精简聚合层；将 `web/app.js` 拆分为 `web/strategy-editor.js`、`web/strategy-view.js` 与 `web/admin-view.js`（减少约 2,400 行单文件体量），并同步更新 PWA Service Worker 缓存清单至 `v8`。
- **系统缺陷修复**：修复 SQLite `LIKE` 查询未转义 `%`/`_`/`\` 通配符的问题；修复离线引擎 `web/offline-engine.js` 策略校验与后端 `defaultMethodByMode` / 清除占类推荐 / `customGuidelines` 护栏差异；新增起卦页策略参数自动联动同步（`syncCastDefaultsFromStrategy`），手动微调或撤回后立即刷新默认真太阳时、换日口径与推荐提示；补齐 `strategy.manual_tune`、`strategy.proposal_rollback`、`admin.strategy_manual` 审计动作元数据与移动端 0 横向溢出适配。

---

## [1.0.0] - 企业级全栈交付版

### Added — 企业级服务端安全加固、运维探针与生产部署
- **AES-256-GCM 静态密钥库（`src/server/crypto-vault.mjs`）**：配置 `YIJING_MASTER_KEY` 后，数据库持久化 `ai_configs.api_key` 自动经 `scrypt` 派生密钥与 12 字节随机 IV 加密为 `enc:v1:<iv>:<tag>:<cipher>`，并无缝向后兼容未加密历史明文记录。
- **零依赖滑动窗口限流器（`src/server/rate-limiter.mjs`）**：内置认证端点与普通 API 双级滑动窗口限流（含自动惰性过期桶清理），超限返回 `429 Too Many Requests` 与 `Retry-After` / `X-RateLimit-*` 响应头，支持参数化与环境变量覆盖。
- **企业安全响应头与链路追踪（`src/server.mjs`）**：全站统一注入 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy`、`Permissions-Policy` 与 `X-Request-Id`；新增 2 MB 请求体上限保护（`413 Payload Too Large`）、畸形 JSON `400` 校验、`YIJING_CORS_ORIGINS` 白名单控制与 `YIJING_TRUST_PROXY` 代理 IP 提取。
- **生产可观测性探针与能力协商**：新增 `GET /api/ready` 就绪探针，升级 `GET /api/health`（含版本、协议号、运行模式、运行时长、数据库与密钥库状态）与 `GET /api/meta`（新增 `serverVersion`、`protocolVersion: 2` 与 `capabilities` 能力矩阵）。
- **多设备会话治理与数据可携带权**：`sessions` 表幂等升级公开 `id`、`ip`、`user_agent`、`last_seen_at`；新增 `GET /api/auth/sessions`、`DELETE /api/auth/sessions/:id` 精准单设备吊销、`GET /api/account/export` 脱敏个人数据打包导出与后台定时过期会话清理。
- **全链路安全审计日志与管理员脱敏全站备份**：新增 `audit_logs` 表与索引，自动记录认证、改密、会话吊销、同步合并、用户治理、策略下发、全站备份与 Skill 装卸 16 类关键操作；新增 `GET /api/admin/audit-logs`、`GET /api/admin/backup` 及 CLI `--audit-logs` / `--backup` 运维命令。
- **双向同步协议 v2（`src/sync/sync-engine.mjs`）**：新增 `protocolVersion: 2` 协议协商、批量幂等合并明细报告（按实体统计 `accepted / unchanged / serverWins / pulled`）与网络抖动/429/5xx 指数退避自动重试。
- **优雅关闭与 WAL 落盘**：`server.close()` 与 `SIGTERM`/`SIGINT` 信号自动清理后台定时器、中断/收尾活跃 SSE 流并执行 `PRAGMA wal_checkpoint(TRUNCATE)` 后安全关闭 SQLite。
- **企业生产部署与合规套件**：新增多阶段非 root `Dockerfile`、生产加固 `docker-compose.yml`、`.dockerignore`、完整 `.env.example`、`deploy/nginx.conf.example`（含 SSE `proxy_buffering off`）、`LICENSE`（MIT）、`SECURITY.md`、`CHANGELOG.md` 与 `CONTRIBUTING.md`。

### Added — FlClash 风格现代界面、管理员 RBAC 与选定样本定向策略优化
- **管理员 RBAC 与数据治理**：新增管理员角色权限隔离、默认管理员引导与最后活跃管理员保护、CLI `--create-admin` / `--promote-admin`、全局概览 KPI、全站用户/卦录 CRUD 以及「选定用户/样本定向决策优化」引擎（支持 `global_default`、`selected_users`、`all_users` 三种下发范围与字段级 Diff 审阅）。
- **FlClash × 宣纸松烟 / 曜墨素银视觉体系**：全面重构左侧可折叠导航桌面壳、双主题高对比配色、Web 管理后台界面与全端 0 横向溢出响应式体验。

### Added — Tauri 2 原生跨平台桌面壳与四端 CI/CD 自动发布
- **Tauri 2 原生桌面壳（`packaging/tauri/`）**：集成系统原生 WebView、无边框窗口与中文菜单栏、系统托盘、单实例锁、`YIJING_READY` 随机端口握手与 `stdin-EOF` 3 秒防僵尸 Sidecar 守护机制，自动打包多分辨率 PNG/ICO/ICNS 图标。
- **四端自动发布流水线（`.github/workflows/`）**：配置三平台持续集成（`ci.yml`）与覆盖 Windows（NSIS/MSI）、macOS（ARM64/x64 DMG）、Linux（AppImage/DEB）、Android APK 与独立便携 Agent Skill 的一键发布流程（`release.yml`）。

### Added — 多租户账号、双向云同步、移动端离线与本机 Harness 一键安装
- **账号与多租户云同步**：引入 `scrypt` 随机盐密码哈希、SHA-256 会话表、本地数据一键并入账号（`claimLocalData`）与基于 `updated_at` 的 Last-Write-Wins 双向增量同步（含软删除墓碑传播与 API 密钥默认不同步红线）。
- **纯浏览器离线与移动端/PWA**：内置同源离线排盘引擎、IndexedDB 持久层、Service Worker 与移动端底部 5 格导航栏，配套原生 Android WebView APK 工程。
- **本机 AI Harness Skill 一键安装**：自动探测 Antigravity / Claude Code / Codex / Cursor / OpenClaw / Windsurf / Cline 等 9 大本机工具，支持图形界面与 CLI 一键打包安装、脱离原路径 `--selfcheck` 验证及安全卸载。

### Added — 零幻觉正统排盘内核、多服务商 AI 直解与策略自优化闭环
- **三大正统易学体系**：完整落地京房纳甲六爻、梅花易数（含「乾坤无互，互其变卦」）与周易古筮（五十策大衍 18 变与朱熹 0~6 爻变占七法），严守流派隔离。
- **天文级历法与古籍语料底座**：Meeus 太阳视黄经 24 节气精确交节、儒略日日干支、真太阳时均时差、1900–2100 闰月农历、完整 64 卦 384 爻经传原文与 6 大《增删卜易》《卜筮正宗》古例回归校验。
- **现代化多服务商 AI 直解与有界策略自优化**：原生支持 OpenAI 兼容 / Anthropic / Gemini / DeepSeek / 通义千问 / 智谱 / Kimi / Ollama 等接口、在线拉取模型列表、SSE 流式实时输出、同盘追问与基于验卦反馈的安全上下界裁剪优化器。
