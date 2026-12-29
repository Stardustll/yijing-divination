import type {
  AdminCohortAnalyticsResponse,
  AdminUserSummary,
  OptimizationRunRecord,
  OptimizationTargetScope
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
  MarkdownProse,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useToast
} from '@yijing/ui';
import { Rocket, RotateCcw, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { HostAdminApi } from '../host/types';

/** StrategyCohortWorkspace 管理工作区 3 属性。 */
export interface StrategyCohortWorkspaceProps {
  adminApi: HostAdminApi;
}

/**
 * 管理工作区 3：策略与群组进化（全局默认策略、跨用户验卦群组统计、定向优化提案下发与回滚）。
 *
 * @param props 管理员 API 实例
 * @returns 策略与群组进化面板
 */
export function StrategyCohortWorkspace({ adminApi }: StrategyCohortWorkspaceProps) {
  const { toast } = useToast();
  const [cohort, setCohort] = useState<AdminCohortAnalyticsResponse | null>(null);
  const [runs, setRuns] = useState<OptimizationRunRecord[]>([]);
  const [targetScope, setTargetScope] = useState<OptimizationTargetScope>('global_default');
  const [focusNote, setFocusNote] = useState('');
  const [availableUsers, setAvailableUsers] = useState<AdminUserSummary[]>([]);
  const [availableTotal, setAvailableTotal] = useState(0);
  const [userSearch, setUserSearch] = useState('');
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const usersSeqRef = useRef(0);

  const load = useCallback(async () => {
    const [co, optRes] = await Promise.all([
      adminApi.getCohortAnalytics({ onlyVerified: false }),
      adminApi.listCohortOptimizations({ limit: 30 })
    ]);
    setCohort(co);
    setRuns(optRes.items);
  }, [adminApi]);

  useEffect(() => {
    void load();
  }, [load]);

  const fetchCandidateUsers = useCallback(
    async (keyword: string, offset: number, append: boolean) => {
      const seq = ++usersSeqRef.current;
      const res = await adminApi.listUsers({
        search: keyword.trim() || undefined,
        limit: 50,
        offset
      });
      if (seq !== usersSeqRef.current) return;
      setAvailableTotal(res.total);
      setAvailableUsers((prev) => (append ? [...prev, ...res.items] : res.items));
    },
    [adminApi]
  );

  useEffect(() => {
    if (targetScope !== 'selected_users') return;
    const timer = setTimeout(() => {
      void fetchCandidateUsers(userSearch, 0, false);
    }, 250);
    return () => clearTimeout(timer);
  }, [fetchCandidateUsers, targetScope, userSearch]);

  const toggleTargetUser = (id: string) => {
    setSelectedUserIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleRunCohortOpt = async (apply: boolean) => {
    if (targetScope === 'selected_users' && selectedUserIds.length === 0) {
      toast({ title: '定向下发至少需要选择 1 位目标用户', tone: 'warn' });
      return;
    }
    try {
      const res = await adminApi.runCohortOptimization({
        targetScope,
        userIds: targetScope === 'selected_users' ? selectedUserIds : undefined,
        apply,
        preferAi: true,
        focusNote: focusNote.trim()
      });
      const payload = res as {
        run?: OptimizationRunRecord | null;
        ok?: boolean;
        message?: string;
      } | null;
      const run = payload?.run ?? null;
      if (!run || payload?.ok === false) {
        toast({
          title: '无符合条件的验卦样本',
          description: payload?.message || '请先积累已应验卦记录后再发起群组优化',
          tone: 'warn'
        });
        return;
      }
      setFocusNote('');
      toast({
        title: apply ? '群组策略优化已下发部署' : `已生成群组提案 #${run.id}`,
        tone: 'good'
      });
      try {
        await load();
      } catch (err) {
        toast({
          title: '刷新群组数据失败',
          description: err instanceof Error ? err.message : String(err),
          tone: 'danger'
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = (err as { code?: string } | null)?.code;
      if (code === 'NO_ELIGIBLE_SAMPLES' || msg.includes('样本')) {
        toast({ title: '无符合条件的验卦样本', description: msg, tone: 'warn' });
      } else {
        toast({ title: '群组优化失败', description: msg, tone: 'danger' });
      }
    }
  };

  return (
    <div className="flex flex-col gap-4" data-admin-workspace="strategy_cohort">
      {cohort && (
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-ink-muted">全局默认策略</div>
              <div className="mt-1 font-serif text-base font-bold text-ink-primary">
                v{cohort.globalStrategy.version} · {cohort.globalStrategy.name}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-ink-muted">样本覆盖用户</div>
              <div className="mt-1 font-mono tabular-nums text-xl font-bold text-ink-primary">
                {cohort.distinctUserIds.length}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-ink-muted">群组已验 / 总卦录</div>
              <div className="mt-1 font-mono tabular-nums text-xl font-bold text-ink-primary">
                {cohort.verifiedCount} / {cohort.totalReadings}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-ink-muted">群组综合准确率</div>
              <div className="mt-1 font-mono tabular-nums text-xl font-bold text-accent-jade">
                {(cohort.accuracyRate * 100).toFixed(1)}%
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>发起跨用户群组策略进化提案</CardTitle>
          <CardDescription>汇总脱敏验卦标签分布，生成受古法安全范围保护的定向策略部署方案</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={targetScope}
              onValueChange={(v) => {
                const next = v as OptimizationTargetScope;
                setTargetScope(next);
                if (next !== 'selected_users') setSelectedUserIds([]);
              }}
            >
              <SelectTrigger aria-label="目标下发范围" className="h-9 w-full min-w-0 text-xs sm:w-auto sm:min-w-[240px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="global_default">仅更新全局默认策略（global_default）</SelectItem>
                <SelectItem value="all_users">同步推送全站用户（all_users）</SelectItem>
                <SelectItem value="selected_users">定向用户组（selected_users）</SelectItem>
              </SelectContent>
            </Select>
            <Input
              aria-label="群组优化重点说明"
              value={focusNote}
              onChange={(e) => setFocusNote(e.target.value)}
              placeholder="例：重点修正近期六爻旬空偏乐观问题"
              className="w-full min-w-0 max-w-full sm:max-w-sm"
            />
            <Button size="sm" onClick={() => void handleRunCohortOpt(false)}>
              <Sparkles className="h-3.5 w-3.5" />
              <span>生成群组提案</span>
            </Button>
            <Button size="sm" variant="outline" onClick={() => void handleRunCohortOpt(true)}>
              <Rocket className="h-3.5 w-3.5" />
              <span>优化并立即下发</span>
            </Button>
          </div>

          {targetScope === 'selected_users' && (
            <div className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-ink-primary">
                  选择定向目标用户（已选 {selectedUserIds.length} 人）
                </span>
                <Input
                  aria-label="筛选目标用户"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="搜索用户名或昵称"
                  className="h-8 w-full min-w-0 max-w-full sm:max-w-xs"
                />
              </div>
              <div className="grid min-w-0 grid-cols-1 max-h-40 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                {availableUsers.length === 0 ? (
                  <span className="text-ink-muted">暂无可选用户</span>
                ) : (
                  availableUsers.map((u) => (
                    <label
                      key={u.id}
                      className="flex items-center gap-2 rounded border border-border-subtle bg-surface-panel px-2.5 py-1.5 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        aria-label={`选择定向用户 ${u.username}`}
                        checked={selectedUserIds.includes(u.id)}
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
              {availableUsers.length < availableTotal && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="self-start"
                  onClick={() => void fetchCandidateUsers(userSearch, availableUsers.length, true)}
                >
                  加载更多（已显示 {availableUsers.length} / {availableTotal}）
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="py-3">
          <CardTitle className="text-sm">群组优化提案与部署记录（{runs.length}）</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2.5 text-xs">
          {runs.map((run) => (
            <div
              key={run.id}
              className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-bold text-ink-primary">提案 #{run.id}</span>
                    <Badge tone={run.status === 'applied' ? 'good' : run.status === 'rolled_back' ? 'warn' : 'info'}>
                      {run.status}
                    </Badge>
                    <Badge tone="neutral">{run.analyzerMode}</Badge>
                    {run.targetScope && <Badge tone="outline">{run.targetScope}</Badge>}
                  </div>
                  <div className="mt-2">
                    <MarkdownProse content={run.diagnosisMarkdown || run.rationale} />
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {run.status === 'proposed' && (
                    <Button
                      size="sm"
                      onClick={async () => {
                        try {
                          await adminApi.applyCohortProposal(run.id, {
                            targetScope: run.targetScope ?? 'global_default',
                            userIds:
                              run.targetScope === 'selected_users'
                                ? run.selectedUserIds
                                : undefined
                          });
                          toast({ title: `提案 #${run.id} 已部署生效`, tone: 'good' });
                          await load();
                        } catch (err) {
                          toast({
                            title: '部署提案失败',
                            description: err instanceof Error ? err.message : String(err),
                            tone: 'danger'
                          });
                        }
                      }}
                    >
                      <Rocket className="h-3.5 w-3.5" />
                      <span>部署</span>
                    </Button>
                  )}
                  {run.status === 'applied' && (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        try {
                          const res = await adminApi.rollbackCohortProposal(run.id);
                          if (!res.ok) {
                            toast({ title: '回滚失败', tone: 'danger' });
                            return;
                          }
                          toast({ title: `已回滚至策略 v${res.restoredVersion}`, tone: 'warn' });
                          await load();
                        } catch (err) {
                          toast({
                            title: '回滚失败',
                            description: err instanceof Error ? err.message : String(err),
                            tone: 'danger'
                          });
                        }
                      }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>回滚</span>
                    </Button>
                  )}
                </div>
              </div>

              {(run.diff.length > 0 || run.evidenceChartIds.length > 0) && (
                <details className="rounded border border-border-subtle bg-surface-panel p-2 text-[11px]">
                  <summary className="cursor-pointer font-medium text-ink-secondary">
                    展开参数差异（{run.diff.length} 项）与证据卦例（{run.evidenceChartIds.length} 条）
                  </summary>
                  {run.diff.length > 0 && (
                    <div className="mt-2 flex flex-col gap-1 font-mono">
                      {run.diff.map((d) => (
                        <div key={d.path} className="flex flex-wrap items-center gap-1.5">
                          <span className="break-all text-ink-secondary">{d.path}:</span>
                          <span className="break-all text-ink-muted line-through">
                            {JSON.stringify(d.before)}
                          </span>
                          <span>→</span>
                          <span className="break-all font-semibold text-accent-jade">
                            {JSON.stringify(d.after)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {run.evidenceChartIds.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="text-ink-muted">证据：</span>
                      {run.evidenceChartIds.map((cid) => (
                        <Badge key={cid} tone="outline" className="max-w-full break-all">
                          {cid}
                        </Badge>
                      ))}
                    </div>
                  )}
                </details>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
