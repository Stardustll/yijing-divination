import type {
  AnnouncementAudience,
  AnnouncementLevel,
  AnnouncementRecord,
  AuditLogRecord
} from '@yijing/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  useToast
} from '@yijing/ui';
import { Megaphone, Plus, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { HostAdminApi } from '../host/types';
import { ANNOUNCEMENT_LEVEL_TONE } from '../lib/labels';

/** AnnouncementsAuditWorkspace 管理工作区 4 属性。 */
export interface AnnouncementsAuditWorkspaceProps {
  adminApi: HostAdminApi;
}

/**
 * 管理工作区 4：公告与安全审计（全站公告 CRUD 与按 `requestId` 追踪的安全审计日志检索）。
 *
 * @param props 管理员 API 实例
 * @returns 公告与安全审计面板
 */
export function AnnouncementsAuditWorkspace({ adminApi }: AnnouncementsAuditWorkspaceProps) {
  const { toast } = useToast();
  const [announcements, setAnnouncements] = useState<AnnouncementRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [level, setLevel] = useState<AnnouncementLevel>('info');
  const [audience, setAudience] = useState<AnnouncementAudience>('all');

  const [requestIdFilter, setRequestIdFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [debouncedRequestId, setDebouncedRequestId] = useState('');
  const [debouncedAction, setDebouncedAction] = useState('');
  const reqIdRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedRequestId(requestIdFilter.trim());
      setDebouncedAction(actionFilter.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [requestIdFilter, actionFilter]);

  const load = useCallback(async () => {
    const seq = ++reqIdRef.current;
    const [anns, logs] = await Promise.all([
      adminApi.listAnnouncements({ status: 'all' }),
      adminApi.listAuditLogs({
        requestId: debouncedRequestId || undefined,
        action: debouncedAction || undefined,
        limit: 50
      })
    ]);
    if (seq !== reqIdRef.current) return;
    setAnnouncements(anns);
    setAuditLogs(logs.items);
  }, [adminApi, debouncedAction, debouncedRequestId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateAnnouncement = async () => {
    if (!content.trim()) return;
    await adminApi.createAnnouncement({
      title: title.trim(),
      content: content.trim(),
      level,
      audience,
      dismissible: true,
      pinned: false,
      enabled: true
    });
    setTitle('');
    setContent('');
    toast({ title: '站点公告已发布', tone: 'good' });
    await load();
  };

  return (
    <div className="flex flex-col gap-4" data-admin-workspace="announcements_audit">
      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-1.5">
              <Megaphone className="h-4 w-4 text-accent-primary" />
              <span>发布系统公告</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2.5 text-xs">
            <Input
              aria-label="公告标题"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="公告标题（可选）"
            />
            <Textarea
              aria-label="公告正文"
              rows={2}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="输入全站通知内容…"
            />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Select
                value={level}
                onValueChange={(v) => setLevel(v as AnnouncementLevel)}
              >
                <SelectTrigger aria-label="公告级别" className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="info">通知（info）</SelectItem>
                  <SelectItem value="success">喜讯（success）</SelectItem>
                  <SelectItem value="warning">提醒（warning）</SelectItem>
                  <SelectItem value="danger">重要警示（danger）</SelectItem>
                </SelectContent>
              </Select>
              <Select
                value={audience}
                onValueChange={(v) => setAudience(v as AnnouncementAudience)}
              >
                <SelectTrigger aria-label="可见人群" className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">所有人（all）</SelectItem>
                  <SelectItem value="authenticated">已认证用户（authenticated）</SelectItem>
                  <SelectItem value="users">注册账号（users）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button size="sm" className="self-start" onClick={handleCreateAnnouncement}>
              <Plus className="h-3.5 w-3.5" />
              <span>发布公告</span>
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>已发布公告（{announcements.length}）</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-xs">
            {announcements.map((ann) => (
              <div
                key={ann.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={ANNOUNCEMENT_LEVEL_TONE[ann.level]}>{ann.level}</Badge>
                    <span className="break-words font-semibold text-ink-primary">
                      {ann.title || '系统公告'}
                    </span>
                    <Badge tone="neutral">{ann.effectiveStatus}</Badge>
                  </div>
                  <p className="mt-1 break-words text-ink-secondary">{ann.content}</p>
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  className="shrink-0"
                  aria-label={`删除公告 ${ann.id}`}
                  onClick={async () => {
                    await adminApi.deleteAnnouncement(ann.id);
                    await load();
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="min-w-0">安全审计日志（支持 requestId 精确溯源）</CardTitle>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <div className="relative w-full sm:w-auto">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-ink-muted" />
                <Input
                  aria-label="按 requestId 检索审计日志"
                  value={requestIdFilter}
                  onChange={(e) => setRequestIdFilter(e.target.value)}
                  placeholder="按 requestId 检索…"
                  className="h-8 w-full pl-8 text-xs sm:w-44"
                />
              </div>
              <Input
                aria-label="按动作筛选审计日志"
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                placeholder="动作如 admin.user.update"
                className="h-8 w-full text-xs sm:w-44"
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto p-0">
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead className="border-y border-border-subtle bg-surface-elevated text-ink-secondary">
              <tr>
                <th className="p-2.5">时间</th>
                <th className="p-2.5">操作者</th>
                <th className="p-2.5">动作</th>
                <th className="p-2.5">目标</th>
                <th className="p-2.5">requestId</th>
                <th className="p-2.5">结果</th>
              </tr>
            </thead>
            <tbody>
              {auditLogs.map((log) => (
                <tr key={log.id} className="border-b border-border-subtle last:border-b-0">
                  <td className="p-2.5 font-mono text-[11px]">{log.createdAt.slice(0, 19)}</td>
                  <td className="p-2.5">{log.actorUsername ?? log.actorId ?? 'system'}</td>
                  <td className="p-2.5 font-mono">{log.action}</td>
                  <td className="p-2.5 text-ink-secondary">
                    {log.targetType ? `${log.targetType}:${log.targetId ?? ''}` : '—'}
                  </td>
                  <td className="p-2.5 font-mono text-[11px] text-accent-secondary">
                    {log.requestId ?? '—'}
                  </td>
                  <td className="p-2.5">
                    <Badge tone={log.status === 'ok' ? 'good' : 'danger'}>{log.status}</Badge>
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
