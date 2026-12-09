# Contributing Guide / 贡献与开发规范

欢迎参与 **易道卷宗（Yijing Divination）** 的研发、典籍校勘、测试验收与文档完善。为确保项目长期保持**零外部依赖、正统古法零失真、企业级代码卫生**，请在提交变更前仔细阅读本指南。

---

## 1. 开发环境准备

- **运行时**：Node.js `>= 24.0.0`（使用原生 ESM、`node:sqlite`、`node:crypto` 与 `node:test`，**主程序严禁引入任何外部 npm 运行依赖**，`package.json` 不得添加 `dependencies`）。
- **桌面端可选工具链**：仅在修改 `packaging/tauri/` 时需要 Rust `stable` 与 `npm run desktop:tauri:install`（依赖严格隔离在 `packaging/tauri/` 目录内）。
- **临时文件隔离**：所有实验脚本、临时 SQLite 数据库与截屏诊断产物必须统一放入工作区上层 `temp/` 对应子目录，严禁污染项目根目录或提交临时文件。

---

## 2. 不可逾越的古法与工程红线

任何 PR（包括 AI 策略优化器或代码重构）均严禁触碰以下底线：

1. **天文节气红线**：立春（太阳黄经 315°）换年柱、十二节（每 30°）换月建，绝不可用农历初一替代节气月建。
2. **古法概率红线**：大衍筮法必须由 CSPRNG 真实模拟 18 变分策并收敛于 `6: 1/16, 7: 5/16, 8: 7/16, 9: 3/16`；三钱金钱卦必须遵循背阳 3 字阴 2 并收敛于 `1:3:3:1`。
3. **严格流派隔离**：
   - 梅花易数严禁混入六亲、六神、世应、纳甲地支、旬空等六爻概念，并严守「乾坤无互，互其变卦」；
   - 京房纳甲六爻的变爻六亲必须严格依据**本卦本宫五行**排定，铭记「动爻不言散」「水土共长生于申」；
   - 周易古筮必须完整遵循朱熹《易学启蒙》0~6 爻变占七法及乾用九、坤用六。
4. **原典经文不可篡改**：`src/data/` 下 64 卦 384 爻与经传原文仅允许基于权威善本的严谨勘误，禁止任何运行时模块动态修改原典数据。
5. **安全与隐私红线**：
   - 严禁在 API 响应、导出文件或日志中泄露密码哈希、明文会话 Token、`token_hash` 或明文 AI API Key；
   - 跨端双向同步默认 `syncAiKeys = false`，绝不静默上传用户本地 AI 密钥。

---

## 3. 代码风格与前端卫生要求

### 后端与核心引擎（`src/`）
- 使用标准 ESM（`.mjs`），保持扁平清晰的函数结构，避免无业务意义的过度抽象与无效兜底。
- **顶层函数强制 JSDoc**：`src/`、`web/`、`skill/scripts/` 下**所有顶层函数**必须具备标准 `/** ... */` JSDoc 注释（由自动化门禁 `门禁4.4` 强制检验）。
- 新增或变更 HTTP API 时，须同步确保安全响应头、请求体上限校验、RBAC 权限守卫与 `audit_logs` 审计记录完整覆盖。

### 前端工作台（`web/`）
- 保持纯原生 HTML5 + CSS3 + ES Modules，零构建步骤、零外部 CDN 资源依赖。
- **渲染性能与交互硬规范**：
  - 严禁使用 `backdrop-filter` 与 `transition: all`；
  - 抽屉/侧栏容器内严禁使用 `position: sticky`，开关抽屉与弹窗须保持 `CLS = 0`；
  - 严禁调用原生 `window.confirm` / `window.alert` / `window.prompt`，所有交互确认必须走内置无障碍确认对话框；
  - 全部主流断点（`1440px` / `1024px` / `768px` / `390px`）与日/暗双主题均须保证 `0px` 横向溢出；
  - AI 配置面板遵守现代推理模型规范，不重新引入过时的 `temperature` 滑块。

---

## 4. 必跑验证门禁

提交前请在 `yijing-divination/` 目录执行全套验证并确认 **100% 通过**：

```bash
# 1. 全量自动化单元测试（历法、概率、六大古例、SQLite、AI、同步、RBAC、安全加固与 Tauri 契约）
npm test

# 2. 内置天文历法、概率与六大古例自检（须 15/15 PASS）
npm run selfcheck

# 3. 重新打包独立便携 Agent Skill 并校验脱离仓库独立运行（须 15/15 PASS）
npm run bundle-skill
node dist/yijing-divination-skill/scripts/divine.mjs --selfcheck
```

若改动涉及 Tauri 2 桌面壳（`packaging/tauri/`），请额外执行：

```bash
node packaging/tauri/scripts/prepare-assets.mjs
cargo check --manifest-path packaging/tauri/src-tauri/Cargo.toml
cargo clippy --manifest-path packaging/tauri/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path packaging/tauri/src-tauri/Cargo.toml
```

---

## 5. 提交信息规范

建议采用清晰、原子化的中文或语义化提交说明，按模块拆分提交（如服务端安全加固、前端交互优化、部署配置与文档更新分别提交），确保每次提交均可独立编译与通过 `npm test`。
