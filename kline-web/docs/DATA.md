# 数据来源、口径与缺口

本轮分阶段改造来源抽样与字段边界见仓库根目录 docs/20261223-Kline全面功能升级与数据源优化/Kline全面功能升级与数据源优化-数据源与字段口径.md。抽样不代表 Cloudflare 可达性或数据分发授权。

## 新增研究接口

- GET /api/market/technical-rating?code=&period=&adjust=：基于腾讯日线/周月聚合计算技术评级。样本不足字段为 null；MACD 与 KDJ 参数按 KLineChart 10 源码默认值计算。当前为首版规则评级，不是交易建议。
- GET /api/market/temperature/series?limit=：读取 D1 盘后情绪序列；只在真实行情足以完整计算情绪时归档。历史尚无回填。
- POST /api/signals/check：服务端取得腾讯实时报价核验价格/涨跌幅规则；策略风险、量能和涨停状态目前仅在请求提供对应字段时计算，不会自动由后台扫描。
- POST /api/backtests：信号使用前复权历史；执行价使用同日期不复权历史，假设次日开盘、T+1、佣金 0.025%、最低佣金 5 元、卖出印花税 0.005%、单边滑点 0.005%。停牌、涨跌停和公司行为暂不模拟。
- POST /api/trades 与 GET /api/positions：私人成交按 user_id 隔离，移动加权成本重算。当前未包含行情估值或历史交易编辑 API。
- POST /api/mcp：支持 MCP 初始化、工具列表与三个只读工具；真实客户端兼容仍待验收。
- POST /api/replay/training：只从已有 DO 分时快照创建训练，不补造；盲盒响应不返回股票代码和后续分钟点。逐点训练播放器尚未实现。

## 不保证免费的行情持续可用

免费接口是外部依赖，不是本项目提供 SLA 的行情授权。只能在真实部署或 Worker 本地实测后判断当前是否可用；邀请制、私人小圈子不等于取得转售或向他人分发上游数据的授权。接入前需核对来源条款，不能把 AKShare/公开网页接口可被 Python 抓取当作允许 Worker 代理分发的证明。服务只访问固定 HTTPS host，拒绝重定向、设置超时和响应上限；没有绕过验证码/封禁或服务器转发代理。

候选数据源：`qt.gtimg.cn` 与 `proxy.finance.qq.com`（报价、日 K、分时，GBK 报价解码）、`push2ex.eastmoney.com`（涨停/炸板/跌停/昨日涨停池）、`push2.eastmoney.com`（涨跌家数回退）、`x-quote.cls.cn`（当日全 A 涨跌家数优先源）、`apphis.longhuvip.com`（历史张停表现 `ZhangTingExpression`，内置 `longhuvip.com` 占位假数据拦截）、F10 财务摘要（AI 事实快照）。公开接口有字段变化、超时、限流、地域性不可达风险。

## 响应约定

成功结构 `{data, meta:{source,asOf,fetchedAt,status:'ok'|'partial'|'unavailable',errors:[]}}`。HTTP 200 也可表示 `partial`；错误时通常 4xx/5xx 为保证错误路径约定。`asOf` 是来自业务数据的时间；取不到为 `null`，不能用 `fetchedAt` 替代。缺值返回 `null` 并写原因，0 只在来源确实给 0 时用。页面展示元信息及警告。

| API（需登录 Cookie） | 数据 |
|---|---|
| `GET /api/market/limit-up?date=YYYY-MM-DD` | 东财非 ST 涨停、炸板与跌停池，财联社分布，同花顺同日涨停原因。省略日期时跟随最新交易日 |
| `GET /api/market/limit-up/concepts?codes=` | 最多 12 股的东财当前概念与当日涨幅 |
| `GET /api/market/popularity` | 同花顺双榜和概念榜、东财人气榜、可选雪球热股、腾讯报价和涨停状态。[计分与刷新口径](../../docs/20261221-涨停监控与多平台人气榜/涨停监控与多平台人气榜-实现与验收-20261221.md) |
| `GET /api/market/overview` | 三大指数、两市成交额、涨停/炸板/跌停家数、连板/最高板/封板率/炸板率、共振、龙头、题材、可完整计算时的原赚钱/亏钱/周期/风险纪律分析 |
| `GET /api/market/quotes?codes=` | 最多批量 A 股报价，报价时间、涨跌、OHLC、量额、换手/PE/PB、涨跌停、五档原始价格和手数 |
| `GET /api/market/kline?code=&period=day|week|month&adjust=qfq|hfq|none&limit=` | 日/周/月 `bars`，区间 1..500；周/月由真实腾讯日 K 聚合（首开末收/区间极值/量额求和，换手率置 null，相对上一个同口径周期计算涨跌），`aggregation` 明示首末周期可能不完整 |
| `GET /api/market/intraday?code=` | 实时分钟快照并回填 DO 采集；失败时可回退已采集快照并标 partial |
| `GET /api/market/replay?code=&date=` | 只读 DO SQLite 已采集的分时，不补造。采集从实际订阅/查询成功后才开始 |
| `GET /api/market/replay/dates?code=` | 该标的已采集交易日日期索引，最多 45 个，不触发生成、不表示当日完整 |
| `GET /api/stats?days=`（别名 `/api/stats`） | 最近 1–15 个交易日统计，返回 `rows` 与 `notes`，含全部原统计列名的值和 null 说明 |
| `GET /api/stats.csv?days=` | 服务端 CSV，UTF-8 BOM、中文表头、公式注入防护 |
| `GET /api/auction?date=`（别名 `/api/auction`） | 可核验的 09:25 一字板及开盘涨幅；最新交易日另尝试当前 F10 精准概念的同题材候选 `candidateThemes`，带 `themeEvidence` 覆盖率/截断/限制；恒 `complete:false`，列出未计算字段和原因 |
| `GET /api/market/review?date=`（别名 `/api/review`） | 盘后板块复盘与周期跟踪（支持 `?date=YYYY-MM-DD`），返回今日发酵板块（涨停 > 8）、启动后天数 `dayIndex`、高度票、最高涨幅票、>40% 个股、启动日专项清单、生命周期台账与 Markdown 简报 |
| `GET /api/market/review/dates` | 已归档的盘后复盘交易日索引（最近 60 个交易日） |
| `GET /api/market/review/cycles` / `/:id` | 活跃/已退潮板块周期台账及单周期每日轨迹（D1→D2→…→退潮） |
| `GET /api/market/review.csv?date=`（别名 `/api/review.csv`） | 盘后板块复盘 CSV 导出（UTF-8 BOM、CRLF、公式注入防护） |
| `POST /api/market/review/run` | 手动生成/重算指定或最新交易日的盘后复盘（需登录 + CSRF） |

`/api/market/*` 与 `/api/stats*`、`/api/auction` 等由 Worker 鉴权；兼容 `/api/stats` 别名必须带有效会话，不会因为登录 Cookie 或 GET 可缓存就把会员数据缓存到共享层。返回头 `Cache-Control: private, no-store`。

## 原功能映射与诚实缺口

- **情绪周期看盘**：`shared/market.ts` 移植封板/炸板/连板/温度/原八阶段等纯函数，依赖缺失时分析为 null；`OverviewPage` 展示「情绪周期与龙头」的周期阶段/温度/说明、赚钱与亏钱效应分项、原规则风险纪律、赚钱效应对比、龙头与涨停行业题材，标注规则化、非个性化且不预测收益。龙头有带入 AI 分析的预填链接。原版 `data.analytics` 仍可直接从接口获得；界面只展示通过严格适配器且有来源的字段。缺陷：旧版全部装饰/动态走势并未逐项复刻，风险纪律只是原阈值规则，不是用户适配建议。
- **基础统计**：涨跌停/连板/最高板/炸板率/成交额按原口径非 ST 去重；昨涨停/昨连板均值来自目标日昨日涨停池；当日全 A 上涨/下跌家数优先从财联社 `x-quote.cls.cn` 读取（失败回退东财 `ulist`）并永久存入 D1 `daily_market_stats`，同时通过 `0003_daily_market_stats.sql` 初始导入 `2026-12-01`～`2026-12-14` 本地存档（中间缺口日期诚实返回 null）；历史「昨日炸板表现%」优先从 D1 读取，缺失日从开盘啦 `apphis.longhuvip.com` `HisHomeDingPan/ZhangTingExpression` 回填并持久化（与东财非 ST 池可能有 ±0.1% 口径差异），最新交易日优先走东财昨日炸板池 + 腾讯报价核验（失败再回退开盘啦）；`/api/stats` 已启用 45s 共享缓存。旧的 `x+X` 反包形态加权、跨历史全量初版没有完整迁移，`maxBoardText` 是当期最高连板而非旧版筛选反包。
- **竞价筛选**：完成可核验事实层：非 ST、09:25 首封；对最新日通过报价、历史日通过不复权日 K 验证开盘涨幅（历史样本最多 30 只）。最新交易日还通过东财 F10 当前 `IS_PRECISE=1` 概念快照聚合“同概念至少 2 只一字”的 `candidateThemes`，界面显示候选卡片、覆盖率和是否截断。**概念是查询时快照、不是目标日当时历史成分**，不可据此声称历史“从未发酵”；原版 `breakoutThemes` 与两条正式策略仍标记未计算，辅助回溯见下一条。历史日不计算题材候选。保留原版噪声概念过滤。
- **竞价辅助回溯（新增）**：最新日取前 6 个候选题材的当前 F10 成员，按当前成员计算过去 20 个交易日涨停池交集（原阈值单日涨停≥5或一字≥2），并给出 `provisionalThemes.fermentation`、`skippedThemes`。仅“完整20日且未达到阈值”的题材进入辅助候选：20cm 成员仅当同日开盘涨幅≥15% 才列 `strategy20cm`；主板的昨日涨停成员非今日一字且有同日有效报价才列 `strategyPositionBoard`。这些结果在 `provisionalThemes` 中，`basis=current-membership-retrospective`，**并非原版历史时点复现**，不把原 `breakoutThemes/strategy20cm/strategyPositionBoard` 从未计算列表移除，UI 单列为“当前成分回溯，非历史时点复现”。当前样本两候选题材均达到回溯发酵阈值，所以两条辅助策略结果为空；未取得实际非空候选的视觉样本。缺失成分/报价不补零，截断或缺失历史时不能判未发酵。
- **盘后板块复盘与周期跟踪（`#/review`）**：每个交易日收盘后由 Cron Trigger（北京时间 15:15 / 15:35，非交易日自动记录 `skipped_holiday` 跳过）或手动触发落库至 D1（`daily_review_runs` / `theme_cycles` / `theme_cycle_members` / `theme_daily_stats`）。题材候选合并开盘啦当日涨停原因标签及（仅最新交易日）东财 F10 精准概念，按题材聚合且每股每题材只计一次，涨停命中需 > 8 家。原因标签可独立启动，周期成员冻结为启动日命中该标签的涨停股，不推算完整成分；历史补跑不使用当前 F10 判定成员。财联社仅提供涨跌分布，同花顺概念榜不作为成员来源。新周期只锁定入选概念的启动日涨停股。存量周期重算时按启动日归属收紧成员，保留原基准和历史日报，并持续到原退潮条件满足。每日最多新增 3 个，活跃周期最多 5 个，超额历史周期按当日主板块涨停数及启动涨停数归档。启动日首板/普通股取启动日前收，启动日身位板回溯其连板首板日前收；严格一字板要求 09:25 首封、炸板=0 且有 OHLC 时 `open=high=low`；持续按交易日历递推 `dayIndex` 并统计高度票、最高涨幅票、>40% 清单与启动日三项专项（连板>1、未开板一字、成交额>30亿涨停），直到触发**龙头个股大跌**（跌停或主板 ≤ -7% / 20cm ≤ -10% / 30cm ≤ -12%）或**板块批量地板**（当日非 ST 跌停 ≥ 3 家）后确认退潮归档。归因来源、开盘啦强弱榜参考及过滤明细随 `summary_json` 存储，无需额外表结构迁移。
- **CrewAI**：网页 `ai-worker-workflow` 是新的轻量流程不是 CrewAI；旧 Python CrewAI 入口/原项目未删。不能在 Worker 中直接运行 Python/CrewAI；部署侧见 RESEARCH.md，未验证真实付费模型调用。三阶段需要 JSON 研究事实，但只实现了有限报价/日 K/财务字段，市场新闻与逐笔缺失，提示明确未知。

## 分钟、复权与日终

- 分时原始 `cumVolume` 是累计手数，`cumAmount` 是累计元；前端展示均价 `avg = cumAmount / cumVolume / 100`（仅数量>0），分钟量由相邻累计差分，负值/缺口不清零，用 null 断点。首根累计量不能当作首分钟量。视图展示的“最新分钟量”是原始差分，不能当作官方逐笔。
- 日 K `qfq`/`hfq` 是腾讯复权序列，`none` 不复权；复权涨跌只作区间参考，不能当历史真实成交价、盘口或现金股息金额。K 线均线是前端按返回收盘计算，不是财务均线。
- 采集：`MarketFeed` DO 的 SQLite 存 kv 缓存、分时快照、采集订阅。页面成功获取分钟时 watch 该 code，alarm 仅在交易时可采集；非交易时排下一次。回放 `origin=stored`，历史缺失为空，不实时补数；日期索引不冒充完整交易日；界面有播放、暂停、步进、拖动与倍速。回放图只连接已保存采样点，不会补造缺失分钟成交轨迹；不能当成回测或完整逐笔。按 2026-12-18 实测，09:25 一字板/报价相关接口可从本机 workerd 访问；本地运行不等于 Cloudflare 全球边缘可达，部署前后需复测。
- 页面按可见性中断轮询，报价/分时/K/统计刷新间隔可各自配置；失败后保留上次值并标 meta 状态。不保证逐笔实时、Level-2、港股或美股；北交所源覆盖不足时显式错误/缺失。

## 官方参考

- Cloudflare D1 limits: https://developers.cloudflare.com/d1/platform/limits/
- Durable Objects pricing: https://developers.cloudflare.com/durable-objects/platform/pricing/
- Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Better Auth: https://www.better-auth.com/docs
- 公开接口没有项目方 SLA；价格、配额以 Cloudflare 控制台与最新条款为准。
