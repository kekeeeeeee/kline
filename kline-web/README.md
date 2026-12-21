# Kline · 私有 A 股看盘与复盘台

面向本人与少数朋友的邀请制 Web 应用。前端 React/Vite/ECharts，后端是 Cloudflare Worker + Hono + D1 + Durable Objects。原 `stock_analysis_a_stock/` 保持原样，作为本机研究和原功能参照。

> **当前状态：本地 MVP 已运行，未部署到 Cloudflare，`kline.loc.cc` 尚未绑定。** 网页、邀请码注册/登录、管理、行情、统计、竞速候选核验、笔记/报告已有真实集成；旧的竞价题材发酵与两条策略、部分历史统计字段仍缺可核验数据，界面明确标示缺口，详见 [数据口径](docs/DATA.md)。AI 云路径未用真实模型/密钥验证；既有 Python CrewAI 保留。

## 本地运行

要求 Node 22+、npm、Chrome（E2E 使用）；可选研报服务使用原 Python 3.12 环境。

```powershell
cd kline-web
npm ci
npm run setup:local             # 随机本地密钥，写 .dev.vars/.wrangler，不提交
npm run db:migrate:local
npm run build
npx wrangler dev --ip 127.0.0.1 --port 8787
# 另一个终端
npm run bootstrap:local         # 读取本地管理员凭据，只 POST 初始化，不显示密钥
```

浏览器打开 `http://127.0.0.1:8787`，管理员凭据在 `.wrangler/smoke-admin.json`（本地测试，不进仓库）。管理员必须进入「账户与安全」绑定身份验证器，才能在后台操作。成员邀请码由管理员在「管理后台 → 邀请码」创建，创建后复制 `.../#invite=...` 链接。邀请码只在一次成功注册时消费。

### 桌面快捷方式（仅本机）

在 Windows PowerShell 中进入 `kline-web`，执行 `& .\scripts\install-desktop.ps1` 即可创建或更新桌面入口。脚本将 `assets/kline.ico` 按更新时间复制到 Git 忽略的 `assets/desktop.local/`，让 Windows 在图标更新后使用新路径。该目录是快捷方式的图标来源，清理后请重新执行脚本。安装快捷方式本身不启动服务、不写入数据库。

桌面上的 `Kline 本地看盘.lnk` 双击后调用 `scripts/start-local.ps1`：若当前位于 `main` 分支且工作区干净，会自动快进拉取 GitHub 最新代码、按需同步依赖、重新构建前端、自动应用全部新增本地 D1 迁移、如有新版本则自动平滑重启 `127.0.0.1:8787` 服务，健康检查通过后打开默认浏览器；无代码更新且服务已在运行时则直接秒开浏览器。失败会弹出提示，日志在 `.wrangler\startup-*.log`、`.wrangler\preview-server.*.log`。项目根目录的 `启动Kline本地预览.cmd` 是同一启动器的文件资源管理器入口。

### 自动同步到 Cloudflare（`kline.loc.cc`）

仓库已内置 `.github/workflows/deploy-cloudflare.yml`：每次向 `main` 分支推送 `kline-web/` 改动，GitHub Actions 会按顺序自动执行 `npm ci` → `typecheck` → `test` → `build` → `wrangler d1 migrations apply DB --remote` → `wrangler deploy` → 线上健康检查。只需在 GitHub 仓库 `Settings → Secrets and variables → Actions` 一次性配置 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID` 即可永久生效。本机已登录 Wrangler 时，也可运行 `npm run sync:cf` 手动同步。

本地预览使用普通成员 `preview@kline.local`（无 TOTP，仅用于回环预览；管理员仍强制 TOTP）。密码只在本机 `.wrangler/local-viewer.json` 和桌面的 `Kline本地预览账号.txt`，均不进仓库。这是供本地查看的演示账号，不应复制到生产数据库；结束时可在本机 D1 停用它。快捷方式只负责本机启动，不部署 Cloudflare、不改变生产配置。

常用命令：

| 命令 | 作用 |
|---|---|
| `npm test` | Vitest 纯函数测试：券商数据解析、指标口径、CSV、密码学/输入 |
| `npm run typecheck` | 客户端与 Worker 两个 TypeScript 工程 |
| `npm run build` | 构建静态前端到 `dist/client`，包含 `_headers`（CSP、防嵌、缓存策略） |
| `npm run smoke:auth` | **本地** workerd+D1 集成检查：邀请并发/撤销/重放、TOTP、CSRF、会话、越权、笔记冲突、重置、停用（当前 24 项） |
| `node scripts/issue-test-invite.mjs` | 本地 E2E 一次性邀请码，表内 TOTP 等待约 30 秒，写 `.wrangler/e2e-invite.txt` |
| `npm run test:e2e` | 本地实际 Chrome 流程。文件端到端覆盖注册/退出、看盘统计图表竞价、自选盘口笔记回收站报告导入、手机导航与管理员；TOTP 等下一时间步，整套可能数分钟 |
| `npm run check:deploy` | 只读检查 `wrangler.jsonc` 是否仍为占位 D1/尚未绑定域名，不部署 |

本地状态都在 `kline-web/.wrangler/`（已忽略）；删本地 D1 只需确认该目录后移除 `.wrangler/state`，不要把线上数据库与本地状态混用。`.dev.vars.example` 是待填模板不是可用密钥。

## 已实现的功能

- **邀请制身份**：邮箱 + 密码，密码至少 12 字符，Better Auth 的密码哈希实现；管理员一次性 setup 凭据、TOTP 强制、8 个单次恢复码、重新验证；管理员生成/列状态/复制/显式查看/撤销邀请码，成员停用，重置口令一次性链接（用户管理内签发并复制，成员在 `/#reset=` 页面自行设新密码），注销全部设备。邀请码、TOTP 密钥用 Worker secret 的派生密钥做 AES-GCM；索引用 HMAC；服务端只保存会话令牌哈希，Cookie 为 HttpOnly/SameSite=Lax，HTTPS 下带 Secure。
- **看盘**：市场指数、成交额、两融字段及数据错误来源、券商五档盘口、自选增删、报价、日/周/月 K 前/后/不复权并绘制 MA5/10/20 和成交量、分时与均价、区间摘要、按页面可见刷新。周/月 K 由后端用真实复权日 K 聚合，首末周期可能不完整，换手率不累加。
- **统计/竞价**：5/10/15 等天数统计、全部可取得列、UTF-8 BOM+中文表头+公式注入防护的 CSV；09:25 一字板及封住/炸板统计、开盘涨幅按实时或历史日 K 验证；无法核验的字段不造数。
- **复盘/研究工作区**：D1 按用户隔离笔记/自选/报告；笔记带版本冲突提示、不静默覆盖、回收站/恢复和纯文本渲染；报告显式导入旧本机正文并下载 .md。查看/下载私有资源需会话。
- **AI**：可配置 OpenAI 兼容端点的 Worker 四阶段流程（技术行情、财务、情绪/消息、综合研判）；保存阶段进度、失败/取消状态和事实快照；取消在当前请求完成后生效，不自动重发失败阶段；没有模型配置时返回 `MODEL_NOT_CONFIGURED`，不伪造报告。已用本机回环模型桩验证成功四阶段与取消状态，**不是**真实模型质量/计费测试。另有可选 Python CrewAI 服务桥接，未上线。
- **原有能力对应**：`OverviewPage` 已展示「情绪周期与龙头」：原版八阶段、温度、赚钱/亏钱效应分项、规则式风险纪律、赚钱效应对比、龙头和行业题材，且标明规则启发式、非个性化；龙头有「带入 AI 深度分析」链接，预填研究表单。`StatsPage` 保留主要统计列；`AuctionPage` 保留可核验 09:25 部分，最新交易日另按当前 F10 精准概念显示同概念≥2只一字的候选卡片，明确标注不是历史成分、不能据此认定未发酵。`ChartsPage → 分时` 下有「已采集分时回放」：选择真实已保存日期，播放/暂停/上一点/下一点/进度拖动/0.5×–5×。详见 `docs/DATA.md` 的缺口。

## 文档

- [数据来源、字段与未计算项目](docs/DATA.md)
- [部署到 Cloudflare 与 `kline.loc.cc`](docs/DEPLOYMENT.md)；登录、账户/域权限由用户完成，工具没有代操作或购买套餐。
- [安全边界、备份和故障处理](docs/SECURITY.md)
- [研报服务：Worker AI 与既有 Python CrewAI](docs/RESEARCH.md)
- [验收记录和实测证据](docs/VERIFICATION.md)
- 参考/看到过的开源项目仅用于功能取舍：myhhub/stock、vn.py、hikyuu、AKShare；不复制其代码，不把高 star 当作数据授权或不含 bug 的证明。
