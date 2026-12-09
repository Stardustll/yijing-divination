#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { divine, exportChartHtml, getHexagramDetail, runSelfCheck } from './core/divine.mjs';
import { createDatabase, getDefaultDbPath } from './db/database.mjs';
import { interpretReading } from './ai/interpreter.mjs';
import { runStrategyOptimization } from './ai/optimizer.mjs';

const BOOL_FLAGS = new Set([
  'help',
  'selfcheck',
  'save',
  'ai',
  'allow-local-fallback',
  'optimize',
  'apply',
  'prefer-ai',
  'no-ai',
  'strategy-list'
]);

/**
 * 解析命令行参数为结构化键值对。
 *
 * @param {string[]} argv 命令行参数数组（不含 node 与脚本路径）
 * @returns {object} 解析后的参数对象
 */
function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') { opts.help = true; continue; }
    if (token === '--true-solar') { opts.useTrueSolarTime = true; continue; }
    if (token === '--no-true-solar') { opts.useTrueSolarTime = false; continue; }
    if (token === '-q' || token === '--question') { opts.question = argv[++i]; continue; }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx > 2) {
        opts[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        if (BOOL_FLAGS.has(key)) {
          opts[key] = true;
        } else {
          opts[key] = argv[++i];
        }
      }
    }
  }
  return opts;
}

/**
 * 打印 CLI 使用帮助文档。
 */
function printHelp() {
  console.log(`易学正统排盘与解卦命令行工具 (yijing-divination)

用法:
  node src/cli.mjs [选项]

排盘与经文查询选项:
  --mode <liuyao|meihua|zhouyi>         流派模式（默认遵循当前激活策略或 liuyao）
  --method <coins|dayan|time|numbers|text|manual>  起卦方式
  -q, --question <文本>                 占问事项（建议一事一问）
  --category <id>                       占问类别（wealth/career/marriage_male/marriage_female/exam/health/travel/missing/lawsuit/house/general）
  --datetime <ISO或YYYY-MM-DD HH:mm:ss> 起卦时间（默认当前东八区时间）
  --longitude <经度>                    起卦地东经（如 104.07 成都）
  --true-solar / --no-true-solar        开启或关闭真太阳时校正
  --day-boundary <zi_23|midnight_00>    子时换日口径（默认 zi_23）
  --lines <6,7,8,9,...>                 手动录爻（6位自初爻至上爻）
  --numbers <n1,n2[,n3]>                梅花数字起卦
  --text <词句>                         梅花汉字笔画起卦
  --omen <文本>                         梅花可选现场外应
  --month-branch <地支>                 古例回归覆盖月建（如 申）
  --day-ganzhi <干支>                   古例回归覆盖日辰（如 戊午）
  --seed <字符串>                       可选随机种子（用于复现实验）
  --format <text|json|prompt|html>      输出格式（默认 text）
  --out <路径>                          将输出结果写入文件
  --lookup <1..64或卦名>                查询指定《周易》卦象原文与静态纳甲
  --selfcheck                           运行天文历法、概率与六大古例内置自检

SQLite 卦簿、直连 AI 解卦与策略优化选项:
  --db <路径>                           指定 SQLite 数据库路径（默认 data/yijing.db 或 YIJING_DB_PATH）
  --save                                将排盘结果写入 SQLite 卦簿并遵循当前激活策略
  --ai                                  调用已激活 AI 服务直接解卦（可搭配 --chart-id 与 --follow-up 同盘追问）
  --follow-up <追问文本>                针对已有原盘 chartId 发起同盘追问（严守一事不二占）
  --allow-local-fallback                无外部 AI 配置时允许回退本地策略规则推演
  --verify <accurate|partial|inaccurate|pending>  记录本地验卦结果（须搭配 --chart-id）
  --chart-id <原盘编号>                 指定目标原盘编号（用于 --verify 或同盘 --ai 追问）
  --score <1..5>                        验卦准确度评分（1~5）
  --timing <early|exact|late|missed|na> 应期对照（偏早/吻合/偏晚/未应验/不适用）
  --tags <标签1,标签2>                  逗号分隔的反馈标签（如 用神准确,应期偏晚,忽视空破）
  --actual <实际发生事实>               记录实际应验事件
  --notes <用户复盘建议>                记录复盘备注
  --optimize                            基于本地验卦与反馈运行策略诊断优化
  --apply                               搭配 --optimize 立即创建并激活新策略版本
  --focus <优化诉求>                    搭配 --optimize 补充针对性关注点
  --no-ai                               搭配 --optimize 强制使用离线统计优化器
  --strategy-list                       列出 SQLite 中全部策略版本
  --strategy-rollback <id>              一键回滚/激活指定策略版本 ID
  -h, --help                            显示本帮助`);
}

/**
 * CLI 主入口函数：支持起卦排盘、64 卦经文查询、SQLite 持久化、直连 AI 解卦、本地验卦、策略演进回滚与内置自检。
 *
 * @param {string[]} [argv=process.argv.slice(2)] 命令行参数
 * @returns {Promise<void>}
 */
export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);

  if (args.help) {
    printHelp();
    return;
  }

  if (args.selfcheck) {
    const report = runSelfCheck();
    for (const item of report.checks) {
      console.log(`${item.ok ? '[PASS]' : '[FAIL]'} ${item.name} — ${item.detail}`);
    }
    console.log(`\n自检汇总：${report.passed}/${report.total} 通过`);
    if (!report.ok) process.exitCode = 1;
    return;
  }

  if (args.lookup) {
    const detail = getHexagramDetail(args.lookup);
    if (args.format === 'json') {
      console.log(JSON.stringify(detail, null, 2));
      return;
    }
    console.log(`${detail.unicode} 第${detail.number}卦 ${detail.fullName}（${detail.pinyin}） | ${detail.palace}宫·${detail.palaceElement}·${detail.palaceRank} | 世${detail.shiLine}应${detail.yingLine}`);
    console.log(`卦辞：${detail.guaci}`);
    console.log(`${detail.tuanzhuan}`);
    console.log(`${detail.daxiang}`);
    console.log(`白话：${detail.guaciPlain}\n`);
    for (let i = 5; i >= 0; i--) {
      const n = detail.staticNajia[i];
      console.log(`${n.label} [${n.liuqin}${n.ganzhi}${n.element}${n.isShi ? ' 世' : ''}${n.isYing ? ' 应' : ''}] ${n.yaoci}  ${n.xiaoxiang}`);
    }
    if (detail.yongLine) {
      console.log(`${detail.yongLine.label}：${detail.yongLine.yaoci}  ${detail.yongLine.xiaoxiang}`);
    }
    return;
  }

  const needsDb = Boolean(
    args.db
    || args.save
    || args.ai
    || args.verify
    || args.optimize
    || args['strategy-list']
    || args['strategy-rollback']
  );
  const db = needsDb ? createDatabase(args.db || getDefaultDbPath()) : null;

  try {
    // 1. 策略版本列表与回滚命令
    if (args['strategy-list']) {
      const versions = db.listStrategies();
      if (args.format === 'json') {
        console.log(JSON.stringify(versions, null, 2));
        return;
      }
      console.log(`策略版本清单（SQLite: ${db.dbPath}）：`);
      for (const s of versions) {
        const mark = s.isActive ? '[当前激活]' : '          ';
        console.log(`  ${mark} ID=${s.id} | v${s.version} | ${s.name} | 来源=${s.createdBy} | ${s.createdAt}`);
        if (s.changeSummary) console.log(`             摘要：${s.changeSummary}`);
      }
      return;
    }

    if (args['strategy-rollback']) {
      const targetId = Number(args['strategy-rollback']);
      const activated = db.activateStrategyVersion(targetId);
      if (args.format === 'json') {
        console.log(JSON.stringify(activated, null, 2));
        return;
      }
      console.log(`已回滚并激活策略：ID=${activated.id} · v${activated.version} · ${activated.name}`);
      return;
    }

    // 2. 本地验卦记录命令
    if (args.verify) {
      const chartId = args['chart-id'];
      if (!chartId) {
        throw new Error('使用 --verify 记录验卦时必须提供 --chart-id <原盘编号>');
      }
      const tags = args.tags
        ? String(args.tags).split(/[,，]/).map((s) => s.trim()).filter(Boolean)
        : [];
      const timingRaw = args.timing === 'on_time' ? 'exact' : (args.timing || 'na');
      const verification = db.upsertVerification(chartId, {
        outcome: args.verify,
        accuracyScore: args.score !== undefined ? Number(args.score) : null,
        timingMatch: timingRaw,
        actualEvent: args.actual || '',
        feedbackTags: tags,
        userNotes: args.notes || ''
      });
      const analytics = db.getVerificationAnalytics();
      if (args.format === 'json') {
        console.log(JSON.stringify({ verification, analytics, suggestOptimize: analytics.suggestOptimize }, null, 2));
        return;
      }
      console.log(`已保存验卦记录：${chartId} -> 结论=${verification.outcome}，评分=${verification.accuracyScore ?? '-'}，应期=${verification.timingMatch}`);
      if (verification.feedbackTags.length) {
        console.log(`反馈标签：${verification.feedbackTags.join('、')}`);
      }
      if (analytics.suggestOptimize) {
        console.log('提示：已积累有效验卦偏差信号，可运行 `node src/cli.mjs --optimize` 生成策略针对性优化提案。');
      }
      return;
    }

    // 3. 基于本地验卦与反馈运行策略自优化命令
    if (args.optimize) {
      const result = await runStrategyOptimization(db, {
        triggerType: 'cli',
        apply: Boolean(args.apply),
        preferAi: !args['no-ai'],
        focusNote: args.focus || ''
      });
      if (args.format === 'json') {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      if (!result.ok) {
        console.log(result.message);
        return;
      }
      console.log(`优化引擎：${result.analyzerMode} | 提案 ID=${result.run.id} | 状态=${result.run.status}`);
      console.log(result.run.diagnosisMarkdown);
      if (result.run.diff.length > 0) {
        console.log('\n字段级变更预览：');
        for (const d of result.run.diff) {
          console.log(`  - ${d.label} (${d.path}): ${JSON.stringify(d.before)} -> ${JSON.stringify(d.after)}`);
        }
      }
      if (result.appliedStrategy) {
        console.log(`\n已立即生效新策略：ID=${result.appliedStrategy.id} · v${result.appliedStrategy.version} · ${result.appliedStrategy.name}`);
      } else {
        console.log('\n提案已保存为待审阅状态，传入 --apply 可直接生效，或在 Web 工作台「策略演进」中审阅采纳。');
      }
      return;
    }

    // 4. 针对已有原盘 chartId 直接发起 AI 解卦或同盘追问（不重新起卦）
    if (args.ai && args['chart-id'] && !args.mode && !args.method && !args.lines && !args.numbers && !args.text) {
      const aiResult = await interpretReading(db, {
        chartId: args['chart-id'],
        followUpQuestion: args['follow-up'] || '',
        allowLocalFallback: Boolean(args['allow-local-fallback']),
        stream: false
      });
      if (args.format === 'json') {
        console.log(JSON.stringify(aiResult, null, 2));
        return;
      }
      const ctxLabel = aiResult.contextWindow >= 1048576
        ? `${Math.round(aiResult.contextWindow / 1048576)}M`
        : `${Math.round(aiResult.contextWindow / 1024)}K`;
      console.log(`【AI 同盘解卦】原盘 ${aiResult.chartId} | 模型=${aiResult.provider}/${aiResult.model} | 上下文=${ctxLabel} | 思考深度=${aiResult.reasoningEffort} | 策略 v${aiResult.strategyVersion?.version ?? 1} | 耗时 ${aiResult.latencyMs}ms`);
      console.log(aiResult.interpretation.content);
      return;
    }

    // 5. 常规排盘流程（开启 --save / --ai 时自动遵循 SQLite 当前激活策略并持久化）
    const ganzhiOverride = args['month-branch'] || args['day-ganzhi']
      ? { monthBranch: args['month-branch'], dayGanZhi: args['day-ganzhi'] }
      : undefined;
    const activeStrategy = db ? db.getActiveStrategy() : undefined;

    const chart = divine({
      mode: args.mode,
      method: args.method,
      question: args.question,
      category: args.category,
      datetime: args.datetime,
      longitude: args.longitude !== undefined ? Number(args.longitude) : undefined,
      useTrueSolarTime: args.useTrueSolarTime,
      dayBoundary: args['day-boundary'],
      lines: args.lines,
      numbers: args.numbers,
      text: args.text,
      externalOmen: args.omen,
      ganzhiOverride,
      seed: args.seed,
      strategy: activeStrategy
    });

    if (db && (args.save || args.ai)) {
      db.saveReading(chart, activeStrategy?.id ?? null);
    }

    let aiResult = null;
    if (args.ai) {
      aiResult = await interpretReading(db, {
        chartId: chart.chartId,
        chart,
        followUpQuestion: args['follow-up'] || '',
        allowLocalFallback: Boolean(args['allow-local-fallback']),
        stream: false
      });
    }

    const format = args.format || 'text';
    let output;
    if (format === 'json') {
      output = JSON.stringify(aiResult ? { ...chart, saved: true, aiReading: aiResult } : (args.save ? { ...chart, saved: true } : chart), null, 2);
    } else if (format === 'prompt') {
      output = chart.aiPrompt;
    } else if (format === 'html') {
      output = exportChartHtml(chart, { interpretations: aiResult?.history || [] });
    } else {
      output = chart.textChart;
      if (args.save && !aiResult) {
        output += `\n\n[已存入 SQLite 卦簿：${chart.chartId}（${db.dbPath}）]`;
      }
      if (aiResult) {
        const ctxLabel = aiResult.contextWindow >= 1048576
          ? `${Math.round(aiResult.contextWindow / 1048576)}M`
          : `${Math.round(aiResult.contextWindow / 1024)}K`;
        output += `\n\n══════════════════════════════════════════════════════════════\n【AI 深度解卦】（${aiResult.provider}/${aiResult.model} · 上下文 ${ctxLabel} · 思考深度 ${aiResult.reasoningEffort} · 策略 v${aiResult.strategyVersion?.version ?? 1} · ${aiResult.latencyMs}ms）\n${aiResult.interpretation.content}`;
      }
    }

    if (args.out) {
      writeFileSync(args.out, output, 'utf8');
      console.log(`已写入文件：${args.out}`);
    } else {
      console.log(output);
    }
  } finally {
    db?.close();
  }
}

const isDirectRun = Boolean(process.argv[1]) && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isDirectRun) {
  main().catch((err) => {
    console.error(`执行失败：${err.message || err}`);
    process.exitCode = 1;
  });
}
