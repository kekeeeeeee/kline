# 数据源与字段口径

复核日期：2026-12-23 UTC。接口抽样不代表持续性保证、Cloudflare 可达或数据分发许可。

| 来源 | 本机核对字段 | 实施边界 |
|---|---|---|
| 财联社涨跌停池 | x-quote.cls.cn/quote/index/up_down_analysis；up_pool、continuous_up_pool、up_open_pool、down_pool；code=200、secu_code、secu_name、change、last_px、limit_up_days、time、num_stocks、is_st | 逐条交易日和数量校验后仅用于当日监控。按 is_st 及名称排除 ST。金额、首封、炸板次数、封单为空；事件时间不能当首封时间。 |
| 东财龙虎榜 | RPT_DAILYBILLBOARD_DETAILSNEW；TRADE_DATE、SECUCODE、TRADE_ID、EXPLANATION、CLOSE_PRICE、CHANGE_RATE、TURNOVERRATE、BILLBOARD_BUY_AMT、BILLBOARD_SELL_AMT、BILLBOARD_NET_AMT、ACCUM_AMOUNT | 金额按元保留。每个 TRADE_ID 单独展示，分页异常不表示“确认未上榜”。 |
| 东财席位 | RPT_BILLBOARD_DAILYDETAILSBUY / SELL；OPERATEDEPT_CODE、OPERATEDEPT_NAME、EXPLANATION、BUY、SELL、SECURITY_CODE | 按日期、代码查两榜。重复编号、原因或金额不一致时不汇总机构净额。 |
| 东财个股分钟资金 | push2.eastmoney.com 的 /api/qt/stock/fflow/kline/get，klt=1，fields2=f51..f57 | 金额按元保留负号/空值，分钟接口独立展示。 |
| 东财个股日级资金 | push2his.eastmoney.com 的 /api/qt/stock/fflow/daykline/get | 与分钟曲线使用独立缓存键和粒度，不用日级值补分钟。 |
| 东财板块资金 | push2.eastmoney.com 的 /api/qt/clist/get；industry m:90+t:2、concept m:90+t:3、region m:90+t:1 | 今日 f62/f184/f3/f204；5 日 f164/f165/f109/f257；10 日 f174/f175/f160。f66/f72/f78/f84 只用于今日。截断时标记部分。 |
| 腾讯报价与 K 线 | qt.gtimg.cn、proxy.finance.qq.com | 缺行情时间不以抓取时点冒充。研报只读取 qfqday，不把 day 当作前复权。 |

DO KV 保存字段名/类型、最近 24 小时请求与耗时聚合、最近成功/失败及字段变化；未建 D1 持久健康历史或契约版本表。当前未接入上交所日 K、北交所官网、同花顺 K 线、交易所龙虎榜、腾讯/新浪板块资金备源。允许访问某域名不证明 Cloudflare 可达或获准分发。来源字段单位不同不混算，缺失值保持 null。
