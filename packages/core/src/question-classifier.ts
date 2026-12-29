/**
 * 轻量占问分类与清晰度检查入口：只依赖占问类别名称索引，不加载排盘引擎（BCP-04）。
 */
import categoriesData from './data/yongshen-categories.json';
import type {
  DivinationMode,
  QuestionClarityReport,
  QuestionClassification,
  YongshenCategory
} from './types';

const CATEGORIES = categoriesData as unknown as YongshenCategory[];
const CATEGORY_MAP = new Map<string, YongshenCategory>(CATEGORIES.map((c) => [c.id, c]));

interface CategoryScoringRule {
  id: string;
  primary: RegExp[];
  secondary?: RegExp[];
  exclude?: RegExp[];
}

const CATEGORY_SCORING_RULES: CategoryScoringRule[] = [
  {
    id: 'lawsuit',
    primary: [/(官司|诉讼|词讼|起诉|仲裁|法院|判决|法律纠纷|官非|开庭)/g],
    secondary: [/(律师|维权|赔偿|被告|原告|纠纷)/g]
  },
  {
    id: 'document',
    primary: [/(签合同|合同|协议|签证|护照|审批|批复|办证|证件|执照|论文|版权|著作权)/g],
    secondary: [/(文书|申请材料|盖章|备案|资质申报)/g],
    exclude: [/(不问合同|不算签约)/]
  },
  {
    id: 'competition',
    primary: [/(比赛|竞赛|竞标|招投标|投标|评比|选拔|竞技|决赛|夺冠)/g],
    secondary: [/(胜负|名次|对手|胜算|中标|竞争名额)/g]
  },
  {
    id: 'fertility',
    primary: [/(求子|备孕|怀孕|孕产|产检|生娃|胎象|宠物|小猫|小狗|猫狗)/g],
    secondary: [/(孩子成长|宝宝|生育|养宠)/g],
    exclude: [/(考试|高考|中考|考研|生病|看病|住院|发烧|病情|走失|丢了)/]
  },
  {
    id: 'missing',
    primary: [/(失物|丢了|丢失|遗失|找回|寻人|走失|逃仆|行人归期|失窃|被盗|下落)/g],
    secondary: [/(找不到|归来|什么时候回来|偷了|丢掉)/g]
  },
  {
    id: 'health',
    primary: [/(占病|看病|生病|健康|疾病|住院|手术|康复|吃药|医药|体检|近病|久病|发烧|病情)/g],
    secondary: [/(身体状况|症状|医院|检查结果|恢复|治疗)/g],
    exclude: [/(不问健康|不算病)/]
  },
  {
    id: 'exam',
    primary: [/(考试|高考|中考|考研|考公|公务员|笔试|面试|复试|考核|考证|录取|金榜)/g],
    secondary: [/(成绩|分数|学业|升学|职称|评审|上岸)/g]
  },
  {
    id: 'house',
    primary: [/(买房|置业|租房|房产|房屋|家宅|搬家|迁居|装修|阳宅|看房|卖房)/g],
    secondary: [/(房子|住房|房东|小区|风水|入宅)/g]
  },
  {
    id: 'travel',
    primary: [/(出行|出差|旅游|出国|远行|自驾|航班|高铁|航程|交通平安)/g],
    secondary: [/(出发|路途|旅途|途中)/g]
  },
  {
    id: 'wealth',
    primary: [/(求财|财运|赚钱|发财|收益|盈利|生意|投资|理财|股票|基金|经商|借贷|欠款|回款|涨薪|加薪)/g],
    secondary: [/(资金|报酬|收入|赚钱吗|合作求财)/g],
    exclude: [/(不问求财|不为赚钱|不谈钱|不问财运)/]
  },
  {
    id: 'cooperation',
    primary: [/(合伙|商务合作|合作洽谈|签约合作|团队协作|人际关系|谈判|贵人相助)/g],
    secondary: [/(伙伴|搭档|对接|客户|共事|人脉)/g]
  },
  {
    id: 'career',
    primary: [/(事业|仕途|求职|找工作|升职|升迁|跳槽|辞职|官运|调岗|工作变动|提拔|入职)/g],
    secondary: [/(工作|职场|领导|晋升|前程|发展)/g],
    exclude: [/(不问工作|不问事业)/]
  },
  {
    id: 'marriage_male',
    primary: [/(男占.*(婚|恋|缘|复合|桃花|感情|分手|挽回|相亲|脱单)|娶妻|找女友|(?:女朋友|老婆|妻子).*(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚)|(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚).*(?:女朋友|老婆|妻子))/g],
    secondary: [/(女方家|媳妇)/g]
  },
  {
    id: 'marriage_female',
    primary: [/(女占.*(婚|恋|缘|复合|桃花|感情|分手|挽回|相亲|脱单)|嫁人|找男友|(?:男朋友|老公|丈夫).*(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚)|(感情|婚姻|复合|分手|挽回|吵架|冷战|结婚|离婚).*(?:男朋友|老公|丈夫))/g],
    secondary: [/(男方家|婆家)/g]
  },
  {
    id: 'relationship',
    primary: [/(感情走势|恋爱|脱单|相亲|复合|分手|挽回|暗恋|暧昧|姻缘|婚姻|桃花)/g],
    secondary: [/(双方感情|对方心意|亲密关系)/g]
  }
];

/**
 * 基于多关键词加权与否定语境扣分对自然语言占问进行确定性分类，输出推荐分类、置信度与候选项。
 *
 * @param question 占问描述文本
 * @returns 分类诊断结果
 */
export function classifyQuestion(question?: string | null): QuestionClassification {
  const q = String(question || '').trim();
  if (!q) {
    return { categoryId: 'general', categoryName: '综合占问', confidence: 'low', score: 0, candidates: [] };
  }

  const scored: Array<{ id: string; name: string; score: number }> = [];
  for (const rule of CATEGORY_SCORING_RULES) {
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
    if (score > 0) {
      const catMeta = CATEGORY_MAP.get(rule.id);
      scored.push({
        id: rule.id,
        name: catMeta ? catMeta.name : rule.id,
        score: Math.round(score * 10) / 10
      });
    }
  }

  const hasGenderedMarriage = scored.some((s) => s.id === 'marriage_male' || s.id === 'marriage_female');
  const filtered = hasGenderedMarriage ? scored.filter((s) => s.id !== 'relationship') : scored;
  filtered.sort((a, b) => b.score - a.score);
  const best = filtered[0];
  if (!best || best.score < 2) {
    return { categoryId: 'general', categoryName: '综合占问', confidence: 'low', score: best?.score || 0, candidates: filtered.slice(0, 3) };
  }
  const secondScore = filtered[1]?.score || 0;
  const confidence = best.score >= 3 && (best.score - secondScore >= 1.5 || secondScore === 0) ? 'high' : 'medium';
  return {
    categoryId: best.id,
    categoryName: best.name,
    confidence,
    score: best.score,
    candidates: filtered.slice(0, 3)
  };
}

/**
 * 依据古礼「一事一问、不义不占」原则检查占问文本是否过短模糊或夹杂多个独立事项。
 *
 * @param question 占问描述文本
 * @param mode 可选流派（用于生成贴合流派术语的清晰度提示文案）
 * @returns 清晰度诊断结果
 */
export function inspectQuestionClarity(
  question?: string | null,
  mode?: DivinationMode
): QuestionClarityReport {
  const q = String(question || '').trim();
  const reasons: string[] = [];
  const isTooVague = !q || q.length < 4 || /^(算一?卦|测一?下|测运势|看运势|算命|帮我算一卦|最近运气|综合运势)$/.test(q);
  if (isTooVague) {
    reasons.push('问事偏宽泛，建议补明具体事项、主体（自占/代占）与大致时间窗口（如“本月”“今年秋季”）。');
  }

  const multiConnector = /(顺便|另外再|还有一件事|同时问|再帮我看看)/.test(q);
  const { candidates } = classifyQuestion(q);
  const hasCompetingTopic = candidates.length >= 2
    && candidates[1].score >= 3
    && candidates[0].score < candidates[1].score * 2;
  const hasMultipleTopics = multiConnector || hasCompetingTopic;
  if (multiConnector) {
    reasons.push('检测到问句疑似包含多件独立事项，依古礼「一事不二占」，建议拆分为一问一卦以保取用专一。');
  } else if (hasCompetingTopic) {
    const focusHint = mode === 'meihua'
      ? '以便锁定体用与占问主线'
      : mode === 'zhouyi'
        ? '以便聚焦卦爻辞意'
        : '以便精准取用神';
    reasons.push(`问句同时涉及「${candidates[0].name}」与「${candidates[1].name}」，请确认最核心主诉${focusHint}。`);
  }

  return { needsClarification: reasons.length > 0, isTooVague, hasMultipleTopics, reasons };
}

/**
 * 在用户未显式指定占问分类时，从自然语言占问文本中辅助识别精确分类 ID（未匹配或低置信度则保持 general）。
 *
 * @param question 占问描述文本
 * @returns 推断出的分类 ID
 */
export function inferCategoryFromQuestion(question?: string | null): string {
  const res = classifyQuestion(question);
  return res.confidence === 'high' || res.confidence === 'medium' ? res.categoryId : 'general';
}
