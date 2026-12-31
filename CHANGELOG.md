# Changelog

版本号遵循 [Semantic Versioning](https://semver.org/)。这里记录每个版本的改动，格式参考 Keep a Changelog。未发布的改动先放在 `Unreleased`，正式发布时再归入对应版本。

---

## [Unreleased]

---

## [2.3.0] - 2026-12-31

---

### 新增

- **双规格 3x 高清排盘分享图**：卦盘图表导出弹窗支持「标准卡片（含三派排盘参数）」与「完整长图（含爻辞、变卦、错综互交对照及全部典籍原文）」两种规格，统一 3x HiDPI PNG 渲染与一键下载/复制。
- **工作台导出文件弹窗**：顶栏「导出 MD」与「卷宗 HTML」合并为单个「导出文件」按钮，弹窗内可切换 Markdown 报告或古典卷宗 HTML，支持一键下载或直接复制 Markdown。
- **主题直选浮窗与键盘导航**：主题选择改为浮窗直选，支持方向键导航、回车确认与触摸/点击外部关闭。
- **起卦偏好持久化**：起卦方式、时间模式、性别与时间戳本地持久化，刷新/重开自动恢复上次选择（带安全校验回退）。
- **验卦到期提醒闭环**：卦录列表新增到期提醒角标与可折叠横幅，到期卦目自动提示，支持一键跳转验卦。
- **工作台 AI 能力升级**：支持失败重试、重新生成、会话级推理参数记忆、完整 Markdown 报告导出、双模型并排对比与自定义快捷追问词。
- **卦录批量管理与准确率洞察**：支持批量标记/加星/导出 Markdown；新增按起卦方式/标签/时间段的准确率统计面板。
- **典籍库错综互交对照与 384 爻全文检索**：典籍阅读器新增错综互交四宫对照视图，支持 384 爻全文关键词检索与定位跳转。
- **Release 默认服务器注入**：CI 自动 Release 时三端统一注入 `RELEASE_CLOUD_URL` 为默认服务器地址（Fork/未配置时留空降级）；三端 `defaultServerUrl` 安全回退（已有持久化服务器或 WebDAV/S3 目标不覆盖、Web 自托管同源优先、用户断开后不回弹、非法 URL 静默忽略）。

### 优化与修复

- **三端 Vite 拆包降体积**：vendor 与工作区 chunk 按需拆分，显著降低首屏加载体积。
- **三端仓储统一过滤历史 `local-rule`**：所有读取本地 AI 配置的入口统一经 `LEGACY_LOCAL_RULE_PROVIDER` 静默过滤，不报错、不参与激活、不展示。

---

## [2.2.0] - 2026-12-31

### 新增

- **私有 AI 渠道编辑**：渠道卡片支持编辑回填（留空 API Key 保持原密库密钥、保持原激活状态），服务端 `/api/v1/ai/test` 与 `/api/v1/ai/models` 支持携带 `id` 叠加未保存表单字段进行探测，不写回数据库。
- **本机回环免登代理**：连接本机回环地址且服务端未开启全站登录门禁时，未登录访客的 AI 配置读写、模型拉取、测速与流式解卦统一走同源服务端代理，消除浏览器直连本机模型网关（如 `127.0.0.1:3425`）的 CORS `Failed to fetch`。
- **卦盘图表重排**：`HexagramSvgChart` 改用响应式网格布局；设置页标签栏支持横向溢出检测、滚轮横滑、渐隐遮罩与左右翻页箭头，窄屏/缩放场景可正常浏览。

### 变更

- **移除 `local-rule` 本地模板解卦能力（契约变更）**：`AiProviderSchema` 移除 `local-rule`，请求移除 `allowLocalFallback`，`AiStatus` 移除 `isLocalRule`，SSE `done` 事件移除 `usedFallback`；`buildLocalRuleInterpretation` 及全部本地规则分支从契约、AI 包、服务端、四端宿主与 UI 中彻底删除。历史库中旧的 `local-rule` 行在读取时静默忽略（统一由 `@yijing/contracts` 的 `LEGACY_LOCAL_RULE_PROVIDER` 常量过滤，不报错、不参与激活）；未配置外部 AI 时统一返回 `AI_NOT_CONFIGURED` 并引导前往设置。
- **解卦无 AI 配置时的明确引导**：工作台与宿主在未配置/未激活外部 AI 渠道时给出清晰的未配置提示与设置入口，不再静默降级。

### 修复

- **跨端点密钥泄露防护**：编辑态变更 `provider` 或 `baseUrl` 且未提供新明文密钥时，服务端不再把旧端点的解密 API Key 转发到新地址（与 `ai-repo` 持久化 `sameEndpoint` 口径一致），并拒绝 `enc:v1:` 密文与掩码占位串作为密钥输入。
- **解卦/追问 chart 自动落盘**：回环免登下本地新起卦盘在调用服务端解读前自动补齐 `chart`，保证追问命中同一 `chartId`。

### 安全

- AI 适配层网络错误补充 CORS/同源代理排查提示；`apiKey` 一律经 AES-256-GCM 密库保护，响应仅返回 `hasApiKey` 与掩码。

---



## [2.1.3] - 2026-12-29

### 工程与发布

- **版本号构建期注入**：服务端健康探针与 OpenAPI、四端宿主默认 `appVersion`、`.yijing` 归档、Web Service Worker 缓存名与 Tauri 配置统一从根 `package.json` 派生，并新增 `scripts/bump-version.mjs` 批量同步版本与文档。
- **Docker 镜像构建修复**：构建阶段补齐复制 `scripts/version.mjs`，修复 2.1.2 镜像在 `@yijing/core` 构建时因缺少共享版本脚本失败的问题。

---

## [2.1.2] - 2026-12-29

### 新增

- **静态规范简体笔画表起卦**：梅花字占的汉字笔画改由内置静态规范简体笔画表提供（四端完全一致，不再依赖运行时 ICU 排序规则），`梅花` 字占为火山旅上爻动；表外生僻字/扩展区汉字显式报错，不再猜测笔画。
- **托管 AI 并发槽位独立生效**：`AiPolicy.maxConcurrentPerUser`（默认 `3`，范围 1–100）不再嵌套在日配额条件内，超限返回 `429` + `code: 'MANAGED_AI_CONCURRENCY_EXCEEDED'` 与 `Retry-After`；`YIJING_AI_*` 环境变量兜底渠道同样纳入并发与配额。
- **在线解卦/追问先落库再展示**：服务端 `done` 事件返回已落库的解读记录（含追问 `user` 轮的 `userInterpretationRecord`、服务端 `clientUid` 与归属策略版本 `strategyVersion`），Web/Desktop/Mobile 宿主在转发 `done` 前写入 `user` + `assistant` 两轮（不产生脏记录、不修改卦录更新时间），前端优先以返回记录立即渲染。
- **旧版 v1.4.3 跨实例导入**：支持在请求顶层提供源实例主密钥 `sourceMasterKey`（兼容 `payload.sourceMasterKey`），跨实例加密库可导入并用目标主密钥重新加密；JSON 导入补齐策略、验卦、解读与卦录关联，并统一归属 `targetOwnerId`。
- **AI 协议能力补齐**：Anthropic 的 `reasoningEffort` 映射为 `thinking` 预算（`max_tokens > budget_tokens`，遇 400 自动降级重试）；Anthropic/Gemini 将 `system` 消息合并到顶层 `system` / `systemInstruction` 并合并相邻同角色消息、首条归一为 `user`。
- **管理端操作增强**：托管 AI 的 `selected_users` 支持目标用户搜索/分页多选；用户与准入治理在搜索/筛选变化时清空跨页选择，批量操作前确认并只作用于可见目标；群组优化候选人改为服务端搜索与分页。
- **端侧凭据加固**：Android 生成可注册的原生 Keystore 安全存储插件（`AES-256-GCM`）并迁移旧明文偏好键；移动端 SQLite 默认启用 SQLCipher 加密（口令存入安全存储），个人 AI Key 仅存安全存储、不再写入数据库列；桌面端 Keyring 键改为完整渠道名摘要（旧截断键自动迁移，同前缀冲突渠道需重新填写 Key）。

### 变更

- **托管 AI 用量口径**：每日每用户配额按调用次数计，**失败与客户端中止的调用同样计入当日用量**；用量状态新增 `aborted`，中止/失败调用的 token 数为估算值。
- **全站备份恢复语义**：恢复范围补齐用户、邀请码与核销记录、访问码与使用记录、托管 AI 渠道，返回计数新增 `users / invitations / accessCodes / managedAiConfigs`；脱敏备份不含密码哈希与密钥——已有账号保留原密码，新建账号写入不可登录的哨兵密码须管理员重置，托管渠道仅恢复元数据且新渠道 Key 为空（端点与服务商均未变时保留原 Key）；归属用户不存在的业务记录返回 `400` `ORPHAN_OWNER` 并整体回滚；`merge` 改为 UPSERT，不删除备份之后新增的验卦/解读并保留策略关联，`replace` 额外清理非访客公告、卦录与清空回执。
- **同步不变量**：`both` 冲突的副本 ID 与策略版本由服务端单一权威分配（副本 ID 稳定 ≤64 字符，响应带 `duplicatedKeys`）；LWW 统一为 `updatedAt` → 删除墓碑优先 → `contentHash` 字典序，响应带 accepted/unchanged/rejected 明细；同步游标绑定服务器地址、云端水位按 WebDAV/S3 目标身份隔离，换服或换云目标后从零重新拉取；E2EE 同步空间 manifest 新增固定 `keyCheck` 校验器，口令不匹配立即停止同步且不写入任何对象；AI 对话仅按 `clientUid` 幂等去重；墓碑只升不降、清空回执粘性保留；内容哈希剥离明文 `apiKey` 与设备私有 `isActive` 并保留 `hasApiKey`。
- **在线流回退语义**：`allowLocalFallback` 默认关闭，AI 面板新增「外部模型失败时回退本地规则解读（默认关闭）」开关；回退结果有明确提示，流中途失败不再把整篇本地规则文本拼到半截外部输出后；无服务端凭据时不再向服务端发起 AI 请求，`401`/`ACCESS_REQUIRED` 才按开关回退，`403` 与 `5xx` 不回退。
- **在线优化提案数据源**：Web/Desktop 在线且已登录时统一读取远端真实提案并使用远端 ID 执行采纳/驳回，未登录或 `401` 回退本地路径；Mobile 提案保持全程本地应用，不再把本地提案 ID 发往远端。
- **三派术语隔离**：梅花与古筮的排盘输出、提示词、本地规则解读与界面文案对 10 个六爻禁用词 0 命中；策略写入端对 `scope: 'meihua'` 准则与 `structureEmphasis` 中含禁用词的条目拒收并给出提示，消费端过滤存量污染条目，六爻合法术语（用神、月破等）保持可用；优化器统计按流派分流，六爻专属要点不再写入全局 `structureEmphasis` 而改为 `scope: 'liuyao'` 准则。
- **干支覆盖校验**：年/月/日/时干支覆盖只接受六十甲子合法组合（拒绝 `甲丑`、`乙午` 等伪干支），并要求 `monthBranch` 与 `monthGanZhi` 月支一致。
- **起卦与界面**：仪轨显式爻值优先采用（记为手动录爻）、默认随机源改为 CSPRNG、大衍分二与核心引擎一致；切换流派/起卦方式会清空未成之爻并重挂载仪轨，梅花手动不再出现不可用的仪轨标签；工作台切换卦例会中止在途流并丢弃旧卦的迟到事件。
- **群组优化与回滚**：空样本改为返回 `400` + `code: 'NO_ELIGIBLE_SAMPLES'`（不再返回 `200` 空结果）；回滚响应返回实际恢复的 `restoredVersion` 与逐目标 `restoredVersions`，界面提示使用实际版本号。
- **时区**：显式 `utcOffsetMinutes` 与 `datetime-local` 输入按所选本地时刻排盘（跨夏令时正确），不再把本地时间转成 UTC 后丢偏移。
- **工程与发布门禁**：新增零依赖 `scripts/verify-release.mjs`，把版本清单全部位置（11 个 `package.json`、Tauri/Cargo 元数据、服务端健康探针与 OpenAPI、Service Worker 缓存名、四端宿主默认 `appVersion`、`CHANGELOG.md`/`README.md`）与各包 `dist` 出口产物纳入 CI 与 Release 强制校验；`pnpm lint` 改由 Biome 执行真实静态检查并接入 CI；新增 `.gitattributes` 固定 `*.sh` 等文本为 LF 换行。

### 修复

- 跨用户诊断摘要与 AI 解读快照按 `(owner_id, chart_id)` 复合键隔离；`relatedCases` 仅取同流派案例，不再跨流派泄漏摘要。
- AI 空回复、HTTP 200 包装的错误体与 HTML 响应不再被当作成功解读；错误消息、策略 `metrics` 与 `aiFallbackReason` 统一脱敏并限长；Gemini 密钥改走 `x-goog-api-key` 请求头，桌面 Rust 代理错误不再携带 URL 查询密钥。
- SSE 解析支持多行 `data:`、单独 `\r` 与单换行帧，`[DONE]` 立即结束并取消上游连接，坏帧/截断帧报可诊断脱敏错误；上游响应体、错误体与 SSE 流均设字节上限。
- 浏览器端 IndexedDB 写入改为单事务原子提交（失败整批回滚）；旧清空回执不再误删离线产生的新编辑；服务端重建活卦时清除对应清空回执；超大 Base64 归档不再触发校验栈溢出。
- 更换服务器地址或云同步目标会重置同步游标/云端水位，避免漏拉；兑换访问码后清除旧的 Bearer 会话；移动端安全存储读取失败不再被吞掉伪装为未登录。
- 桌面端 AI Key 与渠道名截断键冲突时保留最新渠道密钥，其余渠道如实显示未配置。
- **AI 服务商预设统一**：前端设置页/托管表单与 `@yijing/ai` 运行时改为共用 `@yijing/contracts` 单一预设源，消除两表漂移——各服务商默认模型与上下文窗口统一为现行主流值（DeepSeek `deepseek-flash`/1M、OpenAI `gpt-5`/1M、Google Gemini `gemini-2.5-pro`/1M、Anthropic `claude-sonnet-4-5`/1M 且 Base URL 去 `/v1` 由适配器归一、通义千问 `qwen3-max`/1M，智谱 GLM `glm-4.5`/131072、Kimi `kimi-k2`/262144、Ollama `qwen3:14b`/65536，`custom`/`local-rule` 默认值同步一致）；表单初始值与占位符改为从该预设源派生，不改服务商直接保存不再写回旧模型 `deepseek-reasoner`/旧窗口；本地规则引擎默认模型名统一为 `classical-rule-engine`（与 Web/Desktop/Mobile 宿主及服务端一致）。
- 管理端概览的可用访问码数改为全量准确统计（不再受访问码列表默认 100 条上限影响而漏计）。

### 安全

- 服务端全局请求体上限 2 MB（覆盖 `Content-Length` 与 chunked，超限 `413` + `code: 'PAYLOAD_TOO_LARGE'`），管理员全站恢复与旧版导入路由单独放宽至 32 MB。
- 匿名访问收紧：`cloud-server` 模式下未登录/无访问码访问个人业务路由（卦录、策略、AI）一律 `401`；其他模式仅本机回环可免登录；客户端无凭据时不再向服务端发送 AI 请求。
- 修改 AI 配置的 Base URL 或服务商但未填新明文 Key 时不再复用旧密文（管理端同样要求重填）；拒绝以 `enc:v1:` 开头的用户输入伪密文。
- 上游 AI 响应体/错误体/SSE 流设置字节上限（默认 32 MiB / SSE 单行 1 MiB / 流累计 32 MiB），超限立即取消连接并抛出脱敏错误。
- 改密需验证当前密码且与原密码不同（`400` `PASSWORD_UNCHANGED`），并走认证端点限流；密码派生改为异步 `scrypt`，不阻塞事件循环。

---

## [2.1.1] - 2026-12-26

### 新增与改进

- **Android APK 自动构建与签名发布**：新增 Capacitor 7 Android 原生工程准备脚本（`apps/mobile/scripts/prepare-android.mjs`）与发布校验脚本（`apps/mobile/scripts/verify-android-release.sh`），支持 JDK 21、签名密钥注入、证书指纹校验与自适应朱砂印章图标；CI 新增 Debug APK 冒烟构建，Release 流水线自动构建并发布签名版 `yijing-divination-v<version>-android.apk`。
- **文档视觉升级**：全新宋版乌丝栏 / 雕版朱格风明暗自适应 SVG 卡片与双仓库 About 文案/话题标签优化。

### 移除

- **精简 Release 产物**：移除冗余的静态 `mobile-dist.zip` 压缩包，移动端统一由签名 APK 交付；精简 README 中的双仓库解耦说明与旧版升级提示。

---

## [2.1.0] - 2026-12-26

### 新增与体验升级

- **零依赖无 XSS `MarkdownProse` 排版组件**：AI 流式解卦、历史对话、策略诊断与群组优化报告全面改用语义化 Markdown 排版（支持标题、粗斜体、列表、引用、表格、代码块与安全链接过滤，不再裸露原始 `###` / `**`）。
- **工作台三档容器宽自适应 & `@container` 卦盘精排**：`WorkbenchLayout` 基于 `ResizeObserver` 按实际宽度自动切换宽屏 3 栏（`>= 1040px`）、中等桌面 2 栏（`680px ~ 1039px`，右侧切换 AI/经传）、窄屏单栏（`< 680px`）；`HexagramSvgChart` 采用单一 DOM 双行/单行自适应排版，新增 `ArrowUp`/`ArrowDown` 键盘切爻与严格流派隔离的色标图例条。
- **全站 24 处下拉框统一主题化**：全部视图原生 `<select>` 替换为 `@yijing/ui` Radix `<Select>`（`z-[60]` 弹层防遮挡），四套主题明暗观感完全统一。
- **AI 模型列表拉取全链路**：三端宿主与 `HostApiClient` 统一新增 `fetchAiModels`（在线走 `POST /api/v1/ai/models`，离线走 `@yijing/ai` `fetchProviderModels`），设置页新增「拉取模型列表」按钮、来源徽标及模型下拉选择框。
- **登录后自动同步（可切换纯手动）**：三端宿主新增持久化 `autoSyncEnabled` 开关；开启时登录即拉取且本地修改 1.5s 防抖静默同步，遇冲突仅亮徽标提示而不静默覆盖，关闭后回归纯手动触发；侧栏与移动端顶栏精准区分状态。
- **卦录防误点「轻量验卦弹窗」与数据安全**：`handleQuickVerify` 重构为轻量验卦 `Dialog`，待验卡片默认不预选结论（禁用保存防误点），支持选结论自动联动推荐分（可取消留空）、应期默认 `'na'` 不猜 `'exact'`、保留全部既有备注/标签/实际应验简记，并支持已验卡片「修改验卦」与「退回待验」；删除改为 `Dialog` 二次确认，搜索增加 250ms 防抖与 `limit: 30` 分页加载更多。
- **策略工坊与管理台全面打通**：展开完整三派参数调优（`liuyaoWeights`、`meihuaWeights`、`zhouyiStrategy`、`aiReadingStyle` + 自定义解卦准则）、验卦准确率水平柱状图可视化、双引擎 `focusNote` / `preferAi` / 预览或自动应用开关、提案 Diff + `clampedFields` + 可点击证据卦例跳转与「采纳并应用 / 驳回提案」闭环；管理台支持 `selected_users` 定向用户搜索多选与可展开差异明细。
- **移动端精简顶栏、Hash 路由与关于页双仓库链接**：新增 `md:hidden` 移动端顶部栏（品牌、同步状态点、检索、主题快切、登录/账号），移除工作台内冗余双底栏；支持 `#cast`、`#workbench/<chartId>`、`#ledger`、`#library/<num>`、`#settings/<tab>`、`#admin` Hash 路由；关于页并列提供主仓库、独立 Skills 仓库与在线文档链接。
- **视觉细节与原语**：四套主题增加径向氛围微光、面板内高光边与纤细滚动条；新增 `RangeSlider`（带默认值一键复位）与 `Skeleton` 骨架屏，KPI 数值统一使用 `tabular-nums`。

### 修复

- **Web 在线同源自动识别与 Cookie 登出**：默认开启 `autoDetectSameOrigin` 自动连接同源 `/api/v1/system/health`，修复仅 Cookie 会话的登出清理流程并升级 Service Worker 缓存版本。
- **Docker 多架构构建与 CI 稳定性**：`Dockerfile` / `deploy/Dockerfile` 构建阶段切为 `FROM --platform=$BUILDPLATFORM` 消除 QEMU `linux/arm64` 卡死问题，补齐 `workflow_call` 联动发版与 `vitest` 测试隔离/超时设置。
- **文档链接与版本号统一**：修正 `GITHUB_DOCS_URL` 指向 `Stardustll/yijing-divination`，统一各端 `package.json`、Tauri `Cargo.toml`/`tauri.conf.json`、`apps/server` 与宿主版本至 `2.1.0`。

---

## [2.0.0] - 2026-12-26

### 重大架构重构（Breaking Changes）

- **pnpm 11 + Turborepo TypeScript Monorepo 全平台重构**：工程全面迁移为 6 个同构共享包（`@yijing/core`、`@yijing/contracts`、`@yijing/ui`、`@yijing/ai`、`@yijing/sync`、`@yijing/app-features`）与 4 个目标应用（`@yijing/server`、`@yijing/web`、`@yijing/desktop`、`@yijing/mobile`），彻底移除旧版 `src/`、`web/`、`tests/`、`packaging/` 与 `skill/` 目录。
- **双仓库解耦（零 CLI / 零 Skill 安装器）**：主仓库专注于跨平台排盘应用与自托管同步平台，移除 CLI 命令行入口、本机 Agent Skill 安装器与宿主机 Harness 扫描；AI Agent 技能包独立维护于 [`Stardustll/yijing-divination-skill`](https://github.com/Stardustll/yijing-divination-skill)。
- **API 契约升级至 `/api/v1/*` + OpenAPI 3.1**：后端重构为 Hono + `@hono/zod-openapi` + Drizzle ORM（Node 24 内置 `node:sqlite` WAL），提供 `/openapi.json` 自动契约文档、单端口同源托管 `apps/web/dist` 及路径穿越/符号链接逃逸防护。

### 新增

- **四套语义 Design Tokens 主题体系（`@yijing/ui`）**：基于 Tailwind v4 与语义令牌全新打造「宣纸朱砂 `xuanzhi`」「暗夜曜墨 `yaomo`」「极简素白 `minimal-light`」「极简石墨 `minimal-dark`」四套主题，并提供三派术语与视觉严格隔离的交互式 SVG 卦盘。
- **Sync Protocol v3 + 无服务器 WebDAV/S3 端到端加密同步（`@yijing/sync`）**：
  - 自建服务器同步升级为每租户单调整数游标 `syncSeq`、规范化 JSON SHA-256 预检（`/api/v1/sync/preflight`）与支持 `local` / `cloud` / `both` 三态冲突仲裁的 `push-pull` 确定性合并。
  - 新增无服务器 `CloudSyncEngine`，支持直连 WebDAV 与 S3 兼容存储，使用 `PBKDF2-SHA256`（310,000 迭代）+ `AES-256-GCM`（对象路径绑定 AAD）端到端加密与 `ETag` 乐观锁并发合并。
  - 新增 `.yijing` v2 明文（SHA-256 校验）与加密便携归档编解码，原生兼容导入旧版 v1.4.3 明文及 `backup-crypto.js` 加密备份。
- **零 CLI 自动 v1.4.3 Schema v5 无损迁移**：服务端启动检测到旧版 v1.4.3 数据库时自动保留时间戳备份、在 WAL 事务内平滑升级至 v2 Schema、回填单调 `sync_seq` 与 `client_uid`，并保持 `enc:v1:` AES-256-GCM 密库字节级兼容。
- **Tauri 2 零 Node Sidecar 原生桌面端（`apps/desktop`）**：彻底移除便携 Node 24 Sidecar；由纯 Rust `rusqlite` SQLite WAL + OS 原生 Keyring（Windows Credential Manager / macOS Keychain / Linux Secret Service）+ CORS-free HTTP/SSE 流式代理驱动。
- **Capacitor 7 移动端架构（`apps/mobile`）**：支持 Android / iOS 双端，`@capacitor-community/sqlite` + 系统安全存储 + `CapacitorHttp` 与原生文件/分享桥接。
- **5 大整合管理工作区（异步懒加载 `AdminShell`）**：将后台重构为「用户与准入治理」「托管 AI 枢纽」「策略与群组演进」「公告与安全审计」「系统健康与数据治理」五大工作区，普通与离线用户零代码下载开销，严格守护私有 AI 密钥不可被管理员读取的隐私红线。

### 验证与交付

- 全量引入不可变 v1.4.3 黄金快照（历法、起卦、6 大古例、梅花/周易、策略边界与全 64 卦详情）、真实 v1.4.3 Schema v5 SQLite 迁移夹具与真实 `backup-crypto.js` 加密归档夹具，端到端锁定 100% 数值与迁移一致性。
- 统一根 `Dockerfile`、`docker-compose.yml` 与 GitHub Actions（`ci.yml` / `release.yml` / `docker-publish.yml`）至 pnpm 11 Monorepo、Tauri 2 零 Sidecar 桌面构建及 Node 24 容器健康/Web SPA 冒烟校验。

---

## [1.4.3] - 2026-12-15

### 修复

- **macOS DMG 打包稳定性**：CI 改为由 Tauri 仅构建 `.app`，再通过 `packaging/scripts/create-macos-dmg.sh` 直接使用 `hdiutil create -srcfolder` 生成压缩 DMG，规避 `bundle_dmg.sh` 挂载临时读写镜像后在 GitHub Actions runner 上因卷被占用导致 `hdiutil detach` 报 `Resource busy` 的问题；同时通过 `.metadata_never_index` 与 5 次递增退避重试提升打包稳定性。

---

## [1.4.2] - 2026-12-15

### 新增

- **强制登录门禁与限次访问码（Schema v5）**：支持管理员通过后台及 CLI 开启“必须登录访问”（`requireLoginToAccess`）并签发限次访问码（`allowAccessCode`，原子递增使用计数）；访客凭访问码进入独立 `guest_acs_*` 沙箱，支持 `X-Access-Pass` 与 `HttpOnly` Cookie 跨端协同，过期、退出、撤销或删除时自动清理孤儿数据；CLI 新增 `--disable-login-gate`、`--set-access-policy`、`--create-access-code`、`--list-access-codes`、`--revoke-access-code`。
- **用户自定义头像与后台面板扩展**：用户设置支持 8 套古典预设头像或本地裁剪上传（160×160 画布、`<= 160 KB` PNG/JPEG/WebP Data URL）及侧栏显示开关，服务端通过 `validateAvatarUrl` 严格过滤 SVG 与外链；管理后台重构为 9 大独立工作区（用户管理 / 审核准入 / 邀请码 / 访问码 / AI 下发 / 系统公告 / 数据稽核 / 定向决策 / 审计日志），全站备份新增 `accessCodes` 并排除临时访客记录。

### 优化与安全

- **起卦分类与小白验卦体验优化**：梳理 18 类问事分类与移动端搜索框尺寸；移除验卦表单重复的准确度星级与应期标签，补充小白向 3 步验卦说明。
- **门禁缓存与鉴权限流精调**：Service Worker 升级至 `v24`，从 `install` 预缓存中移除 `/data/*.json` 并新增 `CLEAR_PROTECTED_CACHE` 清理策略；基础资料/头像更新（`PUT /api/auth/profile`）改走 `apiLimiter`（300 次/分钟），仅修改密码时计入 `authLimiter`（30 次/分钟）；修复跨端 `X-Access-Pass` 持久化与桌面端门禁同步登录。
- **多端版本一致性与发布说明完善**：同步多端打包版本号至 `1.4.2`（`10402`），将版本一致性契约测试升级为以 `package.json` 为真源动态校验，并在发行工作流中补充构建时间说明。

### 重构

- **前后端模块化分域拆分与曜墨暗色精修**：将 `src/server.mjs` 路由按域拆分为 `src/server/auth-routes.mjs`、`src/server/ai-strategy-routes.mjs` 与 `src/server/admin-routes.mjs`；将 `web/app.js` 视图拆分为 `web/workbench-view.js`、`web/ledger-view.js` 与 `web/skill-view.js`；精修 `html[data-theme="dark"]` 曜墨暗色主题样式与对比度。

---

## [1.3.2] - 2026-12-14

### 修复

- 修复 `packaging/scripts/verify-android-release.sh` 盲选最新版 `build-tools`（如 `37.0.0`）的问题，优先选用同时具备 `apksigner` 与 `aapt` 的稳定版（`34.0.0` / `35.0.1` / `35.0.0`），并兼容 `apksigner` v3.1 / 多签名方案同证书去重校验及失败诊断输出。

---

## [1.3.1] - 2026-12-14

### 修复

- 修复 Windows CI 下 `node:test` 同测试内多个 `t.after()` 按 FIFO 先删临时目录后关闭 SQLite/HTTP 句柄导致的 `EBUSY` 报错与进程挂起，并补充测试服务器 `closeAllConnections?.()` 清理，确保 `Verify (windows-2025)` 稳定通过。

---

## [1.3.0] - 2026-12-14

### 安全与后端加固

- **多数据库隔离与静态加密**：将 `crypto-vault` 升级为多密钥有界缓存并为各数据库实例传入独立 `masterKey`；`sync_state.auth_token` 纳入静态 AES-256-GCM 加密迁移与读写加解密。
- **多租户联合主键（Schema v3）与事务隔离**：`readings`、`verifications`、`ai_interpretations` 升级为 `(owner_id, chart_id)` 联合主键及 `ON UPDATE CASCADE ON DELETE CASCADE` 联合外键；启用 `PRAGMA busy_timeout = 5000`、`BEGIN IMMEDIATE` 与嵌套 `SAVEPOINT`；提升 `chartId` 至 12 位十六进制随机熵。
- **SSRF / CORS / CSP / 防爆破与配额守卫**：新增 `validateAiUpstreamUrl` 拦截云元数据与 `cloud-server` 非管理员内网 SSRF（所有上游请求启用 `redirect: 'error'`）；增加托管 AI 在途并发槽位守卫（`inFlightManagedCalls`）；登录锁定收口为 `${account}@${clientIp}`；收窄跨域凭证头并下发 HTML CSP；修复 `isForceManaged` 在托管关闭时的误锁问题，完善协议 URL 拼接、SSE 错误/空流拒收及历法越界日期/干支覆盖校验。

### 离线与全端对齐

- **离线引擎对齐**：`web/offline-engine.js` 补齐六爻加权用神选定、完整三合局（初三/四六动变与「虚一待用」）、梅花三段权重/体党用党、周易互错综与《高岛易断》视角、跨流派分类胜率优化及直连 SSE 容错。
- **客户端体验与 Android 原生能力**：修复增量静默同步游标与登录后访客库清理；补齐模态/抽屉 `Tab` 焦点循环；Android WebView 补齐 `onShowFileChooser`、`saveFile` 原生 SAF 导出桥接、禁用 `android:allowBackup` 与返回键浮层联动；Service Worker 升级至 `v18`（Tauri 下跳过注册），深浅色 `--ink-muted` 对齐 WCAG AA 对比度。

### 工程化与测试

- 清理未跟踪产物并固定 CI `actions/cache` SHA；新增 7 组安全加固、离线对齐与发行契约回归测试（累计 109 项测试全部通过）。

---

## [1.2.0] - 2026-12-14

### 新增

- 账号管理与管理后台全面升级：支持 5 档注册策略（开放 / 审核 / 仅邀请 / 邮箱+邀请 / 关闭）、邀请码配额与绑定邮箱核销、审核工作流、多设备会话治理、统一 AI 服务下发与配额统计、系统公告广播与全站审计日志。
- 占问与排盘精准度升级：补齐 15 类用神体系（含感情通用、合作/人际、文书/签约/审批、孕产/子女/宠物、竞赛/竞标/评比）及「其他/自定义」分类；新增多关键词加权确定性分类器、占问清晰度检查、六爻亲属代占与近久病区分、三合虚一待用、梅花体党用党众寡与四季旺衰、周易当位承乘及公历干支应期对照表。
- 分流派验卦指南与全客户端版本/运行模式展示：按六爻/梅花/周易展示专属验卦标签与白话释义；Android/桌面端/Web 设置页准确同步连接态与版本号。

### 修复

- 修复离线统计优化器回正崩溃、确定性分类跨类误撞、六爻应爻为主用神时世应双重计分、暗夜主题样式变量缺失及 Tauri 图标重复写入等问题。

---

## [1.1.0] - 2026-12-13

### 新增

- 设置页新增「开源」声明：项目仓库、问题反馈与更新日志入口，说明 MIT 许可证和数据边界；桌面端通过受限原生命令用系统浏览器打开链接。

### 文档

- 对齐 README、使用与部署、发布规则、验收、安全策略和贡献指南的描述，补充 Release 草稿、自动生成的 GitHub 更新摘要，以及正式发布后触发 Docker 镜像推送的流程。
- 修正密码门槛、容器默认权限、桌面数据目录和 Android 纯离线发行的说明。

---

## [1.0.0] - 2026-12-12

### 新增

- 设置页新增「数据」卡片：可勾选导出范围（卦录 / 验卦 / AI 解卦 / 策略 / AI 配置）并选择是否包含明文 API Key，导出加密备份或明文 JSON、导入时自动识别并解密。加密备份用 PBKDF2(SHA-256) + AES-GCM，密码只由用户持有；选择明文格式时先弹出泄露风险确认。账号导出明文 Key 时强制 Bearer 令牌并返回 no-store，审计日志记录是否包含 Key。新增 `/api/account/local-export` 与 `/api/account/local-import`（仅桌面/本地运行版的回环同源请求可用），桌面端未登录时读写本机 SQLite 而不是空的浏览器暂存；离线 PWA 导入改为整包合并五类数据。备份补齐策略版本号，`importAccountBundle` 按更新时间合并并保留备份内时间戳、同时恢复 AI 配置（含 Key 时写入并加密，掩码 Key 保留本机值；本机已有激活配置时不改动，空库恢复沿用备份标记的激活项；不复活已删除配置）。
- 策略提案检索与撤回：`GET /api/strategy/optimizations` 和 `/api/admin/strategy/optimizations` 支持按关键词、状态、来源、下发范围筛选，离线 IndexedDB 侧能力对齐；新增 `POST /api/strategy/optimizations/:id/rollback`，个人可撤回已生效提案。管理员回退保持原子性，版本漂移时返回 409 和冲突清单。
- 手动策略微调：新增 `web/strategy-editor.js`，覆盖 `STRATEGY_BOUNDS` 全部参数，实时计算字段级 Diff，碰到古法约束直接拦截。个人端和管理后台都可以「保存并生效」或「生成待审提案」，新增 `POST /api/strategy/manual`、`POST /api/admin/strategy/manual`。
- CLI：新增 `--strategy-tune`、`--proposals`（支持 `--search` / `--status` / `--source` / `--limit`）和 `--proposal-rollback`。

### 变更

- AI 配置同步现在包含 API Key：导出快照带明文，服务端合并时用主密钥加密落库；空值或掩码不会覆盖已有密钥。
- 两端 `updatedAt` 相同的配置也会按明文比对补齐 Key，AI 配置改为全量导出，升级后已有配置能自动同步。
- `/api/sync/merge` 只接受 Bearer 令牌并返回 `Cache-Control: no-store`；公网同步强制 HTTPS，本机与内网地址可用 HTTP。
- `--sync-ai-keys` 与 `syncAiKeys` 字段保留兼容，但不再控制是否传输。
- 新增同步状态 `keyBackfillDone`：首次/升级后全量传 Key，完成后 AI 配置改回增量导出，减少 Key 反复过网。
- 数据库初始化写入 `PRAGMA user_version`：旧库自动迁移到当前 schema 版本，检测到高于程序的版本时拒绝启动。
- 密钥环改为所有运行模式默认启用：本地与桌面新库也会自动生成主密钥和宿主密钥文件；显式传 `keyring: false` 可关闭。
- 移除硬编码的默认管理员密码：本地/桌面未设置 `YIJING_ADMIN_PASSWORD` 时不再自动建 admin，需用 CLI 建号；已有实例请尽快改掉默认密码。
- 新增独立「设置」视图：集中外观主题、AI 配置入口和关于信息；账号中心（登录/注册、资料、设备与数据管理）由顶部账号按钮单独打开，不再放入设置页。
- 登录改为自动合并本机与云端数据并保留增量游标，移除「合并访客记录」勾选；首次登录检测到同名记录内容不同时，一次性选择保留云端或本机。
- 会话 Cookie 在 HTTPS（含可信代理 `X-Forwarded-Proto: https`）下附加 `Secure`；直连 HTTP 与局域网部署行为不变。
- 密码策略统一为至少 8 位且同时包含字母和数字，覆盖注册、改密、管理员建号、重置密码与 CLI 建管理员。
- 新增 `npm run check:skill-bundle`：重新打包便携 Skill 后校验 `dist` 与 `src` 一致，CI 用它防止旧包进入发行。
- 补充同步仓储的 Key 合并测试与浏览器同步契约测试（Bearer、`persistApiKeys`、公网 HTTP 拒绝）。

### 修复与重构

- DeepSeek 预设改用官网现行模型 `deepseek-flash` / `deepseek-v4-pro`，上下文窗口改为 1M；旧名 `deepseek-chat` / `deepseek-reasoner` 不再出现在推荐里。
- 思考深度统一为 `auto / off / low / medium / high / max` 小写规范令牌；DeepSeek 按官方 `thinking: {type}` 加 `reasoning_effort` 下发（`medium` 映射为 `high`），`max` 只在 DeepSeek 原生透传，其余 OpenAI 兼容端点降级为 `high`，`off` 不再误发 `reasoning_effort`。Gemini 的 `off` 改用最低合法预算 128，浏览器直连补齐令牌归一化与 400 剥离重试，与桌面端行为一致。
- `src/db/database.mjs` 拆成 `schema.mjs`、`strategy-repo.mjs`、`sync-repo.mjs` 和一个精简的聚合层；`web/app.js` 拆出 `strategy-editor.js`、`strategy-view.js`、`admin-view.js`，减少约 2400 行。Service Worker 缓存清单同步更新。
- 修复 SQLite `LIKE` 查询未转义 `%` / `_` / `\` 的问题。
- 修复离线引擎与后端在策略校验、`defaultMethodByMode`、占类推荐和 `customGuidelines` 上的行为差异。
- 修复导入/同步卦录字段未经转义进入前端 `innerHTML` 和导出 HTML 的存储型 XSS；导出文档与响应增加禁用脚本的 CSP，云端模式的 `/api/export-html` 要求登录。
- 起卦页的默认参数改为跟随策略实时同步；手动微调或撤回后立即刷新真太阳时、换日口径和推荐提示。
- 补齐 `strategy.manual_tune`、`strategy.proposal_rollback`、`admin.strategy_manual` 的审计动作元数据，并修掉移动端横向溢出。

---

## [0.0.4]

### 服务端

- AI 密钥加密：`ai_configs.api_key` 用 scrypt 派生密钥加 12 字节随机 IV 做 AES-256-GCM 加密，落盘格式 `enc:v1:<iv>:<tag>:<cipher>`；加解密原语在 `src/server/crypto-vault.mjs`，兼容历史明文记录。
- 密钥环：首次启动自动生成主密钥，用宿主密钥包装后存入 `system_settings`；支持 `YIJING_MASTER_KEY` 覆盖和指纹校验。
- 限流：零依赖滑动窗口限流器，认证端点和普通 API 分档，超限返回 429、`Retry-After` 和 `X-RateLimit-*`。
- 安全头与请求校验：统一注入安全响应头与 `X-Request-Id`；请求体上限 2 MB，畸形 JSON 返回 400；支持 `YIJING_CORS_ORIGINS` 和 `YIJING_TRUST_PROXY`。
- 探针：新增 `GET /api/ready`；`GET /api/health` 返回版本、协议号、运行模式、运行时长、数据库和密钥库状态；`GET /api/meta` 增加 `serverVersion`、`protocolVersion: 2` 和能力矩阵。
- 会话治理：`sessions` 表增加公开 `id`、`ip`、`user_agent`、`last_seen_at`；新增查询和单设备吊销接口、个人脱敏导出、过期会话定时清理。
- 审计与备份：新增 `audit_logs` 表和索引，记录认证、账号管理、同步、策略下发和 Skill 装卸等操作；提供 `GET /api/admin/audit-logs`、`GET /api/admin/backup` 以及 CLI 的 `--audit-logs` / `--backup`。
- 同步协议 v2：协议协商、按实体统计的幂等合并结果（`accepted / unchanged / serverWins / pulled`）、429 和 5xx 的指数退避重试。
- 优雅关闭：`SIGTERM` / `SIGINT` 时清理定时器、结束 SSE 流，执行 `PRAGMA wal_checkpoint(TRUNCATE)` 后再关库。
- 部署套件：多阶段非 root Dockerfile、加固 Compose、`.dockerignore`、`.env.example`、Nginx 示例（含 SSE 配置）、MIT License 和文档。

### 界面与权限

- 管理员 RBAC 与数据治理：角色隔离、默认管理员引导、最后一名活跃管理员保护、后台概览统计、用户和卦录管理、按样本定向策略优化（支持 `global_default` / `selected_users` / `all_users` 和字段级 Diff）。
- 界面重构：左侧可折叠导航、宣纸松烟 / 曜墨素银双主题、管理后台、四个断点下都没有横向溢出。

### 桌面端与发布

- Tauri 2 桌面壳：系统 WebView、无边框窗口、中文菜单、托盘、单实例锁、`YIJING_READY` 随机端口握手、`stdin-EOF` sidecar 守护，自动生成各平台图标。
- 三平台 CI 与覆盖 Windows（NSIS/MSI）、macOS（arm64/x64 DMG）、Linux（AppImage/DEB）、Android APK 和便携 Skill 的发布流程。

### 账号、同步与移动端

- 账号体系：scrypt 随机盐密码哈希、SHA-256 会话表、本地数据并入账号（`claimLocalData`）、按 `updated_at` 的 Last-Write-Wins 双向同步、软删除墓碑，API Key 默认不同步。
- 纯浏览器离线版：同源离线排盘引擎、IndexedDB、Service Worker、移动端底部导航，配套 Android WebView 工程。
- 本机 Skill 安装：自动探测 Antigravity / Claude Code / Codex / Cursor / OpenClaw / Windsurf / Cline 等工具的安装目录，支持图形界面和 CLI 安装、脱离仓库自检、安全卸载。

### 排盘与 AI

- 三套排盘：京房纳甲六爻、梅花易数（含「乾坤无互，互其变卦」）、周易古筮（五十策大衍十八变和朱熹七法），保持流派隔离。
- 历法：Meeus 太阳视黄经节气、儒略日日干支、真太阳时均时差、1900–2100 农历，内置完整 64 卦 384 爻经文，6 个《增删卜易》《卜筮正宗》古例做回归。
- AI 解卦：支持 OpenAI 兼容、Anthropic、Gemini、DeepSeek、通义千问、智谱、Kimi、Ollama 等接口，在线拉取模型、SSE 流式输出、同盘追问，以及基于验卦反馈的上下界约束策略优化。
