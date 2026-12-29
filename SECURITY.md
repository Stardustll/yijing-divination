# Security Policy / 安全策略

项目既可以在本机离线运行（Web/PWA、Tauri 2 桌面端、Capacitor 7 移动端），也可以作为带账号、同步和托管 AI 能力的服务部署。下面记录当前 v2.1.1 实现的鉴权、加密和数据隔离边界，以及漏洞报告方式。

---

## 支持的版本

| 版本 | 状态 |
| :--- | :--- |
| 最新 Release（`v2.1.x`） | 接收安全修复 |
| 更早版本 | 建议先升级再报告 |

---

## 1. 鉴权与会话（`apps/server/src/security/`、`apps/server/src/routes/auth.ts`）

- 不使用硬编码的默认管理员密码；未设置 `YIJING_ADMIN_PASSWORD` 的本地实例不会自动创建管理员。
- 密码用 `scrypt` 加独立随机盐存储（异步派生，不阻塞事件循环），校验时使用常量时间比较。
- 注册、改密、管理员建号与重置密码要求符合强度策略；`cloud-server` 模式的 `YIJING_ADMIN_PASSWORD` 启动时强制校验至少 12 位。
- `PUT /api/v1/auth/profile` 改密需验证当前密码、拒绝与原密码相同（`400` `PASSWORD_UNCHANGED`），并走认证端点限流（`authLimiter`）。
- 登录签发随机 Token，通过 `HttpOnly; Path=/; SameSite=Lax` Cookie 或 `Authorization: Bearer` 传递；经 HTTPS（含可信代理 `X-Forwarded-Proto: https`）时 Cookie 附加 `Secure`。
- 会话表只存储 Token 的 SHA-256 摘要，不落明文；支持按设备列表查询与吊销。
- 支持开启**强制登录访问门禁**（`requireLoginToAccess`）与**限次访问码**（`allowAccessCode`）：访问码使用计数原子递增，通过 `X-Access-Pass` 请求头或 `HttpOnly` Cookie 传递；凭码进入的访客分配隔离的临时沙盒，过期、退出、撤销或删除时自动清理关联数据。
- **匿名访问边界**：未登录且无有效访问码时，`cloud-server` 模式对 `/api/v1/readings`、`/api/v1/strategies`、`/api/v1/ai` 一律返回 `401`（`code: 'UNAUTHORIZED'`）；其他模式仅本机回环（`127.0.0.0/8`、`::1`）可免登录以本地身份访问，非回环远端请求同样返回 `401`。`/api/v1/system/*`、`/api/v1/auth/*`、`/openapi.json` 与静态 SPA 保持公开。
- 禁用账号或重置密码会清空该用户所有会话；系统不允许管理员自删、自禁或移除最后一名活跃管理员。

## 2. AI 密钥加密与端到端同步安全

- **服务端密库（`apps/server/src/security/keyring.ts`、`vault.ts`）**：
  - 首次启动自动生成 32 字节主密钥，用 `0600` 权限的宿主密钥文件（默认数据库同目录 `.yijing-keyring.key`，Docker 为 `/data/.yijing-keyring.key`，可用 `YIJING_KEY_FILE` 覆盖）包装后写入 `system_settings`；也支持通过 `YIJING_MASTER_KEY` 传入并校验指纹。
  - 所有持久化 AI API Key 均经 `AES-256-GCM`（`enc:v1:<ivHex>:<tagHex>:<cipherHex>`）加密入库；列表、默认导出与全站备份返回掩码，严禁暴露明文。
  - 修改配置的 `baseUrl` 或 `provider` 但未提供新明文 Key 时不再复用旧密文（清空并要求重填）；用户提交以 `enc:v1:` 开头的伪密文返回 `400`。
  - **脱敏备份恢复**：全站备份不含密码哈希与 Key。恢复时已有账号保留原密码，新建账号写入不可登录的哨兵密码须管理员重置；托管渠道仅恢复元数据，新渠道 Key 为空、已有渠道仅在端点与服务商均未变时保留原 Key；归属用户不存在的业务记录返回 `400` `ORPHAN_OWNER` 并整体回滚。
  - **旧版 v1.4.3 导入**：源库含加密 Key 时必须提供源实例主密钥（请求顶层 `sourceMasterKey`，兼容 `payload.sourceMasterKey`），缺失/错误分别返回 `400` `SOURCE_MASTER_KEY_REQUIRED` / `SOURCE_MASTER_KEY_INVALID`；导入后用目标主密钥重新加密，源密钥与密文不写入审计日志；无法映射的用户归属返回 `400` `UNMAPPED_LEGACY_OWNER` 并回滚。
- **WebDAV / S3 端到端加密（`@yijing/sync`）**：
  - 客户端使用 `PBKDF2-SHA256`（默认 310,000 次迭代）派生 `AES-256-GCM` 密钥，并将对象路径绑定为 AAD；云端仅存储密文信封（`EncryptedBlobEnvelope`），零明文泄漏。
  - 同步空间 manifest 携带固定 `keyCheck` 校验器；每次派生密钥后、任何拉取/推送前先校验，口令不匹配立即中止同步（不读不写），防止错误口令写入密文或抢占空空间。旧空间（无 `keyCheck`）先用已有密文试解验证，验证通过后才补写 `keyCheck` 再推送。
- **`.yijing` v2 便携归档**：
  - 支持纯 JSON（含规范化 SHA-256 校验）或口令加密（`AES-256-GCM`）导出，并可按范围裁剪及控制是否包含个人 AI 密钥。
- **客户端凭据隔离**：
  - **Tauri 2 桌面端**：通过纯 Rust 原生宿主接入系统 Keyring（Windows Credential Manager / macOS Keychain / Linux Secret Service）。
  - **Capacitor 7 移动端**：凭据经系统安全密库存储；`apps/mobile/scripts/prepare-android.mjs` 生成的 Android 清单显式配置 `allowBackup="false"`、`fullBackupContent="false"`、`dataExtractionRules="@xml/data_extraction_rules"` 与 `usesCleartextTraffic="false"`。
  - **发布签名校验**：Release 工作流通过 `apps/mobile/scripts/verify-android-release.sh` 强制校验 APK 签名证书唯一且精确匹配 `ANDROID_RELEASE_CERT_SHA256`、拒绝 debuggable 变体。

## 3. 多租户与 RBAC（`apps/server/src/routes/admin.ts`）

- 业务数据按 `owner_id` 严格隔离，跨用户访问一律拒绝。
- `/api/v1/admin/*` 全部要求已登录（否则 401）且 `role === 'admin' && status === 'active'`（否则 403）。
- 前端管理后台 `AdminShell` 通过异步懒加载仅对活跃 `admin` 角色挂载与下载，普通用户和离线用户不会获取管理端代码。
- **隐私红线**：管理员接口与全站备份绝不暴露普通用户的私有 AI 配置与密钥；平台托管 AI 渠道永不进入个人同步集。
- `apps/web/public/sw.js` 永不缓存 `/api/*` 与受保护数据接口。

## 4. 网络防护与审计（`apps/server/src/app.ts`、`apps/server/src/middleware/`）

- 默认附加 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: strict-origin-when-cross-origin`、`Permissions-Policy` 与 `X-Request-Id`。
- CORS 默认仅放行同源与受控客户端来源，公网自定义域名通过 `YIJING_CORS_ORIGINS` 显式配置。
- 认证端点与普通 API 分域滑动窗口限流（超限返回 `429` + `Retry-After`），并配合登录失败账号锁定；健康探针豁免。
- 上游 AI 请求经 SSRF 地址守卫并强制 `redirect: 'error'`；托管 AI 调用（含 `YIJING_AI_*` 环境变量兜底渠道）统一受并发槽位与每日每用户配额约束：默认并发上限 `3`，超限返回 `429` `MANAGED_AI_CONCURRENCY_EXCEEDED` 与 `Retry-After`，日配额超限返回 `429` `MANAGED_AI_QUOTA_EXCEEDED`；失败与中止的调用同样计入当日用量并写 `is_managed = 1` 用量日志（`status: 'aborted' | 'error'`，token 为估算值）。
- 上游响应体、错误体与 SSE 流均设字节上限（响应体默认 32 MiB、SSE 单行 1 MiB、流累计 32 MiB），超限立即取消上游连接并抛出脱敏错误，不缓冲无界响应。
- 跨用户诊断摘要与 AI 解读快照按 `(owner_id, chart_id)` 隔离，`relatedCases` 仅限同流派案例；错误消息、策略 `metrics` 与 `aiFallbackReason` 经密钥脱敏并限长。
- 默认不信任 `X-Forwarded-For`，仅在 `YIJING_TRUST_PROXY=1` 时从代理头读取客户端 IP（优先 `X-Real-IP`，退回 `X-Forwarded-For`）。开启 `trustProxy` 时，反向代理**必须用真实对端地址覆盖写入**这两个头（如 Nginx `proxy_set_header X-Real-IP $remote_addr;` 与 `proxy_set_header X-Forwarded-For $remote_addr;`），**严禁透传客户端自带的 `X-Real-IP`/`X-Forwarded-For`**；否则伪造 `127.0.0.1` 可命中回环单机白名单（免登录本地模式）并干扰限流与登录锁定判定。
- 服务端全局 `bodyLimit` 中间件强制请求体默认上限 2 MB（覆盖 `Content-Length` 与 chunked），超限返回 `413` + `{ code: 'PAYLOAD_TOO_LARGE', requestId }`；管理员全站恢复与旧版导入路由（`POST /api/v1/admin/system-data/restore`、`POST /api/v1/admin/system-data/import-legacy-v1`）单独放宽至 32 MB。同源静态 SPA 托管严格校验原始路径与 `realpath`，拦截 `..`、`%2e%2e`、反斜杠、空字节与符号链接逃逸（返回 `403`）。
- AI 流式与历史文本统一经无 XSS 的 `MarkdownProse` 渲染；`audit_logs` 记录关键认证、同步、管理与数据操作（不记录密码与密钥）。

---

## 生产部署检查清单

1. `YIJING_ADMIN_PASSWORD` 至少 12 位，不与其他服务复用。
2. 数据库与宿主密钥文件（默认 `.yijing-keyring.key` / Docker `/data/.yijing-keyring.key` 或 `YIJING_KEY_FILE`）**必须一起备份**；只备份数据库将无法解密已存 AI Key。
3. 在 Nginx / Caddy / Traefik 后终结 TLS，后端仅绑定 `127.0.0.1` 并设置 `YIJING_TRUST_PROXY=1`（参考 [`deploy/nginx.conf.example`](deploy/nginx.conf.example)）；反代必须用真实对端地址覆盖 `X-Real-IP`/`X-Forwarded-For`，禁止透传客户端自带头。
4. 按需将 `YIJING_CORS_ORIGINS` 收紧到实际域名；确保容器挂载卷对非 root 用户 `1001:1001` 可写。
5. 定期通过 `GET /api/v1/admin/system-data/backup` 归档脱敏全站备份，并巡检 `audit_logs` 中的异常登录记录。

---

## 报告漏洞

发现权限绕过、跨租户越权、密钥泄露、注入或 DoS 问题时，请不要在公开 Issue 中贴出利用细节，请通过 GitHub Security Advisories 或维护者私有渠道提交，附上：

- 受影响版本、运行形态（`server` / `web` / `desktop` / `mobile`）与复现步骤；
- 最小 PoC 以及预期结果与实际结果；
- 如有修复建议可一并附上。

处理节奏：48 小时内确认收到并编号，7 个工作日内完成复现、定级与修复评估，修复发布后在 `CHANGELOG.md` 记录摘要。
