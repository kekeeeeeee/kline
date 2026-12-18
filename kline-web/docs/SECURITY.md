# 安全、隐私与运维

## 账户与邀请

- 唯一注册入口 `POST /api/auth/register` 必须同时提供有效邀请码。邀请码为至少 192 bit CSPRNG 值，默认一次；SQL HMAC 索引用于查找，AES-GCM 密文用于创建时/管理员查看；列表不返回码。只有活跃未过期邀请码能揭示；读明确码前要求近期密码+TOTP，已撤销/已用/过期不再解密。链接 fragment 在首次加载由应用消费并清除。数据库/Worker 日志不得含明文码或会话。
- 邀请消费和账户/会话创建在 D1 同一事务。D1 `batch()` 顺序执行、一条失败回滚整个事务；顺序上先条件插用户，再条件标记邀请，再以 NOT NULL guard 引发生成失败，使"没消费成功却建出用户"不可能。唯一键冲突（如重复邮箱）整批失败。真实并发冒烟测仅一个 201。错误信息不区分邮箱是否已存在。
- TOTP 是 RFC 时间码，默认 30 秒。成功校验的时间步写数据库，`afterTimeStep` 防同一码重放；并发用条件 UPDATE meta.changes 判胜。管理员登录/绑定都需 TOTP，不能关闭 MFA；不能停用最后一个有效管理员（当前 API 禁止停用自己）。密码改后旧会话立即撤销（重置并发链接）；停用立即删除会话。管理员在用户管理里签发一次性 30 分钟重置链接（需近 10 分钟重新验证），不指定新密码；成员打开 `/#reset=` 后进入「设置新密码」页，fragment 读完即从地址栏清除，二次确认一致才提交，成功后删除全部旧会话并返回登录。重置不更改原有 TOTP/恢复码；MFA 本身失效仍需人工恢复流程。

## 会话与请求保护

- Cookie 名 `kline_session`，随机 256 bit；数据库只存 SHA-256 哈希。HTTP 本地不加 Secure，HTTPS 下由协议自动加 `Secure; HttpOnly; SameSite=Lax; Path=/`，不设 Domain。7 天不活动闲置续期上限 30 天绝对到期。每次访问检查用户仍 active。
- 状态写 API 使用每会话派生 CSRF token（内存持有，`/api/me` 响应获得；不写 localStorage），服务端仅存其哈希并常量时间校验；同时检查 Origin 与 Fetch-Metadata 跨站请求。没有 CORS 开放。要求 `Content-Type: application/json` 与 128 KiB 请求体上限（个别报告导入正文上限单独 500k）。
- API 返回 `Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`、拒绝 iframe、CSP `default-src none; frame-ancestors none`、nosniff 等。静态 HTML `_headers` 有严格 CSP 与禁索引。笔记/报告以文本显示，不在页面执行用户 HTML；CSV 对 ＝＋－＠ 开头公式字符转义。上游证券名称清理控制字符并限长。
- 登录、注册、邀请码、重认证、创建任务采用 D1 固定窗口计数 + 源 IP/账户 HMAC 的限流（递增条件是并发近似，不是完美的 WAF）。登录不存在用户也做同等 scrypt，统一错误减少枚举。没有邮件服务、没有第三方追踪脚本、没有用户磁贴外链资源。
- 加密/权限校验/会话是自己实现的，Better Auth 仅复用了它的 `hashPassword/verifyPassword`；原计划的 Better Auth 完整会话/TOTP 集成没有照搬到应用中，必须知道这一点。密码用 `@better-auth/utils/password` scrypt 参数 N=16384,r=16,p=1,dkLen=64，随机盐 128bit，存于 D1。比未授权访问强不等于抗所有针对性攻击；未做外聘渗透测试。

## 数据权限和日志

个人自选、笔记、报告、任务查询均带 `user_id`；修改/恢复也条件限本人；管理 API 角色检查由服务端进行、前端隐藏不是边界。无管理员读取笔记、会话或密码的 API，无伪装登录。D1 备份和 Cloudflare 账户运维人员可接触底层数据；无法承诺端到端机密或不可篡改。审计为追加 API，记操作者、动作、对象、结果、时间、源哈希；应用日志不记录请求 body、令牌或正文。

生产凭据只能通过 Cloudflare Secret 或未跟踪本地环境传入，错误信息会清理 `Bearer`/API key 的明显片段但日志最小化仍是首要。不要提交 `.dev.vars`、`.wrangler`、浏览器测试存储或生产导出。若泄漏：立即删除/轮换 Worker secret、终止所有会话、重建邀请码/重置受影响密码，按影响评估通知用户，不把秘密粘进 issue/聊天。

## 备份与恢复

- `npx wrangler d1 export kline-db --remote --output backup.sql`（或控制台 Time Travel 按最新文档；免费计划支持范围以当前条款为准）。检查备份大小/非空、在独立库/本地恢复演练，不能只看命令 exit 0。D1 exports含账户敏感数据，受控存储、加密、限制访问并设删除期限。
- Durable Object 行情快照是可再生缓存和短期采集；账户/笔记/报告以 D1 为准。只备份 DO 目录/单文件不等于可恢复 Cloudflare 托管对象。导出报告正文可由用户 Markdown 下载补充；个人数据导出 UI 目前仅报告/笔记手抄，无完整一键备份。
- 发布前保存网站配置与版本；代码用版本控制。若需回滚先确认 migrations 是否向后不兼容；不要直接删 D1。不应删用户数据来修复显示。

## 故障运营

上游超时或字段错误 -> 标记 partial/stale、保留上次成功值并显示时间；不要刷新成 0。长期不可达需更换获准源或标暂不可用。TOTP 同一时间步已用会返回 INVALID_OTP，等下一个 30 秒码再试；时间漂移用设备校时。TOTP 丢失用未用恢复码登录；管理员验证身份后可签发重置链接但当前没有自动吊销 MFA 的 UI，需人工 SQL/流程（操作前备份，不以删用户规避）。
