import type {
  AdminReconciliationStats,
  AdminSanitizedBackupExport,
  SystemHealthStatus,
  SystemReadyStatus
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
import { Database, Download, HeartPulse, RefreshCw, Upload } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { HostAdminApi } from '../host/types';
import { triggerBrowserDownload } from '../lib/archive';

/** SystemDataWorkspace 管理工作区 5 属性。 */
export interface SystemDataWorkspaceProps {
  adminApi: HostAdminApi;
}

/**
 * 管理工作区 5：系统健康与数据治理
 * （运行健康与 Vault 状态诊断、存储对账巡检、全站脱敏备份导出、显式确认码 `RESTORE_CONFIRMED` 恢复、
 * 旧版 v1.4.3 DB/JSON `IMPORT_LEGACY_V1_CONFIRMED` 迁移导入）。
 *
 * @param props 管理员 API 实例
 * @returns 系统健康与数据治理面板
 */
export function SystemDataWorkspace({ adminApi }: SystemDataWorkspaceProps) {
  const { toast } = useToast();
  const [health, setHealth] = useState<SystemHealthStatus | null>(null);
  const [ready, setReady] = useState<SystemReadyStatus | null>(null);
  const [recon, setRecon] = useState<AdminReconciliationStats | null>(null);

  const [restoreConfirm, setRestoreConfirm] = useState('');
  const [restoreBackupJson, setRestoreBackupJson] = useState('');
  const [legacyConfirm, setLegacyConfirm] = useState('');
  const [legacySourcePath, setLegacySourcePath] = useState('');

  const load = useCallback(async () => {
    const [h, r, rec] = await Promise.all([
      adminApi.getHealth(),
      adminApi.getReady(),
      adminApi.getReconciliation()
    ]);
    setHealth(h);
    setReady(r);
    setRecon(rec);
  }, [adminApi]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleExportBackup = async () => {
    const data = await adminApi.exportSanitizedBackup();
    triggerBrowserDownload(
      `yijing-admin-backup-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(data, null, 2),
      'application/json;charset=utf-8'
    );
    toast({ title: '已导出脱敏全站备份（零明文密钥与哈希）', tone: 'good' });
  };

  const handleRestoreBackup = async () => {
    if (restoreConfirm.trim() !== 'RESTORE_CONFIRMED') {
      toast({ title: '请输入精确确认口令 RESTORE_CONFIRMED', tone: 'warn' });
      return;
    }
    try {
      const backup = JSON.parse(restoreBackupJson) as AdminSanitizedBackupExport;
      const res = await adminApi.restoreSanitizedBackup({
        confirm: 'RESTORE_CONFIRMED',
        mode: 'merge',
        dryRun: false,
        backup
      });
      toast({ title: '全站恢复执行完成', description: res.summary, tone: 'good' });
      setRestoreConfirm('');
      await load();
    } catch (err) {
      toast({
        title: '备份恢复失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleImportLegacyV1 = async () => {
    if (legacyConfirm.trim() !== 'IMPORT_LEGACY_V1_CONFIRMED') {
      toast({ title: '请输入精确确认口令 IMPORT_LEGACY_V1_CONFIRMED', tone: 'warn' });
      return;
    }
    if (!legacySourcePath.trim()) {
      toast({ title: '请输入旧版 v1.4.3 SQLite 文件路径', tone: 'warn' });
      return;
    }
    const res = await adminApi.importLegacyV1({
      confirm: 'IMPORT_LEGACY_V1_CONFIRMED',
      sourceType: 'sqlite_v1_4_3',
      sourcePath: legacySourcePath.trim(),
      dryRun: false
    });
    toast({ title: 'v1.4.3 无损迁移完成', description: res.summary, tone: 'good' });
    setLegacyConfirm('');
    await load();
  };

  return (
    <div className="flex flex-col gap-4" data-admin-workspace="system_data">
      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex min-w-0 flex-wrap items-center gap-1.5">
                <HeartPulse className="h-4 w-4 shrink-0 text-accent-jade" />
                <span>运行健康与密库诊断</span>
              </CardTitle>
              <Button size="sm" variant="ghost" className="shrink-0" onClick={load}>
                <RefreshCw className="h-3.5 w-3.5" />
                <span>刷新</span>
              </Button>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-xs">
            {health && (
              <>
                <div className="flex flex-wrap gap-1.5">
                  <Badge tone={health.ok ? 'good' : 'danger'}>状态：{health.status}</Badge>
                  <Badge tone="info">模式：{health.runtimeMode}</Badge>
                  <Badge tone="neutral">协议 v{health.protocolVersion}</Badge>
                  <Badge tone={health.vault.active ? 'good' : 'warn'}>
                    Vault：{health.vault.active ? `已加密(${health.vault.source})` : '未启用'}
                  </Badge>
                </div>
                <div className="font-mono text-[11px] text-ink-muted">
                  版本 v{health.version} · 已运行 {health.uptimeSec}s · 就绪检查：DB=
                  {ready?.checks.database ? 'OK' : 'ERR'} / Corpus=
                  {ready?.checks.corpus ? 'OK' : 'ERR'}
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Database className="h-4 w-4 shrink-0 text-accent-secondary" />
              <span>数据一致性与游标对账</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-2 text-xs">
            {recon && (
              <>
                <div>总用户：{recon.totalUsers}</div>
                <div>总卦录：{recon.totalReadings}</div>
                <div>软删卦录：{recon.softDeletedReadings}</div>
                <div>同步游标头：#{recon.syncCursorHead}</div>
                <div>孤立验卦：{recon.orphanedVerifications}</div>
                <div>孤立解卦：{recon.orphanedInterpretations}</div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>全站脱敏备份与显式确认恢复</CardTitle>
          <CardDescription>
            导出严格剔除密码哈希、会话令牌与用户私有 AI 密钥；恢复须输入确认口令{' '}
            <code className="font-mono">RESTORE_CONFIRMED</code>
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-xs">
          <Button size="sm" className="self-start" onClick={handleExportBackup}>
            <Download className="h-3.5 w-3.5" />
            <span>导出全站脱敏备份 JSON</span>
          </Button>
          <div className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
            <Input
              aria-label="粘贴脱敏备份 JSON"
              value={restoreBackupJson}
              onChange={(e) => setRestoreBackupJson(e.target.value)}
              placeholder='粘贴 yijing-admin-backup JSON 内容…'
            />
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label="恢复确认口令"
                value={restoreConfirm}
                onChange={(e) => setRestoreConfirm(e.target.value)}
                placeholder="输入 RESTORE_CONFIRMED"
                className="max-w-xs font-mono"
              />
              <Button
                size="sm"
                variant="danger"
                disabled={restoreConfirm.trim() !== 'RESTORE_CONFIRMED'}
                onClick={handleRestoreBackup}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>执行恢复</span>
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>旧版 v1.4.3 SQLite / JSON 无损迁移导入</CardTitle>
          <CardDescription>
            须输入精确确认口令 <code className="font-mono">IMPORT_LEGACY_V1_CONFIRMED</code>
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2 text-xs">
          <Input
            aria-label="v1.4.3 数据库路径"
            value={legacySourcePath}
            onChange={(e) => setLegacySourcePath(e.target.value)}
            placeholder="/data/yijing-v1.4.3.db"
            className="max-w-xs font-mono"
          />
          <Input
            aria-label="旧版迁移确认口令"
            value={legacyConfirm}
            onChange={(e) => setLegacyConfirm(e.target.value)}
            placeholder="输入 IMPORT_LEGACY_V1_CONFIRMED"
            className="max-w-xs font-mono"
          />
          <Button
            size="sm"
            variant="danger"
            disabled={legacyConfirm.trim() !== 'IMPORT_LEGACY_V1_CONFIRMED'}
            onClick={handleImportLegacyV1}
          >
            启动 v1.4.3 导入
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
