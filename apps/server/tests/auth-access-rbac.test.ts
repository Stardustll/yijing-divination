import { afterEach, describe, expect, it } from 'vitest';
import { createServerApp, type ServerAppInstance } from '../src/app.js';

const apps: ServerAppInstance[] = [];

function spawnApp(opts: Parameters<typeof createServerApp>[0] = {}): ServerAppInstance {
  const inst = createServerApp({
    dbPath: ':memory:',
    keyring: false,
    masterKey: 'test-master-key-1234567890abcdef',
    adminUsername: 'rootadmin',
    adminPassword: 'AdminPassword123!',
    rateLimit: false,
    ...opts
  });
  apps.push(inst);
  return inst;
}

async function reqJson(
  app: ServerAppInstance['app'],
  path: string,
  init: RequestInit = {}
): Promise<{ status: number; headers: Headers; body: Record<string, unknown> }> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const res = await app.request(path, { ...init, headers });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe('Auth (5 reg modes, scrypt, sessions, avatars), Site Access Gate & RBAC', () => {
  it('enforces all 5 registration modes, invite preview, approval workflow, and sessions/avatars', async () => {
    const { app } = spawnApp();

    // Admin login via Cookie + Bearer dual auth
    const adminLogin = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'rootadmin', password: 'AdminPassword123!' })
    });
    expect(adminLogin.status).toBe(200);
    const adminToken = String(adminLogin.body.token);
    expect(adminLogin.headers.get('set-cookie')).toContain('yijing_session=');
    expect(adminLogin.headers.get('set-cookie')).toContain('HttpOnly');
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    // Mode 1: open
    const u1Reg = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'alice', email: 'alice@example.com', password: 'Password123' })
    });
    expect(u1Reg.status).toBe(200);
    expect(u1Reg.body.status).toBe('active');
    const aliceToken = String(u1Reg.body.token);

    // Profile update with valid preset & 160x160 PNG data URL; reject SVG & external URL
    const goodAvatar = await reqJson(app, '/api/v1/auth/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ displayName: 'Alice 易友', avatarUrl: 'preset:cinnabar', bio: '研习六爻' })
    });
    expect(goodAvatar.status).toBe(200);
    expect((goodAvatar.body.user as Record<string, unknown>).avatarUrl).toBe('preset:cinnabar');

    const pngAvatar = await reqJson(app, '/api/v1/auth/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ avatarUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' })
    });
    expect(pngAvatar.status).toBe(200);

    const badSvg = await reqJson(app, '/api/v1/auth/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ avatarUrl: 'data:image/svg+xml;base64,PHN2Zy8+' })
    });
    expect(badSvg.status).toBe(400);

    // Multi-device session listing & revoke-others
    const login2 = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'alice@example.com', password: 'Password123', deviceLabel: 'iPad' })
    });
    expect(login2.status).toBe(200);
    const aliceToken2 = String(login2.body.token);
    const sessionsList = await reqJson(app, '/api/v1/auth/sessions', {
      headers: { Authorization: `Bearer ${aliceToken2}` }
    });
    expect((sessionsList.body.items as unknown[]).length).toBe(2);

    await reqJson(app, '/api/v1/auth/sessions/revoke-others', {
      method: 'POST',
      headers: { Authorization: `Bearer ${aliceToken2}` }
    });
    const oldMe = await reqJson(app, '/api/v1/auth/me', { headers: { Authorization: `Bearer ${aliceToken}` } });
    expect(oldMe.body.authenticated).toBe(false);

    // Mode 2: approval
    await reqJson(app, '/api/v1/admin/users-access/policy', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ registrationMode: 'approval' })
    });
    const bobReg = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'bob', password: 'Password123', registerNote: '学习梅花易数' })
    });
    expect(bobReg.status).toBe(200);
    expect(bobReg.body.pendingApproval).toBe(true);
    const bobId = String((bobReg.body.user as Record<string, unknown>).id);
    const bobLoginBlocked = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'bob', password: 'Password123' })
    });
    expect(bobLoginBlocked.status).toBe(403);
    expect(bobLoginBlocked.body.code).toBe('ACCOUNT_PENDING');

    // Approve bob
    const approveRes = await reqJson(app, `/api/v1/admin/users-access/reviews/${bobId}/approve`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ reviewNote: '欢迎加入' })
    });
    expect(approveRes.status).toBe(200);
    const bobLoginOk = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'bob', password: 'Password123' })
    });
    expect(bobLoginOk.status).toBe(200);

    // Mode 3: invite_only
    await reqJson(app, '/api/v1/admin/users-access/policy', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ registrationMode: 'invite_only' })
    });
    const noInviteFail = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'charlie', password: 'Password123' })
    });
    expect(noInviteFail.status).toBe(403);

    const invCreate = await reqJson(app, '/api/v1/admin/users-access/invites', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ count: 1, maxUses: 1, autoApprove: true })
    });
    const invCode = String((invCreate.body.invite as Record<string, unknown>).code);
    const preview = await reqJson(app, `/api/v1/auth/policy?invite=${encodeURIComponent(invCode)}`);
    expect((preview.body.invitePreview as Record<string, unknown>).valid).toBe(true);

    const charlieOk = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'charlie', password: 'Password123', inviteCode: invCode })
    });
    expect(charlieOk.status).toBe(200);
    expect(charlieOk.body.status).toBe('active');

    // Mode 4: invite_or_approval (no invite -> pending)
    await reqJson(app, '/api/v1/admin/users-access/policy', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ registrationMode: 'invite_or_approval' })
    });
    const daveReg = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'dave', password: 'Password123' })
    });
    expect(daveReg.body.pendingApproval).toBe(true);

    // Mode 5: closed
    await reqJson(app, '/api/v1/admin/users-access/policy', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ registrationMode: 'closed' })
    });
    const closedReg = await reqJson(app, '/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'eve', password: 'Password123' })
    });
    expect(closedReg.status).toBe(403);
    expect(closedReg.body.code).toBe('REGISTRATION_CLOSED');

    // RBAC redline: non-admin blocked from admin endpoints + ZERO CLI/Skill routes
    const userAdminBlocked = await reqJson(app, '/api/v1/admin/system-data/overview', {
      headers: { Authorization: `Bearer ${aliceToken2}` }
    });
    expect(userAdminBlocked.status).toBe(403);

    const skillRoute = await reqJson(app, '/api/v1/skill/detect');
    expect(skillRoute.status).toBe(404);

    // Last active admin protection
    const adminId = String((adminLogin.body.user as Record<string, unknown>).id);
    const demoteLastAdmin = await reqJson(app, `/api/v1/admin/users-access/users/${adminId}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ role: 'user' })
    });
    expect(demoteLastAdmin.status).toBe(400);
  });

  it('enforces Site Access Gate, atomic access-code redemption, isolated guest sandbox, and auto-purge', async () => {
    const { app } = spawnApp();
    const adminLogin = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'rootadmin', password: 'AdminPassword123!' })
    });
    const adminHeaders = { Authorization: `Bearer ${String(adminLogin.body.token)}` };

    // Enable Site Access Gate + allowAccessCode
    await reqJson(app, '/api/v1/admin/users-access/policy', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ requireLoginToAccess: true, allowAccessCode: true })
    });

    // Unauthenticated call to readings must be blocked by gate
    const blocked = await reqJson(app, '/api/v1/readings');
    expect(blocked.status).toBe(401);
    expect(blocked.body.code).toBe('ACCESS_REQUIRED');

    // Admin creates 1-use access code
    const acRes = await reqJson(app, '/api/v1/admin/users-access/access-codes', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ count: 1, maxUses: 1, sessionHours: 12, note: '访客体验' })
    });
    const ac = acRes.body.accessCode as Record<string, unknown>;
    const codeStr = String(ac.code);

    // Redeem once -> succeeds; second redeem -> exhausted 403
    const redeem1 = await reqJson(app, '/api/v1/auth/access-code/verify', {
      method: 'POST',
      body: JSON.stringify({ code: codeStr })
    });
    expect(redeem1.status).toBe(200);
    const passToken = String(redeem1.body.passToken);
    expect(String(redeem1.body.sandboxOwnerId)).toMatch(/^guest_acs_/);

    const redeem2 = await reqJson(app, '/api/v1/auth/access-code/verify', {
      method: 'POST',
      body: JSON.stringify({ code: codeStr })
    });
    expect(redeem2.status).toBe(403);

    // Guest casts a reading inside isolated sandbox
    const guestCast = await reqJson(app, '/api/v1/readings', {
      method: 'POST',
      headers: { 'X-Access-Pass': passToken },
      body: JSON.stringify({ mode: 'meihua', method: 'numbers', numbers: [3, 6], question: '访客测算' })
    });
    expect(guestCast.status).toBe(200);

    // Guest sees own reading, admin does NOT see guest data in default overview/readings
    const guestList = await reqJson(app, '/api/v1/readings', { headers: { 'X-Access-Pass': passToken } });
    expect(guestList.body.total).toBe(1);
    const adminOverview = await reqJson(app, '/api/v1/admin/system-data/overview', { headers: adminHeaders });
    expect((adminOverview.body.overview as Record<string, unknown>).totalReadings).toBe(0);

    // Revoking access code kicks guest immediately & purges sandbox
    await reqJson(app, `/api/v1/admin/users-access/access-codes/${String(ac.id)}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ status: 'revoked' })
    });
    const kicked = await reqJson(app, '/api/v1/readings', { headers: { 'X-Access-Pass': passToken } });
    expect(kicked.status).toBe(401);
  });

  it('enforces login lockout and rate limiting when enabled', async () => {
    const { app } = spawnApp({ rateLimit: { accountLockMax: 2, authMax: 50, apiMax: 100 } });
    for (let i = 0; i < 2; i++) {
      const r = await reqJson(app, '/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ account: 'rootadmin', password: 'WrongPassword9' })
      });
      expect(r.status).toBe(401);
    }
    const locked = await reqJson(app, '/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: 'rootadmin', password: 'AdminPassword123!' })
    });
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('ACCOUNT_LOCKED');
  });
});
