import type { AiConfigRecord, AiProvider, AiStatus, ReasoningEffort } from '@yijing/contracts';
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
  TabsContent,
  useToast
} from '@yijing/ui';
import { Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { AppHostAdapter } from '../../host/types';
import { AI_PROVIDER_PRESETS } from '../../lib/aiPresets';

const DEFAULT_AI_PROVIDER: AiProvider = 'deepseek';
const DEFAULT_AI_PRESET = AI_PROVIDER_PRESETS.find(
  (preset) => preset.provider === DEFAULT_AI_PROVIDER
)!;

/** AiConfigTab 组件属性。 */
export interface AiConfigTabProps {
  host: AppHostAdapter;
  aiConfigs: AiConfigRecord[];
  aiStatus: AiStatus | null;
  onReload: () => Promise<void>;
}

/**
 * 设置页 Tab 3：私有 AI 渠道 CRUD、托管渠道只读选择、模型列表拉取与连通探测。
 *
 * @param props 宿主适配器、渠道列表、当前状态与刷新回调
 * @returns AI 服务配置标签页内容
 */
export function AiConfigTab({ host, aiConfigs, aiStatus, onReload }: AiConfigTabProps) {
  const { toast } = useToast();
  const [editingId, setEditingId] = useState<number | null>(null);
  const [aiName, setAiName] = useState('');
  const [aiProvider, setAiProvider] = useState<AiProvider>(DEFAULT_AI_PROVIDER);
  const [aiBaseUrl, setAiBaseUrl] = useState(DEFAULT_AI_PRESET.defaultBaseUrl);
  const [aiModel, setAiModel] = useState(DEFAULT_AI_PRESET.defaultModel);
  const [aiApiKey, setAiApiKey] = useState('');
  const [aiReasoning, setAiReasoning] = useState<ReasoningEffort>('auto');
  const [aiContextWindow, setAiContextWindow] = useState(
    String(DEFAULT_AI_PRESET.defaultContextWindow)
  );
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchedModelsSource, setFetchedModelsSource] = useState<'remote' | 'preset' | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);

  const editingConfig = editingId !== null ? aiConfigs.find((c) => c.id === editingId) ?? null : null;
  const currentAiPreset = AI_PROVIDER_PRESETS.find((preset) => preset.provider === aiProvider)!;

  const resetForm = () => {
    setEditingId(null);
    setAiName('');
    setAiProvider(DEFAULT_AI_PROVIDER);
    setAiBaseUrl(DEFAULT_AI_PRESET.defaultBaseUrl);
    setAiModel(DEFAULT_AI_PRESET.defaultModel);
    setAiApiKey('');
    setAiReasoning('auto');
    setAiContextWindow(String(DEFAULT_AI_PRESET.defaultContextWindow));
    setFetchedModels([]);
    setFetchedModelsSource(null);
  };

  const handleStartEdit = (cfg: AiConfigRecord) => {
    setEditingId(cfg.id);
    setAiName(cfg.name);
    setAiProvider(cfg.provider);
    setAiBaseUrl(cfg.baseUrl);
    setAiModel(cfg.model);
    setAiApiKey('');
    setAiReasoning(cfg.reasoningEffort);
    setAiContextWindow(String(cfg.contextWindow));
    setFetchedModels([]);
    setFetchedModelsSource(null);
  };

  const handleSelectProviderPreset = (provider: AiProvider) => {
    setAiProvider(provider);
    setFetchedModels([]);
    setFetchedModelsSource(null);
    const preset = AI_PROVIDER_PRESETS.find((p) => p.provider === provider);
    if (preset) {
      setAiBaseUrl(preset.defaultBaseUrl);
      setAiModel(preset.defaultModel);
      setAiContextWindow(String(preset.defaultContextWindow));
      if (!aiName.trim()) setAiName(preset.label);
    }
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    try {
      const res = await host.apiClient.fetchAiModels({
        ...(editingConfig ? { id: editingConfig.id } : {}),
        provider: aiProvider,
        baseUrl: aiBaseUrl.trim(),
        apiKey: aiApiKey.trim() || undefined
      });
      setFetchedModels(res.models);
      setFetchedModelsSource(res.source);
      if (res.models.length > 0 && (!aiModel.trim() || !res.models.includes(aiModel.trim()))) {
        setAiModel(res.models[0]!);
      }
      toast({
        title:
          res.source === 'remote'
            ? `已从远端拉取 ${res.models.length} 个可用模型`
            : `已加载 ${res.models.length} 个预设推荐模型`,
        description: res.error ? `远端提示：${res.error}` : undefined,
        tone: res.ok && res.source === 'remote' ? 'good' : 'warn'
      });
    } catch (err) {
      toast({
        title: '拉取模型列表失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSaveAiConfig = async () => {
    if (!aiName.trim()) {
      toast({ title: '请填写配置名称', tone: 'warn' });
      return;
    }
    try {
      await host.storage.upsertAiConfig({
        ...(editingConfig ? { id: editingConfig.id } : {}),
        name: aiName.trim(),
        provider: aiProvider,
        baseUrl: aiBaseUrl.trim(),
        apiKey: aiApiKey.trim() || undefined,
        model: aiModel.trim(),
        contextWindow: Number(aiContextWindow) || currentAiPreset.defaultContextWindow,
        reasoningEffort: aiReasoning,
        isActive: editingConfig ? editingConfig.isActive : true
      });
      toast({
        title: editingConfig ? 'AI 渠道修改已保存' : 'AI 渠道配置已保存并设为当前激活',
        tone: 'good'
      });
      resetForm();
      await onReload();
    } catch (err) {
      toast({
        title: '保存 AI 渠道失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleTestAi = async (cfg?: AiConfigRecord) => {
    try {
      const res = await host.apiClient.testAiConnection(
        cfg
          ? { id: cfg.id, provider: cfg.provider, baseUrl: cfg.baseUrl, model: cfg.model }
          : {
              ...(editingConfig ? { id: editingConfig.id } : {}),
              provider: aiProvider,
              baseUrl: aiBaseUrl.trim(),
              apiKey: aiApiKey.trim() || undefined,
              model: aiModel.trim()
            }
      );
      toast({
        title: res.ok ? `连通正常（${res.latencyMs}ms）` : '连通探测失败',
        description: res.ok ? `${res.provider} / ${res.model}` : res.error,
        tone: res.ok ? 'good' : 'danger'
      });
    } catch (err) {
      toast({
        title: '连通探测异常',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleActivateAi = async (cfg: AiConfigRecord) => {
    try {
      await host.storage.activateAiConfig(cfg.id);
      toast({ title: `已切换 AI 渠道为 ${cfg.name}`, tone: 'good' });
      await onReload();
    } catch (err) {
      toast({
        title: '切换 AI 渠道失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleDeleteAi = async (cfg: AiConfigRecord) => {
    try {
      await host.storage.deleteAiConfig(cfg.id);
      if (editingId === cfg.id) {
        resetForm();
      }
      toast({ title: `已删除 AI 渠道 ${cfg.name}`, tone: 'neutral' });
      await onReload();
    } catch (err) {
      toast({
        title: '删除 AI 渠道失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  return (
    <TabsContent value="ai" className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>已配置的 AI 渠道（含托管与私有）</CardTitle>
          <CardDescription>
            {aiStatus?.provider ? `当前激活：${aiStatus.name}（${aiStatus.model}）` : '尚未配置 AI 渠道'}
            {aiStatus?.managedQuota?.dailyLimit
              ? ` · 托管日配额剩余 ${aiStatus.managedQuota.remaining ?? 0}/${aiStatus.managedQuota.dailyLimit}`
              : ''}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2.5">
          {aiConfigs.length === 0 && (
            <div className="rounded-[var(--radius-control)] border border-dashed border-border-subtle bg-surface-elevated p-3 text-xs leading-relaxed text-ink-muted">
              尚未配置 AI 渠道。请在右侧选择服务商预设并填写 API Key 后保存，或联系管理员启用托管渠道。
            </div>
          )}
          {aiConfigs.map((cfg) => {
            const isEditing = editingId === cfg.id;
            return (
              <div
                key={cfg.id}
                data-ai-config-id={cfg.id}
                data-editing={isEditing ? 'true' : undefined}
                className={
                  isEditing
                    ? 'flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-accent-secondary-border bg-accent-secondary-soft p-3 text-xs ring-1 ring-accent-secondary-border transition-colors'
                    : 'flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3 text-xs transition-colors'
                }
              >
                <div className="min-w-0 flex-1 basis-40">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-ink-primary">{cfg.name}</span>
                    <Badge tone="neutral">{cfg.provider}</Badge>
                    {cfg.isManaged && <Badge tone="info">站点托管</Badge>}
                    {cfg.isActive && <Badge tone="good">使用中</Badge>}
                    {isEditing && <Badge tone="info">编辑中</Badge>}
                  </div>
                  <div className="mt-0.5 break-words font-mono text-[11px] text-ink-muted">
                    {cfg.model || '默认模型'} · 推理强度：{cfg.reasoningEffort}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {!cfg.isActive && (
                    <Button size="sm" variant="outline" onClick={() => void handleActivateAi(cfg)}>
                      启用
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => void handleTestAi(cfg)}>
                    测速
                  </Button>
                  {!cfg.readOnly && (
                    <>
                      <Button
                        size="sm"
                        variant={isEditing ? 'secondary' : 'ghost'}
                        onClick={() => handleStartEdit(cfg)}
                      >
                        <Pencil className="h-3 w-3" />
                        <span>编辑</span>
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`删除 AI 配置 ${cfg.name}`}
                        onClick={() => void handleDeleteAi(cfg)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>{editingConfig ? '编辑私有 AI 渠道' : '新增私有 AI 渠道'}</CardTitle>
          <CardDescription>
            {editingConfig
              ? `正在编辑：${editingConfig.name}（变更服务商或 Base URL 时需重新填写 API Key；修改后点击保存即可更新）`
              : '密钥仅在本地或经服务器 AES-256-GCM 密库保护，前端绝不回显明文'}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-xs">
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="ai-provider" className="text-ink-secondary">
                服务商预设
              </label>
              <Select
                value={aiProvider}
                onValueChange={(v) => handleSelectProviderPreset(v as AiProvider)}
              >
                <SelectTrigger id="ai-provider" aria-label="服务商预设" className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AI_PROVIDER_PRESETS.map((p) => (
                    <SelectItem key={p.provider} value={p.provider}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ai-name" className="text-ink-secondary">
                配置名称
              </label>
              <Input
                id="ai-name"
                value={aiName}
                onChange={(e) => setAiName(e.target.value)}
                placeholder="如：主力 DeepSeek"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="ai-baseurl" className="text-ink-secondary">
              Base URL
            </label>
            <Input
              id="ai-baseurl"
              value={aiBaseUrl}
              onChange={(e) => setAiBaseUrl(e.target.value)}
              placeholder={currentAiPreset.defaultBaseUrl}
            />
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="ai-model" className="text-ink-secondary">
                  模型名称
                </label>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={fetchingModels}
                  onClick={() => void handleFetchModels()}
                  className="h-6 shrink-0 px-2 text-[11px]"
                >
                  <RefreshCw className={`h-3 w-3 ${fetchingModels ? 'animate-spin' : ''}`} />
                  <span>{fetchingModels ? '拉取中…' : '拉取模型列表'}</span>
                </Button>
              </div>
              <Input
                id="ai-model"
                value={aiModel}
                onChange={(e) => setAiModel(e.target.value)}
                placeholder={currentAiPreset.defaultModel}
              />
              {fetchedModels.length > 0 && (
                <div className="flex flex-col gap-1 pt-1">
                  <div className="flex items-center gap-1.5">
                    <Badge tone={fetchedModelsSource === 'remote' ? 'good' : 'warn'}>
                      {fetchedModelsSource === 'remote'
                        ? `远端已拉取 ${fetchedModels.length} 个`
                        : `预设推荐 ${fetchedModels.length} 个`}
                    </Badge>
                  </div>
                  <Select
                    value={fetchedModels.includes(aiModel) ? aiModel : fetchedModels[0]}
                    onValueChange={(v) => setAiModel(v)}
                  >
                    <SelectTrigger aria-label="从拉取结果选择模型" className="h-8 text-xs">
                      <SelectValue placeholder="选择可用模型…" />
                    </SelectTrigger>
                    <SelectContent>
                      {fetchedModels.map((m) => (
                        <SelectItem key={m} value={m}>
                          {m}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ai-reasoning" className="text-ink-secondary">
                推理深度（Reasoning Effort）
              </label>
              <Select
                value={aiReasoning}
                onValueChange={(v) => setAiReasoning(v as ReasoningEffort)}
              >
                <SelectTrigger id="ai-reasoning" aria-label="推理深度（Reasoning Effort）" className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">自动（auto）</SelectItem>
                  <SelectItem value="off">关闭（off）</SelectItem>
                  <SelectItem value="low">轻量（low）</SelectItem>
                  <SelectItem value="medium">均衡（medium）</SelectItem>
                  <SelectItem value="high">深度（high）</SelectItem>
                  <SelectItem value="max">极限（max）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="ai-key" className="text-ink-secondary">
                API Key
              </label>
              <Input
                id="ai-key"
                type="password"
                value={aiApiKey}
                onChange={(e) => setAiApiKey(e.target.value)}
                placeholder={
                  editingConfig?.hasApiKey ? '已保存加密密钥，留空则保持不变' : 'sk-...'
                }
              />
              {editingConfig?.hasApiKey && (
                <span className="text-[11px] text-ink-muted">已保存加密密钥，留空则保持不变</span>
              )}
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="ai-ctx" className="text-ink-secondary">
                上下文窗口（Tokens）
              </label>
              <Input
                id="ai-ctx"
                type="number"
                value={aiContextWindow}
                onChange={(e) => setAiContextWindow(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" onClick={() => void handleSaveAiConfig()}>
              {editingConfig ? '保存修改' : '保存并激活'}
            </Button>
            {editingConfig && (
              <Button size="sm" variant="ghost" onClick={resetForm}>
                取消编辑
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => void handleTestAi()}>
              测试连通性
            </Button>
          </div>
        </CardContent>
      </Card>
    </TabsContent>
  );
}
