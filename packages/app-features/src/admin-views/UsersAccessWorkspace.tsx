import type {
  AccessCodeRecord,
  AccessCodeSessionRecord,
  AdminBatchUserAction,
  AdminUserSummary,
  AuthPolicy,
  InvitationRecord,
  RegistrationMode,
  UserRecord,
  UserRole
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
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useToast
} from '@yijing/ui';
import { Check, KeyRound, Plus, ShieldCheck, Ticket, UserCheck, Users, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { HostAdminApi } from '../host/types';
import { REGISTRATION_MODE_META } from '../lib/labels';

/** UsersAccessWorkspace 管理工作区 1 属性。 */
export interface UsersAccessWorkspaceProps {
  adminApi: HostAdminApi;
}

const BATCH_ACTION_LABELS: Record<AdminBatchUserAction, string> = {
  approve: '批量批准',
  reject: '批量拒绝',
  enable: '批量启用',
  disable: '批量禁用',
  set_role: '设为管理员',
  revoke_sessions: '强制下线'
};

/**
 * 管理工作区 1：用户与准入治理（用户目录/批量 RBAC、五模式注册策略、待审队列、邀请码与站点访问码及访客会话）。
 *
 * @param props 管理员 API 实例
 * @returns 用户与准入治理面板
 */
export function UsersAccessWorkspace({ adminApi }: UsersAccessWorkspaceProps) {
  const { toast } = useToast();
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [userSearch, setUserSearch] = useState('');
  const [pendingBatch, setPendingBatch] = useState<{
    action: AdminBatchUserAction;
    role?: UserRole;
    userIds: string[];
  } | null>(null);
  const usersSeqRef = useRef(0);
  const [policy, setPolicy] = useState<AuthPolicy | null>(null);
  const [reviews, setReviews] = useState<UserRecord[]>([]);
  const [invitations, setInvitations] = useState<InvitationRecord[]>([]);
  const [accessCodes, setAccessCodes] = useState<AccessCodeRecord[]>([]);
  const [guestSessions, setGuestSessions] = useState<AccessCodeSessionRecord[]>([]);

  const [inviteCount, setInviteCount] = useState('1');
  const [inviteNote, setInviteNote] = useState('');
  const [accessCodeCount, setAccessCodeCount] = useState('1');
  const [accessCodeMaxUses, setAccessCodeMaxUses] = useState('5');
  const [accessCodeNote, setAccessCodeNote] = useState('');

  const loadPanels = useCallback(async () => {
    const [pol, rev, inv, codes, sess] = await Promise.all([
      adminApi.getAuthPolicy(),
      adminApi.listReviews({ status: 'pending' }),
      adminApi.listInvitations({ status: 'all' }),
      adminApi.listAccessCodes({ status: 'all' }),
      adminApi.listAccessCodeSessions()
    ]);
    setPolicy(pol);
    setReviews(rev);
    setInvitations(inv);
    setAccessCodes(codes);
    setGuestSessions(sess);
  }, [adminApi]);

  const loadUsers = useCallback(
    async (keyword: string) => {
      const seq = ++usersSeqRef.current;
      const res = await adminApi.listUsers({ search: keyword.trim() || undefined });
      if (seq !== usersSeqRef.current) return;
      setUsers(res.items);
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        const visible = new Set(res.items.map((item) => item.id));
        const next = new Set([...prev].filter((id) => visible.has(id)));
        return next.size === prev.size ? prev : next;
      });
    },
    [adminApi]
  );

  const reloadAll = useCallback(async () => {
    await Promise.all([loadPanels(), loadUsers(userSearch)]);
  }, [loadPanels, loadUsers, userSearch]);

  useEffect(() => {
    void loadPanels();
  }, [loadPanels]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadUsers(userSearch);
    }, 250);
    return () => clearTimeout(timer);
  }, [loadUsers, userSearch]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBatch = (action: AdminBatchUserAction, role?: UserRole) => {
    const visibleIds = new Set(users.map((item) => item.id));
    const userIds = [...selectedIds].filter((id) => visibleIds.has(id));
    if (userIds.length === 0) return;
    setPendingBatch({ action, role, userIds });
  };

  const handleConfirmBatch = async () => {
    if (!pendingBatch) return;
    const { action, role, userIds } = pendingBatch;
    try {
      const res = await adminApi.batchUsers({ userIds, action, role });
      toast({ title: `批量操作完成（影响 ${res.affected} 位用户）`, tone: 'good' });
      setPendingBatch(null);
      setSelectedIds(new Set());
      await reloadAll();
    } catch (err) {
      setPendingBatch(null);
      toast({
        title: '批量操作失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handlePolicyPatch = async (patch: Partial<AuthPolicy>) => {
    const updated = await adminApi.updateAuthPolicy(patch);
    setPolicy(updated);
    toast({ title: '站点准入策略已更新', tone: 'good' });
  };

  const handleCreateInvites = async () => {
    const created = await adminApi.createInvitations({
      count: Math.max(1, Math.min(20, Number(inviteCount) || 1)),
      prefix: 'YJ',
      role: 'user',
      autoApprove: true,
      maxUses: 1,
      note: inviteNote.trim()
    });
    setInviteNote('');
    toast({ title: `已生成 ${created.length} 枚邀请码`, tone: 'good' });
    await reloadAll();
  };

  const handleCreateAccessCodes = async () => {
    const created = await adminApi.createAccessCodes({
      count: Math.max(1, Math.min(20, Number(accessCodeCount) || 1)),
      prefix: 'AK',
      maxUses: Math.max(0, Number(accessCodeMaxUses) || 1),
      note: accessCodeNote.trim()
    });
    setAccessCodeNote('');
    toast({ title: `已生成 ${created.length} 枚访问码`, tone: 'good' });
    await reloadAll();
  };

  return (
    <div className="flex flex-col gap-4" data-admin-workspace="users_access">
      <Tabs defaultValue="users">
        <TabsList className="flex w-full max-w-full flex-nowrap justify-start overflow-x-auto">
          <TabsTrigger value="users" className="shrink-0">
            <Users className="h-3.5 w-3.5" />
            <span>用户目录（{users.length}）</span>
          </TabsTrigger>
          <TabsTrigger value="policy" className="shrink-0">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>注册模式与全站门禁</span>
          </TabsTrigger>
          <TabsTrigger value="reviews" className="shrink-0">
            <UserCheck className="h-3.5 w-3.5" />
            <span>待审申请（{reviews.length}）</span>
          </TabsTrigger>
          <TabsTrigger value="invitations" className="shrink-0">
            <Ticket className="h-3.5 w-3.5" />
            <span>邀请码（{invitations.length}）</span>
          </TabsTrigger>
          <TabsTrigger value="access_codes" className="shrink-0">
            <KeyRound className="h-3.5 w-3.5" />
            <span>访问码与访客会话（{accessCodes.length}）</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="users" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Input
              aria-label="筛选用户"
              value={userSearch}
              onChange={(e) => {
                setUserSearch(e.target.value);
                setSelectedIds(new Set());
              }}
              placeholder="按用户名、昵称或邮箱检索…"
              className="max-w-xs"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                disabled={selectedIds.size === 0}
                onClick={() => handleBatch('enable')}
              >
                批量启用（已选 {selectedIds.size} 人）
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={selectedIds.size === 0}
                onClick={() => handleBatch('disable')}
              >
                批量禁用（已选 {selectedIds.size} 人）
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={selectedIds.size === 0}
                onClick={() => handleBatch('set_role', 'admin')}
              >
                设为管理员（已选 {selectedIds.size} 人）
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={selectedIds.size === 0}
                onClick={() => handleBatch('revoke_sessions')}
              >
                强制下线（已选 {selectedIds.size} 人）
              </Button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-[var(--radius-panel)] border border-border-subtle bg-surface-panel">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="border-b border-border-subtle bg-surface-elevated text-ink-secondary">
                <tr>
                  <th className="p-2.5">选</th>
                  <th className="p-2.5">用户</th>
                  <th className="p-2.5">角色</th>
                  <th className="p-2.5">状态</th>
                  <th className="p-2.5">卦录/已验</th>
                  <th className="p-2.5">AI 通道</th>
                  <th className="p-2.5">操作</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className="border-b border-border-subtle last:border-b-0">
                    <td className="p-2.5">
                      <input
                        type="checkbox"
                        aria-label={`选择用户 ${u.username}`}
                        checked={selectedIds.has(u.id)}
                        onChange={() => toggleSelect(u.id)}
                      />
                    </td>
                    <td className="p-2.5">
                      <div className="font-semibold text-ink-primary">{u.displayName}</div>
                      <div className="font-mono text-[11px] text-ink-muted">@{u.username}</div>
                    </td>
                    <td className="p-2.5">
                      <Badge tone={u.role === 'admin' ? 'accent' : 'neutral'}>{u.role}</Badge>
                    </td>
                    <td className="p-2.5">
                      <Badge tone={u.status === 'active' ? 'good' : u.status === 'pending' ? 'warn' : 'danger'}>
                        {u.status}
                      </Badge>
                    </td>
                    <td className="p-2.5 font-mono">
                      {u.readingsCount} / {u.verifiedCount}
                    </td>
                    <td className="p-2.5 text-ink-secondary">{u.aiEffectiveLabel}</td>
                    <td className="p-2.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          await adminApi.updateUser(u.id, {
                            status: u.status === 'active' ? 'disabled' : 'active'
                          });
                          await reloadAll();
                        }}
                      >
                        {u.status === 'active' ? '禁用' : '启用'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TabsContent>

        <TabsContent value="policy">
          {policy && (
            <Card>
              <CardHeader>
                <CardTitle>注册模式与全站访问门禁</CardTitle>
                <CardDescription>动态控制 5 种注册治理流程与强制登录访问门禁</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4 text-xs">
                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
                  {(Object.keys(REGISTRATION_MODE_META) as RegistrationMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => void handlePolicyPatch({ registrationMode: mode })}
                      className={`rounded-[var(--radius-control)] border p-2.5 text-left cursor-pointer ${
                        policy.registrationMode === mode
                          ? 'border-accent-primary-border bg-accent-primary-soft'
                          : 'border-border-subtle bg-surface-elevated'
                      }`}
                    >
                      <div className="font-semibold text-ink-primary">
                        {REGISTRATION_MODE_META[mode].label}
                      </div>
                      <div className="mt-0.5 text-[11px] text-ink-muted">{mode}</div>
                    </button>
                  ))}
                </div>

                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
                    <span>启用全站访问门禁（需登录或持访问码）</span>
                    <Switch
                      checked={policy.requireLoginToAccess}
                      onCheckedChange={(checked) =>
                        void handlePolicyPatch({ requireLoginToAccess: checked })
                      }
                    />
                  </label>
                  <label className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
                    <span>允许有限次数访问码访客通行</span>
                    <Switch
                      checked={policy.allowAccessCode}
                      onCheckedChange={(checked) =>
                        void handlePolicyPatch({ allowAccessCode: checked })
                      }
                    />
                  </label>
                  <label className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
                    <span>允许普通用户签发邀请码</span>
                    <Switch
                      checked={policy.allowUserInvite}
                      onCheckedChange={(checked) =>
                        void handlePolicyPatch({ allowUserInvite: checked })
                      }
                    />
                  </label>
                  <label className="flex items-center justify-between rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3">
                    <span>注册时强制填写邮箱</span>
                    <Switch
                      checked={policy.requireEmailOnRegister}
                      onCheckedChange={(checked) =>
                        void handlePolicyPatch({ requireEmailOnRegister: checked })
                      }
                    />
                  </label>
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="reviews" className="flex flex-col gap-2.5">
          {reviews.length === 0 ? (
            <Card>
              <CardContent className="p-6 text-center text-xs text-ink-muted">
                当前无待审注册申请
              </CardContent>
            </Card>
          ) : (
            reviews.map((u) => (
              <Card key={u.id}>
                <CardContent className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                  <div>
                    <div className="font-semibold text-ink-primary">
                      {u.displayName}（@{u.username}）
                    </div>
                    <div className="text-ink-muted">申请理由：{u.registerNote || '未填写'}</div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      size="sm"
                      onClick={async () => {
                        await adminApi.approveReview(u.id, { reviewNote: '审批通过' });
                        toast({ title: `已批准 @${u.username}`, tone: 'good' });
                        await reloadAll();
                      }}
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>批准</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        await adminApi.rejectReview(u.id, { reviewNote: '暂未通过审批' });
                        toast({ title: `已拒绝 @${u.username}`, tone: 'warn' });
                        await reloadAll();
                      }}
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>拒绝</span>
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </TabsContent>

        <TabsContent value="invitations" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="number"
              min="1"
              max="20"
              aria-label="邀请码生成数量"
              value={inviteCount}
              onChange={(e) => setInviteCount(e.target.value)}
              className="w-24"
            />
            <Input
              aria-label="邀请码备注"
              value={inviteNote}
              onChange={(e) => setInviteNote(e.target.value)}
              placeholder="备注用途（如：内测研习群）"
              className="max-w-xs"
            />
            <Button size="sm" onClick={handleCreateInvites}>
              <Plus className="h-3.5 w-3.5" />
              <span>生成邀请码</span>
            </Button>
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-2 md:grid-cols-2">
            {invitations.map((inv) => (
              <div
                key={inv.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="break-all font-mono font-bold text-ink-primary">{inv.code}</div>
                  <div className="break-words text-[11px] text-ink-muted">
                    已用 {inv.usedCount}/{inv.maxUses || '∞'} · {inv.note || '无备注'}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Badge tone={inv.effectiveStatus === 'active' ? 'good' : 'neutral'}>
                    {inv.effectiveStatus}
                  </Badge>
                  {inv.status === 'active' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        await adminApi.updateInvitation(inv.id, { status: 'revoked' });
                        await reloadAll();
                      }}
                    >
                      吊销
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </TabsContent>

        <TabsContent value="access_codes" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="number"
              min="1"
              max="20"
              aria-label="访问码生成数量"
              value={accessCodeCount}
              onChange={(e) => setAccessCodeCount(e.target.value)}
              className="w-24"
            />
            <Input
              type="number"
              min="1"
              aria-label="访问码可用次数"
              value={accessCodeMaxUses}
              onChange={(e) => setAccessCodeMaxUses(e.target.value)}
              className="w-28"
              placeholder="次数"
            />
            <Input
              aria-label="访问码备注"
              value={accessCodeNote}
              onChange={(e) => setAccessCodeNote(e.target.value)}
              placeholder="访客通行备注"
              className="max-w-xs"
            />
            <Button size="sm" onClick={handleCreateAccessCodes}>
              <Plus className="h-3.5 w-3.5" />
              <span>生成站点访问码</span>
            </Button>
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-2 md:grid-cols-2">
            {accessCodes.map((ac) => (
              <div
                key={ac.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-panel p-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="break-all font-mono font-bold text-ink-primary">{ac.code}</div>
                  <div className="break-words text-[11px] text-ink-muted">
                    使用 {ac.usedCount}/{ac.maxUses || '∞'} · 活跃访客 {ac.activeSessionsCount}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Badge tone={ac.effectiveStatus === 'active' ? 'good' : 'neutral'}>
                    {ac.effectiveStatus}
                  </Badge>
                  {ac.status === 'active' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        await adminApi.updateAccessCode(ac.id, { status: 'revoked' });
                        await reloadAll();
                      }}
                    >
                      吊销
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {guestSessions.length > 0 && (
            <Card>
              <CardHeader className="py-3">
                <CardTitle className="text-sm">活跃访客会话（{guestSessions.length}）</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2 py-3 text-xs">
                {guestSessions.map((gs) => (
                  <div
                    key={gs.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-2.5"
                  >
                    <span className="min-w-0 break-words">
                      访问码 <strong className="font-mono">{gs.code}</strong> · IP: {gs.ip ?? '未知'} ·
                      到期 {gs.expiresAt.slice(0, 16)}
                    </span>
                    <Button
                      size="sm"
                      variant="danger"
                      className="shrink-0"
                      onClick={async () => {
                        await adminApi.revokeAccessCodeSession(gs.id);
                        await reloadAll();
                      }}
                    >
                      踢出
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>

      <Dialog open={pendingBatch !== null} onOpenChange={(open) => !open && setPendingBatch(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              确认{pendingBatch ? BATCH_ACTION_LABELS[pendingBatch.action] : ''}？
            </DialogTitle>
            <DialogDescription>
              将对当前可见的 {pendingBatch?.userIds.length ?? 0}{' '}
              位已选用户执行「{pendingBatch ? BATCH_ACTION_LABELS[pendingBatch.action] : ''}」，操作立即生效。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingBatch(null)}>
              取消
            </Button>
            <Button
              variant={pendingBatch?.action === 'revoke_sessions' ? 'danger' : 'primary'}
              onClick={() => void handleConfirmBatch()}
            >
              确认执行
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
