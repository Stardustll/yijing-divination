# 在线算命、解卦 AI Agent Skills 与开源生态深度调研报告

> **调研范围**：GitHub、ClawHub（OpenClaw）、skills.sh、MCP Server 生态、开源历法与术数排盘引擎、Web/桌面可视化排盘项目与提示词体系  
> **覆盖术数**：周易古筮（大衍筮法）、京房纳甲六爻、梅花易数、四柱八字、紫微斗数、奇门遁甲、大六壬、太乙神数及综合术数工作台  
> **数据核验说明**：本报告列举的 **50 个核心 GitHub 开源仓库**均经过 GitHub REST API 实时元数据核验（验证仓库存续、Star 数、开发语言、开源协议与最近维护状态），并拉取研读了 15 个头部代表项目的原始 `README.md` 与架构规范；调研过程中检索到的失效链接（如 `dajiaohuang/divination-skills` 返回 HTTP 404）以及名实不符仓库（如 `eamanc-lab/fortune-telling-skills` 实为西方十二星座运势生成，并非东方术数）均已剔除或明确甄别。

---

## 目录

1. [生态全景与核心发现](#一生态全景与核心发现)
2. [AI Agent Skills 生态全景（GitHub / ClawHub / skills.sh）](#二ai-agent-skills-生态全景github--clawhub--skillssh)
3. [MCP Server 与工具链接口生态](#三mcp-server-与工具链接口生态)
4. [权威开源历法底座、术数排盘引擎与可视化应用](#四权威开源历法底座术数排盘引擎与可视化应用)
5. [行业痛点与“伪算命”缺陷深度剖析](#五行业痛点与伪算命缺陷深度剖析)
6. [给本项目（Skill + 可执行排盘解卦项目）的架构与差异化设计建议](#六给本项目skill--可执行排盘解卦项目的架构与差异化设计建议)

---

## 一、生态全景与核心发现

2025–2026 年，围绕《易经》、六爻、梅花易数、八字、紫微斗数、奇门遁甲等传统术数的开源技术生态经历了明显的**代际跃迁**，大致可划分为三个演进阶段：

| 演进代际 | 时间特征 | 核心架构模式 | 代表项目 | 典型局限 |
| :--- | :--- | :--- | :--- | :--- |
| **第一代：纯 Prompt 包装 / 轻量聊天壳** | 2023–2024 | 前端表单 + System Prompt 直连 LLM | `dreamhunter2333/chatgpt-tarot-divination`（1,022★） | LLM 直接“心算”干支、节气与纳甲，幻觉严重，同盘复问结论漂移 |
| **第二代：专用排盘库 + MCP 工具外挂** | 2025 | 确定性历法/术数库封装为 MCP Server（stdio / Streamable HTTP），模型调工具取盘面 JSON | `cantian-ai/bazi-mcp`（436★）、`SiwuXue/ziwei-mcp`（24★）、`SpenserCai/qimen-rs`（11★） | 解决了“算错盘”，但若缺少结构化解卦方法论约束，模型仍易泛泛而谈或漏看关键规则 |
| **第三代：确定性引擎 + 古籍真值层 + 工程化 Agent Skill + 美学可视化** | 2025 末–2026 | **本地确定性计算 → 规则事实/证据层展开 → `SKILL.md` 分步推理契约与典籍切片 → 事实一致性审计 → 传统美学交互前端/HTML 卷宗输出** | `jinchenma94/bazi-skill`（4,388★）、`Brhiza/mingyu`（632★）、`muyen/meihua-yishu`（220★）、`ml8s/liki`（109★）、`HeiGeAi/HeiGe-SuanMing`（81★）、`shubhaviatiningsih-byte/fortune-liuyao-skill`（79★） | 生态爆发快、分化明显；单术数垂类仍存在历法口径不统一、起卦概率失真、缺少跨古例自动化回归等缺口 |

**四大核心行业共识**：
1. **“代码管排盘，模型管推演，古籍管依据”已成绝对铁律**：高星标杆项目无一例外禁止 LLM 心算干支、节气、纳甲与世应。
2. **零依赖/低门槛决定 Skill 传播力**：`jinchenma94/bazi-skill` 仅凭“纯 Python 标准库无 `pip` 依赖 + 清晰 `SKILL.md` + 九大典籍参考”即斩获 **4,388 Stars**；`fortune-liuyao-skill` 则选择直接 vendor 内置 MIT 协议的 `lunar_python` 实现 `python -S` 零外部依赖运行。
3. **跨实现差分验证成为可信度分水岭**：头部硬核引擎不再自说自话，而是以 `sxtwl` + `lunar-python` 双历法交叉校验，以 `bopo/najia`、`yigram-najia-rules`、`iztro` 或经典古例作为差分预言机（differential oracle）纳入 CI 门禁。
4. **分发渠道以 GitHub + `npx skills add` + ClawHub 为主**：`skills.sh` 偏重软件工程类技能（React/Git/API），传统术数 Skill 极少在 `skills.sh` 核心索引中直接曝光，而是通过 GitHub 仓库配合 `npx skills add <owner>/<repo>`、Claude Code `.claude/skills/` 或 OpenClaw 的 **ClawHub** 技能市场广泛流行。

---

## 二、AI Agent Skills 生态全景（GitHub / ClawHub / skills.sh）

### 2.1 GitHub 核心 Agent Skills 仓库全景表（全部经 API 实时核验）

| 仓库名与直链 | Stars | 主语言 | 协议 | 覆盖术数 | 核心架构亮点与代表意义 |
| :--- | :---: | :---: | :---: | :--- | :--- |
| [jinchenma94/bazi-skill](https://github.com/jinchenma94/bazi-skill) | **4,388** | Python | MIT | 四柱八字 | **现象级爆款 Skill**。采用极简 `SKILL.md` + `scripts/pai_pan.py`（纯 Python 标准库，零 `pip` 依赖）+ 4 份 `references/`（含九大命理经典规则摘要）+ 回归测试 `test_pai_pan.py`，交互式收集生辰并触发分析。 |
| [Brhiza/mingyu](https://github.com/Brhiza/mingyu) | **632** | TypeScript | MIT | **48 项全术数**（含六爻/梅花/周易/八字/紫微/奇门/大六壬等） | **开源界全栈航母**。同源支持 Web 工作台（`sydf.cc`）、Agent Skill（`skills/mingyu/SKILL.md`）、MCP（Router/Full 双模式）、REST API 与离线单文件 CLI；内置端侧 2.2 MiB INT8 量化意图路由模型、完整《周易》64 卦与 4,096 条《焦氏易林》。 |
| [muyen/meihua-yishu](https://github.com/muyen/meihua-yishu) | **220** | Python | CC BY-NC-SA 4.0 | 梅花易数（兼测字/十应） | **梅花易数 Skill 标杆**。支持秒级/时辰时间起卦、数字/声音/颜色/方位起卦；通过体用生克 + 卦德双透镜及本/互/变/错/综五卦视野解读；自带实证评测报告，明确反对“五行生克机械打分”，同时兼容 Claude Code、ChatGPT Custom GPT 与 Gemini Gems。 |
| [weizeW/mingli-skills](https://github.com/weizeW/mingli-skills) | **114** | Python | 未声明 | 紫微/八字/六爻/印占/奇门 | 面向 Claude Code / LLM Agent 的 5 大术数工程化 Skill 体系。 |
| [ml8s/liki](https://github.com/ml8s/liki) | **109** | Python | MIT | 八字/紫微/六爻/奇门/风水/择日/起名 | **真值表驱动典范**。`npx skills add ml8s/liki` 安装，对接 MCP Streamable HTTP 引擎；内置 **829 条古籍真值表断言**（893 条件组、1,355 条件行，每条溯源原典）、192 个节气边界三库（`lunar-python`/`sxtwl`/`bazi-calculator`）强一致校验、未知时辰事件考时校准，以及 SHA-256 证据摘要。 |
| [xuemian168/bazi-skill](https://github.com/xuemian168/bazi-skill) | **84** | Python | Apache-2.0 | 八字/紫微/合婚/择日 | 面向 Codex 与 Claude Code 的八字/紫微 Skill，强调真太阳时校正与查表计算分离。 |
| [HeiGeAi/HeiGe-SuanMing](https://github.com/HeiGeAi/HeiGe-SuanMing) | **81** | Python | PolyForm NC | 八字/紫微/梅花/六爻/奇门/数字八星 | **可审计推演标杆**。“脚本先算准，方法论再解释”，每条断语强制标注推理链（孤证不立、至少双处佐证）；六爻以京房回归测试钉死、奇门支持拆补/置闰双法；自动输出雅致脱敏 HTML 命书并附“白话翻译框”。 |
| [shubhaviatiningsih-byte/fortune-liuyao-skill](https://github.com/shubhaviatiningsih-byte/fortune-liuyao-skill) | **79** | Python | Apache-2.0 | **京房纳甲六爻** | **六爻 Skill 教科书范本**。内置 vendored `lunar_python==1.4.8`（支持 `python -S --selfcheck` 零依赖自检）；支持自动/逐次/手动三钱（回显爻值数组防录反）；确定性展开排盘与规则事实（伏神、进退神、空破、应期条件），反对机械打分，支持聊天完整解读 + 独立 HTML 卦盘合并导出。 |
| [dhicoc/chinese-traditional-wisdom-skill](https://github.com/dhicoc/chinese-traditional-wisdom-skill) | **32** | TypeScript | MIT | 八字/紫微/六爻/梅花/奇门/大六壬/太乙/皇极/风水/五运六气 | **本地优先传统文化咨询 Skill**。含 24 个工作区的纯前端可视化 Dashboard + 32 个本地 CLI 工具 + 30 篇古籍书库 + 6 份确定性 JSON 映射表；严格区分“本地计算事实 / 传统解释 / 现实建议”三层边界。 |
| [Johnson-Jia/liuyao-divination](https://github.com/Johnson-Jia/liuyao-divination) | **14** | Python | MIT | **京房纳甲六爻** | **模块化典籍 + 古例回归标杆**。`SKILL.md` 搭配 **13 册精细技法 `references/`**（专章辨析暗动 vs 日破、贵≠旺、空墓、化进化退等易错点）；内置 `data/zhouyi.json` 公有领域经文与经典手工验证卦例 `pytest` 测试；支持输出古典卷宗风格 HTML 报告。 |
| [Fyrgo8/meihua-divination-skill](https://github.com/Fyrgo8/meihua-divination-skill) | **8** | Python | 未声明 | 梅花易数 | 面向 Codex 的结构化梅花解卦 Skill，定“九步解卦法”，严守红线：**绝不混用六爻纳甲（六亲/六神/世应）体系**，强调卦义先行、动静定体用、月令结合卦气看旺衰。 |
| [wuji-labs/hetu-luoshu](https://github.com/wuji-labs/hetu-luoshu) | **4** | Python | MIT | 易经辩证思维（非占卜） | **对照样本**：明确声明“Not divination”，仅将《易经》阴阳变易、叩两端、执两用中转化为复杂系统决策与思维推演 Skill。 |
| [DENGYUFAN0/qigua-skill](https://github.com/DENGYUFAN0/qigua-skill) | **2** | Python | MIT | 易经起卦决策预演 | Claude Code Skill + DeepSeek API Agent 双模式，使用 Python `secrets` 真随机起卦，明确“排盘归代码、解卦归模型（《梅花易数》+《高岛易断》）、事实定夺”。 |
| [lizecheng2021-maker/metaphysics-synthesis-skill](https://github.com/lizecheng2021-maker/metaphysics-synthesis-skill) | **1** | Python | MIT | 八字/梅花/六爻/风水/塔罗 | 面向 Codex 的多范式综合 Skill，强调输入契约（input contracts）与有界证据（bounded evidence）。 |

> **甄别说明**：部分第三方检索摘要将 [eamanc-lab/fortune-telling-skills](https://github.com/eamanc-lab/fortune-telling-skills)（30★）归入东方术数合集，但经核查其真实仓库定位为“十二星座运势生成器”（Western Horoscope Skill），不属于中国易学/命理体系。

### 2.2 OpenClaw / ClawHub 与 skills.sh 平台分布现状

1. **ClawHub（OpenClaw 生态）**：
   - 赛博术数是 ClawHub 上下载量极高的消费级垂类（通过 `openclaw skills install` 安装后可直接对接飞书、Telegram、Discord、WhatsApp 等聊天渠道）。
   - 代表条目包括综合类高下载 Skill（如 `@wscats/university-applications` 别名“命理大师”，下载量超 2.4 万次）、专业排盘对接类（如 `cnyouker/xungu-query`“循古排盘”，覆盖八字/紫微/奇门/六爻/大六壬），以及专项六爻与梅花 Skill（如 `liuyao-yijing`、`liuyao-divination` 等）。
   - **生态特点与隐患**：ClawHub 上存在大量仅由纯 Prompt 拼凑的“大杂烩”Skill（一套提示词声称精通八字、紫微、奇门、六爻、风水、塔罗十余种体系），缺少确定性计算脚本与典籍校对，容易落入纯 LLM 幻觉陷阱；真正靠谱的条目通常是挂载了本地引擎或远程确定性 API 的桥接型 Skill。
2. **skills.sh 与 `npx skills` CLI 生态**：
   - `skills.sh` 主站收录偏向软件开发与工程工作流（React、TypeScript、安全、文档自动化等），几乎没有原生官方索引的玄学/占卜类条目。
   - 但 `npx skills add <owner>/<repo>` 工具本身已成为跨客户端（Claude Code / Codex / Cursor / OpenClaw）安装 GitHub 命理 Skill 的事实标准命令（如 `ml8s/liki`、`Brhiza/mingyu`、`shubhaviatiningsih-byte/fortune-liuyao-skill` 均将其作为首选安装方式）。

### 2.3 头部高星 Skill 的 `SKILL.md` 工程结构共性

拆解上述头部 Skill（`bazi-skill`、`fortune-liuyao-skill`、`liuyao-divination`、`meihua-yishu`、`HeiGe-SuanMing`），优秀的术数 Skill 目录结构高度趋同于 **“四件套模式”**：

```text
<skill-root>/
├── SKILL.md            # 触发词、输入信息收集契约、强制调用脚本指令、断法步骤、输出格式与伦理红线
├── scripts/            # 零依赖或轻量确定性计算脚本（起卦/历法/排盘/自检 --selfcheck / HTML报告生成）
├── references/         # 按术数环节拆分的渐进披露（Progressive Disclosure）古籍规则切片与速查表
└── tests/ & examples/  # 金标古例回归测试与差分验证脚本，防止修改规则引入静默退化
```

---

## 三、MCP Server 与工具链接口生态

Model Context Protocol（MCP）让本地或云端排盘引擎可以直接以标准化 JSON-RPC Tool 的形式接入 Claude Desktop、Cursor、Cline、Codex 等客户端。

### 3.1 主流术数 MCP Server 全景表（均经核验）

| 仓库名与直链 | Stars | 语言 | 覆盖术数 | 传输协议 | 暴露工具与核心接口特点 |
| :--- | :---: | :---: | :--- | :--- | :--- |
| [Brhiza/mingyu](https://github.com/Brhiza/mingyu) | **632** | TypeScript | 48 项全术数 | Streamable HTTP & stdio | **首创 Router / Full 双模式**：`?mode=router` 仅暴露 4 个核心路由工具，相比全量模式节省 **约 97% 上下文 Token**；提供 `repromptToken` 支持基于原盘无损追问。 |
| [cantian-ai/bazi-mcp](https://github.com/cantian-ai/bazi-mcp) | **436** | TypeScript | 四柱八字 | Streamable HTTP & stdio | **标杆八字 MCP**（脱胎于 GPT Store 热门参天八字 GPT）。核心工具：`getBaziDetail`（公/农历排盘，含 `eightCharProviderSect` 控制早晚子时）、`getSolarTimes`（四柱反推公历时间）、`getChineseCalendar`（干支/节气/黄历转换）。 |
| [ml8s/liki](https://github.com/ml8s/liki) | **109** | Python/Remote | 7 大术数 | Streamable HTTP | **计算与解读端点分离**：免费端拆分为 `engine/mcp`（确定性天文排盘）与 `counsel/mcp`（真值表规则匹配），输出附带 SHA-256 摘要。 |
| [SiwuXue/ziwei-mcp](https://github.com/SiwuXue/ziwei-mcp) | **24** | JavaScript | 紫微斗数 | stdio | 基于 Node.js 的紫微斗数排盘与命理分析 MCP 工具包。 |
| [zhishengyk/liuyao](https://github.com/zhishengyk/liuyao) | **15** | Python | 六爻 | stdio / 本地工具 | 结合离线排盘与古籍（《卜筮正宗》《增删卜易》）RAG 检索的六爻工具链。 |
| [shunshi-ai/bazi-reader-mcp](https://github.com/shunshi-ai/bazi-reader-mcp) | **12** | TypeScript | 四柱八字 | stdio | 引擎与协议分离架构：`shunshi-bazi-core`（无框架纯 TS 计算核）+ 极薄 MCP 适配层，默认启用真太阳时校正。 |
| [SpenserCai/qimen-rs](https://github.com/SpenserCai/qimen-rs) | **11** | Rust | 奇门遁甲 + 八字 | stdio & Streamable HTTP | 基于 `qimen-core`（Rust + `tyme4rs`），一套核心同步产出 Rust Crate、PyPI、npm、WASM、CLI 与 `qimen-mcp`；显式声明 `utc_offset_minutes` 与 `day_boundary: "zi_start"`，拒绝隐式读取宿主机时区。 |
| [NortonHuang-SUFE/MCP-Liuyao](https://github.com/NortonHuang-SUFE/MCP-Liuyao) | **6** | Node.js | 六爻 | stdio | `npx -y mcp-server-liuyao` 开箱即用，支持铜钱起卦与真太阳时结合的轻量六爻 MCP。 |
| [PeterYuen/ziwei-mcp](https://github.com/PeterYuen/ziwei-mcp) | **3** | TypeScript | 紫微斗数 | stdio & Streamable HTTP | **极高工程洁癖范本**：10 个工具，纯 Node stdlib 实现 JSON-RPC（零框架依赖），HTTP 端带 256-bit Bearer Token 鉴权、SSE 保活与并行批量统计 worker；严格固定上游引擎 commit 哈希并在调用前统一做真太阳时校正。 |
| [ronload/bazi-flex-mcp](https://github.com/ronload/bazi-flex-mcp) | **2** | TypeScript | 四柱八字 | stdio | 基于 `shunshi-bazi-core`，专门解决“**未知出生时辰**”场景的柔性排盘与真太阳时校正。 |
| [wenyili/iching-mcp](https://github.com/wenyili/iching-mcp) | **1** | JavaScript | 周易古筮 | stdio | 轻量周易起卦与 64 卦经文查询 MCP。 |
| [shunshi-ai/liuyao-mcp](https://github.com/shunshi-ai/liuyao-mcp) | **0** | Python | 六爻 | stdio | 通过 `uvx` 锁定 Git Tag 启动，核心工具 `castHexagram`（支持 `manual`/`coin`/`time`/`number` 四模式，输入 `lines` 自下而上 0/1 编码与 `moving: [1..6]`），显式标注流派口径（`sect=1`，23:00 换日，无真太阳时）。 |

### 3.2 MCP 接口设计的五大最佳实践

1. **工具精简与路由模式（Context-Aware Routing）**：当术数类别增多时，切忌一次性暴露几十个冗长 JSON Schema 工具。`Brhiza/mingyu` 证明采用 3–4 个聚合/路由工具（如 `list_methods` / `cast_and_chart` / `lookup_classic` / `reprompt`）可节省 90%+ 上下文开销。
2. **绝不隐式读取系统时区，显式暴露历法口径参数**：如 `cantian-ai/bazi-mcp` 的 `eightCharProviderSect`（早晚子时切换）与 `SpenserCai/qimen-rs` 的 `utc_offset_minutes`、`day_boundary`，任何影响干支边界的假设都必须明文化、参数化。
3. **起卦输入契约防反转**：六爻手输入极易出现“自上而下”与“自下而上”录反。优秀接口（如 `shunshi-ai/liuyao-mcp` 与 `fortune-liuyao-skill`）均在 Schema 中强约束索引 0 = 初爻（底爻），并要求回显确认。
4. **“原盘锁死”机制（防重复起卦）**：遵循古礼“一事不二占”，通过返回结构化盘面 ID 或 `repromptToken` 保证多轮追问始终基于同一张盘，严禁模型在用户追问细节时二次调用起卦工具。
5. **纯算核与传输层彻底解耦**：如 `shunshi-ai`（`core` + `mcp`）与 `SpenserCai/qimen-rs`（`qimen-core` → CLI / WASM / Python / Node / MCP），确保同一套确定性算法既能服务 AI Agent，也能直接驱动 Web 前端，保证**跨端字节级同输入同盘**。

---

## 四、权威开源历法底座、术数排盘引擎与可视化应用

### 4.1 主流天文历法库高精度横向对比

排盘精准度的第一道生命线是**节气交节时刻**、**真太阳时**与**干支历转换**。开源界最权威的四大历法底座对比如下：

| 开源库与直链 | Stars | 语言生态 | 底层天文模型 | 节气交节精度 | 真太阳时支持 | 早晚子时口径 | 适用定位 |
| :--- | :---: | :--- | :--- | :--- | :--- | :--- | :--- |
| [6tail/lunar-javascript](https://github.com/6tail/lunar-javascript)<br>[6tail/lunar-python](https://github.com/6tail/lunar-python) | **1,770**<br>**709** | JS / Python / Java / Go / C# 等 | 寿星算法近似 + 历表 | 分钟级（与官方天文台误差极小，广泛用于民用与常规排盘） | 不直接内置经纬度真太阳时，需上层封装经度+均时差修正 | 原生支持 `sect=1`（23:00 换日）与 `sect=2`（00:00 换日） | 零依赖、开箱即用，自带神煞、纳音、二十八宿、建除、八字十神，社区应用最广 |
| [6tail/tyme4ts](https://github.com/6tail/tyme4ts)<br>[6tail/tyme4py](https://github.com/6tail/tyme4py)<br>[6tail/tyme4rs](https://github.com/6tail/tyme4rs) | **529**<br>**98**<br>**78** | TS / Python / Rust / Java / Go / PHP | 新一代高精度天文算法（`lunar` 现代升级版） | **亚分钟级**（实测对标香港天文台 72 个节气误差多在 0.5 分钟内） | 需配合经度 + 均时差（Equation of Time）封装 | 原生支持多流派干支与早晚子时切换 | 不可变对象设计、类型安全、模块化更优雅，是 **2025–2026 新项目首选历法底座**（`Brhiza/mingyu`、`qimen-rs` 均采用） |
| [yuangu/sxtwl_cpp](https://github.com/yuangu/sxtwl_cpp) | **260** | C++ Core + Python (`pip install sxtwl`) / Java / C# | 许剑伟《寿星天文历》VSOP87 行星历表 | **秒级**（支持公元前 722 年至今，对标紫金山天文台实历） | 底层具备高精度太阳黄经/行星历计算能力，便于构建真太阳时 | 提供底层干支接口，流派规则由上层自控 | 对历史跨度与节气秒级精度要求严苛的后端引擎，常与 `lunar-python` 搭配做双库交叉验证（如 `yaomancy/liuyao-engine`） |
| `astronomy-engine` + `caelus` + `tyme4ts`（组合架构） | — | TypeScript / 浏览器纯前端 | VSOP87 / 现代星历引擎 + 离线 WGS-84 省市经纬度 | **秒级** | **原生完整支持**：平太阳时 + 经度时差 + 均时差 + 中国 1986–1991 历史夏令时 | 完整可配 | `Brhiza/mingyu` 采用的现代纯前端高精度方案，兼顾零后端隐私与天文级精度 |

> **关键工程细节（真太阳时与节气）**：
> - **年柱交界**：严格以**立春**（太阳视黄经 $315^\circ$）交节精确时刻为准，**绝非农历正月初一**。
> - **月建/月柱交界**：严格以**十二节**（立春、惊蛰、清明、立夏、芒种、小暑、立秋、白露、寒露、立冬、大雪、小寒，对应太阳黄经每 $30^\circ$ 的奇数节气点）精确交节时刻为准，**绝非农历初一**。
> - **真太阳时修正**：$\text{真太阳时} = \text{民用标准时} + (\text{出生地东经} - \text{标准经度}) \times 4\text{ 分钟} + \text{均时差 } EoT$（均时差因轨道偏心率与黄赤交角在 $-14.2\text{ 分}$ 至 $+16.4\text{ 分}$ 间波动；以成都 $104^\circ E$ 或乌鲁木齐 $87.6^\circ E$ 为例，仅经度差就分别偏晚 64 分钟与 130 分钟，极易跨越两小时一个时辰）。

### 4.2 权威开源术数专精引擎库

| 术数领域 | 仓库名与直链 | Stars | 语言 | 协议 | 核心能力与工程价值 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **紫微斗数** | [SylarLong/iztro](https://github.com/SylarLong/iztro)<br>[SylarLong/react-iztro](https://github.com/SylarLong/react-iztro) | **4,534**<br>**537** | TypeScript | MIT | 开源紫微斗数事实标准，支持多语言、安星、四化、大限流年与开箱即用 React 星盘组件。 |
| **周易古筮** | [kentang2017/ichingshifa](https://github.com/kentang2017/ichingshifa) | **319** | Python | MIT | 最知名的 Python 大衍筮法、京房易、六十四卦、焦氏易林与起卦开源库。 |
| **奇门遁甲** | [kentang2017/kinqimen](https://github.com/kentang2017/kinqimen) | **196** | Python | 未声明 | 支持金函玉镜日家奇门、拆补/置闰时家奇门与刻家奇门排盘。 |
| **大六壬** | [kentang2017/kinliuren](https://github.com/kentang2017/kinliuren) | **120** | Python | MIT | Python 大六壬四课三传排盘经典库。 |
| **太乙神数** | [kentang2017/kintaiyi](https://github.com/kentang2017/kintaiyi) | **70** | Python | MIT | Python 太乙神数排盘计算库（与上两项并称“古代三式”开源套件）。 |
| **六爻纳甲** | [bopo/najia](https://github.com/bopo/najia) | **47** | Python | MIT | 早期经典 Python 纳甲六爻库，逻辑简洁，现广泛作为各大新引擎的**差分验证预言机**；已有 TS 移植版 [TaoracleHQ/najia](https://github.com/TaoracleHQ/najia)。 |
| **六爻纳甲** | [yaomancy/liuyao-engine](https://github.com/yaomancy/liuyao-engine) | **11** | Python | Apache-2.0 | **高工程质量新标杆**：装卦遵《卜筮正宗》、断法遵《增删卜易》、神煞不进核心；以 CSPRNG 模拟三钱、`sxtwl`+`lunar-python` 双历法校验、`bopo/najia`+`yigram-najia-rules` 大规模 CI 差分测试（覆盖率门槛 90%）。 |
| **六爻纳甲** | [suanqiu-oss/liuyao-chart](https://github.com/suanqiu-oss/liuyao-chart) | **0** | Python | Apache-2.0 | 专注定义版本化卦盘 JSON 契约（`liuyao_chart.v1`），纯规则无框架依赖。 |
| **梅花易数** | [handsomejustin/meihua-yi](https://github.com/handsomejustin/meihua-yi) | **9** | Python | MIT | 零外部依赖梅花易数引擎，支持时间/铜钱起卦，特设 `format_hexagram_text()` 输出 LLM 友好卦盘文本。 |

### 4.3 开源前端与桌面端可视化排盘/AI 解卦代表项目

| 项目名与直链 | Stars | 技术栈 | UI / 交互特色与可借鉴之处 |
| :--- | :---: | :--- | :--- |
| [dreamhunter2333/chatgpt-tarot-divination](https://github.com/dreamhunter2333/chatgpt-tarot-divination) | **1,022** | Vue.js + FastAPI | 老牌爆款多合集（塔罗/八字/梅花/五格/解梦），流式输出、暗色模式、Docker/Vercel 一键部署；但底层偏薄，是典型“一代 AI 占卜”交互参考。 |
| [Brhiza/mingyu](https://github.com/Brhiza/mingyu) + [Brhiza/sydf](https://github.com/Brhiza/sydf) | **632** / **20** | TypeScript + Vue 3.5 + PWA + IndexedDB | 浏览器纯本地排盘零上传、10 套原创视觉皮肤、一键复制高质量提示词直达 8 大主流 AI、多体系同屏合参、本地 IndexedDB 5,000 条留档与 JSON 备份恢复。 |
| [1eakkkk/liuyao-tool](https://github.com/1eakkkk/liuyao-tool)（一念六爻） | **17** | Vite + 原生 ES Modules + Cannon.js | **六爻前端 UX 天花板级参考**！① Cannon.js **3D 物理三钱投掷**（支持一键摇卦/逐爻慢摇/逐爻亲投/手动录入）；② **桌面“左盘右断”双向联动**（悬浮/点击右侧断语中的爻位，左侧卦盘高亮；反向亦然）；③ 本地 18 类硬规则标签，点击直看《增删卜易》核对原句与章节出处；④ 5 套低饱和国风主题色（松烟青绿、曜墨素银、霁蓝靛青、檀木暖棕、绛红朱砂）+ 日夜直切；⑤ URL 无状态分享、高清 PNG 长图、免 Key 提示词导出、本地**卦簿验卦登记**与 PWA 离线安装。 |
| [0xfnzero/YiSphere](https://github.com/0xfnzero/YiSphere)（易道） | **17** | Python FastAPI + Web 前端 | 典型“后端确定性排盘 + 结构化注入 DeepSeek/OpenAI 对话解卦”全栈原型。 |
| [lemonteaau/binary-liuyao](https://github.com/lemonteaau/binary-liuyao)（HEX//64） | **8** | TypeScript Web | 打破老旧排盘网页审美，采用赛博终端极客风，支持 7 种起卦方式与完整伏神神煞，纯前端一键复制给 AI。 |
| [Algieba-dean/guaguale](https://github.com/Algieba-dean/guaguale)（小卦摊） | **7** | React 18 + TypeScript + TailwindCSS | 现代国风多体系排盘（六爻 + 梅花 + 紫微），支持投币动画与六步链路 AI 结构化解读。 |
| [cmdCQ/AI3000](https://github.com/cmdCQ/AI3000)（AI 三千问） | **5** | React + Node.js | 前后端职责清晰隔离，`src/server/paipan/` 纯算法层输出 JSON，前端流式渲染解读。 |
| [fengzhongsikao/windnote](https://github.com/fengzhongsikao/windnote)（风筮） | **0** | Wails (Go) + React 18 + Ant Design | 跨平台桌面端六爻 + 梅花起卦与 64 卦查询软件。 |

---

## 五、行业痛点与“伪算命”缺陷深度剖析

综合对 50 个开源项目、社区 Prompt 模板及主流大模型实测表现的调研，市面上大量“AI 算命 / 解卦 Skill”之所以显得虚浮、失真甚至沦为电子安慰剂，根源集中在以下 **八大顽疾**：

### 1. 纯 LLM 心算导致的“地基塌方”式排盘幻觉
大模型本质上是概率序列预测器，并非符号历法计算器。直接要求 LLM 起卦或排盘时，高频出现：
- **卦象位序颠倒**：混淆“初爻在下、上爻在上”的传统画卦顺序，导致本卦、变卦、互卦全错；
- **纳甲、八宫世应与六亲错配**：如乾宫错配坤宫纳甲地支、漏装伏神、把本卦六亲误用变卦宫五行去安（正统《卜筮正宗》要求变爻六亲一律按**本卦所属之宫五行**来定！）；
- **经文张冠李戴**：凭模糊记忆编造或拼凑《周易》卦辞、爻辞及小象传。

### 2. 历法与时空基准错乱（最隐蔽的致命硬伤）
- **农历初一误作月建/年柱**：大量粗糙实现或 LLM 直接把“农历正月初一”当成新的一年开始、把“农历初一”当成换月建节点。实际上，无论八字还是六爻，年柱严格以**立春**交节为界，月建严格以**十二节**（太阳视黄经每 $30^\circ$）精确交节时刻为界。
- **忽略真太阳时与历史夏令时**：直接将东八区北京时间送入排盘，未叠加经度修正与均时差（中国西部地区偏差可达 1–2 小时以上），或未考虑中国 1986–1991 年夏令时，导致时辰及梅花时间起卦错误。
- **子时换日口径模糊**：23:00–23:59（晚子时）日干支究竟算当天还是次日（`sect=2` vs `sect=1`），很多工具既不声明也不提供配置，导致跨夜起卦的日辰、旬空、六神全盘偏移。

### 3. 起卦数学模型失真与“伪随机”偏置
- **大衍筮法概率错误（极高频雷区）**：正统大衍筮法经“分二、挂一、揲四、归奇”三变成一爻，其严格数学概率分布是非均匀的：
  - **老阳（9）**：$\frac{3}{16}$（18.75%）
  - **少阴（8）**：$\frac{7}{16}$（43.75%）
  - **少阳（7）**：$\frac{5}{16}$（31.25%）
  - **老阴（6）**：$\frac{1}{16}$（6.25%）
  - 动爻总概率恰为 $\frac{3}{16} + \frac{1}{16} = \frac{1}{4}$。
  - **实证警示**：不仅许多粗制代码用 `random.choice([6,7,8,9])` 错搞成 1/4 等概率，甚至网络上大量科普文章与搜索引擎 AI 摘要都将**老阳（3/16）与老阴（1/16）彻底写反**！而三枚铜钱金钱卦的概率则是对称分布（老阳 1/8、少阳 3/8、少阴 3/8、老阴 1/8，动爻总概率同为 1/4）。
- **LLM “意念选卦”偏置**：让大模型直接“随机想一个卦或报三个数”，由于 Token 概率分布严重偏向高频数字（如 3、7、8）与高频典故卦（如乾、坤、泰、既济），完全不具备统计随机性。
- **违背“一事不二占”与时辰碰撞**：传统梅花时间起卦按两小时一时辰计算，现代用户在几分钟内问多件事容易全撞同一卦；另有不少对话式 AI 在用户追问“那什么时候会有结果？”时竟重新起了一卦，严重破坏占卜连续性。

### 4. 术数流派杂糅与规则错位
- **梅花与六爻混用**：在梅花易数中强行塞入六亲、六神、世应、旬空；或在六爻中只看卦名吉凶与体用生克，忽略月建日辰、用神与动变主线。
- **核心精细规则误判**：如混淆**暗动**（旺相静爻逢日冲，激发有用）与**日破**（休囚静爻逢日冲，冲散无用）；混淆五爻“君位之贵”与月日“旺衰之旺”；忽视“空墓”“化退神”“回头克”等《增删卜易》核心断语条件；或滥用几十种冷门神煞冲淡主线。

### 5. 巴纳姆效应与“职场心灵鸡汤化”
经过现代安全与礼貌偏好对齐（RLHF）的大模型，面对占卜往往呈现严重的**两头堵与鸡汤化**：
- 无论凶卦吉卦，都输出“既有挑战也有机遇，建议保持积极心态、提升自我认知、顺势而为”；
- 缺乏明确倾向（不敢按卦理直断顺逆、阻滞与风险点），也无法指明结论究竟来自哪一条爻辞、哪组用神生克或哪本古籍原则；
- 面对用户模糊提问不做“先明事、后定用神”的澄清，而是把类象无限扩写为毫无盘面依据的狗血细节（例如凭空杜撰“对方身边有姓王的异性”）。

### 6. “伪科学化”的机械量化打分陷阱
部分项目试图用“给每个五行生克加减 10 分”算出“事业成功率 76.5% / 综合吉凶 84 分”。正如 `muyen/meihua-yishu` 的公开验证实验所示，脱离具体问事语境、用神层级与象义推演的纯机械生克打分在预测效度上接近抛硬币，不仅无助于真实感，还会误导用户产生虚假的精确度错觉。

### 7. 上下文污染与跨端不一致
- 将过多术数工具或整部古籍原文一次性塞入 System Prompt/MCP Tool List，导致 Token 爆表与推理注意力分散；
- Web 端写一套 JS 排盘、Skill 端又让 Python 另写一套排盘，两套代码在闰月、节气边界或伏神逻辑上出现微小分歧，导致同一卦在不同入口结果不一致。

### 8. 缺乏伦理边界与验卦闭环
- 要么过度神秘主义渲染宿命论（甚至对健康疾病、大额投资给出危险的绝对化预测），要么缺少“卦簿记录与事后复盘（验卦）”机制，用户无法像古人研读《增删卜易》那样对照盘面理法与现实发展进行理性复盘。

---

## 六、给本项目（Skill + 可执行排盘解卦项目）的架构与差异化设计建议

结合本项目的核心定位（`yijing-divination`：聚焦《易经》正统三大占卜体系——**周易古筮 / 京房纳甲六爻 / 梅花易数**，同时交付**高真实度 AI Agent Skill** 与**支持卦象展示、互动起卦与解卦的可执行项目**），综合吸取 50 个开源项目的工程精华，我们建议采用以下 **“四层零幻觉解耦架构”** 与 **六大差异化打法**：

### 6.1 推荐总体架构：四层零幻觉同源架构

```mermaid
flowchart TD
    subgraph L1["L1 · 确定性天文历法与真随机起卦引擎（Core Engine · 纯 TS/ESM 同源）"]
        A1["精准历法模块<br/>24节气太阳黄经交节 / 干支四柱 / 真太阳时（经度+均时差）/ 早晚子时可配"]
        A2["四大正统起卦模块（CSPRNG）<br/>大衍筮法（3/16,7/16,5/16,1/16）· 铜钱三钱（1/8,3/8,3/8,1/8）· 梅花时/数/字 · 手动录爻"]
    end

    subgraph L2["L2 · 排盘与规则事实层（Zero-Hallucination Fact Builder）"]
        B1["统一二进制位序约定<br/>索引0=初爻(底)→索引5=上爻(顶)，杜绝颠倒"]
        B2["六爻纳甲完整引擎<br/>八宫世应·纳甲干支·本宫定六亲·日干起六神·飞伏神·旬空·月破·暗动/日破·化进退/回头生克·三合/六冲/六合"]
        B3["梅花易数完整引擎<br/>本卦·互卦·变卦·错卦·综卦·动静定体用·体用生克·月令卦气旺衰"]
        B4["周易古筮判定器<br/>朱熹《易学启蒙》0~6爻动占断法自动定位主看卦辞/爻辞"]
    end

    subgraph L3["L3 · 正统古典语料底座 + 结构化 Agent Skill（src/data + skill/）"]
        C1["程序校验的 4 大静态 JSON 底座<br/>trigrams · hexagrams(64卦384爻原典) · ganzhi-rules · yongshen-categories"]
        C2["渐进披露 SKILL.md 契约<br/>1.定事明礼 → 2.调脚本取盘面事实JSON → 3.严格分派推演(不混派) → 4.事实一致性自检 → 5.双模输出"]
    end

    subgraph L4["L4 · 传统美学交互前端 + 便携交付层（Web UI / CLI / 可选精简 MCP）"]
        D1["宣纸松烟美学工作台<br/>仪式感起卦舞台 · 本/互/变卦象SVG · 左盘右断双向高亮 · 原典悬浮考据"]
        D2["离线生态闭环<br/>一键导出零幻觉 AI 解卦 Prompt · 古典卷宗 HTML/长图 · 本地卦簿与验卦复盘"]
    end

    L1 --> L2
    C1 --> L2
    L2 -->|"结构化不可变 ChartFact JSON + 原盘 Lock Token"| C2
    L2 -->|"同源引擎零分歧"| D1
    C2 --> D2
```

### 6.2 相对现有开源项目的六大核心差异化亮点

| 维度 | 市面常见项目的不足 | 本项目的差异化设计与超越点 |
| :--- | :--- | :--- |
| **1. 体系聚焦与严格边界** | 要么铺开 48 种术数面面俱到但易学细节稀释，要么只做单一六爻或单一梅花，或把六爻与梅花规则混用 | 深度聚焦**正统易学三大直系脉络（周易古筮大衍筮法 + 京房纳甲六爻 + 梅花易数）**，三大模式共享权威《周易》64 卦语料与历法底座，但在装卦与断法层**严格流派隔离、绝不混派**。 |
| **2. 经过程序化数学证明的零幻觉底座** | 许多项目硬编码数组缺乏校验，偶发卦辞漏字、错位、六冲/六合漏标或纳甲错误 | 依托本团队独立构建并经过 **100% 自动化不变量校验** 的 4 大静态 JSON 底座（八宫变爻推导校验、世应距离校验、64 卦 384 爻 + 用九用六原文校验、10 卦六冲与 8 卦六合逐爻地支校验），并用 **5 个《增删卜易》/《卜筮正宗》真实古例**做端到端回归测试门禁（对标 `yaomancy/liuyao-engine` 工程水准）。 |
| **3. 真正忠实于古法的起卦数学精度** | 大衍筮法常被错写为等概率甚至搞反老阳/老阴比例；摇卦无仪式感 | 严格模拟大衍筮法五十策三变成爻真实算法（输出每变分策过程，天然满足 `9: 3/16, 8: 7/16, 7: 5/16, 6: 1/16`）与密码学安全随机（CSPRNG）三枚铜钱投掷（`1/8, 3/8, 3/8, 1/8`），兼顾梅花时间/数字/汉字起卦与线下手动录爻（带初爻到上爻二次确认防录反）。 |
| **4. 吸取头部精华的 `SKILL.md` 工程契约** | 要么只有单薄 Prompt 易鸡汤化，要么强依赖重环境安装 | 融合 `jinchenma94/bazi-skill`（零门槛）、`fortune-liuyao-skill`（规则事实展开 + 事实自检）与 `Johnson-Jia/liuyao-divination`（分册技法 `references/` + 精细辨误）：<br>• **零额外重依赖**：同源 CLI 脚本即开即用，附 `--selfcheck` 自检；<br>• **强制“先算后断”**：引擎不仅输出原始盘面，还输出可核验的“规则事实清单”（用神/原忌仇神、月日旺衰、暗动 vs 日破、进退神、飞伏、空破、应期候选条件），禁止机械打分，引导 LLM 输出有主次、有古籍引文、有现实行动边界的清晰判断；<br>• **原盘锁定**：追问严禁重摇，严守“一事不二占”。 |
| **5. 东方古籍美学交互与“左盘右断”联动** | 传统排盘网页视觉陈旧拥挤；普通 AI 聊天框无法直观呈现六爻卦象与变卦关系 | 借鉴 `1eakkkk/liuyao-tool` 并升级打造**宣纸/墨韵/朱砂传统美学前端**：<br>• 高精度 SVG 卦画（阳爻 `━━━`、阴爻 `━ ━`、老阳 `○`、老阴 `×` 传统朱笔标记）+ 本卦/互卦/变卦/错综卦对照视图；<br>• 桌面端**“左盘右断”双向联动**（点击右侧解卦理由中的某一爻或规则标签，左侧盘面对应爻位与作用线高亮，并弹出《增删卜易》/《周易》原典出处）；<br>• 兼容**零 API Key 模式**（内置本地结构化规则初断 + 一键复制“零幻觉结构化 AI 解卦 Prompt”粘贴到任意大模型）与**BYOK 流式 AI 深度解卦模式**，同时支持导出独立古典卷宗 HTML/长图与本地卦簿验卦复盘。 |
| **6. 理性文化定位与合规伦理内建** | 易被诟病宣扬宿命论或给出危险医疗/投资建议 | 明确遵循传统占卜古礼（诚心、一事一问、不义不占）与现代理性边界：将易学定位为“传统文化研习、象数思维启发与多视角决策复盘框架”，对医疗诊断、法律诉讼、杠杆投资等高风险议题触发审慎提示，结论明确标注推理依据与局限性。 |

### 6.3 关键落地清单（供后续引擎、Skill 与前端团队直接复用）

1. **历法与时间边界策略**：优先采用纯 JS/TS 零外部服务方案（可直接内联或选用 `tyme4ts` / 自实现高精度 24 节气太阳黄经算法 + 经度与均时差真太阳时修正），并在接口与 UI 中显式展示并允许切换：**民用时 / 真太阳时**、**23:00 晚子时换日（`sect=1`） / 00:00 换日（`sect=2`）**。
2. **统一数据契约（Single Source of Truth）**：排盘核心模块同时作为 Web 前端库与 Skill CLI 脚本（以及可选的轻量 Router 模式 MCP Server）的唯一计算后端，保证同一时间、同一爻值在任何入口产出字节级一致的结构化 JSON。
3. **验证与自检先于发布**：将 `yijing-divination/src/data/` 的数学不变量检验、大衍筮法蒙特卡洛频率检验（10 万次采样收敛于 `3:7:5:1`）、节气临界点历法检验、以及 5 个以上《增删卜易》经典古例排盘断言全部纳入自动化测试脚本，确保项目真正做到**“可验证、可复现、忠于正统”**。

---

## 附录：调研核验核心链接汇总

- **Agent Skills 标杆**：
  - [jinchenma94/bazi-skill](https://github.com/jinchenma94/bazi-skill)（4,388★，极简零依赖八字 Skill）
  - [Brhiza/mingyu](https://github.com/Brhiza/mingyu)（632★，48 术数全栈平台 + Skill + Router MCP）
  - [muyen/meihua-yishu](https://github.com/muyen/meihua-yishu)（220★，梅花易数 Skill + 实证评测）
  - [weizeW/mingli-skills](https://github.com/weizeW/mingli-skills)（114★，5 体系工程化命理 Skill）
  - [ml8s/liki](https://github.com/ml8s/liki)（109★，829 条真值表断言 + 节气三库校验）
  - [xuemian168/bazi-skill](https://github.com/xuemian168/bazi-skill)（84★，Codex/Claude 八字紫微 Skill）
  - [HeiGeAi/HeiGe-SuanMing](https://github.com/HeiGeAi/HeiGe-SuanMing)（81★，可审计五术引擎 + HTML 命书）
  - [shubhaviatiningsih-byte/fortune-liuyao-skill](https://github.com/shubhaviatiningsih-byte/fortune-liuyao-skill)（79★，零依赖六爻排盘与规则事实 Skill）
  - [dhicoc/chinese-traditional-wisdom-skill](https://github.com/dhicoc/chinese-traditional-wisdom-skill)（32★，本地优先 24 工作区传统文化 Skill）
  - [Johnson-Jia/liuyao-divination](https://github.com/Johnson-Jia/liuyao-divination)（14★，13 册技法手册 + 古例回归测试 + 古典卷宗 HTML）
  - [Fyrgo8/meihua-divination-skill](https://github.com/Fyrgo8/meihua-divination-skill)（8★，不混派九步梅花解卦 Skill）
- **MCP Server 标杆**：
  - [cantian-ai/bazi-mcp](https://github.com/cantian-ai/bazi-mcp)（436★）、[SiwuXue/ziwei-mcp](https://github.com/SiwuXue/ziwei-mcp)（24★）、[zhishengyk/liuyao](https://github.com/zhishengyk/liuyao)（15★）、[shunshi-ai/bazi-reader-mcp](https://github.com/shunshi-ai/bazi-reader-mcp)（12★）、[SpenserCai/qimen-rs](https://github.com/SpenserCai/qimen-rs)（11★）、[NortonHuang-SUFE/MCP-Liuyao](https://github.com/NortonHuang-SUFE/MCP-Liuyao)（6★）、[PeterYuen/ziwei-mcp](https://github.com/PeterYuen/ziwei-mcp)（3★）、[ronload/bazi-flex-mcp](https://github.com/ronload/bazi-flex-mcp)（2★）、[wenyili/iching-mcp](https://github.com/wenyili/iching-mcp)（1★）、[shunshi-ai/liuyao-mcp](https://github.com/shunshi-ai/liuyao-mcp)
- **开源历法与排盘引擎标杆**：
  - [SylarLong/iztro](https://github.com/SylarLong/iztro)（4,534★）、[SylarLong/react-iztro](https://github.com/SylarLong/react-iztro)（537★）、[6tail/lunar-javascript](https://github.com/6tail/lunar-javascript)（1,770★）、[6tail/lunar-python](https://github.com/6tail/lunar-python)（709★）、[6tail/tyme4ts](https://github.com/6tail/tyme4ts)（529★）、[6tail/tyme4py](https://github.com/6tail/tyme4py)（98★）、[6tail/tyme4rs](https://github.com/6tail/tyme4rs)（78★）、[kentang2017/ichingshifa](https://github.com/kentang2017/ichingshifa)（319★）、[yuangu/sxtwl_cpp](https://github.com/yuangu/sxtwl_cpp)（260★）、[kentang2017/kinqimen](https://github.com/kentang2017/kinqimen)（196★）、[kentang2017/kinliuren](https://github.com/kentang2017/kinliuren)（120★）、[kentang2017/kintaiyi](https://github.com/kentang2017/kintaiyi)（70★）、[bopo/najia](https://github.com/bopo/najia)（47★）、[yaomancy/liuyao-engine](https://github.com/yaomancy/liuyao-engine)（11★）、[handsomejustin/meihua-yi](https://github.com/handsomejustin/meihua-yi)（9★）
- **开源前端/桌面应用标杆**：
  - [dreamhunter2333/chatgpt-tarot-divination](https://github.com/dreamhunter2333/chatgpt-tarot-divination)（1,022★）、[1eakkkk/liuyao-tool](https://github.com/1eakkkk/liuyao-tool)（17★）、[0xfnzero/YiSphere](https://github.com/0xfnzero/YiSphere)（17★）、[lemonteaau/binary-liuyao](https://github.com/lemonteaau/binary-liuyao)（8★）、[Algieba-dean/guaguale](https://github.com/Algieba-dean/guaguale)（7★）、[cmdCQ/AI3000](https://github.com/cmdCQ/AI3000)（5★）
