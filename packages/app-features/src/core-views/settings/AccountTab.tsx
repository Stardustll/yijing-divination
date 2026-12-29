import type { SessionRecord } from '@yijing/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  TabsContent,
  Textarea,
  useToast
} from '@yijing/ui';
import { LogIn, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AppHostAdapter, HostAuthState } from '../../host/types';
import { AVATAR_PRESETS, resizeAvatarFileToDataUrl, resolveAvatarPreset } from '../../lib/avatars';

/** AccountTab 组件属性。 */
export interface AccountTabProps {
  host: AppHostAdapter;
  authState: HostAuthState;
  sessions: SessionRecord[];
  onAuthChange: (next: HostAuthState) => void;
  onOpenAuth?: () => void;
  onReload: () => Promise<void>;
}

/**
 * 设置页 Tab 4：个人资料、8 款古典印章头像、160×160 Canvas 上传与多端会话管理。
 *
 * @param props 宿主适配器、鉴权态、会话列表与回调
 * @returns 账号与头像标签页内容
 */
export function AccountTab({
  host,
  authState,
  sessions,
  onAuthChange,
  onOpenAuth,
  onReload
}: AccountTabProps) {
  const { toast } = useToast();
  const [displayName, setDisplayName] = useState(authState.user?.displayName ?? '');
  const [email, setEmail] = useState(authState.user?.email ?? '');
  const [bio, setBio] = useState(authState.user?.bio ?? '');
  const [avatarUrl, setAvatarUrl] = useState(authState.user?.avatarUrl ?? 'preset:taiji');
  const avatarFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDisplayName(authState.user?.displayName ?? '');
    setEmail(authState.user?.email ?? '');
    setBio(authState.user?.bio ?? '');
    setAvatarUrl(authState.user?.avatarUrl ?? 'preset:taiji');
  }, [authState.user]);

  const handleAvatarUpload = async (file: File) => {
    try {
      const dataUrl = await resizeAvatarFileToDataUrl(file);
      setAvatarUrl(dataUrl);
      toast({ title: '头像已裁切缩放至 160×160', tone: 'good' });
    } catch (err) {
      toast({
        title: '头像处理失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleSaveProfile = async () => {
    if (!authState.user) {
      toast({ title: '当前为纯离线访客模式，头像偏好已暂存本地', tone: 'neutral' });
      return;
    }
    try {
      const updated = await host.apiClient.updateProfile({
        displayName: displayName.trim() || undefined,
        email: email.trim() || null,
        bio: bio.trim(),
        avatarUrl
      });
      onAuthChange({ ...authState, user: updated });
      toast({ title: '个人资料已保存', tone: 'good' });
    } catch (err) {
      toast({
        title: '保存资料失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    try {
      await host.apiClient.revokeSession(sessionId);
      toast({ title: '已注销该设备会话', tone: 'neutral' });
      await onReload();
    } catch (err) {
      toast({
        title: '注销会话失败',
        description: err instanceof Error ? err.message : String(err),
        tone: 'danger'
      });
    }
  };

  const activePreset = resolveAvatarPreset(avatarUrl);

  return (
    <TabsContent value="account" className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>个人资料与古典印章头像</CardTitle>
          <CardDescription>
            支持 8 款内置易学意象头像或上传本地图片自动居中裁切为 160×160
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            {activePreset ? (
              <div
                className={`flex h-16 w-16 items-center justify-center rounded-full border-2 font-serif text-2xl font-bold ${activePreset.surfaceClass} ${activePreset.inkClass} ${activePreset.borderClass}`}
              >
                {activePreset.glyph}
              </div>
            ) : avatarUrl ? (
              <img
                src={avatarUrl}
                alt="当前头像"
                className="h-16 w-16 rounded-full border-2 border-border-strong object-cover"
              />
            ) : null}
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Button
                size="sm"
                variant="outline"
                className="self-start whitespace-normal text-left"
                onClick={() => avatarFileRef.current?.click()}
              >
                <Upload className="h-3.5 w-3.5" />
                <span>上传本地图片（160×160）</span>
              </Button>
              <input
                ref={avatarFileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleAvatarUpload(f);
                  e.target.value = '';
                }}
              />
              <span className="text-[11px] text-ink-muted">仅接受 PNG/JPEG/WebP，禁止外链与 SVG</span>
            </div>
          </div>

          <fieldset className="grid grid-cols-4 gap-2" aria-label="古典预设头像">
            {AVATAR_PRESETS.map((preset) => {
              const isPicked = avatarUrl === preset.value;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-avatar-preset={preset.id}
                  aria-pressed={isPicked}
                  onClick={() => setAvatarUrl(preset.value)}
                  className={`flex flex-col items-center gap-1 rounded-[var(--radius-control)] border p-2 cursor-pointer ${
                    isPicked
                      ? 'border-accent-primary-border bg-accent-primary-soft'
                      : 'border-border-subtle bg-surface-elevated hover:border-border-strong'
                  }`}
                >
                  <span
                    className={`flex h-9 w-9 items-center justify-center rounded-full border font-serif text-base font-bold ${preset.surfaceClass} ${preset.inkClass} ${preset.borderClass}`}
                  >
                    {preset.glyph}
                  </span>
                  <span className="text-[11px] text-ink-secondary">{preset.label}</span>
                </button>
              );
            })}
          </fieldset>

          <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="profile-displayname" className="text-ink-secondary">
                显示昵称
              </label>
              <Input
                id="profile-displayname"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="易学研习者"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="profile-email" className="text-ink-secondary">
                绑定邮箱
              </label>
              <Input
                id="profile-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="optional@example.com"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="profile-bio" className="text-ink-secondary">
              个人简介
            </label>
            <Textarea
              id="profile-bio"
              rows={2}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
            />
          </div>

          <Button size="sm" className="self-start" onClick={() => void handleSaveProfile()}>
            保存资料
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>账号状态与登录设备</CardTitle>
          <CardDescription>
            {authState.user
              ? `已登录：${authState.user.username}（角色：${authState.user.role}）`
              : authState.connected
                ? `已连接服务器 ${authState.serverUrl ?? ''}（当前未登录，登录后可同步数据或进入管理后台）`
                : '当前为纯离线本地使用模式，连接自建服务器后可启用跨设备账号同步'}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-xs">
          {authState.connected && !authState.user && onOpenAuth && (
            <Button size="sm" className="self-start" onClick={onOpenAuth}>
              <LogIn className="h-3.5 w-3.5" />
              <span>登录 / 注册账号</span>
            </Button>
          )}
          {sessions.length === 0 ? (
            <p className="text-ink-muted">暂无其他在线设备会话记录</p>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border-subtle bg-surface-elevated p-2.5"
              >
                <div className="min-w-0 flex-1 basis-40">
                  <div className="font-semibold text-ink-primary">
                    {s.deviceLabel || '浏览器会话'} {s.isCurrent && <Badge tone="good">本机</Badge>}
                  </div>
                  <div className="break-all font-mono text-[11px] text-ink-muted">
                    IP: {s.ip} · 活跃: {s.lastSeenAt.slice(0, 16)}
                  </div>
                </div>
                {!s.isCurrent && (
                  <Button
                    size="sm"
                    variant="danger"
                    className="shrink-0"
                    onClick={() => void handleRevokeSession(s.id)}
                  >
                    注销
                  </Button>
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </TabsContent>
  );
}
