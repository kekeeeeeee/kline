# 部署：Cloudflare Worker 与 `kline.loc.cc`

当前 `wrangler.jsonc` 的 D1 ID 是本地占位，routes 为空，不能直接作为线上运行实例；编写文档时 `wrangler whoami` 未登录。下面命令需在已授权、域名属于可达 Cloudflare Zone 的账户执行，**不要找服务器、不必购买 VPS，也不要先购买付费套餐**。登录账号、DNS/域名权限与是否升级为付费仅由项目所有者操作。

## 先验证，再发布

1. `npm ci`，`npm run build`，`npm test`，`npm run typecheck`。
2. 按 README 启动本地，运行 `npm run smoke:auth`；启动 Chrome 逐页看盘；确认外部数据源的访问、条款和配额。免费源不可达的缺口显示，不能用假数据替代。
3. 在 Cloudflare 控制台确认 Free 计划的 Durable Objects(SQLite)/D1/Worker 可用额度；不默认 Worker AI 有免费配额，模型是按供应商单独计费。

## 创建生产资源

```powershell
npx wrangler login
npx wrangler d1 create kline-db
```

将返回的 `database_id` 填到 `wrangler.jsonc`；它覆盖的是占位 UUID，不要把局部数据库导出到未经确认的远程库。把生产域名加入 `routes` 前，先确认 `kline.loc.cc` 在哪个 Cloudflare Zone、已有 DNS 记录是否被其他服务使用：

```jsonc
"routes": [{ "pattern": "kline.loc.cc", "custom_domain": true }]
```

Custom Domain 会在同账户创建/接管该域名的 Cloudflare DNS 与证书（可能需要一点时间）。若域名在另一账户/注册商，先由所有者完成 nameserver/委派和区域验证，不能把 Cloudflare 不可达当应用代码问题。已有冲突记录不要直接覆盖；处理后再 deploy。Cloudflare 不是中国大陆境内可保证低延迟的托管服务，跨境网络访问可能受本地网络影响。

```powershell
npm run db:migrate:remote
npx wrangler secret put APP_SECRET       # >=32 字节随机；可用 openssl rand -base64 48
npx wrangler secret put SETUP_TOKEN      # 仅第一次建管理员使用，之后删除
# APP_ORIGIN 也可放 vars: https://kline.loc.cc；非密，但与生产域名一致
npm run deploy
```

本地 `.dev.vars`、`.wrangler` 的测试凭据和密钥不能复制到生产。生产 secret 不落在 `wrangler.jsonc`。`APP_SECRET` 丢失会使旧密文（MFA 密钥、仍活跃邀请码）无法解密；不要轮换中只换一个变量，备份/迁移见 SECURITY 指南。

### 首个管理员

用受控终端设置 `KLINE_URL=https://kline.loc.cc`、`ADMIN_EMAIL`、`ADMIN_NAME`、`ADMIN_PASSWORD`、`SETUP_TOKEN`，运行 `node scripts/bootstrap-owner.mjs`。它只发送到部署的一次性 `/api/auth/setup`，不打印口令；无默认账户。成功后浏览器登录，进「账户与安全」绑定 TOTP，保存恢复码，之后 `npx wrangler secret delete SETUP_TOKEN`，并在受控终端 unset 临时环境变量。

然后再创建邀请码。仅本机可运行 `npm run bootstrap:local`，它从 `.dev.vars` 与测试文件读取，不要指到线上。

## 模型配置（可选）

Worker AI 轻量流程默认无模型，返回 `MODEL_NOT_CONFIGURED`；已有报告仍可导入/查看。若使用自己的 OpenAI 兼容 provider：

```powershell
npx wrangler secret put MODEL_API_KEY
npx wrangler secret put MODEL_BASE_URL   # 例如 https://你的服务/v1；只接受配置、不能由用户输入任意 URL
npx wrangler secret put MODEL_NAME
# 可选 vars MODEL_MAX_TOKENS=900
```

该服务可能要付费，接口兼容不等于支持所有差异；先用有限预算验证合同、超时、上下文和输出。不得把用户/朋友的真实 API key 打进浏览器。Worker 流程是 `ai-worker-workflow`，不代表 Python CrewAI。

## Python CrewAI 可选服务

按 [RESEARCH.md](RESEARCH.md) 运行；需要能承载 Python 的主机/付费容器，不是免费 Workers 的运行方式。若没有主机，保留本机运行原 Python 项目即可，网页仍未集成远程 CrewAI。不要为了这项目先把服务公开暴露或自动买容器；浏览器不能直接调用受令牌保护的内部任务接口。`wrangler.jsonc` 当前无 Containers 绑定，是未部署的适配方案。

## 上线后仍需做

- 读生产首页响应头，确认 Secure/HttpOnly Cookie、CSP、`Cache-Control: private,no-store`、HSTS 等实际由 HTTPS 返回。
- 用非管理员邀请一个测试朋友，确认至少登录/查看/撤销，并清理测试数据；生产不执行冒烟攻击或发测试资源。
- 按周期做 D1 导出和恢复演练，查阅 Cloudflare 用量而非假定无限免费用量。
- 自定义域访问结果要实际验证，不能以部署命令成功代替；若失败查看 Worker/DNS/TLS 日志，不把密钥或邀请码打印出来。
