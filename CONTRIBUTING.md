# 贡献指南

欢迎提 PR。先看古法约束、代码风格和提交前检查，能省掉后面来回改动。

---

## 环境与边界

- **Node.js `>= 22.13.0` + pnpm `>= 11`（`corepack enable`）+ Turborepo + TypeScript 5.9（`pnpm-lock.yaml` 实装 `5.9.3`，根声明 `^5.8.3`）**。统一使用 pnpm，不要切换到 npm / yarn / bun。
- 修改 Tauri 2 桌面端（`apps/desktop/src-tauri/`）需要 Rust stable。
- 构建 Capacitor 7 Android 安装包（`apps/mobile/`）需要 **JDK 21** 与 Android SDK（Platform 35）。
- 面向 AI Agent 的独立零依赖技能包与 CLI 脚本维护于 [`Stardustll/yijing-divination-skill`](https://github.com/Stardustll/yijing-divination-skill)。本仓库**严禁包含 CLI 入口、本机 Agent Skill 安装器或宿主机 Harness 扫描**。
- 一次性实验脚本、临时数据库、截图产物统一放 `temp/`，不要提交，也不要在仓库根目录乱建文件。

---

## 古法与数据约束

这几条是项目的正确性底线，PR、UI 改版和策略优化都不能碰：

1. **节气**：立春（太阳黄经 315°）换年柱，十二节（每 30°）换月建，不能用农历初一代替。
2. **起卦概率**：大衍筮法用 CSPRNG 模拟十八变，收敛到 `6: 1/16, 7: 5/16, 8: 7/16, 9: 3/16`；三钱卦按背阳 3、字阴 2，收敛到 `1:3:3:1`。
3. **三派严隔**：
   - 梅花易数界面、图例、追问词与提示词里严禁混入六爻概念（`纳甲`、`世应`、`六亲`、`六神`、`用神`、`忌神`、`三合`、`伏神`、`旬空`、`月破`），并保持「乾坤无互，互其变卦」；
   - 京房纳甲六爻变爻的六亲按本卦本宫五行排，保留「动爻不言散」「水土共长生于申」等口径；
   - 周易古筮按朱熹《易学启蒙》0~6 爻变七法，包含乾用九、坤用六。
4. **经文**：`packages/core/` 下的 64 卦 384 爻原文只接受有出处的勘误，运行时不允许改写原典数据。
5. **隐私**：API 响应、默认导出文件和日志里不能出现密码哈希、`token_hash`、明文会话 Token 或明文 AI API Key；写入数据库前必须经 AES-256-GCM 密库加密。

---

## 代码风格

### 共享包与服务端（`packages/*`、`apps/server/`）

- `packages/*` 保持纯 ESM 同构（无 Node 原生编译依赖），只能通过 `package.json#exports` 公开入口跨包引用，不得反向依赖 `apps/*` 或深度导入 `src/**`。
- 服务端 `apps/server/` 基于 Hono + `@hono/zod-openapi` + Drizzle ORM（Node 22 内置 `node:sqlite` WAL），路由按域拆分在 `apps/server/src/routes/`，边界数据统一经 `@yijing/contracts` Zod Schema 校验。
- 函数保持扁平，不做没有业务意义的抽象、兜底和无效 `try-catch`；所有顶层函数添加标准 JSDoc 注释。
- 不新增 `any`；类型使用标准顶层 `import type`。
- 新增或修改 `/api/v1/*` 接口时，同步覆盖安全响应头、RBAC / 访问门禁守卫和审计日志；请求体 2 MB 上限由服务端全局 `bodyLimit` 中间件统一保障（超限返回 `413` + `code: 'PAYLOAD_TOO_LARGE'`，管理员全站恢复/旧版导入路由单独放宽至 32 MB），单接口只需关注自身 Zod Schema 与业务边界。涉及 `HostApiClient` / `AppHostAdapter` 变更时，同步更新 `memoryHost`、`webHost`、`desktopHost` 与 `mobileHost` 四端宿主。
- 编写跨平台 SQLite 测试时先关闭连接与 HTTP 服务，再删除临时目录，避免 Windows `EBUSY`。

### 前端与 UI（`packages/ui/`、`packages/app-features/`、`apps/web/`、`apps/desktop/`、`apps/mobile/`）

- React 19 + Vite 7 + Tailwind v4；全部色彩与层次通过 `@yijing/ui` 四套语义 Design Tokens（`xuanzhi` / `yaomo` / `minimal-light` / `minimal-dark`）驱动，组件层禁止硬编码色值。
- 下拉框统一使用 `@yijing/ui` Radix `<Select>`（禁止原生 `<select>`），确认框统一使用内置 `Dialog`（禁止原生 `confirm` / `alert` / `prompt`）。
- AI 解卦、历史对话与策略报告统一使用无 XSS 的 `MarkdownProse` 渲染；统计 KPI 使用 `tabular-nums`。
- 兼容容器级自适应布局与移动端安全区，桌面与移动端断点下保持零横向溢出。
- 调整 `apps/web/public/sw.js` 时不要将 `/api/*` 或受保护接口加入缓存。
- `apps/mobile/android/` 与 `apps/mobile/ios/` 为生成目录（已 gitignore），原生改动统一维护在 `apps/mobile/scripts/prepare-android.mjs`；Shell 脚本（`*.sh`）保持纯 LF 换行。

---

## 提交前检查

在项目根目录按需运行定向检查，或在提交完整改动前执行全仓验证：

```sh
# 全仓构建、版本一致性、类型检查、Lint 与测试
pnpm build
node scripts/verify-release.mjs
pnpm typecheck
pnpm lint
pnpm exec turbo run test --concurrency=4

# 修改 Tauri 2 桌面端 Rust 代码时
pnpm test:rust

# 修改 Android 原生配置脚本时（验证后清理临时 apps/mobile/android）
pnpm --filter @yijing/mobile... build
pnpm --filter @yijing/mobile run android:prepare
```

---

## 提交信息

按单一逻辑变更拆分提交，遵循仓库现有语义化前缀风格（如 `feat(workbench): ...`、`fix(sync): ...`、`docs: ...`、`ci: ...`），非微小改动使用「标题 + 空行 + 简短正文」格式说明改动动机与影响，不添加 `Co-Authored-By` 等作者尾注。
