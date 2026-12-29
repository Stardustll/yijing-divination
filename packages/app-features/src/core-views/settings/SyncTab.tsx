import type {
  CloudSyncTargetConfig,
  SyncConflictDecision,
  SyncPreflightResponse
} from '@yijing/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Switch,
  TabsContent,
  useToast
} from '@yijing/ui';
import { FileDown, FileUp, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AppHostAdapter, HostAuthState, HostSyncStatus } from '../../host/types';
import { triggerBrowserDownload } from '../../lib/archive';

/** SyncTab 组件属性。 */
export interface SyncTabProps {
  host: AppHostAdapter;
  syncStatus: HostSyncStatus | null;
  onSyncStatusChange: (next: HostSyncStatus) => void;
  onAuthChange: (next: HostAuthState) => void;
  onReload: () => Promise<void>;
}

/**
 * 设置页 Tab 5：多通道同步中心（自建服务器 Sync v3 + 冲突预览弹窗 / WebDAV & S3 E2EE / `.yijing` v2 档案）。
 *
 * @param props 宿主适配器、同步状态与回调
 * @returns 多通道同步标签页内容
 */
export function SyncTab({
  host,
  syncStatus,
  onSyncStatusChange,
  onAuthChange,
  onReload
}: SyncTabProps) {
  const { toast } = useToast();
  const [serverUrlInput, setServerUrlInput] = useState(syncStatus?.serverUrl ?? '');
  const [preflight, setPreflight] = useState<SyncPreflightResponse | null>(null);
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const [conflictDecisions, setConflictDecisions] = useState<Record<string, SyncConflictDecision>>({});

  const [cloudProvider, setCloudProvider] = useState<'webdav' | 's3'>('webdav');
  const [cloudEndpoint, setCloudEndpoint] = useState('');
  const [cloudUserOrKey, setCloudUserOrKey] = useState('');
  const [cloudSecret, setCloudSecret] = useState('');
  const [cloudBucketOrPath, setCloudBucketOrPath] = useState('/yijing-sync');
  const [cloudRegion, setCloudRegion] = useState('auto');
  const [cloudPassphrase, setCloudPassphrase] = useState('');
  const archiveFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setServerUrlInput(syncStatus?.serverUrl ?? '');
    const ct = syncStatus?.cloudTarget;
    if (!ct) return;
    if (ct.provider === 'webdav') {
      setCloudProvider('webdav');
      setCloudEndpoint(ct.endpointUrl);
      setCloudUserOrKey(ct.username);
      setCloudBucketOrPath(ct.basePath || '/yijing-sync');
    } else {
      setCloudProvider('s3');
      setCloudEndpoint(ct.endpointUrl);
      setCloudUserOrKey(ct.accessKeyId);
      setCloudBucketOrPath(ct.bucket);
      setCloudRegion(ct.region || 'auto');
    }
  }, [syncStatus?.serverUrl, syncStatus?.cloudTarget]);

  const handleToggleAutoSync = async (enabled: boolean) => {
    if (!host.syncBridge.setAutoSyncEnabled) return;
    try {
      const next = await host.syncBridge.setAutoSyncEnabled(enabled);
      onSyncStatusChange(next);
      toast({
        title: enabled ? '已开启登录后自动同步' : '已切换为纯手动同步',
        description: enabled ? '登录即拉取，本地变更 1.5 秒后自动静默同步' : '仅在点击同步按钮时触发上传拉取',
        tone: 'good'
      });
    } catch (err) {
      toast({
        title: '切换自动同步失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleConnectServer = async () => {
    try {
      const next = await host.syncBridge.setServerUrl(serverUrlInput.trim() || null);
      onSyncStatusChange(next);
      const nextAuth = await host.apiClient.getAuthState();
      onAuthChange(nextAuth);
      toast({
        title: next.serverUrl ? `已指向服务器 ${next.serverUrl}` : '已切换为纯离线本地模式',
        tone: 'good'
      });
    } catch (err) {
      toast({
        title: '服务器地址配置失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handlePreflightSync = async () => {
    try {
      const pf = await host.syncBridge.preflightServerSync();
      setPreflight(pf);
      const defaults: Record<string, SyncConflictDecision> = {};
      for (const c of pf.conflicts) defaults[`${c.entity}:${c.key}`] = 'both';
      setConflictDecisions(defaults);
      setConflictModalOpen(true);
    } catch (err) {
      toast({
        title: '同步预检失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleConfirmServerSync = async () => {
    try {
      const decisions = (preflight?.conflicts ?? []).map((c) => ({
        entity: c.entity,
        key: c.key,
        decision: conflictDecisions[`${c.entity}:${c.key}`] ?? 'both'
      }));
      const res = await host.syncBridge.runServerSync(decisions);
      setConflictModalOpen(false);
      toast({
        title: '服务器 Sync v3 同步完成',
        description: `上传 ${res.report.pushed} 项，拉取 ${res.report.pulled} 项，新游标 #${res.nextCursor}`,
        tone: 'good'
      });
      await onReload();
    } catch (err) {
      toast({
        title: '执行同步失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleSaveCloudTarget = async () => {
    try {
      const target: CloudSyncTargetConfig =
        cloudProvider === 'webdav'
          ? {
              provider: 'webdav',
              endpointUrl: cloudEndpoint.trim(),
              basePath: cloudBucketOrPath.trim() || '/yijing-sync',
              username: cloudUserOrKey.trim(),
              password: cloudSecret || undefined
            }
          : {
              provider: 's3',
              endpointUrl: cloudEndpoint.trim(),
              region: cloudRegion.trim() || 'auto',
              bucket: cloudBucketOrPath.trim(),
              prefix: 'yijing-sync/',
              accessKeyId: cloudUserOrKey.trim(),
              secretAccessKey: cloudSecret || undefined,
              forcePathStyle: true
            };
      const next = await host.syncBridge.saveCloudTarget(target, cloudPassphrase || undefined);
      onSyncStatusChange(next);
      toast({ title: `已保存 ${cloudProvider.toUpperCase()} 端到端加密同步配置`, tone: 'good' });
    } catch (err) {
      toast({
        title: '云同步配置无效',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleRunCloudSync = async () => {
    try {
      const res = await host.syncBridge.runCloudSync(cloudPassphrase || undefined);
      toast({ title: res.summary, tone: 'good' });
      await onReload();
    } catch (err) {
      toast({
        title: '云同步失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleExportArchive = async () => {
    try {
      const archive = await host.syncBridge.exportArchive({ scope: 'full', includeAiKeys: false });
      triggerBrowserDownload(
        `yijing-backup-${new Date().toISOString().slice(0, 10)}.yijing`,
        JSON.stringify(archive, null, 2),
        'application/json;charset=utf-8'
      );
      toast({ title: '.yijing 便携备份已导出', tone: 'good' });
    } catch (err) {
      toast({
        title: '导出备份失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleImportArchive = async (file: File) => {
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const res = await host.syncBridge.importArchive(parsed);
      toast({
        title: '档案导入成功',
        description: `已合入 ${res.readings} 份卦录、${res.strategies} 个策略版本`,
        tone: 'good'
      });
      await onReload();
    } catch (err) {
      toast({
        title: '导入失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  return (
    <>
      <TabsContent value="sync" className="flex flex-col gap-4">
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle>自建服务器同步（Sync Protocol v3）</CardTitle>
                <Badge tone={syncStatus?.serverUrl ? 'good' : 'neutral'}>
                  {syncStatus?.serverUrl ? `游标 #${syncStatus.cursor}` : '未连接'}
                </Badge>
              </div>
              <CardDescription>
                支持单调 syncSeq 增量游标、变更预检与三选一（保留本地 / 云端 / 双留）冲突裁决
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-xs">
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                <Input
                  aria-label="自建服务器地址"
                  className="min-w-0 flex-1"
                  value={serverUrlInput}
                  onChange={(e) => setServerUrlInput(e.target.value)}
                  placeholder="https://yijing.example.com（留空切回纯离线）"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleConnectServer()}
                  className="w-full shrink-0 sm:w-auto"
                >
                  应用
                </Button>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
                <div className="min-w-0">
                  <div className="font-medium text-ink-primary">登录后自动同步</div>
                  <div className="text-[11px] text-ink-muted">
                    开启后登录即拉取，本地修改 1.5 秒防抖自动同步；关闭后仅手动点击同步
                  </div>
                </div>
                <Switch
                  aria-label="登录后自动同步"
                  checked={syncStatus?.autoSyncEnabled !== false}
                  onCheckedChange={(checked) => void handleToggleAutoSync(checked)}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={() => void handlePreflightSync()} disabled={!syncStatus?.serverUrl}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>同步预检与冲突预览</span>
                </Button>
                {syncStatus?.lastSyncedAt && (
                  <span className="font-mono text-[11px] text-ink-muted">
                    上次同步：{syncStatus.lastSyncedAt.slice(0, 19).replace('T', ' ')}
                  </span>
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>个人云端到端加密同步（WebDAV / S3）</CardTitle>
              <CardDescription>
                本地 AES-GCM + PBKDF2 加密后上传至自有网盘或对象存储，零第三方明文暴露
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2.5 text-xs">
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant={cloudProvider === 'webdav' ? 'primary' : 'outline'}
                  onClick={() => setCloudProvider('webdav')}
                >
                  WebDAV
                </Button>
                <Button
                  size="sm"
                  variant={cloudProvider === 's3' ? 'primary' : 'outline'}
                  onClick={() => setCloudProvider('s3')}
                >
                  S3 兼容对象存储
                </Button>
              </div>
              <Input
                aria-label="云同步端点 URL"
                value={cloudEndpoint}
                onChange={(e) => setCloudEndpoint(e.target.value)}
                placeholder={cloudProvider === 'webdav' ? 'https://dav.example.com' : 'https://s3.example.com'}
              />
              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  aria-label={cloudProvider === 'webdav' ? 'WebDAV 用户名' : 'Access Key ID'}
                  value={cloudUserOrKey}
                  onChange={(e) => setCloudUserOrKey(e.target.value)}
                  placeholder={cloudProvider === 'webdav' ? '用户名' : 'Access Key ID'}
                />
                <Input
                  aria-label={cloudProvider === 'webdav' ? 'WebDAV 密码' : 'Secret Access Key'}
                  type="password"
                  value={cloudSecret}
                  onChange={(e) => setCloudSecret(e.target.value)}
                  placeholder={cloudProvider === 'webdav' ? '密码 / 应用专用口令' : 'Secret Access Key'}
                />
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  aria-label={cloudProvider === 'webdav' ? '远端目录' : 'Bucket 名称'}
                  value={cloudBucketOrPath}
                  onChange={(e) => setCloudBucketOrPath(e.target.value)}
                  placeholder={cloudProvider === 'webdav' ? '/yijing-sync' : 'my-yijing-bucket'}
                />
                {cloudProvider === 's3' ? (
                  <Input
                    aria-label="S3 Region"
                    value={cloudRegion}
                    onChange={(e) => setCloudRegion(e.target.value)}
                    placeholder="auto / us-east-1"
                  />
                ) : (
                  <Input
                    aria-label="E2EE 加密口令"
                    type="password"
                    value={cloudPassphrase}
                    onChange={(e) => setCloudPassphrase(e.target.value)}
                    placeholder="端到端加密口令"
                  />
                )}
              </div>
              {cloudProvider === 's3' && (
                <Input
                  aria-label="E2EE 加密口令"
                  type="password"
                  value={cloudPassphrase}
                  onChange={(e) => setCloudPassphrase(e.target.value)}
                  placeholder="端到端加密口令"
                />
              )}
              <div className="flex flex-wrap gap-2 pt-1">
                <Button size="sm" variant="outline" onClick={() => void handleSaveCloudTarget()}>
                  保存云端配置
                </Button>
                <Button size="sm" onClick={() => void handleRunCloudSync()}>
                  立即 E2EE 同步
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>便携离线档案（.yijing v2）</CardTitle>
            <CardDescription>无需任何服务器即可跨设备完整迁移卦录、验卦、AI 对话与策略历史</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => void handleExportArchive()}>
              <FileDown className="h-3.5 w-3.5" />
              <span>导出完整 .yijing 备份</span>
            </Button>
            <Button size="sm" variant="outline" onClick={() => archiveFileRef.current?.click()}>
              <FileUp className="h-3.5 w-3.5" />
              <span>导入 .yijing 档案</span>
            </Button>
            <input
              ref={archiveFileRef}
              type="file"
              accept=".yijing,.json,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportArchive(f);
                e.target.value = '';
              }}
            />
          </CardContent>
        </Card>
      </TabsContent>

      <Dialog open={conflictModalOpen} onOpenChange={setConflictModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>服务器同步预检与冲突裁决</DialogTitle>
            <DialogDescription>
              待上传 {preflight?.toPushCount ?? 0} 项 · 待拉取 {preflight?.toPullCount ?? 0} 项 ·
              检测到 {preflight?.conflicts.length ?? 0} 项冲突
            </DialogDescription>
          </DialogHeader>

          <div className="flex max-h-72 flex-col gap-2 overflow-y-auto text-xs">
            {!preflight || preflight.conflicts.length === 0 ? (
              <p className="rounded-[var(--radius-control)] border border-accent-jade-border bg-accent-jade-soft p-3 text-accent-jade">
                未发现数据冲突，可直接安全执行双向增量合并。
              </p>
            ) : (
              preflight.conflicts.map((conflict) => {
                const mapKey = `${conflict.entity}:${conflict.key}`;
                const chosen = conflictDecisions[mapKey] ?? 'both';
                return (
                  <div
                    key={mapKey}
                    className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0 break-all font-mono font-semibold text-ink-primary">
                        [{conflict.entity}] {conflict.key}
                      </span>
                      <Badge tone="warn">冲突</Badge>
                    </div>
                    <div className="break-words text-[11px] text-ink-muted">
                      本地更新：{conflict.local.updatedAt.slice(0, 19)} ｜ 云端更新：
                      {conflict.cloud.updatedAt.slice(0, 19)}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {(['local', 'cloud', 'both'] as SyncConflictDecision[]).map((dec) => (
                        <Button
                          key={dec}
                          size="sm"
                          variant={chosen === dec ? 'primary' : 'outline'}
                          onClick={() =>
                            setConflictDecisions((prev) => ({ ...prev, [mapKey]: dec }))
                          }
                        >
                          {dec === 'local' ? '保留本地' : dec === 'cloud' ? '采用云端' : '双份保留'}
                        </Button>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setConflictModalOpen(false)}>
              取消
            </Button>
            <Button onClick={() => void handleConfirmServerSync()}>确认执行同步</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
