# 验收记录（2026-12-18，本机 Windows + Node 22）

## 实测证据

| 检查 | 结果 |
|---|---|
| `npm test` | Vitest 3 文件 31 用例通过：券商代码/时间/缺失字段/涨停池/原指标/CSV 注入防护/加密 tamper/口令边界；新增周月聚合、分时回放截取、旧版情绪周期数据适配（缺失不补零） |
| `npm run typecheck` | 客户端与 Worker 两工程无 TypeScript 错误 |
| `npm run build` | Vite 成功（619 modules；主要为 ECharts，>500 kB 有警告未做按页拆包） |
| `npm run smoke:auth` 本地真实 workerd + D1 | 24 项通过（第一次全新运行）；后改 TOTP 边界，见下。覆盖一次性管理员/MFA 前置/CSRF/列表不返码/重认证/邀请消费一次+并发一个成功+撤销无效+解密撤销拒绝/注销、重置、停用立即失效/笔记版本冲突与越权隔离/自选/报告授权下载/未配置模型 503/初始化不可重放 |
| `python -m unittest discover -s research` | 8 个状态机用例 OK；**没有真实 CrewAI 模型调用** |
| `scripts/smoke-ai.mjs` + 本地回环模型桩 | 成功任务：4 次请求、四阶段进度、`succeeded`、报告落库并标记 `ai-worker-workflow`/不是 Python CrewAI；另一个任务在首个阶段未完成时取消：最终 `cancelled`（实测未额外发出后续请求）。这是流程验证，不是真实模型质量/计费验证。测试桩及临时 `.dev.vars` 配置已移除/不提交。 |
| workerd 行情 HTTP | 已登录读取 overview（指数/池子/分析）、quotes、kline、intraday、stats、auction 真实返回；见真实示例数据。外部服务超时会返回 partial 并标记，不伪造。 |
| 本轮新增实测 | `/api/market/kline` 周/月返回 200 且分别出现 `2026-W..`、`YYYY-MM` 桶；实测 600519.SH 周线/月线；`/api/market/replay/dates` 返回已采集 `2026-12-18`，快照回放 224 点，未采集日期 404 明确；Chrome 的 `features.spec.ts` 1 项通过：情绪周期展示、周/月 K 真实响应、分时回放从进度变化到暂停保持再到下一点。截图 `.wrangler/overview-cycle-desktop.png`、`weekly-k-desktop.png`、`monthly-k-desktop.png`、`replay-desktop.png`。 |
| Playwright Chrome（本地） | 5 项业务流最终整套通过（5 passed，2.5m）：①邀请注册写入、成员开 MFA、退出；②总览/K线/分时/统计与CSV/竞价不完整提示；③自选+五档盘口+笔记XSS不执行+回收站恢复+导入/下载报告；④手机端导航无横向溢出；⑤管理员后台用户列表/审计。首次整套因邀请码被测试预消耗/TOTP复用/文本适配，修复后已完成整套重跑。 |
| 构建输出截图 | `.wrangler/overview-desktop.png` `.wrangler/kline-desktop.png` `.wrangler/quotes-mobile.png` `.wrangler/admin-desktop.png` `.wrangler/reports-desktop.png`，本机运行浏览器截取；不是生产验证图。 |
| 本轮最终回归 | Vitest 3 文件 31 项通过、typecheck 通过、build 通过；新增 `features.spec.ts` 单独 1 项通过；`app.spec.ts` 以新邀请码独立重跑 5 项通过（共 6 项业务流，分两次执行；整套同时跑第一次因本轮之前已消耗邀请码失败，换新码后通过）。图片 `overview-cycle-desktop.png`、`weekly-k-desktop.png`、`monthly-k-desktop.png`、`replay-desktop.png`。 |
| 第 6 轮重置界面 | 新增 `ResetPasswordScreen.tsx` 与管理员「重置链接」按钮；build/typecheck 通过。真实 Chrome `features.spec.ts --grep 重置链接界面` 1 项通过：没有把一次性令牌留在地址栏、密码不一致时客户端阻止提交且未触发 API、两次一致后提交正确 token/password 并返回登录页。该浏览器测试用网络拦截模拟成功响应；真实一次性核销/旧会话失效在 `smoke:auth` 的本地 workerd+D1 测试验证。 |
| 第 7 轮 CrewAI 加载核验 | 仅使用原 venv 导入 `AStockAnalysisCrew` 并构造 `crew()`，确认 4 agents / 4 tasks；没有调用 `kickoff`、工具、模型或输出密钥。说明原适配依赖可以加载，但不等于真实研究调用已成功或质量和预算已验收。 |
| 第 8 轮竞价题材候选 | Vitest 33 项通过、typecheck/build 通过。真实 workerd 拉取日 `/api/market/auction`：3 只一字均取得 F10 当前精准概念映射，产生「汽车电子」「芯片概念」两个同概念≥2 只的候选；`notComputed` 只剩题材发酵与两个策略，`unverified` 标明当前快照非历史成分。该输出只验证同名当日概念聚合，不是原版策略完成或投资建议。 |
| 第 11 轮竞价辅助回溯 | Vitest 36 项通过（新增当前成分回溯发酵与完整性测试），typecheck/build 通过。真实 `/api/market/auction` 用当前 F10 成分回看 20 日涨停池：汽车电子最高交集 29 只涨停/2 只一字，芯片概念 42/4，均判达到回溯发酵阈值；两条辅助策略因此为空。Chrome 实际显示两行回溯证据、跳过原因及“非历史时点复现”。截图 `.wrangler/auction-provisional-desktop.png`。这验证了辅助回溯流程，但当前未取得两条策略非空命中的实测样本，不能宣称原版筛选已完整复现。 |

测试中修掉的真实问题（不是以修改期望掩盖）：邀请事务先 UPDATE used_by 触发 FK -> 后改为 user 先插入 + 邀请更新 guard（否则整批回滚）；MFA 绑定 set full 但未重认证-> fix；TOTP 时间步在绑定/登录被消费导致不能重用属设计，测试等下一窗口并且修正过期边界/未来步；手机 table-scroll 缺 CSS 导致页面 768px 宽-> 加容器横向滚动；旧 `/api/stats` 别名被 Hono 父级路由误还原 404 -> 清理前缀后直接 marketRoutes.fetch；Overview indices object map 识别；行情 `amountWan` 换算和盘口字段/JSON不混为一只股票；统计 shortcut 对齐 1–15；竞价未验证需 UI 警告；重复 E2E fixture email/TOTP secret 指向错账号只影响测试（修正测试数据流并保持每成员隔离），不要把测试账号当产品账号。`

*本机实测个别字段与时间会随真实市场变化，不拿它们作为未来保证。截图不是自动 UI 回归基准。*

## 尚未满足原功能的项目（不能宣称整套完成）

1. 竞价原版 `candidateThemes` 已用最新日当前 F10 精准概念快照实现候选聚合（带覆盖/截断/非历史成分声明）。`breakoutThemes`、近 20 日发酵过滤、`strategy20cm`、`strategyPositionBoard` 与历史点时效概念归属仍尚未实现，界面继续显示"未计算"。
2. 情绪周期主面板、龙头/题材、AI 预填已迁移并有测试；旧版所有装饰、动态曲线及个股历史一键分析仍未完全复刻，规则分数不等同预测。预填后仍需模型配置/标题确认。
3. **本轮已补齐**：周/月 K 由真实日线聚合并测试；`period=day|week|month` 均有 HTTP 实测。注意周/月首个周期可能不完整、换手率不累加且非官方周月合约。
4. 原统计的 `x+X` 模式、历史 up/down 与旧炸板表现多数 null、正式历史宽度无核验。未达“原 20 列全部有数据”。
5. 云部署与 `kline.loc.cc` 未做：Wrangler 未登录、D1 占位 ID、routes 空。没有 Cloudflare 生产可用性验证、没有真实 HTTPS Cookie 测试、没有域名访问。没有成本/配额保障。
6. **本轮部分补齐**：Worker 模型流程已用本机桩完成成功/取消/报告/阶段持久化验证，但仍未配置真实密钥，未测真实 provider、费用、实际输出质量与量化时点严谨性；取消只在下一阶段前生效，不强行中断在途请求。Python CrewAI 服务桥接未在 Cloudflare 上跑、未做真实模型调用，无真实 CrewAI 质量结果；原 `stock_analysis_a_stock` 的缺失数据和提示风险仍在。
7. **第 6 轮已补齐**：管理员用户管理可生成/复制一次性重置链接；成员有独立设置新密码页，浏览器与本地后端核销流程分别验证。尚未提供 MFA 失效自助恢复 UI、账户全量导出、审计归档/压缩、通知或邮件发送；API 限流极端并发仍有增强空间。
8. **本轮已补齐**：已采集分时回放面板有日期索引、进度、播放/暂停、步进和倍速，在真实浏览器验证；它只覆盖实际已采集点，不包含完整历史分时/逐笔/盘口。笔记仍是显式保存并版本保护，不是后台自动保存。

## 交付边界

### 第 10 轮外部条件核对（只读）

- `npx wrangler whoami` 明确返回 `You are not authenticated. Please run wrangler login.`；本机没有可代用的 Cloudflare 账户授权。
- `Resolve-DnsName kline.loc.cc -Type NS` 返回 `dog.ns.yunamo.com`、`cat.ns.yunamo.com`，当前不是 Cloudflare 的名称服务器；没有看到可直接绑定的 A 记录。
- 因而不能创建/授权远端 D1、写生产 secrets、应用迁移、上传 Worker 或确认 HTTPS/自定义域。不能用 `--temporary` 临时账号替代你的正式账户发布。
- 发布前还需用户在本机完成 Cloudflare 登录，并将域名接入 Cloudflare Zone、按注册商要求修改 NS（或明确授权有权限的负责人操作）。这一步是账户/域名管理动作，不把密码、OTP、API token 发进聊天或写入仓库。

这是可本地运行和继续开发的邀请制看盘/复盘 MVP，不是完整上线后的成品。后续优先级建议：先得到所有者授权再做 Cloudflare 预览部署和数据源云端可达验证；然后真实模型试验与成本批准；补齐竞价历史/情绪周期 UI/回放控件，最后全面回归。不能通过输入假数据、宣称成功或删除困难验收项关闭目标。
