import type { ArchiveScope } from '@yijing/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  useToast
} from '@yijing/ui';
import { useRef, useState } from 'react';
import type { AppHostAdapter } from '../host/types';
import { triggerBrowserDownload } from '../lib/archive';

/** ArchiveTransferDialog 组件属性。 */
export interface ArchiveTransferDialogProps {
  host: AppHostAdapter;
  exportOpen: boolean;
  onExportOpenChange: (open: boolean) => void;
  chartIds?: string[];
  onImported?: () => Promise<void> | void;
  renderImportTrigger?: (trigger: () => void) => React.ReactNode;
}

/**
 * 统一的 `.yijing` v2 便携档案导出/导入对话组件：
 * - 导出：支持范围选择（`full` / `readings` / `strategies`）、含个人 AI 密钥开关与可选口令加密（AES-256-GCM）；
 * - 导入：优先走宿主 `importFile` 原生文件选择，否则回退隐藏 `<input type="file">`；识别加密档案时自动弹出解密口令对话框。
 *
 * @param props 宿主适配器、导出弹窗受控开关与导入完成回调
 * @returns 导出/导入对话框集合
 */
export function ArchiveTransferDialog({
  host,
  exportOpen,
  onExportOpenChange,
  chartIds,
  onImported,
  renderImportTrigger
}: ArchiveTransferDialogProps) {
  const { toast } = useToast();
  const [scope, setScope] = useState<ArchiveScope>('full');
  const [includeAiKeys, setIncludeAiKeys] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [exporting, setExporting] = useState(false);

  const [pendingEncrypted, setPendingEncrypted] = useState<unknown>(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const runImportPayload = async (raw: unknown, secret?: string): Promise<boolean> => {
    setImporting(true);
    try {
      const res = await host.syncBridge.importArchive(raw, secret);
      toast({
        title: '档案导入成功',
        description: `已合入 ${res.readings} 份卦录、${res.strategies} 个策略版本`,
        tone: 'good'
      });
      setPendingEncrypted(null);
      setImportPassphrase('');
      await onImported?.();
      return true;
    } catch (err) {
      toast({
        title: secret ? '解密或导入失败（请核对口令）' : '导入失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
      return false;
    } finally {
      setImporting(false);
    }
  };

  const handleParsedText = async (text: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      toast({ title: '无法解析档案文件', description: '请确认文件为有效的 .yijing JSON', tone: 'danger' });
      return;
    }
    const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    if (obj && (obj.format === 'yijing-archive-encrypted' || obj.encrypted === true || 'cipher' in obj)) {
      setPendingEncrypted(parsed);
      setImportPassphrase('');
      return;
    }
    await runImportPayload(parsed);
  };

  const handleTriggerImport = async () => {
    if (host.importFile) {
      try {
        const picked = await host.importFile('.yijing,.json,application/json');
        if (!picked) return;
        await handleParsedText(picked.content);
      } catch (err) {
        toast({
          title: '读取档案文件失败',
          description: err instanceof Error ? err.message : String(err),
          tone: 'danger'
        });
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleExport = async () => {
    if (passphrase && passphrase !== confirmPassphrase) {
      toast({ title: '两次输入的加密口令不一致', tone: 'warn' });
      return;
    }
    setExporting(true);
    try {
      const archive = await host.syncBridge.exportArchive({
        scope,
        includeAiKeys,
        passphrase: passphrase || undefined,
        ...(chartIds && chartIds.length > 0 ? { chartIds } : {})
      });
      const filename = `yijing-backup-${new Date().toISOString().slice(0, 10)}.yijing`;
      const content = JSON.stringify(archive, null, 2);
      const mimeType = 'application/json;charset=utf-8';
      const handled = host.exportFile ? await host.exportFile(filename, content, mimeType) : false;
      if (!handled) {
        triggerBrowserDownload(filename, content, mimeType);
      }
      toast({
        title: passphrase ? '.yijing 加密档案已导出' : '.yijing 便携备份已导出',
        tone: 'good'
      });
      setPassphrase('');
      setConfirmPassphrase('');
      onExportOpenChange(false);
    } catch (err) {
      toast({
        title: '导出备份失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      {renderImportTrigger?.(() => void handleTriggerImport())}
      <input
        ref={fileInputRef}
        type="file"
        accept=".yijing,.json,application/json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void file.text().then(handleParsedText);
          }
          e.target.value = '';
        }}
      />

      <Dialog open={exportOpen} onOpenChange={onExportOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>导出便携离线档案（.yijing v2）</DialogTitle>
            <DialogDescription>
              {chartIds && chartIds.length > 0
                ? `当前已选中 ${chartIds.length} 份卦录进行子集导出，可选含密钥与 AES-256-GCM 口令加密`
                : '可按需选择导出范围、是否包含个人 AI 密钥，并可选设置 AES-256-GCM 口令加密'}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3 text-xs">
            <div className="flex flex-col gap-1">
              <label htmlFor="archive-export-scope" className="text-ink-secondary">
                导出范围
              </label>
              <Select value={scope} onValueChange={(v) => setScope(v as ArchiveScope)}>
                <SelectTrigger id="archive-export-scope" aria-label="导出范围" className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">全部数据（卦录 / 验卦 / 策略 / 渠道）</SelectItem>
                  <SelectItem value="readings">仅卦录与验卦</SelectItem>
                  <SelectItem value="strategies">仅策略版本</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated px-3 py-2">
              <div className="min-w-0">
                <label htmlFor="archive-include-keys" className="font-medium text-ink-primary cursor-pointer">
                  包含个人 AI 密钥
                </label>
                {includeAiKeys && (
                  <p className="mt-0.5 text-[11px] text-accent-ochre">
                    强烈建议同时设置加密口令，避免密钥明文留存于离线文件
                  </p>
                )}
              </div>
              <Switch
                id="archive-include-keys"
                aria-label="包含个人 AI 密钥"
                checked={includeAiKeys}
                onCheckedChange={setIncludeAiKeys}
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="archive-export-pass" className="text-ink-secondary">
                  加密口令（可选）
                </label>
                <Input
                  id="archive-export-pass"
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="留空则明文导出"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="archive-export-pass-confirm" className="text-ink-secondary">
                  确认加密口令
                </label>
                <Input
                  id="archive-export-pass-confirm"
                  type="password"
                  value={confirmPassphrase}
                  onChange={(e) => setConfirmPassphrase(e.target.value)}
                  placeholder="再次输入口令"
                />
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => onExportOpenChange(false)}>
              取消
            </Button>
            <Button disabled={exporting} onClick={() => void handleExport()}>
              {exporting ? '正在导出…' : '确认导出'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={pendingEncrypted !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingEncrypted(null);
            setImportPassphrase('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>输入档案解密口令</DialogTitle>
            <DialogDescription>
              检测到该 `.yijing` v2 档案已启用 AES-256-GCM 加密，请输入导出时设置的口令
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1 text-xs">
            <label htmlFor="archive-import-pass" className="text-ink-secondary">
              解密口令
            </label>
            <Input
              id="archive-import-pass"
              type="password"
              value={importPassphrase}
              onChange={(e) => setImportPassphrase(e.target.value)}
              placeholder="输入解密口令…"
            />
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setPendingEncrypted(null);
                setImportPassphrase('');
              }}
            >
              取消
            </Button>
            <Button
              disabled={importing || !importPassphrase}
              onClick={() => void runImportPayload(pendingEncrypted, importPassphrase)}
            >
              {importing ? '正在解密…' : '解密并导入'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
