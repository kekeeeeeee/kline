# 研报：两条明确区分的路径

## A. Worker 轻量四阶段（网页已接，需配置）

`POST /api/jobs` 配置 `MODEL_BASE_URL`、`MODEL_API_KEY`、`MODEL_NAME` 后创建任务，由 `ResearchRunner` Durable Object 的 alarm 异步运行，浏览器通过 `/api/jobs`、`GET /api/jobs/:id` 查看阶段与报告。默认 `RESEARCH_BACKEND=worker-ai`。

- 事实：腾讯报价、近 120 日前复权日 K、确定性计算 MA5/10/20、5/20 日区间变化、F10 财务有限字段。**没有真实新闻/逐笔/北向等，提示中明确为未知**；失败维度列在 `gaps`。财务字段随来源可能变化，不假定财报完整。不是严格时点回测。
- 阶段 `技术分析 → 财务 → 情绪与消息 → 综合研判`，逐阶段存 `jobs.progress_json` 并调用用户配置的 OpenAI 兼容 `/chat/completions`。各阶段结果最后合并为 `reports` 保存模型、时间、证据快照、gaps、数据时点和来源，UI 明确标注「不是 Python CrewAI」。
- 模型 fetch 超时 90s；非 2xx、空输出、中断都失败，不自动重试（可能已计费）。取消仅置标志，在进入下一阶段前生效；不会中断正在进行的模型调用。当前取消逻辑不会自动取消已 running 的远端 Python 服务，只在下一轮 poll 发送请求。全局同时最多 2 个 queued/running、每用户最多 1 个，创建每用户每小时 6 次；避免无限并发争抢费用。重试是新任务，不会复用旧模型输出。
- **流程已验证，真实模型仍未验证**：开发环境没有真实模型密钥。用仅回环地址的 `scripts/stub-model.mjs`（明确输出“流程测试文本，不是真实金融研究”）完成 `scripts/smoke-ai.mjs`：成功任务得到 4 次请求与四阶段进度、完成状态、报告归档和 `ai-worker-workflow` 来源；另一个任务在运行中取消后为 cancelled，在途请求结果返回后不再继续，实测取消时未额外发出模型请求。测试后已移除 `.dev.vars` 的桩配置；桩返回不算金融研究，也不能证明真实 provider 的参数兼容、输出质量或计费。未配置模型时仍明确 503。需要所有者自备 provider，可能付费。不要把真实密钥放浏览器。`MODEL_BASE_URL` 只接受环境配置的 HTTPS，localhost 可本地测试。实际调用参数是 `stream:false,temperature:.2` 等；失败会显示，不伪造成功。（原 `stock_analysis_a_stock/.env` 存在既有模型配置；第 7 轮只加载检查，未调用它的 `kickoff`。）

## B. 真实既有 Python CrewAI（可选，需要主机）

原 `stock_analysis_a_stock` 的 4 个角色、4 个任务和本地报告未修改。`research/crew_service.py` 是小型 stdlib HTTP + SQLite 研究服务，供有 Python 环境的主机或 Cloudflare Containers 部署；**不是免费 Workers 里跑的**。

- 启动前设置 `RESEARCH_SERVICE_TOKEN`（≥32字节），使用原 `stock_analysis_a_stock/.venv/Scripts/python.exe -X utf8 research/crew_service.py`，默认只监听 `127.0.0.1:8090`；不要无 TLS/认证直接裸露公网。API `POST /v1/jobs`, `GET /v1/jobs/:id`, `POST /v1/jobs/:id/cancel` 都要 Bearer token，任务 id 幂等，SQLite 在 `research/data/`（不提交）。
- `run_original_crew` 调用 `AStockAnalysisCrew().crew().kickoff(...)`，所以输入是原 Python 工作流，质量仍受原 prompts/工具/数据限制；不把它的报价称作实时准确。模型走原有 `.env`（OpenAI 兼容变量）。**第 7 轮仅做了无调用的加载核验**：在原 `stock_analysis_a_stock/.venv` 中能导入 `AStockAnalysisCrew` 并构造出 4 个 agents / 4 个 tasks；读取到原环境配置了模型名，但测试没有发出模型请求，也没有输出或转存任何密钥。本开发仍未运行真实 CrewAI kickoff。状态机测试使用 fake runner：8 项含重启不自动重试、取消排队、空输出失败、key 脱敏；不代表真实模型成功。加载成功也不证明工具在当前 AKShare/海外源/交易时段下能成功，首次实跑需所有者确认模型预算和允许的外部调用。
- 要切换到 Worker 对 Python 服务轮询：Worker 环境设 `RESEARCH_BACKEND=python-crewai`、`CREW_SERVICE_URL`（https 或 localhost）、`CREW_SERVICE_TOKEN`。Worker 提交任务给服务后通过 ResearchRunner DO 每 2s 轮询，写回报告 `source=crewai-python`。服务重启会把 running 任务标为 failed（模型可能已接收，重启不自动发）。轮询超时 30 分钟或连续失联标失败；不自动重发。Worker 分发与 Python 服务当前只做了类型/状态机与单个后台服务实现，**未在真实网络/付费模型上端到端实测，也未部署容器**。`wrangler.jsonc` 无 Containers 资源、无自动付费。
- 对真实部署：先按 Cloudflare Containers 当前文档核对 CPU/内存/磁盘/网络与计费、long-running model call 和出站访问；得到所有者同意再用，别自动开启。若要免费，只能保留原机手动运行（本机不可达时网站任务不能直接调用它），并在网页以手动导入报告方式留档。安全隔离：服务仅内部 token，接在平台认证后，不要把 secrets 发进日志或报告。现研究服务没有在 Cloudflare 上代理任意 URL，也不接受模型/用户设置的任意输入 URL。

## 历史报告与已知待办

- 报告库按用户 D1 隔离，显式「导入报告」只存当前用户内容、来源标 manual-import/未验证，不让服务器读取本机任意路径；导入历史和下载已浏览器实测。原项目 `reports/` 样本不是自动导入。
- 待办：当前 Worker 报告界面仅从 report 文本显示，不完整渲染所有 provenance 表格；尚无完整重启恢复测试（alarm 重试、Persistent states in D1 有逻辑）；没有 CrewAI “一键分析龙头”预填；真实 Python 调用与容器部署待所有者环境和授权。不要将本文件的可选方案描述为已上线。
