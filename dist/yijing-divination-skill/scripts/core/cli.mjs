#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePasswordStrength } from './auth/auth.mjs';
import { divine, exportChartHtml, getHexagramDetail, runSelfCheck } from './core/divine.mjs';
import { createDatabase, getDefaultDbPath } from './db/database.mjs';
import { interpretReading } from './ai/interpreter.mjs';
import {
  createManualStrategyProposal,
  rollbackOptimizationProposal,
  runStrategyOptimization
} from './ai/optimizer.mjs';
import { syncLocalDbWithRemote } from './sync/sync-engine.mjs';
import {
  detectHarnesses,
  installSkillToHarnesses,
  uninstallSkillFromHarness
} from './installer/harness-installer.mjs';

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
  'strategy-list',
  'propose-only',
  'proposals',
  'detect-harnesses',
  'sync-status',
  'sync-run',
  'no-selfcheck',
  'sync-ai-keys',
  'list-users',
  'list-pending-users',
  'no-auto-approve',
  'disable-login-gate',
  'set-access-policy',
  'list-access-codes'
]);

const OPTIONAL_VALUE_FLAGS = new Set([
  'install-skill',
  'uninstall-skill',
  'audit-logs',
  'backup',
  'create-invite',
  'create-access-code'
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
    if (token === '--create-admin') {
      opts['create-admin'] = argv[++i];
      if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
        opts['create-admin-password'] = argv[++i];
      }
      continue;
    }
    if (token === '--reset-password') {
      opts['reset-password'] = argv[++i];
      if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
        opts['reset-password-value'] = argv[++i];
      }
      continue;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx > 2) {
        opts[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        if (BOOL_FLAGS.has(key)) {
          opts[key] = true;
        } else if (OPTIONAL_VALUE_FLAGS.has(key)) {
          const next = argv[i + 1];
          opts[key] = next && !next.startsWith('-') ? argv[++i] : true;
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
  --category <id>                       占问类别（wealth/career/relationship/marriage_male/marriage_female/cooperation/document/exam/health/fertility/travel/missing/competition/lawsuit/house/general/custom）
  --custom-category <名称>              配合 --category custom 使用，指定自定义事类名称
  --yongshen <主用神>                   显式覆写六爻主用神（世爻/应爻/父母/兄弟/官鬼/妻财/子孙）
  --subject <self|parent|spouse_wife|spouse_husband|child|sibling|other>  六爻代占对象（默认自占，未指定时自动从问事识别亲属代占）
  --illness <acute|chronic>             占病近久标注（近病 acute / 久病 chronic）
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
  --strategy-tune <JSON|@文件路径>       无需验卦手动微调策略（支持 --name / --summary / --rationale / --propose-only）
  --proposals                           列出与搜索策略优化提案（支持 --search / --status / --source / --limit / --format json）
  --proposal-rollback <id>              按提案 ID 原子撤回已生效提案并恢复原策略版本

本机 Harness Skill 安装与云端双向同步选项:
  --detect-harnesses                    探测本机常用 AI Harness 目录与 Skill 安装状态
  --install-skill [targets]             一键安装 Skill（默认 detected，支持 all 或逗号分隔 ID）
  --custom-dir <目录路径>               搭配 --install-skill / --uninstall-skill 指定自定义目录
  --no-selfcheck                        搭配 --install-skill 跳过安装后独立 --selfcheck
  --uninstall-skill [targetId]          从指定 Harness（或搭配 --custom-dir）卸载 Skill
  --sync-status                         查看本地 SQLite 与远程账号服务器连接和同步状态
  --sync-run                            立即执行一次本地 SQLite ↔ 远程账号服务器双向同步
  --sync-ai-keys                        兼容旧参数；AI Key 现在默认随同步传输
  --create-admin <username> <password>  在 SQLite 中创建新的管理员账号（可搭配 --email / --display-name）
  --promote-admin <username>            将已有用户提升为活跃管理员账号
  --list-users                          列出数据库账号清单（支持 --role / --status / --search / --limit / --format json）
  --reset-password <account> <password> 应急重置指定账号密码并强踢其全部会话（支持用户名或邮箱）
  --approve-user <account>              通过待审核或被驳回账号（可搭配 --note）
  --disable-user / --enable-user <acct> 禁用（同时踢出会话）或重新启用指定账号
  --create-invite [count]               生成邀请码（支持 --prefix / --role / --max-uses / --expires-days / --bound-email / --note / --no-auto-approve）
  --list-pending-users                  列出当前待审核注册账号列表（支持 --format json）
  --audit-logs [limit]                  查询安全审计日志（支持 --action / --actor / --status / --search / --limit / --format json）
  --disable-login-gate                  应急一键关闭「必须登录才能访问网站」门禁（防锁死恢复）
  --set-access-policy                   调整门禁策略（须至少搭配 --require-login <on|off> / --allow-access-code <on|off> / --session-hours <1..720>）
  --create-access-code [count]          签发网站访问码（支持 --prefix / --max-uses / --expires-days / --session-hours / --note）
  --list-access-codes                   列出网站访问码列表（支持 --status / --search / --limit / --format json）
  --revoke-access-code <code|id>        立即吊销指定访问码并踢出其全部活跃访客会话与临时数据
  --backup [文件路径]                    导出全站脱敏 JSON 备份（绝不含密码哈希、会话令牌与明文 API 密钥，可搭配 --out）
  -h, --help                            显示本帮助`);
}

/**
 * CLI 主入口函数：支持起卦排盘、64 卦经文查询、SQLite 持久化、直连 AI 解卦、本地验卦、策略演进回滚、本机 Harness Skill 安装与云同步。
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

  if (args['detect-harnesses']) {
    const report = detectHarnesses({ cwd: process.cwd() });
    if (args.format === 'json') {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(`本机 AI Harness 探测结果（平台: ${report.platform}，Skill: ${report.skillName}）：`);
    for (const h of report.harnesses) {
      const status = h.installed ? '[已安装]' : (h.detected ? '[已检测]' : '[未检测]');
      console.log(`  ${status} ${h.id} · ${h.name} -> ${h.installedPath}`);
    }
    return;
  }

  if (args['install-skill']) {
    const customDir = String(args['custom-dir'] || '').trim();
    const rawTargets = typeof args['install-skill'] === 'string'
      ? args['install-skill'].split(',').map((s) => s.trim()).filter(Boolean)
      : (customDir ? undefined : ['detected']);
    const result = installSkillToHarnesses({
      targets: rawTargets,
      customDir,
      cwd: process.cwd(),
      runSelfcheck: !args['no-selfcheck']
    });
    if (args.format === 'json') {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Skill 安装完成：成功 ${result.installedCount} 项，失败 ${result.failedCount} 项`);
      for (const r of result.results) {
        const badge = r.ok ? (r.selfcheckPassed ? '[PASS·自检通过]' : '[PASS]') : '[FAIL]';
        console.log(`  ${badge} ${r.id} (${r.name}) -> ${r.targetPath || '-'}${r.error ? ` | ${r.error}` : ''}`);
      }
      if (result.error) console.log(`提示：${result.error}`);
    }
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (args['uninstall-skill']) {
    const targetId = typeof args['uninstall-skill'] === 'string' ? args['uninstall-skill'] : '';
    const customDir = String(args['custom-dir'] || '').trim();
    const result = uninstallSkillFromHarness({ targetId, customDir, cwd: process.cwd() });
    if (args.format === 'json') {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(result.removed
      ? `已卸载 Skill：${result.id} -> ${result.targetPath}`
      : `目标目录未安装 Skill，无需卸载：${result.targetPath}`);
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
    || args['strategy-tune']
    || args.proposals
    || args['proposal-rollback']
    || args['sync-status']
    || args['sync-run']
    || args['create-admin']
    || args['promote-admin']
    || args['list-users']
    || args['reset-password']
    || args['approve-user']
    || args['disable-user']
    || args['enable-user']
    || args['create-invite']
    || args['list-pending-users']
    || args['disable-login-gate']
    || args['set-access-policy']
    || args['create-access-code']
    || args['list-access-codes']
    || args['revoke-access-code']
    || args['audit-logs']
    || args.backup
  );
  const db = needsDb ? createDatabase(args.db || getDefaultDbPath()) : null;

  try {
    // -1. 管理员账号创建与提权运维命令
    if (args['create-admin']) {
      const username = String(args['create-admin'] || '').trim();
      const password = String(args['create-admin-password'] || args.password || '');
      if (!username || !password) {
        throw new Error('用法：node src/cli.mjs --create-admin <username> <password> [--email <邮箱>] [--display-name <昵称>]');
      }
      const passwordError = validatePasswordStrength(password);
      if (passwordError) {
        throw new Error(passwordError);
      }
      const user = db.adminCreateUser({
        username,
        password,
        email: args.email || null,
        displayName: args['display-name'] || username,
        role: 'admin',
        status: 'active'
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, user }, null, 2));
        return;
      }
      console.log(`已创建管理员账号：@${user.username}（${user.displayName}，ID=${user.id}，角色=${user.role}，SQLite=${db.dbPath}）`);
      return;
    }

    if (args['promote-admin']) {
      const account = String(args['promote-admin'] || '').trim();
      const found = db.findUserByAccount(account);
      if (!found) {
        throw new Error(`未找到用户账号: ${account}`);
      }
      const user = db.adminUpdateUser(found.id, { role: 'admin', status: 'active' });
      db.recordAuditLog({
        actorUsername: 'cli',
        action: 'admin.user_update',
        targetType: 'user',
        targetId: user.id,
        detail: { username: user.username, role: 'admin', status: 'active', source: 'cli' }
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, user }, null, 2));
        return;
      }
      console.log(`已将用户 @${user.username}（${user.displayName}）提升为活跃管理员（SQLite=${db.dbPath}）`);
      return;
    }

    if (args['list-users']) {
      const result = db.queryUsersAdmin({
        role: args.role || undefined,
        status: args.status || undefined,
        search: args.search || undefined,
        sortBy: args.sort || 'role_created',
        limit: args.limit ? Number(args.limit) : undefined,
        offset: args.offset ? Number(args.offset) : 0
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, dbPath: db.dbPath, ...result }, null, 2));
        return;
      }
      console.log(`账号列表（共 ${result.total} 位 | 活跃 ${result.statusCounts.active} · 待审 ${result.statusCounts.pending} · 禁用 ${result.statusCounts.disabled} | SQLite: ${db.dbPath}）：`);
      for (const u of result.items) {
        console.log(`  - @${u.username}（${u.displayName}）[${u.role}/${u.status}] | 邮箱=${u.email || '-'} | 卦录=${u.readingsCount} | 在线设备=${u.activeSessionsCount} | 登录=${u.loginCount}次`);
      }
      return;
    }

    if (args['reset-password']) {
      const account = String(args['reset-password'] || '').trim();
      const newPassword = String(args['reset-password-value'] || args.password || '');
      if (!account || !newPassword) {
        throw new Error('用法：node src/cli.mjs --reset-password <用户名或邮箱> <新密码>');
      }
      const found = db.findUserByAccount(account);
      if (!found) {
        throw new Error(`未找到用户账号: ${account}`);
      }
      const user = db.adminUpdateUser(found.id, { resetPassword: newPassword });
      db.recordAuditLog({
        actorUsername: 'cli',
        action: 'admin.user_update',
        targetType: 'user',
        targetId: user.id,
        detail: { username: user.username, passwordReset: true, source: 'cli' }
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, user, sessionsRevoked: true }, null, 2));
        return;
      }
      console.log(`已重置账号 @${user.username}（${user.displayName}）的登录密码，并清空其全部活跃会话（SQLite=${db.dbPath}）`);
      return;
    }

    if (args['approve-user']) {
      const account = String(args['approve-user'] || '').trim();
      const found = db.findUserByAccount(account);
      if (!found) {
        throw new Error(`未找到用户账号: ${account}`);
      }
      const user = db.adminApproveUser(found.id, { reviewNote: args.note || '' });
      db.recordAuditLog({
        actorUsername: 'cli',
        action: 'admin.user_approve',
        targetType: 'user',
        targetId: user.id,
        detail: { username: user.username, reviewNote: user.reviewNote, source: 'cli' }
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, user }, null, 2));
        return;
      }
      console.log(`已审核通过账号 @${user.username}（${user.displayName}）（SQLite=${db.dbPath}）`);
      return;
    }

    if (args['disable-user'] || args['enable-user']) {
      const nextStatus = args['disable-user'] ? 'disabled' : 'active';
      const account = String(args['disable-user'] || args['enable-user'] || '').trim();
      const found = db.findUserByAccount(account);
      if (!found) {
        throw new Error(`未找到用户账号: ${account}`);
      }
      const user = db.adminUpdateUser(found.id, { status: nextStatus });
      db.recordAuditLog({
        actorUsername: 'cli',
        action: 'admin.user_update',
        targetType: 'user',
        targetId: user.id,
        detail: { username: user.username, status: nextStatus, source: 'cli' }
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, user }, null, 2));
        return;
      }
      console.log(`已${nextStatus === 'disabled' ? '禁用' : '启用'}账号 @${user.username}（${user.displayName}）（SQLite=${db.dbPath}）`);
      return;
    }

    if (args['create-invite']) {
      const countArg = typeof args['create-invite'] === 'string' && /^\d+$/.test(args['create-invite'])
        ? Number(args['create-invite'])
        : (args.count ? Number(args.count) : 1);
      const items = db.createInvitations({
        createdBy: 'cli',
        createdByRole: 'admin',
        count: countArg,
        prefix: args.prefix || 'YJ',
        role: args.role || 'user',
        autoApprove: !args['no-auto-approve'],
        maxUses: args['max-uses'] !== undefined ? Number(args['max-uses']) : 1,
        expiresInDays: args['expires-days'] !== undefined ? Number(args['expires-days']) : null,
        boundEmail: args['bound-email'] || null,
        note: args.note || ''
      });
      db.recordAuditLog({
        actorUsername: 'cli',
        action: 'invite.create',
        targetType: 'invitation',
        targetId: items[0]?.id || null,
        detail: { count: items.length, codes: items.map((i) => i.code), source: 'cli' }
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, items, invite: items[0] }, null, 2));
        return;
      }
      console.log(`已生成 ${items.length} 个邀请码（SQLite=${db.dbPath}）：`);
      for (const inv of items) {
        const expText = inv.expiresAt ? `有效期至 ${inv.expiresAt}` : '永久有效';
        const usesText = inv.maxUses === 0 ? '不限次数' : `最多 ${inv.maxUses} 次`;
        console.log(`  - ${inv.code} | 角色=${inv.role} | ${inv.autoApprove ? '免审直通' : '需审核'} | ${usesText} | ${expText}`);
      }
      return;
    }

    if (args['disable-login-gate']) {
      const policy = db.updateAuthPolicy({ requireLoginToAccess: false });
      db.recordAuditLog({
        actorUsername: 'cli',
        action: 'admin.settings_update',
        targetType: 'settings',
        targetId: 'auth_policy',
        detail: { requireLoginToAccess: false, source: 'cli_disable_login_gate' }
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, dbPath: db.dbPath, policy }, null, 2));
        return;
      }
      console.log(`已关闭强制登录访问门禁（requireLoginToAccess=false | SQLite=${db.dbPath}）`);
      return;
    }

    if (args['set-access-policy']) {
      const patch = {};
      const parseSwitch = (val, flagName) => {
        if (val === undefined) return undefined;
        const text = String(val).trim().toLowerCase();
        if (['on', 'true', '1', 'yes'].includes(text)) return true;
        if (['off', 'false', '0', 'no'].includes(text)) return false;
        throw new Error(`参数 ${flagName} 仅支持 on/off 或 true/false（当前为 ${val}）`);
      };
      const reqLogin = parseSwitch(args['require-login'], '--require-login');
      const allowCode = parseSwitch(args['allow-access-code'], '--allow-access-code');
      if (reqLogin !== undefined) patch.requireLoginToAccess = reqLogin;
      if (allowCode !== undefined) patch.allowAccessCode = allowCode;
      if (args['session-hours'] !== undefined) {
        patch.accessCodeSessionHours = Number(args['session-hours']);
      }
      if (Object.keys(patch).length === 0) {
        throw new Error('用法：node src/cli.mjs --set-access-policy [--require-login <on|off>] [--allow-access-code <on|off>] [--session-hours <1..720>]');
      }
      const policy = db.updateAuthPolicy(patch);
      db.recordAuditLog({
        actorUsername: 'cli',
        action: 'admin.settings_update',
        targetType: 'settings',
        targetId: 'auth_policy',
        detail: { ...patch, source: 'cli' }
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, dbPath: db.dbPath, policy }, null, 2));
        return;
      }
      console.log(`已更新门禁策略（SQLite=${db.dbPath}）：强制登录=${policy.requireLoginToAccess ? '开启' : '关闭'} | 访问码=${policy.allowAccessCode ? '允许' : '关闭'} | 默认时长=${policy.accessCodeSessionHours}小时`);
      return;
    }

    if (args['create-access-code']) {
      const countArg = typeof args['create-access-code'] === 'string' && /^\d+$/.test(args['create-access-code'])
        ? Number(args['create-access-code'])
        : (args.count ? Number(args.count) : 1);
      const items = db.createAccessCodes({
        createdBy: 'cli',
        count: countArg,
        prefix: args.prefix || 'AC',
        maxUses: args['max-uses'] !== undefined ? Number(args['max-uses']) : 1,
        expiresInDays: args['expires-days'] !== undefined ? Number(args['expires-days']) : null,
        sessionHours: args['session-hours'] !== undefined ? Number(args['session-hours']) : undefined,
        note: args.note || ''
      });
      db.recordAuditLog({
        actorUsername: 'cli',
        action: 'access_code.create',
        targetType: 'access_code',
        targetId: items[0]?.id || null,
        detail: { count: items.length, codes: items.map((i) => i.code), source: 'cli' }
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, items, accessCode: items[0] }, null, 2));
        return;
      }
      console.log(`已签发 ${items.length} 个网站访问码（SQLite=${db.dbPath}）：`);
      for (const ac of items) {
        const expText = ac.expiresAt ? `有效期至 ${ac.expiresAt}` : '永久有效';
        const usesText = ac.maxUses === 0 ? '不限次数' : `最多 ${ac.maxUses} 次`;
        console.log(`  - ${ac.code} | ${usesText} | 单次 ${ac.sessionHours} 小时 | ${expText}`);
      }
      return;
    }

    if (args['list-access-codes']) {
      const result = db.listAccessCodesAdmin({
        status: args.status || undefined,
        search: args.search || undefined,
        limit: args.limit ? Number(args.limit) : 50
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, dbPath: db.dbPath, ...result }, null, 2));
        return;
      }
      console.log(`网站访问码清单（共 ${result.total} 条 | SQLite: ${db.dbPath}）：`);
      for (const ac of result.items) {
        const uses = ac.maxUses === 0 ? `${ac.usedCount}/不限` : `${ac.usedCount}/${ac.maxUses}`;
        console.log(`  - ${ac.code} (ID=${ac.id}) | 状态=${ac.effectiveStatus} | 核销=${uses} | 时长=${ac.sessionHours}h | 备注=${ac.note || '-'}`);
      }
      return;
    }

    if (args['revoke-access-code']) {
      const target = String(args['revoke-access-code'] || '').trim();
      if (!target) {
        throw new Error('用法：node src/cli.mjs --revoke-access-code <访问码或ID>');
      }
      const listed = db.listAccessCodesAdmin({ limit: 500 });
      const upperTarget = target.toUpperCase();
      const found = listed.items.find((item) => item.id === target || item.code.toUpperCase() === upperTarget);
      if (!found) {
        throw new Error(`未找到匹配的访问码或 ID: ${target}`);
      }
      const updated = db.updateAccessCodeAdmin(found.id, { status: 'revoked' });
      db.recordAuditLog({
        actorUsername: 'cli',
        action: 'access_code.revoke',
        targetType: 'access_code',
        targetId: updated.id,
        detail: { code: updated.code, source: 'cli' }
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, dbPath: db.dbPath, accessCode: updated }, null, 2));
        return;
      }
      console.log(`已吊销访问码 ${updated.code}（ID=${updated.id}），并已清理活跃访客会话（SQLite=${db.dbPath}）`);
      return;
    }

    if (args['list-pending-users']) {
      const result = db.listReviewsAdmin({ status: 'pending', search: args.search || '' });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, dbPath: db.dbPath, ...result }, null, 2));
        return;
      }
      console.log(`待审核注册申请（共 ${result.pendingCount} 条 | SQLite: ${db.dbPath}）：`);
      if (result.items.length === 0) {
        console.log('  （当前无待审核申请）');
        return;
      }
      for (const u of result.items) {
        console.log(`  - @${u.username}（${u.displayName}，ID=${u.id}）| 邮箱=${u.email || '-'} | 邀请码=${u.inviteCode || '-'} | 提交=${u.createdAt}`);
        if (u.registerNote) console.log(`    申请说明：${u.registerNote}`);
      }
      return;
    }

    if (args['audit-logs']) {
      const limitArg = typeof args['audit-logs'] === 'string' && /^\d+$/.test(args['audit-logs'])
        ? Number(args['audit-logs'])
        : (args.limit ? Number(args.limit) : 50);
      const result = db.listAuditLogs({
        action: args.action || undefined,
        actor: args.actor || undefined,
        status: args.status || undefined,
        search: args.search || undefined,
        limit: limitArg,
        offset: args.offset ? Number(args.offset) : 0
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, dbPath: db.dbPath, ...result }, null, 2));
        return;
      }
      console.log(`安全审计日志（共 ${result.total} 条，展示最近 ${result.items.length} 条 | SQLite: ${db.dbPath}）：`);
      for (const item of result.items) {
        const actor = item.actorUsername || item.actorId || 'anonymous';
        const target = item.targetType ? `${item.targetType}:${item.targetId || '-'}` : '-';
        console.log(`  [${item.createdAt}] [${item.status}] ${item.action} | 操作人=${actor} | 目标=${target} | IP=${item.ip || '-'}`);
      }
      return;
    }

    if (args.backup) {
      db.recordAuditLog({
        actorUsername: 'cli',
        action: 'admin.backup_export',
        targetType: 'backup',
        targetId: 'cli-full-site'
      });
      const snapshot = db.exportAdminBackup();
      const serialized = JSON.stringify(snapshot, null, 2);
      const outPath = args.out || (typeof args.backup === 'string' ? args.backup : '');
      if (outPath) {
        writeFileSync(outPath, serialized, 'utf8');
        console.log(`全站脱敏备份已写入：${outPath}（用户 ${snapshot.users.length} 个，卦录 ${snapshot.readings.length} 条，审计日志 ${snapshot.recentAuditLogs.length} 条）`);
        return;
      }
      console.log(serialized);
      return;
    }

    // 0. 双向云同步状态与立即同步命令
    if (args['sync-status']) {
      const status = db.getSyncState();
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, dbPath: db.dbPath, ...status }, null, 2));
        return;
      }
      if (!status.connected) {
        console.log(`云端同步状态：未连接远程账号服务器（SQLite: ${db.dbPath}）`);
        return;
      }
      console.log(`云端同步状态：已连接 ${status.remoteUrl}`);
      console.log(`绑定账号：${status.user?.displayName || status.user?.username} (@${status.user?.username})`);
      console.log(`上次同步：${status.lastSyncedAt || '尚未同步'}`);
      return;
    }

    if (args['sync-run']) {
      const result = await syncLocalDbWithRemote(db);
      if (args.format === 'json') {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(`双向同步完成：${result.remoteUrl}（账号 @${result.user?.username}）`);
      console.log(`推送 ${result.stats.pushed} 条 | 拉取 ${result.stats.pulled} 条 | 合计合并 ${result.stats.merged} 条 | 同步时间 ${result.syncedAt}`);
      return;
    }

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

    if (args['strategy-tune']) {
      const rawSpec = String(args['strategy-tune']).trim();
      const jsonText = rawSpec.startsWith('@') ? readFileSync(rawSpec.slice(1), 'utf8') : rawSpec;
      let patch;
      try {
        patch = JSON.parse(jsonText);
      } catch (err) {
        throw new Error(`--strategy-tune JSON 解析失败：${err.message}`);
      }
      const apply = !args['propose-only'];
      const result = createManualStrategyProposal(db, {
        patch,
        name: args.name || '',
        changeSummary: args.summary || '',
        rationale: args.rationale || '',
        apply
      });
      if (args.format === 'json') {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      if (!result.ok) {
        console.log(result.message);
        return;
      }
      console.log(`手动策略微调提案 ID=${result.run.id} | 状态=${result.run.status} | 调整 ${result.diff.length} 项参数`);
      for (const d of result.diff) {
        console.log(`  - ${d.label} (${d.path}): ${JSON.stringify(d.before)} -> ${JSON.stringify(d.after)}`);
      }
      if (result.warnings.length) {
        console.log(`安全护栏提醒：${result.warnings.join('；')}`);
      }
      if (result.appliedStrategy) {
        console.log(`已立即生效：ID=${result.appliedStrategy.id} · v${result.appliedStrategy.version} · ${result.appliedStrategy.name}`);
      } else {
        console.log('已保存为待审阅提案，可在 Web 端采纳或撤回。');
      }
      return;
    }

    if (args.proposals) {
      const result = db.queryOptimizationRuns({
        search: args.search || '',
        status: args.status || '',
        analyzerMode: args.source || '',
        limit: args.limit ? Number(args.limit) : 50
      });
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, dbPath: db.dbPath, ...result }, null, 2));
        return;
      }
      console.log(`策略提案列表（匹配 ${result.total} 条 | SQLite: ${db.dbPath}）：`);
      if (!result.items.length) {
        console.log('  （暂无匹配提案）');
        return;
      }
      for (const r of result.items) {
        const diffCount = Array.isArray(r.diff) ? r.diff.length : 0;
        console.log(`  #${r.id} [${r.status}] [${r.analyzerMode}] 变更=${diffCount}项 | ${r.createdAt} | ${r.rationale || r.metrics?.changeSummary || '-'}`);
      }
      return;
    }

    if (args['proposal-rollback']) {
      const runId = Number(args['proposal-rollback']);
      const result = rollbackOptimizationProposal(db, runId);
      if (args.format === 'json') {
        console.log(JSON.stringify({ ok: true, ...result }, null, 2));
        return;
      }
      console.log(`已撤回提案 #${runId}，当前激活策略恢复为 v${result.activeStrategy?.version}（${result.activeStrategy?.name}）`);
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
      customCategoryName: args['custom-category'],
      customPrimaryYongshen: args.yongshen,
      subjectRole: args.subject,
      illnessDuration: args.illness,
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
