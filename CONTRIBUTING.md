# 贡献指南

欢迎提 PR。改动前先看一眼下面几条，尤其是古法约束和提交前检查——这两块卡得比较严。

---

## 环境

- **Node.js `>= 24`**。主程序只允许用内置模块（`node:sqlite`、`node:crypto`、`node:test`），`package.json` 里不要加 `dependencies`。
- 改 `packaging/tauri/` 才需要 Rust stable，依赖隔离在该目录内，`npm run desktop:tauri:install`。
- 实验脚本、临时数据库、截图产物统一放 `temp/`，不要提交，也不要在仓库根目录乱建文件。

---

## 古法与数据约束

这几条是项目的正确性底线，PR 和策略优化都不能碰：

1. **节气**：立春（太阳黄经 315°）换年柱，十二节（每 30°）换月建，不能用农历初一代替。
2. **起卦概率**：大衍筮法用 CSPRNG 模拟十八变，收敛到 `6: 1/16, 7: 5/16, 8: 7/16, 9: 3/16`；三钱卦按背阳 3、字阴 2，收敛到 `1:3:3:1`。
3. **流派隔离**：
   - 梅花易数里不要混入六亲、六神、世应、纳甲地支、旬空这些六爻概念，并保持「乾坤无互，互其变卦」；
   - 六爻变爻的六亲按本卦本宫五行排，注意「动爻不言散」「水土共长生于申」；
   - 周易古筮按朱熹《易学启蒙》0~6 爻变七法，包含乾用九、坤用六。
4. **经文**：`src/data/` 下的 64 卦 384 爻原文只接受有出处的勘误，运行时不允许改写原典数据。
5. **隐私**：API 响应、导出文件和日志里不能出现密码哈希、明文会话 Token、`token_hash` 或明文 AI API Key。同步会传输 Key，公网必须 HTTPS（本机与内网可用 HTTP），写入数据库前必须经过 `encryptSecret` 加密。

---

## 代码风格

### 后端与核心（`src/`）

- 标准 ESM，函数保持扁平，不做没有业务意义的抽象和兜底。
- 改表结构时递增 `src/db/schema.mjs` 的 `SCHEMA_VERSION`，并在 `initDatabaseSchema` 里补对应迁移；不要只改 `CREATE TABLE`。
- 顶层函数写 JSDoc，`src/`、`web/`、`skill/scripts/` 都算。
- 新增或修改 HTTP 接口时，安全响应头、2 MB 体积上限、RBAC 守卫和审计日志要一起覆盖。

### 前端（`web/`）

- 原生 HTML + CSS + ES Modules，不加构建步骤，不引 CDN。
- 不用 `backdrop-filter` 和 `transition: all`；抽屉和侧栏里不用 `position: sticky`，开关时保持 CLS 为 0。
- 不用原生 `confirm` / `alert` / `prompt`，走内置确认对话框。
- 1440 / 1024 / 768 / 390 四个断点和明暗主题下都不能横向溢出。
- AI 配置面板不引入 `temperature` 滑块，用上下文窗口和思考深度。

---

## 提交前检查

在项目根目录跑完：

```bash
npm test
npm run selfcheck

npm run check:skill-bundle
node dist/yijing-divination-skill/scripts/divine.mjs --selfcheck
```

`check:skill-bundle` 会重新打包并检查 `dist` 是否有未提交差异；有差异就按提示提交，别把旧包带进发行。

改了 Tauri 桌面壳再加：

```bash
node packaging/tauri/scripts/prepare-assets.mjs
cargo check --manifest-path packaging/tauri/src-tauri/Cargo.toml
cargo clippy --manifest-path packaging/tauri/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path packaging/tauri/src-tauri/Cargo.toml
```

---

## 提交信息

按模块拆成独立的提交（服务端、前端、部署、文档分开），每条提交能单独通过 `npm test`。信息用中文或语义化前缀都行，能说明改了什么、为什么改就够了。
