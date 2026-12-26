import type {
  AdminCohortAnalyticsResponse,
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
  useToast
} from '@yijing/ui';
import { Rocket, RotateCcw, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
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

  const handleRunCohortOpt = async (apply: boolean) => {
    const res = await adminApi.runCohortOptimization({
      targetScope,
      apply,
      preferAi: true,
      focusNote: focusNote.trim()
    });
    setFocusNote('');
    toast({
      title: apply ? '群组策略优化已下发部署' : `已生成群组提案 #${res.run.id}`,
      tone: 'good'
    });
    await load();
  };

  return (
    <div className="flex flex-col gap-4" data-admin-workspace="strategy_cohort">
      {cohort && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
              <div className="mt-1 font-mono text-xl font-bold text-ink-primary">
                {cohort.distinctUserIds.length}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-ink-muted">群组已验 / 总卦录</div>
              <div className="mt-1 font-mono text-xl font-bold text-ink-primary">
                {cohort.verifiedCount} / {cohort.totalReadings}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-ink-muted">群组综合准确率</div>
              <div className="mt-1 font-mono text-xl font-bold text-accent-jade">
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
        <CardContent className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="目标下发范围"
            value={targetScope}
            onChange={(e) => setTargetScope(e.target.value as OptimizationTargetScope)}
            className="h-9 rounded-[var(--radius-control)] border border-border-strong bg-surface-panel px-2.5 text-xs text-ink-primary"
          >
            <option value="global_default">仅更新全局默认策略（global_default）</option>
            <option value="all_users">同步推送全站用户（all_users）</option>
            <option value="selected_users">定向用户组（selected_users）</option>
          </select>
          <Input
            aria-label="群组优化重点说明"
            value={focusNote}
            onChange={(e) => setFocusNote(e.target.value)}
            placeholder="例：重点修正近期六爻旬空偏乐观问题"
            className="max-w-sm"
          />
          <Button size="sm" onClick={() => void handleRunCohortOpt(false)}>
            <Sparkles className="h-3.5 w-3.5" />
            <span>生成群组提案</span>
          </Button>
          <Button size="sm" variant="outline" onClick={() => void handleRunCohortOpt(true)}>
            <Rocket className="h-3.5 w-3.5" />
            <span>优化并立即下发</span>
          </Button>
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
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3"
            >
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono font-bold text-ink-primary">提案 #{run.id}</span>
                  <Badge tone={run.status === 'applied' ? 'good' : run.status === 'rolled_back' ? 'warn' : 'info'}>
                    {run.status}
                  </Badge>
                  <Badge tone="neutral">{run.analyzerMode}</Badge>
                  {run.targetScope && <Badge tone="outline">{run.targetScope}</Badge>}
                </div>
                <p className="mt-1 text-ink-secondary">{run.rationale || run.diagnosisMarkdown}</p>
              </div>
              <div className="flex items-center gap-1.5">
                {run.status === 'proposed' && (
                  <Button
                    size="sm"
                    onClick={async () => {
                      await adminApi.applyCohortProposal(run.id, {
                        targetScope: run.targetScope ?? 'global_default'
                      });
                      toast({ title: `提案 #${run.id} 已部署生效`, tone: 'good' });
                      await load();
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
                      const res = await adminApi.rollbackCohortProposal(run.id);
                      toast({ title: `已回滚至策略 v${res.restoredVersion}`, tone: 'warn' });
                      await load();
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>回滚</span>
                  </Button>
                )}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
