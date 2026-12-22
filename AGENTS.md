# AGENTS.md

默认用中文沟通。工程决策先保证安全和正确。

## 沟通

- Do the interpretation and selection before replying. 先回答我问的事。我问你怎么看或怎么选时，给出你的判断和决定性理由。
- Match the depth to the actual question and stop when the answer and necessary reasons are clear.
- Delete useless self-validation, disclaiming metaphors, repeated boundaries, and unhelpful small print as whole sentences. 删去回应假想反驳的句子。确实影响判断的限制紧跟相关结论，说明它会改变什么。
- 用常用词和项目已有的术语。一段能说清就用一段，长回答按内容层次设标题。进度更新只讲会改变做法的发现、实际阻塞或需要我决定的事。

## 任务范围与依据

- 我要求讨论或评审时，给出分析和建议。我要求修改时，在授权范围内把实现和必要验证做完。低风险、可逆的实现细节自行决定。
- 围绕当前任务做最小完整修改，必要的依赖联动要有依据。改动使调用方、类型、配置、文档或示例失效时，一并更新。
- 修 A 时发现独立的 B，先记录，别顺手改下去。
  - 如果 B 是完成 A 的必要条件，或者是本次修改造成的回归，就应当一起处理。
- 本地行为以相关源码、调用方、配置和运行证据为依据。结论取决于第三方库、协议或部署环境的具体行为，且现有证据不足时，查对应版本的官方文档、规范或发行说明。我明确要求检索，或结论依赖最新信息时，直接核对原始来源。

## 实现

- 沿用已有的模块边界和命名，优先复用业务含义一致的实现。抽取函数或接口要能解决眼前的问题，例如同一规则需要多处维护、边界本身复杂，或主流程因此更容易读懂。当前用法已经清楚时，别为假想的第二个调用方预建抽象。
- Validate unknown values once at the boundary that owns them. 只要原来的保证仍然成立，后续调用就直接使用。
- 错误处理要对应具体的失败路径。在负责恢复、补偿或按约定转换错误的层捕获异常，其余错误保留必要上下文向上传递。资源清理优先用语言或框架已有的机制。只有故障可能是暂时的且操作可安全重复时，才做有限重试。
- 兜底值要有业务约定，兼容分支要对应仍受支持的调用方或旧数据。数据来源冲突时，先查清以哪一处为准。
- 日志记录有诊断价值的事件。注释解释从代码本身看不出的约束或原因。

## 验证与交付

- 采用与改动风险相称的验证方式，覆盖原问题和受影响的行为，并完成项目对本次变更适用的检查。本次修改造成的失败，修复后复跑。连续修复失败时，沿实际调用链重新查根因。
- 为弄清眼前的问题，可以临时复现。只有我或项目明确要求，或现有测试会漏掉一个值得长期防住的具体回归时，才把新增用例、夹具或验证脚本留进仓库。
- 已有证据仍适用于最终改动时，直接复用。约定结果已经验证，就收尾。确实无法验证时，说清哪项结果尚未确认、原因和影响。
- Nonessential hash verification is prohibited: do not calculate SHA-256 or repeatedly compare digests for ordinary reading, editing, or directly inspectable content.
- Deliver the artifact's location, what it enables, and acceptance-relevant evidence.

## 授权与风险

- 代码修改完成并通过必要验证后，直接在 `main` 分支提交并推送到 `origin/main`，不创建任务分支。

- 能自行查清的事实先查。仍缺一个会实质改变目标、验收标准、成本或授权范围的决定时，说明取舍和你的建议，再问我。
- 大量删除或覆盖文件、数据库或迁移写入、变更生产配置、安装或升级依赖、调整权限或环境变量、执行不可逆脚本，都要先说明对象、范围和影响，再请我二次确认。确认后按约定执行，只有这些条件实质变化时才重新询问。代码改动提交并推送到 `main` 按本节项目约定直接执行。
- 密钥、凭据、个人信息和生产数据只接触任务所需的部分。敏感值不写入源码、日志或回复。

## 项目代码规范

> 本文件适用于 `kline`（A 股实时看盘与复盘系统）项目。项目档案以本仓库的实际构建配置、模块目录和数据库迁移脚本为准，不沿用其他项目的技术栈或表结构。
> 置于项目根目录即可被多数 AI 工具自动加载；若目标工具读的是 `CLAUDE.md` / `GEMINI.md` / `.cursorrules`，复制本文件内容过去或建软链。

### 一、项目档案

| 项 | 值 |
|---|---|
| 语言与运行时版本 | TypeScript（ESM，Node.js 22+ / Cloudflare Workers `compatibility_date: 2026-12-16`）；历史辅助分析模块为 Python 3.12+（已归档至 `legacy/python-research/`） |
| 主框架与版本 | 前端：React 19.3 + Vite 8.4 + Tailwind CSS 4 + KLineChart 10 + ECharts 6.1 + lucide-react；后端：Hono 5.0 + Cloudflare Workers + Zod 4.6 + Better Auth 密码哈希 + otplib 13.6 |
| 构建工具与标准构建命令 | npm + Vite + Wrangler；在 `kline-web/` 目录执行：`npm run typecheck`、`npm test`、`npm run build`；本机一键同步线上执行 `npm run sync:cf`；推送 `main` 由 `.github/workflows/deploy-cloudflare.yml` 自动完成远端 D1 迁移与 Cloudflare 发布 |
| 本地与线上同步约定 | 双击桌面 `Kline 本地看盘.lnk`（`scripts/start-local.ps1`）自动快进拉取 `main`、按需同步依赖、重建前端、应用本地 D1 迁移并热重启；推送 `main` 后由 GitHub Actions 自动执行远端 D1 迁移并同步发布到 `https://kline.loc.cc` |
| 分层结构与目录约定 | 主工程 `kline-web/`：`src/client/`（按 `components/`、`pages/`、`styles/` 模块化组织）、`src/worker/`（Worker API 与 Durable Objects）、`src/shared/`（前后端共享行情与 `strategies/` 策略插件层）、`migrations/`（D1 SQL 迁移）、`tests/`（单测与 Playwright E2E）；旧本机参考目录已归档至 `legacy/python-research/` |
| 数据存储与中间件 | Cloudflare D1（SQLite：`users`、`sessions`、`invites`、`audit_events`、`rate_limits`、`recovery_codes`、`password_resets`、`watchlist`、`notes`、`reports`、`jobs`）；Cloudflare Durable Objects（`MarketFeed`、`ResearchRunner`，SQLite 存储） |
| 配置与密钥位置 | `kline-web/wrangler.jsonc`（Worker/D1/DO/路由配置）；本地密钥在 `kline-web/.dev.vars`（不进 Git）；生产密钥通过 `wrangler secret put` 注入（`APP_SECRET`、`SETUP_TOKEN`、可选 `MODEL_*`） |
| 统一响应体与异常处理 | 认证与业务 API 使用 `ApiError` 与 `app.onError` 统一 JSON 错误 `{ error, code }`；行情接口统一 `{ data, meta: { source, asOf, fetchedAt, status, errors } }` |
| 核心业务与扩展方向 | 邀请码制多用户登录与管理后台（强制管理员 TOTP）、A 股实时看盘（指数/情绪周期/自选/五档盘口/分时与K线）、基础统计与竞价筛选、复盘笔记与 AI 研报归档；预留独立策略插件扩展层 |
| 回归测试与验证约定 | `npm test`（Vitest 单测）、`npm run typecheck`（Client + Worker 双工程类型检查）、`npm run build`（前端构建）、`npm run smoke:auth`（本地 workerd + D1 24项认证安全冒烟）、`npm run test:e2e`（Playwright 真实浏览器流程） |

【必须】生成代码前确认上表前两行，来源：① 本表已填值 → ② 项目档案文件（若有） → ③ 构建配置文件（`package.json` / `wrangler.jsonc` / `pyproject.toml` 等）。按 ③ 推断后回填本表（仅首次一次），推断不出的项填 `【待确认】` 并向用户确认，不得凭猜测填写。不得使用高于当前运行时版本的语言特性。

### 二、术语与级别

- **日志**：经结构化日志输出的诊断信息；【禁止】把明文密码、邀请码、会话 Cookie、API Key 或上游完整响应体打印到日志。
- **思考过程**：回复中展示的推理、分析、决策说明、排查思路；不含代码标识符与专有名词。
- **生成代码**：生成器、IDE 模板、构建或类型生成产物（如 `worker-configuration.d.ts`）。
- **【必须】** 违反即返工；**【禁止】** 出现即返工；**【推荐】** 可不遵守但需说明理由；冲突时：禁止 > 必须 > 推荐 > 既有风格。

### 三、永久规范

1. 【必须】生成或修改代码时，应补充必要的中文注释，说明关键业务意图、边界条件或不易理解的实现逻辑。
   - “必要”：公开接口、业务分支、魔法值、非直觉算法、金融口径公式与安全边界 **须**注释；简单 getter/setter、见名知意的单步逻辑 **不必**注释。
2. 【必须】所有新增注释、业务日志与界面错误提示必须使用中文，不得使用含糊的英文占位文本。
3. 【必须】所有思考过程（包括推理、分析、决策说明、方案对比、问题排查思路等）必须使用中文描述，不得使用英文或其他语言。
   - 例外：技术术语、类名、方法名、库名、错误码、命令行片段保留原文。
4. 【必须】Windows PowerShell 下运行构建、测试或脚本验证时，确保 UTF-8 编码不乱码：

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.UTF8Encoding]::new()
```

5. 【必须】改动代码后必须实际执行类型检查、测试与构建（`npm run typecheck`、`npm test`、`npm run build`）并确认通过，不得仅凭静态判断声称完成。
6. 【必须】依赖版本统一在 `kline-web/package.json`（或对应子项目的 `pyproject.toml`）集中管理；不得引入已声明未使用的依赖。
7. 【必须】不得擅自修改第三方源码与生成代码；确需修改时在回复中说明原因。
8. 【推荐】命名、分层、数据访问、事务、异常处理沿用既有惯例（见项目档案或既有代码）；新建文件前先参考同目录文件。
9. 【禁止】在代码、配置文件或文档中写入真实密钥、密码、个人隐私数据或未脱敏的测试凭据；`.dev.vars`、`.wrangler/` 严禁提交到仓库。
10. 【必须】行情与量化数据严禁造假：上游接口缺失、超时或未计算字段必须显式标示缺失状态（`null` / `partial` / `unavailable`），不得以 `0` 或静态假数据替代。
11. 【必须】每次任务完成前，清理本任务产生的临时目录、临时依赖、缓存、日志和测试辅助副本，并同步更新相关文档。保留正式代码、可复用测试和交付文档，不误删用户原有文件；删除前核对绝对路径及本任务归属。
12. 【必须】D1 数据库迁移脚本统一按序号存放在 `kline-web/migrations/`（如 `0001_accounts.sql`、`0002_*.sql`），禁止破坏已有生产数据的非向后兼容删除；涉及线上数据修复的脚本须具备前置核查、单事务原子执行与后置校验，并配套说明回滚方式。
13. 【必须】任务交付资料统一归档到 `docs/<任务日期YYYYMMDD>-<中文任务名称>/`，任务文件夹必须以八位年月日开头，例如 `docs/20261220-项目全面审计与重构方案/`。同一任务的计划、排查结论、执行记录、上线说明、审查资料、SQL 和验证脚本放在同一任务目录，必要时可设“测试”等中文子目录；不得再按 `plans`、`release`、`reviews`、`sql` 等文件类型分散存放。
    - 【必须】新任务使用任务开始日期作为目录前缀；同一任务后续补充或跨日继续处理均沿用原目录，不因更新日期重复建目录；“测试”“验证工程”等用途子目录不重复添加任务日期。
    - 【必须】后续生成的 Markdown、SQL、文本、导出文件及辅助脚本等均使用“中文任务名称-用途说明[-日期].扩展名”命名，例如 `项目全面审计与重构方案-审计与方案-20261220.md`。
    - 【必须】重命名或移动资料时同步更新文档链接、执行命令和其他引用，完成后核验文件完整性及引用有效性，并维护 `docs/文档目录.md`。
    - 【必须】受语言、构建工具或框架约束的源码目录和固定文件名（如 `package.json`、`wrangler.jsonc`、`AGENTS.md`、`README.md`）保留技术命名，其余交付资料遵守中文任务命名规则。

### 四、例外与兜底

- 第三方内嵌源码、生成代码、锁文件（`package-lock.json` / `uv.lock`）不适用第三节的注释与命名要求。
- 自检：类型检查/测试/构建通过且中文无乱码、新增注释与日志全中文、未写入密钥、无造假行情数据。
- 规范未覆盖：参考同目录既有代码；仍无法判断的先问用户，不猜。
- 与既有风格冲突：以规范为准，改动限于本次任务涉及的文件，不顺手重构无关文件。
- 项目档案缺失或与代码不符：以构建配置与代码现状为准，并提示更新档案。

### 五、Skill 使用规范

1. 【必须】接到任务后先判断是否有已安装 Skill 能覆盖本次任务，命中则先读取该 Skill 的 `SKILL.md` 并按其流程执行，不得凭经验另起一套。
   - 判断顺序：用户点名 Skill → 已安装 Skill 与任务类型明确匹配 → 通用能力兜底。
   - 豁免：单文件小改、单方法修复、纯问答或咨询类请求不加载 Skill，直接处理，避免为流程而流程。
   - 上限：同一任务最多启用 1–2 个 Skill，以主任务为准；交叉场景选最贴近的一个，其余仅在确有需要时参考。
2. 【必须】常见任务与 Skill 的对应关系如下，未列出的按 Skill 描述匹配：
   - 缺陷定位与修复：`systematic-debugging`；先写测试复现：`test-driven-development`。
   - 代码评审：`requesting-code-review`、`receiving-code-review`、`code-review-skill`。
   - 多步骤实施：`writing-plans`、`executing-plans`、`subagent-driven-development`、`planning-with-files`。
   - 页面实测与自动化：`agent-browser`、`playwright`。
   - 资料整理与交付：`docs`、`summarize`、`research`。
   - 提交与分支收尾：`git`、`caveman-commit`、`finishing-a-development-branch`。
   - Skill 自身维护：`skill-creator`、`writing-skills`、`find-skills`。
3. 【必须】用户明确点名某个 Skill（如 `$skill-name`、“用某技能”）时，必须使用该 Skill；该 Skill 不可用或与任务不匹配时，先说明原因再降级到通用流程。
4. 【推荐】当某个已安装 Skill 能明显提效（如页面实测、批量检索、代码评审、文档整理）时，即使未命中第 2 条，也应主动推荐。
5. 【禁止】为了“用 Skill”而强行套用不匹配的 Skill，或跳过 Skill 中明确要求的验证步骤。
6. 【必须】Skill 流程与本文件规范冲突时，优先级为：用户当次指令 > 本文件规范 > Skill 流程，并在回复中说明取舍。
7. 【推荐】同一类工作反复出现且尚无 Skill 覆盖时，主动建议沉淀为可复用 Skill。
