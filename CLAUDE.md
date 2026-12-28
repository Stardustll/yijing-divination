# 交付与提交约束（Delivery & Git Commit Discipline）

> **最高约束层级与继承关系（Mandatory）**：
> 0. 提交代码时不要携带 `Co-Authored-By`、`Signed-off-by` 和 `Claude-Session` 信息。
> 1. **全局主控**：[`AGENTS.md`](AGENTS.md) 是全局协作的最高统领约束，具有顶层效力，所有 Agent 必须无条件全量遵守。
> 2. **局部特化**：本 `CLAUDE.md` 是专门针对 **Claude Code** 场景的补充与强化约束。
> 3. **冲突裁决**：若本文件与 `AGENTS.md` 存在细节冲突，以 `AGENTS.md` 为准；两者均未冲突时，必须同时满足两者的全部要求。任何违背均判定为任务失败。

---

### 一、原子化提交与风险预防

**核心准则**：一次提交仅做一件事（Single Responsibility Principle）。
**提交时机**：遵循 `AGENTS.md` 与当前对话中用户的明确授权；仅在任务完成且用户要求提交时执行提交。

**禁止混合多业务提交的风险警告**：
- **精准回滚失效**：若业务 A 存在缺陷需要回退，与业务 B 混杂的提交将导致无关功能被迫陪葬。
- **定位追踪瘫痪**：彻底破坏 `git bisect` 等二分排错工具的效能，大幅增加线上追凶成本。
- **审查负担激增**：将业务逻辑、格式调整与代码重构混为一谈，会严重干扰 Code Review 视线，埋下隐蔽隐患。

**执行拆分边界**：
- **重构与新功能**：绝对拆开。先提交重构（确保行为与原有测试一致），再提交新功能。
- **Bug 修复与杂项（Chore/Typo）**：绝对拆开。即便只是改动 1 个错别字，也必须单独立项提交。
- **功能代码与测试用例**：可同属一个提交，但禁止“只提交功能实现、缺失配套测试”。
- **判断标尺**：若该改动在生产环境可能需要被单独撤销（Revert），它就必须是一个独立的 Commit。

---

### 二、提交前强制动作序列（Pre-commit Checklist）

在执行任何 `git commit` 命令前，必须按顺序执行以下审查，严禁凭推测提交：
1. **检查暂存区**：执行 `git status` 确认待提交变动范围（暂存必须逐个列出本次修改的具体路径，禁用 `git add .` / `git add -A`）。
2. **逐行校验 Diff**：执行 `git diff --staged`，逐一排查是否存在无关文件、临时调试代码、`temp/` 产物、密钥或意料外的格式化。
3. **同步历史风格**：执行 `git log -5 --oneline`，观察仓库最近的提交前缀与消息风格，严格对齐。

---

### 三、Commit Message 编写规范

- **Header**：简短精炼，严格遵循仓库现有语义化前缀规范（如 `feat(workbench): ...`、`fix(sync): ...`、`docs: ...`、`ci: ...`、`chore(release): ...`）。
- **Body**：**重点阐述“为什么改（Why）”而非“改了什么（What）”**（具体变动已由 Diff 呈现），非微小改动与 Header 之间空一行。
- **篇幅**：控制在 1–3 句内，讲清改动动机、上下文及影响面。
- **关联引用**：关联外部任务或 issue 时，统一遵循 `owner/repo#123` 格式（如 `Stardustll/yijing-divination#123`）。

---

### 四、操作绝对禁区（Zero-Tolerance Rules）

- **严禁 `git commit --amend`**：除非用户在当前对话中明确要求“amend”。修补上一提交必须追加独立的 fix/refactor commit。
- **严禁 `--no-verify`**：Pre-commit Hook 失败时必须从根本修复问题，严禁使用参数绕过。
- **严禁强制推送**：绝不允许对 `main` / `master` 或共享分支执行 `git push --force`。
- **严禁未经授权 Push**：在用户未明确下达 push 指令前，严禁执行 `git push`。本地 commit 零成本，推送带全局副作用。

---

### 五、变更日志与发版约束

- 开发期新增、修正或调整用户可感知行为时，将用户可见变化写进 commit 正文；需要归档时追加到 [`CHANGELOG.md`](CHANGELOG.md) 的 `## [Unreleased]` 段。
- 破坏性变更（需要重新登录、迁移配置、变更 API 或同步契约）须在 commit 正文与 `Unreleased` 中显式标注。
- 用户看不出差别的内部改动（纯重构、测试整理、开发文档）无需写入变更日志。
- 已发布版本段（如 `2.1.1`、`2.1.0`、`2.0.0`）严禁随意篡改。
- 未经用户明确指令，严禁升级版本号、创建/推送 `v*.*.*` 标签或触发 Release / Docker 发布；获授权发版时必须严格按 [`AGENTS.md`](AGENTS.md)「版本管理与发版」清单全量同步。

---

### 六、Commit 报告规范（强制执行）

1. **触发条件**：
   - 仅当在**当前对话中实际执行了 `git commit` 并成功生成提交**时，才必须在最终回复的最底部输出提交记录。
   - 若本轮对话未执行提交（如仅提供排查建议、代码走查、修改未提交），**严禁**输出任何 Hash 或编造提交记录。

2. **输出格式**：
   - 无论产生单个还是多个提交，统一在回复的最底部使用 Markdown 无序列表列出。
   - 格式强制规范为：`- \`<short_hash>\`: <commit summary>`（短 Hash 统一固定为 7 位）。
   - 内容须严格提取自实际执行的 Git Commit 第一行标题，严禁自由发散与虚构。

**输出示例**：
- `a1b2c3d`: feat(workbench): add responsive container layout
- `e4f5a6b`: test(app-features): cover layout switching behavior

---

### 七、跨端宿主与领域红线（强制执行）

与 `AGENTS.md` 保持一致，以下项目特有红线在任何开发与验证任务中必须严格守住：

1. **三派术语严隔**：梅花易数视图、图例、追问词与提示词严禁混入六爻术语（`纳甲`、`世应`、`六亲`、`六神`、`用神`、`忌神`、`三合`、`伏神`、`旬空`、`月破`），坚持「乾坤无互，互其变卦」。
2. **零 CLI / 零 Skill 安装器**：严禁在本仓库重新引入 CLI 入口、本机 Agent Skill 安装器或 Harness 扫描；独立技能包仅维护于 `Stardustll/yijing-divination-skill`。
3. **四端宿主对称性**：变更 `AppHostAdapter` / `HostApiClient` 契约时，必须同步更新 `memoryHost`、`webHost`、`desktopHost` 与 `mobileHost`。
4. **跨端构建与验证底线**：
   - Desktop（Tauri 2 Rust）：涉及 `apps/desktop/src-tauri/` 时运行 `pnpm test:rust`，保持零 Sidecar。
   - Mobile（Capacitor 7）：原生改动统一写进 `apps/mobile/scripts/prepare-android.mjs`（生成目录 `apps/mobile/android/` 不入库）；构建依赖 **JDK 21**；`.sh` 脚本保持纯 LF 换行；变更后运行 `pnpm --filter @yijing/mobile... build` 与 `pnpm --filter @yijing/mobile run android:prepare`（验证后清理临时 `apps/mobile/android/`）及 `pnpm --filter @yijing/mobile test`。
