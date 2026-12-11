# Security Policy / 安全策略与架构说明

**易道卷宗（Yijing Divination）** 面向自托管团队、个人桌面工作台与多租户云端同步场景设计，主程序采用 **Node.js 24 零外部 npm 运行依赖** 架构，从源头消除第三方供应链投毒与传递依赖风险。

---

## 1. 支持的安全版本

| 版本 | 安全维护状态 |
| :--- | :--- |
| `1.x`（当前主线） | 全面支持安全修复与加固更新 |
| `< 1.0` | 不再维护 |

---

## 2. 核心安全架构

### 2.1 身份认证与密码学基线（`src/auth/auth.mjs`）
- **密码哈希**：使用 Node.js 原生 `node:crypto` `scryptSync` + 每账号独立 **16 字节 CSPRNG 随机盐**（`scrypt$<saltHex>$<derivedHex>`），校验阶段强制使用 `timingSafeEqual` 常量时间比对，防御彩虹表与计时侧信道攻击。
- **会话安全**：
  - 每次登录签发 32 字节（256-bit）高熵随机 Token，通过 `HttpOnly; Path=/; SameSite=Lax` Cookie 或 `Authorization: Bearer` 传递；
  - 数据库 `sessions` 表**仅持久化 Token 的 SHA-256 摘要**（`token_hash`），绝不落盘明文会话令牌；
  - 对外多设备会话管理（`GET /api/auth/sessions`、`DELETE /api/auth/sessions/:id`）仅暴露独立公开句柄 `id`（`sess_*`），严禁暴露 `token_hash`，支持随时精准吊销指定设备；
  - 服务端内置后台定时器周期清理过期会话（`purgeExpiredSessions`）。

### 2.2 AI 密钥静态加密（`src/server/crypto-vault.mjs`）
- 云端模式首次启动自动生成 32 字节主密钥（也可用 `YIJING_MASTER_KEY` 显式覆盖）；主密钥用数据卷内 0600 宿主密钥（`/data/.yijing-keyring.key`）包装后存入数据库 `system_settings`，写入 `ai_configs.api_key` 时使用 `scryptSync(masterKey, 'yijing-vault-v1', 32)` 派生 256-bit 密钥并配合每条记录独立 12 字节随机 IV 执行 **AES-256-GCM 认证加密**，以 `enc:v1:<ivHex>:<tagHex>:<cipherHex>` 形态落盘；
- 读取时仅在内部服务端发起 AI 请求（`includeSecret: true`）阶段按需透明解密；所有前端列表接口（`GET /api/ai/configs`）、个人数据导出（`GET /api/account/export`）与管理员全站备份（`GET /api/admin/backup`）均强制脱敏掩码输出，**绝不输出密码哈希、会话令牌或明文 API 密钥**；
- 无缝向后兼容未开启主密钥时的历史明文配置（不以 `enc:v1:` 开头则原样读取）；
- 跨端双向云同步只同步 AI 配置元数据，不在客户端与服务端间传输 AI API Key（明文或密文）。

### 2.3 多租户隔离与管理员 RBAC（`src/db/database.mjs` & `src/server.mjs`）
- **严格租户边界**：所有卦录、验卦、AI 对话、策略版本、优化记录与 AI 配置均绑定 `owner_id`，并通过 `db.forOwner(ownerId)` 强制注入作用域过滤，跨用户按 `chartId` 访问、修改或删除一律返回 `404`；
- **RBAC 权限防线**：所有 `/api/admin/*` 接口强制双重校验 `authUser` 存在（未登录 `401`）且 `role === 'admin' && status === 'active'`（非管理员 `403`）；
- **即时封禁与防锁死保护**：禁用账号或重置密码立即清空该用户全部活跃会话；系统禁止管理员自删、自禁或降权/移除最后一名活跃管理员；
- **云端最小权限面**：`YIJING_SERVER_MODE=cloud-server` 下自动关闭本机 AI Harness 文件系统探测与安装接口（`/api/skill/*`），并强制要求已认证会话方可读写持久化业务数据。

### 2.4 网络防护、防滥用与安全审计（`src/server.mjs` & `src/server/rate-limiter.mjs`）
- **全响应安全头**：所有响应统一注入 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: strict-origin-when-cross-origin`、`Permissions-Policy: geolocation=(), microphone=(), camera=()` 及链路追踪头 `X-Request-Id`；
- **精细 CORS 白名单**：通过 `YIJING_CORS_ORIGINS` 配置受信任跨域来源，默认仅放行回环地址、同源 Host、Tauri 桌面壳与 Android `WebViewAssetLoader`（`https://appassets.androidplatform.net`），拒绝未授权站点携带凭据跨域读取；
- **滑动窗口限流**：内置零依赖滑动窗口限流器（默认认证端点 30 次/分钟/IP、普通 API 300 次/分钟/IP，健康探针 `/api/health` 与 `/api/ready` 豁免），超限返回 `429 Too Many Requests` 与标准 `Retry-After` 头；默认不信任未授权伪造的 `X-Forwarded-For`，仅在显式配置 `YIJING_TRUST_PROXY=1` 时解析代理转发客户端 IP；
- **载荷体积与格式防护**：统一限制 JSON 请求体上限为 **2 MB**（超限立即返回 `413 Payload Too Large` 并断开异常长流），非法 JSON 返回 `400 Bad Request`；
- **不可抵赖安全审计日志（`audit_logs`）**：自动记录注册、登录、失败登录、登出、改密、会话吊销、云端同步合并、管理员用户变更/删除、卦录删除、定向策略优化/下发、数据导出/全站备份及本机 Skill 装卸等全部关键事件（含操作人、目标对象、来源 IP、`X-Request-Id` 与执行状态，严禁记录明文密码与密钥）。

---

## 3. 生产环境部署安全清单

在公网或企业内网部署 `cloud-server` 模式前，请务必逐项核对：

1. **修改默认管理员密码**：云端模式启动时必须通过 `YIJING_ADMIN_PASSWORD` 提供至少 12 位的强随机密码；Web 和桌面的本机默认配置不得当作生产凭据。
2. **备份密钥环**：自动生成的宿主密钥位于数据库同目录（Docker 为 `/data/.yijing-keyring.key`），需与数据库一并备份；丢失或更换将导致已加密的 `enc:v1:` API Key 无法解密。可在迁移或恢复时用 `YIJING_MASTER_KEY` 显式覆盖。
3. **前置 HTTPS 反向代理**：使用 `deploy/nginx.conf.example` 或 Caddy/Traefik 终结 TLS 1.2/1.3，将应用监听绑定至 `127.0.0.1:3864` 并开启 `YIJING_TRUST_PROXY=1`。
4. **收紧 CORS 白名单**：在 `.env` 中将 `YIJING_CORS_ORIGINS` 明确限定为实际访问域名。
5. **非 root 最小权限运行**：直接使用项目自带 `Dockerfile` 与 `docker-compose.yml`（非 root 用户 `yijing`、`read_only: true`、`cap_drop: ALL`、`no-new-privileges`），仅向 `/data` 挂载持久化卷。
6. **定期备份与审计巡检**：结合 `GET /api/admin/backup` 或 `node src/cli.mjs --backup --out backup.json` 定期归档脱敏快照，并定期查看 `audit_logs` 排查高频 `auth.login_failed` 异常来源。

---

## 4. 漏洞披露与响应流程

如发现疑似安全漏洞（权限绕过、跨租户越权、密钥泄露、注入风险或 DoS 缺陷），请**不要**在公开 Issue 中直接披露可利用细节，请通过仓库维护者私有安全通道（GitHub Security Advisories 或项目安全联系邮箱）提交以下信息：

- 受影响版本、运行模式（`web-server` / `cloud-server` / `desktop` / `android`）与复现步骤；
- 最小化概念验证（PoC）与预期/实际影响范围；
- 如有修复建议或补丁思路，欢迎一并附上。

**响应承诺（SLA）**：
- **48 小时内**：确认收到报告并分配跟进编号；
- **7 个工作日内**：完成漏洞复现、严重度定级与修复方案评估；
- **修复发布后**：在 `CHANGELOG.md` 中同步披露安全修复摘要并致谢报告者。
