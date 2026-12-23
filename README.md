# Kline · A 股实时看盘与复盘终端

基于 **Cloudflare Workers + Hono + D1 + Durable Objects** 打造的零服务器私有 A 股看盘与复盘 Web 系统，前端采用 **React 19 + Vite 8 + Tailwind CSS 4 + KLineChart 10** 专业暗黑金融终端设计。

本轮分阶段改造记录见 [总体实施计划](docs/20261223-Kline全面功能升级与数据源优化/Kline全面功能升级与数据源优化-总体实施计划.md)。主动采集默认关闭。当前已提供研究工作台、首版回测、持仓账本、情绪温度归档、技术指标评级、预警事件、盲盒训练入口和 MCP 只读令牌能力。外部通知投递、完整训练播放器、官方行情备源和远端实际可达性仍需单独验收。

## 目录结构

```text
kline/
├── AGENTS.md                 # AI 协作与工程代码规范
├── README.md                 # 本文件
├── docs/                     # 按任务日期归档的设计、审计与上线资料
│   ├── 文档目录.md
│   └── 20261220-项目全面审计与重构方案/
├── kline-web/                # ★ 主工程（Cloudflare 全栈 Web 应用）
│   ├── migrations/           # D1 数据库迁移脚本
│   ├── src/
│   │   ├── client/           # React 前端（components/ pages/ styles/）
│   │   ├── shared/           # 共享行情纯函数与插件化策略引擎（strategies/）
│   │   └── worker/           # Cloudflare Worker API、安全认证与 Durable Objects
│   ├── scripts/              # 本地初始化、管理员引导与安全冒烟脚本
│   └── tests/                # Vitest 单测与 Playwright E2E
└── legacy/
    └── python-research/      # 旧版 Python (AKShare + CrewAI) 本地研究脚本归档
```

## 核心特性

- **安全邀请制准入**：仅凭管理员签发的一次性高熵邀请码注册；scrypt 强密码哈希、管理员强制 TOTP 双因素认证与 8 个一次性恢复码、每会话 CSRF、D1 原子防并发双花与审计日志。
- **三栏同屏实时看盘台**：自选股实时盯盘（支持键盘 `↑/↓` 切股与快捷搜代码）+ `KLineChart` 专业多周期 K 线（MA/EMA/BOLL 主图、VOL/MACD/KDJ/RSI/WR 副图、画线工具）+ 实时分时与回放 + 五档买卖盘口 + 盘中个股复盘速记。
- **短线情绪与复盘**：大盘宽度、八阶段情绪周期与温度、赚亏效应分项、空间龙头与涨停题材矩阵、基础统计 CSV 导出、09:25 一字板竞价筛选。
- **策略插件化扩展**：在 `kline-web/src/shared/strategies/` 实现 `StrategyPlugin` 并在 `registry.ts` 注册，前端「策略实验室」即可自动渲染参数调节与真实 K 线扫描信号。
- **研究工作台**：集中查看技术指标评级、情绪温度历史、预警规则与事件、个人成交重算结果、服务端回测和 MCP 只读令牌。回测信号与成交分别使用前复权和不复权口径。
- **零服务器自动托管**：原生支持 Cloudflare Workers + D1 + Durable Objects 托管及自定义域名绑定（详见 `docs/20261220-项目全面审计与重构方案/`）。

## 快速本地启动

要求 Node.js 22+：

```powershell
cd kline-web
npm ci
npm run setup:local
npm run db:migrate:local
npm run build
npx wrangler dev --ip 127.0.0.1 --port 8787
```

新开终端执行 `npm run bootstrap:local` 初始化本地管理员后，浏览器访问 `http://127.0.0.1:8787`。

---

> 本系统所有行情指标、情绪分数与策略信号均基于规则计算，仅用于学习与复盘研究，不构成投资建议。
