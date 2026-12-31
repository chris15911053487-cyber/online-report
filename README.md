# Online Report - 工厂在线报表 & 报工系统

面向工厂/制造企业的在线报表系统，支持动态报表查询、AI 智能分析、合并报工流程。

## 架构

- **前端**：`frontend/` — React 19 + Vite + TypeScript + TailwindCSS + Zustand
- **后端**：`server/` — Fastify + SQL Server（`mssql`）
- **静态资源**：构建产物在 `frontend/dist/`；`server/public/` 仅保留 APK、图片目录、`voice.js` 等运行时文件（旧版 Vanilla JS 已移除）

### 前端结构

```
frontend/src/
├── theme/           # 六套主题 token（themes.css）、主题切换与服务端同步
├── ui/              # 通用组件（Button、Card、Badge、Segmented、Field、Modal、KpiCard…）
│                    # 管理页骨架（AdminPage、EditorActions、RecordRow、JsonField、ChipSelect）
│                    # confirm.ts：应用内确认框 confirmAsync / confirmDelete
├── components/      # MainLayout（外壳）、Sidebar（PC 导航）、BottomNav（手机 Tab）、
│                    # bi/（看板卡片与图表）、ChartRenderer、AgentLiveTrace、Toast 等
├── views/           # 业务页：Catalog、DynamicReport、ProSign*、WorkRegistration、Owor、Orders…
│                    # AI 与 Agent：AiChat、AgentHub、AgentRun
│                    # 管理：AdminHub、AgentsAdmin、BiAdmin、AiSkills、MenuSettings、
│                    #       MessageAlertSettings、AlertPush、ScheduledReports；Settings、Login
├── hooks/           # useMediaQuery（PC/手机断点）等
├── utils/
│   ├── api.ts       # API 客户端（统一 /api 前缀）
│   ├── chartTheme.ts# ECharts 跟随主题
│   ├── bi*.ts       # 看板筛选、下钻、图表配置、AI 上下文
│   └── helpers.ts   # 通用工具函数
├── router.ts        # URL 路由：状态 ⇄ 地址同步
├── store.ts         # Zustand 全局状态（currentView 等）
├── types.ts         # TypeScript 类型定义
└── main.tsx
```

### 主要功能

- 登录 / 退出 / 修改密码
- 工作台 + 业务导航（report / pro-sign 路由；早期内置菜单「生产订单 / 菜单设置」已移除，菜单配置在管理后台）
- 一级入口（侧栏 / 底部 Tab）调 store 的 `openEntry(view)`：切走前停在子页面的，回到那个子页面——工作台→上次的报表（`workbenchResume`，只恢复页面，不保留筛选与结果）、Agent→上次的 Agent（`currentAgentKey`）、使用说明→上次那篇（`helpDocSlug`）；已在该入口的子页面上再点则关掉子页面回到列表。返回键同样算关掉
- 页面保活：`MainLayout` 里 AI 助手（`AiChatView`）与 Agent 对话页（`AgentRunView`，`key=currentAgentKey`，同一时间只保留一个 Agent）切走时只隐藏不卸载，对话、看板筛选、进行中的回答都保留；其它页面切走即卸载
- 动态报表（筛选、分页、图片列+灯箱、长文本展开、扫码）
- AI 智能分析（`/ai/analyze`）与 **AI 使用说明助手**（`/ai/chat` + `server/help/` 知识库 RAG）
- 合并报工（Status 四段切换、点选即查询；多选 → 预检 → 接单/完工/暂停/恢复 → 保存；列表行点击订单详情；**同工序多选**、**数量须大于 0** 前端校验）
- 菜单管理后台（CRUD、AI Prompt 生成器、**角色定义与用户角色分配**）
- 行详情、批次报工登记
- 底部导航（悬浮胶囊，工作台 / AI 助手 / Agent / 消息 / 设置，中间 Agent 钮顶出；占位高度为 CSS 变量 `--bottom-nav-space`）+ 语音控制（`voice.js`）
- 消息：「通知」收件箱（警报、定时报告、待办汇总主动推送的内容，同时发钉钉）+「待办」（规则按数据生成、每条归一个负责人，有状态流转，每天早上推送每人汇总），见下文「消息：通知与待办」

## 常用命令

```bash
# 同时启动前后端开发（推荐）
npm run dev

# 仅前端 (Vite, port 5173)
cd frontend && npm run dev

# 仅后端 API (port 3000)；页面需另开 Vite 或先构建 dist
cd server && npm run dev

# 构建前端到 frontend/dist/（生产与 Docker 必需）
npm run build

# 数据库初始化
npm run init-db

# 测试与检查
cd server && npm test                 # 后端测试
cd frontend && npx vitest run         # 前端单测
cd frontend && npm run lint:colors    # 检查是否有写死的颜色（主题约定）
```

生产或仅启动后端访问页面时，须先执行 `npm run build`，否则 `frontend/dist` 不存在，Web UI 不可用（API 仍可用）。

## 界面主题与页面地址

### 六套主题（用户可切换）

| 主题 | 标识 | 特点 |
|------|------|------|
| D 暖色人文风（**默认**） | `warm` | 象牙白底、陶土橙、衬线标题 |
| B 稳重企业风 | `ent` | 单一蓝色、信息密度高 |
| A 科技风 | `tech` | 青-靛-紫渐变点缀 |
| C 深色工业风 | `ind` | 深色框架、等宽数字 |
| E 极简黑白风 | `mono` | 黑白灰，颜色只留给状态 |
| F 全深色 | `dark` | 夜间、大屏 |

- 用户在「设置 → 外观」选择，也可选「跟随系统」（系统深色时用 F）；选择保存在本机并同步到账号（`user_preferences` 表）。
- 管理员在「管理后台」设置**公司默认主题**（`app_settings` 表），用户未选择时使用，登录页也按它显示。
- 实现：颜色全部是 CSS 变量（`frontend/src/theme/themes.css`），Tailwind 只提供语义色；`npm run lint:colors` 检查是否有写死的颜色。演示页：`docs/design/ui-style-demo.html`。

| 接口 | 说明 |
|------|------|
| `GET /ui/config` | 公司默认主题（免登录） |
| `GET /me/preferences` / `PUT /me/preferences` | 当前用户的界面偏好（`{ "theme": "dark" }`，`null` 表示恢复默认） |
| `PUT /admin/ui-settings` | 管理员设置公司默认主题 `{ "defaultTheme": "warm" }` |

迁移脚本：`server/sql/migrate-ui-settings.sql`（服务启动自动执行）。

### 页面地址（可刷新、收藏、分享）

| 地址 | 页面 |
|------|------|
| `/` | 工作台（菜单） |
| `/report/<routeKey>` | 报表 / 生产报工列表 |
| `/report/<routeKey>/order/<单号>` | 生产订单详情 |
| `/agents`、`/agents/<agentKey>` | Agent 列表、某个 Agent |
| `/ai`、`/messages`、`/settings` | AI 助手、消息、设置 |
| `/messages/<id>` | 一条通知的全文（钉钉消息「在系统中查看」链接到这里） |
| `/tasks`、`/tasks/<id>` | 打开「消息 → 待办」（并展开某一条）；钉钉待办汇总、转交通知的链接，打开后地址显示为 `/messages` |
| `/admin`、`/admin/bi`、`/admin/agents`、`/admin/menus` … | 管理后台及各管理页 |

- 浏览器后退、安卓返回键与页面左上角返回一致；合并报工确认、行详情这类依赖当前选择的页面，刷新后回到所在报表。
- 前端接口统一走 `/api` 前缀，服务端去掉前缀再匹配；机器人、ai-agent 回调等外部调用方仍可使用无前缀的旧地址。浏览器直接打开页面地址时服务端返回前端页面（`server/src/spa.js`）。
- PC（≥1024px）为左侧导航 + 面包屑顶栏；手机为顶栏 + 底部 Tab。
- 管理后台按 PC 优先设计（列表 + 编辑页，编辑页双栏、底部固定「取消 / 保存」栏），手机宽度可查看但不专门适配。「菜单与角色」为左侧菜单列表（搜索、按类型筛选）+ 右侧编辑，新增与编辑共用一张表单；JSON 字段失焦即校验。

## 后端 (Fastify)

- 入口：`server/src/index.js`
- `.env` 加载：根目录 `.env` → `server/.env`（后者覆盖）
- 认证：OUSR 表，JWT 签发；**多角色权限**（`roles` 数组 + 菜单 `roles_json`）
- 管理员：`ADMIN_USER_CODES` env var（逗号分隔）；admin 可见全部菜单
- 核心表：`nav_menu_items` 存储菜单、SQL 模板、filter_schema、column_name_mapping、AI prompt；`app_roles` / `user_roles` 存储角色目录与用户分配

### 报表系统 (`server/src/report-query.js`)

- 支持 `GO` 分隔的多条 SQL 和单一 SELECT
- `filter_schema_json` 定义筛选字段和动态下拉
- 服务端分页 / 客户端分页自动判断
- 路由：`POST /reports/run`、`POST /reports/filter-field-options`、`POST /reports/detail`

### AI 分析 (`server/src/ai.js`)

- 多模型支持：OpenAI、Grok、DeepSeek、Anthropic、Ollama、Azure OpenAI
- Prompt 占位符：`{report_label}`, `{filters}`, `{metrics}`, `{data_sample}`, `{columns}`, `{context}`
- 路由：`POST /ai/analyze`、`POST /ai/generate-prompt`、`POST /ai/chat`

### AI 使用说明助手

底部 Tab「AI」面向**系统操作说明**（改密码、生产报工、暂停与恢复等），与报表页的「AI 分析」不同。

| 接口 | 说明 |
|------|------|
| `GET /ai/help/bootstrap` | 快捷问题列表、文档版本 |
| `POST /ai/chat` | 多轮对话；按用户最后一问检索 `server/help/*.md` 片段拼入 system prompt |

**知识库维护**：编辑 `server/help/` 下 Markdown（`<!-- tags: ... -->` 与同义词组用于检索）。改完后重启 Node 服务（或调用 `clearHelpCache()`）生效。

### 使用说明书

`server/help/*.md` 同时是前端可读的说明书：

| 接口 | 说明 |
|------|------|
| `GET /help/docs` | 当前用户可读的说明书列表（`slug`、`title`、`audience`） |
| `GET /help/docs/:slug` | 整篇 Markdown；`audience: admin` 的普通用户 403 |
| `GET /help/images/*` | 配图（公开，`server/help/images/`） |

- 文件头：`<!-- tags: 看板,bi -->`（第一行）+ 可选 `<!-- audience: admin -->`；slug 为文件名去掉序号前缀（`07-bi-dashboard.md` → `bi-dashboard`）
- 配图写相对路径 `![说明](images/bi/xxx.png)`，前端 `HelpDocPanel` 改写到 `/api/help/images/`；AI 检索片段里换成「（配图：说明）」
- 前台入口：PC 左侧菜单「使用说明」（「设置」上方）、手机「设置 → 帮助 → 使用说明」→ 列表（`/help`，按「功能说明 / 管理员」分组，简介取标题后第一段正文）→ 阅读页（`/help/:slug`，可刷新、收藏、返回）
- BI 看板管理右上角「使用说明」：右侧滑出面板，边看边配置（`bi-admin` / `bi-dashboard`）
- 仅管理员：`05-admin`、`06-ai-architecture`、`08-bi-admin`
- 截图：本地起服务（另开端口）后用 Playwright 以 1440×900 截图；无头 Chrome 缺 emoji 字体时用自定义 `FONTCONFIG_FILE` 加载 Noto Color Emoji，不必装到系统

**前端**：`AiChatView` 快捷提问、`sources` 参考章节、绿色按钮跳转（设置 / 菜单 / 生产报工）。

### AI Agent（独立容器）

底部 Tab「AI」的主对话能力由独立 Python 容器 `ai-agent/` 提供（LangGraph + DeepSeek/OpenAI）。

**架构**：前端 → 主后端 `/ai/agent/chat` → 转发 ai-agent 容器 → LLM 决策 + 工具调用 → 回调主后端 internal 接口。

| 组件 | 说明 |
|------|------|
| `ai-agent/app/agent.py` | LangGraph ReAct Agent，system prompt + skill 注入 |
| `ai-agent/app/tools.py` | 白名单工具：`run_sql`、`load_skill`、`knowledge_search`、`save_record`、`generate_document` 等 |
| `ai-agent/app/backend_client.py` | 回调主后端 internal 端点取数据 |

**SQL 查询机制**：Agent 通过 `run_sql` 工具执行只读 SELECT 查询，但**必须在 Skill 上下文中使用**——只能执行 Skill `body_md` 中明确描述的 SQL 模式和表，不可自行发挥。主后端 `/ai/agent/internal/run-sql` 接口仅允许 SELECT，禁止写操作。

**Skill 管理**：管理员在前台「AI Skill 管理」中配置 Skill（描述 + 工作流 + 约束），支持 AI 辅助生成（`skill-draft.js`：选表 → 读表结构 → 写出以 SQL 为主的正文「用到的表 / 口径 / 查询模式 / 输出」→ 每条查询只读试跑、报错交回 AI 修正 ≤3 轮，表白名单自动填为用到的表，只返回草稿）。Skill 按角色过滤注入 Agent system prompt。

**Skill 注入方式（按需加载）**：Skill 正文总字数 ≤ `AI_SKILL_INLINE_MAX_CHARS`（ai-agent，默认 12000）时，全文写入 system prompt；超过后 prompt 只列「名称 + 描述」索引，Agent 命中某个 skill 后先调用 `load_skill(skill_name)` 取完整工作流、表白名单与资源清单再执行（新增 Skill 不会再无限撑大 prompt）。`0` 表示始终按需加载，`-1` 表示始终全量内联。

**流式对话与步骤耗时**：前端 AI 对话（`AiChatView`）与 Agent 运行页（`AgentRunView`）通过 SSE 调用 `POST /ai/agent/chat/stream`，实时显示每一步——每次模型调用、每个工具调用一行，运行中转圈并显示已用时，完成后显示耗时（并行工具同时转圈）；最终回答逐字流出。结束后「执行过程」面板保留各步耗时与整轮拆解（共 X · 模型 Y（N 次调用）· 工具/其它 Z）。

| 事件 | 说明 |
|------|------|
| `start` | 连接建立 |
| `llm_start` / `llm_end` | 一次模型调用的开始/结束（`durationMs`、`toolCalls`，开启 `AI_STREAM_USAGE` 后带 token 用量） |
| `delta` | 模型输出的文本增量（以工具调用收尾的那次输出只是旁白，前端会丢弃） |
| `tool_call` / `tool_result` | 工具开始/结束（`durationMs`、`ok`、`waiting`=等待用户确认） |
| `final` | 最终结果，与 `POST /ai/agent/chat` 返回体一致，另含 `timings` |
| `error` | 失败原因 |

- 链路：前端 → 主后端 `/ai/agent/chat/stream` → ai-agent `/chat/stream`（均为 SSE）。原 `POST /ai/agent/chat` 保持不变，机器人、定时报告仍走它；前端在后端尚无流式接口（404）时自动退回。
- 客户端断开（点「停止」或关页面）会一路中止：ai-agent 在**下一次模型调用之前**停止，已经开始的工具会执行完（避免会话里留下没有结果的 tool_calls）。
- 部署在 nginx 等反向代理后面时，SSE 响应已带 `X-Accel-Buffering: no`，主后端每 15 秒发一次心跳；仍需保证 `proxy_read_timeout` 不小于单轮最长耗时。

**提速相关**：

- `agent_rules.md` 的「执行效率规范」要求模型：相互独立的查询在**同一轮**发出多个 `run_sql`（LangGraph 的 ToolNode 会并行执行）；优先写一条带 CTE / `GROUPING SETS` / 条件聚合的汇总 SQL，不要拆成多条；需要总览请在 SQL 里聚合。
- `run_sql` 只把前 50 行交给模型（`truncated` / `totalRowCount` / `note` 告知还有更多），行数越少每轮模型越快。
- system prompt 的顺序为：全局规则 → skill → Agent 专属指令 → **用户信息（最后）**。前面的内容对同角色的所有用户逐字相同，OpenAI 兼容服务（如 DeepSeek）按相同前缀自动缓存，命中越多首字越快。不要在前面的段落里加入随时间、随用户变化的内容。

**性能相关配置**：

| 变量 | 服务 | 默认 | 说明 |
|------|------|------|------|
| `AI_SKILL_CACHE_TTL_MS` | server | `30000` | Skill 列表进程内缓存；在后台增删改 Skill 时立即失效，`0` 关闭缓存 |
| `AI_SQL_MAX_ROWS` | server | `200` | `run_sql` 接口单次返回的行数上限（安全上限）；结果集流式读取，超出部分只计数不占内存 |
| `AI_SQL_COUNT_CAP` | server | `50000` | 统计总行数的上限，超过即取消查询，返回 `totalCapped: true` |
| `AI_AGENT_STREAM_TIMEOUT_MS` | server | `180000` | 流式对话整轮总超时（非流式仍用 `AI_AGENT_TIMEOUT_MS`） |
| `AI_SQL_LLM_MAX_ROWS` | ai-agent | `50` | 交给模型的最大行数（建议 30~50） |
| `AI_STREAM_USAGE` | ai-agent | `false` | 流式响应附带 token 用量（在执行过程里显示每次模型调用的输入 tokens，可用来判断 prompt 是否过大）。个别 OpenAI 兼容服务不支持，确认后再开 |
| `AI_SKILL_INLINE_MAX_CHARS` | ai-agent | `12000` | 见上文「Skill 注入方式」 |

### BI 看板（AI 原生）

给 Agent 关联一块固定样式的看板：进入 Agent 右侧即显示（读缓存，秒开），不再自动执行 `defaultPrompt`。看到疑问可以就地下钻，或点击数字/图形让 AI 解读、继续追问。看板标题行右侧有全屏切换图标（`hooks/usePageFullscreen.ts`：容器改为铺满视口，并尝试整页浏览器全屏；Esc 退出，AI 解读 / 问点别的时自动退出）。图表 / 表格卡片右上角另有单卡全屏（`BiCardView` 同一个卡片原地 `fixed inset-0`，图表 / 表格高度铺满，保留下钻；AI 解读 / 问点别的时经 `BiPick.exitFullscreen` 退出）。手机上卡片全屏改为横屏查看器（`components/bi/LandscapeViewer.tsx`，`DashboardView` 经 `onRequestFullscreen` 接管，卡片以 `embedded` 模式渲染）：左右滑动切换图表 / 表格卡片（KPI 不参与，宽表格能横向滚时先滚表格）；横屏优先钉钉 `dd.device.screen.rotateView`，其次浏览器全屏 + `screen.orientation.lock('landscape')`，视口仍是竖的（iOS、微信、App 壳锁竖屏）时 CSS 旋转 90°（`utils/landscape.ts`）；占一条历史，返回键先关；下钻到明细面板时查看器不关，面板盖在上面。

**三层分开维护**：查询（数据与口径）→ 图表（怎么展示，可复用）→ 看板（组合与排版）。迁移脚本 `server/sql/migrate-bi.sql`，服务启动自动执行。

| 维护处 | 表 / 入口 | 内容 |
|------|------|------|
| 查询库 | `bi_queries`；「BI 看板管理 · ① 查询库」 | 只读 SQL（`@参数` 绑定）、参数定义、**输出列语义**、口径说明、示例问法、缓存秒数、可见角色 |
| 图表 | `bi_charts`；「BI 看板管理 · ② 图表」 | 引用一个查询 + 类型（`kpi` / `bar` / `line` / `pie` / `table`）+ 列映射 + 下钻 + 默认尺寸；参数只写固定值，可被多个看板复用 |
| 看板 | `bi_dashboards`；「BI 看板管理 · ③ 看板」 | 全局筛选 + 选哪些图表 + 排版；卡片只是图表引用，不含 SQL 与列映射 |
| Agent | `agents.dashboard_key`；「Agent 配置 · BI 看板」 | 一个 Agent 最多关联一个看板 |

卡片、卡片内下钻、Agent 追问（`run_named_query`）共用同一份命名查询，看板上的数与 AI 说的数口径一致。

**Agent 问数用语义层**：关联了看板的 Agent，对话时 system prompt 的 Agent 指令段带一份「命名查询目录」（`agent-context.js` 的 `formatQueryCatalog`）：看板卡片与下钻用到、当前用户角色有权的查询，每个列出参数、口径、**输出列语义**（中文名 / 维度·度量·时间 / 单位）与最多 3 条示例问法，不含 SQL；上限 30 个查询 / 6000 字。「Agent 配置」页关联看板后显示「AI 会看到的查询目录」：按 Agent 每个可见角色预览目录，提示哪个角色看不到哪些卡片 / 下钻（查询角色没覆盖到）；查询的示例问法可勾选后一键加为快捷提问（保存 Agent 时才生效）。接口 `POST /admin/agents/catalog-preview`（`{ dashboardKey, roles }`，用编辑中的值，未保存也能看）。

**参数从哪来**（看板引用展开成完整卡片时决定，`bi-charts.js` 的 `resolveCard`，前端 `utils/biAdmin.ts` 同规则）：

1. 看板卡片上的覆盖（`$filter.xxx` 或固定值，一般不用写）
2. 图表里写的固定值
3. 看板里**同名筛选**自动提供（大小写不敏感）——例如查询参数 `@period` 与看板筛选 `period` 自动对上
4. 都没有则用查询参数的默认值；必填参数没有任何来源时，保存看板会报错

下钻时，上一级点中行的列（`bind`）优先于以上来源。

**系统变量（按登录用户取数）**：查询 SQL 里可直接写 `@_loginUser`（登录用户编码，OUSR.USER_CODE）、`@_loginDisplayName`（显示名），与报表 SQL 同一约定，例如 `WHERE T0.U_Owner = @_loginUser`。它们不是参数（不进参数表；旧数据或 AI 草稿里声明了会自动去掉；前端传同名参数无效），由服务端按查看人绑定：看板 / 下钻用当前用户，Agent `run_named_query` 用对话用户，管理员试运行与 AI 起草用管理员本人，预警用 `ALERT_SYSTEM_USER`（默认 `SYSTEM`），看板每日要点逐人取数、逐人推送。用到时结果缓存 key 额外含用户（不同人不共享），没有登录用户则拒绝执行；Agent 的查询目录里标注「只返回当前登录用户的数据」。实现 `bi-queries.js` 的 `SESSION_PARAMS` / `sessionParamsUsed`、`bi-exec.js` 的 `bindSession`。

**用户属性变量 `@_user_<OUSR字段>`**：把「只看我的」扩展到登录编码以外的映射——SQL 里写 `@_user_U_SlpCode`，执行时从 `OUSR` 读当前用户该字段的值绑定（如销售员 `WHERE T0.SlpCode = @_user_U_SlpCode`，部门 / 车间同理，字段先在 SAP 用户表加 UDF 并维护）。规则同系统变量（不是参数、客户端传同名无效、缓存按用户区分）；字段名须为字母数字下划线，口令 / 设备类字段（含 `pass` `pwd` `imei` `token` `secret` `salt` `hash`）保存时拒绝；字段不存在或当前用户该字段为空 → 返回 400 提示「您的账号未设置 xxx」，绝不绑空值。实现 `bi-queries.js` 的 `userAttrColumn`、`bi-exec.js` 的 `loadUserAttrs`；前端 `utils/biAdmin.ts` 同规则。

**首页工作台**：看板设置「显示在首页」的角色（`bi_dashboards.home_roles_json` + `home_sort`，`migrate-bi.sql` 幂等加列），登录后首页（`CatalogView` → `components/bi/HomeDashboards.tsx`）显示命中当前用户角色的看板，多个按 `home_sort`、名称排成页签（本机记住上次选的）；没配置则首页不变。接口 `GET /home/dashboards`（`bi-dashboards.js` 的 `pickHomeDashboards` → `expandDashboard` → `filterDashboardForRoles`，卡片全被权限过滤掉的看板不出现）；卡片取数仍走 `/bi/query`。首页无 AI 对话，点卡片元素有下一级时直接下钻。管理员不会自动看到所有首页看板，按自己的角色匹配。典型用法：生产人员看板用 `@_loginUser` 取本人待报工、主管看板看全员、销售看板用 `@_user_U_SlpCode`、领导看板看销售额，都是同一套查询 / 图表 / 看板配置，无需写代码。

**同比 / 环比**：查询固定输出 `Cur` / `Prev` / `GrowthRate`（`(Cur - Prev) / NULLIF(ABS(Prev), 0)`）三列，用参数 `cmp`（`yoy` / `mom`）切换对比期，按客户 / 产品再加 `periodType`（`month` / `ytd`）；看板放同名下拉筛选，切换即整板生效。展示用三个 encoding 字段（前后端同一校验：`bi-charts.js` 的 `rightAxisProblem`、`utils/biAdmin.ts` 同名函数）：`rightAxis`（柱 / 线组合，`values` 中的这些列画成折线走右轴并按其列语义格式显示，两轴 0 刻度自动对齐（`biOption.ts` 的 `alignedAxisRanges`：同格数、整步长），须留至少一列在左轴，不能与 `series`、`horizontal` 同用）、`deltaColumns`（表格涨跌着色列，▲▼）、`trend`（`up-good` / `up-bad`，KPI 增长率与表格涨跌列的颜色，不写为中性色）。KPI 配了 `compare` 时同时显示对比期数值。卡片标题 / 副标题 / 列中文名支持 `{筛选名}` 占位符（select 换成选项文字，其余换成值；前端 `utils/bi.ts`、后端 `bi-tokens.js` 的 `filterDisplayText` / `fillPlaceholders`，每日要点也替换）。SQL 模板见说明书「BI 看板管理 · 同比 / 环比怎么配」；AI 起草按此模式生成（`bi-draft.js` 的 SQL_RULES）。

**参数类型与取值约束**（`server/src/bi-params.js`，前端 `utils/biAdmin.ts` 的 `paramValueProblem` / `paramDefProblems` 同规则）：参数定义 `{ name, type, label, required, default?, options?, optionsQuery?, min?, max? }`。`type` 为 `string` / `number` / `date` / `bool` / `month`（`YYYY-MM` 文本，`2026-9`、`202609` 自动规范，绑定 `NVarChar(7)`）/ `list`（多选：数组、JSON 数组文本或「A,B」都接受，去空去重、≤200 项，空 = `NULL`，绑定为 JSON 数组文本 `NVarChar(MAX)`，SQL 写 `(@x IS NULL OR CHARINDEX(N'"' + col + N'"', @x) > 0)`，不用 `OPENJSON`，兼容 SQL Server 2016 以下）。`options`（文本 / 数字 / 多选的固定可选值，≤100）：传入不在其中的值返回 400 并列出可选值，防止落进 SQL 的 `ELSE` 分支；`optionsQuery`（`{ queryKey, valueColumn, labelColumn? }`，选项来自另一条命名查询，执行时不逐值核对；保存查询时检查来源存在、无必填参数、列在输出列中，不能指向自己）；`min` / `max`（数字范围）。默认值与入参都按这些约束校验；`date` / `month` / 年份类 `number` 的入参或默认值可写动态值（`$thisMonth` 等，按中国日期解析）。图表 / 看板卡片的固定值同样按约束检查；多选参数的固定值可写数组。下拉选项接口 `POST /bi/options`（`{ queryKey, valueColumn, labelColumn }`，权限同 `/bi/query`，按取值列去重最多 500 项，走结果缓存）。Agent 查询目录写明可选值、月份格式、多选传数组与范围（`agent-context.js` 的 `formatParam`），AI 起草按 `month` / `options` / `list` 生成参数。

**看板筛选的多选与选项来源**：`select` 筛选可加 `multiple: true`（值为数组、默认值可写数组，不选 = 全部；只能传给 `list` 参数，保存看板时检查）和 `optionsQuery`（与 `options` 二选一，前端 `utils/biOptions.ts` 的 `useFilterOptions` 经 `/bi/options` 取，取不到时退回文本输入）。由参数「建成筛选」时带出参数的可选值 / 选项来源，`list` 参数生成多选下拉，`bool` 生成是 / 否下拉；已有下拉筛选可一键「带出参数的选项」。`{筛选名}` 占位符对多选列前 3 项、其余写「等 N 项」。看板点击上下文（`bi-context.js`）的 `params` / `filters` 保留标量短数组（≤50 项），AI 追问可原样复用多选参数。

**SAP 自定义表（@ 开头）**：表名写成 `[@U_OHEC]` 或 `"@U_OHEC"`，方括号 / 双引号里的 `@` 不会被识别成参数。不加括号（`FROM @U_OHEC`、`JOIN dbo.@U_OHEC`）时，查询编辑器在 SQL 下方提示改写、不把它放进参数表，服务端拒绝保存与试运行并给出正确写法（SQL Server 本身也会把它当表变量报错）。实现 `bi-queries.js` / `utils/biAdmin.ts` 的 `bareTableRefs`。

**关系图**：第四个页签，React Flow 画布（`@xyflow/react`，缩放 / 平移 / 小地图 / 可拖动节点，页签按需加载）画血缘 查询 → 图表 → 看板 → 使用方（Agent / 首页工作台）。`utils/biLineage.ts` 由三张表的管理列表拼出节点、连线与孤立 / 断链 / 停用标记；`utils/biLineageLayout.ts` 用 elkjs 分层排版（四类强制分列，跑在 Web Worker，`elk-worker.min.js` 单独一个文件、打开关系图才下载）；`components/bi/admin/LineageGraph.tsx` 自定义节点（每层一色 + 图表类型图标）与连线（高亮链路流动光点、断链图标），悬停预览、点击锁定、只看这条链（重新排版）、搜索、只看有问题的、双击打开编辑、全屏（Fullscreen API，不支持时铺满窗口）；节点示意缩略图（`utils/biLineageThumb.ts` 只按配置：图表类型 / 横向 / 堆叠 / 系列数，看板按 12 栅格真实排版拼块（`packDashboard` 与 `DashboardPanel` 一致），查询列名；画法 `LineageThumbs.tsx`，可开关，存 localStorage `bi_lineage_thumbs`），缩放 < 0.5 时节点只显示大号名称；主题色经 `lineage.css` 映射到 React Flow 的 `--xy-*` 变量。Agent 名称来自 `GET /admin/bi/dashboards` 的 `agentLabels`。

**管理列表**：三个页签上方有搜索（名称 / 标识 / 描述等）、状态、操作人、排序（默认最近修改在前）筛选（`utils/biAdminList.ts`）；每行显示「最后修改：时间 · 操作人」。三张表的 `updated_by` / `updated_by_name`（`migrate-bi.sql` 幂等补列）在保存时由 `routes/bi.js` 的 `operatorOf(request)` 写入 JWT 的用户代码与显示名，旧数据为空。

**配置流程**（管理后台 →「BI 看板管理」，全部表单化，看板另可切到 JSON）：

1. **查询库**：写 SQL → `@参数` 自动识别成参数表（类型 / 必填 / 默认值；`period` / `month` 类名称猜为月份；参数名下「取值」设可选值 / 来自查询 / 范围）→ 试运行（按参数类型生成输入框，可选值为下拉、多选为勾选）→ **自动识别输出列**（按数据库列类型和列名预填角色：维度 / 度量 / 时间 / 属性，度量预填格式）→ 核对中文名、单位、缩放 → 填「回答什么问题」「示例问法」（AI 据此选查询）
2. **图表**：在弹窗里选查询（搜索 + 说明 / 参数 / 输出列 + 数据预览，下钻级同）→ 选类型，维度 / 度量按列语义自动预选 → 列从输出列下拉选，格式 / 单位 / 缩放不填即**继承列语义** → 需要时把个别参数写成固定值（如 Top N）→ 配下钻（参数优先从上一级同名列取值）→ 右侧**实时预览**（未固定的参数临时生成筛选条）
3. **看板**：点「添加图表」在弹窗里搜索 / 预览后添加（按类型自动定尺寸：KPI 1/4 并排在最前、折线 / 表格整行、柱状 1/2、饼图 1/3）→ 在**看板画布**上排版：拖 ⠿ 换位置、拖右边缘改宽度、拖下边缘改高度，画布即真实效果 → 点卡片在右侧改标题 / 参数来源 → 图表需要但没有来源的参数会提示「建议建成筛选」，一键生成（期间 → 月份、年份 → 年份、日期参数 → 日期、有可选值 → 下拉并带出选项、多选参数 → 多选下拉）；筛选改名 / 删除同步更新卡片上的覆盖
4. **引用完整性**：保存图表时校验参数存在、用到的列在查询输出列中、固定值符合参数约束；保存看板时展开后再查必填参数是否有来源、多选筛选只传给多选参数。修改查询 / 图表后若下游对不上，保存成功但列出受影响的图表与看板卡片。删除时：查询被图表用到、图表被看板用到、看板被 Agent 关联，均不能删

**界面**：PC 左侧对话、右侧「📊 看板 / 当前结果」两个页签（回答出来后自动切到结果）；移动端顶部「看板 / 对话」页签。点击 KPI 数字或图表元素弹出通用浮层：

- **✨ AI 解读**：直接发送，使用快模型（`AI_FAST_MODEL`）；程序自动把卡片、点中的数据、当前筛选、口径、查询参数作为上下文带给 AI（注入本轮用户消息，不进 system prompt，不影响前缀缓存）；AI 优先用同一命名查询 + 参数复查
- **⤵ 下钻到 xx**：按卡片配置的 `drill` 逐级展开（不经 AI）。每级 `open` 决定在哪打开：`inline` 卡片内切换（面包屑返回）、`panel` 明细面板；不写 = 自动（`type: 'table'` 走面板，图表在卡片内；`utils/biDrill.ts` 的 `drillOpenMode`，后端 `bi-charts.js` 的 `normalizeDrill` 只接受这两个值）。进了面板后更深的级都在面板里

**下钻明细面板**（`components/bi/DrillPanel.tsx`，状态在 `DashboardPanel.tsx` 的 `useDrillPanel`）：PC 为右侧无遮罩抽屉，经 `panelHost` 挂进 `AgentRunView` 看板这一栏（只盖看板、不挡对话；看板仍可点，点另一项直接换内容，来源项经 `biOption.ts` 的 `highlightPoint` 高亮）；「并排」时抽屉变成与看板滚动区同一 flex 行、看板卡片按变窄后的宽度重排；左边缘可拖动调宽（宽度、并排选择存 localStorage `bi_drill_panel_w` / `bi_drill_panel_split`）。手机为底部弹出的全屏面板。内容：路径 + 筛选胶囊、`DetailTable`（表头 / 首列固定、多列排序、搜索 + 按列筛选、底部合计；逻辑在 `utils/biTable.ts`）、问 AI（复用点击浮层，上下文为这一级查询 + 参数，不指定行）、复制 TSV / 导出 Excel（`POST /bi/export`，`server/src/bi-export.js`：前端传当前显示的行，需 `admin` 或 `export-excel` 角色且查询可见，行数上限 `BI_MAX_ROWS`）。
打开面板时经 `router.ts` 的 `openHistoryOverlay` 推入一条同地址历史，地址带 `?drill=`（`encodeDrillLink`：Agent + 卡片 + 筛选 + 路径的 base64url JSON，不含点中的行）：返回键 / 安卓返回键先关面板，刷新后 `DashboardPanel` 按地址恢复筛选与面板。PC 上面板的 ↗ 或 Ctrl / ⌘ + 点击打开 `/bi/drill?drill=…`（`views/BiDrillView.tsx`，只显示明细，可分享；权限仍由 `/agents/:agentKey/dashboard` 与 `/bi/query` 校验）。

柱状图 / 折线图不必点准图形：点在绘图区内任意位置按所在类目算（`BiChart` 的 zrender 兜底；「按系列拆分」的多系列图仍需点中图形）。点击时收起 ECharts 悬浮提示，避免盖住浮层。
- **问点别的…**：上下文以胶囊挂在输入框上方，用户补一句话再发（主模型）

**✨ AI 辅助**（仅管理员；都只改表单、不自动保存，人确认后保存）：

| 入口 | 做什么 |
|------|------|
| 「① 查询库」「② 图表」右上角 **AI 起草** | 说一句需求（如「本月各客户销售额前 10 名」）→ AI 读表结构写查询并试运行 → 推荐 1~3 张图表（如排名条形 + 占比饼图 + 明细表）。采用后先在查询编辑器确认保存，再并排预览推荐图表、勾选一次保存（也可单独编辑） |
| 查询编辑器 SQL 下方 **AI 修改** | 一句话改口径（「扣掉退货」「改成不含税」「加一个销售员参数」）→ 改 SQL、同步参数 / 列 / 口径并试运行；去掉的输出列会提醒（图表可能引用）；可撤销 |
| 查询编辑器「⑤ 输出列」**AI 补全语义** | 试运行拿到输出列与样例，补列的中文名 / 角色 / 格式、说明、口径、示例问法；**只填空着的**，已填写的不动；可撤销 |

**看板模板「物料库存与齐套」**：定义在 `server/src/bi-templates/stock-kit.js`（12 条查询 + 8 张图表 + 看板 `stock_kit`，筛选只有隐藏的 `itemCode`；成品总览（物料组 `FINISHED_GROUP` = 100，按近 12 个月出库月数和够用天数分等级）左侧列表 → 右侧单个成品明细，共用子件单独一个页签），由 `server/scripts/install-bi-stock-kit.js` 安装：`npm run install-bi-stock-kit` 只试运行，加 `-- --install` 才写入，任何一条查询报错就不写；`--item=` 设试运行用的物料，`--force` 更新同名定义（沿用现有查询角色、看板首页设置）。默认仅管理员可见并显示在管理员首页。子件表的成本价（`OITM.AvgPrice`）、成本金额和合计是受限列，只给管理员和「管理层」（或 `--cost-roles=`）看。口径见该文件头部注释。多层 BOM（`item_supply_multi` / `bom_multi_lines`）：SQL 末尾注释 `-- @compute kit-summary|kit-lines` 声明取数后计算，由 `bi-exec.js` 读全明细后交给 `bi-compute.js` → `kit-explode.js`（逐层抵扣现有半成品、合并共用料、求最大可产量；有单测）。

**看板模板「单品毛利走势」**：定义在 `server/src/bi-templates/item-margin.js`（12 条查询 + 17 张图表 + 看板 `item_margin`，页签「全部物料」/「单品明细」），由 `server/scripts/install-bi-item-margin.js` 安装：`npm run install-bi-item-margin` 只试运行（打印计价方法、负库存、各查询结果和对账），加 `-- --install` 才写入；`--item=` / `--month=` / `--months=` 设试运行条件，`--roles=` 设除管理员外的可见角色（不写 = 自动找名称为「管理层」的角色，没有则只有管理员可见），`--force` 更新同名定义。收入含交货未开票，成本取 SAP 过账的 `OINM.TransValue`，数量 / 收入 / 成本 / 毛利为扣掉退货的净额，单位售价和单位成本只算卖出的行（数量 > 0，`sold()`），净收入不大于 0 时没有毛利率，口径见文件头部注释。月底加权价（`item_cost_now`）用 `-- @compute cost-summary` → `cost-trace.js` 累加库存流水；库存审计（`item_stock_audit`，仿 SAP 库存审计报表：期初结存 → 逐笔过账 + 累计数量 / 金额 → 期末结存，看板筛选 `whs` 选仓库）用 `-- @compute stock-audit` → `stock-audit.js`（都有单测）。`margin_items` 含没有销售的物料（参数 `scope` = all / sold / unsold，`itemGroup` = 物料组）：期内有库存流水或期末有结存就列，收入、成本、毛利为空；期末结存、最近入库价和指标 `avg_cost`（各月月底加权价）来自 `stockCte()`，口径同 `cost-trace.js`。旧版的 `item_cost_lines` / `item_cost_sources` 已停用，升级后须重跑 `-- --install --force`：更新看板，并删掉没有别处引用的旧图表和旧查询。

**工作台菜单「单品毛利分析」**（独立页面，地址 `/item-margin`，`views/ItemMarginView.tsx` + `components/margin/` + `utils/itemMargin.ts`）：条件 → 汇总 → 全部物料两张图 → 单品对比（勾选最多 6 个）→ 物料 × 月份主表 → 双击开单品抽屉（逐月明细 / 单据行 / 库存审计）。收入、成本与看板模板「单品毛利走势」共用同一段 SQL（`bi-templates/item-margin.js` 的 `eventsCte`），库存审计共用 `stock-audit.js`（抽屉里可另选过账日期和仓库，一次最多 20000 笔），结存与加权价共用 `stockCte`；没有销售的物料也返回（条件 `scope`，`cells` 为空、`stock` 有数；按客户筛选时不列），取数在 `server/src/item-margin.js`：一次返回全部「物料 × 月份」（不受 `BI_MAX_ROWS` 限制，2~36 个月），毛利率、单价、合计由页面汇总。

- 菜单由 `server/sql/migrate-item-margin-menu.sql` 在启动时自动新增（`menu_kind = builtin`，默认角色 `admin`、`leader`），已有这条菜单就不动；名称、排序、可见角色在「菜单与角色」里改，不用时停用（删除后重启会再加回来）。
- 权限跟菜单走：`/item-margin/options | run | lines | audit | export` 每次都查菜单的启用状态和可见角色；导出另需 `export-excel` 角色。
- 新增其他内置功能页：在 `router.ts` 的 `BUILTIN_PAGES`（菜单 routeKey → 视图）登记。

表格列的三个通用设置（目前由模板或 JSON 模式配置）：`labelColumn` = 表头取第一行该列的值，值为空时不显示这一列（动态月份列）；`subColumn` = 本列下面用小字显示的另一列（如名称下的规格 `OITM.Spec`；搜索能搜到，明细面板复制 / 导出时单独一列；列表样式对应 `list.note`）；`encoding.record: { title }` = 单条信息样式（只显示第一行，title 列作标题，`columns` 排成「列名 值」）；`format: 'spark'` = 行内迷你走势（`SparkCell.tsx`，单元格值为逗号分隔的数字，空 = 没有数）。`selectFilter.tab` = 点行后切到该页签。格式 `price` = 单价，最多 4 位小数，不参与合计。

**📌 对话结果收藏到看板**（仅管理员）：Agent 页结果卡片、AI 助手回答下方，凡本轮用 `run_sql` 临时查出的数，都显示「收藏到看板」。点击后**新标签页**打开「BI 看板管理」（对话页不动），弹窗展示原问题与 SQL →「AI 整理成查询」：保持口径，把写死的月份 / 日期 / 编码改成参数（如 GETDATE 推算的上月 → `@period`，`TOP 5` → `TOP (@top)` 默认 5），补名称、口径、列语义、示例问法（第一条用原问法），推荐 1~3 张图表 → 试运行与自我修正同 AI 起草 → 之后同样是确认查询 → 确认图表。SQL 经 `localStorage`（`bi_pending_pin`，10 分钟内有效，读到即清除）传给新标签页。接口 `POST /admin/bi/ai/draft-from-sql`（`{ sql, question }`）。

**🔔 一句话设预警**（管理后台 →「预警与待办」→ 一句话设预警）：说「本月有客户销售额比上月下降超过 30%，每天 9 点提醒」→ AI 从查询库选命名查询（看语义层目录）、写判断条件 / 检查频率 / 去重列 / 冷却 / 卡片模板 → 服务端校验（参数、列、cron，错误交回 AI ≤3 轮）并**按当前数据试算**（现在会命中哪些行）→「采用」填进规则表单，人补推送对象（用户 / 角色 / 群 Webhook）后保存。规则存在 `alert_rules.bi_check_json`（与 `sql_template` 二选一，表单「数据来源」切换，可手改 JSON 并「按当前数据试算」），运行时由 `alert-engine` 执行命名查询并按条件确定性判断，不调 AI；去重、冷却、推送、日志沿用原有警报。

```json
{ "queryKey": "ar_invoice_sales_by_customer_top", "params": { "period": "$thisMonth", "top": 10 },
  "conditions": [{ "column": "Amount", "op": "<=", "value": -30, "change": "pct" }], "match": "all",
  "compare": { "param": "period", "shift": -1 } }
```

- 参数动态值（中国本地日期，`server/src/bi-tokens.js`）：`$today` `$yesterday` `$thisMonth` `$lastMonth` `$monthStart` `$yearStart` `$thisYear` `$lastYear`
- 条件：`op` 为 `>` `>=` `<` `<=` `=` `!=`；加 `change: "pct" | "abs"` 表示较上期的变化率（%）/ 变化额；多个条件 `match: all | any`
- 较上期两种方式：`{ param, shift: -1 }` 把期间参数往前推一期再查一次，按维度 / 属性列对齐（月份参数 `shift: -12` = 同比）；`{ mode: "prevRow" }` 用于趋势结果（每行一个期间），按时间列排序后与上一行比
- 命中行补充 `{列_prev}` `{列_change}` `{列_change_pct}`，卡片模板可直接用；AI 没给去重列时自动取维度 / 属性列或时间列
- **事件触发**：事件规则的「数据来源」也可选「命名查询 + 条件」，参数写 `$event.字段`（如 `{ "docEntry": "$event.DocEntry" }`），事件发生时用事件数据代入查询、按条件判断，只对命中行去重和推送；命中行合并事件字段（查询列优先），卡片里两边字段都能用。已接入的事件清单在 `alert-bi.js` 的 `KNOWN_EVENTS`（目前 `pro-sign-save` 合并报工保存，字段 DocEntry / SignType / StepCode / StepName / UserCode / LineCount），业务代码新接 `emitAlertEvent` 时同步登记；表单里事件名有下拉提示，试算可填示例事件数据（`preview` 接口的 `test_event`）。定时规则不能用 `$event`
- 查询目录里比例列标为「比例,1=100%」，阈值写小数（5% → 0.05）
- 实现 `server/src/alert-bi.js`；接口 `POST /admin/alert-rules/ai/draft`（`{ instruction }`，只返回草稿）、`POST /admin/alert-rules/preview`（`{ bi_check }`，试算不推送）；规则增改接口多一个 `bi_check` 字段

起草流程：选表（SAP B1 常识 + 本库自定义业务表，≤6 张）→ 读真实列与类型（`INFORMATION_SCHEMA`）及自定义字段说明（`CUFD`）→ 生成 → 只读校验 + 示例参数试运行 → SQL 报错或图表列对不上时把错误交回 AI 修正，最多 3 轮。用户 / 权限表（`OUSR`、`@TB_OUSR` 等）与本系统配置表（`bi_*`、`agents`、`ai_*` 等）不给 AI 看，SQL 引用即拒绝。模型沿用 `AI_PROVIDER` / `AI_DEFAULT_MODEL`。实现 `server/src/bi-draft.js`，接口 `POST /admin/bi/ai/draft`、`/admin/bi/ai/draft-from-sql`、`/admin/bi/ai/revise-query`、`/admin/bi/ai/enrich-query`。

**图表配置示例**（`POST /admin/bi/charts`）与看板引用：

```json
{
  "chartKey": "ar_by_customer", "label": "应收 · 按客户", "type": "bar",
  "queryKey": "fin_ar_by_customer", "params": { "top": 10 },
  "encoding": { "dimension": "CardName", "value": "Balance", "scale": 10000, "unit": "万", "horizontal": true },
  "drill": [{ "queryKey": "fin_ar_docs", "label": "单据", "bind": { "cardCode": "CardCode" }, "type": "table" }],
  "size": { "w": 8, "h": 2 }
}
```

```json
{ "dashboardKey": "finance", "label": "财务看板",
  "filters": [{ "name": "period", "label": "期间", "type": "month", "default": "$thisMonth" }],
  "cards": [{ "chartKey": "ar_by_customer" }, { "chartKey": "ar_kpi", "title": "本部应收", "params": { "company": "A" }, "layout": { "w": 3, "h": 1 } }] }
```

上例 `period` 没写在图表和卡片里，由看板同名筛选自动提供（下钻查询的 `period` 同理）。

柱 / 线上的数值标签：`encoding.labels` = `show` / `hide`，不写为自动（单系列柱形图 ≤12 根、横向条形 ≤20 根时标；多系列不标；单条折线只标最后一个点），规则在 `utils/biOption.ts` 的 `labelPlan()`。

堆叠柱形图：`encoding.stack` = `normal`（数值堆叠）/ `percent`（百分比堆叠，每根柱子 = 100%，坐标轴 0~100%，tooltip 显示占比 + 原值），不写为并排。仅柱状图，须有 ≥2 个左轴数值列或 `series` 列（`rightAxis` 的折线不参与堆叠，可同用）；前后端同一校验：`bi-charts.js` 的 `stackProblem`、`utils/biAdmin.ts` 同名函数。堆叠时数值标签标在柱内。

瀑布图（`type: 'waterfall'`）：`dimension` 项目列 + 一个 `value` 数值列，查询按顺序每行一项，第一行为起点，之后增为正、减为负；`subtotals`（维度值列表，画成从 0 到当前累计的小计柱，该行数值不用）、`total`（末尾自动追加合计柱的名称）、`trend`（`up-bad` 时增红减绿，默认增绿减红；起点 / 小计 / 合计用 `info` 色）、`fromZero`（`true` = 增减项也从 0 画到本项数值，负数在 0 的另一侧，不接着累计、不画连接虚线、标签不加 + 号；小计 / 合计仍取累计）。前端 `utils/biOption.ts` 的 `waterfallSteps` / `buildWaterfallModel`（ECharts 自定义系列：增 / 减 / 合计各一个系列按类目对齐 + 连接虚线），系列颜色写 `colorToken`，由 `chartTheme.ts` 按主题换色；最低处有标在下方的数值时 Y 轴往下留空（`waterfallAxisMin`）。图表编辑器预览时若最后一行数值等于前面累计（如现金流期末行）却没设小计，`waterfallClosingRow` 判出后提示一键加入 `subtotals`（预览行经 `DashboardView` 的 `onCardRows` 回传）。`horizontal: true` 为横向（项目在 Y 轴、第一项在上，减少项数值标在左边）；横向时可设 `series`（分栏列，如年份）：每个值一栏左右并排（`waterfallPanels`，最多 `MAX_WATERFALL_PANELS` = 6 栏），共用一根隐藏的数值轴、第 p 栏平移 p 个栏宽，比例尺相同，栏顶标分栏名、每栏一条 0 线；dataIndex = 栏 × 项目数 + 项目序号，空白处点击经 `ChartModel.pickIndex` 换算。前后端同一校验（竖向不能设分栏列）：`bi-charts.js` 的 `waterfallProblem`、`utils/biAdmin.ts` 同名函数；默认宽度 8（2/3）。

桑基图（`type: 'sankey'`）：查询每行一条流向，`dimension` 来源列 + `target` 去向列 + 一个 `value` 数值列（取绝对值）；`labels: 'hide'` 只标节点名；`flowAlign` 不写 = 居中展开（`sankeyCenterLayout`：每列居中后左右来回 32 轮拉向相连连线的落点、同列保持顺序不重叠，结果按占高度比例写进节点 `localY`；`nodeGap: 0` 并在最左列补一个画布外的占位节点，使 ECharts 的比例 = 1 / k），`'top'` = 顶部对齐（原排布）。`utils/biOption.ts` 的 `sankeyGraph`（节点按第一次出现的顺序；分列 = 最长路径，只有流出的起点挪到去向左边一列，写进节点 `depth`；DFS 查循环）→ `buildSankeyModel`（ECharts sankey，`nodeAlign: 'left'` + `layoutIterations: 0` 不重排；最左一列标签在左、按标签宽度留边；`labelLayout.hideOverlap`；有循环时 `ChartModel.problem` 有值，卡片显示说明不渲染）。点击：`BiChartClick.dataType` 区分节点 / 连线，连线 → 该行，节点 → 来源 = 去向 = 节点名、数值 = 节点流量的合成行（`rowAt` 第三个参数）。编辑器预览用 `sankeyProblems` 提示中间节点流入 ≠ 流出与循环。前后端同一校验（须有去向列、不能与来源同列、只一个数值列、去向列只用于桑基图）：`bi-charts.js` 的 `sankeyProblem`、`utils/biAdmin.ts` 同名函数；默认尺寸 12 × 3。

图表合计：`encoding.sumMode` = `legend`（图例上每个系列名后带合计，单系列也显示图例）/ `header`（标题下方「合计 …」；饼图画在环中间）/ `row`（表格底部合计行），不写为不显示；各类型可选值见 `utils/bi.ts` 的 `sumModesFor`（bar/line：legend、header；pie：header；table：row；KPI / 瀑布图 / 桑基图不支持）。`sumColumns` 指定合计列（须是数值列，表格须在显示列中），不写 = 左轴非百分比数值列（`defaultSumColumns`；表格为可合计的度量列 `summableColumns`）；`series` 长表时按系列分组合计第一个数值列。按 topN 截断前的全部行合计（`chartTotals`）。前后端同一校验：`bi-charts.js` 的 `sumProblem`、`utils/biAdmin.ts` 同名函数。

表格搜索与点行联动：`encoding.searchable`（卡片内搜索框）、`encoding.selectFilter` = `{ filter, column }`（点行把该列的值写进看板筛选，其它卡片联动；`DashboardView` 的 `selectionOf`，看板没有该筛选时不生效，生效时代替点击浮层 / 下钻）。筛选定义 `hidden: true` 不在筛选条显示，只由点行联动改值。列表样式：`encoding.list` = `{ title, subtitle?, metrics?, level?, tones?, groups? }`（`BiListView.tsx`，列表够宽时一条一行，窄了改多行；等级颜色 + 分类 + 按 `tones` 自动列出的单个等级筛选 + 每列表头筛选 `ColumnFilter.tsx`），与 `selectFilter` 同用时 `DashboardView` 自动左右分栏（明细区的 KPI 合成一张卡、一行一个数，`BiCardView` 的 `asRow`），看板宽度不足 760px 或手机改为「列表 → 明细」两页；目前只能由模板配置，图表表单里可改回普通表格。看板卡片 `tab` = 页签名，两个以上时顶部显示切换。

表格数据条：`encoding.barColumns`（单元格内画与数值成比例的横条，数字跟在条末端，负数用 danger 色）+ `barShared`（true = 各列同一比例，否则每列按本列最大绝对值，`utils/bi.ts` 的 `dataBarScale`）+ `barStyle: 'cell'`（画成单元格背景，各列不同色、数字靠右、不占额外宽度，明细面板也显示；不写 = 条在左、数字在条末端）。`negativeRed` = 负数标红（表格含合计行，数字卡也可用）。`splitTotals`（明细面板）= 合计上方按某列正负分开小计，`{ column, positive, negative, zero?, ratios?: [{ column, top, bottom }] }`，ratios 的列按分子合计 ÷ 分母合计算，全是正数时不显示。`sumMissing`（表格合计行）= 合计列有空值时在「合计」后写「N 行 + 这段文字」。后四个目前由模板或 JSON 模式配置。

`encoding` 还支持 `values`（多系列）、`series`（长表透视）、`compare`（KPI 对比列，显示环比）、`columns`（表格列：`{ column, label?, format?, unit?, scale? }`，单位显示在表头）、`format`（`number` / `money` / `price` / `percent` / `integer`）。筛选类型 `month`（月份）/ `year`（年份，近 10 年下拉，值如 `2026`）/ `date` / `select`（可 `multiple`，选项 `options` 或 `optionsQuery`）/ `string`；默认值可用 `$today` `$yesterday` `$thisMonth` `$lastMonth` `$monthStart` `$yearStart` `$thisYear` `$lastYear`（前端 `resolveDefaultToken` 与服务端 `bi-tokens.js` 同一清单）。查询参数名为 `year` 时「一键建成筛选」生成年份筛选，默认今年。

**安全与缓存**：

- 查询只允许单条 `SELECT` / `WITH`，拒绝写操作、多语句、`SELECT INTO`、`EXEC`、`OPENQUERY` 等与链接服务器四段名；参数一律 `.input()` 绑定，未声明的入参忽略
- 看板经 Agent 门禁（`canUseAgent`）进入；每张卡片、每级下钻再按查询的角色过滤，无权的卡片不下发；接口不下发 SQL
- 列级权限：`columns_json` 的列可带 `roles`（不写 = 不限制，空数组 = 仅管理员）。没有权限时，`bi-exec.js` 在写缓存前去掉该列，`filterDashboardForRoles`（`restrictEncoding`）与 AI 查询目录同步去掉；预警规则（`alert-bi.js`）由管理员配置，不做列过滤
- 结果缓存 key = 查询 + 参数 + **角色集合**（例如有无 `cost-viewer` 的用户不共享结果）；同 key 并发合并为一次；过期后先返回旧数据并后台刷新；修改查询定义立即失效
- 普通用户看不到 SQL 报错详情（管理员可见）

| 变量 | 服务 | 默认 | 说明 |
|------|------|------|------|
| `BI_MAX_ROWS` | server | `2000` | 命名查询单次最多读取行数 |
| `BI_QUERY_TIMEOUT_MS` | server | `30000` | 命名查询超时 |
| `BI_CACHE_MAX_ENTRIES` | server | `500` | 结果缓存条目上限 |
| `BI_CACHE_STALE_SECS` | server | `3600` | 过期后仍可先返回旧数据的时长 |
| `BI_QUERY_DEF_CACHE_TTL_MS` | server | `30000` | 查询定义的进程内缓存 |
| `AI_FAST_MODEL` | ai-agent | 空（= 主模型） | 「AI 解读」用的快模型，同一 provider，如主模型 `deepseek-reasoner`、快模型 `deepseek-chat` |
| `AI_FAST_MAX_TOKENS` | ai-agent | `1024` | 快模型单次最大输出 |

快模型与主模型共用同一会话线程，先点「AI 解读」再追问时，主模型能看到前面的解读。执行过程里每次模型调用显示实际使用的模型名。

**前端单元测试**：`cd frontend && npm test`（vitest，覆盖图表 option 生成、下钻栈、点击上下文等纯逻辑）。

**写入目标**：AI 写入数据须经白名单控制（`agent_write_targets` 表），支持两种类型：
- `table`：参数化 INSERT（前台配置字段白名单）
- `action`：调用代码注册的 API 动作

**API 动作（模块化）**：

```
server/src/
├── agent-actions.js       ← 自动扫描加载器（不需改动）
└── actions/               ← 每个动作一个文件，新增只需加文件重启
    └── returnpro-pick.js  ← 返工单领料（调 B1 Service Layer）
```

新增动作文件格式：

```javascript
// server/src/actions/my-action.js
module.exports = {
  name: 'my-action',
  label: '动作显示名',
  payloadHint: '{ "field": "说明" }',
  async run({ user, payload, log }) {
    // 业务逻辑：调外部API、写库等
    // 成功 return 结果对象，失败 throw Error
  },
}
```

**AI 对话交互功能**：复制消息、引用回复、重新生成、消息反馈（有用/没用）、清空对话、代码块复制。

**AI Agent 角色权限约束**（定义在 `ai-agent/app/agent_rules.md`，注入 system prompt 全局生效）：

| 内置角色 | 约束说明 |
|----------|----------|
| `cost-viewer` | 仅拥有该角色的用户可在 AI 对话中查看成本、进价、采购价等敏感价格信息；无此角色时 Agent 必须隐去成本字段并提示无权限 |
| `attachment-generator` | 仅拥有该角色的用户可通过 AI 对话生成 Word/Excel/PDF 等文件附件；无此角色时 Agent 拒绝调用 `generate_document` |

**降级**：ai-agent 不可达时自动降级为本地知识问答（仅操作说明，不执行 SQL、不编造数据）。

## 消息：通知与待办

主动推送（警报、待办汇总 / 新待办 / 转交、定时报告、看板每日要点）统一走 `server/src/notify.js` 的 `notify()`：**先写收件箱，再发 IM**。没绑定 IM 的人也能在系统「消息 → 通知」看到。

```
警报规则（cron / 事件，alert-engine） ─┐
待办汇总 / 新待办 / 转交（tasks.js）   ─┤
定时报告 / 看板每日要点（scheduled-reports） ─┴→ notify() ─┬→ notifications + notification_recipients（「消息 → 通知」）
                                                             └→ 钉钉个人消息 / 企微 / 飞书（结果记 im_status_json）
警报的群 Webhook 不是「人」，不进收件箱，由 alert-engine 另发
```

- **数据表**（`server/sql/migrate-notifications.sql`，启动自动执行）：`notifications`（来源 `alert` / `report` / `task` + 来源 id/名称、标题、Markdown 正文、按钮）一次推送一行；`notification_recipients`（`notification_id` + `user_code` 主键、`read_at`、`im_status_json` 如 `{"dingtalk":"sent"}`，取值 `sent` / `failed` / `unbound`）每个接收人一行。
- **接收人**：`resolveRecipientCodes()`——指定用户优先，否则按 `user_roles` 展开角色（警报与定时报告同一规则）。
- **IM 账号**：钉钉先查 `bot_user_bindings`（platform=`dingtalk`），再回退 `OUSR.U_DDUserId`；企微 / 飞书查 `bot_user_bindings`。钉钉用机器人单聊 `oToMessages/batchSend`（每批 20 人，失败只标那一批）。警报只发钉钉；定时报告按 `channels_json`。
- **钉钉按钮**：调用方给了按钮（警报的 `card_btn_title` / `card_btn_url`）就用它；否则配置了 `PUBLIC_BASE_URL` 时显示「在系统中查看」→ `{PUBLIC_BASE_URL}/messages/{id}`。
- **日志口径**：警报日志 `target_count` = 进收件箱人数、`sent_count` = 其中钉钉成功人数、`webhook_count` = 群数；有人收到（收件箱或群）即 `sent`。定时报告日志 `target_count` = 进收件箱人数、`sent_count` = IM 成功人数，IM 失败原因写 `error_message`。
- **前端**：`views/MessagesView.tsx`（页签：通知 `components/messages/InboxList.tsx` / 待办 `components/messages/TaskList.tsx`，页签记在 store `messagesTab`）、`views/MessageDetailView.tsx`（`/messages/:id`，store `openMessage`）。时间按墙钟字符串显示（`utils/messages.ts` 的 `fmtWallClock`）。入口红点 = 通知未读 + 我的待处理待办。

| 接口 | 说明 |
|------|------|
| `GET /messages/summary` | 红点：`totalUnread`（合计）、`inboxUnread`（通知未读）、`todoOpen`（我的待处理待办） |
| `GET /messages/inbox?limit=&before=&unread=1` | 我的通知（按 id 倒序，`before` 为上一页最后一条 id） |
| `GET /messages/inbox/:id` | 通知全文；只有接收人能看（否则 404），打开即已读 |
| `POST /messages/inbox/read` | 标为已读：`{ ids: [1,2] }` 或 `{ all: true }` |

### 待办（规则生成 → 每人每日推送 → 跟进）

取代原「消息提醒」（`message_alert_rules` 与其管理页已删除，旧表留在库里不再使用）。规则仍在 `alert_rules`（管理后台「预警与待办」），多一个输出方式：`output_mode = 'notify'` 推通知（原警报），`'task'` 每行生成一条待办。以后人工派发、AI 建议 + 主管拍板也进同一张 `tasks` 表（`source_type` 已预留 `manual` / `ai`）。

```
规则 SQL / 命名查询 + 条件 ──→ syncRuleTasks（规则 + 单据键去重）──→ tasks（open / snoozed / done / closed）+ task_events
   定时：全量同步（查不到的关闭）     事件：只增改，并立刻通知新待办的负责人
每天 07:30 runTaskDigest：先同步全部定时待办规则 → 每人一条汇总 + 主管团队汇总（超期升级、未分配、周一附上周完成率）→ notify()
每天 15:00 复查：再同步一次，今天到期 / 超期还没处理的再提醒负责人
```

- **规则字段**（`server/sql/migrate-tasks.sql`）：`key_column` 单据键（必填）、`owner_column` 负责人列（必填，值须是 `OUSR.USER_CODE`，不区分大小写；识别不了 → 未分配，主管在「团队」里转交）、`due_column` 到期日列（可选）或 `due_days` 出现后 N 天内（默认 0 = 当天）、`escalate_days` 超期 N 天升级（空 = 不升级）。主管 = 规则的推送对象（用户优先，否则角色），收团队汇总、能看「团队」待办。标题 / 说明 / 单据链接沿用卡片模板字段（`{列名}` 占位）。定时待办规则 `cron_expr` 可空（只随每日汇总、复查同步）；冷却、群 Webhook 不适用
- **状态**：`open` 待处理 → `done` 已处理（**以数据为准**：第二天同步时还查得到就重新打开，查不到了就 `closed`）/ `snoozed` 延后到某天（到期恢复）/ `closed` 数据里查不到了（再出现会重新打开）。转交后 `owner_locked = 1`，不再随数据改负责人，并通知新负责人。每次变化写 `task_events`（系统动作 `user_code` 为空）
- **安全阀**：一次最多处理 2000 行（`MAX_TASK_ROWS`），超出时只增改不关闭；同一规则的同步排队执行（进程内）；规则停用 / 删除 / 改回推通知时未处理的待办一并关闭（`closeRuleTasks`）
- **权限**：负责人、规则主管、管理员可看可操作；后端 `loadTaskForUser` 校验
- **推送时间**：`TASK_DIGEST_CRON`（默认 `30 7 * * *`）、`TASK_RECHECK_CRON`（默认 `0 15 * * *`），设为 `off` 关闭；没有待办的人不推。链接需配置 `PUBLIC_BASE_URL`
- **统计**：区间内新增的待办按负责人 / 规则算完成率（已处理或已关闭）、超期率（完成晚于到期日，或至今未完成且已过期）；管理页「待办统计」页签
- **实现**：`server/src/tasks.js`（纯函数 `planSync` / `buildOwnerDigest` / `buildTeamDigest` 有单测 `test/tasks.test.js`）、`alert-engine.js` 的 `executeTaskRule`、`alert-scheduler.js`（汇总定时任务）、`routes/tasks.js`；前端 `components/messages/TaskList.tsx`、`utils/tasks.ts`、`views/AlertPushView.tsx`

| 接口 | 说明 |
|------|------|
| `GET /tasks?scope=mine\|team&status=open\|snoozed\|done` | 我的 / 团队待办（`done` = 最近 30 天已处理或已关闭），附 `counts`、`canTeam`、`today` |
| `GET /tasks/:id` | 详情（正文、数据行）+ 处理记录 |
| `POST /tasks/:id/done\|snooze\|transfer\|note\|reopen` | 处理；`snooze` 带 `{ until: 'YYYY-MM-DD' }`（最多 90 天），`transfer` 带 `{ to: 用户编码 }`，都可带 `note` |
| `GET /tasks/users?q=` | 转交时搜索用户（仅自己有待办或是主管的人可用） |
| `GET /admin/tasks/stats?days=7` | 完成率 / 超期率（按负责人、按规则） |
| `POST /admin/tasks/digest` | 立即同步并推送一次汇总（`{ kind: 'morning'\|'afternoon' }`） |
| `POST /admin/alert-rules/:id/test` | 待办规则：立即同步并返回「新增 / 更新 / 关闭 …」 |

## 定时 AI 报告推送

支持通过 cron 定时触发 AI Agent 生成报告，推送给指定用户：进「消息 → 通知」，并按渠道发 IM（见上文「消息：通知与待办」）。

### 架构

```
node-cron 定时触发 → 加载 scheduled_reports 配置
  → agentChatCore() 生成报告（复用完整 Agent 能力）
  → notify()：写收件箱 + 按 bot_user_bindings（钉钉回退 OUSR.U_DDUserId）发钉钉 / 企微 / 飞书
```

### 数据表

| 表 | 说明 |
|---|---|
| `scheduled_reports` | 推送任务配置（名称、cron、prompt、目标用户/角色、渠道） |
| `scheduled_report_logs` | 执行日志（状态、推送数、AI 响应） |

迁移脚本：`server/sql/migrate-scheduled-reports.sql`（服务启动自动执行）。

### 配置字段

| 字段 | 说明 |
|------|------|
| `name` | 任务名称，如「每日生产日报」 |
| `cron_expr` | cron 表达式，如 `0 8 * * *`（每天 8 点）。表单输入框（`components/CronField.tsx`，预警规则共用）实时显示中文解读 + 接下来 3 次执行时间（`utils/cron.ts`，按 node-cron 语义：步长按整除取值、日与周同时满足）；「AI 生成」用一句话出表达式（`POST /admin/cron/ai` → `cron-draft.js`，`cron.validate` 不通过交回 AI ≤3 轮，只返回草稿） |
| `skill_name` | 可选，关联的 AI Skill：执行时只注入这一个 Skill；收件人角色不够时临时带上该 Skill 的第一个角色；Skill 停用 / 不存在则记失败日志，未设角色时只有管理员收件人能生成 |
| `prompt_template` | 给 Agent 的指令，如「请统计今日生产完工情况并生成日报」；看板要点时为可选的「关注点」。非看板报告**逐个目标用户以本人身份生成**（当前用户编码 / 姓名 / 角色 = 收件人，Skill 里按当前用户过滤、`@_loginUser` 都按收件人代入），只推给本人；收件人多时 AI 调用次数相应增加 |
| `agent_key` | 可选：关联了 BI 看板的 Agent。设了即为「看板每日要点」（见下） |
| `target_roles_json` | 按角色推送，如 `["production","warehouse"]` |
| `target_users_json` | 按用户推送，如 `["U001","U002"]`（优先于角色） |
| `channels_json` | 推送渠道，如 `["dingtalk","wecom","feishu"]` |
| `enabled` | 启用/禁用 |

### 管理 API

| 接口 | 说明 |
|------|------|
| `GET /admin/scheduled-reports` | 列表 |
| `POST /admin/scheduled-reports` | 新增 |
| `PATCH /admin/scheduled-reports/:id` | 修改 |
| `DELETE /admin/scheduled-reports/:id` | 删除 |
| `POST /admin/scheduled-reports/:id/trigger` | 手动触发一次 |
| `GET /admin/scheduled-reports/:id/logs` | 查看执行日志 |

### 环境变量

| 变量 | 说明 |
|------|------|
| `PUBLIC_BASE_URL` | 系统对外访问地址（如 `https://report.example.com`）。看板要点消息末尾附 `{PUBLIC_BASE_URL}/agents/{agentKey}` 链接；未配置时改为提示「在系统 Agent → xx 查看看板」。钉钉消息的「在系统中查看」按钮也靠它，未配置则不带按钮 |

### 看板每日要点

「定时报告」新增任务选「看板每日要点」+ 关联看板的 Agent，可选填关注点。执行时（`scheduled-reports.js` → `bi-digest.js`）：

1. 推送对象逐个解析角色，按角色集合分组；无权使用该 Agent 的不推
2. 每组按角色过滤看板（无权的卡片不取、不写），筛选取默认值（`$thisMonth` 等按中国日期解析），卡片经 `runNamedQuery` 取数（与看板同一缓存，key 含角色）
3. 各卡片数据整理成紧凑表格（只取图表用到的列，KPI 1 行、其它 ≤15 行，带列中文名 / 单位 / 口径）交给 AI（`AI_PROVIDER` 主模型）写 3~5 条带数字的要点；AI 不再查数，数据里没有的数字不许写
4. 推送「标题 + 要点 + 看板链接」（每组一条通知）；看板上一张卡片都看不到的组不推，日志里注明

表单里可「预览要点（不推送）」，按管理员或某个角色视角生成；接口 `POST /admin/scheduled-reports/digest-preview`（`{ agent_key, name?, prompt_template?, role? }`）。

### 使用示例

```json
{
  "name": "每日生产日报",
  "cron_expr": "0 8 * * 1-5",
  "prompt_template": "请统计昨天的生产完工数量、良品率，按工序汇总，生成简洁的日报",
  "target_roles_json": ["production"],
  "channels_json": ["dingtalk"],
  "enabled": true
}
```

## 菜单与角色权限

系统采用 **方案 A：扩展角色体系**——按岗位角色批量授权，同一角色多人共享菜单权限；不修改 SAP `OUSR` 表。

### 数据表

| 表 | 说明 |
|---|---|
| `app_roles` | 角色目录（`role_key`、`label`、是否内置） |
| `user_roles` | 用户 → 角色（`user_code` + `role_key`） |
| `nav_menu_items.roles_json` | 菜单可见角色 JSON 数组，如 `["operator","production"]` |

迁移脚本：`server/sql/migrate-user-roles.sql`（服务启动时 `ensure-nav-menu-schema` 自动执行，或 `npm run init-db`）。

**预置角色**：`admin`（管理员）、`operator`（操作员）、`production`（生产）、`warehouse`（仓库）、`quality`（质检）、`finance`（财务）、`cost-viewer`（查看成本）、`attachment-generator`（生成附件）。其中 `admin`、`operator`、`cost-viewer`、`attachment-generator` 为内置角色（不可删除）。可在后台继续添加自定义角色（小写英文标识，如 `packing`）。

### 权限规则

| 情况 | 用户拥有的角色 |
|------|----------------|
| `USER_CODE` 在 `ADMIN_USER_CODES` | 含 `admin`（可见全部菜单） |
| `user_roles` 表有记录 | 仅表中分配的角色（再并上 admin，若适用） |
| `user_roles` 无记录 | 默认 `operator` |

**菜单可见性**：用户任一角色出现在该菜单的 `roles_json` 中即可见；`admin`  bypass 全部菜单。后端在 `/menus`、`/reports/*`、`/ai/analyze`、报工等接口统一校验，不仅靠前端隐藏。

**管理员**：`admin` 由环境变量 `ADMIN_USER_CODES` 控制，**不在**「用户角色」界面分配。

### 管理界面

管理员进入 **菜单设置**（`menu-settings`），页签：

| 页签 | 作用 |
|------|------|
| **菜单项** | 编辑菜单；「可见角色」勾选哪些岗位能看该菜单 |
| **角色定义** | 增删自定义岗位角色（内置 admin/operator/cost-viewer/attachment-generator 不可删） |
| **用户角色** | 搜索 OUSR 用户 → 勾选岗位角色 → 保存 |

### 管理 API

| 接口 | 说明 |
|------|------|
| `GET /admin/roles` | 角色列表 |
| `POST /admin/roles` | 新增角色 `{ roleKey, label }` |
| `PATCH /admin/roles/:roleKey` | 修改名称/排序 |
| `DELETE /admin/roles/:roleKey` | 删除（非内置且未被用户引用） |
| `GET /admin/user-roles?page=&pageSize=&q=` | 从 OUSR 分页列出全部用户及有效角色、已分配角色 |
| `GET /admin/user-roles/:userCode` | 某用户角色 |
| `PUT /admin/user-roles/:userCode` | 设置 `{ roles: ["production", ...] }`（不可含 admin） |
| `GET /admin/users/search?q=` | 搜索 OUSR 用户 |

### 配置示例

1. **角色定义**：添加 `production` / 生产（若使用预置可跳过）
2. **用户角色**：用户 `U001` 勾选 `production`
3. **菜单项**：「生产报工」菜单的可见角色勾选 `production`（及需要的 `operator` 等）
4. `U001` **重新登录** 后仅能看到匹配角色的菜单

清空某用户的角色分配并保存 → 该用户恢复为默认 `operator`。

### 实现要点

- 共享模块：`server/src/roles.js`（`resolveUserRoles`、`canAccessMenu`、`parseMenuRolesJson`）
- 登录与 `GET /auth/me`：JWT / 响应含 `roles: string[]`，兼容旧字段 `role`（`admin` | `operator`）；`GET /auth/me` 另含 `roleLabels`（角色编码 → 中文名，个人设置页显示用）
- 界面上的角色一律显示中文名（`app_roles.label`）：管理页经 `hooks/useAppRoles.ts` 的 `useRoleLabels()` 取；推送目标角色改为多选（仍存编码）
- 改用户角色后需重新登录（或等 JWT 过期）；刷新页面时 `/auth/me` 会重新读库更新设置页展示

## 合并报工

### 两种报工流程

**1. 批次报工**（`X_report_batch` + `work_reports`）
- 列表选择 → 创建批次 → 接单 → 计时（暂停/继续） → 提交

**2. 合并报工**（`X_ONLINE_SIGN` + `X_ONLINE_SIGN1`）
- 列表勾选 → 预检 → 接单页 → 确认保存

### Status 筛选与吸底按钮

生产报工列表顶部为 **四段切换**（替代 Status 下拉）：点选即 **自动查询**，其它筛选项变更后仍点「查询」。

筛参字段名须为 **`Status`**（大小写不敏感，JSON 里常见 `"name": "Status"`）。`filter_schema` 静态 options 示例：

```json
{
  "name": "Status",
  "label": "状态",
  "type": "string",
  "required": false,
  "options": [
    { "name": "待接单", "code": "0" },
    { "name": "待完工", "code": "1" },
    { "name": "已完工", "code": "2" },
    { "name": "恢复报工", "code": "8" }
  ]
}
```

`options` 与 `optionsSql` **二选一**（不可同时配置）。若用 `optionsSql`，下拉数据仍须能映射到 code `0` / `1` / `2` / `8`（或显示名含「待接单」「待完工」「已完工」「恢复」等，前端会按名称兜底匹配）。

### SignType 判断（固定 code 映射）

| Status code | 分段 / 列表吸底 | 合并页操作 |
|---|---|---|
| `0` | 接单 | 确认接单 |
| `1` | 完工 | 完工 + **暂停报工** |
| `2` | 只能查看：不显示勾选框和吸底按钮，点行 / 卡片进订单详情 | — |
| `8` | 恢复报工 | 仅「恢复报工」（暂停后继续，勿用待完工重复暂停） |
| 未选 / 其它 | 合并报工 | 常规合并保存 |

实现见 `frontend/src/views/DynamicReportView.tsx`（`ProSignStatusSegment`、`resolveProSignMergeButtonLabel`）。

### 生产报工列表与订单详情

**查询列表**（菜单 `route_key` 一般为 `pro-sign`）：

1. 底部「菜单」→ 点击生产报工类菜单 → `openProSign()` 进入 `DynamicReportView`（`proSignMode=true`）
2. 顶部 **Status 四段**（待接单 / 待完工 / 已完工 / 恢复报工）点选即自动查询；其它筛选项改完后点「查询」
3. 勾选多行（**须为同一工序 `StepCode`**）→ 吸底按钮（接单 / 完工 / 恢复报工 / 合并报工）→ 预检 → `ProSignReceiveView` 合并页
4. 合并页填写数量、操作员 → 确认保存（**每条明细数量须大于 0**）

### 合并报工前端校验

| 环节 | 规则 | 提示 |
|------|------|------|
| 列表勾选 / 全选 | 不能同时勾选多个不同 `StepCode` 工序 | `不能同时勾选多个不同工序进行报工，请只选择同一工序的明细` |
| 吸底按钮预检 | 同上（兜底） | 同上 |
| 合并页保存 / 暂停报工 | 任一明细数量 ≤ 0 不可提交 | `存在数量为 0 的明细，不能提交，请修改数量后再保存` |

实现：`DynamicReportView.tsx`（勾选与 `handleMerge`）、`ProSignReceiveView.tsx`（保存前 `validateQuantitiesForSubmit`）。

**订单只读详情**（点击列表某一行）：

- 前端：`ProSignOrderDetailView`（`currentView = pro-sign-order-detail`）
- 接口：`POST /pro-sign/order-detail`
- **存储过程与入参均来自菜单配置**（`nav_menu_items`），**不需要**环境变量 `PRO_SIGN_ORDER_DETAIL_SP`

在 **菜单设置** 中为该生产报工菜单配置：

| 字段 | 数据库列 | 说明 |
|------|----------|------|
| 行详情 SQL | `detail_query_template` | 明细存储过程或 SQL，须以 `EXEC` / `EXECUTE` 开头；支持多 recordset |
| 行主键列名 | `detail_key_column` | 列表结果中用于取值的列（如 `orderNo`、`OrderNo`、`订单号`） |
| 详情 SQL 主键参数名 | `detail_key_param` | 传给明细 SQL 的参数名（如 `OrderNo`），须与模板中 `@参数名` 一致 |

**配置示例**（明细 SP 需要当前用户 + 订单号）：

```sql
EXEC dbo.Z_ONLINE_XXX_ORDER_DETAIL @_loginUser, @OrderNo
```

- `@_loginUser` / `@_loginDisplayName`：后端自动注入当前登录用户（与报表列表 SQL 相同约定）
- `@UserCode` / `@UserId` / `@UserName`（大小写不敏感）：同样注入为当前登录用户名
- 其它 `@参数`：由前端按 `detail_key_param` 传入（点击行时取 `detail_key_column` 对应列的值）

**请求体示例**：

```json
{
  "routeKey": "pro-sign",
  "params": { "OrderNo": "SO-2026-001" }
}
```

**响应**：`{ routeKey, label, tables: [{ index, columns, rows }] }`。前端按结果集分段（`utils/detailTables.ts`）：单行 → 字段网格；多行 → PC 表格 / 手机小卡片；`_` 开头的列不显示，`_title` 列作段标题（默认「订单信息」「明细」）；整列为空的列隐藏，日期 / 数字格式化，列名走 `column_labels_json`。

与普通报表「行详情」的区别：

| 能力 | 普通报表 | 生产报工订单详情 |
|------|----------|------------------|
| 入口 | 行详情开启 + 点击行 | 生产报工列表点击行 |
| 接口 | `POST /reports/detail` | `POST /pro-sign/order-detail` |
| 配置来源 | `detail_query_template` + 列表筛选参数 + `@detailKey` | 同上，主键值来自行内订单号列 |
| 展示 | 单表卡片 / 定制页 | 多 recordset 表格 |

## 报表手机卡片

菜单配置 `mobile_card_json`（后台「菜单设置 → 手机卡片」）后，**手机上**用卡片代替表格，PC 仍是表格；不配则照旧显示表格。手机上页内大标题隐藏（顶栏已有菜单名）。

每个位置写一组**候选列名**，按顺序取本次结果里第一个存在的列（不区分大小写），一个都没有就不显示该位置；所以同一张报表在不同筛选下返回不同的列也能正常显示（如生产报工各 Status 返回的列都不一样）：

| 键 | 位置 | 规则 |
|----|------|------|
| `title` | 标题 | 值为空或 `0` 时跳过，取下一个候选（如 Z1 工序没有单号，用「工序」当标题） |
| `titleNote` | 标题同一行的小字 | 如单号后面跟工序；与标题是同一列时不显示（Z1 用工序当标题时不重复） |
| `badge` | 右上角标签 | 颜色可用 `badgeTones`（值 → `neutral/info/warning/success/danger`），未配置按关键字推断 |
| `subtitle` / `subNote` | 副标题（最多两行）/ 其后小字 | |
| `metric` | 右侧大号数字 | 优先取有值的候选，全为空时取第一个存在的列并显示「—」 |
| `meta` | 一行小字 | 二维数组，每组取一个，用「·」连接 |
| `progress` | 进度条 | `{ done, total }`，total > 0 时显示 done ÷ total |
| `hidden` | 不显示 | 如合并报工内部用的 `StepCode`、`BaseO*` |
| `maxRest` | 下半部分默认显示几个字段 | 默认 4，其余折叠 |

没被上面用掉的列按返回顺序排在卡片下半部分（两列，空值不显示，数字去掉多余小数）。列名显示走 `column_labels_json`。合并报工模式下点卡片 = 勾选，卡片里「详情」进订单详情。

实现：`frontend/src/utils/reportCard.ts`（解析与取列，有单测）、`components/ReportCardList.tsx`；后端清洗 `server/src/routes/menus.js` 的 `serializeMobileCard`（两边结构须一致）。

## 报表图片列

列名以 `_img` / `_image` / `_pic` / `_photo` 结尾自动识别为图片列，渲染缩略图 + 灯箱。

- 静态目录：`IMAGES_DIR`（默认 `server/public/images/`）
- UNC 路径走代理接口 `GET /files/image`

## 扫码功能

`filter_schema` 中字段配置 `"scan": true` 显示扫码按钮。HTTPS 调摄像头，HTTP 回退相册。

## 分段筛选与手机折叠

`filter_schema` 字段可加：

- `"segment": true`：选项平铺成一排分段按钮，点选即查询（须有 `options` 或 `optionsSql`）。
- `"pin": true`：手机上固定显示，不折叠（`scan` 扫码字段默认就固定）。
- `"allLabel": "生产工序"`：「全部」项（值为空）的显示名，下拉和分段按钮都用；`noAllOption` / `required` 时不显示该项。

手机上只要有固定的分段（`segment` 字段，或生产报工的 Status 四段），其余条件（扫码 / `pin` 字段除外）就折叠到「筛选」按钮里；收起时已填的条件显示为可清除的标签（清除后重新查询）。此时手机为紧凑布局：分段不显示标题、按钮 32px，扫码 / `pin` 条件用占位文字代替标签并和「筛选」按钮同一行；生产报工（各项都自动查询）去掉主「查询」按钮（展开的筛选区里另有一个），「AI 分析」挪到结果条「共 N 条」右侧。PC 照旧全部展开。生产报工工序示例：

```json
{ "name": "SetupCode", "label": "工序", "type": "string", "maxLength": 50, "segment": true, "allLabel": "生产工序",
  "options": [{ "name": "返工单", "code": "Z0" }, { "name": "无订单工序", "code": "Z1" }] }
```

## 语音控制

移动端浏览器提供浮动语音按钮（可拖动、贴边半隐藏）。按住说话 → 百度 ASR 转文字 → 匹配指令 → 模拟点击页面元素执行操作。

**源码位置**（两处需保持内容一致）：

| 文件 | 说明 |
|------|------|
| `frontend/public/js/voice.js` | 主文件，Vite 构建时复制到 `frontend/dist/js/` |
| `server/public/js/voice.js` | 服务端兜底：`GET /js/voice.js`（`server/src/index.js`） |

更完整的接入与排障见 [`docs/voice-recognition-guide.md`](docs/voice-recognition-guide.md)。

### 执行流程

```
按住语音钮 → 录音(WAV) → POST /speech/recognize（百度 ASR）
    → normalizeVoiceText（去标点、去「打开/进入」前缀、误听纠正）
    → match() 在指令表选得分最高的一条
    → handler() 模拟 click（底部 Tab / 菜单按钮）
```

`voice.js` **不直接调业务 API**，只通过 DOM 钩子触发与手动点击相同的行为。

### 指令从哪里来（如何维护）

| 类型 | 维护方式 | 说明 |
|------|----------|------|
| **业务菜单** | 后台 **菜单设置** 里的 **显示名称（label）** | 无需改代码。进入菜单页后，脚本从 `[data-menu-label]` 自动生成指令，可说「菜单名」「打开XXX」「进入XXX」 |
| **语音动作模板（带参数）** | 后台 **菜单设置 → 语音动作模板**（`voice_actions_json`） | 让语音可以「打开 129 号订单」这类**带参数**操作：跳转 + 预填筛选 + 自动查询。占位符 `{n}` 数字 / `{t}` 文本 / `{d}` 日期；详见 [`docs/voice-recognition-guide.md` §9](docs/voice-recognition-guide.md) |
| **底部 Tab / 退出登录等** | 编辑 `voice.js` 中 `addCmd(...)` | 约 334 行起，在关键词数组里增加说法 |
| **ASR 听错字** | 编辑 `ASR_TEXT_REPLACEMENTS` | 如 `['盛产','生产']`，在规范化阶段替换 |
| **固定菜单的误听别名** | `addCmd` + `openCatalogMenu('', '准确菜单名')` | 菜单 label 正确但识别总错时使用 |

**动态菜单同步**：`refreshDynamicCatalogCommands()` 读取 `CatalogView` 上的 `data-voice-catalog-grid`、`data-route-key`、`data-menu-label`（见 `frontend/src/views/CatalogView.tsx`）。底部 Tab 使用 `data-nav-tab`、`data-voice-nav-label`（见 `BottomNav.tsx`）。

**新增固定指令示例**：

```javascript
addCmd(['打开消息', '未读消息'], function () {
  goToNavTab('消息');
}, { label: '消息' });
```

修改 `voice.js` 后：开发环境刷新即可；生产需 `npm run build` 或重建 Docker 镜像，并同步 `server/public/js/voice.js`。

### 匹配规则（精准度）

- 每条指令只取**得分最高的一个关键词**（避免多关键词累加误触）
- 短词（≤2 字）仅整句或极短句命中；长句若只命中短词则拒绝
- 完整等于菜单名得分最高；支持少量模糊匹配（编辑距离）
- 识别结果写入 `voice_logs` 表，便于对照实际说了什么

### 浮动按钮交互

- 需自行拖到贴近屏幕边缘（约 14px 内）松手才会吸附；拖动过程中可滑出屏幕外
- 贴边后露出约 34px，并带更大半透明拖拽条（`voice-dock-pull`）便于拉出
- 轻点拖拽条 → 展开回屏幕内；按住往外拖 → 脱离贴边
- 位置保存在 `localStorage`（`voice_btn_pos_v2`）

### 内置固定指令（节选）

| 说法示例 | 动作 |
|----------|------|
| 菜单 / 返回 / 首页 | 底部「菜单」Tab |
| AI / 智能助手 | 底部「AI」Tab |
| 消息 / 设置 | 对应 Tab |
| 退出登录 / 注销登录 | 设置页 → 退出 |
| （菜单 label） | 打开对应业务菜单 |

### 对话框按住说话

手机端 AI 助手（`AiChatView`）和 Agent 对话（`AgentRunView`）的输入框为空且未聚焦时显示「可按住 转文字」（学微信，`components/HoldToTalkPad.tsx` 盖在输入框上：轻点聚焦打字，按住 300ms 开始录音，按下后先移动超过 10px 视为滑动；打字后 / 键盘弹出时不盖，长按恢复系统选字粘贴）；PC 的 AI 助手仍是输入框为空时发送钮的位置显示麦克风钮（`components/HoldToTalk.tsx`）。手机输入框左侧有「语音 / 键盘」切换钮（`components/VoiceModeToggle.tsx`，选择存本机 localStorage `online_report_chat_voice_mode`，`hooks/useChatVoiceMode.ts`）：语音模式下输入框换成「按住 说话」长条（`HoldToTalkPad` 的 `instant`），松开识别后**直接发送**（带 `inputMode: 'voice'`）；悬浮语音钮在语音模式下说话会切回键盘模式填入输入框。录音流程两者共用 `hooks/useHoldToTalk.tsx`：按住录音、松开识别、上滑取消；结果**追加到输入框**，不自动发送。录音 / WAV 编码 / 调 `POST /speech/recognize` 在 `utils/voiceRecorder.ts`（与 `voice.js` 同一套 16k 单声道 WAV），单次最长 60 秒（百度短语音上限），短于 0.5 秒视为误触。App 壳（`window.ReactNativeWebView`）内不显示，走原生语音钮。

对话页**可见时**注册 `window.__voiceChatInput(text)`（两个页面都保活，隐藏时注销）；`voice.js` 的 `execVoiceText` 发现该钩子就把文字填进输入框，不再做指令匹配——浮动语音钮和 App 原生钮（`__voiceExec`）在对话页里也是填输入框。

### 相关环境变量

| 变量 | 说明 |
|------|------|
| `VOICE_ENABLED` | `false` 关闭语音（默认开启） |
| `BAIDU_ASR_API_KEY` / `BAIDU_ASR_SECRET_KEY` | 百度 ASR 密钥 |
| `BAIDU_ASR_MODE` | `standard`（默认，标准版 1537）/ `pro`（极速版 80001，需在百度控制台单独开通、按次收费） |
| `BAIDU_ASR_LM_ID` / `BAIDU_ASR_DEV_PID` | 语音自训练平台（EasyDL 语音识别，短语音只支持极速版，需 `BAIDU_ASR_MODE=pro`）的模型 ID 与基础模型 pid；语料用 `cd server && npm run export-asr-corpus -- ../asr-out` 导出 GBK 热词 / 句篇两个文件（含客户 / 物料名，不要提交） |

### 识别准确率

录音端开浏览器降噪 / 自动增益、降采样兜底、首尾吞字处理、静音裁剪；识别端可切极速版并挂自训练模型；Agent 端对语音输入的消息加同音字提示（回答第一句写明按什么条件查的）；`voice_logs.final_text` 记下用户实际发出的文字，用于找识别错误样本、补语料。详见 [`docs/voice-recognition-guide.md` §11](docs/voice-recognition-guide.md)；百度自训练平台的完整操作见 [`docs/baidu-asr-self-training.md`](docs/baidu-asr-self-training.md)。

## 钉钉 H5 微应用 SSO 免登

支持将系统作为钉钉企业内部 H5 微应用发布，员工在钉钉客户端（手机/PC 桌面端）工作台点击应用即可自动登录，无需输入账号密码。

### 免登流程

```
员工在钉钉工作台点击应用 → 打开系统页面
  → 前端检测钉钉环境（dd.pc/ios/android）
  → 调 GET /auth/dingtalk/config 获取 corpId
  → dd.runtime.permission.requestAuthCode({corpId}) 获取 authCode
  → POST /auth/dingtalk/login { authCode }
  → 后端：appKey+appSecret 换 accessToken
  → accessToken+authCode 调钉钉 API 获取 userid
  → 查 OUSR.U_DDUserId 匹配系统用户 → 签发 JWT
  → 前端自动登录进入主界面
```

### 用户映射

免登通过 OUSR 表的 `U_DDUserId` 字段关联钉钉用户：

| 字段 | 说明 |
|------|------|
| `OUSR.U_DDUserId` | 员工的钉钉 userid（管理员在 SAP B1 中维护，或员工通过钉钉机器人发送 `绑定 工号` 自动写入） |

未配置 `U_DDUserId` 的用户免登失败时会回退到手动登录页面。

### 钉钉开放平台配置

1. 登录 [钉钉开放平台](https://open-dev.dingtalk.com) → 已有企业内部应用（或新建）
2. 添加「网页应用」能力（应用功能 → H5 微应用）
3. 配置应用首页地址：`https://你的域名/`
4. 权限管理：申请「成员信息读权限」（`topapi/v2/user/getuserinfo` 需要）
5. 发布应用

### 环境变量

| 变量 | 说明 |
|------|------|
| `DINGTALK_APP_KEY` | 钉钉应用 AppKey（与机器人共用） |
| `DINGTALK_APP_SECRET` | 钉钉应用 AppSecret（与机器人共用） |
| `DINGTALK_CORP_ID` | 企业 corpId（管理后台首页查看） |

### 接口

| 接口 | 说明 |
|------|------|
| `GET /auth/dingtalk/config` | 返回 corpId 配置（前端调用） |
| `POST /auth/dingtalk/login` | 接收 authCode 完成免登，返回 JWT |

### 注意事项

- 仅在钉钉客户端（手机 App / PC 桌面客户端）内有效，网页版钉钉不支持 JSAPI 免登
- 前端通过 `dingtalk.open.js` CDN 引入钉钉 JSAPI
- 免登失败（未绑定、配置缺失等）不影响正常使用，自动回退到手动登录

## IM 机器人对接（钉钉 / 企业微信 / 飞书）

系统支持将 AI Agent 对话能力对接到多个 IM 平台的企业机器人，员工在 IM 单聊中即可直接与 AI 交互（查数据、操作说明等）。

### 架构

```
IM 平台推送消息 → POST /bot/{dingtalk|wecom|feishu}
    → 验签/解密 → 用户绑定映射 → agentChatCore()（复用 Web 端完整 Agent 能力）
    → 平台消息 API 回复
```

核心模块：`server/src/agent-chat-core.js`（共享对话逻辑）、各平台路由见下表。

| 平台 | 路由文件 | Webhook 地址 |
|------|----------|-------------|
| 钉钉 | `server/src/routes/bot-dingtalk.js` | `/bot/dingtalk` |
| 企业微信 | `server/src/routes/bot-wecom.js` | `/bot/wecom` |
| 飞书 | `server/src/routes/bot-feishu.js` | `/bot/feishu` |

### 使用流程（通用）

| 步骤 | 用户操作 | 说明 |
|------|----------|------|
| 绑定 | 发送 `绑定 U001` | 将 IM 账号与系统工号关联（一次性） |
| 对话 | 直接发消息 | 与 Web 端 AI 对话能力完全一致 |

### 用户绑定

**钉钉**：绑定命令会写入 `OUSR.U_DDUserId` 字段（管理员也可在 SAP B1 中直接维护）。

**企业微信 / 飞书**：绑定记录存储在 `bot_user_bindings` 表。

```sql
-- server/sql/migrate-bot-user-bindings.sql（服务启动自动执行）
bot_user_bindings (platform, platform_uid, user_code)
```

`platform`: `wecom` / `feishu`。

### 钉钉配置

1. 登录 [钉钉开放平台](https://open-dev.dingtalk.com) → 创建企业内部应用（机器人）
2. 获取 `AppKey` / `AppSecret`，填入 `server/.env`
3. 消息接收地址：`https://你的域名/bot/dingtalk`
4. 配置出口 IP 白名单并发布

### 企业微信配置

1. 企业微信管理后台 → 应用管理 → 自建应用 → 接收消息设置
2. 填写 URL（`https://你的域名/bot/wecom`）、Token、EncodingAESKey
3. 获取 CorpID、AgentID、Secret，填入 `server/.env`

### 飞书配置

1. 登录 [飞书开放平台](https://open.feishu.cn) → 创建应用 → 添加机器人能力
2. 事件订阅 → Webhook 模式 → 请求地址：`https://你的域名/bot/feishu`
3. 订阅事件 `im.message.receive_v1`
4. 权限：`im:message`、`im:message:send_as_bot`
5. 获取 App ID / App Secret / Verification Token / Encrypt Key，填入 `server/.env`

### 环境变量

| 变量 | 说明 |
|------|------|
| `DINGTALK_STREAM_ENABLED` | 是否连接钉钉 Stream；开发环境设为 `false`，生产环境设为 `true`（未配置时默认启用） |
| `DINGTALK_APP_KEY` | 钉钉应用 AppKey（即 robotCode） |
| `DINGTALK_APP_SECRET` | 钉钉应用 AppSecret |
| `WECOM_CORP_ID` | 企业微信企业 ID |
| `WECOM_TOKEN` | 企业微信回调 Token |
| `WECOM_ENCODING_AES_KEY` | 企业微信 EncodingAESKey（43 位） |
| `WECOM_AGENT_ID` | 企业微信应用 AgentID |
| `WECOM_SECRET` | 企业微信应用 Secret |
| `FEISHU_APP_ID` | 飞书应用 App ID |
| `FEISHU_APP_SECRET` | 飞书应用 App Secret |
| `FEISHU_VERIFICATION_TOKEN` | 飞书事件验证 Token |
| `FEISHU_ENCRYPT_KEY` | 飞书事件加密 Key |

## Docker 部署

```bash
cp server/.env.example server/.env
# 编辑 DB、JWT 等
docker compose -f docker-compose.deploy.yml up -d --build
```

镜像多阶段构建 `frontend` 并复制到 `/frontend/dist`，无需单独配置前端模式。

## 环境变量

| 变量 | 说明 |
|---|---|
| `FRONTEND_MODE` | 已废弃 `legacy`；保留 `auto`/`modern` 仅为兼容，均指向 `frontend/dist` |
| `AI_PROVIDER` | AI 提供商 |
| `VOICE_ENABLED` | 语音功能开关（默认开） |
| `IMAGES_DIR` | 图片静态目录 |
| `ADMIN_USER_CODES` | 管理员用户编码（逗号分隔，对应 OUSR `USER_CODE`） |
| `TASK_DIGEST_CRON` / `TASK_RECHECK_CRON` | 待办早上汇总（默认 `30 7 * * *`）/ 下午复查（默认 `0 15 * * *`），`off` 关闭 |

---

**历史备份**：标签 `v1.0-backup` 含已移除的旧版 `server/public` 整站 UI（Vanilla JS）。
