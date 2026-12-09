# 易经正统占卜排盘引擎与 AI Agent Skill（Yijing Divination）

> **“代码管排盘，模型管推演，古籍管依据，验卦促演进。”**  
> 一套**零外部运行依赖**（纯 Node.js 24 ESM + 原生 `node:sqlite` + 原生 HTML5/CSS3/SVG）、严格考据正统易学典籍的全链路排盘解卦系统，集成 **多服务商 AI 直接流式解卦**、**SQLite 持久化卦簿与验卦复盘**、**AI 策略针对性优化与版本回滚**，同源交付 **便携 AI Agent Skill**、**CLI 命令行工具** 与 **宣纸松烟美学 Web 交互工作台**。

---

## 一、项目定位与核心特性

市面大量“AI 算命 / 解卦工具”存在纯 LLM 心算排盘幻觉、农历初一误作节气月建、大衍筮法概率写错（甚至老阳老阴比例颠倒）、梅花与六爻规则杂糅、机械打分与巴纳姆鸡汤两头堵等顽疾。本项目基于对 **50 个开源术数项目与头部 Agent Skills**（`bazi-skill`、`mingyu`、`meihua-yishu`、`fortune-liuyao-skill`、`liuyao-divination`、`HeiGe-SuanMing`、`liuyao-engine`、`liuyao-tool` 等）的深度调研，以及对正统易学典籍的严谨考据，以**四层零幻觉同源架构**予以根治：

1. **三大正统易学体系，严格流派隔离、绝不混派**：
   - **京房纳甲六爻（文王卦）**：依《京氏易传》《火珠林》《黄金策》《增删卜易》《卜筮正宗》，完整展开八宫世应、纳甲干支、本宫定六亲（**变爻六亲严依本卦本宫五行**）、本宫纯卦寻飞伏神、日干起六神、月建旺衰与月破、日辰暗动 vs 日破（铭记“动爻不言散”）、水土共长生于申、真空/假空、回头生克、8 组化进/化退神、反伏吟、10 六冲卦 / 8 六合卦、三合局及 10 大分类取用神与应期规则。
   - **梅花易数**：依明刊《梅花易数》《皇极经世》，支持时间、报数、汉字起卦；完整计算体用、本/互/变/错/综五卦，严格落地**“乾坤无互，互其变卦”**古法特例，结合四季月令卦气旺衰、八卦万物类象与先天数动静应期，**绝对禁止混入六亲、六神、世应、旬空等六爻概念**。
   - **周易古筮（大衍筮法）**：依《周易》本经、《十翼》与朱熹《周易本义·筮仪》《易学启蒙》，真实模拟五十策“分二、挂一、揲四、归奇”十八变成卦，严格执行朱熹 **0~6 爻变占七法**（含 3 爻变“前十卦初爻不变主贞 / 后十卦初爻变主悔”及 6 爻变乾用九 / 坤用六）。
2. **天文级精准历法底座**：
   - 基于 Jean Meeus 太阳视黄经解析式精确求解 24 节气交节时刻：**立春（315°）换年柱，十二节（每 30°）换月建**，绝不误用农历初一；
   - 儒略日 JDN 零误差日干支 + 五虎遁月干 + 五鼠遁时干 + 1900–2100 农历对照（含闰月）；
   - 支持**真太阳时校正**（经度时差 + Spencer/Meeus 均时差 `EoT`）与**早晚子时换日口径切换**（`zi_23` 子初 23:00 换日 vs `midnight_00` 子正 00:00 换日）。
3. **忠于古法的真随机起卦数学**：
   - 全部起卦基于 `node:crypto` 密码学安全随机源（CSPRNG），大衍筮法严格收敛于 **`6: 6.25% (1/16), 7: 31.25% (5/16), 8: 43.75% (7/16), 9: 18.75% (3/16)`**；三钱金钱卦严格遵循正统古法（背=阳3、字=阴2：一背单7、两背拆8、三背重9、三字交6），严格收敛于 **`12.5% : 37.5% : 37.5% : 12.5%`**；支持线下手摇录爻自下而上防录反回显。
4. **经过程序校验的零幻觉古籍语料**：
   - 内置 `src/data/` 四大静态 JSON 底座（八卦类象与纳甲、64 卦 384 爻 + 乾用九/坤用六经传原文与古注白话精解、60 甲子与干支规则、10 大占问类别用神与古诀），经全量不变量验证与 **6 个《增删卜易》/《卜筮正宗》真实古例**端到端自动化回归。
5. **直连 AI 深度解卦 + 原生 SQLite 持久化 + 策略自优化闭环**：
   - **多服务商现代化 AI 直解与同盘追问**：原生支持 DeepSeek、OpenAI、Google Gemini、Anthropic Claude、通义千问、智谱 GLM、Kimi、Ollama 本地模型与任意 OpenAI 兼容网关；遵循现代旗舰/推理模型接口规范（默认不发送过时 `temperature`，支持在线拉取模型列表、`1M / 512K / 256K / 128K / 64K / 32K` 上下文窗口预设并按窗口自动扩展多轮追问与同类验卦参考预算、`自动 / 4K~64K` 输出上限与思考深度 400 优雅降级、SSE 流式实时输出与中断停止），以及离线本地策略规则深度推演兜底；
   - **Node 24 原生 SQLite 数据库持久化**（`data/yijing.db`，支持 `YIJING_DB_PATH` 覆盖）：6 张规范化表存储卦盘、AI 多轮对话、结构化验卦反馈、AI 服务配置（对外严格掩码脱敏）、策略演进版本与优化诊断日志，支持一键迁移旧版 `localStorage` 卦簿；
   - **基于本地验卦反馈的策略针对性优化**：统计各流派/占类准确率、应期偏早/吻合/偏晚分布与高频反馈标签，由 AI（或离线统计优化器）生成带字段级 Diff 对比的策略优化提案，经安全上下界裁剪后支持先审阅再采纳、版本演进对比与任意历史版本一键回滚，**绝对锁定古籍经文、纳甲世应、起卦概率、节气天文与流派隔离铁律不可篡改**。
6. **同源双形态交付**：
   - **便携 AI Agent Skill**（`skill/` 与一键打包的 `dist/yijing-divination-skill/`）：零依赖适配 Claude Code、Codex、Antigravity、OpenClaw 等客户端，内置 `SKILL.md` 零幻觉契约、5 册渐进披露典籍手册与完整 SQLite/AI/策略优化内核；
   - **宣纸松烟美学 Web 工作台**（`web/`）：零前端构建步骤，支持逐爻亲摇铜钱动画、大衍分策演练、高精度 SVG 本/互/变/错/综卦画、**左盘右断双向高亮联动**、AI 宗师实时流式直解与同盘追问、SQLite 卦簿与结构化验卦、策略演进仪表盘与一键版本回滚。

---

## 二、典籍考据与调研底座

项目前期沉淀了两份完整的考据与调研报告，均存放于 `research/` 目录供随时查阅：
- **开源生态与 Skill 工程调研**：[research/online-skills-and-projects.md](research/online-skills-and-projects.md)（实测核验 50 个 GitHub 术数仓库、MCP Server 与高星 Agent Skill，剖析八大“伪算命”顽疾）
- **易学典籍考据与算法规范**：[research/classical-books-and-rules.md](research/classical-books-and-rules.md)（考订四大谱系核心典籍版本年代、完整数学公式、不变量清单及 6 大经典古例回归断言）

核心典籍依据：
- **周易古筮系**：《周易》本经与《十翼》（《十三经注疏·周易正义》）、朱熹《周易本义》《易学启蒙》、尚秉和《周易尚氏学》、高岛吞象《高岛易断》、黄寿祺/张善文《周易译注》
- **京房纳甲六爻系**：《京氏易传》、《火珠林》、《黄金策》、《易林补遗》、野鹤老人《增删卜易》、王洪绪《卜筮正宗》
- **梅花易数系**：明刊《梅花易数》、邵雍《皇极经世》
- **历法天文系**：《钦定协纪辨方书》、许剑伟《寿星天文历》、Jean Meeus《Astronomical Algorithms》

---

## 三、快速开始：Web 交互排盘工作台

### 运行环境
- **Node.js >= 24**（内置原生 `node:sqlite` 与全局 `fetch`），**无需执行 `npm install`**，零外部 npm 运行依赖！

### 启动本地工作台

```bash
cd yijing-divination
npm start
# 或直接运行：
node src/server.mjs
# 指定自定义端口或 SQLite 数据库路径：
node src/server.mjs --port 3864 --db ./data/yijing.db
# 亦可通过环境变量预配 SQLite 路径与现代化外部 AI 服务：
# YIJING_DB_PATH / YIJING_AI_PROVIDER / YIJING_AI_BASE_URL / YIJING_AI_API_KEY / YIJING_AI_MODEL
# YIJING_AI_CONTEXT_WINDOW（如 1048576 或 1m / 512k）/ YIJING_AI_MAX_OUTPUT_TOKENS / YIJING_AI_REASONING_EFFORT（auto/low/medium/high/off）
```

浏览器访问 **`http://127.0.0.1:3864`** 即可进入宣纸松烟美学交互工作台（支持一键切换暗夜曜墨素银主题）：
1. **诚心起卦舞台**：切换六爻 / 梅花 / 周易古筮三大流派（按占类自动展示经验优化流派建议），支持三钱逐爻亲摇、大衍五十策分策推演、梅花时间/报数/汉字起卦、线下手摇防录反手动录爻，默认遵循当前激活策略的真太阳时与子时换日口径，排盘结果自动落盘 SQLite。
2. **左盘右断双向联动 + AI 宗师直解**：左侧呈现高精度 SVG 本/互/变/错/综卦画与专属排盘表，右侧集成规则总断、证据链联动与**「AI 宗师直解 · 同盘多轮追问」**面板（SSE 逐字流式输出、对话自动存库、支持本地规则深度推演兜底与导出内嵌 AI 解卦/验卦的古典卷宗 HTML）。
3. **SQLite 卦簿与结构化验卦**：支持多维筛选、旧 `localStorage` 记录一键迁入 SQLite、快捷与深度验卦反馈（应验结论、1~5 星准确度、应期偏早/吻合/偏晚对照、标准反馈标签与实况复盘）。
4. **策略演进中心**：多档位 AI 服务接入与连通性探测、验卦统计洞察仪表盘、AI 诊断与字段级 Diff 优化提案审阅、不可篡改古法铁律锁牌、策略版本时间线与任意历史版本一键回滚。
5. **六十四卦典籍藏经阁**：离线浏览、按卦名/拼音/八宫/六冲/六合检索全部 64 卦完整经传原文与静态纳甲盘。

---

## 四、AI Agent Skill 安装与使用指南

本项目提供符合 Agent Skills 开放标准的便携技能包，支持 **Claude Code、Codex、Antigravity、OpenClaw** 等主流 AI Agent 客户端。

### 4.1 一键打包完全自包含的便携 Skill

```bash
cd yijing-divination
npm run bundle-skill
# 或直接运行：
node skill/scripts/bundle-skill.mjs
```

打包完成后将在 `dist/yijing-divination-skill/` 生成**零外部依赖、可脱离本仓库独立运行**的完整技能目录：

```text
dist/yijing-divination-skill/
├── SKILL.md                             # 零幻觉契约、流派路由与五段式输出规范
├── references/
│   ├── 01-ritual-and-casting.md         # 占卜古礼、四大起卦概率、手动防录反与历法口径
│   ├── 02-liuyao-najia-rules.md         # 京房纳甲六爻铁律、用神原忌仇、暗动日破、飞伏与应期
│   ├── 03-meihua-yishu-rules.md         # 梅花易数独立断法、乾坤无互、体用生克与万物类象
│   ├── 04-zhouyi-classic-rules.md       # 朱熹《易学启蒙》七法、前十后十卦与高岛切事范式
│   └── 05-bibliography-and-cases.md     # 权威古籍书目索引与 6 大经典古例解构示范
└── scripts/
    ├── divine.mjs                       # 统一薄封装执行入口
    └── core/                            # 自包含零依赖排盘引擎与四大 JSON 语料库
```

### 4.2 安装到各 AI Agent 客户端

将打包后的 `dist/yijing-divination-skill/` 复制并重命名为 `yijing-divination` 放入对应技能目录即可：

- **Antigravity / Codex / 通用 Agent Skills**：复制到 `~/.agents/skills/yijing-divination/`（或项目 `.agents/skills/yijing-divination/`）
- **Claude Code**：复制到 `~/.claude/skills/yijing-divination/`（或项目 `.claude/skills/yijing-divination/`）
- **验证便携包可脱离仓库独立运行**：

```bash
node dist/yijing-divination-skill/scripts/divine.mjs --selfcheck
```

安装后直接在对话中自然提问（如“帮我用六爻摇一卦看下月跳槽是否顺利”“用梅花易数报数 18、27 测一下失物方位”“用大衍筮法起一卦看今年创业方向”），Agent 将自动遵循 `SKILL.md` 契约调用脚本排盘、按需读取对应典籍手册并输出带原典双锚点的专业解读。

---

## 五、CLI 命令行与 HTTP API 使用文档

### 5.1 CLI 命令行用法

可通过项目入口 `node src/cli.mjs` 或 Skill 封装入口 `node skill/scripts/divine.mjs` 调用（两者参数完全一致）：

```bash
# 运行内置自检（节气边界、大衍/铜钱概率、64卦不变量与6大古例）
node src/cli.mjs --selfcheck

# 1. 京房纳甲六爻 · 三钱摇卦（输出对齐文本排盘）
node src/cli.mjs --mode liuyao --method coins --category career \
  --question "本月应聘某核心岗位能否顺利录用" --format text

# 2. 京房纳甲六爻 · 手动录爻（自下而上：初爻→上爻）+ 成都真太阳时
node src/cli.mjs --mode liuyao --method manual --lines 7,8,9,7,6,8 --category wealth \
  --datetime "2026-05-12T15:30:00+08:00" --true-solar --longitude 104.07 \
  --question "该合作项目下季度能否回本盈利" --format json

# 3. 梅花易数 · 时间 / 报数 / 汉字起卦
node src/cli.mjs --mode meihua --method time --question "下午客户拜访是否顺利" --format text
node src/cli.mjs --mode meihua --method numbers --numbers 18,27 --question "遗失证件在何方" --format text
node src/cli.mjs --mode meihua --method text --text "春风得意" --question "此次出差走势" --format text

# 4. 周易古筮 · 严格大衍筮法（输出零幻觉 AI 解卦提示词）
node src/cli.mjs --mode zhouyi --method dayan --question "未来一年是否适合转行创业" --format prompt

# 5. 导出宣纸卷宗离线 HTML（支持 --out 直接落盘）
node src/cli.mjs --mode liuyao --method coins --category career --question "晋升评估" --format html --out chart.html

# 6. 直接查阅《周易》64 卦经传原文与静态纳甲（不摇卦）
node src/cli.mjs --lookup 水山蹇
node src/cli.mjs --lookup 1 --format json

# 7. 复现古籍验案（覆盖月建与日辰，如《增删卜易》古例 1：申月戊午日天山遁二爻动）
node src/cli.mjs --mode liuyao --method manual --lines 8,6,7,7,7,7 --month-branch 申 --day-ganzhi 戊午 --category health -q "自占病"

# 8. 排盘入库 SQLite 并直连已配置 AI 输出解卦（或加 --allow-local-fallback 走本地策略规则）
node src/cli.mjs --mode liuyao --method coins --category career -q "晋升答辩能否顺利通过" --save --ai

# 9. 记录本地验卦结果与反馈标签
node src/cli.mjs --verify partial --chart-id YJ-20260512-A1B2C3 --score 4 --timing late --tags "用神准确,应期偏晚,忽视空破" --actual "延后一周尘埃落定" --notes "待用神出空填实方应"

# 10. 运行策略针对性优化、查看策略版本与回滚历史版本
node src/cli.mjs --optimize --focus "针对近期应期偏晚与空破反馈校准"
node src/cli.mjs --optimize --apply
node src/cli.mjs --strategy-list
node src/cli.mjs --strategy-rollback 1
```

**常用 CLI 参数一览**：
- `--mode`：`liuyao`（默认）\| `meihua` \| `zhouyi`
- `--method`：`coins` \| `dayan` \| `time` \| `numbers` \| `text` \| `manual`
- `--category`：`wealth` \| `career` \| `marriage_male` \| `marriage_female` \| `exam` \| `health` \| `travel` \| `missing` \| `lawsuit` \| `house` \| `general`
- `-q`, `--question <文本>`：占问事项
- `--lines <6个数>`：手动录爻，逗号分隔自下而上（`6`老阴、`7`少阳、`8`少阴、`9`老阳）
- `--numbers <数字>` / `--text <汉字>` / `--omen <外应>`：梅花专用参数
- `--datetime <时间>` / `--true-solar` / `--no-true-solar` / `--longitude <东经>` / `--day-boundary <zi_23|midnight_00>`：时空与历法口径
- `--month-branch <地支>` / `--day-ganzhi <干支>`：古例回归干支覆盖
- `--lookup <1..64或卦名>`：直接查询《周易》64 卦原文与静态纳甲
- `--seed <种子>`：可选确定性种子（用于复现或测试）
- `--format <text|json|prompt|html>` / `--out <文件路径>`：输出格式与落盘路径
- `--save` / `--db <路径>`：写入 SQLite 卦簿数据库并遵循当前激活策略
- `--ai` / `--follow-up <追问>` / `--allow-local-fallback`：直连已激活 AI 服务输出深度解卦或同盘追问
- `--verify <accurate|partial|inaccurate|pending>` + `--chart-id <编号>` + `--score <1..5>` + `--timing <early|exact|late|missed|na>` + `--tags <标签>` + `--actual <实况>` + `--notes <备注>`：记录本地验卦反馈
- `--optimize` + `--apply` / `--focus <诉求>` / `--prefer-ai` / `--no-ai`：运行策略诊断与优化
- `--strategy-list` / `--strategy-rollback <id>`：列出策略演进版本或一键回滚激活指定版本
- `--selfcheck`：运行全套快速自检

### 5.2 HTTP API 端点一览（`node src/server.mjs`，默认 `http://127.0.0.1:3864`）

| 方法与路径 | 用途说明 |
| :--- | :--- |
| `GET /api/health` | 服务健康检查 |
| `GET /api/meta` | 返回占问类别、八卦、64 卦摘要、典籍、流派说明，以及 `feedbackTags`、`providerPresets`、`aiPresets`（上下文窗口/输出上限/思考深度预设）、`immutableLaws`、`activeStrategy`、`aiStatus` |
| `GET /api/hexagram/:number` | 返回文王序 `1..64` 指定卦的完整经传原文、静态纳甲排盘及互/错/综卦摘要 |
| `POST /api/cast-step` | 单爻 CSPRNG 真随机摇钱/大衍分策过程 |
| `POST /api/divine` | 依当前 SQLite 激活策略排盘并默认落盘（`save: false` 跳过存库），返回完整盘面、`strategy` 与 `saved` 标记 |
| `POST /api/export-html` | 导出宣纸卷宗离线 HTML（传 `chartId` 且库中有 AI 解卦/验卦记录时自动一并渲染） |
| `GET /api/readings` | 分页与多维检索 SQLite 卦簿（支持 `mode` / `category` / `outcome` / `search` / `limit` / `offset`） |
| `GET /api/readings/:chartId` | 读取单卦完整记录（含 `reading`, `chart`, `verification`, `interpretations`, `strategy`） |
| `DELETE /api/readings/:chartId` | 删除卦盘并级联清理其 AI 解卦与验卦记录 |
| `POST /api/readings/import` | 批量迁移旧版 `localStorage` 卦簿数组至 SQLite |
| `PUT /api/readings/:chartId/verify` | 保存/更新本地验卦结果与用户反馈标签，返回 `{ verification, analytics, suggestOptimize }` |
| `GET /api/analytics` | 返回全量验卦统计、流派/占类准确率、应期分布、高频反馈标签与策略版本对比 |
| `GET /api/ai/configs` | 获取全部 AI 服务配置（API Key 严格掩码脱敏） |
| `POST /api/ai/configs` | 新增或更新现代化 AI 服务配置（支持 `contextWindow` / `maxOutputTokens` / `reasoningEffort`，编辑留空或传掩码保留原库密钥，支持 `isActive`） |
| `POST /api/ai/configs/:id/activate` | 切换激活指定 AI 服务配置 |
| `DELETE /api/ai/configs/:id` | 删除指定 AI 服务配置 |
| `POST /api/ai/models` | 在线拉取服务商可用模型列表（支持传 `id`/`configId` 自动复用库中密钥，兼容 OpenAI `/models`、Ollama `/api/tags`、Gemini、Anthropic） |
| `POST /api/ai/test` | 探测待测或当前激活 AI 服务连通性与响应延迟（不发送过时 `temperature`） |
| `POST /api/ai/interpret` | 直连 AI 深度解卦与同盘多轮追问；`stream: true` 时返回 SSE（`meta`/`delta`/`done`/`error`，支持客户端断开实时中止上游流并在事件中返回 `contextWindow`/`reasoningEffort`/`maxOutputTokens`/`latencyMs`），对话自动留库 |
| `GET /api/strategy/current` | 获取当前激活策略、不可篡改古法铁律与参数安全边界 |
| `GET /api/strategy/versions` | 获取全部策略演进版本列表 |
| `PUT /api/strategy/current` | 人工微调策略，经 `validateAndClampStrategyPatch` 安全裁剪后生成并激活新版本 |
| `POST /api/strategy/versions/:id/activate` | 一键回滚/切换激活任意历史策略版本 |
| `GET /api/strategy/optimizations` | 查看历史策略优化诊断与提案记录 |
| `POST /api/strategy/optimize` | 基于本地验卦统计与反馈运行 AI/统计策略优化（`apply: false` 生成提案审阅，`apply: true` 立即生效） |
| `POST /api/strategy/optimizations/:id/apply` | 采纳并生效某条策略优化提案 |
| `POST /api/strategy/optimizations/:id/reject` | 驳回某条策略优化提案 |

---

## 六、项目目录结构与自动化测试

```text
yijing-divination/
├── package.json                     # 纯 ESM 配置与 scripts (start/cli/test/selfcheck/bundle-skill)
├── README.md                        # 本项目总览与使用文档
├── research/                        # 调研与典籍考据报告
│   ├── online-skills-and-projects.md
│   └── classical-books-and-rules.md
├── src/
│   ├── data/                        # 经过 100% 不变量校验的四大正统静态 JSON 底座
│   ├── core/                        # 同源纯 ESM 计算核（calendar/casting/liuyao/meihua/zhouyi/divine）
│   ├── db/                          # Node 24 原生 SQLite 持久化层（database.mjs）
│   ├── ai/                          # 多服务商 AI 调用、零幻觉直解、策略安全边界与闭环优化器
│   ├── cli.mjs                      # 命令行排盘、入库、直连 AI 解卦、验卦与策略优化入口
│   └── server.mjs                   # 零依赖本地 HTTP/SSE API 与静态托管服务
├── data/                            # 默认本地 SQLite 数据库目录（yijing.db，运行时自动生成）
├── web/                             # 宣纸松烟美学交互前端（零构建纯 HTML/CSS/ESM/SVG）
├── skill/                           # AI Agent Skill 源码（SKILL.md + 5 册 references + scripts）
├── dist/                            # 一键打包产出的完全自包含便携 Skill 包
└── tests/                           # Node.js 原生 node:test 自动化测试套件
```

### 运行全套自动化验证测试

```bash
cd yijing-divination
npm test
npm run selfcheck
```

测试套件涵盖四大核心自动化门禁：
1. **天文历法与真太阳时测试**：2024 立春前后精确换年换月建、多节气边界、日干支金标（`2000-01-01` 戊午、`2024-01-01` 甲子）、晚子时 `zi_23` vs `midnight_00`、西部经度时差与均时差（2 月 `-14.2 min` / 11 月 `+16.4 min`）、闰月农历转换。
2. **起卦大样本蒙特卡洛概率测试**：大衍筮法 10 万次收敛于 `6.25% / 31.25% / 43.75% / 18.75%`、金钱卦 10 万次收敛于 `12.5% / 37.5% / 37.5% / 12.5%`、梅花余 0 取 8/6 边界。
3. **京房纳甲全 64 卦不变量与 6 大古例端到端回归**：验证《增删卜易》（5 例）与《卜筮正宗》（1 例）全部宫位、世应、旬空、六神、变爻依本宫六亲、飞伏神、暗动、化退、化合与三合局。
4. **梅花易数、周易古筮与独立 Skill 包验证**：验证“乾坤无互，互其变卦”、梅花无六亲六神混入、朱熹 0~6 爻变占七法及便携 Skill 脱离仓库独立执行。

---

## 七、古礼原则与现代理性声明

- **传统占筮古礼四律**：**不诚不占**（诚心专念）、**不义不占**（合于道义法规）、**不疑不占**（决疑而占）、**一事不二占**（《周易·蒙》“初筮告，再三渎，渎则不告”）。
- **文化研究与理性决策边界声明**：本项目严格遵循《周易》《增删卜易》《卜筮正宗》《梅花易数》及现代天文历算规范构建，旨在传承中华传统易学文化、提供古典象数研习工具与多视角辅助决策框架。所有排盘与解卦内容**不构成医疗诊断、法律意见、金融投资建议或绝对宿命预言**；重大现实抉择请始终结合客观事实、科学依据与专业人士意见独立审慎判断。
