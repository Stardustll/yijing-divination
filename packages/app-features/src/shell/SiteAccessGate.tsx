import type { AuthPolicy } from '@yijing/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  useToast
} from '@yijing/ui';
import { CheckCircle2, KeyRound, Lock, LogIn, UserPlus, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AppHostAdapter, HostAuthState } from '../host/types';
import { REGISTRATION_MODE_META } from '../lib/labels';

/** SiteAccessGate 全站访问门禁组件属性。 */
export interface SiteAccessGateProps {
  host: AppHostAdapter;
  policy: AuthPolicy;
  serverUrl?: string | null;
  onAuthenticated: (next: HostAuthState) => void;
  onSwitchOffline?: () => void;
  onDismiss?: () => void;
}

/**
 * 全站访问门禁与在线账号登录弹窗视图：
 * - 当强制门禁开启且未登录时全屏锁定展示；
 * - 当传入 `onDismiss` 时作为主动登录/注册弹窗展示，支持「暂不登录，继续使用」。
 * 内置「账号登录」「新用户注册（含 5 种注册治理模式横幅与邀请码实时核验）」「访问码通行」三大页签。
 *
 * @param props 宿主适配器、站点鉴权策略与登录成功回调
 * @returns 全屏访问门禁或在线登录弹窗
 */
export function SiteAccessGate({
  host,
  policy,
  serverUrl,
  onAuthenticated,
  onSwitchOffline,
  onDismiss
}: SiteAccessGateProps) {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState<'login' | 'register' | 'access_code'>('login');

  // 主动登录弹窗支持 Esc 关闭；已打开的下拉列表/菜单或已被消费的事件不得关闭整个门禁
  useEffect(() => {
    if (!onDismiss) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const openPopup = document.querySelector(
        '[role="listbox"][data-state="open"], [role="menu"][data-state="open"], [role="combobox"][aria-expanded="true"], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
      );
      if (openPopup) return;
      event.preventDefault();
      onDismiss();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onDismiss]);

  // 登录表单
  const [account, setAccount] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // 注册表单
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [inviteCheckMsg, setInviteCheckMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [registerNote, setRegisterNote] = useState('');

  // 访问码表单
  const [accessCode, setAccessCode] = useState('');
  const [busy, setBusy] = useState(false);

  const regMeta = REGISTRATION_MODE_META[policy.registrationMode];

  const handleLogin = async () => {
    if (!account.trim() || !loginPassword) return;
    setBusy(true);
    try {
      const next = await host.apiClient.login({ account: account.trim(), password: loginPassword });
      toast({ title: '登录成功', tone: 'good' });
      onAuthenticated(next);
    } catch (err) {
      toast({
        title: '登录失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyInvite = async () => {
    if (!inviteCode.trim()) return;
    const res = await host.apiClient.verifyInviteCode(inviteCode.trim());
    setInviteCheckMsg({ ok: res.valid, text: res.message || (res.valid ? '邀请码核验通过' : '邀请码无效') });
  };

  const handleRegister = async () => {
    if (!regMeta.allowRegister) return;
    if (regMeta.requireInvite && !inviteCode.trim()) {
      toast({ title: '当前站点仅限邀请码注册，请先填写邀请码', tone: 'warn' });
      return;
    }
    setBusy(true);
    try {
      const res = await host.apiClient.register({
        username: username.trim(),
        email: email.trim() || null,
        password: regPassword,
        displayName: displayName.trim() || undefined,
        inviteCode: inviteCode.trim() || undefined,
        registerNote: registerNote.trim() || undefined
      });
      if (res.pendingApproval) {
        toast({
          title: '注册申请已提交审批',
          description: res.message || '请等待管理员审核通过后再登录',
          tone: 'warn'
        });
        setActiveTab('login');
      } else {
        toast({ title: '注册并登录成功', tone: 'good' });
        onAuthenticated(res);
      }
    } catch (err) {
      toast({
        title: '注册失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRedeemAccessCode = async () => {
    if (!accessCode.trim()) return;
    setBusy(true);
    try {
      const next = await host.apiClient.redeemAccessCode({ code: accessCode.trim() });
      toast({ title: '访问码核验通过，已授予临时访客通行证', tone: 'good' });
      onAuthenticated(next);
    } catch (err) {
      toast({
        title: '访问码无效',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="site-access-gate"
      className={
        onDismiss
          ? 'fixed inset-0 z-50 flex overflow-y-auto overscroll-contain bg-surface-canvas/90 p-4 pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] text-ink-primary backdrop-blur-sm'
          : 'flex h-full min-h-0 w-full overflow-y-auto overscroll-contain bg-surface-canvas p-4 pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] text-ink-primary'
      }
    >
      <Card
        data-testid="site-access-card"
        role={onDismiss ? 'dialog' : undefined}
        aria-modal={onDismiss ? true : undefined}
        aria-label={onDismiss ? '登录或注册账号' : undefined}
        className="mx-auto my-auto max-h-[calc(100dvh-4rem)] w-full max-w-md shrink-0 overflow-y-auto overscroll-contain shadow-popover"
      >
        <CardHeader className="items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-[var(--radius-control)] bg-accent-primary-solid font-serif text-2xl font-bold text-accent-primary-fg shadow-subtle">
            易
          </div>
          <CardTitle className="mt-2 text-xl">
            {onDismiss ? '登录或注册账号' : '易道卷宗 · 站点准入门禁'}
          </CardTitle>
          <CardDescription>
            {serverUrl ? `当前服务器：${serverUrl}` : '此站点已开启访问门禁，请登录后进入工作台'}
          </CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as 'login' | 'register' | 'access_code')}
          >
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="login">
                <LogIn className="h-3.5 w-3.5" />
                <span>登录</span>
              </TabsTrigger>
              <TabsTrigger value="register">
                <UserPlus className="h-3.5 w-3.5" />
                <span>注册</span>
              </TabsTrigger>
              <TabsTrigger value="access_code" disabled={!policy.allowAccessCode}>
                <KeyRound className="h-3.5 w-3.5" />
                <span>访问码</span>
              </TabsTrigger>
            </TabsList>

            {/* 登录页签 */}
            <TabsContent value="login" className="flex flex-col gap-3">
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleLogin();
                }}
              >
                <div className="flex flex-col gap-1">
                  <label htmlFor="gate-account" className="text-xs text-ink-secondary">
                    用户名或邮箱
                  </label>
                  <Input
                    id="gate-account"
                    value={account}
                    onChange={(e) => setAccount(e.target.value)}
                    placeholder="输入账号或邮箱"
                    required
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="gate-password" className="text-xs text-ink-secondary">
                    密码
                  </label>
                  <Input
                    id="gate-password"
                    type="password"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="输入登录密码"
                    required
                  />
                </div>
                <Button type="submit" disabled={busy}>
                  <Lock className="h-4 w-4" />
                  <span>登录进入</span>
                </Button>
              </form>
            </TabsContent>

            {/* 注册页签（含 5 种模式横幅 + 邀请码核验） */}
            <TabsContent value="register" className="flex flex-col gap-3">
              <div
                data-testid="registration-mode-banner"
                data-registration-mode={policy.registrationMode}
                className="flex flex-col gap-1 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-3 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-ink-primary">{regMeta.label}</span>
                  <Badge tone={regMeta.tone}>{policy.registrationMode}</Badge>
                </div>
                <p className="text-ink-secondary">{regMeta.banner}</p>
              </div>

              {regMeta.allowRegister && (
                <form
                  className="flex flex-col gap-2.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleRegister();
                  }}
                >
                  {(policy.registrationMode === 'invite_only' ||
                    policy.registrationMode === 'invite_or_approval') && (
                    <div className="flex flex-col gap-1">
                      <label htmlFor="gate-invite" className="text-xs text-ink-secondary">
                        邀请码{regMeta.requireInvite ? '（必填）' : '（可选，填写可免审）'}
                      </label>
                      <div className="flex gap-1.5">
                        <Input
                          id="gate-invite"
                          className="min-w-0 flex-1"
                          value={inviteCode}
                          onChange={(e) => {
                            setInviteCode(e.target.value);
                            setInviteCheckMsg(null);
                          }}
                          placeholder="如：YJ-XXXX-XXXX"
                        />
                        <Button type="button" size="sm" variant="outline" onClick={handleVerifyInvite}>
                          核验
                        </Button>
                      </div>
                      {inviteCheckMsg && (
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] ${
                            inviteCheckMsg.ok ? 'text-accent-jade' : 'text-accent-primary'
                          }`}
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          <span>{inviteCheckMsg.text}</span>
                        </span>
                      )}
                    </div>
                  )}

                  <Input
                    aria-label="注册用户名"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="用户名（2~32 位，不含 @ 与空格）"
                    required
                  />
                  <Input
                    aria-label="显示昵称"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="显示昵称（可选）"
                  />
                  <Input
                    aria-label="注册邮箱"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={policy.requireEmailOnRegister ? '电子邮箱（必填）' : '电子邮箱（可选）'}
                    required={policy.requireEmailOnRegister}
                  />
                  <Input
                    aria-label="设置密码"
                    type="password"
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    placeholder="密码（至少 8 位且含字母与数字）"
                    required
                  />
                  {(policy.registrationMode === 'approval' ||
                    policy.registrationMode === 'invite_or_approval') && (
                    <Textarea
                      aria-label="申请理由"
                      rows={2}
                      value={registerNote}
                      onChange={(e) => setRegisterNote(e.target.value)}
                      placeholder="请简述研习用途或申请说明"
                    />
                  )}
                  <Button type="submit" disabled={busy}>
                    <UserPlus className="h-4 w-4" />
                    <span>提交注册</span>
                  </Button>
                </form>
              )}
            </TabsContent>

            {/* 有限次数访问码页签 */}
            <TabsContent value="access_code" className="flex flex-col gap-3">
              <p className="text-xs leading-relaxed text-ink-secondary">
                输入管理员签发的站点访问码，可获授 {policy.accessCodeSessionHours} 小时隔离访客沙盒通行证。
              </p>
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleRedeemAccessCode();
                }}
              >
                <Input
                  aria-label="站点访问码"
                  value={accessCode}
                  onChange={(e) => setAccessCode(e.target.value)}
                  placeholder="输入站点访问码（如 AK-XXXX）"
                  required
                />
                <Button type="submit" disabled={busy}>
                  <KeyRound className="h-4 w-4" />
                  <span>验证访问码并进入</span>
                </Button>
              </form>
            </TabsContent>
          </Tabs>

          {onDismiss ? (
            <div className="border-t border-border-subtle pt-3 text-center">
              <Button size="sm" variant="ghost" onClick={onDismiss}>
                <span>暂不登录，继续使用</span>
              </Button>
            </div>
          ) : (
            onSwitchOffline && (
              <div className="border-t border-border-subtle pt-3 text-center">
                <Button size="sm" variant="ghost" onClick={onSwitchOffline}>
                  <WifiOff className="h-3.5 w-3.5" />
                  <span>断开服务器，切换为纯离线本地使用</span>
                </Button>
              </div>
            )
          )}
        </CardContent>
      </Card>
    </div>
  );
}
