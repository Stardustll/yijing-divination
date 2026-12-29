import {
  AdminManagedAiUpsertRequestSchema,
  type AdminManagedAiConfigRecord,
  type AdminManagedAiStats,
  type AdminUserSummary,
  type AiDistributionScope,
  type AiPolicy,
  type AiProvider,
  type AiUsageLogRecord
} from '@yijing/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  useToast
} from '@yijing/ui';
import { Activity, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { HostAdminApi } from '../host/types';
import { AI_PROVIDER_PRESETS } from '../lib/aiPresets';

const DEFAULT_AI_PROVIDER: AiProvider = 'deepseek';
const DEFAULT_AI_PRESET = AI_PROVIDER_PRESETS.find(
  (preset) => preset.provider === DEFAULT_AI_PROVIDER
)!;

/** ManagedAiWorkspace 管理工作区 2 属性。 */
export interface ManagedAiWorkspaceProps {
  adminApi: HostAdminApi;
}

/**
 * 管理工作区 2：托管 AI 枢纽（站点托管 AI 渠道池 CRUD、分发范围控制、日配额策略、连通性探测与调用明细表）。
 *
 * @param props 管理员 API 实例
 * @returns 托管 AI 枢纽面板
 */
export function ManagedAiWorkspace({ adminApi }: ManagedAiWorkspaceProps) {
  const { toast } = useToast();
  const [configs, setConfigs] = useState<AdminManagedAiConfigRecord[]>([]);
  const [policy, setPolicy] = useState<AiPolicy | null>(null);
  const [stats, setStats] = useState<AdminManagedAiStats | null>(null);
  const [usage, setUsage] = useState<AiUsageLogRecord[]>([]);

  const [name, setName] = useState('');
  const [provider, setProvider] = useState<AiProvider>(DEFAULT_AI_PROVIDER);
  const [baseUrl, setBaseUrl] = useState(DEFAULT_AI_PRESET.defaultBaseUrl);
  const [model, setModel] = useState(DEFAULT_AI_PRESET.defaultModel);
  const currentProviderPreset = AI_PROVIDER_PRESETS.find(
    (preset) => preset.provider === provider
  )!;
  const [apiKey, setApiKey] = useState('');
  const [scope, setScope] = useState<AiDistributionScope>('all_users');
  const [dailyLimitInput, setDailyLimitInput] = useState('30');
  const [targetUserIds, setTargetUserIds] = useState<string[]>([]);
  const [targetUserSearch, setTargetUserSearch] = useState('');
  const [candidateUsers, setCandidateUsers] = useState<AdminUserSummary[]>([]);
  const [candidateTotal, setCandidateTotal] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const candidatesSeqRef = useRef(0);

  const load = useCallback(async () => {
    const [cfgs, pol, st, logs] = await Promise.all([
      adminApi.listManagedAiConfigs(),
      adminApi.getAiPolicy(),
      adminApi.getManagedAiStats(),
      adminApi.listManagedAiUsage({ limit: 30 })
    ]);
    setConfigs(cfgs);
    setPolicy(pol);
    setDailyLimitInput(String(pol.dailyLimitPerUser));
    setStats(st);
    setUsage(logs.items);
  }, [adminApi]);

  useEffect(() => {
    void load();
  }, [load]);

  const fetchCandidates = useCallback(
    async (keyword: string, offset: number, append: boolean) => {
      const seq = ++candidatesSeqRef.current;
      const res = await adminApi.listUsers({
        search: keyword.trim() || undefined,
        limit: 50,
        offset
      });
      if (seq !== candidatesSeqRef.current) return;
      setCandidateTotal(res.total);
      setCandidateUsers((prev) => (append ? [...prev, ...res.items] : res.items));
    },
    [adminApi]
  );

  useEffect(() => {
    if (scope !== 'selected_users') return;
    const timer = setTimeout(() => {
      void fetchCandidates(targetUserSearch, 0, false);
    }, 250);
    return () => clearTimeout(timer);
  }, [fetchCandidates, scope, targetUserSearch]);

  const toggleTargetUser = (id: string) => {
    setTargetUserIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleCreate = async () => {
    if (!name.trim()) {
      setFormError('请填写托管渠道名称');
      toast({ title: '请填写托管渠道名称', tone: 'warn' });
      return;
    }
    if (scope === 'selected_users' && targetUserIds.length === 0) {
      const msg = '定向下发模式必须至少选择 1 位目标用户';
      setFormError(msg);
      toast({ title: msg, tone: 'warn' });
      return;
    }
    const parsed = AdminManagedAiUpsertRequestSchema.safeParse({
      name: name.trim(),
      provider,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim() || undefined,
      model: model.trim(),
      distributionScope: scope,
      targetUserIds: scope === 'selected_users' ? targetUserIds : undefined,
      enabled: true,
      isActive: configs.length === 0
    });
    if (!parsed.success) {
      const msg = parsed.error.issues[0]?.message ?? '托管渠道配置校验失败';
      setFormError(msg);
      toast({ title: msg, tone: 'warn' });
      return;
    }
    setFormError(null);
    try {
      await adminApi.upsertManagedAiConfig(parsed.data);
      setName('');
      setApiKey('');
      setTargetUserIds([]);
      toast({ title: '托管 AI 渠道已保存（密钥入密库）', tone: 'good' });
      await load();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFormError(msg);
      toast({ title: '保存托管渠道失败', description: msg, tone: 'danger' });
    }
  };

  const handleProbe = async (cfg: AdminManagedAiConfigRecord) => {
    const res = await adminApi.probeManagedAi({ id: cfg.id });
    toast({
      title: res.ok ? `探测正常（${res.latencyMs}ms）` : '探测异常',
      description: res.ok ? `${res.provider} / ${res.model}` : res.error,
      tone: res.ok ? 'good' : 'danger'
    });
    await load();
  };

  const handlePolicyUpdate = async (patch: Partial<AiPolicy>) => {
    const next = await adminApi.updateAiPolicy(patch);
    setPolicy(next);
    toast({ title: '托管 AI 配额策略已更新', tone: 'good' });
  };

  return (
    <div className="flex flex-col gap-4" data-admin-workspace="managed_ai">
      {stats && (
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-ink-muted">启用 / 健康渠道</div>
              <div className="mt-1 font-mono tabular-nums text-xl font-bold text-ink-primary">
                {stats.enabledManagedConfigs} / {stats.healthyManagedConfigs}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-ink-muted">托管覆盖用户</div>
              <div className="mt-1 font-mono tabular-nums text-xl font-bold text-accent-secondary">
                {stats.coveredByManagedUsers} / {stats.activeUsersTotal}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-ink-muted">今日 / 7 日调用</div>
              <div className="mt-1 font-mono tabular-nums text-xl font-bold text-ink-primary">
                {stats.callsToday} / {stats.calls7d}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-ink-muted">7 日平均延迟</div>
              <div className="mt-1 font-mono tabular-nums text-xl font-bold text-accent-jade">
                {stats.avgLatencyMs7d} ms
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {policy && (
        <Card>
          <CardHeader>
            <CardTitle>全站托管分发与配额策略</CardTitle>
            <CardDescription>严格隔离管理员与普通用户私钥，管控每日免费托管调用额度</CardDescription>
          </CardHeader>
          <CardContent className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
            <label className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
              <span>启用站点托管 AI</span>
              <Switch
                checked={policy.enabled}
                onCheckedChange={(checked) => void handlePolicyUpdate({ enabled: checked })}
              />
            </label>
            <label className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
              <span>允许用户自配私有 AI</span>
              <Switch
                checked={policy.allowUserCustomAi}
                onCheckedChange={(checked) =>
                  void handlePolicyUpdate({ allowUserCustomAi: checked })
                }
              />
            </label>
            <div className="flex items-center gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-2.5">
              <span className="shrink-0">日配额/人</span>
              <Input
                type="number"
                min="0"
                max="10000"
                aria-label="每人每日配额"
                value={dailyLimitInput}
                onChange={(e) => setDailyLimitInput(e.target.value)}
                className="h-8 min-w-0 flex-1"
              />
              <Button
                size="sm"
                onClick={() =>
                  void handlePolicyUpdate({ dailyLimitPerUser: Math.max(0, Number(dailyLimitInput) || 0) })
                }
              >
                保存
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>托管渠道池（{configs.length}）</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-xs">
            {configs.map((cfg) => (
              <div
                key={cfg.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="break-words font-semibold text-ink-primary">{cfg.name}</span>
                    <Badge tone="neutral">{cfg.provider}</Badge>
                    <Badge tone="info">{cfg.distributionScope}</Badge>
                    {cfg.lastTestOk === true && <Badge tone="good">健康</Badge>}
                    {cfg.lastTestOk === false && <Badge tone="danger">异常</Badge>}
                  </div>
                  <div className="mt-0.5 break-words font-mono text-[11px] text-ink-muted">
                    {cfg.model} · 今日 {cfg.usageToday} 次 · 7日 {cfg.usage7d} 次
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button size="sm" variant="outline" onClick={() => void handleProbe(cfg)}>
                    <Activity className="h-3.5 w-3.5" />
                    <span>探测</span>
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`删除托管渠道 ${cfg.name}`}
                    onClick={async () => {
                      await adminApi.deleteManagedAiConfig(cfg.id);
                      await load();
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>新增托管 AI 渠道</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2.5 text-xs">
            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
              <Input
                aria-label="托管渠道名称"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如：全站默认 DeepSeek"
              />
              <Select
                value={provider}
                onValueChange={(v) => setProvider(v as AiProvider)}
              >
                <SelectTrigger aria-label="托管服务商" className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AI_PROVIDER_PRESETS.filter((p) => p.provider !== 'local-rule').map((p) => (
                    <SelectItem key={p.provider} value={p.provider}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Input
              aria-label="托管 Base URL"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={currentProviderPreset.defaultBaseUrl}
            />
            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
              <Input
                aria-label="托管模型名"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={currentProviderPreset.defaultModel}
              />
              <Select
                value={scope}
                onValueChange={(v) => {
                  const next = v as AiDistributionScope;
                  setScope(next);
                  setFormError(null);
                  if (next !== 'selected_users') setTargetUserIds([]);
                }}
              >
                <SelectTrigger aria-label="下发范围" className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all_users">全站用户（all_users）</SelectItem>
                  <SelectItem value="selected_users">定向用户（selected_users）</SelectItem>
                  <SelectItem value="admins_only">仅管理员（admins_only）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {scope === 'selected_users' && (
              <div className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink-primary">
                    目标用户（已选 {targetUserIds.length} 人）
                  </span>
                  <Input
                    aria-label="搜索目标用户"
                    value={targetUserSearch}
                    onChange={(e) => setTargetUserSearch(e.target.value)}
                    placeholder="按用户名、昵称或邮箱检索"
                    className="h-8 w-full min-w-0 max-w-full sm:max-w-xs"
                  />
                </div>
                <div className="grid min-w-0 grid-cols-1 max-h-40 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                  {candidateUsers.length === 0 ? (
                    <span className="text-ink-muted">
                      {targetUserSearch.trim() ? '未找到匹配用户' : '暂无可选用户'}
                    </span>
                  ) : (
                    candidateUsers.map((u) => (
                      <label
                        key={u.id}
                        className="flex items-center gap-2 rounded border border-border-subtle bg-surface-panel px-2.5 py-1.5 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          aria-label={`选择目标用户 ${u.username}`}
                          checked={targetUserIds.includes(u.id)}
                          onChange={() => toggleTargetUser(u.id)}
                        />
                        <span className="min-w-0 truncate text-ink-primary">
                          {u.displayName || u.username}
                        </span>
                        <span className="ml-auto max-w-[45%] shrink-0 truncate font-mono text-[10px] text-ink-muted">
                          {u.username}
                        </span>
                      </label>
                    ))
                  )}
                </div>
                {candidateUsers.length < candidateTotal && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="self-start"
                    onClick={() => void fetchCandidates(targetUserSearch, candidateUsers.length, true)}
                  >
                    加载更多（已显示 {candidateUsers.length} / {candidateTotal}）
                  </Button>
                )}
              </div>
            )}
            <Input
              aria-label="托管 API Key"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-..."
            />
            {formError && (
              <p role="alert" data-testid="managed-ai-form-error" className="text-accent-ochre">
                {formError}
              </p>
            )}
            <Button size="sm" className="self-start" onClick={handleCreate}>
              <Plus className="h-3.5 w-3.5" />
              <span>新增托管渠道</span>
            </Button>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="py-3">
          <CardTitle className="text-sm">近期 AI 调用记录（{usage.length}）</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto p-0">
          <table className="w-full min-w-[560px] text-left text-xs">
            <thead className="border-y border-border-subtle bg-surface-elevated text-ink-secondary">
              <tr>
                <th className="p-2.5">时间</th>
                <th className="p-2.5">渠道 / 模型</th>
                <th className="p-2.5">动作</th>
                <th className="p-2.5">状态</th>
                <th className="p-2.5">耗时 / Tokens</th>
              </tr>
            </thead>
            <tbody>
              {usage.map((row) => (
                <tr key={row.id} className="border-b border-border-subtle last:border-b-0">
                  <td className="p-2.5 font-mono text-[11px]">{row.createdAt.slice(0, 19)}</td>
                  <td className="p-2.5">
                    {row.configName} · <span className="font-mono">{row.model}</span>
                  </td>
                  <td className="p-2.5">{row.action}</td>
                  <td className="p-2.5">
                    <Badge tone={row.status === 'ok' ? 'good' : 'danger'}>{row.status}</Badge>
                  </td>
                  <td className="p-2.5 font-mono text-[11px]">
                    {row.latencyMs}ms / {row.totalTokens ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
