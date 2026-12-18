# 使用说明 · easy_investment_Agent_crewai（A股智能分析系统）

已按仓库官方文档安装完毕（`uv sync`，182 个依赖包），并已迁移到 `D:\IdeaProjects`。

## 安装位置
```
D:\IdeaProjects\easy_investment_Agent_crewai\stock_analysis_a_stock
```

仓库里有两个子项目，**装的是 A 股那个**（`stock_analysis_a_stock`，README 的主线）。
另一个 `stock_analysis` 是美股版（走 SEC 数据），未安装，需要时同理 `uv sync`。

迁移后 venv 已验证可直接使用（`python 3.12.14` + crewai 0.201.0 + akshare 1.17.56 + pandas 2.3.2），
**不需要重装**。运行期数据目录也一并迁到了项目根内：

```
D:\IdeaProjects\easy_investment_Agent_crewai\
├── .crewai-data\        # CrewAI 向量库
├── .appdata-local\      # CrewAI 认证 token
├── .uv-cache\           # uv 包缓存（重装依赖时可复用）
├── USAGE-zh.md          # 本文件
├── README.md
├── stock_analysis\          # 美股版（未安装）
└── stock_analysis_a_stock\  # ★ A股版（已安装）
    ├── .env             # ★ 需填 API key
    ├── .venv\
    ├── run.bat          # ★ 启动器
    └── src\a_stock_analysis\
```

## 必须先配 API key
`.env` 已从 `env.example` 生成，但里面的 `OPENAI_API_KEY` 是**占位符，不是真 key**，必须替换：

```ini
# 文件：stock_analysis_a_stock\.env
OPENAI_API_KEY=sk-你的真实key
OPENAI_BASE_URL=https://openai.api2d.net/v1   # 换成你能用的 OpenAI 兼容端点
OPENAI_MODEL_NAME=gpt-4o
TEMPERATURE=0.7
MAX_TOKENS=14000
```

> 也可以用本地 Ollama：把 `crew.py` 里的 LLM 换成 `Ollama(model="llama3.1")`。

## 怎么用

### 方式一：跑启动器（推荐）
```powershell
cd D:\IdeaProjects\easy_investment_Agent_crewai\stock_analysis_a_stock
.\run.bat
```

### 方式二：按官方文档手动跑
```powershell
cd D:\IdeaProjects\easy_investment_Agent_crewai\stock_analysis_a_stock
.\.venv\Scripts\python.exe -X utf8 src\a_stock_analysis\main.py
```
（手动跑时记得自己设 `NO_PROXY`，见下方「已知限制」）

### 换分析的股票
编辑 `src\a_stock_analysis\main.py` 的 `inputs`：
```python
inputs = {
    'company_name': '贵州茅台',
    'stock_code': '600519.SH',   # 600519.SH / 000001.SZ / 00700.HK
    'market': 'SH'               # SH / SZ / HK
}
```

## 系统构成（已验证）
4 个 agent + 4 个 task，顺序执行：

| Agent | 工具数 | 挂载工具 |
|---|---|---|
| 资深A股市场分析师 | 3 | 行情、财务、计算器 |
| 财务报表分析专家 | 3 | 行情、财务、计算器 |
| 市场情绪研究员 | 2 | 行情、情绪 |
| A股投资策略顾问 | 1 | 计算器 |

工具签名（调用时用英文枚举值）：
- `AStockDataTool(stock_code, data_type)` — `data_type`: `quote` / `daily` / `financial` / `sector`
- `FinancialAnalysisTool(stock_code, analysis_type)` — 默认 `ratio`
- `MarketSentimentTool(stock_code, sentiment_type)` — 默认 `flow`
- `CalculatorTool(operation)` — 传表达式字符串

## 已知限制
- **数据源要绕过代理**：本机 Windows 系统代理是 `127.0.0.1:7897`，AKShare 抓东方财富会被劫持。
  `run.bat` 已设 `NO_PROXY` 让 `eastmoney.com` / `sina.com.cn` / `gtimg.cn` 直连。
  手动跑时要自己设：
  ```powershell
  $env:NO_PROXY='eastmoney.com,sina.com.cn,gtimg.cn,qq.com,localhost,127.0.0.1'
  ```
- **AKShare 接口偶发不稳定**：`stock_zh_a_spot_em`（抓全市场 5000+ 只）容易被断连；
  单只股票接口偶发 `RemoteDisconnected`，重试通常能过。属于数据源限流，不是代码问题。
- **运行成本**：4 个 agent 顺序跑，每个都调 LLM，一次完整分析 token 消耗不小（`MAX_TOKENS=14000`）。
- 该项目**不构成投资建议**。

## 维护命令
```powershell
cd D:\IdeaProjects\easy_investment_Agent_crewai\stock_analysis_a_stock

# 重装/更新依赖（缓存已在项目内，无需重新下载）
$env:UV_CACHE_DIR='D:\IdeaProjects\easy_investment_Agent_crewai\.uv-cache'
uv sync

# 升级单个包
uv add --upgrade akshare
```

## 卸载
直接删除 `D:\IdeaProjects\easy_investment_Agent_crewai` 即可，它不写注册表、不装全局包。
