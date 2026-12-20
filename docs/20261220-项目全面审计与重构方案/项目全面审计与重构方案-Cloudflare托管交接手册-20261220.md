# Cloudflare 自动托管部署交接手册（`kline.loc.cc`）

> **用途**：本文件为独立、自包含的 Cloudflare 上线操作交接单，可直接交给 Muse 或运维助手按步骤执行。
> **工程路径**：`D:\VSCodeProjects\kline\kline-web`
> **目标域名**：`https://kline.loc.cc`
> **托管架构**：Cloudflare Workers + 静态前端 Assets + D1（SQLite）+ Durable Objects（`MarketFeed`、`ResearchRunner`），零独立服务器。

---

## 一、前置核查（执行前必须确认）

1. **本机工具环境**（均已安装到 D 盘）：
   - Node.js：`D:\Programs\nodejs\node.exe`（v26 LTS，需 ≥22）
   - Git：`D:\Programs\Git\cmd\git.exe`
   - 验证命令：
     ```powershell
     cd D:\VSCodeProjects\kline\kline-web
     node -v
     npx wrangler --version
     ```
2. **域名 `kline.loc.cc` DNS 接入前提（必看）**：
   - 当前实测 DNS：`kline.loc.cc` 的 NS 记录为 `dog.ns.yunamo.com` / `cat.ns.yunamo.com`，**尚未接入 Cloudflare**。
   - **前提分支**：
     - **情况 A（正常接入）**：在 Cloudflare 控制台点击 **Add a domain** 添加 `kline.loc.cc`（Free 免费计划），将 CF 分配的两个 NS 记录填回 `loc.cc` 域名后台，等待状态变为 **Active（有效）**。随后继续执行下方第 2–6 步。
     - **情况 B（若 CF 拒绝添加非根二级域名，或平台不支持改 NS）**：先跳过 `wrangler.jsonc` 中的 `routes` 绑定，使用 Cloudflare 免费分配的 `https://kline-web.<子域>.workers.dev` 完成上线与行情源实测；同时向项目所有者反馈更换具备完整 NS 权限的域名。
3. **安全硬性红线**：
   - 严禁将本地 `.dev.vars`、`.wrangler/` 测试凭据复制到生产环境。
   - 严禁把 `APP_SECRET`、`SETUP_TOKEN` 或管理员密码写入 `wrangler.jsonc`、源码、聊天记录或 Git 提交。
   - `APP_SECRET` 生成后必须交由所有者**离线妥善备份**（丢失后将无法解密既有 MFA 密钥与活跃邀请码）。

---

## 二、标准上线步骤（按序执行）

在 Windows PowerShell 中进入 `D:\VSCodeProjects\kline\kline-web`：

### 第 1 步：登录 Cloudflare 并创建生产 D1 数据库
```powershell
cd D:\VSCodeProjects\kline\kline-web
npx wrangler login
npx wrangler whoami
npx wrangler d1 create kline-db
```
> 记录输出中的 `database_id`（UUID 格式）。

### 第 2 步：更新 `wrangler.jsonc` 生产配置
编辑 `D:\VSCodeProjects\kline\kline-web\wrangler.jsonc`，做三处修改：
1. 将 `"database_id": "00000000-0000-0000-0000-000000000000"` 替换为第 1 步返回的真实 `database_id`。
2. （仅在 `kline.loc.cc` 已在 Cloudflare Active 时）将 `"routes": []` 修改为：
   ```jsonc
   "routes": [{ "pattern": "kline.loc.cc", "custom_domain": true }],
   ```
3. 将 `"vars"` 修改为：
   ```jsonc
   "vars": { "APP_NAME": "Kline", "APP_ORIGIN": "https://kline.loc.cc" }
   ```
   （若采用情况 B 临时用 `workers.dev`，`APP_ORIGIN` 填实际的 `https://kline-web.<子域>.workers.dev`。）

执行只读配置核查：
```powershell
npm run check:deploy
```

### 第 3 步：执行远端 D1 建表迁移
```powershell
npm run db:migrate:remote
```
> 确认 `0001_accounts.sql` 状态为 `✅`。

### 第 4 步：注入生产密钥（Secret）
在受控终端分别生成两段高熵随机串（≥32 字节），通过 `wrangler secret put` 写入 Cloudflare（不落盘、不入库）：
```powershell
# 生成随机密钥示例（复制输出结果后粘贴到下方提示框，勿粘贴进聊天记录）
[Convert]::ToBase64String((1..48 | ForEach-Object { Get-Random -Maximum 256 }))

npx wrangler secret put APP_SECRET
npx wrangler secret put SETUP_TOKEN
```
> **可选**：若需开启云端 AI 四阶段研报，可额外配置 `MODEL_API_KEY`、`MODEL_BASE_URL`、`MODEL_NAME`（不配则默认诚实返回 `MODEL_NOT_CONFIGURED`，不影响看盘与复盘）。

### 第 5 步：构建并首次部署上线
```powershell
npm run typecheck
npm test
npm run deploy
```

### 第 6 步：初始化唯一管理员、绑定 TOTP 并销毁 `SETUP_TOKEN`
由所有者提供管理员邮箱与 ≥12 位强密码，在受控终端执行：
```powershell
$env:KLINE_URL = "https://kline.loc.cc"
$env:ADMIN_EMAIL = "<管理员真实邮箱>"
$env:ADMIN_NAME = "管理员"
$env:ADMIN_PASSWORD = "<至少12位强密码>"
$env:SETUP_TOKEN = "<第4步设置的SETUP_TOKEN>"

node scripts/bootstrap-owner.mjs

# 立即清理当前终端临时敏感变量
Remove-Item Env:ADMIN_PASSWORD, Env:SETUP_TOKEN
```
随后立刻完成以下安全闭环：
1. 浏览器打开 `https://kline.loc.cc` 登录管理员账号。
2. 进入 **账户安全（`#/account`）** 绑定 TOTP 身份验证器（Microsoft / Google Authenticator 等），**离线保存 8 个一次性恢复码**。
3. 执行命令删除一次性初始化密钥：
   ```powershell
   npx wrangler secret delete SETUP_TOKEN
   ```
4. 进入 **管理后台（`#/admin`）→ 邀请码发放** 生成并测试发放邀请链接。

---

## 三、开启 GitHub Push 自动托管（CI/CD）

完成首次部署后，在 Cloudflare 控制台配置推送自动发布：
1. 进入 **Cloudflare Dashboard → Workers & Pages → `kline-web` → Settings → Build**。
2. 连接 GitHub 仓库 `kekeeeeeee/kline`。
3. 填写构建配置：
   - **Production branch**：`main`
   - **Root directory**：`kline-web`
   - **Build command**：`npm ci && npm run build`
   - **Deploy command**：`npx wrangler deploy`
4. 保存后，以后每次向 `main` 分支推送代码，Cloudflare 将自动编译并发布到 `https://kline.loc.cc`。

---

## 四、上线后必做验收清单

- [ ] 访问 `https://kline.loc.cc/api/health` 返回 HTTP 200 且 `{"ok":true,"service":"kline-web"}`。
- [ ] 检查响应头含 `Strict-Transport-Security`、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Cache-Control: private, no-store`，登录 Cookie 带 `Secure; HttpOnly; SameSite=Lax`。
- [ ] 管理员已绑定 TOTP 且 `SETUP_TOKEN` 已从 Worker Secrets 删除。
- [ ] **关键实测（行情源云端可达性）**：登录后依次打开「实时看盘（`600519.SH` K线+五档盘口）」「情绪复盘」「基础统计」「竞价筛选」「策略实验室」，核实 Cloudflare 边缘节点直连腾讯（`qt.gtimg.cn` / `proxy.finance.qq.com`）与东财（`push2ex.eastmoney.com` / `datacenter.eastmoney.com`）接口是否畅通。如遇某上游对 Cloudflare IP 限流或超时，记录具体失败域名与 HTTP 状态码反馈给开发侧做多源容灾。
- [ ] 用测试邀请码注册 1 个非管理员账号，核实可正常看盘且无法访问 `/api/admin/*`，测完在管理后台停用该测试账号。
