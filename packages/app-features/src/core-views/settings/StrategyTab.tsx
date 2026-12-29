import {
  DEFAULT_STRATEGY_CONFIG,
  IMMUTABLE_LAWS,
  computeStrategyDiff
} from '@yijing/core';
import type {
  OptimizationRunRecord,
  StrategyConfig,
  StrategyProfileRecord,
  VerificationAnalytics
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
  RangeSlider,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  useToast
} from '@yijing/ui';
import { RotateCcw, Shield, Sparkles } from 'lucide-react';
import { useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import type { AppHostAdapter } from '../../host/types';
import { SCHOOL_LABELS } from '../../lib/labels';

/** StrategyTab 组件属性。 */
export interface StrategyTabProps {
  host: AppHostAdapter;
  analytics: VerificationAnalytics | null;
  strategies: StrategyProfileRecord[];
  optimizations: OptimizationRunRecord[];
  editDraft: StrategyConfig;
  setEditDraft: Dispatch<SetStateAction<StrategyConfig>>;
  editStrategyName: string;
  setEditStrategyName: Dispatch<SetStateAction<string>>;
  editGuidelinesText: string;
  setEditGuidelinesText: Dispatch<SetStateAction<string>>;
  compareVersionId: number | null;
  setCompareVersionId: Dispatch<SetStateAction<number | null>>;
  onOpenChart?: (chartId: string) => void;
  onReload: () => Promise<void>;
}

/**
 * 设置页 Tab 1：个人策略权重调优、准确率画像、双引擎优化提案与版本对比回滚。
 *
 * @param props 宿主适配器、统计数据、策略草稿状态与回调
 * @returns 策略与准确度标签页内容
 */
export function StrategyTab({
  host,
  analytics,
  strategies,
  optimizations,
  editDraft,
  setEditDraft,
  editStrategyName,
  setEditStrategyName,
  editGuidelinesText,
  setEditGuidelinesText,
  compareVersionId,
  setCompareVersionId,
  onOpenChart,
  onReload
}: StrategyTabProps) {
  const { toast } = useToast();
  const [optFocusNote, setOptFocusNote] = useState('');
  const [optPreferAi, setOptPreferAi] = useState(false);
  const [optAutoApply, setOptAutoApply] = useState(false);

  const activeStrategy = useMemo(
    () => strategies.find((s) => s.isActive) ?? strategies[0] ?? null,
    [strategies]
  );

  const compareStrategy = useMemo(
    () => strategies.find((s) => s.id === compareVersionId) ?? null,
    [compareVersionId, strategies]
  );

  const strategyDiff = useMemo(() => {
    if (!activeStrategy || !compareStrategy) return [];
    return computeStrategyDiff(compareStrategy.config, activeStrategy.config);
  }, [activeStrategy, compareStrategy]);

  const handleSaveStrategy = async () => {
    try {
      const customGuidelines = editGuidelinesText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 12)
        .map((rule, idx) => ({
          id: `custom-${idx + 1}`,
          scope: 'all' as const,
          rule: rule.slice(0, 240),
          evidenceChartIds: []
        }));
      await host.storage.saveStrategy({
        name: editStrategyName.trim() || undefined,
        config: {
          ...editDraft,
          aiReadingStyle: {
            ...editDraft.aiReadingStyle,
            customGuidelines
          }
        },
        changeSummary: `月建=${editDraft.liuyaoWeights.monthWeight.toFixed(2)} / 日辰=${editDraft.liuyaoWeights.dayWeight.toFixed(2)} / 梅花结果=${editDraft.meihuaWeights.outcomeWeight.toFixed(2)} / 风格=${editDraft.aiReadingStyle.directness}`,
        recordProposal: false
      });
      toast({ title: '新策略版本已保存并生效', tone: 'good' });
      await onReload();
    } catch (err) {
      toast({
        title: '保存策略失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleResetStrategyDraft = () => {
    setEditDraft(structuredClone(DEFAULT_STRATEGY_CONFIG));
    setEditGuidelinesText('');
    toast({ title: '已重置为正统基线参数（点击「保存为新版本」生效）', tone: 'neutral' });
  };

  const handleRunOptimizer = async (applyOverride?: boolean) => {
    try {
      const shouldApply = applyOverride ?? optAutoApply;
      const run = await host.storage.runOptimization({
        triggerType: 'manual',
        apply: shouldApply,
        preferAi: optPreferAi,
        focusNote: optFocusNote.trim() || '基于本地验卦反馈执行策略参数体检'
      });
      toast({
        title: shouldApply ? '已生成并应用优化策略' : `已生成优化提案 #${run.id}`,
        description: `分析样本 ${run.sampleCount} 份，检测到 ${run.diff.length} 项建议调整`,
        tone: 'good'
      });
      await onReload();
    } catch (err) {
      toast({
        title: '运行策略优化失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleApplyProposal = async (runId: number) => {
    try {
      const res = await host.storage.applyOptimization(runId);
      toast({ title: `已采纳提案 #${runId}，生效版本 v${res.strategy.version}`, tone: 'good' });
      await onReload();
    } catch (err) {
      toast({
        title: '采纳提案失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleRejectProposal = async (runId: number) => {
    try {
      await host.storage.rejectOptimization(runId);
      toast({ title: `已驳回提案 #${runId}`, tone: 'neutral' });
      await onReload();
    } catch (err) {
      toast({
        title: '驳回提案失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleRollbackStrategy = async (strategyId: number) => {
    try {
      const activated = await host.storage.activateStrategy(strategyId);
      toast({ title: `已切换至策略 v${activated.version}`, tone: 'good' });
      await onReload();
    } catch (err) {
      toast({
        title: '切换策略版本失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  return (
    <TabsContent value="strategy" className="flex flex-col gap-4">
      {analytics && (
        <div
          data-testid="strategy-metrics-grid"
          className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4"
        >
          <Card>
            <CardContent className="min-w-0 p-3 sm:p-4">
              <div className="break-words text-xs text-ink-muted">累计排盘</div>
              <div className="mt-1 font-mono tabular-nums text-xl font-bold text-ink-primary sm:text-2xl">
                {analytics.totalReadings}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="min-w-0 p-3 sm:p-4">
              <div className="break-words text-xs text-ink-muted">已验卦数</div>
              <div className="mt-1 font-mono tabular-nums text-xl font-bold text-ink-primary sm:text-2xl">
                {analytics.verifiedCount}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="min-w-0 p-3 sm:p-4">
              <div className="break-words text-xs text-ink-muted">综合准确率</div>
              <div className="mt-1 font-mono tabular-nums text-xl font-bold text-accent-jade sm:text-2xl">
                {(analytics.accuracyRate * 100).toFixed(1)}%
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="min-w-0 p-3 sm:p-4">
              <div className="break-words text-xs text-ink-muted">平均评分</div>
              <div className="mt-1 font-mono tabular-nums text-xl font-bold text-accent-secondary sm:text-2xl">
                {analytics.averageScore ? `${analytics.averageScore} / 5` : '—'}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {analytics && analytics.verifiedCount > 0 && (
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-sm">各流派准确率分布</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2.5 text-xs">
              {analytics.byMode.map((item) => (
                <div key={item.mode} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-ink-primary">{SCHOOL_LABELS[item.mode]}</span>
                    <span className="font-mono text-ink-secondary">
                      {(item.accuracyRate * 100).toFixed(1)}%（{item.verified} 条已验）
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-surface-elevated">
                    <div
                      className="h-full rounded-full bg-accent-jade transition-all"
                      style={{ width: `${Math.max(2, Math.round(item.accuracyRate * 100))}%` }}
                    />
                  </div>
                </div>
              ))}
              <div className="mt-1 flex flex-wrap items-center gap-2 border-t border-border-subtle pt-2 text-[11px] text-ink-muted">
                <span>应期分布：</span>
                <Badge tone="good">如期 {analytics.timingDistribution.exact}</Badge>
                <Badge tone="info">偏早 {analytics.timingDistribution.early}</Badge>
                <Badge tone="warn">偏晚 {analytics.timingDistribution.late}</Badge>
                <Badge tone="danger">失期 {analytics.timingDistribution.missed}</Badge>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-sm">门类表现与高频复盘标签</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2.5 text-xs">
              {analytics.byCategory.slice(0, 5).map((cat) => (
                <div key={cat.categoryId} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="text-ink-primary">{cat.categoryName}</span>
                    <span className="font-mono text-ink-secondary">
                      {(cat.accuracyRate * 100).toFixed(1)}%（{cat.verified}/{cat.total}）
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
                    <div
                      className={`h-full rounded-full ${
                        cat.accuracyRate >= 0.7 ? 'bg-accent-jade' : 'bg-accent-ochre'
                      }`}
                      style={{ width: `${Math.max(2, Math.round(cat.accuracyRate * 100))}%` }}
                    />
                  </div>
                </div>
              ))}
              {analytics.feedbackTagCounts.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1.5 border-t border-border-subtle pt-2">
                  {analytics.feedbackTagCounts.slice(0, 8).map((tag) => (
                    <Badge key={tag.tag} tone="neutral">
                      {tag.tag} ×{tag.count}
                    </Badge>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>个人策略参数调优与进化</CardTitle>
            <CardDescription>
              覆盖六爻、梅花、周易三派权重与解卦风格，均受古法安全边界夹紧保护
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-xs">
            <div className="flex flex-col gap-1">
              <label htmlFor="strat-name" className="text-ink-secondary">
                新版本名称
              </label>
              <Input
                id="strat-name"
                value={editStrategyName}
                onChange={(e) => setEditStrategyName(e.target.value)}
              />
            </div>

            <Tabs defaultValue="liuyao">
              <TabsList
                data-testid="strategy-sub-tabs"
                className="w-full justify-start overflow-x-auto"
              >
                <TabsTrigger value="liuyao" className="shrink-0 whitespace-nowrap">
                  六爻权重
                </TabsTrigger>
                <TabsTrigger value="meihua" className="shrink-0 whitespace-nowrap">
                  梅花权重
                </TabsTrigger>
                <TabsTrigger value="zhouyi" className="shrink-0 whitespace-nowrap">
                  周易开关
                </TabsTrigger>
                <TabsTrigger value="style" className="shrink-0 whitespace-nowrap">
                  解卦风格
                </TabsTrigger>
              </TabsList>

              <TabsContent value="liuyao" className="flex flex-col gap-2.5 pt-2">
                {[
                  { key: 'monthWeight' as const, label: '六爻月建权重', min: 0.5, max: 2.0 },
                  { key: 'dayWeight' as const, label: '六爻日辰权重', min: 0.5, max: 2.0 },
                  { key: 'movingLineWeight' as const, label: '动爻权重', min: 0.6, max: 2.2 },
                  { key: 'shiYingWeight' as const, label: '世应权重', min: 0.5, max: 2.0 },
                  { key: 'xunkongPenalty' as const, label: '旬空折损惩罚', min: 0.5, max: 2.0 },
                  { key: 'yuepoPenalty' as const, label: '月破折损惩罚', min: 0.5, max: 2.0 },
                  { key: 'andongBonus' as const, label: '暗动加权', min: 0.5, max: 2.0 }
                ].map((field) => (
                  <RangeSlider
                    key={field.key}
                    label={field.label}
                    value={editDraft.liuyaoWeights[field.key]}
                    defaultValue={DEFAULT_STRATEGY_CONFIG.liuyaoWeights[field.key]}
                    min={field.min}
                    max={field.max}
                    step={0.05}
                    onChange={(val) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        liuyaoWeights: {
                          ...prev.liuyaoWeights,
                          [field.key]: val
                        }
                      }))
                    }
                  />
                ))}
                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="strat-classic" className="text-ink-secondary">
                      经典规则取舍
                    </label>
                    <Select
                      value={editDraft.liuyaoWeights.strictClassicPriority}
                      onValueChange={(v) =>
                        setEditDraft((prev) => ({
                          ...prev,
                          liuyaoWeights: {
                            ...prev.liuyaoWeights,
                            strictClassicPriority: v as 'zengshan' | 'bushi' | 'balanced'
                          }
                        }))
                      }
                    >
                      <SelectTrigger id="strat-classic" aria-label="经典规则取舍" className="h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="zengshan">增删卜易优先</SelectItem>
                        <SelectItem value="bushi">卜筮正宗优先</SelectItem>
                        <SelectItem value="balanced">折中平衡</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="strat-yingqi" className="text-ink-secondary">
                      应期推演倾向
                    </label>
                    <Select
                      value={editDraft.liuyaoWeights.yingqiBias}
                      onValueChange={(v) =>
                        setEditDraft((prev) => ({
                          ...prev,
                          liuyaoWeights: {
                            ...prev.liuyaoWeights,
                            yingqiBias: v as 'near_term' | 'balanced' | 'conservative'
                          }
                        }))
                      }
                    >
                      <SelectTrigger id="strat-yingqi" aria-label="应期推演倾向" className="h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="near_term">偏近期</SelectItem>
                        <SelectItem value="balanced">均衡</SelectItem>
                        <SelectItem value="conservative">审慎偏远</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </TabsContent>

              <TabsContent value="meihua" className="flex flex-col gap-2.5 pt-2">
                {[
                  { key: 'outcomeWeight' as const, label: '变卦结果权重', min: 1.0, max: 2.5 },
                  { key: 'processWeight' as const, label: '互卦过程权重', min: 0.5, max: 2.0 },
                  { key: 'seasonalQiWeight' as const, label: '时令旺衰权重', min: 0.5, max: 2.0 }
                ].map((field) => (
                  <RangeSlider
                    key={field.key}
                    label={field.label}
                    value={editDraft.meihuaWeights[field.key]}
                    defaultValue={DEFAULT_STRATEGY_CONFIG.meihuaWeights[field.key]}
                    min={field.min}
                    max={field.max}
                    step={0.05}
                    onChange={(val) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        meihuaWeights: {
                          ...prev.meihuaWeights,
                          [field.key]: val
                        }
                      }))
                    }
                  />
                ))}
                <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                  <span>结合外应参考</span>
                  <Switch
                    checked={editDraft.meihuaWeights.useExternalOmen}
                    onCheckedChange={(checked) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        meihuaWeights: { ...prev.meihuaWeights, useExternalOmen: checked }
                      }))
                    }
                  />
                </div>
                <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                  <span>附带错综卦象参看</span>
                  <Switch
                    checked={editDraft.meihuaWeights.includeCuoZong}
                    onCheckedChange={(checked) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        meihuaWeights: { ...prev.meihuaWeights, includeCuoZong: checked }
                      }))
                    }
                  />
                </div>
              </TabsContent>

              <TabsContent value="zhouyi" className="flex flex-col gap-2.5 pt-2">
                <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                  <span>参考互卦与错综卦</span>
                  <Switch
                    checked={editDraft.zhouyiStrategy.includeMutualAndOpposite}
                    onCheckedChange={(checked) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        zhouyiStrategy: {
                          ...prev.zhouyiStrategy,
                          includeMutualAndOpposite: checked
                        }
                      }))
                    }
                  />
                </div>
                <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                  <span>侧重彖传与大小象</span>
                  <Switch
                    checked={editDraft.zhouyiStrategy.emphasizeXiangzhuan}
                    onCheckedChange={(checked) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        zhouyiStrategy: {
                          ...prev.zhouyiStrategy,
                          emphasizeXiangzhuan: checked
                        }
                      }))
                    }
                  />
                </div>
                <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                  <span>结合现代处境阐发</span>
                  <Switch
                    checked={editDraft.zhouyiStrategy.gaodaoModernContext}
                    onCheckedChange={(checked) =>
                      setEditDraft((prev) => ({
                        ...prev,
                        zhouyiStrategy: {
                          ...prev.zhouyiStrategy,
                          gaodaoModernContext: checked
                        }
                      }))
                    }
                  />
                </div>
              </TabsContent>

              <TabsContent value="style" className="flex flex-col gap-2.5 pt-2">
                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="strat-directness" className="text-ink-secondary">
                      AI 断语直白度
                    </label>
                    <Select
                      value={editDraft.aiReadingStyle.directness}
                      onValueChange={(v) =>
                        setEditDraft((prev) => ({
                          ...prev,
                          aiReadingStyle: {
                            ...prev.aiReadingStyle,
                            directness: v as 'decisive' | 'balanced' | 'cautious'
                          }
                        }))
                      }
                    >
                      <SelectTrigger id="strat-directness" aria-label="AI 断语直白度" className="h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="decisive">旗帜鲜明（decisive）</SelectItem>
                        <SelectItem value="balanced">顺逆平衡（balanced）</SelectItem>
                        <SelectItem value="cautious">审慎风险前置（cautious）</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="strat-citation" className="text-ink-secondary">
                      引经深度
                    </label>
                    <Select
                      value={editDraft.aiReadingStyle.classicalCitationDepth}
                      onValueChange={(v) =>
                        setEditDraft((prev) => ({
                          ...prev,
                          aiReadingStyle: {
                            ...prev.aiReadingStyle,
                            classicalCitationDepth: v as 'concise' | 'standard' | 'deep'
                          }
                        }))
                      }
                    >
                      <SelectTrigger id="strat-citation" aria-label="引经深度" className="h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="concise">精简直达</SelectItem>
                        <SelectItem value="standard">标准引证</SelectItem>
                        <SelectItem value="deep">深考原典</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="strat-guidelines" className="text-ink-secondary">
                    自定义解卦准则（每行一条，最多 12 条）
                  </label>
                  <Textarea
                    id="strat-guidelines"
                    rows={3}
                    value={editGuidelinesText}
                    onChange={(e) => setEditGuidelinesText(e.target.value)}
                    placeholder="例：论财局先核子孙原神与财爻旺衰，再言应期。"
                  />
                </div>
              </TabsContent>
            </Tabs>

            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" onClick={() => void handleSaveStrategy()}>
                保存为新版本
              </Button>
              <Button size="sm" variant="outline" onClick={handleResetStrategyDraft}>
                重置为基线
              </Button>
            </div>

            <div className="mt-2 flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
              <div className="font-semibold text-ink-primary">运行双引擎策略诊断与提案</div>
              <Input
                aria-label="本次优化聚焦方向"
                value={optFocusNote}
                onChange={(e) => setOptFocusNote(e.target.value)}
                placeholder="可选：填写优化聚焦方向（如：近期事业占应期偏晚）"
              />
              <div className="flex flex-wrap items-center gap-4 text-[11px] text-ink-secondary">
                <div className="inline-flex items-center gap-1.5">
                  <Switch
                    id="opt-prefer-ai"
                    checked={optPreferAi}
                    onCheckedChange={setOptPreferAi}
                    aria-label="启用 AI 深度诊断"
                  />
                  <label htmlFor="opt-prefer-ai" className="cursor-pointer">
                    启用 AI 深度诊断
                  </label>
                </div>
                <div className="inline-flex items-center gap-1.5">
                  <Switch
                    id="opt-auto-apply"
                    checked={optAutoApply}
                    onCheckedChange={setOptAutoApply}
                    aria-label="生成后自动应用"
                  />
                  <label htmlFor="opt-auto-apply" className="cursor-pointer">
                    生成后自动应用
                  </label>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => void handleRunOptimizer(false)}>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>生成优化建议</span>
                </Button>
                <Button size="sm" variant="outline" onClick={() => void handleRunOptimizer(true)}>
                  一键优化并应用
                </Button>
              </div>
            </div>

            {optimizations.length > 0 && (
              <div className="flex flex-col gap-2.5 pt-1">
                {optimizations.slice(0, 5).map((run) => {
                  const clampedFields = Array.isArray(run.metrics?.clampedFields)
                    ? (run.metrics.clampedFields as string[])
                    : [];
                  return (
                    <div
                      key={run.id}
                      className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-3"
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-ink-primary">提案 #{run.id}</span>
                          <Badge
                            tone={
                              run.status === 'applied'
                                ? 'good'
                                : run.status === 'rejected'
                                  ? 'neutral'
                                  : 'info'
                            }
                          >
                            {run.status}
                          </Badge>
                          <Badge tone="outline">{run.analyzerMode}</Badge>
                        </div>
                        <span className="font-mono text-[10px] text-ink-muted">
                          样本 {run.sampleCount} 条
                        </span>
                      </div>

                      <MarkdownProse content={run.diagnosisMarkdown} />

                      {run.diff.length > 0 && (
                        <div className="mt-2 flex flex-col gap-1 rounded border border-border-subtle bg-surface-elevated p-2 font-mono text-[11px]">
                          {run.diff.map((d) => (
                            <div key={d.path} className="flex flex-wrap items-center gap-1.5">
                              <span className="text-ink-secondary">{d.path}:</span>
                              <span className="text-ink-muted line-through">
                                {JSON.stringify(d.before)}
                              </span>
                              <span>→</span>
                              <span className="font-semibold text-accent-jade">
                                {JSON.stringify(d.after)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {clampedFields.length > 0 && (
                        <p className="mt-1.5 text-[11px] text-accent-ochre">
                          已安全夹紧越界字段：{clampedFields.join('、')}
                        </p>
                      )}

                      {run.evidenceChartIds.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="text-ink-muted">证据卦例：</span>
                          {run.evidenceChartIds.map((cid) => (
                            <button
                              key={cid}
                              type="button"
                              onClick={() => onOpenChart?.(cid)}
                              className="rounded border border-border-subtle bg-surface-elevated px-1.5 py-0.5 font-mono text-accent-secondary hover:border-border-strong cursor-pointer"
                            >
                              {cid}
                            </button>
                          ))}
                        </div>
                      )}

                      {run.status === 'proposed' && (
                        <div className="mt-2.5 flex flex-wrap gap-2 border-t border-border-subtle pt-2">
                          <Button size="sm" onClick={() => void handleApplyProposal(run.id)}>
                            采纳并应用
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void handleRejectProposal(run.id)}
                          >
                            驳回提案
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>策略版本历史与一键回滚</CardTitle>
            <CardDescription>支持对比任意历史版本与当前生效策略的字段差异</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-xs">
            <div className="flex flex-col gap-2">
              {strategies.map((strat) => (
                <div
                  key={strat.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2"
                >
                  <div className="min-w-0 flex-1 basis-48">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="break-words font-semibold text-ink-primary">
                        v{strat.version} · {strat.name}
                      </span>
                      {strat.isActive && <Badge tone="good">生效中</Badge>}
                    </div>
                    <div className="break-words text-[11px] text-ink-muted">
                      {strat.changeSummary}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    {!strat.isActive && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setCompareVersionId(strat.id)}
                        >
                          对比 Diff
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void handleRollbackStrategy(strat.id)}
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>回滚</span>
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {compareStrategy && activeStrategy && (
              <div className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-canvas p-3">
                <div className="mb-1.5 font-semibold text-ink-primary">
                  版本差异：v{compareStrategy.version} → v{activeStrategy.version}
                </div>
                {strategyDiff.length === 0 ? (
                  <p className="text-ink-muted">两版本参数完全一致</p>
                ) : (
                  <ul className="flex flex-col gap-1">
                    {strategyDiff.map((d) => (
                      <li key={d.path} className="font-mono text-[11px] text-ink-secondary">
                        {d.label}: {JSON.stringify(d.before)} → {JSON.stringify(d.after)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <details className="rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-3">
              <summary className="cursor-pointer font-semibold text-ink-primary">
                <Shield className="mr-1 inline h-3.5 w-3.5 text-accent-primary" />
                六条不可篡改古典铁律（受内核强校验保护）
              </summary>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-ink-secondary">
                {IMMUTABLE_LAWS.map((law) => (
                  <li key={law}>{law}</li>
                ))}
              </ul>
            </details>
          </CardContent>
        </Card>
      </div>
    </TabsContent>
  );
}
