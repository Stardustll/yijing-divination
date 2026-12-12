# Security Policy / 安全策略

项目既可以在本机单用户运行，也可以作为带账号和同步功能的服务部署。下面记录当前实现的鉴权、加密和数据隔离边界，以及漏洞报告方式。

---

## 支持的版本

| 版本 | 状态 |
| :--- | :--- |
| 最新 Release | 接收安全修复 |
| 更早版本 | 建议先升级再报告 |

---

## 1. 鉴权与会话（`src/auth/auth.mjs`）

- 不再使用硬编码的默认管理员密码；未设置 `YIJING_ADMIN_PASSWORD` 的本地/桌面实例不会自动创建管理员。
- 密码用 `scryptSync` 加每个账号独立的 16 字节随机盐，存储格式 `scrypt$<saltHex>$<derivedHex>`，校验时用 `timingSafeEqual` 做常量时间比较。
- 注册、改密、管理员建号与重置密码要求密码至少 8 位，并同时包含字母和数字。云端服务的 `YIJING_ADMIN_PASSWORD` 另要求至少 12 位，用于启动时校验。
- 登录签发 32 字节随机 Token，通过 `HttpOnly; Path=/; SameSite=Lax` Cookie 或 `Authorization: Bearer` 传递；请求经 HTTPS（含可信代理 `X-Forwarded-Proto: https`）时 Cookie 附加 `Secure`。
- `sessions` 表只存 Token 的 SHA-256 摘要，不落明文。对外只暴露 `sess_*` 句柄，可以按设备吊销。
- 禁用账号或重置密码会清空该用户所有会话；后台定时清理过期会话。
- 系统不允许管理员自删、自禁，也不会移除最后一名活跃管理员，避免把管理入口锁死。

## 2. AI 密钥加密（密钥环）

- 首次启动自动生成 32 字节主密钥；也可以用 `YIJING_MASTER_KEY` 指定，此时会校验密钥指纹，不一致直接拒绝启动。
- 主密钥用 0600 宿主密钥包装后存入 `system_settings`；默认宿主密钥与数据库同目录，Docker 中是 `/data/.yijing-keyring.key`，也可以用 `YIJING_KEY_FILE` 指定其他路径。
- `ai_configs.api_key` 用 `scrypt(masterKey, ...)` 派生 256 位密钥，配合每条记录独立的 12 字节 IV 做 AES-256-GCM 加密，格式为 `enc:v1:<ivHex>:<tagHex>:<cipherHex>`。
- 服务端只在需要时解密 Key：列表、默认个人导出、管理员全站备份在内存中解密后立即掩码化；只有用户在设置页显式确认导出明文 Key 时才返回明文——账号导出要求 Bearer 令牌，桌面本机库导出仅允许回环同源请求，响应均带 `Cache-Control: no-store`。
- 历史明文记录在密钥环就绪后自动迁移成密文。库里有 `enc:v1:` 数据但没有可用密钥时，拒绝生成新密钥，防止静默丢数据。
- 设置页导出的加密备份在浏览器本地用 PBKDF2(SHA-256) 派生密钥 + AES-GCM 加密，密码不落盘；选择明文 JSON 导出时必须先确认泄露风险。
- 跨端同步首次会全量带上 AI 配置和 API Key，之后只传变更；服务端收到后用主密钥加密入库。列表、默认导出和备份接口返回掩码；显式包含 Key 的账号导出需 Bearer 令牌，桌面本机库导出仅限回环同源。公网服务器强制 HTTPS（本机与内网可用 HTTP），`/api/sync/merge` 只接受 Bearer 令牌并返回 `Cache-Control: no-store`。

## 3. 多租户与 RBAC（`src/db/`、`src/server.mjs`）

- 卦录、验卦、AI 对话、策略版本、优化记录和 AI 配置都带 `owner_id`，查询统一走 `db.forOwner(ownerId)`；跨用户访问一律返回 404。
- `/api/admin/*` 要求已登录（否则 401）且 `role === 'admin' && status === 'active'`（否则 403）。
- 管理员只能维护全局 AI 配置，看不到用户的私有配置；按用户导出时会剔除 AI 配置。
- `cloud-server` 模式下关闭本机文件系统检测和 `/api/skill/*` 安装接口，业务数据读写必须带会话。

## 4. 网络防护与审计（`src/server.mjs`、`src/server/rate-limiter.mjs`）

- 所有响应带 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: strict-origin-when-cross-origin`、`Permissions-Policy` 和 `X-Request-Id`。
- CORS 默认只放行回环地址、同源 Host、Tauri 桌面壳和 Android `WebViewAssetLoader`；要加来源就配 `YIJING_CORS_ORIGINS`。
- 滑动窗口限流：认证端点每分钟 30 次/IP，普通 API 每分钟 300 次/IP，健康探针豁免；超限返回 429 和 `Retry-After`。
- 默认不信任 `X-Forwarded-For`，只有 `YIJING_TRUST_PROXY=1` 时才从代理头取客户端 IP。
- 请求体上限 2 MB，超限返回 413；非法 JSON 返回 400。
- `audit_logs` 记录注册、登录、失败登录、改密、会话吊销、同步合并、用户变更、卦录删除、策略下发、数据导出、备份和 Skill 装卸，含操作人、目标、来源 IP 与 `X-Request-Id`。日志里不写密码和密钥。
- 导入与同步的卦录在渲染和 HTML 导出时按字段转义；导出的卷宗带禁用脚本的 CSP，云端模式的 `/api/export-html` 要求登录。

---

## 生产部署检查清单

1. `YIJING_ADMIN_PASSWORD` 至少 12 位，别和别的服务复用。本机 Web 和桌面的默认配置不是生产凭据。
2. 数据库和宿主密钥文件一起备份。默认是数据库同目录的 `.yijing-keyring.key`，Docker 中为 `/data/.yijing-keyring.key`；配置 `YIJING_KEY_FILE` 后按该变量指定的路径备份。只备份数据库，加密的 AI Key 恢复不了。
3. 前面挂 Nginx / Caddy / Traefik 终结 TLS，应用只监听 `127.0.0.1`，并设 `YIJING_TRUST_PROXY=1`。
4. 需要跨域时把 `YIJING_CORS_ORIGINS` 收紧到实际域名。
5. 使用仓库自带的 Dockerfile 和 Compose。容器以 UID 1001 的非 root 用户运行，只把持久化数据挂载到 `/data`；复用旧卷或 bind mount 前，确认宿主目录允许 UID 1001 写入。
6. 定期用 `GET /api/admin/backup` 或 `node src/cli.mjs --backup` 归档快照，并检查 `audit_logs` 里的异常登录。

---

## 报告漏洞

发现权限绕过、跨租户越权、密钥泄露、注入或 DoS 问题时，请不要在公开 Issue 里贴利用细节，走 GitHub Security Advisories 或维护者的私有渠道，附上：

- 受影响版本、运行模式（`web-server` / `cloud-server` / `desktop` / `android`）和复现步骤；
- 最小 PoC，以及预期结果和实际结果；
- 有修复思路的话一并附上。

处理节奏：

- 48 小时内确认收到并给跟进编号；
- 7 个工作日内完成复现、定级和修复方案评估；
- 修复发布后在 `CHANGELOG.md` 记录摘要，并注明报告者（如果对方愿意）。
