/**
 * @fileoverview 纯浏览器 / Android APK 离线易学排盘、历法计算、策略统计优化与直连 AI 解卦引擎。
 * 严格依赖静态 `./data/*.json`（零外部 CDN、零后端依赖），保持与 Node 服务端核心算法 100% 同源。
 */

export const IMMUTABLE_LAWS = [
  '《周易》六十四卦卦辞、三百八十四爻辞、彖传、大小象与乾用九/坤用六原典文本绝对不可篡改',
  '京房纳甲八宫世应、天干地支装卦、变爻依本卦本宫定六亲及六神起例绝对不可篡改',
  '大衍筮法（1/16, 5/16, 7/16, 3/16）与三钱摇卦（1/8, 3/8, 3/8, 1/8）正统概率分布绝对不可篡改',
  '二十四节气精确天文交节（立春换年、十二节换月建）、紫金山天文定朔与真太阳时公式绝对不可篡改',
  '六爻、梅花易数、周易古筮三派体系严格隔离红线（梅花绝不混入六亲/六神/世应/纳甲）绝对不可篡改',
  '古礼「一事不二占」原盘锁定原则与医疗、法律、金融审慎文化边界绝对不可篡改'
];

export const FEEDBACK_TAGS_BY_MODE = {
  liuyao: [
    '用神准确', '用神偏差', '应期准确', '应期偏早', '应期偏晚',
    '忽视空破', '忽视进退神', '忽视飞伏', '断语含糊', '过于乐观',
    '过于悲观', '流派不合', '细节精准'
  ],
  meihua: [
    '体用准确', '应期准确', '应期偏早', '应期偏晚', '忽视旺衰',
    '忽视体党用党', '外应吻合', '类象精准', '断语含糊', '过于乐观',
    '过于悲观', '流派不合', '细节精准'
  ],
  zhouyi: [
    '象辞切事', '时位精准', '忽视当位承乘', '断语含糊', '过于乐观',
    '过于悲观', '流派不合', '细节精准'
  ]
};

export const FEEDBACK_TAGS = [
  ...new Set([
    ...FEEDBACK_TAGS_BY_MODE.liuyao,
    ...FEEDBACK_TAGS_BY_MODE.meihua,
    ...FEEDBACK_TAGS_BY_MODE.zhouyi
  ])
];

export const FEEDBACK_TAG_GUIDE = {
  用神准确: '抓对了核心关键点（比如问钱就重点看财运、问工作就看职位，找准了主角）。',
  用神偏差: '找错了关键对象或重点（比如该看对方的却只看了自己，或没对准真正问的事）。',
  应期准确: '事情发生的时间点，刚好落在预测的时间范围里。',
  应期偏早: '事情实际发生得比预测更快、更早。',
  应期偏晚: '事情实际发生得比预测更慢、更晚，拖延了一段时间。',
  忽视空破: '（六爻进阶）没注意到关键因素暂时落空或受阻使不上劲，导致卡住或延期。',
  忽视进退神: '（六爻进阶）没看出势头是在持续变好（渐强）还是后劲不足（转弱）。',
  忽视飞伏: '（六爻进阶）表面没看出来的隐藏因素，其实在背后起了关键作用。',
  体用准确: '对“自己一方”和“外部环境/对方”的强弱与最终走向判断很准。',
  忽视旺衰: '（梅花进阶）只看了生克关系，没结合当时季节月份判断双方底气够不够强。',
  忽视体党用党: '（梅花进阶）只盯着局部变化，忽略了整体盘面上帮自己和消耗自己的力量对比。',
  外应吻合: '起卦时周围发生的小动静、环境提示，正好和后来的实际事情对上了。',
  类象精准: '对现实中人物性格、地点方位、物品特征的描述非常贴切。',
  象辞切事: '卦辞或爻辞里的道理，和自己当时的真实处境贴合得很准。',
  时位精准: '对现在该进、该退还是该等待的时机节奏把握很准。',
  忽视当位承乘: '（周易进阶）忽略了当事双方位置是否合适、上下关系顺不顺带来的隐患。',
  断语含糊: '给的结论太笼统、两头堵，没有明确说出是好是坏或该怎么办。',
  过于乐观: '把结果说得太好，对潜在风险、阻碍和不利条件提醒不够。',
  过于悲观: '把问题说得太严重，漏掉了事情转机、贵人相助或先难后易的可能。',
  流派不合: '这个问题换一种推演方法会更合适（例如具体琐事用六爻往往更细）。',
  细节精准: '过程中的关键转折、成败条件或人物细节，说得和现实高度一致。'
};

export const CUSTOM_YONGSHEN_OPTIONS = [
  { id: '世爻', label: '自身整体状态（世爻）', desc: '综合运势、自身状态、个人竞争/能力对比' },
  { id: '应爻', label: '对方 / 合作方 / 陌生人（应爻）', desc: '合伙谈判、他方态度、无特定亲属关系的他人' },
  { id: '妻财', label: '财物 / 收益 / 遗失物品 / 女友妻子（妻财）', desc: '生意资金、报酬收入、物品下落、男占感情' },
  { id: '父母', label: '文书 / 合同 / 资质 / 车房 / 长辈（父母）', desc: '签约审批、学历证书、房产车辆、父母师长' },
  { id: '子孙', label: '晚辈 / 子女 / 宠物 / 医药 / 作品（子孙）', desc: '备孕育儿、宠物、创意产出、散忧解灾' },
  { id: '官鬼', label: '职位 / 官方 / 隐患 / 男友丈夫（官鬼）', desc: '升迁仕途、官方审核、病症风波、女占感情' },
  { id: '兄弟', label: '同辈 / 朋友 / 同事 / 竞争对手（兄弟）', desc: '平辈交游、同行竞品、合伙分摊或口舌竞争' }
];

export const DEFAULT_STRATEGY_CONFIG = {
  castingStrategy: {
    defaultMode: 'liuyao',
    defaultMethodByMode: { liuyao: 'coins', meihua: 'time', zhouyi: 'dayan' },
    categoryPreferredMode: {},
    defaultDayBoundary: 'zi_23',
    defaultUseTrueSolarTime: false,
    requireQuestionClarification: true
  },
  liuyaoWeights: {
    monthWeight: 1.0,
    dayWeight: 1.0,
    movingLineWeight: 1.2,
    xunkongPenalty: 1.0,
    yuepoPenalty: 1.0,
    andongBonus: 1.0,
    shiYingWeight: 1.0,
    includeShenshaInPrompt: false,
    strictClassicPriority: 'zengshan',
    yingqiBias: 'balanced'
  },
  meihuaWeights: {
    outcomeWeight: 1.6,
    processWeight: 1.0,
    seasonalQiWeight: 1.2,
    useExternalOmen: true,
    includeCuoZong: true
  },
  zhouyiStrategy: {
    includeMutualAndOpposite: true,
    emphasizeXiangzhuan: true,
    gaodaoModernContext: true
  },
  aiReadingStyle: {
    directness: 'balanced',
    classicalCitationDepth: 'standard',
    structureEmphasis: [],
    customGuidelines: []
  }
};

export const OFFLINE_AI_PRESETS = {
  contextWindows: [
    { id: '1m', label: '1M', tokens: 1048576, note: '超长上下文（DeepSeek / Gemini / GPT-4.1+ / Qwen-Long 等）' },
    { id: '512k', label: '512K', tokens: 524288, note: '长文档与全量历史验卦参考' },
    { id: '256k', label: '256K', tokens: 262144, note: '高容量主流旗舰档位' },
    { id: '128k', label: '128K', tokens: 131072, note: '标准现代主流档位（Kimi / GLM / 通义千问 等）' },
    { id: '64k', label: '64K', tokens: 65536, note: '轻量高速或中小型模型' },
    { id: '32k', label: '32K', tokens: 32768, note: '本地 Ollama / 紧凑窗口' }
  ],
  reasoningEfforts: [
    { id: 'auto', label: 'auto', note: '跟随服务商默认思考策略，不额外下发参数' },
    { id: 'off', label: 'off', note: '关闭深度思考直出结果（DeepSeek 下发 thinking.disabled，Gemini 用最低 128 预算）' },
    { id: 'low', label: 'low', note: '快速响应、简洁直断' },
    { id: 'medium', label: 'medium', note: '均衡推理；DeepSeek 按官方映射下发 high' },
    { id: 'high', label: 'high', note: '充分推演动变、飞伏与应期' },
    { id: 'max', label: 'max', note: '最深度思考（DeepSeek 原样透传；Gemini 用最高预算；其余 OpenAI 兼容端点降为 high）' }
  ]
};

export const OFFLINE_PROVIDER_PRESETS = [
  { id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-flash', recommendedModels: ['deepseek-flash', 'deepseek-v4-pro'], defaultContextWindow: 1048576, defaultReasoningEffort: 'auto', requiresApiKey: true },
  { id: 'openai', name: 'OpenAI', provider: 'openai', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-5', recommendedModels: ['gpt-5', 'gpt-4.1', 'o4-mini'], defaultContextWindow: 1048576, defaultReasoningEffort: 'medium', requiresApiKey: true },
  { id: 'gemini', name: 'Google Gemini', provider: 'gemini', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-2.5-pro', recommendedModels: ['gemini-2.5-pro', 'gemini-2.5-flash'], defaultContextWindow: 1048576, defaultReasoningEffort: 'medium', requiresApiKey: true },
  { id: 'anthropic', name: 'Anthropic Claude', provider: 'anthropic', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', defaultModel: 'claude-sonnet-4-5', recommendedModels: ['claude-sonnet-4-5', 'claude-opus-4-1'], defaultContextWindow: 1048576, defaultReasoningEffort: 'auto', requiresApiKey: true },
  { id: 'qwen', name: '通义千问', provider: 'qwen', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen3-max', recommendedModels: ['qwen3-max', 'qwen-long'], defaultContextWindow: 1048576, defaultReasoningEffort: 'auto', requiresApiKey: true },
  { id: 'zhipu', name: '智谱 GLM', provider: 'zhipu', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4.5', recommendedModels: ['glm-4.5', 'glm-4-plus'], defaultContextWindow: 131072, defaultReasoningEffort: 'auto', requiresApiKey: true },
  { id: 'kimi', name: 'Kimi', provider: 'kimi', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', defaultModel: 'kimi-k2', recommendedModels: ['kimi-k2', 'moonshot-v1-128k'], defaultContextWindow: 262144, defaultReasoningEffort: 'auto', requiresApiKey: true },
  { id: 'ollama', name: 'Ollama 本地', provider: 'ollama', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'qwen3:14b', recommendedModels: ['qwen3:14b', 'deepseek-r1:14b'], defaultContextWindow: 65536, defaultReasoningEffort: 'auto', requiresApiKey: false },
  { id: 'custom', name: '自定义兼容', provider: 'custom', protocol: 'openai', baseUrl: 'http://127.0.0.1:8000/v1', defaultModel: 'custom-model', recommendedModels: [], defaultContextWindow: 1048576, defaultReasoningEffort: 'auto', requiresApiKey: false }
];

export const STRATEGY_BOUNDS = {
  castingStrategy: {
    defaultMode: { type: 'enum', enum: ['liuyao', 'meihua', 'zhouyi'], label: '默认起卦流派' },
    defaultMethodByMode: {
      liuyao: { type: 'enum', enum: ['coins', 'dayan'], label: '六爻默认起卦法' },
      meihua: { type: 'enum', enum: ['time', 'numbers', 'text'], label: '梅花默认起卦法' },
      zhouyi: { type: 'enum', enum: ['dayan', 'coins'], label: '周易古筮默认起卦法' }
    },
    categoryPreferredMode: {
      type: 'categoryMap',
      allowedCategories: [
        'wealth', 'career', 'relationship', 'marriage_male', 'marriage_female',
        'cooperation', 'document', 'exam', 'health', 'fertility',
        'travel', 'missing', 'competition', 'lawsuit', 'house', 'general', 'custom'
      ],
      enum: ['liuyao', 'meihua', 'zhouyi'],
      label: '占类经验推荐流派'
    },
    defaultDayBoundary: { type: 'enum', enum: ['zi_23', 'midnight_00'], label: '默认子时换日口径' },
    defaultUseTrueSolarTime: { type: 'boolean', label: '默认启用真太阳时' },
    requireQuestionClarification: { type: 'boolean', label: '起卦前强化一事一问澄清' }
  },
  liuyaoWeights: {
    monthWeight: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '月建旺衰权重' },
    dayWeight: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '日辰生克权重' },
    movingLineWeight: { type: 'number', min: 0.6, max: 2.2, step: 0.05, label: '动爻与动变权重' },
    xunkongPenalty: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '旬空警示权重' },
    yuepoPenalty: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '月破折损权重' },
    andongBonus: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '暗动增权系数' },
    shiYingWeight: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '世应关系权重' },
    includeShenshaInPrompt: { type: 'boolean', label: '解卦提示词展开神煞辅参' },
    strictClassicPriority: { type: 'enum', enum: ['zengshan', 'bushi', 'balanced'], label: '六爻古籍优先口径' },
    yingqiBias: { type: 'enum', enum: ['near_term', 'balanced', 'conservative'], label: '六爻应期窗口偏好' }
  },
  meihuaWeights: {
    outcomeWeight: { type: 'number', min: 1.0, max: 2.5, step: 0.05, label: '梅花变卦结局权重' },
    processWeight: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '梅花互卦过程权重' },
    seasonalQiWeight: { type: 'number', min: 0.5, max: 2.0, step: 0.05, label: '梅花四季卦气权重' },
    useExternalOmen: { type: 'boolean', label: '梅花纳入外应互参' },
    includeCuoZong: { type: 'boolean', label: '梅花展开错综卦旁通' }
  },
  zhouyiStrategy: {
    includeMutualAndOpposite: { type: 'boolean', label: '周易古筮附参互错综卦' },
    emphasizeXiangzhuan: { type: 'boolean', label: '周易古筮强化大小象行止' },
    gaodaoModernContext: { type: 'boolean', label: '周易古筮结合高岛切事语境' }
  },
  aiReadingStyle: {
    directness: { type: 'enum', enum: ['decisive', 'balanced', 'cautious'], label: 'AI 断语直白度' },
    classicalCitationDepth: { type: 'enum', enum: ['concise', 'standard', 'deep'], label: '古籍引证深度' },
    structureEmphasis: { type: 'stringArray', maxItems: 8, maxLength: 40, label: '解卦结构重点强调' },
    customGuidelines: { type: 'guidelineArray', maxItems: 12, maxRuleLength: 240, scopes: ['all', 'liuyao', 'meihua', 'zhouyi'], label: '本地验卦沉淀准则' }
  }
};

export const CATEGORY_LABELS = {
  wealth: '求财', career: '事业/仕途', relationship: '感情关系（通用）', marriage_male: '感情/婚姻（男占）', marriage_female: '感情/婚姻（女占）',
  cooperation: '合作/人际', document: '文书/签约/审批', exam: '学业/考试', health: '健康/疾病', fertility: '孕产/子女/宠物',
  travel: '出行/远行', missing: '寻人/失物', competition: '竞赛/竞标/评比', lawsuit: '官司/诉讼', house: '房产/家宅',
  general: '综合占问', custom: '其他/自定义'
};

const LINE_META = {
  6: { value: 6, name: '老阴', ancientName: '交', symbol: '×', bar: '--', yinYang: '阴', bit: '0', changedBit: '1', isMoving: true },
  7: { value: 7, name: '少阳', ancientName: '单', symbol: '—', bar: '—', yinYang: '阳', bit: '1', changedBit: '1', isMoving: false },
  8: { value: 8, name: '少阴', ancientName: '拆', symbol: '--', bar: '--', yinYang: '阴', bit: '0', changedBit: '0', isMoving: false },
  9: { value: 9, name: '老阳', ancientName: '重', symbol: '○', bar: '—', yinYang: '阳', bit: '1', changedBit: '0', isMoving: true }
};

const CLASSICS_BIBLIOGRAPHY = [
  { title: '《周易》本经与《十翼》', author: '西周至春秋战国', tradition: '周易古筮', role: '六十四卦卦辞、三百八十四爻辞、彖传、大小象与乾用九/坤用六唯一权威原文底座' },
  { title: '《周易本义》与《易学启蒙》', author: '南宋·朱熹、蔡元定（1186年）', tradition: '周易古筮', role: '大衍筮法五十策三变仪轨与 0~6 爻变占七法核心规范' },
  { title: '《京氏易传》', author: '西汉·京房', tradition: '京房纳甲六爻', role: '八宫六十四卦、世应、纳甲干支与游魂归魂体系奠基' },
  { title: '《火珠林》', author: '唐末宋初民间易学', tradition: '京房纳甲六爻', role: '三枚古钱摇卦法（背阳3字阴2）与六亲六神独立装卦雏形' },
  { title: '《黄金策》（含总断千金赋）', author: '明初·刘基等', tradition: '京房纳甲六爻', role: '分类占断总纲与诸门类用神古诀' },
  { title: '《增删卜易》', author: '清·野鹤老人遗稿、李文辉定稿（1690年）', tradition: '京房纳甲六爻', role: '六爻实战理性化高峰：水土共长生于申、动爻不言散、真空假空、化进化退、三合与应期基准' },
  { title: '《卜筮正宗》', author: '清·王洪绪（1709年）', tradition: '京房纳甲六爻', role: '本宫八纯卦寻飞伏神定例与十八问答辨谬' },
  { title: '《梅花易数》', author: '宋明·邵雍先天象数一脉', tradition: '梅花易数', role: '先天八卦数时间/数字/字占起卦、乾坤无互互其变卦、体用生克、四季卦气与万物类象' }
];

const MODES_META = [
  { id: 'liuyao', name: '京房纳甲六爻（文王卦）', defaultMethod: 'coins', supportedMethods: ['coins', 'dayan', 'manual'] },
  { id: 'meihua', name: '梅花易数（先天象数）', defaultMethod: 'time', supportedMethods: ['time', 'numbers', 'text', 'manual'] },
  { id: 'zhouyi', name: '周易古筮（大衍经传占）', defaultMethod: 'dayan', supportedMethods: ['dayan', 'coins', 'manual'] }
];

const RULE_GLOSSARY = {
  yuepo: '《增删卜易·月破章》：与月建相冲为月破，目前受克无力，须待出月、实破或合破方有用。',
  andong: '《增删卜易·日辰章》：旺相静爻逢日辰相冲为暗动，力量等同明动，且有隐秘迅速发动之象。',
  ripo: '《增删卜易·日辰章》：休囚无气之静爻逢日辰相冲为日破，冲散无用。',
  dong_bu_san: '《增删卜易·元神忌神衰旺章》：神兆机于动，动爻逢日冲不言散，旺相者冲之愈速。',
  xunkong_fake: '《增删卜易·旬空章》：旺相、发动、得生扶或动化空者皆非真空，待出空、冲空填实即应。',
  xunkong_true: '《增删卜易·旬空章》：春土夏金秋木冬火，静而休囚死绝又无生扶兼空者为真空，到底无用。',
  huitousheng: '《增删卜易·动变章》：动爻变出之爻回头生助本位动爻，如春木得雨，吉力倍增。',
  huitouke: '《增删卜易·动变章》：动爻变出之爻回头克制本位动爻，乃自身化祸，最凶之象。',
  huajin: '《增删卜易·进神退神章》：亥化子、寅化卯、巳化午、申化酉、丑辰未戌顺进为化进神，用神化进如春木日荣。',
  huatui: '《增删卜易·进神退神章》：子化亥、卯化寅、午化巳、酉化申、辰丑戌未逆退为化退神，用神化退渐消渐减。',
  huahe: '《增删卜易·六合章》：动爻与本位变爻六合，贪合忘生、贪合忘克，须待日辰冲开变爻方效。',
  huachong: '《增删卜易·反伏章》：动爻化出相冲地支为爻变反吟，主事体反复波折。',
  huakong: '《增删卜易·旬空章》：动爻变出旬空地支，目下暂未应验，须待变爻出空填实之日方验。',
  huapo: '《增删卜易·月破章》：动爻变出月破地支，变爻力量大减，待实破或出月方起效。',
  huamu: '《增删卜易·生旺墓绝章》：动爻化入自身五行墓库（木未火戌金丑水土辰），主收敛受困，待冲墓而出。',
  huajue: '《增删卜易·生旺墓绝章》：动爻化入绝地（金寅木申火亥水土巳），衰绝为凶；若土化巳有气则论生不论绝。',
  fuyin: '《增删卜易·反伏章》：动爻变出同支为伏吟，主忧郁迟滞、久拖难进。',
  fushen: '《卜筮正宗》《增删卜易·飞伏神章》：用神不上卦时从本宫八纯卦同位借取伏神，须察飞伏生克与冲飞提伏条件。'
};

const LUNAR_MONTH_NAMES = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '冬', '腊'];
const LUNAR_DAY_NAMES = [
  '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'
];
const STROKE_COLLATOR = new Intl.Collator('zh-Hans-CN-u-co-stroke');
const STROKE_BOUNDS = [
  '一', '丁', '万', '不', '丗', '丞', '丣', '並', '临', '丵',
  '乾', '亁', '亂', '僎', '僵', '亸', '償', '儭', '儳', '儶',
  '儷', '亹', '儽', '儾', '厵'
];
const ELEMENT_MONTHS = {
  木: '春（寅、卯月日）',
  火: '夏（巳、午月日）',
  土: '四季末（辰、戌、丑、未月日）',
  金: '秋（申、酉月日）',
  水: '冬（亥、子月日）'
};
const SEASON_RESIDUAL_ELEMENT = { 辰: '木', 未: '火', 戌: '金', 丑: '水' };
const ALL_LIUQIN = ['父母', '兄弟', '官鬼', '妻财', '子孙'];
const FORBIDDEN_GUIDELINE_RE = /(篡改|改写|虚构).*(卦辞|爻辞|纳甲|世应|概率|节气)|(梅花).*(混入|加入|使用).*(六亲|六神|世应|纳甲)/;
const GEMINI_THINKING_BUDGET = { off: 128, low: 1024, medium: 4096, high: 16384, max: 24576 };
const BROWSER_REASONING_EFFORTS = new Set(['auto', 'off', 'low', 'medium', 'high', 'max']);

const DEG2RAD = Math.PI / 180;
const MS_PER_DAY = 86400000;
const J2000_JD = 2451545.0;
const UNIX_EPOCH_JD = 2440587.5;
const VSOP87_L0 = [
  [175347046, 0, 0], [3341656, 4.6692568, 6283.07585], [34894, 4.6261, 12566.1517],
  [3497, 2.7441, 5753.3849], [3418, 2.8289, 3.5231], [3136, 3.6277, 77713.7715],
  [2676, 4.4181, 7860.4194], [2343, 6.1352, 3930.2097], [1324, 0.7425, 11506.7698],
  [1273, 2.0371, 529.691], [1199, 1.1096, 1577.3435], [990, 5.233, 5884.927],
  [902, 2.045, 26.298], [857, 3.508, 398.149], [780, 1.179, 5223.694], [753, 2.533, 5507.553]
];
const VSOP87_L1 = [
  [628331966747, 0, 0], [206059, 2.678235, 6283.07585], [4303, 2.6351, 12566.1517],
  [425, 1.59, 3.523], [119, 5.796, 26.298], [109, 2.966, 1577.344]
];
const VSOP87_L2 = [[52919, 0, 0], [8720, 1.0721, 6283.07585]];

let cachedData = null;
let loadingPromise = null;
const yearTermsCache = new Map();
const lunarYearCache = new Map();

/**
 * 异步加载并索引 `./data/*.json` 四份正统易学数理与经文表（具备单次内存缓存）。
 * @param {string} [basePath='./data'] - 静态数据目录相对路径。
 * @returns {Promise<object>} 含原始 JSON 与快速索引 Map 的数据包。
 */
export async function ensureOfflineData(basePath = './data') {
  if (cachedData) return cachedData;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    const cleanBase = basePath.replace(/\/+$/, '');
    const [trigrams, hexagrams, ganzhi, categories] = await Promise.all([
      fetch(`${cleanBase}/trigrams.json`).then((r) => { if (!r.ok) throw new Error('无法加载 trigrams.json'); return r.json(); }),
      fetch(`${cleanBase}/hexagrams.json`).then((r) => { if (!r.ok) throw new Error('无法加载 hexagrams.json'); return r.json(); }),
      fetch(`${cleanBase}/ganzhi-rules.json`).then((r) => { if (!r.ok) throw new Error('无法加载 ganzhi-rules.json'); return r.json(); }),
      fetch(`${cleanBase}/yongshen-categories.json`).then((r) => { if (!r.ok) throw new Error('无法加载 yongshen-categories.json'); return r.json(); })
    ]);

    cachedData = {
      trigrams,
      hexagrams,
      ganzhi,
      categories,
      stems: ganzhi.heavenlyStems.map((s) => s.name),
      branches: ganzhi.earthlyBranches.map((b) => b.name),
      branchMap: new Map(ganzhi.earthlyBranches.map((b) => [b.name, b])),
      cycleMap: new Map(ganzhi.sexagenaryCycle.map((c) => [c.ganzhi, c])),
      trigramByXiantian: new Map(trigrams.map((t) => [t.xiantianNumber, t])),
      trigramByBinary: new Map(trigrams.map((t) => [t.binary, t])),
      trigramByName: new Map(trigrams.map((t) => [t.name, t])),
      hexByNumber: new Map(hexagrams.map((h) => [h.number, h])),
      hexByBinary: new Map(hexagrams.map((h) => [h.binary, h])),
      pureHexByPalace: new Map(hexagrams.filter((h) => h.palaceRank === '本宫').map((h) => [h.palace, h])),
      categoryMap: new Map(categories.map((c) => [c.id, c]))
    };
    return cachedData;
  })();

  try {
    return await loadingPromise;
  } finally {
    loadingPromise = null;
  }
}

/**
 * 使用浏览器原生加密随机源生成 `[min, maxExclusive)` 区间内严格均匀的整数。
 * @param {number} min - 下界（含）。
 * @param {number} maxExclusive - 上界（不含）。
 * @returns {number} 均匀分布随机整数。
 */
function secureRandomInt(min, maxExclusive) {
  const span = maxExclusive - min;
  const limit = Math.floor(0x100000000 / span) * span;
  const buf = new Uint32Array(1);
  while (true) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] < limit) return min + (buf[0] % span);
  }
}

/**
 * 计算格里高利历公历日期对应的整型儒略日数（JDN）。
 * @param {number} year - 公历年。
 * @param {number} month - 公历月（1-12）。
 * @param {number} day - 公历日（1-31）。
 * @returns {number} 整型 JDN。
 */
export function gregorianToJdn(year, month, day) {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return day + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) - 32045;
}

/**
 * 计算力学时儒略日 JDE 对应的太阳视黄经（度，范围 [0, 360)）。
 * @param {number} jde - 力学时儒略日。
 * @returns {number} 太阳视黄经角度。
 */
function getSolarLongitude(jde) {
  const norm = (deg) => ((deg % 360) + 360) % 360;
  const tau = (jde - J2000_JD) / 365250.0;
  let l0 = 0;
  for (const [a, b, c] of VSOP87_L0) l0 += a * Math.cos(b + c * tau);
  let l1 = 0;
  for (const [a, b, c] of VSOP87_L1) l1 += a * Math.cos(b + c * tau);
  let l2 = 0;
  for (const [a, b, c] of VSOP87_L2) l2 += a * Math.cos(b + c * tau);
  const sunGeo = norm(((l0 + l1 * tau + l2 * tau * tau) * 1e-8 * 180) / Math.PI + 180);
  const T = tau * 10;
  const omega = norm(125.04452 - 1934.136261 * T) * DEG2RAD;
  const meanSun = norm(280.4665 + 36000.7698 * T) * DEG2RAD;
  const meanMoon = norm(218.3165 + 481267.8813 * T) * DEG2RAD;
  const nutation = (-17.20 * Math.sin(omega) - 1.32 * Math.sin(2 * meanSun) - 0.23 * Math.sin(2 * meanMoon) + 0.21 * Math.sin(2 * omega)) / 3600;
  const meanAnomaly = norm(357.52911 + 35999.05029 * T) * DEG2RAD;
  const radiusAu = 1.00014 - 0.01671 * Math.cos(meanAnomaly) - 0.00014 * Math.cos(2 * meanAnomaly);
  const aberration = (-20.4898 / radiusAu) / 3600;
  return norm(sunGeo - 0.09033 / 3600 + nutation + aberration);
}

/**
 * 计算指定公历年份的 24 节气精确交节时刻与东八区日期。
 * @param {number} year - 公历年份。
 * @param {object} data - `ensureOfflineData()` 返回的数据包。
 * @returns {Array<object>} 按自然时间排序的 24 节气数组。
 */
function getSolarTermsOfYear(year, data) {
  if (yearTermsCache.has(year)) return yearTermsCache.get(year);
  const deltaT = year >= 2005 && year < 2050
    ? 62.92 + 0.32217 * (year - 2000) + 0.005589 * (year - 2000) ** 2 - (year >= 2018 && year <= 2030 ? 4.2 : 0)
    : 65;
  const meta = data.ganzhi.solarTerms;
  const ordered = [...meta.slice(22), ...meta.slice(0, 22)];
  const springJd = gregorianToJdn(year, 3, 20) + 0.25;
  const pad = (n) => String(n).padStart(2, '0');

  const terms = ordered.map((item) => {
    const offsetDeg = item.eclipticLongitude >= 280 ? item.eclipticLongitude - 360 : item.eclipticLongitude;
    let jde = springJd + (offsetDeg / 360) * 365.2422;
    for (let i = 0; i < 8; i += 1) {
      let diff = item.eclipticLongitude - getSolarLongitude(jde);
      if (diff > 180) diff -= 360;
      if (diff < -180) diff += 360;
      const step = diff / 0.98564736;
      jde += step;
      if (Math.abs(step) < 1e-8) break;
    }
    const utcMs = Math.round((jde - deltaT / 86400 - UNIX_EPOCH_JD) * MS_PER_DAY);
    const shifted = new Date(utcMs + 480 * 60000);
    const y = shifted.getUTCFullYear();
    const m = shifted.getUTCMonth() + 1;
    const d = shifted.getUTCDate();
    return {
      ...item,
      year,
      utcMs,
      cstString: `${y}-${pad(m)}-${pad(d)} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`,
      cstJdn: gregorianToJdn(y, m, d)
    };
  });
  yearTermsCache.set(year, terms);
  return terms;
}

/**
 * 依据 GB/T 33661-2017（天文定朔与无中气置闰）将公历日期转换为农历日期对象。
 * @param {number} year - 公历年。
 * @param {number} month - 公历月。
 * @param {number} day - 公历日。
 * @param {object} data - `ensureOfflineData()` 返回的数据包。
 * @returns {object} 农历日期对象。
 */
function solarToLunarOffline(year, month, day, data) {
  const norm = (deg) => ((deg % 360) + 360) % 360;
  const newMoonJde = (k) => {
    const T = k / 1236.85;
    const T2 = T * T;
    const T3 = T2 * T;
    const E = 1 - 0.002516 * T - 0.0000074 * T2;
    const M = norm(2.5534 + 29.10535670 * k - 0.0000014 * T2) * DEG2RAD;
    const Mp = norm(201.5643 + 385.81693528 * k + 0.0107582 * T2 + 0.00001238 * T3) * DEG2RAD;
    const F = norm(160.7108 + 390.67050284 * k - 0.0016118 * T2) * DEG2RAD;
    const O = norm(124.7746 - 1.56375588 * k + 0.0020672 * T2) * DEG2RAD;
    return 2451550.09766 + 29.530588861 * k + 0.00015437 * T2 - 0.00000015 * T3
      - 0.40720 * Math.sin(Mp) + 0.17241 * E * Math.sin(M) + 0.01608 * Math.sin(2 * Mp)
      + 0.01039 * Math.sin(2 * F) + 0.00739 * E * Math.sin(Mp - M) - 0.00514 * E * Math.sin(Mp + M)
      + 0.00208 * E * E * Math.sin(2 * M) - 0.00111 * Math.sin(Mp - 2 * F) - 0.00057 * Math.sin(Mp + 2 * F)
      + 0.00056 * E * Math.sin(2 * Mp + M) - 0.00042 * Math.sin(3 * Mp) + 0.00042 * E * Math.sin(M + 2 * F)
      + 0.00038 * E * Math.sin(M - 2 * F) - 0.00024 * E * Math.sin(2 * Mp - M) - 0.00017 * Math.sin(O);
  };

  const getSuiMonths = (wsYear) => {
    if (lunarYearCache.has(wsYear)) return lunarYearCache.get(wsYear);
    const terms0 = getSolarTermsOfYear(wsYear, data);
    const terms1 = getSolarTermsOfYear(wsYear + 1, data);
    const ws0 = terms0[23];
    const ws1 = terms1[23];
    const majorTermJdns = terms1.filter((t) => t.type === '气' && t.eclipticLongitude !== 270).map((t) => t.cstJdn);

    let k = Math.floor((wsYear + 0.97 - 2000) * 12.3685) - 2;
    const nmJdn = (idx) => {
      const utcMs = Math.round((newMoonJde(idx) - 69 / 86400 - UNIX_EPOCH_JD) * MS_PER_DAY);
      const cst = new Date(utcMs + 480 * 60000);
      return gregorianToJdn(cst.getUTCFullYear(), cst.getUTCMonth() + 1, cst.getUTCDate());
    };
    while (nmJdn(k + 1) <= ws0.cstJdn) k += 1;
    while (nmJdn(k) > ws0.cstJdn) k -= 1;

    const starts = [];
    for (let cur = k; ; cur += 1) {
      const j = nmJdn(cur);
      starts.push(j);
      if (j > ws1.cstJdn) break;
    }
    let totalMonths = starts.length - 1;
    while (totalMonths > 0 && starts[totalMonths] > ws1.cstJdn) totalMonths -= 1;

    let leapIndex = -1;
    if (totalMonths === 13) {
      for (let i = 1; i < totalMonths; i += 1) {
        if (!majorTermJdns.some((j) => j >= starts[i] && j < starts[i + 1])) {
          leapIndex = i;
          break;
        }
      }
    }

    const months = [];
    let lYear = wsYear;
    let mNum = 11;
    for (let i = 0; i < totalMonths; i += 1) {
      const isLeap = i === leapIndex;
      const assignedMonth = isLeap ? (mNum === 1 ? 12 : mNum - 1) : mNum;
      const assignedYear = isLeap && assignedMonth === 12 ? lYear - 1 : lYear;
      months.push({ startJdn: starts[i], endJdn: starts[i + 1], days: starts[i + 1] - starts[i], lunarYear: assignedYear, lunarMonth: assignedMonth, isLeap });
      if (!isLeap) {
        mNum += 1;
        if (mNum > 12) {
          mNum = 1;
          lYear += 1;
        }
      }
    }
    lunarYearCache.set(wsYear, months);
    return months;
  };

  const jdn = gregorianToJdn(year, month, day);
  for (const baseY of [year - 1, year, year + 1]) {
    const hit = getSuiMonths(baseY).find((m) => jdn >= m.startJdn && jdn < m.endJdn);
    if (hit) {
      const lunarDay = jdn - hit.startJdn + 1;
      const monthName = `${hit.isLeap ? '闰' : ''}${LUNAR_MONTH_NAMES[hit.lunarMonth - 1]}月`;
      const dayName = LUNAR_DAY_NAMES[lunarDay - 1];
      const stemIdx = ((hit.lunarYear - 4) % 10 + 10) % 10;
      const branchIdx = ((hit.lunarYear - 4) % 12 + 12) % 12;
      return {
        year: hit.lunarYear,
        month: hit.lunarMonth,
        day: lunarDay,
        isLeap: hit.isLeap,
        monthDays: hit.days,
        monthName,
        dayName,
        yearGanZhi: `${data.stems[stemIdx]}${data.branches[branchIdx]}`,
        yearBranch: data.branches[branchIdx],
        yearBranchNumber: branchIdx + 1,
        display: `${hit.lunarYear}年${monthName}${dayName}`
      };
    }
  }
  throw new Error(`无法换算农历日期: ${year}-${month}-${day}`);
}

/**
 * 构建纯浏览器端精确历法与四柱干支对象（含 24 节气、真太阳时、早晚子时、农历、旬空与月破）。
 * @param {object} options - 历法入参。
 * @param {object} data - `ensureOfflineData()` 返回的数据包。
 * @returns {object} 完整天文历法与干支四柱对象。
 */
export function buildOfflineCalendar(options, data) {
  const offsetMinutes = options.utcOffsetMinutes ?? 480;
  let utcMs = Date.now();
  if (options.datetime) {
    const parsed = Date.parse(String(options.datetime));
    if (Number.isNaN(parsed)) throw new Error(`无效时间格式: ${options.datetime}`);
    utcMs = parsed;
  }

  const pad = (n) => String(n).padStart(2, '0');
  const formatParts = (ms) => {
    const d = new Date(ms + offsetMinutes * 60000);
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const hour = d.getUTCHours();
    const minute = d.getUTCMinutes();
    const second = d.getUTCSeconds();
    return { year, month, day, hour, minute, second, formatted: `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}` };
  };

  const standardLongitude = (offsetMinutes / 60) * 15;
  const longitude = options.longitude !== undefined && options.longitude !== null ? Number(options.longitude) : standardLongitude;
  const useTrueSolarTime = options.useTrueSolarTime !== undefined ? Boolean(options.useTrueSolarTime) : longitude !== standardLongitude;
  const dayBoundary = options.dayBoundary === 'midnight_00' ? 'midnight_00' : 'zi_23';

  const civilTime = formatParts(utcMs);
  const dayOfYear = gregorianToJdn(civilTime.year, civilTime.month, civilTime.day) - gregorianToJdn(civilTime.year, 1, 1) + 1;
  const gamma = (2 * Math.PI * (dayOfYear - 1)) / 365;
  const eot = Math.round(229.18 * (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma) - 0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma)) * 100) / 100;
  const lonOffset = Math.round((longitude - standardLongitude) * 4 * 100) / 100;
  const totalOffset = Math.round((lonOffset + eot) * 100) / 100;
  const trueSolarParts = formatParts(utcMs + Math.round(totalOffset * 60000));
  const effectiveTime = useTrueSolarTime ? trueSolarParts : civilTime;

  const termsPrev = getSolarTermsOfYear(civilTime.year - 1, data);
  const termsCurr = getSolarTermsOfYear(civilTime.year, data);
  const termsNext = getSolarTermsOfYear(civilTime.year + 1, data);
  const allTerms = [...termsPrev, ...termsCurr, ...termsNext];

  let currIdx = 0;
  for (let i = 0; i < allTerms.length; i += 1) {
    if (allTerms[i].utcMs <= utcMs) currIdx = i;
    else break;
  }
  const currentTerm = allTerms[currIdx];
  const nextTerm = allTerms[currIdx + 1] || currentTerm;
  let currentJie = currentTerm;
  for (let i = currIdx; i >= 0; i -= 1) {
    if (allTerms[i].isMonthBoundary) {
      currentJie = allTerms[i];
      break;
    }
  }

  const lichun = termsCurr.find((t) => t.name === '立春');
  const gzYear = utcMs < lichun.utcMs ? civilTime.year - 1 : civilTime.year;
  const yearStemIdx = ((gzYear - 4) % 10 + 10) % 10;
  const yearBranchIdx = ((gzYear - 4) % 12 + 12) % 12;

  const monthOffset = currentJie.monthOrder - 1;
  const monthStemIdx = ((((yearStemIdx % 5) * 2 + 2) % 10) + monthOffset) % 10;
  const monthBranchIdx = (2 + monthOffset) % 12;

  const baseJdn = gregorianToJdn(effectiveTime.year, effectiveTime.month, effectiveTime.day);
  const isLateZiHour = effectiveTime.hour === 23;
  const dayJdn = isLateZiHour && dayBoundary === 'zi_23' ? baseJdn + 1 : baseJdn;
  const dayIdx = ((dayJdn + 49) % 60 + 60) % 60;
  const dayCycle = data.ganzhi.sexagenaryCycle[dayIdx];
  const dayStemIdx = dayIdx % 10;

  const hourBranchIdx = Math.floor(((effectiveTime.hour + 1) % 24) / 2);
  const hourDayStemIdx = isLateZiHour && dayBoundary === 'midnight_00' ? (dayStemIdx + 1) % 10 : dayStemIdx;
  const hourStemIdx = (((hourDayStemIdx % 5) * 2) % 10 + hourBranchIdx) % 10;

  const lunar = solarToLunarOffline(effectiveTime.year, effectiveTime.month, effectiveTime.day, data);
  const monthBranch = data.branches[monthBranchIdx];
  const monthMeta = data.branchMap.get(monthBranch);
  const yuepo = data.ganzhi.branchRelations.liuchong.map[monthBranch];
  const seasonal = data.ganzhi.wuxing.seasonalStrength[monthMeta.element];

  return {
    inputDatetime: options.datetime ? String(options.datetime) : new Date(utcMs).toISOString(),
    utcMs,
    utcOffsetMinutes: offsetMinutes,
    civilTime,
    trueSolar: {
      enabled: useTrueSolarTime,
      longitude,
      standardLongitude,
      longitudeOffsetMinutes: lonOffset,
      equationOfTimeMinutes: eot,
      totalOffsetMinutes: totalOffset,
      ...trueSolarParts
    },
    effectiveTime,
    dayBoundary,
    isLateZiHour,
    lunar,
    solarTerm: {
      current: currentTerm.name,
      currentTimeCst: currentTerm.cstString,
      next: nextTerm.name,
      nextTimeCst: nextTerm.cstString,
      jieOfMonth: currentJie.name,
      jieTimeCst: currentJie.cstString
    },
    pillars: {
      year: { ganzhi: `${data.stems[yearStemIdx]}${data.branches[yearBranchIdx]}`, stem: data.stems[yearStemIdx], branch: data.branches[yearBranchIdx], element: data.branchMap.get(data.branches[yearBranchIdx]).element, branchNumber: yearBranchIdx + 1 },
      month: { ganzhi: `${data.stems[monthStemIdx]}${monthBranch}`, stem: data.stems[monthStemIdx], branch: monthBranch, element: monthMeta.element, monthOrder: currentJie.monthOrder },
      day: { ganzhi: dayCycle.ganzhi, stem: dayCycle.stem, branch: dayCycle.branch, element: data.branchMap.get(dayCycle.branch).element, jdn: dayJdn, sexagenaryIndex: dayIdx, nayin: dayCycle.nayin },
      hour: { ganzhi: `${data.stems[hourStemIdx]}${data.branches[hourBranchIdx]}`, stem: data.stems[hourStemIdx], branch: data.branches[hourBranchIdx], element: data.branchMap.get(data.branches[hourBranchIdx]).element, branchNumber: hourBranchIdx + 1 }
    },
    monthBranch,
    monthElement: monthMeta.element,
    dayGanZhi: dayCycle.ganzhi,
    dayStem: dayCycle.stem,
    dayBranch: dayCycle.branch,
    xun: dayCycle.xun,
    xunkong: [...dayCycle.xunkong],
    yuepo,
    seasonalStrength: { 旺: seasonal['旺'], 相: seasonal['相'], 休: seasonal['休'], 囚: seasonal['囚'], 死: seasonal['死'], season: monthMeta.season },
    isOverride: false
  };
}

/**
 * 纯浏览器离线版确定性「公历—干支应期对照表」生成器（未来 12 日干支与 12 节气月起止）。
 * @param {object} calendar - buildOfflineCalendar() 返回的历法对象。
 * @param {object} data - ensureOfflineData() 返回的数据包。
 * @returns {object|null} 应期对照锚点表。
 */
function buildTimingCalendarAnchorsOffline(calendar, data) {
  if (!calendar || calendar.isOverride || !Number.isFinite(calendar.utcMs)) return null;
  const eff = calendar.effectiveTime || calendar.civilTime;
  const dayJdn = calendar.pillars?.day?.jdn;
  if (!eff || !Number.isInteger(dayJdn)) return null;

  const pad = (n) => String(n).padStart(2, '0');
  const effJdn = gregorianToJdn(eff.year, eff.month, eff.day);
  const startDayUtcMs = Date.UTC(eff.year, eff.month - 1, eff.day) + (dayJdn - effJdn) * MS_PER_DAY;
  const upcomingDays = [];
  for (let offset = 0; offset < 12; offset += 1) {
    const dt = new Date(startDayUtcMs + offset * MS_PER_DAY);
    const date = `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
    const cycle = data.ganzhi.sexagenaryCycle[((dayJdn + offset + 49) % 60 + 60) % 60];
    upcomingDays.push({ offsetDays: offset, date, ganzhi: cycle.ganzhi, branch: cycle.branch });
  }

  const offsetMinutes = Number.isFinite(calendar.utcOffsetMinutes) ? calendar.utcOffsetMinutes : 480;
  const baseYear = calendar.civilTime?.year ?? eff.year;
  const termSets = new Map();
  const monthBounds = [];
  for (const y of [baseYear - 1, baseYear, baseYear + 1, baseYear + 2]) {
    const list = getSolarTermsOfYear(y, data);
    termSets.set(y, list);
    for (const t of list) if (t.isMonthBoundary) monthBounds.push(t);
  }
  let currIdx = 0;
  for (let i = 0; i < monthBounds.length; i += 1) {
    if (monthBounds[i].utcMs <= calendar.utcMs) currIdx = i;
    else break;
  }
  const fmtDate = (ms) => {
    const d = new Date(ms + offsetMinutes * 60000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  };
  const upcomingMonths = [];
  for (let m = 0; m < 12 && currIdx + m < monthBounds.length; m += 1) {
    const jie = monthBounds[currIdx + m];
    const nextJie = monthBounds[currIdx + m + 1];
    const startYmd = fmtDate(jie.utcMs);
    const startYear = Number(startYmd.slice(0, 4));
    const lichun = (termSets.get(startYear) || getSolarTermsOfYear(startYear, data)).find((t) => t.name === '立春');
    const gzYear = lichun && jie.utcMs < lichun.utcMs ? startYear - 1 : startYear;
    const yearStemIdx = ((gzYear - 4) % 10 + 10) % 10;
    const monthOffset = jie.monthOrder - 1;
    const monthStemIdx = ((((yearStemIdx % 5) * 2 + 2) % 10) + monthOffset) % 10;
    const monthBranchIdx = (2 + monthOffset) % 12;
    upcomingMonths.push({
      offsetMonths: m,
      jieName: jie.name,
      monthGanZhi: `${data.stems[monthStemIdx]}${data.branches[monthBranchIdx]}`,
      branch: data.branches[monthBranchIdx],
      startDate: startYmd,
      endDate: nextJie ? fmtDate(nextJie.utcMs - MS_PER_DAY) : ''
    });
  }
  return { baseDate: upcomingDays[0]?.date, upcomingDays, upcomingMonths };
}

/**
 * 执行单爻三钱投掷或大衍三变推演（纯浏览器 CSPRNG，遵循精确古法概率分布）。
 * @param {'coins'|'dayan'} method - 起卦方式。
 * @param {number} linePosition - 爻位（1..6）。
 * @returns {object} 单爻起卦步骤明细。
 */
export function castOfflineSingleStep(method, linePosition) {
  const pos = Number(linePosition);
  if (method === 'dayan') {
    let stalks = 49;
    const changes = [];
    for (let round = 1; round <= 3; round += 1) {
      const span = Math.floor((stalks - 8) / 4) * 4;
      const left = 4 + secureRandomInt(0, span);
      const right = stalks - left;
      const remLeft = ((left - 1) % 4) + 1;
      const remRight = ((right - 2) % 4) + 1;
      const removed = 1 + remLeft + remRight;
      const remaining = stalks - removed;
      changes.push({ round, startStalks: stalks, left, right, hang: 1, remLeft, remRight, removed, remaining });
      stalks = remaining;
    }
    return { position: pos, ...LINE_META[stalks / 4], remainingStalks: stalks, changes };
  }

  const coins = [];
  const coinValues = [];
  let sum = 0;
  for (let i = 0; i < 3; i += 1) {
    const isBack = secureRandomInt(0, 2) === 1;
    coins.push(isBack ? '背' : '字');
    coinValues.push(isBack ? 3 : 2);
    sum += isBack ? 3 : 2;
  }
  const backCount = coinValues.filter((v) => v === 3).length;
  return { position: pos, ...LINE_META[sum], coins, coinValues, backCount, frontCount: 3 - backCount };
}

/**
 * 执行任意起卦方式（三钱、大衍、梅花时间/报数/字占、手动录爻），返回六爻数值与步骤明细。
 * @param {string} method - 起卦方式。
 * @param {object} options - 起卦参数。
 * @param {object} calendar - 历法对象。
 * @param {object} data - 易学数据包。
 * @returns {object} 起卦结果对象。
 */
function performOfflineCasting(method, options, calendar, data) {
  const modOne = (n, mod) => (((n - 1) % mod) + mod) % mod + 1;
  const buildMeihua = (uNum, lNum, mov) => {
    const uTri = data.trigramByXiantian.get(uNum);
    const lTri = data.trigramByXiantian.get(lNum);
    const fullBin = `${lTri.binary}${uTri.binary}`;
    const lines = [];
    for (let i = 0; i < 6; i += 1) {
      const yang = fullBin[i] === '1';
      lines.push(yang ? (i + 1 === mov ? 9 : 7) : (i + 1 === mov ? 6 : 8));
    }
    return { lines, uTri, lTri };
  };

  if (method === 'manual') {
    const parsed = Array.isArray(options.lines) ? options.lines.map(Number) : String(options.lines || '').split(/[\s,，]+/).filter(Boolean).map(Number);
    const steps = parsed.map((v, i) => ({ position: i + 1, ...LINE_META[v] }));
    return { method: 'manual', methodName: '手动录爻（自初爻至上爻）', lines: parsed, steps };
  }
  if (method === 'dayan') {
    const steps = Array.from({ length: 6 }, (_, i) => castOfflineSingleStep('dayan', i + 1));
    return { method: 'dayan', methodName: '大衍筮法（五十策十八变）', lines: steps.map((s) => s.value), steps };
  }
  if (method === 'coins') {
    const steps = Array.from({ length: 6 }, (_, i) => castOfflineSingleStep('coins', i + 1));
    return { method: 'coins', methodName: '三钱摇卦（古法背阳3字阴2）', lines: steps.map((s) => s.value), steps };
  }
  if (method === 'time') {
    const yNum = calendar.pillars.year.branchNumber;
    const mNum = calendar.lunar.month;
    const dNum = calendar.lunar.day;
    const hNum = calendar.pillars.hour.branchNumber;
    const upperSum = yNum + mNum + dNum;
    const lowerSum = upperSum + hNum;
    const upperNum = modOne(upperSum, 8);
    const lowerNum = modOne(lowerSum, 8);
    const movingLine = modOne(lowerSum, 6);
    const { lines, uTri, lTri } = buildMeihua(upperNum, lowerNum, movingLine);
    return {
      method: 'time',
      methodName: '梅花时间起卦',
      lines,
      upperNumber: upperNum,
      lowerNumber: lowerNum,
      movingLine,
      formula: {
        upperExpr: `(${yNum} + ${mNum} + ${dNum}) = ${upperSum} → mod 8 = ${upperNum}（${uTri.name}${uTri.symbol}）`,
        lowerExpr: `(${upperSum} + ${hNum}) = ${lowerSum} → mod 8 = ${lowerNum}（${lTri.name}${lTri.symbol}）`,
        movingExpr: `${lowerSum} → mod 6 = 第${movingLine}爻动`
      },
      steps: lines.map((v, i) => ({ position: i + 1, ...LINE_META[v] }))
    };
  }
  if (method === 'numbers') {
    const nums = Array.isArray(options.numbers) ? options.numbers.map(Number) : [3, 8];
    const hNum = calendar.pillars.hour.branchNumber;
    let nU = nums[0];
    let nL = nums[1] ?? hNum;
    let movSum = nums.length >= 3 ? nums[2] : nU + nL + hNum;
    if (nums.length === 1 && String(nums[0]).length >= 2) {
      const s = String(nums[0]);
      const mid = Math.floor(s.length / 2);
      nU = Number(s.slice(0, mid)) || 8;
      nL = Number(s.slice(mid)) || 8;
      movSum = nU + nL + hNum;
    }
    const upperNum = modOne(nU, 8);
    const lowerNum = modOne(nL, 8);
    const movingLine = modOne(movSum, 6);
    const { lines, uTri, lTri } = buildMeihua(upperNum, lowerNum, movingLine);
    return {
      method: 'numbers',
      methodName: '梅花数字起卦',
      lines,
      upperNumber: upperNum,
      lowerNumber: lowerNum,
      movingLine,
      formula: {
        upperExpr: `${nU} → mod 8 = ${upperNum}（${uTri.name}${uTri.symbol}）`,
        lowerExpr: `${nL} → mod 8 = ${lowerNum}（${lTri.name}${lTri.symbol}）`,
        movingExpr: `${movSum} → mod 6 = 第${movingLine}爻动`
      },
      steps: lines.map((v, i) => ({ position: i + 1, ...LINE_META[v] }))
    };
  }
  const chars = [...String(options.text || '').replace(/[\s\p{P}\p{S}]/gu, '')];
  const strokeOf = (ch) => {
    const cp = ch.codePointAt(0);
    if (cp >= 0x4E00 && cp <= 0x9FA5) {
      let lo = 0;
      let hi = STROKE_BOUNDS.length - 1;
      let s = 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (STROKE_COLLATOR.compare(ch, STROKE_BOUNDS[mid]) >= 0) {
          s = mid + 1;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return s;
    }
    if (cp >= 0x30 && cp <= 0x39) return Number(ch) || 10;
    if (cp >= 0x41 && cp <= 0x5A) return cp - 0x40;
    if (cp >= 0x61 && cp <= 0x7A) return cp - 0x60;
    return (cp % 12) + 1;
  };
  const details = chars.map((ch) => ({ char: ch, strokes: strokeOf(ch) }));
  const mid = Math.floor(details.length / 2);
  const uStrokes = details.length === 1 ? details[0].strokes : details.slice(0, mid).reduce((a, b) => a + b.strokes, 0);
  const lStrokes = details.length === 1 ? calendar.pillars.hour.branchNumber : details.slice(mid).reduce((a, b) => a + b.strokes, 0);
  const upperNum = modOne(uStrokes, 8);
  const lowerNum = modOne(lStrokes, 8);
  const movingLine = modOne(uStrokes + lStrokes, 6);
  const { lines, uTri, lTri } = buildMeihua(upperNum, lowerNum, movingLine);
  return {
    method: 'text',
    methodName: '梅花汉字笔画起卦',
    lines,
    upperNumber: upperNum,
    lowerNumber: lowerNum,
    movingLine,
    formula: {
      upperExpr: `上段笔画 ${uStrokes} → mod 8 = ${upperNum}（${uTri.name}${uTri.symbol}）`,
      lowerExpr: `下段笔画 ${lStrokes} → mod 8 = ${lowerNum}（${lTri.name}${lTri.symbol}）`,
      movingExpr: `总计 ${uStrokes + lStrokes} → mod 6 = 第${movingLine}爻动`
    },
    steps: lines.map((v, i) => ({ position: i + 1, ...LINE_META[v] }))
  };
}

/**
 * 装配任意重卦的静态京房纳甲六爻骨架（自初爻 index 0 至上爻 index 5）。
 * @param {object} hexagram - 卦象对象。
 * @param {object} data - 易学数据包。
 * @param {string} [palaceElementOverride] - 变卦强制沿用本卦本宫五行。
 * @returns {Array<object>} 长度为 6 的纳甲爻数组。
 */
function buildStaticNajiaOffline(hexagram, data, palaceElementOverride) {
  const lowerTri = data.trigramByName.get(hexagram.lowerTrigram);
  const upperTri = data.trigramByName.get(hexagram.upperTrigram);
  const palaceElement = palaceElementOverride || hexagram.palaceElement;
  const matrix = data.ganzhi.wuxing.matrix[palaceElement];
  const rows = [];
  for (let i = 0; i < 6; i += 1) {
    const isInner = i < 3;
    const stem = isInner ? lowerTri.najia.innerStem : upperTri.najia.outerStem;
    const branch = isInner ? lowerTri.najia.innerBranches[i] : upperTri.najia.outerBranches[i - 3];
    const element = data.branchMap.get(branch).element;
    const lineText = hexagram.lines[i];
    rows.push({
      position: i + 1,
      label: lineText.label,
      yinYang: hexagram.binary[i] === '1' ? '阳' : '阴',
      bit: hexagram.binary[i],
      stem,
      branch,
      ganzhi: `${stem}${branch}`,
      element,
      liuqin: matrix[element].liuqin,
      isShi: hexagram.shiLine === i + 1,
      isYing: hexagram.yingLine === i + 1,
      yaoci: lineText.yaoci,
      xiaoxiang: lineText.xiaoxiang
    });
  }
  return rows;
}

/**
 * 浏览器端京房纳甲六爻全链路排盘与规则证据链分析引擎。
 * @param {number[]} lineValues - 6 爻数值数组（6/7/8/9）。
 * @param {object} calendar - 历法对象。
 * @param {string} categoryId - 占问类别 ID。
 * @param {object} strategyConfig - 当前策略配置。
 * @param {object} data - 易学数据包。
 * @param {object} [extraOptions] - 问事语境、代占对象与占病近久标记。
 * @returns {object} 完整六爻纳甲盘面与诊断结果。
 */
function analyzeLiuyaoOffline(lineValues, calendar, categoryId, strategyConfig, data, extraOptions = {}) {
  const wx = data.ganzhi.wuxing;
  const chongMap = data.ganzhi.branchRelations.liuchong.map;
  const heMap = data.ganzhi.branchRelations.liuhe.map;
  const csMap = data.ganzhi.twelveChangsheng.branchToStage;
  const jinMap = data.ganzhi.jintuiShen.jinShen;
  const tuiMap = data.ganzhi.jintuiShen.tuiShen;
  const elAct = (a, t) => (a === t ? '扶' : wx.generates[a] === t ? '生' : wx.controls[a] === t ? '克' : wx.generates[t] === a ? '泄' : '耗');

  const benBin = lineValues.map((v) => LINE_META[v].bit).join('');
  const bianBin = lineValues.map((v) => LINE_META[v].changedBit).join('');
  const movingPositions = [];
  for (let i = 0; i < 6; i += 1) {
    if (LINE_META[lineValues[i]].isMoving) movingPositions.push(i + 1);
  }

  const benHex = data.hexByBinary.get(benBin);
  const bianHex = movingPositions.length ? data.hexByBinary.get(bianBin) : null;
  const pureHex = data.pureHexByPalace.get(benHex.palace);
  const benStatic = buildStaticNajiaOffline(benHex, data);
  const pureStatic = buildStaticNajiaOffline(pureHex, data);
  const bianStatic = bianHex ? buildStaticNajiaOffline(bianHex, data, benHex.palaceElement) : null;
  const liushenList = data.ganzhi.liushen.linesByDayStem[calendar.dayStem];

  const present = new Set(benStatic.map((r) => r.liuqin));
  const missingLiuqin = ALL_LIUQIN.filter((q) => !present.has(q));
  const fushenByPos = new Map();
  for (const m of missingLiuqin) {
    const hit = pureStatic.find((r) => r.liuqin === m);
    if (hit) fushenByPos.set(hit.position, hit);
  }

  const seasonalByEl = {};
  for (const stage of ['旺', '相', '休', '囚', '死']) seasonalByEl[calendar.seasonalStrength[stage]] = stage;
  const residualEl = SEASON_RESIDUAL_ELEMENT[calendar.monthBranch] || null;
  const xunkongSet = new Set(calendar.xunkong);

  const lines = benStatic.map((row, idx) => {
    const val = lineValues[idx];
    const meta = LINE_META[val];
    const isMoving = meta.isMoving;
    const isLinYue = row.branch === calendar.monthBranch;
    const isYuepo = row.branch === calendar.yuepo;
    const isLinRi = row.branch === calendar.dayBranch;
    const isRichong = chongMap[calendar.dayBranch] === row.branch;
    let changed = null;
    let relations = null;
    if (isMoving && bianStatic) {
      const c = bianStatic[idx];
      const backAct = elAct(c.element, row.element);
      const cCs = csMap[row.element][c.branch];
      changed = { position: c.position, yinYang: c.yinYang, bit: c.bit, stem: c.stem, branch: c.branch, ganzhi: c.ganzhi, element: c.element, liuqin: c.liuqin };
      relations = {
        huitousheng: backAct === '生',
        huitouke: backAct === '克',
        huajin: jinMap[row.branch] === c.branch,
        huatui: tuiMap[row.branch] === c.branch,
        huachong: chongMap[row.branch] === c.branch,
        huahe: heMap[row.branch] === c.branch,
        huamu: cCs === '墓',
        huajue: cCs === '绝',
        huakong: xunkongSet.has(c.branch),
        huapo: c.branch === calendar.yuepo,
        fuyin: c.branch === row.branch
      };
    }
    return {
      ...row,
      value: val,
      valueName: meta.name,
      ancientName: meta.ancientName,
      symbol: meta.symbol,
      isMoving,
      liushen: liushenList[idx],
      liushenMeaning: data.ganzhi.liushen.meanings[liushenList[idx]].imagery,
      monthStrength: seasonalByEl[row.element],
      hasResidualQi: residualEl === row.element,
      isLinYue,
      isYuepo,
      isYuehe: heMap[calendar.monthBranch] === row.branch,
      monthRelation: isLinYue ? '临月建' : `月${elAct(calendar.monthElement, row.element)}`,
      isLinRi,
      isRichong,
      isRihe: heMap[calendar.dayBranch] === row.branch,
      dayRelation: isLinRi ? '临日建' : `日${elAct(calendar.pillars.day.element, row.element)}`,
      monthChangsheng: csMap[row.element][calendar.monthBranch],
      dayChangsheng: csMap[row.element][calendar.dayBranch],
      isXunkong: xunkongSet.has(row.branch),
      xunkongType: null,
      isAndong: false,
      isRipo: false,
      isStrong: false,
      fushen: null,
      changed,
      relations,
      badges: []
    };
  });

  // 分两子轮标定暗动/日破与动爻生扶（排除本爻自身与回头克/化退/化破失效动爻）
  const isEffMover = (l) => l.isMoving && !l.isYuepo && !l.relations?.huitouke && !l.relations?.huatui && !l.relations?.huapo;
  for (const line of lines) {
    const supOther = lines.some((o) => o.position !== line.position && isEffMover(o) && (o.element === line.element || wx.generates[o.element] === line.element));
    const supMon = line.isLinYue || line.monthStrength === '旺' || line.monthStrength === '相' || line.hasResidualQi;
    if (line.isRichong && !line.isMoving) {
      if (supMon || supOther) line.isAndong = true;
      else {
        line.isRipo = true;
        line.isStrong = false;
      }
    }
  }
  for (const line of lines) {
    const supMov = lines.some((o) => o.position !== line.position && (isEffMover(o) || o.isAndong) && (o.element === line.element || wx.generates[o.element] === line.element));
    const supDay = line.isLinRi || line.dayRelation === '日生' || line.dayRelation === '日扶';
    const supMon = line.isLinYue || line.monthStrength === '旺' || line.monthStrength === '相' || line.hasResidualQi;
    line.isStrong = (supMon || supDay || supMov) && !line.isYuepo && !line.isRipo;
    if (line.isXunkong) {
      line.xunkongType = line.isMoving ? '动空（假空）' : line.isAndong ? '冲空则实（假空）' : ((supMon || supDay || supMov) && !line.isYuepo && !line.isRipo) ? '旺空/得扶（假空）' : '真空';
    }
    const fu = fushenByPos.get(line.position);
    if (fu) {
      const f2f = elAct(line.element, fu.element);
      const relMap = { 生: '飞生伏(长生)', 泄: '伏生飞(泄气)', 克: '飞克伏(伤身)', 耗: '伏克飞(出暴)', 扶: '飞伏比和' };
      const fuStrength = seasonalByEl[fu.element];
      const fuGood = fuStrength === '旺' || fuStrength === '相' || fu.branch === calendar.monthBranch || fu.branch === calendar.dayBranch;
      line.fushen = {
        liuqin: fu.liuqin,
        stem: fu.stem,
        branch: fu.branch,
        ganzhi: fu.ganzhi,
        element: fu.element,
        monthStrength: fuStrength,
        relationToFei: relMap[f2f],
        usable: (fuGood || f2f === '生' || line.isXunkong || line.isYuepo || line.isRichong) && fu.branch !== calendar.yuepo,
        conditions: fuGood ? ['伏神旺相得令'] : f2f === '生' ? ['飞来生伏'] : ['待冲飞提伏'],
        blockers: !fuGood ? ['伏神休囚'] : [],
        emergenceTrigger: `冲克飞神「${line.branch}」之「${chongMap[line.branch]}」或伏神「${fu.branch}」值日`
      };
    }

    const addBadge = (code, label, tone) => line.badges.push({ code, label, tone, classicNote: RULE_GLOSSARY[code] || '' });
    if (line.isYuepo) addBadge('yuepo', '月破', 'danger');
    if (line.isAndong) addBadge('andong', '暗动', 'info');
    if (line.isRipo) addBadge('ripo', '日破', 'danger');
    if (line.isRichong && line.isMoving) addBadge('dong_bu_san', '日冲不散', 'info');
    if (line.isXunkong) addBadge(line.xunkongType === '真空' ? 'xunkong_true' : 'xunkong_fake', line.xunkongType === '真空' ? '真空' : '旬空', line.xunkongType === '真空' ? 'danger' : 'warn');
    if (line.relations) {
      const r = line.relations;
      if (r.huitousheng) addBadge('huitousheng', '回头生', 'good');
      if (r.huitouke) addBadge('huitouke', '回头克', 'danger');
      if (r.huajin) addBadge('huajin', '化进神', 'good');
      if (r.huatui) addBadge('huatui', '化退神', 'warn');
      if (r.huahe) addBadge('huahe', '化合绊', 'warn');
      if (r.huachong) addBadge('huachong', '化反吟', 'danger');
      if (r.huakong) addBadge('huakong', '化空', 'warn');
      if (r.huapo) addBadge('huapo', '化破', 'danger');
      if (r.huamu) addBadge('huamu', '化墓', 'warn');
      if (r.huajue) addBadge('huajue', line.element === '土' && line.changed.branch === '巳' ? '土化巳(论生不绝)' : '化绝', line.element === '土' && line.changed.branch === '巳' ? 'info' : 'danger');
      if (r.fuyin) addBadge('fuyin', '伏吟', 'warn');
    }
    if (line.fushen) addBadge('fushen', `伏${line.fushen.liuqin}${line.fushen.branch}`, 'info');
  }

  const shiLine = lines[benHex.shiLine - 1];
  const yingLine = lines[benHex.yingLine - 1];
  const activeLines = lines.filter((l) => l.isMoving || l.isAndong);
  const sanhe = [];
  for (const grp of data.ganzhi.branchRelations.sanhe) {
    const needed = grp.branches;
    const hits = needed.map((br) => activeLines.find((l) => l.branch === br)).filter(Boolean);
    const lq = wx.matrix[benHex.palaceElement][grp.resultElement].liuqin;
    if (hits.length === 3) {
      sanhe.push({ type: '三动成局', complete: true, branches: needed, resultElement: grp.resultElement, element: grp.resultElement, liuqin: lq, positions: hits.map((l) => l.position), note: `第${hits.map((l) => l.position).join('、')}爻同动成${needed.join('')}三合${grp.resultElement}局（${lq}局）` });
      continue;
    }
    for (const [p1, p2, scope] of [[1, 3, '内卦初三'], [4, 6, '外卦四六']]) {
      const l1 = lines[p1 - 1];
      const l2 = lines[p2 - 1];
      if (l1.isMoving && l2.isMoving && l1.changed && l2.changed) {
        const pool = [l1.branch, l2.branch, l1.changed.branch, l2.changed.branch];
        if (needed.every((br) => pool.includes(br))) {
          sanhe.push({ type: `${scope}动变成局`, complete: true, branches: needed, resultElement: grp.resultElement, element: grp.resultElement, liuqin: lq, positions: [p1, p2], note: `${scope}两爻同动连同变爻凑齐${needed.join('')}三合${grp.resultElement}局（${lq}局）` });
          break;
        }
      }
    }
    if (sanhe.some((r) => r.branches === needed)) continue;
    if (hits.length === 2) {
      const miss = needed.find((br) => !hits.some((l) => l.branch === br));
      const matched = [];
      if (calendar.monthBranch === miss) matched.push(`月建${miss}`);
      if (calendar.dayBranch === miss) matched.push(`日辰${miss}`);
      const staticLine = lines.find((l) => !l.isMoving && !l.isAndong && l.branch === miss);
      if (matched.length > 0) {
        sanhe.push({ type: '两动合日月成局', complete: true, branches: needed, resultElement: grp.resultElement, element: grp.resultElement, liuqin: lq, positions: hits.map((l) => l.position), note: `第${hits.map((l) => l.position).join('、')}爻发动合${matched.join('与')}成${needed.join('')}三合${grp.resultElement}局（${lq}局）` });
      } else if (staticLine) {
        sanhe.push({ type: '虚一待用', complete: false, branches: needed, resultElement: grp.resultElement, element: grp.resultElement, liuqin: lq, positions: [...hits.map((l) => l.position), staticLine.position], missingBranch: miss, note: `第${hits.map((l) => l.position).join('、')}爻动而第${staticLine.position}爻${miss}静，虚一待用，待冲起或值${miss}之时成${grp.resultElement}局（${lq}局）` });
      }
    }
  }

  const shensha = Object.entries(data.ganzhi.shensha)
    .filter(([k]) => k !== 'note')
    .map(([id, cfg]) => {
      const basis = cfg.basis === 'dayStem' ? calendar.dayStem : cfg.basis === 'monthBranch' ? calendar.monthBranch : calendar.dayBranch;
      const branches = Array.isArray(cfg.table[basis]) ? cfg.table[basis] : [cfg.table[basis]];
      return { id, name: cfg.name, branches, hitPositions: lines.filter((l) => branches.includes(l.branch)).map((l) => l.position), meaning: cfg.meaning };
    });

  const lw = { ...DEFAULT_STRATEGY_CONFIG.liuyaoWeights, ...(strategyConfig?.liuyaoWeights || {}) };
  const cat = data.categoryMap.get(categoryId) || null;
  const qStr = String(extraOptions.question || '').trim();
  const proxyMap = { parent: '父母', spouse_wife: '妻财', spouse_husband: '官鬼', child: '子孙', sibling: '兄弟' };
  let subjectRole = ['self', 'parent', 'spouse_wife', 'spouse_husband', 'child', 'sibling', 'other'].includes(extraOptions.subjectRole) ? extraOptions.subjectRole : '';
  let autoDetectedProxy = false;
  const isEscapedServant = /逃仆/.test(qStr);
  const isExplicitSelf = /(自占|我自己|自己|本人)/.test(qStr);
  const hasExplicitProxyCue = /(替|帮|为|给|代).{0,3}(父|母|爸爸|妈妈|老爸|老妈|父母|爷爷|奶奶|外公|外婆|长辈|儿子|女儿|孩子|小孩|宝宝|娃|丈夫|老公|妻子|老婆|哥哥|弟弟|姐姐|妹妹|朋友|同事)|占(父|母|子|女|夫|妻|兄|弟|姐|妹)/.test(qStr);
  if (!subjectRole && !isEscapedServant && !isExplicitSelf && qStr && (categoryId === 'health' || categoryId === 'missing' || hasExplicitProxyCue)) {
    if (/(占父|占母|父亲|母亲|爸爸|妈妈|老爸|老妈|父母|爷爷|奶奶|外公|外婆|长辈)/.test(qStr)) subjectRole = 'parent';
    else if (/(占子|占女|儿子|女儿|孩子|小孩|宝宝|娃)/.test(qStr)) subjectRole = 'child';
    else if (/(占夫|丈夫|老公|男友|男朋友)/.test(qStr)) subjectRole = 'spouse_husband';
    else if (/(占妻|妻子|老婆|女友|女朋友)/.test(qStr)) subjectRole = 'spouse_wife';
    else if (/(占兄|占弟|占姐|占妹|哥哥|弟弟|姐姐|妹妹|朋友|同事)/.test(qStr)) subjectRole = 'sibling';
    if (subjectRole) autoDetectedProxy = true;
  }
  subjectRole = subjectRole || 'self';
  const illnessDuration = categoryId === 'health'
    ? ((extraOptions.illnessDuration === 'acute' || extraOptions.illnessDuration === 'chronic')
      ? extraOptions.illnessDuration
      : (/(近病|新病|突发|刚得|感冒|发烧|急性)/.test(qStr) ? 'acute' : (/(久病|慢性|多年|长年|顽疾|重病|晚期|旧疾)/.test(qStr) ? 'chronic' : null)))
    : null;
  const rawCustomYongshen = String(extraOptions.customPrimaryYongshen || '').trim();
  const customPrimaryYongshen = ['世爻', '应爻', '父母', '兄弟', '官鬼', '妻财', '子孙'].includes(rawCustomYongshen) ? rawCustomYongshen : null;
  const rawCustomName = String(extraOptions.customCategoryName || '').trim().slice(0, 24);
  const proxyLq = customPrimaryYongshen ? null : proxyMap[subjectRole];
  const useYing = Boolean(!proxyLq && (customPrimaryYongshen === '应爻' || (!customPrimaryYongshen && (subjectRole === 'other' || cat?.primaryYongshen === '应爻'))));
  const useShi = Boolean(!proxyLq && !useYing && (customPrimaryYongshen === '世爻' || (!customPrimaryYongshen && (!cat || cat.primaryYongshen === '世爻'))));
  const primaryLiuqin = useYing ? yingLine.liuqin : (useShi ? shiLine.liuqin : (customPrimaryYongshen || proxyLq || cat.primaryYongshen));
  let ysLines = useYing ? [yingLine] : (useShi ? [shiLine] : lines.filter((l) => l.liuqin === primaryLiuqin));
  if (!useYing && !useShi && ysLines.length > 1) {
    const rankLine = (l) => (
      (l.isMoving ? 14 * lw.movingLineWeight : 0)
      + (l.isAndong ? 14 * lw.andongBonus : 0)
      + (l.isLinYue ? 8 * lw.monthWeight : 0)
      + (l.isLinRi ? 8 * lw.dayWeight : 0)
      + (l.isShi ? 4 * lw.shiYingWeight : 0)
      + (l.isStrong ? 2 * ((lw.monthWeight + lw.dayWeight) / 2) : 0)
      - (l.isYuepo ? 3 * lw.yuepoPenalty : 0)
      - (l.isRipo ? 3 * lw.dayWeight : 0)
      - (l.isXunkong && lw.xunkongPenalty > 1.0 ? (l.xunkongType === '真空' ? 2.5 : 1.0) * (lw.xunkongPenalty - 1.0) : 0)
    );
    ysLines = [...ysLines].sort((a, b) => rankLine(b) - rankLine(a));
  }
  let fromFushen = false;
  if (!ysLines.length) {
    const host = lines.find((l) => l.fushen && l.fushen.liuqin === primaryLiuqin);
    if (host) {
      fromFushen = true;
      ysLines = [host];
    }
  }
  const pLine = ysLines[0] || shiLine;
  const pEl = fromFushen ? pLine.fushen.element : pLine.element;
  const yuanLq = wx.matrix[benHex.palaceElement][wx.generatedBy[pEl]].liuqin;
  const jiLq = wx.matrix[benHex.palaceElement][wx.controlledBy[pEl]].liuqin;
  const chouLq = wx.matrix[benHex.palaceElement][wx.generatedBy[wx.controlledBy[pEl]]].liuqin;

  const evidenceChain = [];
  const favorableFactors = [];
  const riskFactors = [];
  const yingqiCandidates = [];
  let score = 0;

  const rootScale = (lw.monthWeight + lw.dayWeight) / 2;
  const moveScale = lw.movingLineWeight / 1.2;
  if (fromFushen) {
    evidenceChain.push({ title: `用神${primaryLiuqin}伏藏于第${pLine.position}爻下`, detail: `伏神${pLine.fushen.liuqin}${pLine.fushen.ganzhi}${pLine.fushen.element}，${pLine.fushen.relationToFei}。`, source: '《卜筮正宗·飞伏神章》', highlightLines: [pLine.position] });
    if (pLine.fushen.usable) score += 1;
    else { score -= 2; riskFactors.push(`用神${primaryLiuqin}${pLine.fushen.branch}伏藏未透，待冲飞提伏`); }
    yingqiCandidates.push({ branch: chongMap[pLine.branch], timingRule: '冲飞提伏', explanation: `逢${chongMap[pLine.branch]}冲开飞神提伏`, source: '《增删卜易·飞伏神章》' });
  } else {
    const goodRoot = pLine.isStrong && !pLine.isYuepo && !pLine.isRipo && pLine.xunkongType !== '真空';
    score += (goodRoot ? 2 : -1) * rootScale;
    if (goodRoot) favorableFactors.push(`主用神第${pLine.position}爻${pLine.liuqin}${pLine.ganzhi}${pLine.element}得时有气（${calendar.monthBranch}月${pLine.monthStrength}）`);
    else riskFactors.push(`主用神第${pLine.position}爻${pLine.liuqin}${pLine.ganzhi}${pLine.element}根基偏弱或受损（${calendar.monthBranch}月${pLine.monthStrength}）`);
    evidenceChain.push({ title: `主用神定位：第${pLine.position}爻 ${pLine.liuqin}${pLine.ganzhi}${pLine.element}${pLine.isShi ? '（持世）' : ''}`, detail: `${calendar.monthBranch}月${pLine.monthStrength}（${pLine.monthRelation}），${calendar.dayGanZhi}日${pLine.dayRelation}，日建十二长生临「${pLine.dayChangsheng}」${pLine.isXunkong ? `，值旬空（${pLine.xunkongType}）` : ''}${pLine.isYuepo ? '，临月破' : ''}。`, source: '《增删卜易·用神章》', highlightLines: [pLine.position] });
    if (pLine.isXunkong) {
      if (pLine.xunkongType === '真空') score -= 2 * lw.xunkongPenalty;
      else if (illnessDuration === 'acute') { score += 0.5; favorableFactors.push(`近病用神${pLine.branch}假空，待出空/冲空见好`); }
      if (illnessDuration !== 'acute' || pLine.xunkongType === '真空') riskFactors.push(`用神${pLine.branch}值${pLine.xunkongType}，待出空填实`);
      yingqiCandidates.push({ branch: pLine.branch, timingRule: '出空填实', explanation: `逢${pLine.branch}出空填实`, source: '《增删卜易·旬空章》' });
    }
    if (pLine.isYuepo) {
      if (pLine.isRihe) {
        score -= 1.2 * lw.yuepoPenalty;
        riskFactors.push(`用神${pLine.branch}月破逢日合（破而逢合有救）`);
      } else {
        score -= (illnessDuration === 'chronic' ? 2.6 : 2) * lw.yuepoPenalty;
        riskFactors.push(`用神${pLine.branch}遭月建${calendar.monthBranch}冲破`);
      }
      yingqiCandidates.push({ branch: pLine.branch, timingRule: '实破出月', explanation: `逢${pLine.branch}或出${calendar.monthBranch}月填实月破`, source: '《增删卜易·月破章》' });
    }
    if (pLine.dayChangsheng === '墓') {
      evidenceChain.push({ title: `用神入日墓：第${pLine.position}爻${pLine.branch}墓于${calendar.dayBranch}日`, detail: `用神临日墓，待${chongMap[calendar.dayBranch]}冲墓而出。`, source: '《增删卜易·生旺墓绝章》', highlightLines: [pLine.position] });
      yingqiCandidates.push({ branch: chongMap[calendar.dayBranch], timingRule: '冲开日墓', explanation: `逢${chongMap[calendar.dayBranch]}冲开日墓`, source: '《增删卜易·生旺墓绝章》' });
    }
    if (pLine.isMoving && pLine.relations) {
      if (pLine.isRihe || pLine.isYuehe) {
        evidenceChain.push({ title: `用神动而逢${pLine.isRihe ? '日合' : '月合'}`, detail: `动爻逢合暂绊，待${chongMap[pLine.branch]}冲开合绊。`, source: '《增删卜易·六合章》', highlightLines: [pLine.position] });
        yingqiCandidates.push({ branch: chongMap[pLine.branch], timingRule: '冲开合绊', explanation: `逢${chongMap[pLine.branch]}冲开合绊`, source: '《增删卜易·六合章》' });
      }
      if (pLine.relations.huitousheng || pLine.relations.huajin) {
        score += 2;
        favorableFactors.push(`用神发动化${pLine.changed.ganzhi}（${pLine.relations.huitousheng ? '回头生' : '化进神'}），后劲向好`);
      }
      if (pLine.relations.huitouke || pLine.relations.huatui) {
        score -= 2.5;
        riskFactors.push(`用神发动化${pLine.changed.ganzhi}（${pLine.relations.huitouke ? '回头克' : '化退神'}），须防阻滞反噬`);
      }
    }
    if (!yingqiCandidates.length) {
      yingqiCandidates.push({ branch: pLine.branch, timingRule: pLine.isMoving ? '动逢值日' : '静逢值日', explanation: `逢${pLine.branch}当值之期`, source: '《增删卜易·应期总纲》' });
      yingqiCandidates.push({ branch: pLine.isMoving ? heMap[pLine.branch] : chongMap[pLine.branch], timingRule: pLine.isMoving ? '动待合住' : '静待冲起', explanation: `逢${pLine.isMoving ? heMap[pLine.branch] : chongMap[pLine.branch]}触发应期`, source: '《增删卜易·应期总纲》' });
    }
  }

  if (!useShi && !fromFushen && pLine.position !== shiLine.position) {
    if (!useYing) {
      const y2s = elAct(pEl, shiLine.element);
      const yh = heMap[pLine.branch] === shiLine.branch;
      const yc = chongMap[pLine.branch] === shiLine.branch;
      if (y2s === '生' || yh) {
        score += 1.2 * lw.shiYingWeight;
        favorableFactors.push(`用神${primaryLiuqin}${pLine.branch}${y2s === '生' ? '生世' : ''}${yh ? '合世' : ''}，事来就我`);
      } else if (y2s === '克' || yc) {
        if (categoryId === 'missing') {
          score += 1.0 * lw.shiYingWeight;
          favorableFactors.push('用神克冲世爻，《行人章》主必归');
        } else {
          score -= 1.0 * lw.shiYingWeight;
          riskFactors.push(`用神${primaryLiuqin}${pLine.branch}克冲世爻，恐难为我用`);
        }
      }
    }
    if (shiLine.isYuepo || shiLine.isRipo || shiLine.xunkongType === '真空' || (!shiLine.isStrong && shiLine.isXunkong)) {
      score -= 1.0 * lw.shiYingWeight;
      riskFactors.push(`世爻第${shiLine.position}爻${shiLine.branch}衰空破，恐难承受主用神`);
    }
  }

  const effActiveYuan = activeLines.filter((l) => (l.position !== pLine.position || fromFushen)
    && elAct(l.element, pEl) === '生' && !l.isYuepo && !(l.isMoving && (l.relations.huahe || l.relations.huitouke || l.relations.huatui || l.relations.huapo)));

  for (const act of activeLines) {
    if (act.position === pLine.position && !fromFushen) continue;
    const rel = elAct(act.element, pEl);
    if (rel === '生') {
      score += 1.5 * moveScale;
      favorableFactors.push(`原神第${act.position}爻${act.liuqin}${act.ganzhi}发动生扶用神`);
      evidenceChain.push({ title: `原神相生：第${act.position}爻${act.liuqin}${act.ganzhi}`, detail: `${act.liuqin}${act.branch}${act.element}发动生助主用神${pEl}。`, source: '《增删卜易·元神忌神衰旺章》', highlightLines: [act.position, pLine.position] });
    } else if (rel === '克') {
      const bridgeY = effActiveYuan.find((y) => wx.generates[act.element] === y.element);
      const isRet = act.isMoving && (act.relations.huatui || act.relations.huitouke);
      const isBound = act.isMoving && act.relations.huahe;
      const isWeak = act.isYuepo || act.isRipo || (act.isMoving && (act.relations.huakong || act.relations.huapo || act.relations.huamu));
      if (bridgeY && !isRet && !act.isYuepo) {
        score += 1.5 * moveScale;
        favorableFactors.push(`忌神第${act.position}爻贪生忘克，生原神第${bridgeY.position}爻通关转生用神`);
        evidenceChain.push({ title: `贪生忘克（通关）：第${act.position}爻生第${bridgeY.position}爻转生用神`, detail: '形成连续相生通关格局。', source: '《增删卜易·用神元神忌神仇神章》', highlightLines: [act.position, bridgeY.position, pLine.position] });
      } else if (isRet) {
        score += 0.8 * moveScale;
        favorableFactors.push(`忌神第${act.position}爻${act.relations.huatui ? '化退神' : '化回头克'}，自顾不暇`);
      } else if (isBound) {
        score -= 0.5 * moveScale;
        riskFactors.push(`忌神第${act.position}爻动化合绊（贪合忘克），待冲开防复克`);
      } else if (isWeak) {
        score -= 0.8 * moveScale;
        riskFactors.push(`忌神第${act.position}爻空破墓，克害大减`);
      } else {
        score -= 1.8 * moveScale;
        riskFactors.push(`忌神第${act.position}爻${act.liuqin}${act.ganzhi}发动克伤用神`);
        evidenceChain.push({ title: `忌神克用：第${act.position}爻${act.liuqin}${act.ganzhi}`, detail: `${act.liuqin}${act.branch}${act.element}发动克制主用神${pEl}。`, source: '《增删卜易·用神元神忌神仇神章》', highlightLines: [act.position, pLine.position] });
      }
    }
  }
  for (const sh of sanhe) {
    const shAct = elAct(sh.element, pEl);
    evidenceChain.push({
      title: `三合局象${sh.complete === false ? '（虚一待用）' : ''}：${sh.branches.join('')}合${sh.element}局（${sh.liuqin}局）`,
      detail: sh.note,
      source: '《增删卜易·六合章》',
      highlightLines: sh.positions
    });
    if (sh.complete === false && sh.missingBranch) {
      yingqiCandidates.push({ branch: sh.missingBranch, timingRule: '三合虚一待用', explanation: `逢${sh.missingBranch}（补足${sh.branches.join('')}三合${sh.element}局所缺之支）`, source: '《增删卜易·六合章》' });
    } else if (shAct === '生' || shAct === '扶') {
      score += 1.5;
      favorableFactors.push(`${sh.note}，助旺用神`);
    } else if (shAct === '克') {
      score -= 1.5;
      riskFactors.push(`${sh.note}，合力克伤用神`);
    }
  }

  const isGuaFanyin = Boolean(bianStatic) && lines.every((l, i) => chongMap[l.branch] === bianStatic[i].branch);
  const isGuaFuyin = Boolean(bianStatic) && lines.every((l, i) => l.branch === bianStatic[i].branch);
  if (categoryId === 'health' && benHex.isLiuchong && illnessDuration === 'acute') {
    score += 1.0;
    favorableFactors.push('近病逢六冲卦，主急散速愈');
  } else if (categoryId === 'health' && benHex.isLiuchong && illnessDuration === 'chronic') {
    score -= 1.2;
    riskFactors.push('久病逢六冲卦，防正气难聚');
  }
  if (isGuaFanyin) { score -= 1.0; riskFactors.push('全卦反吟：事体反复进退难定'); }
  if (isGuaFuyin) { score -= 1.0; riskFactors.push('全卦伏吟：忧郁停滞、久拖难展'); }

  const yingToShi = elAct(yingLine.element, shiLine.element);
  const shiYingHe = heMap[shiLine.branch] === yingLine.branch;
  const shiYingChong = chongMap[shiLine.branch] === yingLine.branch;
  if (shiYingHe || yingToShi === '生') score += 1 * lw.shiYingWeight;
  if (shiYingChong || yingToShi === '克') score -= 1 * lw.shiYingWeight;
  if (useYing) {
    if (shiYingHe || yingToShi === '生') {
      favorableFactors.push(`主用神应爻${yingLine.branch}${yingToShi === '生' ? '生世' : ''}${shiYingHe ? '合世' : ''}，对方就我、主客相投`);
    } else if (shiYingChong || yingToShi === '克') {
      riskFactors.push(`主用神应爻${yingLine.branch}${yingToShi === '克' ? '克' : '冲'}世爻，对方抵牾或难以合拍`);
    }
  }
  const shiYingText = `世爻第${shiLine.position}爻（${shiLine.liuqin}${shiLine.ganzhi}${shiLine.element}）与应爻第${yingLine.position}爻（${yingLine.liuqin}${yingLine.ganzhi}${yingLine.element}）：应${yingToShi}世${shiYingHe ? '且世应六合' : ''}${shiYingChong ? '且世应六冲' : ''}`;
  evidenceChain.push({ title: '世应主客关系', detail: `${shiYingText}。`, source: '《黄金策·总断千金赋》', highlightLines: [shiLine.position, yingLine.position] });

  const resolvedCategory = cat
    ? { id: cat.id, name: cat.name }
    : (categoryId === 'custom'
      ? { id: 'custom', name: rawCustomName ? `自定义：${rawCustomName}` : '其他/自定义', ...(rawCustomName ? { customName: rawCustomName } : {}) }
      : { id: 'general', name: '综合占问' });
  const trend = score >= 3 ? '顺势偏吉·有力可成' : score >= 1 ? '偏吉有辅·待时推进' : score <= -3 ? '克阻偏重·宜守慎防' : score <= -1 ? '阻滞较多·先化解症结' : '吉凶交织·成败系于关键节点';
  const primaryRoleLabel = useYing ? `应爻(${primaryLiuqin})` : (useShi ? `世爻(${primaryLiuqin})` : primaryLiuqin);
  const summary = `【${resolvedCategory.name}】本卦《${benHex.fullName}》${bianHex ? `之《${bianHex.fullName}》` : '（六静卦）'}，属${benHex.palace}宫（${benHex.palaceElement}·${benHex.palaceRank}），主用神取「${primaryRoleLabel}」。${favorableFactors[0] ? `有利处：${favorableFactors[0]}。` : ''}${riskFactors[0] ? `症结在：${riskFactors[0]}。` : ''}`;
  const appliedGuidelines = (strategyConfig?.aiReadingStyle?.customGuidelines || []).filter((g) => g && g.rule && (!g.scope || g.scope === 'all' || g.scope === 'liuyao'));

  let chongHeTransition = null;
  if (bianHex) {
    if (benHex.isLiuchong && bianHex.isLiuchong) chongHeTransition = '六冲变六冲';
    else if (benHex.isLiuchong && bianHex.isLiuhe) chongHeTransition = '六冲变六合';
    else if (benHex.isLiuhe && bianHex.isLiuchong) chongHeTransition = '六合变六冲';
    else if (benHex.isLiuhe && bianHex.isLiuhe) chongHeTransition = '六合变六合';
  }

  return {
    palace: benHex.palace,
    palaceElement: benHex.palaceElement,
    palaceRank: benHex.palaceRank,
    shiLine: benHex.shiLine,
    yingLine: benHex.yingLine,
    changshengRule: '水土共长生于申（《增删卜易》六爻正统）',
    missingLiuqin,
    lines,
    patterns: {
      isLiuchong: benHex.isLiuchong,
      isLiuhe: benHex.isLiuhe,
      chongHeTransition,
      isGuaFanyin: Boolean(bianStatic) && lines.every((l, i) => chongMap[l.branch] === bianStatic[i].branch),
      isGuaFuyin: Boolean(bianStatic) && lines.every((l, i) => l.branch === bianStatic[i].branch),
      movingCount: movingPositions.length,
      movingPositions,
      isDuFa: movingPositions.length === 1,
      duFaPosition: movingPositions.length === 1 ? movingPositions[0] : null,
      isDuJing: movingPositions.length === 5,
      duJingPosition: movingPositions.length === 5 ? lines.find((l) => !l.isMoving).position : null
    },
    sanhe,
    shensha,
    diagnosis: {
      category: resolvedCategory,
      yongshen: {
        primaryRole: primaryLiuqin,
        fromFushen,
        primaryPosition: pLine.position,
        candidatePositions: ysLines.map((l) => l.position),
        subjectRole,
        autoDetectedProxy,
        illnessDuration,
        customPrimaryYongshen,
        yuanshen: { liuqin: yuanLq, positions: lines.filter((l) => l.liuqin === yuanLq).map((l) => l.position) },
        jishen: { liuqin: jiLq, positions: lines.filter((l) => l.liuqin === jiLq).map((l) => l.position) },
        choushen: { liuqin: chouLq, positions: lines.filter((l) => l.liuqin === chouLq).map((l) => l.position) },
        shiYingText
      },
      trend,
      summary,
      evidenceChain,
      favorableFactors,
      riskFactors,
      yingqiCandidates,
      appliedGuidelines,
      classicalCitations: cat ? cat.classicalMaxims.slice(0, 3) : [{ text: '吉凶神煞之多端，何如生克制化之一理。', source: '《增删卜易·序》' }],
      decisionBoundary: '【文化研习与理性边界】本断卦严格按《增删卜易》《卜筮正宗》逻辑推导，仅供传统易学研习与多视角思考，重大现实决策请结合客观事实独立判断。'
    }
  };
}

/**
 * 浏览器端梅花易数独立排盘与体用生克分析引擎（含「乾坤无互，互其变卦」）。
 * @param {number[]} lineValues - 6 爻数值数组。
 * @param {object} calendar - 历法对象。
 * @param {object} options - 外应与策略选项。
 * @param {object} data - 易学数据包。
 * @returns {object} 梅花易数完整排盘结果。
 */
function analyzeMeihuaOffline(lineValues, calendar, options, data) {
  const wx = data.ganzhi.wuxing;
  const judge = (ti, other) => {
    if (wx.generates[other] === ti) return { relation: '用生体', level: '大吉', tone: 'good', meaning: '进益之喜、得人相助、事半功倍' };
    if (other === ti) return { relation: '体用比和', level: '次吉', tone: 'good', meaning: '百事顺遂、契合平稳、志同道合' };
    if (wx.controls[ti] === other) return { relation: '体克用', level: '小吉（可成）', tone: 'neutral', meaning: '诸事可成，但须主动投入精力、节奏略缓' };
    if (wx.generates[ti] === other) return { relation: '体生用', level: '小凶（耗泄）', tone: 'warn', meaning: '耗失泄气之患、劳心破费、付出多回报迟' };
    return { relation: '用克体', level: '大凶', tone: 'danger', meaning: '诸事受阻、外部压制或灾患相侵、宜避不宜强进' };
  };

  const benBin = lineValues.map((v) => LINE_META[v].bit).join('');
  const bianBin = lineValues.map((v) => LINE_META[v].changedBit).join('');
  const movingPositions = [];
  for (let i = 0; i < 6; i += 1) if (LINE_META[lineValues[i]].isMoving) movingPositions.push(i + 1);
  const primaryMoving = movingPositions[0] ?? null;
  const benHex = data.hexByBinary.get(benBin);
  const bianHex = movingPositions.length ? data.hexByBinary.get(bianBin) : null;

  const tiPosition = primaryMoving === null ? 'lower' : (primaryMoving <= 3 ? 'upper' : 'lower');
  const yongPosition = tiPosition === 'upper' ? 'lower' : 'upper';
  const benLow = data.trigramByBinary.get(benBin.slice(0, 3));
  const benUp = data.trigramByBinary.get(benBin.slice(3, 6));
  const tiTri = tiPosition === 'upper' ? benUp : benLow;
  const benYong = yongPosition === 'upper' ? benUp : benLow;
  const bianLow = bianHex ? data.trigramByBinary.get(bianBin.slice(0, 3)) : benLow;
  const bianUp = bianHex ? data.trigramByBinary.get(bianBin.slice(3, 6)) : benUp;
  const bianYong = yongPosition === 'upper' ? bianUp : bianLow;

  const huFromChanged = (benBin === '111111' || benBin === '000000') && Boolean(bianHex);
  const huSrc = huFromChanged ? bianBin : benBin;
  const huLow = data.trigramByBinary.get(huSrc.slice(1, 4));
  const huUp = data.trigramByBinary.get(huSrc.slice(2, 5));
  const huHex = data.hexByBinary.get(`${huLow.binary}${huUp.binary}`);
  const huNote = huFromChanged
    ? `依《梅花易数》“乾坤无互，互其变卦”古法，改取变卦《${bianHex.fullName}》之二三四五爻得互卦《${huHex.fullName}》。`
    : `取本卦二三四爻为下互（${huLow.name}）、三四五爻为上互（${huUp.name}），得互卦《${huHex.fullName}》。`;

  const benRel = judge(tiTri.element, benYong.element);
  const huLowRel = judge(tiTri.element, huLow.element);
  const huUpRel = judge(tiTri.element, huUp.element);
  const bianRel = judge(tiTri.element, bianYong.element);

  const seasonalByEl = {};
  for (const s of ['旺', '相', '休', '囚', '死']) seasonalByEl[calendar.seasonalStrength[s]] = s;
  const tiStrength = seasonalByEl[tiTri.element];
  const bianYongStrength = seasonalByEl[bianYong.element];
  const tiIsProsperous = tiStrength === '旺' || tiStrength === '相';
  const bianYongIsProsperous = bianYongStrength === '旺' || bianYongStrength === '相';
  let tiPartyCount = 0;
  let yongPartyCount = 0;
  let controlCount = 0;
  for (const r of [benRel, huLowRel, huUpRel, bianRel]) {
    if (r.relation === '用生体' || r.relation === '体用比和') tiPartyCount += 1;
    else if (r.relation === '用克体' || r.relation === '体生用') yongPartyCount += 1;
    else controlCount += 1;
  }
  const partyVerdict = tiPartyCount > yongPartyCount ? '体党占优' : (yongPartyCount > tiPartyCount ? '用党偏重' : '体用均衡');
  const partyBalance = {
    tiPartyCount,
    yongPartyCount,
    controlCount,
    verdict: partyVerdict,
    note: `本用/下互/上互/变用四象中：助体（生比）${tiPartyCount} 象，耗克体（泄克）${yongPartyCount} 象，体克用 ${controlCount} 象 → ${partyVerdict}。`
  };
  const seasonalNote = `当前${calendar.monthBranch}月（${calendar.seasonalStrength.season}令），体卦${tiTri.name}（${tiTri.element}）处「${tiStrength}」，本用${benYong.name}处「${seasonalByEl[benYong.element]}」，变用${bianYong.name}处「${bianYongStrength}」。`;

  const baseSum = benUp.xiantianNumber + benLow.xiantianNumber;
  const fullSum = baseSum + huUp.xiantianNumber + huLow.xiantianNumber + bianUp.xiantianNumber + bianLow.xiantianNumber;
  const outcomeGood = bianRel.relation === '用生体' || bianRel.relation === '体用比和' || bianRel.relation === '体克用';
  const yqEl = outcomeGood && bianRel.relation === '体克用' ? tiTri.element : bianYong.element;
  const externalOmen = String(options.externalOmen || '').trim();
  const mw = { ...DEFAULT_STRATEGY_CONFIG.meihuaWeights, ...(options.strategyConfig?.meihuaWeights || {}) };
  const directness = options.strategyConfig?.aiReadingStyle?.directness || 'balanced';
  const relValence = { 用生体: 2, 体用比和: 1.5, 体克用: 0.6, 体生用: -1.1, 用克体: -2 };
  const processAvg = ((relValence[huLowRel.relation] ?? 0) + (relValence[huUpRel.relation] ?? 0)) / 2;
  const seasonalDelta = (tiIsProsperous ? 0.8 : ((tiStrength === '死' || tiStrength === '囚') ? -0.8 : 0)) * mw.seasonalQiWeight;
  const bianModifier = bianRel.relation === '用克体' && !bianYongIsProsperous
    ? 0.45 * mw.seasonalQiWeight
    : (bianRel.relation === '用克体' && !tiIsProsperous && bianYongIsProsperous ? -0.45 * mw.seasonalQiWeight : 0);
  const partyDelta = (tiPartyCount - yongPartyCount) * 0.35;
  const stageBalance = (relValence[benRel.relation] ?? 0) * 0.8
    + processAvg * mw.processWeight
    + (relValence[bianRel.relation] ?? 0) * mw.outcomeWeight
    + seasonalDelta
    + bianModifier
    + partyDelta;

  let trend;
  if (bianRel.relation === '用生体' || bianRel.relation === '体用比和') {
    if (processAvg < -1.0 && mw.processWeight >= 1.4) {
      trend = '中段多阻·终局仍得相助';
    } else if (benRel.relation === '用克体' || benRel.relation === '体生用') {
      trend = '先难后易·终局得助';
    } else {
      trend = '顺遂偏吉·归宿圆满';
    }
  } else if (bianRel.relation === '体克用') {
    if (processAvg < -1.0 && mw.processWeight >= 1.4) {
      trend = '中段波折·主动克阻方成';
    } else if (directness === 'cautious' && stageBalance < 0.5) {
      trend = '费力可成·须慎防中段耗阻';
    } else {
      trend = tiIsProsperous ? '主动可成·劳有所获' : '费力可成·须蓄势而为';
    }
  } else if (bianRel.relation === '体生用') {
    trend = benRel.relation === '用生体' || benRel.relation === '体用比和'
      ? '先顺后耗·慎防虎头蛇尾'
      : '耗泄偏多·宜控成本止损';
  } else if (tiIsProsperous && mw.seasonalQiWeight >= 1.5 && stageBalance > -1.0) {
    trend = '体旺抗克·尚可周旋化解';
  } else {
    trend = tiIsProsperous ? '结局遇阻·体旺尚可周旋' : '外压克体·宜避锋守成';
  }
  const appliedGuidelines = (options.strategyConfig?.aiReadingStyle?.customGuidelines || []).filter((g) => g && g.rule && (!g.scope || g.scope === 'all' || g.scope === 'meihua'));

  return {
    movingLine: primaryMoving,
    movingPositions,
    tiPosition,
    yongPosition,
    tiTrigram: { ...tiTri, role: '体卦（主体）' },
    benYongTrigram: { ...benYong, role: '本用（起始）' },
    huLowerTrigram: { ...huLow, role: '下互（过程前段）' },
    huUpperTrigram: { ...huUp, role: '上互（过程后段）' },
    bianYongTrigram: { ...bianYong, role: '变用（最终结局）' },
    huFromChanged,
    huNote,
    stages: {
      start: { label: '本卦（起始当下）', hexagram: benHex.fullName, targetTrigram: benYong.name, targetElement: benYong.element, ...benRel },
      processLower: { label: '下互（演变前段）', hexagram: huHex.fullName, targetTrigram: huLow.name, targetElement: huLow.element, ...huLowRel },
      processUpper: { label: '上互（演变后段）', hexagram: huHex.fullName, targetTrigram: huUp.name, targetElement: huUp.element, ...huUpRel },
      outcome: { label: '变卦（最终结局）', hexagram: bianHex ? bianHex.fullName : benHex.fullName, targetTrigram: bianYong.name, targetElement: bianYong.element, ...bianRel }
    },
    seasonalQi: { monthBranch: calendar.monthBranch, season: calendar.seasonalStrength.season, tiStrength, benYongStrength: seasonalByEl[benYong.element], bianYongStrength, tiIsProsperous, bianYongIsProsperous, note: seasonalNote },
    partyBalance,
    yingqi: {
      elementTiming: outcomeGood ? `吉应优先留意「${yqEl}」当旺之期（${ELEMENT_MONTHS[yqEl]}）` : `压力显象多在「${yqEl}」当旺之期（${ELEMENT_MONTHS[yqEl]}），待生体之「${wx.generatedBy[tiTri.element]}」旺期化解`,
      baseXiantianSum: baseSum,
      fullXiantianSum: fullSum,
      paceAdjustments: {
        fast: { label: '行/动急（数减半）', value: Math.max(1, Math.round((baseSum / 2) * 10) / 10), note: '事态紧迫或行进间占问，折半计期' },
        normal: { label: '坐/常态（按本数）', value: baseSum, note: '常态占问，按上下先天数之和计期' },
        slow: { label: '卧/静滞（数加倍）', value: baseSum * 2, note: '静滞缓事，加倍计期' }
      },
      unitNote: '急事论时日，缓事论年月。'
    },
    externalOmen: externalOmen || null,
    externalOmenNote: externalOmen ? `实录外应：「${externalOmen}」，结合十应法互参印证。` : '未录入现场外应，纯依本/互/变卦象与四季卦气研判。',
    diagnosis: {
      trend,
      summary: `本卦《${benHex.fullName}》${bianHex ? `变《${bianHex.fullName}》` : '（静卦）'}，以${tiTri.name}（${tiTri.element}）为体、${benYong.name}（${benYong.element}）为用。起始「${benRel.relation}」，中段互卦《${huHex.fullName}》见「${huLowRel.relation}/${huUpRel.relation}」，终局「${bianRel.relation}（${bianRel.level}）」。${seasonalNote}`,
      evidenceChain: [
        { title: `体用确立：${tiPosition === 'upper' ? '上体下用' : '下体上用'}`, detail: `体卦「${tiTri.name}·${tiTri.element}」，本用「${benYong.name}·${benYong.element}」。`, source: '《梅花易数·体用总诀》', highlightLines: primaryMoving ? [primaryMoving] : [1, 2, 3, 4, 5, 6] },
        { title: `本卦（起始）：${benRel.relation} · ${benRel.level}`, detail: benRel.meaning, source: '《梅花易数·体用生克篇》', highlightLines: yongPosition === 'lower' ? [1, 2, 3] : [4, 5, 6] },
        { title: `互卦（中段）：《${huHex.fullName}》`, detail: `${huNote} 下互「${huLowRel.relation}」，上互「${huUpRel.relation}」。`, source: '《梅花易数·互卦起例》', highlightLines: [2, 3, 4, 5] },
        { title: `变卦（终局）：${bianRel.relation} · ${bianRel.level}`, detail: bianRel.meaning, source: '《梅花易数·体用总诀》', highlightLines: primaryMoving ? [primaryMoving] : [1, 2, 3, 4, 5, 6] },
        { title: `体党/用党众寡校验：${partyBalance.verdict}`, detail: `${partyBalance.note} ${seasonalNote}`, source: '《梅花易数·体用生克篇》', highlightLines: [1, 2, 3, 4, 5, 6] }
      ],
      appliedGuidelines,
      classicalCitations: [
        { text: '体用之诀，以静卦为体，动卦为用；用生体、比和则吉，体生用、用克体则凶。', source: '《梅花易数·体用总诀》' },
        { text: '乾坤无互，互其变卦。', source: '《梅花易数·互卦起例》' }
      ],
      decisionBoundary: '【文化研习与理性边界】梅花易数重在以象数启发视角与把握进退节奏，不构成宿命定论或医疗、法律、投资建议。'
    }
  };
}

/**
 * 浏览器端周易古筮（朱熹《易学启蒙》0~6 爻变占七法）分析引擎。
 * @param {number[]} lineValues - 6 爻数值数组。
 * @param {object} strategyConfig - 当前策略配置。
 * @param {object} data - 易学数据包。
 * @returns {object} 周易古筮分析结果。
 */
function analyzeZhouyiOffline(lineValues, strategyConfig, data) {
  const benBin = lineValues.map((v) => LINE_META[v].bit).join('');
  const bianBin = lineValues.map((v) => LINE_META[v].changedBit).join('');
  const moving = [];
  const statics = [];
  for (let i = 0; i < 6; i += 1) {
    if (LINE_META[lineValues[i]].isMoving) moving.push(i + 1);
    else statics.push(i + 1);
  }
  const benHex = data.hexByBinary.get(benBin);
  const bianHex = moving.length ? data.hexByBinary.get(bianBin) : null;
  const makeGuaci = (h, role) => ({ role, sourceType: 'guaci', hexagramNumber: h.number, hexagramName: h.fullName, unicode: h.unicode, position: null, label: `${h.fullName}·卦辞`, text: h.guaci, tuanzhuan: h.tuanzhuan, daxiang: h.daxiang, plain: h.guaciPlain });
  const makeYaoci = (h, pos, role) => {
    const ln = h.lines[pos - 1];
    return { role, sourceType: 'yaoci', hexagramNumber: h.number, hexagramName: h.fullName, unicode: h.unicode, position: pos, label: `${h.fullName}·${ln.label}`, text: ln.yaoci, xiaoxiang: ln.xiaoxiang, plain: `${h.fullName}第${pos}爻（${ln.label}）：「${ln.yaoci}」 ${ln.xiaoxiang}` };
  };

  let ruleName = '';
  let ruleQuote = '';
  let ruleExplanation = '';
  let isFirstTen = null;
  const primaryTexts = [];
  const secondaryTexts = [];
  const mc = moving.length;

  if (mc === 0) {
    ruleName = '六爻皆不变（占本卦卦辞）';
    ruleQuote = '凡卦六爻皆不变，则占本卦彖辞，而以内卦为贞，外卦为悔。';
    ruleExplanation = `本卦《${benHex.fullName}》六爻安静，直以本卦卦辞为主断。`;
    primaryTexts.push(makeGuaci(benHex, '主占·本卦卦辞'));
  } else if (mc === 1) {
    ruleName = `一爻变（占本卦第${moving[0]}爻爻辞）`;
    ruleQuote = '一爻变，则以本卦变爻辞占。';
    ruleExplanation = `唯第${moving[0]}爻发动，专以此变爻辞与小象为主断。`;
    primaryTexts.push(makeYaoci(benHex, moving[0], '主占·本卦变爻'));
    secondaryTexts.push(makeGuaci(benHex, '辅参·本卦卦辞'), makeGuaci(bianHex, '辅参·之卦大势'));
  } else if (mc === 2) {
    ruleName = `二爻变（占本卦二变爻，以上爻第${moving[1]}爻为主）`;
    ruleQuote = '二爻变，则以本卦二变爻辞占，仍以上爻为主。';
    ruleExplanation = `第${moving[0]}、${moving[1]}两爻并动，以上爻第${moving[1]}爻为主占。`;
    primaryTexts.push(makeYaoci(benHex, moving[1], '主占·上位变爻'));
    secondaryTexts.push(makeYaoci(benHex, moving[0], '辅占·下位变爻'));
  } else if (mc === 3) {
    isFirstTen = !moving.includes(1);
    ruleName = isFirstTen ? '三爻变·前十卦（初爻不变，主贞·本卦为主）' : '三爻变·后十卦（初爻变动，主悔·之卦为主）';
    ruleQuote = '三爻变，则占本卦及之卦之彖辞，而以本卦为贞，之卦为悔；前十卦主贞，后十卦主悔。';
    ruleExplanation = isFirstTen ? `初爻未动属前十卦，以本卦《${benHex.fullName}》为主。` : `初爻已动属后十卦，以之卦《${bianHex.fullName}》为主。`;
    primaryTexts.push(makeGuaci(isFirstTen ? benHex : bianHex, isFirstTen ? '主占·本卦（贞）' : '主占·之卦（悔）'));
    secondaryTexts.push(makeGuaci(isFirstTen ? bianHex : benHex, isFirstTen ? '辅占·之卦（悔）' : '辅占·本卦（贞）'));
  } else if (mc === 4) {
    ruleName = `四爻变（占之卦二不变爻，以下爻第${statics[0]}爻为主）`;
    ruleQuote = '四爻变，则以之卦二不变爻占，仍以下爻为主。';
    ruleExplanation = `改看之卦《${bianHex.fullName}》二不变爻，以下爻第${statics[0]}爻为主。`;
    primaryTexts.push(makeYaoci(bianHex, statics[0], '主占·之卦下位不变爻'));
    secondaryTexts.push(makeYaoci(bianHex, statics[1], '辅占·之卦上位不变爻'));
  } else if (mc === 5) {
    ruleName = `五爻变（占之卦唯一不变爻第${statics[0]}爻）`;
    ruleQuote = '五爻变，则以之卦不变爻占。';
    ruleExplanation = `唯第${statics[0]}爻未变，以之卦《${bianHex.fullName}》该爻为主断。`;
    primaryTexts.push(makeYaoci(bianHex, statics[0], '主占·之卦唯一不变爻'));
    secondaryTexts.push(makeGuaci(bianHex, '辅参·之卦卦辞'));
  } else {
    ruleQuote = '六爻皆变，则乾、坤占二用，余卦占之卦彖辞。';
    if (benHex.number === 1 || benHex.number === 2) {
      const yong = benHex.yongLine;
      ruleName = `六爻皆变（${benHex.name}卦占${yong.label}）`;
      ruleExplanation = `纯${benHex.name}全变，专占本卦「${yong.label}」辞。`;
      primaryTexts.push({ role: `主占·${benHex.name}卦${yong.label}`, sourceType: 'yong', hexagramNumber: benHex.number, hexagramName: benHex.fullName, unicode: benHex.unicode, position: null, label: `${benHex.fullName}·${yong.label}`, text: yong.yaoci, xiaoxiang: yong.xiaoxiang, plain: `${benHex.fullName}${yong.label}：「${yong.yaoci}」` });
      secondaryTexts.push(makeGuaci(bianHex, '辅参·之卦卦辞'));
    } else {
      ruleName = `六爻皆变（占之卦《${bianHex.fullName}》卦辞）`;
      ruleExplanation = `六爻全变，直占之卦《${bianHex.fullName}》卦辞。`;
      primaryTexts.push(makeGuaci(bianHex, '主占·之卦卦辞'));
      secondaryTexts.push(makeGuaci(benHex, '辅参·本卦原象'));
    }
  }

  const mainItem = primaryTexts[0];
  const positionAnalysis = [...benHex.binary].map((bit, idx) => {
    const pos = idx + 1;
    const isYang = bit === '1';
    const dangwei = (pos % 2 === 1) === isYang;
    const dezhong = pos === 2 || pos === 5;
    const partnerPos = pos <= 3 ? pos + 3 : pos - 3;
    const zhengying = benHex.binary[partnerPos - 1] !== bit;
    let chengCheng = '比和';
    if (!isYang && idx > 0 && benHex.binary[idx - 1] === '1') chengCheng = '柔乘刚';
    else if (!isYang && idx < 5 && benHex.binary[idx + 1] === '1') chengCheng = '阴承阳';
    else if (isYang && idx < 5 && benHex.binary[idx + 1] === '0') chengCheng = '阳临阴';
    return { position: pos, label: benHex.lines[idx].label, yinYang: isYang ? '阳' : '阴', dangwei, dezhong, zhengying, partnerPosition: partnerPos, chengCheng };
  });
  const appliedGuidelines = (strategyConfig?.aiReadingStyle?.customGuidelines || []).filter((g) => g && g.rule && (!g.scope || g.scope === 'all' || g.scope === 'zhouyi'));
  const zs = { ...DEFAULT_STRATEGY_CONFIG.zhouyiStrategy, ...(strategyConfig?.zhouyiStrategy || {}) };
  const huHex = data.hexByBinary.get(`${benBin.slice(1, 4)}${benBin.slice(2, 5)}`);
  const cuoHex = data.hexByBinary.get([...benBin].map((b) => (b === '1' ? '0' : '1')).join(''));
  const zongHex = data.hexByBinary.get([...benBin].reverse().join(''));
  const zyEvidenceChain = [
    { title: `朱熹变占法：${ruleName}`, detail: `${ruleExplanation} 原典：「${ruleQuote}」`, source: '《易学启蒙·考变占第四》', highlightLines: moving.length ? moving : [1, 2, 3, 4, 5, 6] },
    {
      title: `主占经文：${mainItem.label}`,
      detail: zs.emphasizeXiangzhuan
        ? `原文：「${mainItem.text}」 ${mainItem.xiaoxiang || mainItem.daxiang || ''}${mainItem.tuanzhuan ? ` ${mainItem.tuanzhuan}` : ''}`
        : `原文：「${mainItem.text}」`,
      source: `《周易·${mainItem.hexagramName}》`,
      highlightLines: mainItem.position ? [mainItem.position] : [1, 2, 3, 4, 5, 6]
    }
  ];
  if (zs.includeMutualAndOpposite && huHex && cuoHex && zongHex) {
    zyEvidenceChain.push({
      title: '互、错、综旁通视野',
      detail: `中段过程观互卦《${huHex.fullName}》（${huHex.guaci}）；反向对立观错卦《${cuoHex.fullName}》；换位审视观综卦《${zongHex.fullName}》。`,
      source: '《周易尚氏学》/《周易本义》',
      highlightLines: [2, 3, 4, 5]
    });
  }
  if (zs.gaodaoModernContext) {
    zyEvidenceChain.push({
      title: '《高岛易断》切事推演视角',
      detail: `紧扣「${mainItem.label}」所处时位进退：先审当前局势是否得时当位，再对照${bianHex ? `之卦《${bianHex.fullName}》演化趋向` : '本卦守贞之道'}落实至现实决策节奏。`,
      source: '《高岛易断》古筮切事范式',
      highlightLines: moving.length ? moving : [1, 2, 3, 4, 5, 6]
    });
  }
  const zyCitations = [
    { text: ruleQuote, source: '《易学启蒙·考变占第四》' },
    { text: mainItem.text, source: `《周易·${mainItem.label}》` }
  ];
  if (zs.emphasizeXiangzhuan) {
    zyCitations.push({ text: benHex.daxiang, source: `《周易·${benHex.fullName}大象》` });
  }
  return {
    ruleName,
    ruleQuote,
    ruleExplanation,
    movingCount: mc,
    movingPositions: moving,
    staticPositions: statics,
    isFirstTen,
    primaryTexts,
    secondaryTexts,
    positionAnalysis,
    diagnosis: {
      trend: `古筮象辞主断 · ${mainItem.label}`,
      summary: `本卦《${benHex.fullName}》${bianHex ? `之《${bianHex.fullName}》` : '（六爻皆静）'}，共 ${mc} 爻变动，依朱熹《易学启蒙》行「${ruleName}」。主占「${mainItem.label}」：「${mainItem.text}」。`,
      evidenceChain: zyEvidenceChain,
      appliedGuidelines,
      classicalCitations: zyCitations,
      decisionBoundary: '【文化研习与理性边界】周易古筮贵在“观象玩辞、修德应时”，以古典义理启发理性思考，不构成宿命定论或医疗、法律、投资依据。'
    }
  };
}

const OFFLINE_CATEGORY_RULES = [
  { id: 'lawsuit', primary: [/(官司|诉讼|词讼|起诉|仲裁|法院|判决|法律纠纷|官非|开庭)/g], secondary: [/(律师|维权|赔偿|被告|原告|纠纷)/g] },
  { id: 'document', primary: [/(签合同|合同|协议|签证|护照|审批|批复|办证|证件|执照|论文|版权|著作权)/g], secondary: [/(文书|申请材料|盖章|备案|资质申报)/g], exclude: [/(不问合同|不算签约)/g] },
  { id: 'competition', primary: [/(比赛|竞赛|竞标|招投标|投标|评比|选拔|竞技|决赛|夺冠)/g], secondary: [/(胜负|名次|对手|胜算|中标|竞争名额)/g] },
  { id: 'fertility', primary: [/(求子|备孕|怀孕|孕产|产检|生娃|胎象|宠物|小猫|小狗|猫狗)/g], secondary: [/(孩子成长|宝宝|生育|养宠)/g], exclude: [/(考试|高考|中考|考研|生病|看病|住院|发烧|病情|走失|丢了)/g] },
  { id: 'missing', primary: [/(失物|丢了|丢失|遗失|找回|寻人|走失|逃仆|行人归期|失窃|被盗|下落)/g], secondary: [/(找不到|归来|什么时候回来|偷了|丢掉)/g] },
  { id: 'health', primary: [/(占病|看病|生病|健康|疾病|住院|手术|康复|吃药|医药|体检|近病|久病|发烧|病情)/g], secondary: [/(身体状况|症状|医院|检查结果|恢复|治疗)/g], exclude: [/(不问健康|不算病)/g] },
  { id: 'exam', primary: [/(考试|高考|中考|考研|考公|公务员|笔试|面试|复试|考核|考证|录取|金榜)/g], secondary: [/(成绩|分数|学业|升学|职称|评审|上岸)/g] },
  { id: 'house', primary: [/(买房|置业|租房|房产|房屋|家宅|搬家|迁居|装修|阳宅|看房|卖房)/g], secondary: [/(房子|住房|房东|小区|风水|入宅)/g] },
  { id: 'travel', primary: [/(出行|出差|旅游|出国|远行|自驾|航班|高铁|航程|交通平安)/g], secondary: [/(出发|路途|旅途|途中)/g] },
  { id: 'wealth', primary: [/(求财|财运|赚钱|发财|收益|盈利|生意|投资|理财|股票|基金|经商|借贷|欠款|回款|涨薪|加薪)/g], secondary: [/(资金|报酬|收入|赚钱吗|合作求财)/g], exclude: [/(不问求财|不为赚钱|不谈钱|不问财运)/g] },
  { id: 'cooperation', primary: [/(合伙|商务合作|合作洽谈|签约合作|团队协作|人际关系|谈判|贵人相助)/g], secondary: [/(伙伴|搭档|对接|客户|共事|人脉)/g] },
  { id: 'career', primary: [/(事业|仕途|求职|找工作|升职|升迁|跳槽|辞职|官运|调岗|工作变动|提拔|入职)/g], secondary: [/(工作|职场|领导|晋升|前程|发展)/g], exclude: [/(不问工作|不问事业)/g] },
  { id: 'marriage_male', primary: [/(男占.*(婚|恋|缘|复合|桃花|感情|分手|挽回|相亲|脱单)|娶妻|找女友|(?:女朋友|老婆|妻子).*(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚)|(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚).*(?:女朋友|老婆|妻子))/g], secondary: [/(女方家|媳妇)/g] },
  { id: 'marriage_female', primary: [/(女占.*(婚|恋|缘|复合|桃花|感情|分手|挽回|相亲|脱单)|嫁人|找男友|(?:男朋友|老公|丈夫).*(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚)|(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚).*(?:男朋友|老公|丈夫))/g], secondary: [/(男方家|婆家)/g] },
  { id: 'relationship', primary: [/(感情走势|恋爱|脱单|相亲|复合|分手|挽回|暗恋|暧昧|姻缘|婚姻|桃花)/g], secondary: [/(双方感情|对方心意|亲密关系)/g] }
];

/**
 * 纯前端多关键词加权确定性分类器（与服务端 classifyQuestion 同源），输出推荐分类、置信度与候选项。
 * @param {string} question - 占问描述文本。
 * @returns {{ categoryId: string, categoryName: string, confidence: ('high'|'medium'|'low'), score: number, candidates: Array<{ id: string, name: string, score: number }> }} 分类诊断结果。
 */
export function classifyQuestionOffline(question) {
  const q = String(question || '').trim();
  if (!q) return { categoryId: 'general', categoryName: '综合占问', confidence: 'low', score: 0, candidates: [] };
  const scored = [];
  for (const rule of OFFLINE_CATEGORY_RULES) {
    let score = 0;
    for (const re of rule.primary) {
      const hits = q.match(re);
      if (hits) score += Math.min(3, new Set(hits).size) * 3;
    }
    for (const re of rule.secondary || []) {
      const hits = q.match(re);
      if (hits) score += Math.min(2, new Set(hits).size) * 1.5;
    }
    for (const re of rule.exclude || []) {
      if (re.test(q)) score -= 3;
    }
    if (score > 0) scored.push({ id: rule.id, name: CATEGORY_LABELS[rule.id] || rule.id, score: Math.round(score * 10) / 10 });
  }
  const hasGenderedMarriage = scored.some((s) => s.id === 'marriage_male' || s.id === 'marriage_female');
  const filtered = hasGenderedMarriage ? scored.filter((s) => s.id !== 'relationship') : scored;
  filtered.sort((a, b) => b.score - a.score);
  const best = filtered[0];
  if (!best || best.score < 2) return { categoryId: 'general', categoryName: '综合占问', confidence: 'low', score: best?.score || 0, candidates: filtered.slice(0, 3) };
  const secondScore = filtered[1]?.score || 0;
  const confidence = best.score >= 3 && (best.score - secondScore >= 1.5 || secondScore === 0) ? 'high' : 'medium';
  return { categoryId: best.id, categoryName: best.name, confidence, score: best.score, candidates: filtered.slice(0, 3) };
}

/**
 * 依据古礼「一事一问」检查占问清晰度，提示过短模糊或夹杂多个独立事项。
 * @param {string} question - 占问描述文本。
 * @returns {{ needsClarification: boolean, isTooVague: boolean, hasMultipleTopics: boolean, reasons: string[] }} 清晰度诊断结果。
 */
export function inspectQuestionClarityOffline(question) {
  const q = String(question || '').trim();
  const reasons = [];
  const isTooVague = !q || q.length < 4 || /^(算一?卦|测一?下|测运势|看运势|算命|帮我算一卦|最近运气|综合运势)$/.test(q);
  if (isTooVague) reasons.push('问事偏宽泛，建议补明具体事项、主体（自占/代占）与大致时间窗口。');
  const multiConnector = /(顺便|另外再|还有一件事|同时问|再帮我看看)/.test(q);
  const { candidates } = classifyQuestionOffline(q);
  const hasCompetingTopic = candidates.length >= 2
    && candidates[1].score >= 3
    && candidates[0].score < candidates[1].score * 2;
  const hasMultipleTopics = multiConnector || hasCompetingTopic;
  if (multiConnector) reasons.push('检测到疑似包含多件独立事项，依古礼「一事不二占」，建议拆分为一问一卦。');
  else if (hasCompetingTopic) reasons.push(`问句同时涉及「${candidates[0].name}」与「${candidates[1].name}」，请确认核心主诉以便精准取用。`);
  return { needsClarification: reasons.length > 0, isTooVague, hasMultipleTopics, reasons };
}

/**
 * 纯浏览器端统一占卜起卦、历法排盘与三大流派分析入口。
 * @param {object} [options] - 起卦与策略入参。
 * @returns {Promise<object>} 与服务端 `POST /api/divine` 结构对齐的完整不可变卦盘对象。
 */
export async function divineOffline(options = {}) {
  const data = await ensureOfflineData();
  const strategy = options.strategy || { id: 1, version: 1, name: '正统基线策略 v1', config: DEFAULT_STRATEGY_CONFIG };
  const strategyConfig = strategy.config || DEFAULT_STRATEGY_CONFIG;
  const castStrat = strategyConfig.castingStrategy || DEFAULT_STRATEGY_CONFIG.castingStrategy;

  const explicitCat = typeof options.category === 'string' ? options.category.trim() : '';
  const customCategoryName = String(options.customCategoryName || '').trim().slice(0, 24);
  const customPrimaryYongshen = String(options.customPrimaryYongshen || '').trim();
  const qStr = String(options.question || '').trim();
  const clsRes = !explicitCat && qStr ? classifyQuestionOffline(qStr) : null;
  const inferredCat = clsRes && (clsRes.confidence === 'high' || clsRes.confidence === 'medium') ? clsRes.categoryId : 'general';
  const categoryId = explicitCat === 'custom'
    ? 'custom'
    : (explicitCat ? (data.categoryMap.has(explicitCat) ? explicitCat : 'general') : inferredCat);
  const autoInferred = !explicitCat && categoryId !== 'general';
  const categoryObj = data.categoryMap.has(categoryId)
    ? { id: categoryId, name: data.categoryMap.get(categoryId).name, ...(autoInferred ? { autoInferred: true } : {}) }
    : (categoryId === 'custom'
      ? { id: 'custom', name: customCategoryName ? `自定义：${customCategoryName}` : '其他/自定义', ...(customCategoryName ? { customName: customCategoryName } : {}) }
      : { id: 'general', name: '综合占问' });
  const modes = ['liuyao', 'meihua', 'zhouyi'];
  const preferred = castStrat.categoryPreferredMode?.[categoryId];
  const mode = [options.mode, preferred, castStrat.defaultMode].find(value => modes.includes(value)) || 'liuyao';
  const method = options.method || (options.lines ? 'manual' : options.numbers ? 'numbers' : options.text ? 'text' : (castStrat.defaultMethodByMode?.[mode] || 'coins'));

  const calendar = buildOfflineCalendar({
    datetime: options.datetime,
    longitude: options.longitude,
    useTrueSolarTime: options.useTrueSolarTime !== undefined ? options.useTrueSolarTime : castStrat.defaultUseTrueSolarTime,
    dayBoundary: options.dayBoundary || castStrat.defaultDayBoundary || 'zi_23'
  }, data);

  const casting = performOfflineCasting(method, options, calendar, data);
  const lineValues = casting.lines;
  const benBin = lineValues.map((v) => LINE_META[v].bit).join('');
  const bianBin = lineValues.map((v) => LINE_META[v].changedBit).join('');
  const hasMoving = lineValues.some((v) => LINE_META[v].isMoving);

  const benHex = data.hexByBinary.get(benBin);
  const bianHex = hasMoving ? data.hexByBinary.get(bianBin) : null;
  const cuoHex = data.hexByBinary.get([...benBin].map((b) => (b === '1' ? '0' : '1')).join(''));
  const zongHex = data.hexByBinary.get([...benBin].reverse().join(''));

  const liuyao = mode === 'liuyao'
    ? analyzeLiuyaoOffline(lineValues, calendar, categoryId, strategyConfig, data, {
      question: options.question,
      subjectRole: options.subjectRole,
      illnessDuration: options.illnessDuration,
      customCategoryName,
      customPrimaryYongshen
    })
    : null;
  const meihua = mode === 'meihua' ? analyzeMeihuaOffline(lineValues, calendar, { externalOmen: options.externalOmen, strategyConfig }, data) : null;
  const zhouyi = mode === 'zhouyi' ? analyzeZhouyiOffline(lineValues, strategyConfig, data) : null;

  const huFromChanged = Boolean(meihua?.huFromChanged);
  const huBin = huFromChanged ? `${bianBin.slice(1, 4)}${bianBin.slice(2, 5)}` : `${benBin.slice(1, 4)}${benBin.slice(2, 5)}`;
  const huHex = data.hexByBinary.get(huBin);
  const huNote = meihua ? meihua.huNote : `取本卦二三四爻为下互、三四五爻为上互，得互卦《${huHex.fullName}》。`;

  const randBytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(randBytes);
  const hexTag = Array.from(randBytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const dateTag = `${calendar.civilTime.year}${String(calendar.civilTime.month).padStart(2, '0')}${String(calendar.civilTime.day).padStart(2, '0')}`;
  const chartId = `YJ-${dateTag}-${hexTag}`;
  const activeDiag = (liuyao || meihua || zhouyi).diagnosis;

  const chart = {
    chartId,
    createdAt: new Date(calendar.utcMs).toISOString(),
    mode,
    method,
    question: String(options.question || '').trim(),
    category: categoryObj,
    strategy: { id: strategy.id ?? 1, version: strategy.version ?? 1, name: strategy.name || '正统基线策略 v1' },
    calendar,
    casting,
    hexagrams: { ben: benHex, bian: bianHex, hu: huHex, huFromChanged, huNote, cuo: cuoHex, zong: zongHex },
    liuyao,
    meihua,
    zhouyi,
    textChart: '',
    aiPrompt: ''
  };

  const p = calendar.pillars;
  chart.textChart = [
    `【易道卷宗·离线排盘】${MODES_META.find((m) => m.id === mode).name} | 原盘：${chartId}`,
    `占问：${chart.question || '综合运势研判'} | 类别：${categoryObj.name} | 起卦：${casting.methodName}`,
    `四柱：${p.year.ganzhi}年 ${p.month.ganzhi}月 ${p.day.ganzhi}日 ${p.hour.ganzhi}时（农历：${calendar.lunar.display}）`,
    `本卦：${benHex.unicode} ${benHex.fullName}${bianHex ? ` 之 ${bianHex.unicode} ${bianHex.fullName}` : '（六静卦）'} ｜ 互卦：${huHex.fullName}`,
    `总断：${activeDiag.trend} — ${activeDiag.summary}`
  ].join('\n');

  const offlineAnchors = buildTimingCalendarAnchorsOffline(calendar, data);
  const anchorLines = offlineAnchors
    ? [
        '',
        '【确定性公历—干支应期对照表（禁止自行心算日期）】',
        `- 未来 12 日干支：${offlineAnchors.upcomingDays.map((d) => `${d.date}=${d.ganzhi}`).join(' ｜ ')}`,
        `- 未来节气月建：${offlineAnchors.upcomingMonths.slice(0, 6).map((m) => `${m.monthGanZhi}月(${m.jieName}:${m.startDate}~${m.endDate})`).join(' ｜ ')}`
      ]
    : [];
  chart.aiPrompt = [
    '你是一位严谨的传统易学研究者，请基于以下已由确定性离线排盘引擎算定的真实卦盘进行深度解卦（严守流派隔离与一事不二占，严禁更改排盘事实）：',
    '',
    chart.textChart,
    '',
    '【引擎核心证据链】',
    ...activeDiag.evidenceChain.map((e, idx) => `${idx + 1}. ${e.title}：${e.detail}（${e.source}）`),
    ...anchorLines,
    '',
    `【原典卦辞】本卦《${benHex.fullName}》：${benHex.guaci}；${benHex.daxiang}`
  ].join('\n');

  return chart;
}

/**
 * 获取纯浏览器离线模式元数据（对齐 `GET /api/meta`）。
 * @returns {Promise<object>} 元数据对象。
 */
export async function getOfflineMeta() {
  const data = await ensureOfflineData();
  return {
    categories: data.categories,
    trigrams: data.trigrams,
    hexagramsSummary: data.hexagrams.map((h) => ({
      number: h.number, name: h.name, fullName: h.fullName, pinyin: h.pinyin, unicode: h.unicode,
      binary: h.binary, lowerTrigram: h.lowerTrigram, upperTrigram: h.upperTrigram,
      palace: h.palace, palaceElement: h.palaceElement, palaceRank: h.palaceRank,
      shiLine: h.shiLine, yingLine: h.yingLine, isLiuchong: h.isLiuchong, isLiuhe: h.isLiuhe, guaci: h.guaci
    })),
    classics: CLASSICS_BIBLIOGRAPHY,
    modes: MODES_META,
    feedbackTags: FEEDBACK_TAGS,
    feedbackTagsByMode: FEEDBACK_TAGS_BY_MODE,
    feedbackTagGuide: FEEDBACK_TAG_GUIDE,
    customYongshenOptions: CUSTOM_YONGSHEN_OPTIONS,
    immutableLaws: IMMUTABLE_LAWS,
    strategyBounds: STRATEGY_BOUNDS,
    providerPresets: OFFLINE_PROVIDER_PRESETS,
    aiPresets: OFFLINE_AI_PRESETS
  };
}

/**
 * 离线查询指定卦序（1..64）或卦名的完整《周易》经传与静态纳甲盘。
 * @param {number|string} identifier - 卦序或卦名。
 * @returns {Promise<object>} 单卦完整详情对象。
 */
export async function getOfflineHexagramDetail(identifier) {
  const data = await ensureOfflineData();
  const num = Number(identifier);
  let hex = Number.isInteger(num) ? data.hexByNumber.get(num) : null;
  if (!hex) {
    const key = String(identifier || '').trim();
    hex = data.hexagrams.find((h) => h.name === key || h.fullName === key || h.binary === key);
  }
  if (!hex) throw new Error(`未找到对应卦象: ${identifier}`);
  const hu = data.hexByBinary.get(`${hex.binary.slice(1, 4)}${hex.binary.slice(2, 5)}`);
  const cuo = data.hexByBinary.get([...hex.binary].map((b) => (b === '1' ? '0' : '1')).join(''));
  const zong = data.hexByBinary.get([...hex.binary].reverse().join(''));
  const brief = (h) => ({ number: h.number, name: h.name, fullName: h.fullName, unicode: h.unicode, binary: h.binary });
  return { ...hex, staticNajia: buildStaticNajiaOffline(hex, data), relations: { hu: brief(hu), cuo: brief(cuo), zong: brief(zong) } };
}

/**
 * 在离线模式下生成独立古典宣纸卷宗 HTML 文档字符串供浏览器直接下载。
 * @param {object} chart - 完整卦盘对象。
 * @param {object} [extra] - 可选附带的 AI 对话与验卦记录。
 * @returns {string} 完整 HTML5 文档字符串。
 */
export function exportOfflineChartHtml(chart, extra = {}) {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const diag = chart[chart.mode]?.diagnosis || { trend: '', summary: '', evidenceChain: [] };
  const interps = Array.isArray(extra.interpretations) ? extra.interpretations : [];
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>易道卷宗 · ${esc(chart.hexagrams.ben.fullName)} · ${esc(chart.chartId)}</title>`
    + `<style>body{margin:0;padding:24px 14px;background:#F5F0E6;color:#1D1C1A;font-family:"Noto Serif SC",serif;line-height:1.75}.scroll{max-width:860px;margin:0 auto;background:#FCF9F2;border:1px solid #DDD2BE;padding:28px}.box{border:1px solid #DDD2BE;background:#FFFDF8;padding:14px 16px;margin:14px 0}h1{margin:0 0 8px;color:#A93226}h2{margin:0 0 10px;font-size:16px;color:#2B5166;border-left:3px solid #A93226;padding-left:8px}pre{white-space:pre-wrap;font-family:Consolas,monospace;font-size:13px;background:#F5F0E6;padding:12px}</style></head>`
    + `<body><div class="scroll"><h1>${esc(chart.hexagrams.ben.unicode)} ${esc(chart.hexagrams.ben.fullName)}${chart.hexagrams.bian ? ` 之 ${esc(chart.hexagrams.bian.fullName)}` : ''}</h1>`
    + `<p>原盘编号：${esc(chart.chartId)} ｜ 占问：${esc(chart.question)}</p>`
    + `<div class="box"><h2>排盘文本</h2><pre>${esc(chart.textChart)}</pre></div>`
    + `<div class="box"><h2>规则总断与证据链</h2><p><strong>${esc(diag.trend)}</strong></p><p>${esc(diag.summary)}</p><ul>${diag.evidenceChain.map((e) => `<li><strong>${esc(e.title)}</strong>：${esc(e.detail)}（${esc(e.source)}）</li>`).join('')}</ul></div>`
    + (interps.length ? `<div class="box"><h2>解卦与追问实录</h2>${interps.map((m) => `<p><strong>${m.role === 'user' ? '追问' : '解卦'}：</strong>${esc(m.content).replace(/\n/g, '<br>')}</p>`).join('')}</div>` : '')
    + `</div></body></html>`;
}

/**
 * 离线本地正统规则深度解卦生成器（无需外网或 API Key）。
 * @param {object} chart - 完整卦盘对象。
 * @param {object} strategyProfile - 当前生效策略对象。
 * @param {object} [options] - 追问选项。
 * @returns {string} 结构化 Markdown 文本。
 */
export function buildOfflineLocalInterpretation(chart, strategyProfile, { followUpQuestion = '' } = {}) {
  const diag = chart[chart.mode]?.diagnosis || { trend: '依正统古法研判', summary: '', evidenceChain: [] };
  const ben = chart.hexagrams.ben;
  const bian = chart.hexagrams.bian;
  const trimmedQ = String(followUpQuestion || '').trim();
  const ver = strategyProfile?.version ?? 1;

  if (trimmedQ) {
    return [
      `### 同盘追问回应（原盘锁定：\`${chart.chartId}\` · 策略 v${ver} · 浏览器离线推演）`,
      '',
      `> **追问事项**：${trimmedQ}`,
      '',
      `严守古礼「一事不二占」，仍依本原盘 **《${ben.fullName}》${bian ? `之《${bian.fullName}》` : '（静卦）'}** 主线回应：`,
      `- **定性基准**：${diag.trend}。${diag.summary}`,
      ...(diag.evidenceChain || []).slice(0, 3).map((e, i) => `${i + 1}. **${e.title}**：${e.detail}（${e.source}）`),
      '',
      `> ${diag.decisionBoundary || '本推演仅供传统易学研习与辅助思考。'}`
    ].join('\n');
  }

  return [
    '### 一、卦象总览与定性主线',
    '',
    `- **原盘编号**：\`${chart.chartId}\` ｜ **策略版本**：\`v${ver} · ${strategyProfile?.name || '正统基线策略 v1'}\`（浏览器本地离线引擎）`,
    `- **卦象格局**：本卦 **${ben.unicode}《${ben.fullName}》**${bian ? ` 之 变卦 **${bian.unicode}《${bian.fullName}》**` : '（六爻静卦）'}`,
    `- **核心定性**：**${diag.trend}**`,
    '',
    diag.summary,
    '',
    '### 二、逐层理法推演（附盘面证据与典籍出处）',
    '',
    ...(diag.evidenceChain || []).map((e, i) => `${i + 1}. **${e.title}**：${e.detail} *（出处：${e.source}）*`),
    '',
    '### 三、关键风险点与原典指引',
    '',
    ...(diag.riskFactors?.length ? diag.riskFactors.map((r) => `- ${r}`) : [`- 参《大象》：${ben.daxiang}`]),
    '',
    '### 四、理性边界',
    '',
    `> ${diag.decisionBoundary || '本推演仅供传统易学研习与理性复盘参考。'}`
  ].join('\n');
}

/**
 * 校验并裁剪策略补丁至安全上下界，保护不可篡改古法铁律（纯浏览器端与服务端同源逻辑）。
 * @param {object} baseConfig - 基线策略配置。
 * @param {object} patch - 待应用策略补丁。
 * @returns {{ config: object, warnings: string[], clampedFields: Array<object> }} 裁剪后的配置与告警。
 */
export function validateAndClampStrategyPatch(baseConfig, patch) {
  const base = baseConfig && typeof baseConfig === 'object' ? baseConfig : DEFAULT_STRATEGY_CONFIG;
  const config = structuredClone({
    castingStrategy: {
      ...DEFAULT_STRATEGY_CONFIG.castingStrategy,
      ...(base.castingStrategy || {}),
      defaultMethodByMode: { ...DEFAULT_STRATEGY_CONFIG.castingStrategy.defaultMethodByMode, ...(base.castingStrategy?.defaultMethodByMode || {}) },
      categoryPreferredMode: { ...(base.castingStrategy?.categoryPreferredMode || {}) }
    },
    liuyaoWeights: { ...DEFAULT_STRATEGY_CONFIG.liuyaoWeights, ...(base.liuyaoWeights || {}) },
    meihuaWeights: { ...DEFAULT_STRATEGY_CONFIG.meihuaWeights, ...(base.meihuaWeights || {}) },
    zhouyiStrategy: { ...DEFAULT_STRATEGY_CONFIG.zhouyiStrategy, ...(base.zhouyiStrategy || {}) },
    aiReadingStyle: {
      ...DEFAULT_STRATEGY_CONFIG.aiReadingStyle,
      ...(base.aiReadingStyle || {}),
      structureEmphasis: [...(base.aiReadingStyle?.structureEmphasis || [])],
      customGuidelines: (base.aiReadingStyle?.customGuidelines || []).map((g) => ({ ...g }))
    }
  });
  const warnings = [];
  const clampedFields = [];
  if (!patch || typeof patch !== 'object') return { config, warnings, clampedFields };

  const applyScalar = (sec, field, spec, val) => {
    const path = `${sec}.${field}`;
    if (spec.type === 'number') {
      const n = Number(val);
      if (!Number.isFinite(n)) {
        const reason = `${spec.label}（${path}）数值非法，已保持原值 ${config[sec][field]}`;
        warnings.push(reason);
        clampedFields.push({ path, attempted: val, applied: config[sec][field], reason });
        return;
      }
      const clamped = Math.round(Math.min(spec.max, Math.max(spec.min, n)) * 100) / 100;
      if (clamped !== n) {
        const reason = `${spec.label}（${path}）超出安全范围 [${spec.min}, ${spec.max}]，已由 ${n} 裁剪为 ${clamped}`;
        warnings.push(reason);
        clampedFields.push({ path, attempted: n, applied: clamped, reason });
      }
      config[sec][field] = clamped;
    } else if (spec.type === 'enum') {
      if (spec.enum.includes(val)) {
        config[sec][field] = val;
      } else {
        const reason = `${spec.label}（${path}）枚举值「${val}」不在白名单内，已拒收`;
        warnings.push(reason);
        clampedFields.push({ path, attempted: val, applied: config[sec][field], reason });
      }
    } else if (spec.type === 'boolean') {
      if (typeof val === 'boolean') {
        config[sec][field] = val;
      } else {
        const reason = `${spec.label}（${path}）须为布尔值，已拒收`;
        warnings.push(reason);
        clampedFields.push({ path, attempted: val, applied: config[sec][field], reason });
      }
    }
  };

  for (const sec of ['liuyaoWeights', 'meihuaWeights', 'zhouyiStrategy']) {
    if (patch[sec] && typeof patch[sec] === 'object') {
      for (const [k, v] of Object.entries(patch[sec])) {
        if (STRATEGY_BOUNDS[sec][k]) applyScalar(sec, k, STRATEGY_BOUNDS[sec][k], v);
      }
    }
  }
  if (patch.castingStrategy && typeof patch.castingStrategy === 'object') {
    const allowedCats = new Set(STRATEGY_BOUNDS.castingStrategy.categoryPreferredMode.allowedCategories);
    for (const [k, v] of Object.entries(patch.castingStrategy)) {
      if (k === 'defaultMethodByMode' && v && typeof v === 'object') {
        for (const [mKey, mVal] of Object.entries(v)) {
          const mSpec = STRATEGY_BOUNDS.castingStrategy.defaultMethodByMode[mKey];
          if (mSpec && mSpec.enum.includes(mVal)) {
            config.castingStrategy.defaultMethodByMode[mKey] = mVal;
          } else {
            const reason = `流派 ${mKey} 的起卦法「${mVal}」不合法，已拒收`;
            warnings.push(reason);
            clampedFields.push({ path: `castingStrategy.defaultMethodByMode.${mKey}`, attempted: mVal, applied: config.castingStrategy.defaultMethodByMode[mKey], reason });
          }
        }
      } else if (k === 'categoryPreferredMode' && v && typeof v === 'object') {
        for (const [catId, m] of Object.entries(v)) {
          if (!allowedCats.has(catId)) continue;
          if (m === null || m === '') {
            delete config.castingStrategy.categoryPreferredMode[catId];
          } else if (STRATEGY_BOUNDS.castingStrategy.categoryPreferredMode.enum.includes(m)) {
            config.castingStrategy.categoryPreferredMode[catId] = m;
          }
        }
      } else if (STRATEGY_BOUNDS.castingStrategy[k] && STRATEGY_BOUNDS.castingStrategy[k].type) {
        applyScalar('castingStrategy', k, STRATEGY_BOUNDS.castingStrategy[k], v);
      }
    }
  }
  if (patch.aiReadingStyle && typeof patch.aiReadingStyle === 'object') {
    const src = patch.aiReadingStyle;
    const gSpec = STRATEGY_BOUNDS.aiReadingStyle.customGuidelines;
    if (src.directness) applyScalar('aiReadingStyle', 'directness', STRATEGY_BOUNDS.aiReadingStyle.directness, src.directness);
    if (src.classicalCitationDepth) applyScalar('aiReadingStyle', 'classicalCitationDepth', STRATEGY_BOUNDS.aiReadingStyle.classicalCitationDepth, src.classicalCitationDepth);
    if (Array.isArray(src.structureEmphasis)) {
      config.aiReadingStyle.structureEmphasis = [...new Set(src.structureEmphasis.map((s) => String(s || '').trim().slice(0, 40)).filter(Boolean))].slice(0, 8);
    }
    if (Array.isArray(src.customGuidelines)) {
      const sanitized = [];
      const seenRules = new Set();
      src.customGuidelines.forEach((entry, idx) => {
        if (!entry || typeof entry !== 'object') return;
        const rawRule = String(entry.rule ?? '').trim();
        if (!rawRule) return;
        if (FORBIDDEN_GUIDELINE_RE.test(rawRule)) {
          const reason = `准则条目触碰不可篡改古法铁律，已拦截：${rawRule.slice(0, 40)}`;
          warnings.push(reason);
          clampedFields.push({ path: `aiReadingStyle.customGuidelines[${idx}]`, attempted: rawRule, applied: null, reason });
          return;
        }
        const rule = rawRule.slice(0, gSpec.maxRuleLength);
        if (seenRules.has(rule)) return;
        seenRules.add(rule);
        const scope = gSpec.scopes.includes(String(entry.scope || 'all').trim()) ? String(entry.scope || 'all').trim() : 'all';
        const id = String(entry.id || `guide-${sanitized.length + 1}`).trim().slice(0, 48);
        const evidenceChartIds = Array.isArray(entry.evidenceChartIds)
          ? [...new Set(entry.evidenceChartIds.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 10)
          : [];
        sanitized.push({ id, scope, rule, evidenceChartIds });
      });
      config.aiReadingStyle.customGuidelines = sanitized.slice(-gSpec.maxItems);
    }
  }
  return { config, warnings, clampedFields };
}

/**
 * 计算两份策略配置之间的字段级差异数组。
 * @param {object} oldConfig - 原策略配置。
 * @param {object} newConfig - 新策略配置。
 * @returns {Array<{path: string, label: string, before: any, after: any}>} 差异项列表。
 */
export function computeStrategyDiff(oldConfig, newConfig) {
  const prev = validateAndClampStrategyPatch(oldConfig, {}).config;
  const next = validateAndClampStrategyPatch(newConfig, {}).config;
  const diffs = [];
  const check = (path, label, a, b) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) diffs.push({ path, label, before: a, after: b });
  };
  for (const f of ['defaultMode', 'defaultDayBoundary', 'defaultUseTrueSolarTime', 'requireQuestionClarification']) {
    check(`castingStrategy.${f}`, STRATEGY_BOUNDS.castingStrategy[f].label, prev.castingStrategy[f], next.castingStrategy[f]);
  }
  for (const mode of ['liuyao', 'meihua', 'zhouyi']) {
    check(
      `castingStrategy.defaultMethodByMode.${mode}`,
      STRATEGY_BOUNDS.castingStrategy.defaultMethodByMode[mode].label,
      prev.castingStrategy.defaultMethodByMode[mode],
      next.castingStrategy.defaultMethodByMode[mode]
    );
  }
  const catKeys = new Set([...Object.keys(prev.castingStrategy.categoryPreferredMode), ...Object.keys(next.castingStrategy.categoryPreferredMode)]);
  for (const catId of catKeys) {
    check(`castingStrategy.categoryPreferredMode.${catId}`, `占类「${CATEGORY_LABELS[catId] || catId}」经验推荐流派`, prev.castingStrategy.categoryPreferredMode[catId] ?? null, next.castingStrategy.categoryPreferredMode[catId] ?? null);
  }
  for (const sec of ['liuyaoWeights', 'meihuaWeights', 'zhouyiStrategy']) {
    for (const [f, spec] of Object.entries(STRATEGY_BOUNDS[sec])) check(`${sec}.${f}`, spec.label, prev[sec][f], next[sec][f]);
  }
  for (const f of ['directness', 'classicalCitationDepth', 'structureEmphasis', 'customGuidelines']) {
    check(`aiReadingStyle.${f}`, STRATEGY_BOUNDS.aiReadingStyle[f].label, prev.aiReadingStyle[f], next.aiReadingStyle[f]);
  }
  return diffs;
}

/**
 * 纯浏览器离线确定性统计策略优化器，基于本地 IndexedDB 验卦记录生成安全裁剪后的参数调优提案。
 * @param {object} currentStrategy - 当前生效策略版本对象。
 * @param {object} analytics - 本地统计分析对象。
 * @param {Array<object>} verifiedCases - 已验卦案例数组。
 * @returns {object} 策略优化提案对象。
 */
export function computeOfflineStatisticalProposal(currentStrategy, analytics, verifiedCases = []) {
  const curCfg = currentStrategy?.config || DEFAULT_STRATEGY_CONFIG;
  const curLy = curCfg.liuyaoWeights || DEFAULT_STRATEGY_CONFIG.liuyaoWeights;
  const curMh = curCfg.meihuaWeights || DEFAULT_STRATEGY_CONFIG.meihuaWeights;
  const curStyle = curCfg.aiReadingStyle || DEFAULT_STRATEGY_CONFIG.aiReadingStyle;
  const patch = { castingStrategy: { categoryPreferredMode: {} }, liuyaoWeights: {}, meihuaWeights: {}, zhouyiStrategy: {}, aiReadingStyle: {} };
  const emphasisSet = new Set(curStyle.structureEmphasis || []);
  const guideMap = new Map((curStyle.customGuidelines || []).map((g) => [g.id || g.rule, { ...g }]));
  const targetedIssues = [];
  const evidenceIds = new Set();
  const collect = (pred) => [...new Set(verifiedCases.filter(pred).map((c) => c.chartId))];
  const totalCases = verifiedCases.length;
  const sig = (arr) => (arr.length >= 2 && (totalCases === 0 || arr.length / totalCases >= 0.2))
    || (totalCases <= 2 && arr.length >= 1 && (arr.length === totalCases || verifiedCases.some((c) => arr.includes(c.chartId) && c.outcome === 'inaccurate')));
  const adaptStep = (arr, lowStep, highStep) => (arr.length < 2 ? Math.round(lowStep * 50) / 100 : (totalCases > 0 && arr.length / totalCases >= 0.5 ? highStep : lowStep));
  const round2 = (n) => Math.round(n * 100) / 100;

  const late = collect((c) => c.timingMatch === 'late' || c.feedbackTags?.includes('应期偏晚'));
  const early = collect((c) => c.timingMatch === 'early' || c.feedbackTags?.includes('应期偏早'));
  const kongpo = collect((c) => c.feedbackTags?.includes('忽视空破'));
  const jintui = collect((c) => c.feedbackTags?.includes('忽视进退神'));
  const yongshen = collect((c) => c.feedbackTags?.includes('用神偏差'));
  const vague = collect((c) => c.feedbackTags?.includes('断语含糊'));
  const opti = collect((c) => c.feedbackTags?.includes('过于乐观'));
  const mhQi = collect((c) => c.feedbackTags?.includes('忽视旺衰'));
  const mhParty = collect((c) => c.feedbackTags?.includes('忽视体党用党'));
  const zyPos = collect((c) => c.feedbackTags?.includes('忽视当位承乘'));

  if (late.length > early.length && sig(late)) {
    patch.liuyaoWeights.yingqiBias = 'conservative';
    emphasisSet.add('应期延迟与出空实破周期校准');
    late.forEach((id) => evidenceIds.add(id));
    guideMap.set('stat-yingqi-late', { id: 'stat-yingqi-late', scope: 'all', rule: '历史验卦应期偏晚：优先评估出空填实、出月实破等中后期节点。', evidenceChartIds: late });
    targetedIssues.push(`应期偏晚集中出现（${late.length} 例），调整应期窗口为保守延展口径`);
  } else if (early.length > late.length && sig(early)) {
    patch.liuyaoWeights.yingqiBias = 'near_term';
    early.forEach((id) => evidenceIds.add(id));
    targetedIssues.push(`应期偏早集中出现（${early.length} 例），调整为近期快应口径`);
  }
  if (sig(kongpo)) {
    patch.liuyaoWeights.xunkongPenalty = Math.min(2.0, round2(curLy.xunkongPenalty + adaptStep(kongpo, 0.16, 0.25)));
    patch.liuyaoWeights.yuepoPenalty = Math.min(2.0, round2(curLy.yuepoPenalty + adaptStep(kongpo, 0.14, 0.2)));
    emphasisSet.add('旬空真假与月破折损核验');
    kongpo.forEach((id) => evidenceIds.add(id));
    guideMap.set('stat-kongpo', { id: 'stat-kongpo', scope: 'liuyao', rule: '解卦首须核验主用神与变爻旬空（真空/假空）及月破。', evidenceChartIds: kongpo });
    targetedIssues.push(`高频反馈「忽视空破」（${kongpo.length} 例），上调旬空与月破权重`);
  }
  if (sig(jintui)) {
    patch.liuyaoWeights.movingLineWeight = Math.min(2.2, round2(curLy.movingLineWeight + adaptStep(jintui, 0.15, 0.2)));
    jintui.forEach((id) => evidenceIds.add(id));
    targetedIssues.push(`高频反馈「忽视进退神」（${jintui.length} 例），上调动变权重`);
  }
  if (sig(yongshen)) {
    patch.liuyaoWeights.shiYingWeight = Math.min(2.0, round2(curLy.shiYingWeight + adaptStep(yongshen, 0.15, 0.2)));
    patch.castingStrategy.requireQuestionClarification = true;
    emphasisSet.add('主用神与世应双重核验');
    yongshen.forEach((id) => evidenceIds.add(id));
    guideMap.set('stat-yongshen', { id: 'stat-yongshen', scope: 'liuyao', rule: '下断前须二次确认自占/代占主用神与世应对应，防止误取用神导致主线失准。', evidenceChartIds: yongshen });
    targetedIssues.push(`高频反馈「用神偏差」（${yongshen.length} 例），强化世应权重与问事澄清`);
  }
  if (sig(vague)) {
    patch.aiReadingStyle.directness = 'decisive';
    vague.forEach((id) => evidenceIds.add(id));
    targetedIssues.push(`高频反馈「断语含糊」（${vague.length} 例），切换断语风格为果决直断`);
  } else if (sig(opti)) {
    patch.aiReadingStyle.directness = 'cautious';
    opti.forEach((id) => evidenceIds.add(id));
    targetedIssues.push(`高频反馈「过于乐观」（${opti.length} 例），强化风险提示口径`);
  }

  if (sig(mhQi)) {
    patch.meihuaWeights.seasonalQiWeight = Math.min(2.0, round2(curMh.seasonalQiWeight + adaptStep(mhQi, 0.15, 0.25)));
    mhQi.forEach((id) => evidenceIds.add(id));
    guideMap.set('stat-meihua-seasonal', { id: 'stat-meihua-seasonal', scope: 'meihua', rule: '梅花断卦须逐一核查当前节气月令下体卦与变用之旺相休囚（体旺用衰可抗克，体衰用旺忌克泄）。', evidenceChartIds: mhQi });
    targetedIssues.push(`高频反馈「忽视旺衰」（${mhQi.length} 例），上调梅花四季卦气权重`);
  }
  if (sig(mhParty)) {
    patch.meihuaWeights.processWeight = Math.min(2.0, round2(curMh.processWeight + adaptStep(mhParty, 0.15, 0.25)));
    mhParty.forEach((id) => evidenceIds.add(id));
    guideMap.set('stat-meihua-party', { id: 'stat-meihua-party', scope: 'meihua', rule: '梅花定断须综合本用、上下互卦与变用四象之体党/用党众寡，避免孤看变卦忽略多数党势。', evidenceChartIds: mhParty });
    targetedIssues.push(`高频反馈「忽视体党用党」（${mhParty.length} 例），上调互卦过程权重`);
  }
  if (sig(zyPos)) {
    patch.zhouyiStrategy.emphasizeXiangzhuan = true;
    patch.zhouyiStrategy.includeMutualAndOpposite = true;
    zyPos.forEach((id) => evidenceIds.add(id));
    guideMap.set('stat-zhouyi-position', { id: 'stat-zhouyi-position', scope: 'zhouyi', rule: '周易古筮解主占爻辞时，必须紧扣该爻是否当位、得中、与对应位正应敌应及柔乘刚风险。', evidenceChartIds: zyPos });
    targetedIssues.push(`高频反馈「忽视当位承乘」（${zyPos.length} 例），强化周易位象与象传核查`);
  }

  for (const catStat of analytics.byCategory || []) {
    if (!catStat.categoryId || catStat.categoryId === 'custom') continue;
    const modeEntries = Object.entries(catStat.byMode || {})
      .map(([m, s]) => ({ mode: m, ...s }))
      .filter((m) => m.verified > 0);
    const qualified = modeEntries
      .filter((m) => m.verified >= 2)
      .sort((a, b) => b.accuracyRate - a.accuracyRate || b.verified - a.verified);
    if (qualified.length > 0) {
      const best = qualified[0];
      const worse = modeEntries.find((m) => m.mode !== best.mode && m.verified >= 1 && (best.accuracyRate - m.accuracyRate) >= 0.2);
      if (worse && best.accuracyRate >= 0.65) {
        patch.castingStrategy.categoryPreferredMode[catStat.categoryId] = best.mode;
        collect((c) => c.categoryId === catStat.categoryId).forEach((id) => evidenceIds.add(id));
        targetedIssues.push(`占类「${catStat.categoryName}」下 ${best.mode} 胜率领先，推荐优先使用该流派`);
      }
    }
  }

  const meihuaStat = (analytics.byMode || []).find((m) => m.mode === 'meihua');
  if (meihuaStat && meihuaStat.verified >= 2 && meihuaStat.accuracyRate < 0.6) {
    patch.meihuaWeights.outcomeWeight = Math.min(2.5, round2(curMh.outcomeWeight + 0.15));
    patch.meihuaWeights.seasonalQiWeight = Math.min(2.0, round2((patch.meihuaWeights.seasonalQiWeight ?? curMh.seasonalQiWeight) + 0.15));
    collect((c) => c.mode === 'meihua' && c.outcome !== 'accurate').forEach((id) => evidenceIds.add(id));
    guideMap.set('stat-meihua-qi', { id: 'stat-meihua-qi', scope: 'meihua', rule: '梅花断卦须严守变卦结局为最高权重，并结合月令四季卦气旺衰校验体卦承克能力。', evidenceChartIds: evidenceIds.size ? [...evidenceIds] : [] });
    targetedIssues.push(`梅花易数近期准确率偏低（${Math.round(meihuaStat.accuracyRate * 100)}%），提升结局与四季卦气权重`);
  }

  if ((analytics.verifiedCount || 0) >= 4 && (analytics.accuracyRate || 0) >= 0.75) {
    const revertChecks = [
      ['liuyaoWeights', curLy, 'xunkongPenalty', 1.25, 1.0, !kongpo.length, '旬空警示权重'],
      ['liuyaoWeights', curLy, 'yuepoPenalty', 1.25, 1.0, !kongpo.length, '月破折损权重'],
      ['liuyaoWeights', curLy, 'movingLineWeight', 1.5, 1.2, !jintui.length, '动变权重'],
      ['liuyaoWeights', curLy, 'shiYingWeight', 1.25, 1.0, !yongshen.length, '世应权重'],
      ['meihuaWeights', curMh, 'outcomeWeight', 1.85, 1.6, true, '梅花变卦结局权重'],
      ['meihuaWeights', curMh, 'seasonalQiWeight', 1.45, 1.2, !mhQi.length, '梅花四季卦气权重'],
      ['meihuaWeights', curMh, 'processWeight', 1.25, 1.0, !mhParty.length, '梅花互卦过程权重']
    ];
    for (const [section, curObj, key, thresh, floorVal, noNegFeed, label] of revertChecks) {
      if (noNegFeed && Number(curObj[key]) > thresh && patch[section][key] === undefined) {
        patch[section][key] = Math.max(floorVal, round2(Number(curObj[key]) - 0.1));
        targetedIssues.push(`高准确率下温和回调${label}至 ${patch[section][key]}`);
      }
    }
  }

  const problemCases = collect((c) => c.outcome === 'inaccurate' || c.outcome === 'partial');
  if (!targetedIssues.length && problemCases.length) {
    patch.aiReadingStyle.classicalCitationDepth = 'deep';
    problemCases.forEach((id) => evidenceIds.add(id));
    guideMap.set('stat-general-cal', { id: 'stat-general-cal', scope: 'all', rule: '对照历史偏差案例，显式核验盘面不利细节与前提假设。', evidenceChartIds: problemCases });
    targetedIssues.push(`存在 ${problemCases.length} 例偏差/部分应验记录，提升典籍引证深度`);
  }

  patch.aiReadingStyle.structureEmphasis = [...emphasisSet];
  patch.aiReadingStyle.customGuidelines = [...guideMap.values()];
  const validated = validateAndClampStrategyPatch(curCfg, patch);
  const diff = computeStrategyDiff(curCfg, validated.config);
  return {
    proposedPatch: patch,
    proposedConfig: validated.config,
    diff,
    warnings: validated.warnings,
    clampedFields: validated.clampedFields,
    diagnosisMarkdown: [
      `## 本地浏览器统计诊断报告（基线：v${currentStrategy?.version ?? 1}）`,
      `- **纳入样本**：累计 ${analytics.totalReadings} 卦，已验 ${analytics.verifiedCount} 卦，综合准确率 **${Math.round((analytics.accuracyRate || 0) * 100)}%**`,
      ...(targetedIssues.length ? targetedIssues.map((it, i) => `${i + 1}. ${it}`) : ['1. 现有验卦表现整体平稳。'])
    ].join('\n'),
    changeSummary: diff.length ? `本地统计校准 ${diff.length} 项策略参数` : '当前策略与本地验卦表现基本吻合',
    rationale: targetedIssues.join('；') || '基于浏览器本地验卦统计生成校准建议。',
    targetedIssues,
    evidenceChartIds: evidenceIds.size ? [...evidenceIds] : verifiedCases.slice(0, 8).map((c) => c.chartId)
  };
}

/**
 * 浏览器直连 CORS 兼容 AI 接口执行流式解卦（支持 OpenAI 兼容、Gemini、Anthropic 协议，严守现代参数规范）。
 * @param {object} aiConfig - 含明文密钥的本地 AI 配置。
 * @param {object} chart - 完整卦盘对象。
 * @param {object} strategyProfile - 当前策略版本。
 * @param {object} options - 对话历史、追问、中止信号与增量回调。
 * @returns {Promise<{text: string, model: string, provider: string, latencyMs: number}>} 完整流式输出汇总。
 */
export async function streamBrowserDirectAi(aiConfig, chart, strategyProfile, {
  history = [],
  followUpQuestion = '',
  signal,
  onDelta
} = {}) {
  const preset = OFFLINE_PROVIDER_PRESETS.find((p) => p.id === aiConfig.provider) || OFFLINE_PROVIDER_PRESETS[OFFLINE_PROVIDER_PRESETS.length - 1];
  const protocol = aiConfig.protocol || preset.protocol || 'openai';
  if (protocol === 'local-rule') {
    throw new Error('local-rule 为本地离线规则引擎，请通过解卦器本地推演通道调用');
  }
  const cleanBase = String(aiConfig.baseUrl || preset.baseUrl || '').replace(/\/+$/, '');
  const effortRaw = String(aiConfig.reasoningEffort || '').trim().toLowerCase();
  const effort = BROWSER_REASONING_EFFORTS.has(effortRaw) ? effortRaw : (preset.defaultReasoningEffort || 'auto');
  const providerId = aiConfig.provider || preset.provider;

  const systemPrompt = `你是精通中国传统易学文献的严谨研究者，严守流派隔离与一事不二占（原盘 ${chart.chartId}），策略版本 v${strategyProfile?.version ?? 1}，严禁篡改排盘事实。`;
  const messages = [{ role: 'user', content: chart.aiPrompt }];
  const pushTurn = (role, content) => {
    const text = String(content || '');
    const prev = messages[messages.length - 1];
    if (prev && prev.role === role) prev.content = `${prev.content}\n\n${text}`;
    else messages.push({ role, content: text });
  };
  for (const item of history.slice(-12)) {
    if (item.role === 'user' || item.role === 'assistant') pushTurn(item.role, item.content);
  }
  if (followUpQuestion) pushTurn('user', `【同盘追问·${chart.chartId}】\n${followUpQuestion}`);
  else if (messages[messages.length - 1].role === 'assistant') pushTurn('user', `请基于同一原盘 ${chart.chartId} 重新梳理完整解卦。`);

  let url = '';
  const headers = { 'Content-Type': 'application/json' };
  let body = {};

  if (protocol === 'gemini') {
    const keyQ = aiConfig.apiKey ? `&key=${encodeURIComponent(aiConfig.apiKey)}` : '';
    url = `${cleanBase}/models/${encodeURIComponent(aiConfig.model)}:streamGenerateContent?alt=sse${keyQ}`;
    const generationConfig = {};
    if (effort !== 'auto' && GEMINI_THINKING_BUDGET[effort] !== undefined) {
      generationConfig.thinkingConfig = { thinkingBudget: GEMINI_THINKING_BUDGET[effort] };
    }
    body = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig
    };
  } else if (protocol === 'anthropic') {
    url = /\/messages$/.test(cleanBase) ? cleanBase : (/\/v1$/i.test(cleanBase) ? `${cleanBase}/messages` : `${cleanBase}/v1/messages`);
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
    if (aiConfig.apiKey) headers['x-api-key'] = aiConfig.apiKey;
    body = { model: aiConfig.model, max_tokens: Number(aiConfig._internalProbeLimit || 16384), system: systemPrompt, messages, stream: true };
  } else {
    url = /\/chat\/completions$/.test(cleanBase) ? cleanBase : (/^https?:\/\/[^/]+$/i.test(cleanBase) ? `${cleanBase}/v1/chat/completions` : `${cleanBase}/chat/completions`);
    if (aiConfig.apiKey) headers.Authorization = `Bearer ${aiConfig.apiKey}`;
    body = { model: aiConfig.model, messages: [{ role: 'system', content: systemPrompt }, ...messages], stream: true };
    if (effort !== 'auto') {
      if (providerId === 'deepseek') {
        body.thinking = { type: effort === 'off' ? 'disabled' : 'enabled' };
        if (effort !== 'off') body.reasoning_effort = effort === 'medium' ? 'high' : effort;
      } else if (effort !== 'off') {
        body.reasoning_effort = effort === 'max' ? 'high' : effort;
      }
    }
  }

  const startedAt = Date.now();
  const postJson = () => fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  let res = await postJson();
  if (!res.ok) {
    const errText = await res.text();
    // 部分兼容网关拒收 thinking / reasoning_effort（Gemini 写在 generationConfig.thinkingConfig），剥离后重试一次，与服务端行为对齐
    const sentThinking = Boolean(body.thinking || body.reasoning_effort || body.generationConfig?.thinkingConfig);
    if (res.status === 400 && sentThinking && /thinking|reasoning/i.test(errText)) {
      delete body.thinking;
      delete body.reasoning_effort;
      if (body.generationConfig) delete body.generationConfig.thinkingConfig;
      res = await postJson();
      if (!res.ok) {
        const retryText = await res.text();
        throw new Error(`上游 AI 响应 HTTP ${res.status}：${retryText.slice(0, 160)}`);
      }
    } else {
      throw new Error(`上游 AI 响应 HTTP ${res.status}：${errText.slice(0, 160)}`);
    }
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullText = '';

  while (true) {
    const { value, done } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: !done });
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.startsWith('data:')) {
        const raw = line.slice(5).trim();
        if (raw && raw !== '[DONE]') {
          let parsed;
          try {
            parsed = JSON.parse(raw);
          } catch {
            parsed = null;
          }
          if (parsed && (parsed.error || parsed.type === 'error')) {
            const errDetail = parsed.error?.message || parsed.error || parsed.message || 'AI 流式上游返回错误';
            throw new Error(String(typeof errDetail === 'string' ? errDetail : JSON.stringify(errDetail)).replace(/(Bearer\s+|sk-|AIza|key=)[^\s"']+/gi, '$1***').slice(0, 300));
          }
          let chunk = '';
          if (parsed) {
            if (protocol === 'gemini') {
              chunk = (parsed.candidates?.[0]?.content?.parts || []).map((pt) => pt.text || '').join('');
            } else if (protocol === 'anthropic') {
              chunk = parsed.type === 'content_block_delta' ? (parsed.delta?.text || '') : '';
            } else {
              chunk = parsed.choices?.[0]?.delta?.content || '';
            }
          }
          if (chunk) {
            fullText += chunk;
            if (onDelta) onDelta(chunk);
          }
        }
      }
      nl = buffer.indexOf('\n');
    }
    if (done) break;
  }

  if (!fullText.trim()) {
    throw new Error('AI 流式响应未返回有效内容');
  }

  return { text: fullText, model: aiConfig.model, provider: aiConfig.provider, latencyMs: Date.now() - startedAt };
}

/**
 * 浏览器直连探测目标 AI 服务连通性或拉取可用模型列表（纯浏览器离线模式使用）。
 * @param {object} aiConfig - 待探测 AI 配置。
 * @param {'test'|'models'} action - 探测连通或拉取模型列表。
 * @returns {Promise<object>} 探测结果或模型列表。
 */
export async function probeBrowserDirectAi(aiConfig, action = 'test') {
  const preset = OFFLINE_PROVIDER_PRESETS.find((p) => p.id === aiConfig.provider) || OFFLINE_PROVIDER_PRESETS[OFFLINE_PROVIDER_PRESETS.length - 1];
  const protocol = aiConfig.protocol || preset.protocol || 'openai';
  const cleanBase = String(aiConfig.baseUrl || preset.baseUrl || '').replace(/\/+$/, '');
  const startedAt = Date.now();

  if (action === 'models') {
    const headers = {};
    let url = `${cleanBase}/models`;
    if (protocol === 'gemini') {
      url = `${cleanBase}/models${aiConfig.apiKey ? `?key=${encodeURIComponent(aiConfig.apiKey)}` : ''}`;
    } else if (protocol === 'anthropic') {
      headers['anthropic-version'] = '2023-06-01';
      headers['anthropic-dangerous-direct-browser-access'] = 'true';
      if (aiConfig.apiKey) headers['x-api-key'] = aiConfig.apiKey;
      url = `${cleanBase}/v1/models`;
    } else if (aiConfig.apiKey) {
      headers.Authorization = `Bearer ${aiConfig.apiKey}`;
    }
    const res = await fetch(url, { headers });
    if (!res.ok) {
      return { ok: true, source: 'preset', models: preset.recommendedModels || [], error: `直连拉取返回 HTTP ${res.status}，已回退预设推荐` };
    }
    const json = await res.json();
    const list = Array.isArray(json.data)
      ? json.data.map((m) => m.id).filter(Boolean)
      : Array.isArray(json.models)
        ? json.models.map((m) => String(m.name || m.id || '').replace(/^models\//, '')).filter(Boolean)
        : [];
    return { ok: true, source: 'remote', models: [...new Set(list)] };
  }

  const out = await streamBrowserDirectAi(
    { ...aiConfig, _internalProbeLimit: 64, reasoningEffort: 'off' },
    { chartId: 'PING', aiPrompt: '请只回复 OK 两个字母。' },
    { version: 1 },
    {}
  );
  return { ok: true, latencyMs: Date.now() - startedAt, model: aiConfig.model, reply: out.text.slice(0, 60) || 'OK' };
}
