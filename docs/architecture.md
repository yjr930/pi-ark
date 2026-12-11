# Pi-Ark 程序实现架构

## 系统目标

Pi-Ark 是一个常驻 HTTPS 服务。浏览器通过该服务管理 Workspace、运行 pi coding agent Session、阅读文件和使用 PTY Terminal。

系统保留 pi 的原生 session tree 和 SDK runtime，同时将 Workspace registry、Session metadata、附件和 UI settings 放在职责明确的 Pi-Ark data directory 中。

## 总体结构

```text
Browser
  ├─ React application
  │   ├─ Agent conversation and composer
  │   ├─ Workspace and Session management
  │   ├─ Files and Markdown reader
  │   ├─ xterm.js Terminal
  │   └─ Global and Workspace Settings
  │
  └─ HTTPS / WebSocket
      │
Fastify server
  ├─ AuthService
  ├─ WorkspaceService
  ├─ AgentService
  │   └─ @earendil-works/pi-coding-agent
  ├─ SkillService and McpService
  ├─ SettingsService and AuthFlowService
  ├─ Release manager
  ├─ Session metadata store
  ├─ Attachment service
  ├─ File and image service
  ├─ node-pty Terminal
  └─ Static web asset server
      │
      ├─ PI_ARK_HOME/config.json
      ├─ PI_ARK_AGENT_DIR/
      └─ <workspace>/.pi-ark/
```

## Monorepo 结构

```text
apps/server/        Fastify、pi SDK、文件和 PTY 服务
apps/web/           React、Vite、Markdown 和 xterm.js UI
scripts/            初始化、跨平台安装、后台管理、release 构建和行为检查
docs/               产品、架构、使用和集成文档
```

根 `package.json` 使用 npm workspaces 管理 `apps/*`。正式构建先生成 Web assets，再编译 Server；Server 从 `apps/web/dist` 提供静态文件。

## 服务启动

`apps/server/src/index.ts` 执行以下启动顺序：

1. 根据 `PI_ARK_HOME` 和 `PI_ARK_AGENT_DIR` 初始化 Pi-Ark 专用的 pi agent data directory。
2. 将 `PI_CODING_AGENT_DIR` 指向该专用目录，使 pi SDK 使用相同的 settings、credential 和 resource files。
3. 读取 Global config 与 TLS key/certificate。
4. 创建 HTTPS Fastify service；HTTP request body 上限为 1 MB，WebSocket payload 上限为 28 MB。
5. 创建 Auth、Workspace、Terminal、Settings、Pi-Ark release、OAuth flow、Agent、Skills、MCP 和 Extensions services。
6. 注册 HTTP routes、Agent WebSocket 和 Terminal WebSocket。
7. 注册静态 Web asset fallback。
8. 监听配置的 HTTPS 地址。

收到 SIGINT 或 SIGTERM 时，Server 先释放全部 Terminal 资源，再释放 Agent runtime，最后关闭 Fastify。Fastify 的 onClose hook 同样执行 Terminal 的资源释放。

## Server 模块

| 模块 | 文件 | 职责 |
|---|---|---|
| Server composition | `apps/server/src/index.ts` | 启动、认证 hook、HTTP/WebSocket routes、静态资源和 shutdown |
| WebSocket heartbeat | `apps/server/src/websocket-heartbeat.ts` | 协议 ping、心跳消息与半开连接清理 |
| Global config | `apps/server/src/config.ts` | 配置解析、data directory、共享 preferences 和串行原子写入 |
| Authentication | `apps/server/src/auth.ts` | scrypt password、持久化 session token 和 cookie |
| Workspace and Files | `apps/server/src/workspaces.ts` | Workspace registry、目录建议、安全路径、文本与图片预览和文件下载 |
| Agent runtime | `apps/server/src/agents.ts` | pi Session 生命周期（含资源刷新）、snapshot、snapshot-only client、queue、fork、rollback、attachments、自带工具注册、问题挂起、steering 标记与广播 |
| Session activity | `apps/server/src/session-activity.ts` | reload 与 compact 的进行中、完成和失败状态，供 snapshot 和 conversation 反馈 |
| Model speed | `apps/server/src/model-speed.ts` | 每个模型请求的首字延迟、生成时长与输出 token，供 Session information 的速率行和模型调用总耗时使用 |
| Agent resources | `apps/server/src/resource-loader.ts` | skill 来源表、`skillsOverride`、工作区信任、资源安装提示、MCP、codemode、Provider 插件 extension 和 Session resource loader |
| Skills | `apps/server/src/skills.ts` | skill 来源扫描、同名冲突、停用过滤、选择保存和空闲 Session 重载 |
| MCP | `apps/server/src/mcp.ts` | `mcp.json` 初始化、server 列表（含工作区 `.pi/mcp.json`）、启用状态、浏览器运行时状态与安装 |
| Extensions | `apps/server/src/extensions.ts` | 内置与用户扩展目录扫描、加载结果与诊断、扩展工具名收集和空闲 Session 重载 |
| Provider plugins | `apps/server/src/provider-plugins.ts` | Provider 插件文件扫描与校验、实例存储、模型目录缓存、Provider 配置生成、模型发现与协议映射 |
| Relay SSE event names | `apps/server/src/sse-event-names.ts` | 进程启动时安装 `fetch` 的流处理，为缺少 `event:` 行且负载 `type` 属于 Anthropic 事件集合的 SSE 帧补上同名事件行，使 `@earendil-works/pi-ai` 按事件名接收到这些帧 |
| Internal links | `apps/server/src/internal-links.ts` | Web 与 Server 共用的 Workspace、Session 和 Message 内部链接解析与生成 |
| Session display | `apps/server/src/session-display.ts` | 完整活动分支的 display projection、短 Message ID、Compact 统计和旧数字目标的定位 |
| Compact statistics | `apps/server/src/compaction-stats.ts` | 按压缩时的 projection 估算上下文组成，并关联压缩耗时 |
| Session reader | `apps/server/src/session-reader.ts` | Workspace 摘要、Session 分页、Message 定位、前后文和长内容续读 |
| Session list | `apps/server/src/session-list.ts` | Session 列表的增量缓存，失效判断依据文件的 `size` 与 `mtimeMs`，并发请求共享一次扫描，首条 user message 最多保留 2000 个字符 |
| Pi-Ark link tool | `apps/server/src/agent-tools/read-pi-ark-link.ts` | `read_pi_ark_link` 的参数、输出 schema、说明和执行入口 |
| Subagent tool | `apps/server/src/agent-tools/subagent.ts` | 任务委派的参数、档位菜单、结果状态与进度回调 |
| Model presets | `apps/server/src/model-presets.ts` | 模型预设与档位的归一化、校验、内置默认预设和档位解析 |
| Question tool | `apps/server/src/agent-tools/question.ts` | `question` 与 `question_background` 的参数结构、说明和返回值 |
| Question state | `apps/server/src/questions.ts` | 问题参数规范化、答案解析、状态推导与回答文本 |
| Tool approval | `apps/server/src/tool-approvals.ts`、`approval-settings.ts`、`agent-tools/tool-approval.ts` | 删除命令识别、审批模式与文本、全局/Workspace 配置解析、`tool_call` 拦截与审批请求类型 |
| Web fetch tool | `apps/server/src/agent-tools/webfetch.ts` | `webfetch` 的参数、HTML 转 Markdown、响应体上限与错误处理 |
| Subagent runtime | `apps/server/src/subagents.ts`、`subagent-types.ts` | 子 Session 的创建、调度、分离等待、消息投递、停止与结果汇总 |
| Subagent message tool | `apps/server/src/agent-tools/subagent-message.ts` | `subagent_message` 的参数、两种模式、处置结果与说明 |
| Steering gate | `apps/server/src/steering-gate.ts` | 判断 Session 的 steering 队列是否非空，作为委派等待提前返回的条件 |
| Subagent store | `apps/server/src/subagent-store.ts` | 委派记录的保存、关系查询与中断恢复 |
| Attachments | `apps/server/src/attachments.ts` | 限额检查、文件名清理、保存和 image content 转换 |
| Session metadata | `apps/server/src/session-metadata.ts` | Pin、Archive、group、group 顺序、名称来源、自动检查点记录和串行原子写入 |
| Session automation | `apps/server/src/session-automation.ts`、`session-automation-settings.ts` | 检查点任务队列、Session 上下文与指令拼装、模型请求、结果解析与写入；设置默认值、归一化与保存校验 |
| Session idle compaction | `apps/server/src/session-idle-compaction.ts` | 空闲窗口判定、候选过滤、runtime 跳过条件、尝试标记比较与压缩错误归类 |
| Workspace Notebook | `apps/server/src/workspace-notebook.ts` | Workspace 临时笔记的读取与串行原子写入 |
| Workspace Memory | `apps/server/src/workspace-memory.ts`、`memory-settings.ts`、`memory-routes.ts`、`agent-tools/memory.ts`、`agent-tools/memory-prompt.ts` | 默认值与覆盖选项、记忆条目、用户确认、来源检查、主动提议提示词和请求时召回 |
| File search | `apps/server/src/file-search.ts` | Workspace 文件清单缓存、关键词打分与输入框文件补全查询 |
| Global settings | `apps/server/src/settings.ts` | Provider、model、thinking、queue、compaction、retry 和 credential login |
| OAuth flow | `apps/server/src/auth-flows.ts` | Subscription login 的事件、prompt、answer 和 cancel 状态 |
| Pi-Ark release | `apps/server/src/pi-core.ts` | Pi-Ark 与 bundled pi core 版本信息、GitHub Releases 查询、完整 release 更新、回退和延迟重启 |
| Terminal | `apps/server/src/terminal.ts` | 按 Workspace 管理多 Tab 的 PTY、内存输出历史、订阅、增量重连与资源释放 |
| Terminal shells | `apps/server/src/terminal-shells.ts` | Terminal 配置归一化、可执行程序探测、跨平台 shell 解析与 UTF-8 环境 |

## Web 模块

| 模块 | 文件 | 职责 |
|---|---|---|
| Application shell | `apps/web/src/App.tsx` | Auth 状态、Workspace/Session 选择、页面导航、URL 和响应式侧栏 |
| Agent page | `apps/web/src/components/Chat.tsx` | WebSocket snapshot、自动重连与心跳超时、内置 slash 命令（`/compact` 和 `/reload`）、message renderer、composer、queue、fork 和 rollback |
| Connection retry | `apps/web/src/connection-retry.ts` | 重连等待时间、心跳超时判定与 watchdog 间隔 |
| Subagent list | `apps/web/src/components/SubagentRun.tsx`、`apps/web/src/subagent-view.ts` | 按子 Session 合并最新任务、状态栏数量、活动列表、Completed 分组与父子导航 |
| Session browser cache | `apps/web/src/session-cache.ts` | IndexedDB 中最近 50 个 Session 的 snapshot、UI state、每个 Workspace 的 Session 列表与文件路径确认结果，统计存储占用并提供清理入口 |
| Session prefetch | `apps/web/src/session-prefetch.ts` | 为 running Session 维持只接收 snapshot 的连接，持续更新浏览器缓存 |
| Session status projection | `apps/web/src/session-status.ts` | 合并 runtime revision、计算 unread output、统计运行中的 Session 数量，并记录当前浏览器的查看状态 |
| Session selection | `apps/web/src/session-selection.ts` | 会话列表刷新后决定保留还是替换当前 Session；尚未写入文件的 Session 依靠 runtime status 识别 |
| Conversation segmentation | `apps/web/src/conversation.ts` | Turn 分段、tool run collapse 和 interrupted warning |
| Workspace list | `apps/web/src/components/WorkspaceList.tsx` | 选择、重命名和关闭 Workspace |
| Session list | `apps/web/src/components/SessionList.tsx` | 单行 Session、更新时间 tooltip、Notebook 与 Memory 入口、groups 和 Archived 区域 |
| Notebook | `apps/web/src/components/Notebook.tsx` | Workspace 笔记加载、debounce 自动保存和保存状态 |
| Memory | `apps/web/src/components/Memory.tsx` | Workspace 条目与建议、来源核对和进入 Memory 设置的按钮 |
| Files | `apps/web/src/components/Files.tsx` | 全宽目录导航、可调整的文件列表、path copy、文本阅读和 Markdown image path |
| Markdown | `apps/web/src/components/Markdown.tsx` | marked、DOMPurify、链接和图片展示，以及全局单次换行的显示设置 |
| Terminal | `apps/web/src/components/Terminal.tsx` | Workspace 的 Tab 列表、创建与关闭、选中状态、连接状态及工具栏 |
| Terminal client | `apps/web/src/terminal-client.ts` | 每个 Tab 的 xterm.js、FitAddon、WebSocket、UTF-16 offset 重连、剪贴板与选区复制 |
| Terminal appearance | `apps/web/src/terminal-preferences.ts` | 浏览器字体偏好、系统等宽字体列表、历史默认字体迁移、localStorage 与偏好变更事件 |
| Terminal tooltip | `apps/web/src/components/TerminalTooltip.tsx` | Terminal 的 hover、focus 与触屏详情，portal 定位与交互式连接说明 |
| Terminal settings | `apps/web/src/components/TerminalSettings.tsx` | 按需加载 Server shell 配置、草稿与保存队列、Refresh 草稿保留及浏览器字体编辑 |
| Settings | `apps/web/src/components/Settings.tsx` | 按功能类别展示设置，保留页面状态，并按需加载各类别的数据 |
| Memory settings | `apps/web/src/components/MemorySettings.tsx` | 全局默认值、Workspace 覆盖选项和主动提议提示词预览 |
| Skills settings | `apps/web/src/components/SkillsSettings.tsx` | 三段 skill 列表、来源与 Origin、Workspace 选择器、启用复选框、诊断和 Refresh |
| MCP settings | `apps/web/src/components/McpSettings.tsx` | server 列表、启用开关、连接状态、诊断、浏览器运行时和安装进度 |
| Extensions settings | `apps/web/src/components/ExtensionsSettings.tsx` | 扩展列表、加载状态、注册工具与命令、诊断、安装目录和 Refresh |
| API client | `apps/web/src/api.ts` | HTTP request、error mapping 和 WebSocket URL |
| Question card | `apps/web/src/components/QuestionCard.tsx` | 问题卡片、选项选择、自由输入、提交与 Unanswered |
| Background questions | `apps/web/src/components/BackgroundQuestions.tsx` | Composer 上方的待答后台问题面板、默认折叠为一行、展开作答、单卡片关闭与全部关闭 |
| Permalinks | `apps/web/src/permalinks.ts` | Browser URL 与 `pi-ark://` link 的生成和解析 |
| Appearance | `apps/web/src/appearance.ts` | Theme、reasoning 显示、Markdown 换行与字号的浏览器存储、归一化、启动应用与变更事件 |
| Typography | `apps/web/src/typography.ts` | 七个字号等级的定义、整体倍率范围与 `--fs-*` 变量应用 |
| Theme | `apps/web/src/theme.ts` | Theme metadata 与 DOM 属性应用 |

Files、Terminal 和 Settings 使用 React lazy loading。Chat 保持在主 bundle 中，Session 切换时可以立即建立 WebSocket。

App 从浏览器 appearance 设置读取 `markdownLineBreaks`，并通过 React Context 将该设置传给共享的 Markdown renderer。Renderer 调用 `marked.parse(..., { breaks: markdownLineBreaks })`，使 conversations 与 Markdown files 使用相同的单次换行显示规则。该设置默认开启，控制 Markdown 的显示；原始文本、复制的 Markdown、Session JSONL 和 model context 保持原内容。

Renderer 在解析后把 `style`、`script`、`link`、`meta`、`base`、`iframe`、`form`、`object` 与 `embed` 元素替换为它们的文本内容，再交给 DOMPurify 清理。消息与文件预览里出现的这类 HTML 因此只显示为文本，不会作用于 App 自身的页面样式、资源或文档基地址。

## Authentication

Password 使用 scrypt 保存为 `scrypt$salt$digest`。登录成功后，AuthService 生成随机 token，将 token 的 SHA-256 哈希与 30 天后的 expiry 写入 `PI_ARK_HOME/auth-sessions.json`。文件使用 `0o600`，并通过同目录临时文件与 rename 原子替换。Server 启动时在注册 routes 前读取该文件，因此服务重启后浏览器已有 cookie 继续有效。

Cookie 属性如下：

- `HttpOnly`
- `Secure`
- `SameSite=Strict`
- Path 为实例的 base path（例如 `/pi-ark/`），没有 base path 时为 `/`
- Max-Age 30 天

登录 session 的有效期为 30 天。认证通过的请求把该 token 的 expiry 与浏览器 cookie 的 Max-Age 一起顺延到 30 天之后，因此持续使用不会失效。同一个 token 每小时最多顺延一次，会话文件的写入频率与请求频率解耦。Logout 删除当前 token 并立即持久化。文件同时保存当前 username 与 password hash 的指纹；密码或用户名变化后，启动时丢弃全部旧 session。文件损坏或版本不匹配时，AuthService 以空 session 集合启动并重写文件。

Fastify `onRequest` hook 保护所有 `/api/` 和 `/ws/` 路径；health 和 login routes 保持公开。WebSocket upgrade 使用相同的 cookie 认证。

## 文件链接的异步增强

`Markdown` 在现有 marked 与 DOMPurify 渲染完成后，通过 `file-link-dom.ts` 为正文和 inline code 增加文件链接。`FileLinksContext` 提供当前 Workspace，Files 的 Markdown 预览通过 `fileBasePath` 提供文件所在目录。该增强保持消息原文、复制内容与提示词资源的现有行为。

IntersectionObserver 选取视区及附近 200 px 内的内容，内容稳定约 1.5 秒后进入共享空闲任务队列。每次扫描处理有限的 DOM 节点或文本字符；超长 Text 节点使用一次文本快照和局部 MutationObserver 确认变化。网络等待期间暂停该扫描，结果到达后分片写入链接。组件内容、Workspace 或基目录变化时取消旧任务，随后对新内容执行识别。

`file-links.ts` 的共享请求队列按 Workspace、基目录与输入路径去重，并使用有限的内存缓存。具体的处理参数如下：

| 参数 | 当前值 |
|---|---|
| 每次空闲队列调度的工作时长 | 约 4 ms |
| 每次调度的处理步骤 | 最多 16 个 |
| 单个文本扫描步骤的字符数 | 最多 2048 个 |
| 每批路径确认的路径数 | 最多 64 条 |
| 浏览器的并发确认请求 | 最多 2 个 |
| 已确认路径的缓存时间 | 60 秒 |
| 缺失路径或请求失败的缓存时间 | 15 秒 |
| 路径确认缓存的容量 | 最多 2048 条 |
| 持久化路径确认的有效期 | 24 小时 |
| 持久化路径确认的容量 | 最多 2048 条 |

已确认的路径结果随 Session cache 写入同一个 IndexedDB 数据库的 `fileLinks` store，并在页面初始化时、首个确认请求前装载到内存缓存。已保存的结果直接生成链接，不再向 Server 确认；装载后的使用会更新 LRU 时间，24 小时有效期从最后一次真实确认开始计算，过期的结果重新进入确认队列。缺失路径与请求失败的结果不保存。Settings → Maintenance 的 Clear browser cache 同时清空这份结果。

标准 Markdown 的本地 href 解码一次后送入同一确认队列；正文中的路径保持其字面值。标准本地链接在后台确认前点击时，浏览器先拦截导航，再异步确认并打开 Files。文件链接使用带 `page=files`、`workspace`、`path` 与 `kind` 的应用 URL，App 处理普通点击，修饰键沿用浏览器的新标签页操作。Files 按目标加载目录与文件，刷新时从 URL 恢复该目标。从 Agent 打开文件时，App 通过 `pushState` 新增 Files 的历史记录，并将原会话的阅读位置保存在来源记录的 `history.state.piArkAgentReturn` 中；Files 内的浏览继续使用 `replaceState`。`popstate` 根据 URL 恢复页面、Workspace、Session、message 与历史分支，Chat 在取得 snapshot 后恢复阅读位置，并沿用已有的草稿与 disclosure 缓存。浏览器的前进操作恢复当前的 Files 目标。

`POST /api/workspaces/:workspaceId/file-links/resolve` 接收 `{ paths: string[], basePath?: string }`，返回 `{ links: Array<{ input, path, type }> }`。`type` 为 `file` 或 `directory`，`path` 使用 canonical Workspace 相对路径。每次请求最多包含 64 条路径，每条最多 2048 字符；Server 使用最多 4 个并发的异步文件系统任务，通过 `WorkspaceService.safePath` 与 metadata 确认目标，沿用 realpath、Workspace 范围及 `.pi-ark` 的访问规则。

## Workspace 与文件边界

Global config 中的 Workspace registry 是浏览器可以访问的目录清单。Add workspace 执行以下检查：

- 输入是绝对路径。
- `realpath` 可以解析。
- 路径是目录。
- 同一个真实目录尚未注册。

Registry 数组的顺序就是侧栏显示顺序。`POST /api/workspaces/:workspaceId/move` 接收 `up` 或 `down`，交换相邻条目后写回 Global config；位于首尾的条目执行对应方向时数组保持不变。写入失败时内存中的顺序恢复为请求前的顺序。

文件读取先将 Workspace path 和请求 path 解析为 `realpath`，再通过 `path.relative` 与本机路径分隔符检查结果仍位于 Workspace 内。包含 `.pi-ark` path segment 的请求会被拒绝；目录列表也始终过滤该目录，Windows 与 macOS 对该名称采用大小写归一化。

打开文件后，Linux 使用 `/proc/self/fd/<fd>` 核对实际读取对象的位置。macOS 与 Windows 对解析后的路径再次执行 `realpath` 和 `lstat`，并将 `dev` 与 `ino` 同已打开 file descriptor 的身份信息核对；预览、图片和下载都从该 descriptor 读取。

文本、Markdown 和图片共用 Workspace 的 `files.maxPreviewSizeMb` 预览上限。默认值是 10 MB，保存范围是 1–100 MB；包含 NUL byte 的 binary file 不进入文本预览。PNG、JPEG、GIF 和 WebP 可以作为选中文件或 Markdown image 预览。下载 endpoint 使用 stream 返回原始文件，不受预览大小和文件类型限制。

Directory suggestions 只返回服务账号可以读取的目录和直接子目录，每次最多返回 100 个结果。

## Terminal runtime

### Server 的 Tab 生命周期

`TerminalService` 按 Workspace ID 保存 Tab registry，每个 Tab 包含独立的 node-pty 进程、`TerminalInfo`、输出分块与 WebSocket subscribers。创建时校验 Workspace，以对应目录作为 cwd，并使用当时保存的 Global Terminal 设置启动程序。标题按 Workspace 的创建顺序显示为 `Terminal 1` 等可读名称。

PTY 的每次输出追加一个分块，并记录该分块起点和输出后的 UTF-16 总长度。Server 在当前进程的运行生命周期内保留完整的输出历史，重连时根据 offset 查找并拼接所需的后续内容。WebSocket 断开时注销订阅，PTY 继续运行和记录输出。自然退出将状态更新为 `exited` 并保存 exit code，Tab 与历史继续保留到显式关闭。

显式关闭 Tab 时，Server 从 registry 移除该 Tab，广播 `closed`，注销订阅，关闭 sockets，并释放仍在运行的 PTY 和输出分块。Workspace 关闭成功后清理该 Workspace 的所有 Terminal；Server shutdown 清理全部 Terminal。Tab 的进程和历史使用 Server 的内存保存，生命周期随当前 Server 进程结束。

### 浏览器的 Terminal 页面缓存

`App.tsx` 按已访问的 Workspace 保持独立的 Terminal 容器，并为每个容器使用独立的 Suspense。离开 Terminal 或切换 Workspace 时，通过 `hidden` 隐藏已挂载的容器。每个 Tab 的 xterm DOM 和 WebSocket 保持挂载，切回后直接显示保留状态（输出、阅读位置与选区）。关闭 Tab 或 Workspace 时卸载对应组件并释放浏览器资源。

首次打开 Workspace 的 Terminal 时，页面读取 Server 的 Tab 列表；列表为空时自动创建首个 Tab。关闭最后一个 Tab 后显示空状态，并提供 `New terminal` 和 `Refresh tabs`。当前 Terminal 页面激活时，在窗口获得焦点、文档恢复可见和每 10 秒时同步 Tab 列表，处理其他浏览器创建或关闭的 Tab。

同一个 xterm 发生连接中断时，`TerminalClient` 以已接收的 UTF-16 offset 重新连接，并对返回数据按 offset 去重；自动重连使用从 500 ms 增长到 10 秒的等待时间，并提供 Retry。浏览器刷新后，从 Server 重新取得 Tab 列表，为各 Tab 创建 xterm，并从 offset `0` 回放历史。选中 Tab 的标识保存在浏览器 localStorage 中。

Terminal 的 Tab、加号与 Terminal details（省略号图标）在同一栏中排列；浏览器将 Server 的默认标题 `Terminal 1` 显示为简短的 `Tab 1`，Tab 的常驻内容为名称与关闭按钮。`TerminalTooltip` 将辅助信息通过 portal 渲染到 document body，并根据 viewport 调整位置；连接详情同时支持 hover、focus 与触屏点击，保留 Retry 的键盘访问。Escape、外部点击、再次点击指示器或切换 Tab 与页面时关闭详情。操作反馈绝对定位在 Terminal 内容区域的右上角；成功反馈在 2.8 秒后清除，错误反馈保留关闭按钮。悬浮内容保持 Terminal 的布局尺寸。

Terminal 的粘贴使用系统、浏览器和 xterm 的默认行为。工具栏的 Paste 通过 `navigator.clipboard.readText()` 读取文字，并调用 xterm 的 `paste()`；工具栏的 Copy 与复制快捷键（Ctrl+Shift+C 或 Cmd+C）使用当前选区，并通过 `navigator.clipboard.writeText()` 写入剪贴板。输入法组合文字期间，custom key handler 继续交由 xterm 处理按键。Fit 在当前可见 Tab 上计算尺寸，并将行列数通过 `resize` 同步到 Server。

## Agent runtime

### Runtime registry

AgentService 按 `workspaceId:sessionId` 缓存运行时 handle。Handle 包含以下状态：

- `AgentSession`
- 已连接的 WebSocket clients，以及每个 client 已加载的 display window 起点
- pi event unsubscribe function
- Pi-Ark queue metadata、queue revision 和 rebuild version
- 共享的 queue rebuild promise 与 rebuild 状态
- 当前活动 branch 的 display projection cache
- Sidebar 使用的 runtime state、status revision、completed update revision 和最后一次 error message
- 最后一次使用时间 `lastUsedAt`，空闲回收按该时间判断

多个浏览器连接共享同一个 Session runtime。浏览器断开不会中止 Agent；重新连接会收到当前 snapshot。Session message/tree 变化时，AgentService 清除 display projection cache；后续 snapshot 重新构建 projection。

Server 每 15 秒向 WebSocket 发送协议 ping 和 `ping` 消息；一个心跳周期内没有收到 pong 时 Server 关闭该连接。Web 在连接中断后按 500 ms 起步、逐次翻倍、上限 10 秒的等待时间重连，`online` 事件和文档恢复可见时立即重连，45 秒没有收到任何 Server 消息时关闭当前连接并重连。重连请求沿用已加载的 display window 起点（最近一次 snapshot 的 `messageNumberOffset`），成功后以最新 snapshot 替换 conversation 内容；composer 草稿保存在组件状态与浏览器 cache 中，conversation 阅读位置保持原来的滚动位置。

### 空闲 Session 回收

AgentHandle 记录 `lastUsedAt`，空闲检查按该时间戳与空闲超时判断一个 Session runtime 能否释放。时间戳在以下位置刷新：`openOnce` 覆盖 connect、prompt、queue 操作、abort、approval、question、steering、资源刷新和子会话接入；`withRuntimeOperation` 覆盖 handle 已解析之后开始的操作；`onEvent` 覆盖 SDK event；`sendSnapshot` 与 `broadcast` 覆盖发往已连接 clients 的 payload。

Server 每 60 秒执行一次空闲检查，定时器用 `unref()` 注册，所以进程退出不需要等待它。以下条件全部满足时，Server 释放该 Session runtime：

- 没有已连接的 WebSocket client。
- `session.isIdle` 为 true，没有正在运行的 bash 命令，runtime state 不是 `running`。
- `activeOperations` 为 0，且 queue 重建已经结束。
- Queue 为空，Session 的 pending message 数量为 0。
- 没有待回答的 question，没有待处理的 approval。
- 该 Session 没有运行中的 subagent 任务，没有待回送的分离委派结果，自身也不是运行中的子任务。
- Handle 未处于 closing，且没有进行中的资源刷新。
- Session JSONL 文件已经存在，或者该 Session 是仍有记录的 subagent 任务，重新打开可以恢复内容。
- `lastUsedAt` 距当前时间超过空闲超时。

默认空闲超时为 10 分钟（`DEFAULT_SESSION_IDLE_TIMEOUT_MS`）。环境变量 `PI_ARK_SESSION_IDLE_TIMEOUT_MS` 以毫秒覆盖该值，Server 启动时读取一次；无效值回退到默认值。

释放使用与 delete、Workspace close 和进程退出相同的 `teardownHandle()`。该序列依次标记 closing、等待资源刷新、清空 queue、取消待回送的分离委派结果、执行调用方的清理、中止未结束的 Agent run、释放 subscription、发送 `session_shutdown`（MCP 扩展据此关闭连接，stdio transport 随后终止 server 的进程组）、调用 `session.dispose()`、关闭 clients、从 handle registry 删除，并清除按 Session ID 保存的 preset 与 cache retention 覆盖值。

每次释放输出结构化日志 `[session-eviction]`，内容包含 Workspace ID、Session ID、空闲时长 `idleMs` 和释放的 MCP server client 数量 `processes`。`processes` 按 Session 已注册的 MCP server 统计，每个 stdio server 对应一个子进程组。

释放期间到达的 `getOrOpen` 等待该次 teardown 完成后从磁盘打开 Session。Teardown 只在 registry 中仍是同一个 handle 对象时删除 map entry，因此释放后立即重新打开会得到新的、可正常使用的 handle。

### Session 创建与恢复

新 Session 使用 `SessionManager.create(workspace.path, sessionDir)`。恢复使用 `SessionManager.open(jsonlPath, sessionDir)`，查找目标文件使用 `SessionManager.findById(workspace.path, sessionId, sessionDir)`，不遍历全部 Session 文件；重命名、归档与删除同样按 Session ID 定位文件。Workspace session directory 固定为 `<workspace>/.pi-ark/sessions/`。新 Session 在出现首条 user 或 assistant message 之前没有 JSONL 文件，因此不进入 Session 列表；Web 在该 Session 的首条 user message `message_end` 到达时重新读取 Session 列表，使新建的 Session 在发送消息后立即出现在侧栏。点击内部链接时，Web 在浏览器缓存的 Session 列表已包含目标 Session 的情况下直接使用该列表，不等待 Server 返回列表。

Session 列表由 `apps/server/src/session-list.ts` 的 `readSessionList()` 生成。该函数为每个 session directory 保存一份按绝对路径索引的文件缓存。缓存项记录文件大小以及修改时间，还记录解析时刻以及解析结果。文件的 `size` 与 `mtimeMs` 未变化时直接复用缓存项。文件发生变化且距上次解析已经过 1000 ms 时，该函数重新解析这个文件。未满刷新间隔时沿用上一次解析结果。新建文件立即解析。该函数从缓存与列表移除已删除文件。并发请求针对同一个 session directory 共享一次扫描。返回数据不包含 message 正文。`firstMessage` 保留首条 user message 的文本，长度最多 2000 个字符。该函数过滤 header 的 `cwd` 解析后与 Workspace 路径不同的文件。

创建 AgentSession 时，AgentService 加载以下输入：

- Workspace cwd。
- 统一启用的文件与搜索工具（`read`、`bash`、`edit`、`write`、`ls`、`grep` 和 `find`），以及父子 Session 自带的 `read_pi_ark_link` 与 `webfetch`；父 Session 还启用 `subagent`、`subagent_message`、`question` 与 `question_background`。
- Pi-Ark agent directory 中的 Global resources。
- Global system prompt append。
- 项目指令文件（按 `preferences.agent.projectInstructions.mode` 选择投递方式：`system` 模式进入 system prompt，`message` 模式注入为 Session 消息，见[项目指令文件的注入设计](design-project-instructions.md)）。
- 已有 SessionManager。
- `enabledModels` 解析出的 scoped models。

新 Session 使用已勾选模型中的 Global default；Global default 不在当前 scope 中时，使用 scope 中的第一个模型。恢复已有 Session 时，pi SDK 优先恢复 Session JSONL 记录的当前模型，scoped models 用于后续模型选择。

Composer 将 `/reload` 作为会话操作提交给 [Session HTTP API](#session)。`AgentService.reloadSessionResources()` 要求目标为主 Session，并检查进行中的工作（Agent 回合、上下文压缩、prompt 提交和队列重建）。Session 需要完成这些工作，且队列为空、没有待答的阻塞问题，才能接受刷新请求。后台问题在刷新后按历史消息恢复。同一个 handle 同时处理一个资源刷新请求。

刷新时，AgentService 清除 Pi SDK 的扩展工厂缓存，并使用新的 `DefaultResourceLoader` 读取最新设置与资源。服务端重新计算工具允许名单（`createAgentSession()` 的 `tools` 参数）和初始活动工具（`setActiveToolsByName()`）。新的 `AgentSession` 使用原 `SessionManager`，沿用会话状态（历史记录、活动分支、所选模型和 thinking level）。若 loader 报告扩展加载错误，服务端会在替换前返回诊断并保留原 runtime。

服务端向旧 runtime 发送 `session_shutdown`（`reason: "reload"`），使 MCP 扩展关闭旧连接，然后释放旧的 `AgentSession`。原 `AgentHandle` 保留现有 WebSocket clients，改为订阅新 `AgentSession` 的事件。`bindExtensions({})` 触发 `session_start`（`reason: "reload"`），MCP 开始在后台连接。服务端清除会话的 display projection 缓存，并向现有 clients 发送 snapshot。后续模型请求从新的 runtime 获取最新的指令和按暴露规则可用的工具。

设置页的批量刷新使用 `AgentService.reloadIdleSessions()`。它遍历已加载的 Session，并为符合空闲条件的 Session 执行相同的替换流程。正在执行的工作继续使用原有 runtime。

### Workspace Memory

主 Session 注册 Memory 工具（`memory_propose`、`memory_search` 和 `memory_read`）。宿主通过 ResourceLoader 的 inline extension 在每轮的 `before_agent_start` 读取 Workspace 的生效设置，并在 `event.systemPromptOptions.selectedTools` 中更新 Memory 工具。启用 Memory 和主动提议时，扩展设置 `event.systemPromptOptions.sections.pi_ark_memory`；其余状态移除该段。Pi SDK 将命名段落与原有提示词组合，继续加载用户的 `SYSTEM.md`、`APPEND_SYSTEM.md` 和全局追加内容。

设置变更在主 Session 的下一轮启动时应用于工具与提示词。工具执行时仍按当前 Workspace 的注册记录和启用状态校验。子 Session 沿用原有工具与上下文；Global system prompt 预览继续展示基础指令。Settings → Memory 单独展示内置的主动提议段落和所选 Workspace 的生效状态。

Memory 与短索引均启用时，`context_with_system` 把上限为 8 条、2 KiB UTF-8 的 JSON 目录作为参考数据附在最近一条 user message 的请求副本里，保留系统提示词、工具定义及消息顺序。目录仅用于本次请求；普通的 Memory 工具结果仍进入会话历史。Agent 按标题、摘要和标签查询，并用 `memory_read` 获取条目正文。待复核条目默认同生效条目一起返回，并带上 `status` 与 `reviewAfter`，提醒 Agent 先核对现行资料；关闭 **Use entries needing review** 后，搜索、目录和正文读取都跳过待复核条目。禁用、归档或删除影响后续召回。详见 [Memory 设计](design-memory.md)。

建议要可追溯到实际消息。Server 用当前 Session 的短 Message ID 和活动分支生成 `pi-ark://` 来源。确认与来源检查比较保存的分支记录和当前活动分支。已删除的来源触发待复核；历史分支仍可读，但确认建议时需要用户认可。条目更新与删除比较 `revision`，确认操作可重复请求。

### Subagent

普通 Session 通过 `subagent` 工具委派任务。输入为 `tasks` 数组，每个任务包含 `title`、`task`、`expectedResult`，以及可选的 `sessionId` 和 `references`（`link`、`purpose` 和可选的 `leafEntryId`）。省略 `sessionId` 时创建子 Session，提供 `sessionId` 时继续当前父 Session 在当前 Workspace 中已有的子 Session。新建子 Session 时应当不写 `sessionId` 属性，`none`、`__new__` 这类占位值会被拒绝并返回提示。工具结果返回每个任务的 `sessionId`，供后续委派使用。一次委派支持 1–8 个任务，每个父 Session 最多同时执行 4 个任务，服务实例最多同时执行 8 个任务。

`SubagentService` 使用进程内 SDK 为每个任务创建独立的持久化 Session，并复用 `AgentService` 的 runtime registry。创建与恢复使用相同的进行中 Promise，网页打开子 Session 时复用同一个 runtime。每个委派任务必须指定模型档位（tier），`subagent` 的工具描述与参数列出父 Session 所属预设的可选档位及其描述文字；服务端按档位解析子 Session 的模型与 thinking level，档位模型为「与主会话相同」时沿用父 Session 当前的模型与 thinking level。Global system prompt append 从父 Session 继承，并追加任务角色说明。子 Session 使用独立的消息上下文，Workspace 文件目录由父子 Session 共享。父子 Session 在新建和恢复时统一启用文件与搜索工具（`read`、`bash`、`edit`、`write`、`ls`、`grep` 和 `find`）以及 `read_pi_ark_link`；父 Session 还启用 `subagent` 与 `subagent_message`，子 Session 的后续委派与追加消息由父 Session 组织。再次委派复用已有的 runtime 与上下文，并按本轮档位切换该子 Session 的模型与 thinking level，Global system prompt append 沿用该子 Session 已有配置；每轮委派创建独立 run，历史的来源与结果链接继续保留。异步打开 Session 之前预留执行 control，校验目标的父子归属与活动状态；同一子 Session 的新轮次在旧轮次的清理之后继续保留自己的 control。对于已有委派记录且尚待 SDK 写出首条 assistant message 的子 Session，网页按需创建对应的 runtime，后续任务执行复用该 runtime。

委派记录保存到 `<workspace>/.pi-ark/subagent-runs/<run-id>.json`，包括父子关系、配置快照、工具调用标识、状态、引用、结果 entry、结果摘录与本轮用量。任务的 `configuration` 保存该轮解析出的 model、thinking level、tools、system prompt append 与档位（`tier.presetId`、`tier.presetName`、`tier.tierName`）；run 记录首个任务的 model 与 thinking level，并保存 `preset`。恢复时优先使用该任务的配置，历史记录回退到 run 的配置。任务的可选 `updatedAt` 在 queued、running、工具活动、完成消息、任务结束与中断恢复时更新；工具执行期间由 `tool_execution_update` 触发的进度最多每 300 ms 保存与广播一次，`tool_execution_start`、`tool_execution_end` 与 `message_end` 立即保存；历史记录由 Web 依次使用 finishedAt、startedAt 与 run.createdAt 展示更新时间。记录按目标文件串行写入，使用临时文件与 rename 完成替换。相同父 Session 的相同 tool call 复用已有记录。子 Session 的消息继续使用原生 JSONL，并追加 `pi-ark.subagent-origin` custom entry。配置快照中的 `tools` 字段作为当次委派的记录保留；恢复时的文件与搜索工具由统一启用的工具列表提供。

模型预设由 `apps/server/src/model-presets.ts` 归一化与校验，保存在 `preferences.modelPresets`，包含 `defaultPresetId` 与 `presets`。每个预设包含 `id`、`name` 和 `tiers`；每个档位包含 `id`、`name`、`description`、`model` 与 `thinkingLevel`。`model` 为 `{ provider, id }` 或 `null`，`null` 表示与主会话相同，此时档位不保存 `thinkingLevel`，解析时沿用父 Session 的模型与 thinking level；指定模型的档位必须保存 `thinkingLevel`，解析时用该模型支持的等级校正。没有预设的安装读入内置预设 `inherit`，它只有一个同名档位。Session 选择的预设保存在 `<workspace>/.pi-ark/sessions-meta.json` 的 `modelPreset` 字段，与 cache retention 一样在打开 Session 时载入内存供 snapshot 同步读取；删除 Session 时清除，fork 复制来源 Session 的选择。档位名匹配不区分大小写；未知档位、未知预设和缺少档位参数分别回退到全局默认预设或返回可用档位清单。

状态包括 `queued`、`running`、`completed`、`failed`、`cancelled` 和 `interrupted`。浏览器断开后任务继续执行；父 Session 的 Stop 会停止本次仍在等待的子任务；子任务的 Stop 操作针对该任务。服务加载已有记录时，将遗留的 `queued` 与 `running` 改为 `interrupted`，用户可以再次委派任务。删除操作保留委派记录，并标记父或子 Session 已删除。

Server 自动附加父 Session 最近的 user message 作为来源，并保存引用的分支 entry。显式 Message 引用中的图片通过原始 image content 传入子 Session，相同来源 entry 的图片传递一次，每个任务最多传递 8 张图片与 20 MB 的图片内容。工具在任务全部结束时返回 `status: "settled"` 与完整结果，包括任务状态、结果摘录（最多 4096 bytes 或 200 行）、子 Session link、带历史分支参数的结果 Message link、用量与错误信息；完整正文继续通过 `read_pi_ark_link` 读取。

委派的等待与子任务的生命周期分离。`AgentService.subagentTool` 在 dispatch 内创建 steering gate（`steering-gate.ts`），gate 从 Session 的 `queue_update` 事件观察 steering 队列是否非空，并通过 `isSuppressed` 回调跳过队列重建期间的瞬时事件，该回调接到 handle 的 `rebuildingQueue` 标志；`SubagentService.run` 让任务结算与 gate 的等待同时竞争。父 Session 出现排队的 steering 消息时，工具返回 `status: "running"` 与当前 run 的状态快照，`isError` 为 false，子任务继续执行；父 Session 的 loop 在本次回合结束之后读到这条 steering。执行 control 与工具的 abort 监听保留到任务全部结束，因此 Stop 仍能中止子任务，资源刷新与删除入口仍能看到受管子会话。分离之后任务进度只写入委派记录与 `subagent-state`，不再写入已经返回的 tool result。

分离的结果由 Server 投递回父 Session。`SubagentService` 在分离时按 `${workspace.path}:${parentSessionId}:${toolCallId}` 登记一条 armed 记录，任务结束时取出该记录并交给 `AgentService.deliverDelegationResult()`，同一条记录只交付一次。投递文本以 `[Delegation result]` 开头，正文是 `subagentResult(run, "settled")` 的 JSON 与一句读取 `resultLink` 的提示；父 Session 正在流式输出时以 `streamingBehavior: "steer"` 投递，空闲时以普通 prompt 投递。父 Session 空闲时，投递前把文本登记到 Session runtime 的 steering 投递列表，流式投递由 Session 自己的队列事件补上同样的登记；随后 user `message_end` 写入 `pi-ark.steering` custom entry，Web 因此把这条结果消息放在原委派所在的 run 内。投递前还会检查 Session 是否正在关闭或刷新资源、父 Session 是否已删除、handle 是否仍是当前 runtime 的实例、分离时记录的 runtimeId 是否一致；用户按下 Stop、删除 Session、关闭 Workspace 与服务退出都会先取消该 Session 的 armed 记录。

`subagent_message` 向父 Session 名下正在运行的子 Session 发送一条消息，参数为 `message`、`sessionIds` 与可选的 `mode`。`mode` 为 `steer` 时调用子 Session 的 `steer()`，文本进入子会话的 steering 队列，在下一个回合边界生效；`mode` 为 `interrupt` 时先记录待重发文本，再中止子会话当前一轮，任务执行器在同一 task 记录上以 `[Delegated task update]` 开头的文本重新 prompt 同一个子 Session。每个目标返回 `queued`、`interrupted` 或 `rejected`，`rejected` 的 `reason` 为 `unknown`、`queued`、`finished`、`handled`、`unavailable` 或导致投递失败的异常文本。目标是排队中、已结束或不属于该父 Session 的子 Session 时，该目标被拒绝。

`subagent-state` 向父 Session 与同一父 Session 的所有已连接子 Session 发送关系与状态；snapshot 携带 `subagents`，其中包括 `runs`、可选的 `parentRuns`、可选的 `origin` 与 `managed`。`origin` 指向该子 Session 最近一次委派，`parentRuns` 为该子 Session 的父 Session 的委派记录。Web 按 `sessionId` 合并最新任务，将其用于数量与列表；上方展示 queued/running，底部的 Completed 分组展示其他结束状态。父会话的 runtime 状态复用 App 的 `sessionStatuses`。

子 Session 始终由父 Agent 提交任务。Server 按持久化 `origin` 对用户的交互式 prompt 返回 409，Web 始终隐藏该 Session 的 Composer；运行中的模型修改与会话回退继续返回 409。消息的原始 role 保留在 Session 中，Web 在子会话的角色显示层将 user 标为 `Parent Agent`，将 assistant 标为 `SubAgent`，并沿用原有的角色样式。SessionList 过滤带 `subagentOrigin` 的子 Session，完整的 Session 数据仍供内部链接与父会话标题导航使用。

### Question

父 Session 通过 `question` 与 `question_background` 向用户提问，子 Session 不注册这两个工具。参数与返回形态见 [交互式提问工具](design-question-tool.md)。

`question` 的 `execute` 返回一个等待用户作答的 Promise，`AgentService` 将该 Promise 登记在 Session runtime 的 pending 集合中；用户作答或放弃后 Promise 结算，pi 将结果写成该调用的 tool result，循环继续。工具在 `signal` 中止时返回 `unanswered`，`reason` 为 `aborted`。`question_background` 只登记 pending 并返回编号，不阻塞循环；多个后台问题可以同时待答。

后台问题的答案通过 `session.prompt(..., { streamingBehavior: "steer" })` 作为 user message 投递，文本以 `[问题回答] Q3` 开头并包含问题原文与选项标签。Session 空闲时立即开始新一轮推理；正在运行时作为 steering message 排队，在当前回合的工具调用结束后、下一次 LLM 调用之前生效，并排在 Follow-up 消息之前。用户关闭后台问题时，`AgentService` 从 pending 集合移除该问题并写入 `pi-ark.question-state` custom entry，不向 Agent 发送消息。该 entry 记录 `toolCallId`、`token`、`status`、`reason` 与 `answers`，不进入模型上下文。

阻塞问题的状态从 display projection 推导：toolCall 建立问题组，toolResult 结算问题组。后台问题的待答状态来自 Session runtime；重新打开 Session 时，`AgentService` 从带 `pending` toolResult 的 toolCall 恢复后台问题，跳过已有 `[问题回答] Q3` user message 或最新 `pi-ark.question-state` entry 已关闭的问题。旧版本的 `pi-ark.question-answer` custom message 继续参与问题组结算。创建 Session 时，Server 为遗留的、没有结果的提问 toolCall 补写 `unanswered` tool result。用户发送新 message、Stop 与会话回滚只结算阻塞问题；会话删除结算全部问题。

HTTP routes `POST /api/workspaces/:workspaceId/sessions/:sessionId/questions/:toolCallId/answer` 与 `.../dismiss` 提供答案与放弃入口；Agent WebSocket 对应 `answer-question` 与 `dismiss-question` 命令。已结算的问题返回 409。Snapshot 携带 `questions`（阻塞问题组）、`backgroundQuestions`（待答后台问题组）与 `waitingForAnswer`（仅阻塞问题），Session status 同步携带 `waitingForAnswer`。

### Tool approval

`AgentService` 通过 `createWorkspaceResourceLoader({ extensionFactories })` 为每个 Session 注册删除审批扩展（`createDeleteApprovalExtension`）。扩展监听 pi 的 `tool_call` 事件，只处理 `bash`，用 `detectDeleteCommand()` 检查命令中的删除命令，再读取该 Workspace 的有效审批配置。有效配置优先使用 `<workspace>/.pi-ark/settings.json` 的 `approvals`，没有覆盖时使用 `PI_ARK_HOME/config.json` 的 `preferences.approvals`。模式为 `off` 时放行；模式为 `deny` 时直接返回 `{ block: true, reason }`，不登记 pending 审批，`reason` 包含用户可编辑的反馈文本与命令；模式为 `on` 时扩展调用 `AgentService.requestDeleteApproval()` 并等待 Promise。批准时扩展返回 `undefined`，拒绝时返回 `{ block: true, reason }`，pi 将 `reason` 写成该调用的错误 tool result。

`requestDeleteApproval()` 把待审批项登记在 Session runtime 的 `pendingApprovals`，键为随机 `approvalId`。子 Session 的待审批项登记在父 Session 的 runtime，`SubagentStore.findTask()` 提供父 Session ID、`subagent` 工具调用 ID 与任务标题；审批卡片因此显示在父 Session，并带上子 Session 链接。`finishApproval()` 结算 Promise 并重新发送 snapshot。会话 Stop、删除与回滚分别把待审批项结算为 `aborted`、`deleted` 与 `rollback`，工具调用的中止信号同样结算为 `aborted`。

HTTP routes `GET/PUT /api/workspaces/:workspaceId/approvals` 读取与保存 Workspace 覆盖；`PUT /api/settings/approvals` 保存全局模式与自动拒绝文本。`POST /api/workspaces/:workspaceId/sessions/:sessionId/approvals/:approvalId/approve` 与 `.../deny` 提供决策入口；Agent WebSocket 对应 `approve-tool` 与 `deny-tool` 命令。已结算的审批返回 409。Snapshot 携带 `approvals` 与 `waitingForApproval`，历史分支视图不返回审批，Session status 同步携带 `waitingForApproval`。自动拒绝不产生 pending 审批。识别范围、审批状态字段与界面行为见 [删除指令审批](design-tool-approval.md)。

### Pi-Ark link 读取工具

`AgentService` 接收当前 `WorkspaceService` registry，并在创建和恢复 AgentSession 时通过 `createAgentSession({ customTools })` 注册 `read_pi_ark_link`。显式 `tools` 列表在父子 Session 中均包含该名称，并统一启用文件与搜索工具（`read`、`bash`、`edit`、`write`、`ls`、`grep` 和 `find`）与 `webfetch`。Global effective system prompt preview 使用相同的文件与搜索工具和自带工具定义。工具提供 `description`、`promptSnippet` 和 `promptGuidelines`，引导 Agent 使用工具读取用户提供的内部链接。

`internal-links.ts` 是独立于浏览器环境的链接模块，Web 的 `permalinks.ts` 直接复用该模块。工具支持 `pi-ark://workspace/<workspace-id>`、其后的 `/session/<session-id>`，以及 `/message/<message-id>`。Web 的 Session link 对话框继续接受 Session 和 Message link。短 Message ID 与旧数字目标共用 `session-display.ts` 的定位函数；数字目标按完整活动分支的 display position 解析，返回值中的链接使用短 Message ID。

`SessionReader` 按 registry 取得 Workspace。目标 Session 已有 runtime 时，reader 读取该 runtime 的 SessionManager，以保留当前活动 leaf。其他目标使用 `SessionManager.findById()` 查找实际文件，再通过 `parseSessionEntries()` 和 `SessionManager.inMemory(cwd, undefined, entries)` 加载。旧格式的迁移在内存中完成。读取过程保持目标文件和运行状态，并且不会创建目标 AgentSession。工具采用与 Web 相同的完整 display projection，包含 compact 之前的消息及 summary。

参数和返回行为如下：

| 参数 | 行为 |
|---|---|
| `link` | Workspace、Session 或 Message 内部链接 |
| `context` | Message 目标前后的消息数量，默认为 0，范围为 0–20 |
| `start` | Workspace 的 Session 列表位置，或 Session 的 display message 位置，从 1 开始 |
| `limit` | Workspace 或 Session 的分页数量，默认为 20，范围为 1–100；Session 省略 `start` 时返回末尾一页 |
| `offset` | Message 正文的 UTF-16 字符位置，默认为 0；使用返回的 `nextContentOffset` 继续读取 |
| `leafEntryId` | 可选的历史分支 entry，也可以通过内部链接的同名 query 提供；使用 `getBranch(leafEntryId)` 构建 display projection |

成功结果以 JSON text 和符合 `outputSchema` 的 `structuredContent` 返回。结果包含 Workspace、Session、target、messages 或 Session 摘要、pagination 和 `truncated`。每条消息包含短 Message ID、source entry ID、当前 display position、内部链接、role、timestamp 和可用的 model 或 tool 信息。正文按顺序保留文本、reasoning、tool call arguments、tool result 和 summary；图片表示为 MIME type 占位说明。消息的 `contentOffset`、`totalContentCharacters` 和 `nextContentOffset` 支持完整续读。

单次序列化的结果最多为 48 KiB。Message 加前后文时优先为目标分配正文空间，结果仍按 display position 排列。部分消息提供 `nextContentOffset`；`pagination.nextStart` 指向后续条目，调用方使用 Session 或 Workspace link 继续分页。`INVALID_LINK`、`UNKNOWN_WORKSPACE`、`UNKNOWN_SESSION`、`MESSAGE_NOT_FOUND`、`INVALID_ARGUMENT`、`PAGE_OUT_OF_RANGE` 和 `CONTENT_OUT_OF_RANGE` 区分链接与读取错误。工具支持 AbortSignal，并声明读取性质的 annotations。

链接参数与工具参数中的 `leafEntryId` 需要一致。返回的 Session 信息包含所选的 `leafEntryId`，指定分支时返回的链接也携带该参数。`BRANCH_NOT_FOUND` 表示指定 entry 已不存在。历史读取保持当前活动 leaf。

### 网页抓取工具

`AgentService` 在创建和恢复 AgentSession 时通过 `createAgentSession({ customTools })` 注册 `webfetch`，父子 Session 都在 `tools` 列表中启用它。工具接收 `url`、`format` 和 `timeout` 参数，发起 HTTP 请求并跟随重定向。

- `format` 取 `markdown` 或 `raw`。HTML 响应在 `markdown` 下转换成 Markdown，脚本、样式、模板与 svg 内容在转换前移除；JSON、XML 与纯文本按原样返回。
- 响应体上限为 5 MiB，超出时截断并在结果末尾标注被截断。`details` 与 `structuredContent` 返回最终 URL、状态码、content type、字节数与 `truncated`。
- 默认超时 30 秒，最大 120 秒。工具信号与超时都会中断请求。
- 状态码不为 2xx 时抛出带状态码与正文片段的错误；非文本响应抛出 `Unsupported content type`；只接受 `http` 与 `https`。
- 文本编码读取 `content-type` 的 charset，无法解码时回退 UTF-8。
- 工具声明只读 annotations，允许并行执行。说明里要求需要 JavaScript 渲染、登录、点击或截图的页面改用浏览器工具。

### 文件搜索缓存

Composer 的文件补全调用 `FileSearchIndex.search()`。每个 Workspace 在内存中保存一份文件路径清单，首次查询时构建，之后五分钟内复用，`refresh=1` 强制重建。

- 构建顺序：`rg --files`、`git ls-files --cached --others --exclude-standard`、受限目录遍历。
- 受限遍历跳过 `.git`、`node_modules`、`.venv`、`_venv` 和 `__pycache__`，最多保留 60000 条，超时 15 秒。
- 结果按路径打分排序，得分规则依次为文件名完全匹配、文件名前缀、文件名包含、路径前缀、路径包含、子序列匹配。
- 空关键词返回层级最浅的文件，用于刚输入 `@` 时展示候选。
- 返回内容包含 `matches`、`total`、`truncated`、`source`、`builtAt` 与 `cached`，`source` 取 `rg`、`git` 或 `walk`。

### Session automation

普通 Session 在 `agent_settled`（`aborted` 为 false）后启动检查点任务。`AgentService` 从当前 branch 的 display projection 计算检查点编号（user message 条数，不包含 steering message），组装 `AutomationTarget`：Session 当前模型、前三条 user message 与最近一条 assistant 文本、`applyName` 与 `groupsChanged` 回调。`SessionAutomationService` 按 Session 串行排队，异步执行，不改变 Session 运行状态。

检查点任务读取 `preferences.sessionAutomation` 和 Session metadata。命名条件：开关开启、检查点编号在 1 到 3、`nameSource` 不为 `user`、该编号未在 `autoNameTurns` 中。分组条件：开关开启、编号在 1 到 3、`groups` 为空、Workspace 至少有一个 group、编号未在 `autoGroupTurns` 中。

模型请求通过 `SettingsService.modelRuntime.completeSimple()` 发出，`maxTokens` 为 128，不设置 `reasoning`，超时 20 秒。辅助模型从 `preferences.sessionAutomation.utilityModel` 解析，值为空或模型不存在时使用 Session 当前模型。请求上下文由 `handle.session.systemPrompt` 与 `buildSessionContext()` 的消息组成，消息经 `convertToLlm()` 转换后发送。命名指令来自设置，分组指令固定；两者都作为一条额外的 user message 追加在上下文末尾，只存在于本次请求，不写入 Session。

命名结果经 `parseSessionTitle()` 规范化后调用 `handle.session.setSessionName()`，触发 `session_info_changed`。分组结果经 `matchSessionGroup()` 匹配已有 group 名称后写入 Session metadata。结果应用前重新读取设置与 metadata：开关已关闭、用户已改名或 group 已变更时丢弃对应结果。检查点编号无论成败都写入 `autoNameTurns` 或 `autoGroupTurns`；Rollback 截短分支后，下一次检查点删除大于当前编号的记录。

`POST /api/workspaces/:workspaceId/sessions/:sessionId/autoname` 调用 `AgentService.autoName()`，直接执行一次命名请求，忽略开关与 `nameSource`，不写入检查点记录。

### Session automation 的空闲压缩

`AgentService` 通过独立的 `IDLE_COMPACTION_SWEEP_MS`（60 秒）定时器扫描全部 Workspace，定时器用 `unref()` 注册。每轮扫描读取 `preferences.sessionAutomation.idleCompact`；开关关闭时该轮扫描结束。候选过滤由 `session-idle-compaction.ts` 的 `isIdleCompactionCandidate()` 完成：Session 需要有 message、未归档、不是 Subagent Session、`idleCompactActivityAt` 不同于当前活动时间，并且不在 30 分钟（`IDLE_COMPACTION_ERROR_BACKOFF_MS`）的失败等待期内。空闲时间取自 `readSessionList()` 的 `modified`，窗口为 `minutes <= 空闲时间 < maxMinutes`。

打开 runtime 之后，`shouldIdleCompactSession()` 检查空闲窗口与 handle 的活动状态，包含 `isIdle`、`isCompacting`、`isBashRunning`、runtime state、`activeOperations`、queue、`pendingMessageCount`、待答 question、待办 approval、subagent 工作、closing 与资源刷新。判定在 `withRuntimeOperation()` 内重复执行，operation 内的判定把本次操作从 `activeOperations` 中扣除，因此同时存在的其他操作会阻止压缩。压缩期间 `activeOperations` 为 1，空闲回收的判定因此不通过。

加载中的 Session 就地压缩并保持加载；扫描打开的 Session 在压缩尝试产生 `compacted`、`nothing` 或 `error` 结果之后通过 `teardownHandle(handle, { closeReason: "Idle compaction" })` 释放，operation 内判定为 `skipped` 时 runtime 保持加载。释放登记在 `evictions` 中，期间到达的打开请求等待该释放。压缩调用与 `/compact` 共用的 `compactSessionRuntime()`，因此同样记录 Session activity、`COMPACTION_TIMING_TYPE` 耗时、update revision 与 snapshot，使用 Session 当前的模型，并且不携带自定义指令。

`hasMessagesAfterCompaction()` 在压缩前检查活动分支：最后一个 `compaction` entry 之后没有 `message` entry 时，本次尝试记为 `nothing` 并写入尝试标记。尝试标记保存在 `<workspace>/.pi-ark/sessions-meta.json` 的 `idleCompactActivityAt` 字段，值为尝试时的最后一条 message 活动时间（ISO 时间）；活动时间未变化的 Session 在后续窗口与进程重启后都不再打开。压缩意外失败时不写标记，进程内记录 30 分钟等待期。

每次尝试输出以 `[idle-compaction]` 开头的结构化日志，字段为 `workspaceId`、`sessionId`、`idleMs`、`outcome`（`compacted`、`nothing` 或 `error`）与可选的 `detail`，成功压缩时附加 `tokensBefore` 与 `estimatedTokensAfter`。`dispose()` 清除空闲压缩的定时器、中止进行中的压缩，并等待扫描在 Workspace 与 Session 之间结束。详见 [Session 空闲压缩设计](design-idle-compaction.md)。

### Snapshot

连接成功后，Server 立即发送 snapshot。Snapshot message 来源是当前活动 branch 的 display projection；每条持久化 message 附加短 Message ID 和 source entry ID，assistant message 还附加 model context window。普通连接从最新约 100 条 messages 所在的 turn boundary 开始发送。带 `message` query 的 permalink 连接从包含目标 Message ID 的页面开始发送；带 `start` query 的缓存恢复连接从浏览器已经加载的全局 offset 开始发送。连接后的首次 snapshot、分页后的 snapshot 与 resource reload 后的 snapshot 包含完整 display window；带 `stream=2` query 的连接在运行期间接收的后续权威 snapshot 通常只包含自上次投递以来新增或移除的 messages，并用 `messageSliceOffset` 标明本次 slice 的全局起点。Rollback 与 restore 对 `stream=2` 客户端优先发送尾部 patch，见 [Rollback 与 Restore](#rollback-与-restore)。连接未带 `stream=2` 时，Server 按旧协议发送完整 display window 和携带完整 partial message 的 `message_update`，因此服务更新前进行的旧页面继续正常工作。若连接建立时 Session 正在生成回复，Server 在初始 snapshot 之后补发一次携带完整 partial message 的 `message_start`，使新连接补齐已经生成的内容，随后继续接收增量 `message_update`。

Snapshot 包含以下状态：

- Session ID 和名称。
- 当前 client display window 的 messages。
- `messageNumberOffset`、`totalDisplayMessages`、`targetMessageId` 和 `hasEarlierMessages`。
- Streaming 和 idle 状态。
- `subagents` 的任务关系与状态，以及可选的历史分支 `leafEntryId`。
- 当前 model、thinking level 和 prompt cache retention。
- 可用 thinking levels。
- Queue。
- `activity`：当前或最近的 reload、compact 操作状态。
- `questions`、`backgroundQuestions` 与 `waitingForAnswer`。
- Rollback 和 restore 状态。
- `modelSpeed`：最近模型请求的速率窗口与模型调用总耗时。
- Session statistics。

首次打开且浏览器没有缓存时，Web 将首个 snapshot 作为加载完成依据。Socket open 只表示连接成功。App 在加载 Workspace 前初始化 Session cache，因此 Chat 首次渲染可以同步取得缓存内容。切回最近查看的 Session 时，Web 先显示最多 50 个 Session 的 IndexedDB LRU snapshot，再连接 Server，并以权威 snapshot 更新 cache。每个 Workspace 的 Session 列表也保存在同一 cache 中：刷新页面或切换 Workspace 后先用缓存列表渲染并选择 Session，Server 返回最新列表后替换。

同一模块以 `usedAt` 维护最多 50 个 Session 的 snapshot 与 UI state，以及最多 100 个 Workspace 的 Session 列表，并将这些数据保存到 IndexedDB；同一个数据库还保存文件路径确认结果。`getSessionCacheSummary` 按记录内容计算缓存占用的字节数，Settings 使用该数值显示存储大小。UI state 包括 composer draft、待发送 attachments 和 conversation disclosures。Disclosure key 使用 source entry ID、tool call ID 或 run 中首条 source entry ID，因此 Server snapshot 更新和 earlier-message pagination 不改变该 identity。Attachments 以 Blob 保存，加载 cache 时重建 preview object URL；Session 删除、清理或 UI cache 淘汰时释放对应 URL。数据库名称包含 Pi-Ark base path 与登录 username，实例和账号之间不共享 cache。写入先在内存生效，再以 250 ms debounce 保存；`pagehide` 与 document hidden 时执行 flush。IndexedDB 不可用时，cache 退回当前页面内存。Session snapshot 只包含当前页约 100 条 display message，按当前实测的页面体积（约 0.5 至 1.6 MiB）估算，50 个 Session 的 snapshot 约占 25 至 80 MiB IndexedDB 空间。Settings → Maintenance 的 Clear browser cache 清空内存与当前实例和账号的 stores；Session JSONL 与 Settings 保持不变。

`SessionPrefetcher` 读取每秒轮询得到的 Session runtime 状态，为 `running` 状态的 Session 各建立一条 `/ws/agent/:workspaceId/:sessionId?snapshotsOnly=1` 连接，并跳过当前正在查看的 Session 与 document hidden 期间。初始 snapshot 与 Server 后续产生的权威 snapshot 写入同一 Session cache；增量 snapshot 按 `messageSliceOffset` 合并到已缓存内容，连接中断后等待 3 秒再重连，最多同时保持 6 条连接。该连接不接收 `agent-event`、`queue-state`、`subagent-state` 与 `notice`，因此不复制流式 event 流量。

App 在当前页面内按 Workspace 记录最后查看的 Session。切换 Workspace 时，Session 选择顺序是 URL 指定的 Session、该 Workspace 上次查看的 Session、第一个未归档的普通 Session，选中结果写回 URL。Session 列表与产生它的 Workspace ID 一起保存，请求完成前主内容区显示 Loading sessions，侧栏不渲染上一个 Workspace 的 Session，也不显示空会话提示。切换 Workspace 时，旧 Workspace 尚未返回的列表响应会被丢弃。

App 同时按 Workspace 记录一个尚未发送 message 的新 Session。再次点击 New session 时，如果该 Session 仍出现在最近一次 `session-statuses` 响应的 ID 列表中，App 直接打开它，Composer 从 Session UI cache 恢复草稿。该 Session 产生首条 message 而进入 Session 列表后，记录被清除；记录失效时，New session 新建 Session 并把旧缓存键下的草稿文本复制到新 Session。判断使用每次响应的 ID 列表，已合并的状态 map 保留历史条目，不用于该判断。

### Streaming events

AgentSession subscription 将 pi events 通过 `agent-event` 转发给所有 clients。Server 为每个 assistant 请求记录请求开始时间（assistant message 的 `timestamp`）、首个输出片段到达时间和最后一次输出时间；`message_end` 到达后使用 provider 报告的 output token 与 assistant message 的 `durationMs` 结算该请求：首个输出 token 之前的部分计入 `inputMs`，之后的部分计入 `outputMs`；`durationMs` 只覆盖模型请求本身，因此两段累计耗时都不含工具执行、等待和空闲阶段。速率窗口保留最近 5 次完成的请求，首字延迟取中位数，输出速率取窗口内输出 token 总数除以生成时长总和；流式期间的 `tokensPerSecond` 用 `estimateTokens()` 估算部分输出。Server 在流式期间以最多每 250 ms 一次的 `model-speed` 消息发送窗口值，请求结束后的权威 snapshot 携带最终值。Web 使用 message start/update/end 更新流式内容，并从 agent start 到 agent settled 保持 active run 状态。pi 的 `message_update` 携带截至当前的完整 partial message，Server 对 `stream=2` 连接将它压缩为 `message_update` event 的 `kind`、`contentIndex`、`delta` 或完成后的 `content`/`toolCall`，只转发新增的 text/thinking 片段与完成的 tool call；tool argument 的 delta 不转发，由 Web 按 `contentIndex` 拼接到当前 assistant message。未带 `stream=2` 的连接继续接收完整的 `message_update` event。assistant message 的 `stopReason` 为 `error` 时，Web 渲染 Session 中保存的 `errorMessage`；折叠 run 的 warning 使用同一字段显示中断原因。`auto_retry_start` 与 `auto_retry_end` 更新 conversation 中的重试提示和 header status，这些提示不写入 Session。pi 在 public `message_end` listener 返回后将 completed message 写入 SessionManager，因此 Server 在下一次 task 中调度 message end、agent settled、session info changed 和 compaction end 后的权威 snapshot。该时序使 snapshot 包含刚完成持久化的 message。Server 为每个 client 保留 display window 起点与已投递的 message 数量，并只发送上次投递之后新增的 projection slice，rollback 在可行时用 slice 截短客户端已经收到的尾部；Agent runtime 继续使用 pi 的 compaction-aware Session projection 生成后续模型上下文。

### Sidebar Session status

`GET /api/workspaces/:workspaceId/session-statuses` 只读取当前 Server process 中已经打开的 AgentHandle，不扫描 Session JSONL。Web 每秒读取每个 Workspace 的该轻量状态列表，按 Workspace 合并后把 `running` 状态的条数显示为该 Workspace 行右侧的带圈数字；Appearance 的 Working session count 关闭时侧栏不渲染该数字。每条状态包含 `ready`、`running` 或 `error`、表示当前 AgentHandle 的 `runtimeId`、单调递增的 `statusRevision`、完成态使用的 `updateRevision`，以及可选的 error message。

`agent_start` 将状态切换为 `running`。`agent_end` 只记录最终且不再 retry 的 assistant error；`agent_settled` 才将状态切换为 `ready` 或 `error`，因此单条 `message_end` 不会提前结束 spinner。Aborted run 返回 `ready`，但不递增 `updateRevision`。Prompt 在 Agent run 建立前直接失败时，Server 立即进入 `error` 并递增 completed update revision。

Web 的 `SessionStatusView` 使用 `viewedUpdateRevision` 保存当前浏览器已经查看的更新序号，并以 `state === "ready" && updateRevision > viewedUpdateRevision` 计算 unread output。首次收到已有 completed revision 且处于 Ready 的 Session 时，Web 也会显示尚未查看的输出。Running 和 Error 期间暂时隐藏 unread，未查看的更新序号继续保留，回到 Ready 后恢复对应的提示。浏览器在可见的 Agent 页面查看该 Session 时，将当时的 `updateRevision` 确认为已查看序号。Web 根据同一个 `runtimeId` 下的 `statusRevision` 和 `updateRevision` 筛选 response，较旧的响应会保留当前状态与查看进度。浏览器在 localStorage 中按实例、登录账号和 Workspace 保存已查看序号，首次合并状态时恢复与当前 `runtimeId` 匹配的记录。AgentHandle 重新创建后使用新的 `runtimeId`，之前的查看序号不会影响新输出的判断。Error 由 Server runtime state 决定，下一次 Agent run 会更新该状态。

当前 Agent runtime 没有面向 Web 的显式 question lifecycle、question event 或 answer API。Sidebar Question indicator 作为计划能力保留；后续需要先定义 runtime question state 与 answer transport，再加入状态优先级和图标。

SessionList 将每个 Session 渲染为高度 32 px 的单行 row，标题使用 ellipsis，更新时间通过 `title` attribute 格式化为 `Last Updated: yyyy-mm-dd hh:mm:ss`。Sessions header 的操作顺序是 archive visibility、internal link、create group 和 create Session。原 create-group toolbar 改为 Notebook 入口；App 将 `notebook` 保存为 URL page，并在主内容区 lazy-load Notebook component。

### Prompt 与 attachments

WebSocket prompt 可以包含文字和 base64 attachments。Attachment service 执行文件数量、单文件大小和总大小检查，然后保存到 Session attachment directory。

Prompt 文字追加保存后的文件名和绝对路径。支持的图片同时作为 pi image content 发送；普通附件通过路径供 Agent tools 使用。

Session idle 时调用 `session.prompt()`。Session streaming 时，Pi-Ark 将新 message 记录为 Follow-up queue item，立即广播轻量 `queue-state`，再调用 `session.followUp()`。Web 在两种状态下都显示 Send 与 Stop；idle 状态的 Stop 为 disabled，streaming 状态的 Send 使用 Follow-up 语义。Web 在发送 active prompt 前创建本地 Scheduling row；该 row 使用 match text 和预期 occurrence count 与后续 Server `queue-state` 对账，避免相同 Follow-up text 导致提前移除。Attachments 的浏览器编码与 Server 保存仍在 Queue 确认之前执行。

### Queue

Runtime 启动时，Pi-Ark 从 pi 的 steering/follow-up queues 建立带随机 ID 的 UI metadata。Queue update event 会按 mode 和 text 复用已有 ID。每次 Queue 权威状态变化都会递增 `queueRevision`，并通过轻量 `queue-state` 发送 Queue items；该 event 不清除 display projection cache，也不生成 conversation snapshot。Web 的 Scheduling row 不写入 Server queue metadata；对应权威 item 出现在 `queue-state` 后，Web 移除本地 row。WebSocket send、Server error 或连接失败会将对应本地 row 标记为 Failed。

pi public API 提供追加和整体清空，没有单 item mode、删除或排序方法。重新排序、切换 mode、取回编辑或合并 Follow-up 时，AgentService 先修改 Pi-Ark queue metadata，递增 queue rebuild version，并立即广播带 `confirmedOperationId` 的 `queue-state`。Web 将本地 optimistic operation 叠加在最后一份权威 Queue 上；对应 operation ID 被 Server 确认后移除 optimistic layer。HTTP response 也返回 Queue items、revision 和 operation ID；失败时 Web 移除 optimistic operation，Server 则从 pi 当前 Queue 恢复 metadata 并广播更高 revision 的状态。

Queue rebuild 执行以下过程：

1. 复制当前目标 Queue 与 rebuild version。
2. `clearQueue()`。
3. 按新顺序重新提交 Steering items。
4. 按新顺序重新提交 Follow-up items。
5. 如果 rebuild 期间 version 已变化，则使用最新目标 Queue 再执行一轮。
6. version 未变化时，从 pi Queue 重新同步 metadata，并广播最终 `queue-state`。

同一个 Session 同时只运行一个共享的 rebuild promise。快速连续操作可以修改目标 Queue，并共用当前 rebuild；Server 不再返回 Queue update in progress。该流程保留 Pi-Ark queue item 中的 image content。取回编辑会 optimistic 地移除指定 item，并在 response 到达后将 text 放回 composer；Web 在 composer 已有文字或 attachments 时先显示覆盖确认。合并 Follow-up 会 optimistic 地按照当前 Follow-up 顺序使用两个换行符连接 text；Server rebuild 同时连接对应 image content。

### Fork

Fork 使用单独打开的 SessionManager，并调用 `createBranchedSession(entryId)`。Target 必须是当前 active branch 上已经持久化的 assistant entry。Fork 不要求当前 AgentSession idle，因此 AI working 时可以从更早的已完成 assistant output 创建分支；尚未持久化的流式 output 没有 source entry ID，也不会提供 Fork action。该操作不会移动当前 Session 的活动 leaf，也不会中止原 Session 的 Agent run。新 Session 建立后，AgentService 复制源 Session metadata 中的 `groups`，浏览器设置名称并切换到新分支。

### Rollback 与 Restore

可回退状态要求 Session idle、queue 为空、没有待回送的分离委派结果，并且活动 leaf 不是已有 rollback marker。AgentService 在当前 branch 中查找最后一条 user entry，并优先使用该 entry 后最后一个完成的 assistant output 作为 rollback target；如果 response settled 后仍缺少最终 assistant output，则使用该 turn 最后的 assistant/tool message 作为 fallback target。

Rollback 将 SessionManager 移动到 user entry 的 parent，并追加 `pi-ark.rollback` custom entry。Marker 保存以下数据：

- rollback target ID。
- 原分支 leaf ID。
- 原 user message text。

`navigateTree()` 已经刷新 finalized context；只有 `manager.resetLeaf()` 分支在移动 leaf 后调用 `refreshContext()`。每次 rollback 或 restore 构建一次 display projection，并把同一份 projection 用于恢复 background questions 与生成 snapshot；`snapshotQuestions()` 将 question groups 缓存到 AgentHandle，`invalidateDisplay()` 在 projection 失效时同时清除 `displayMessages` 与 `displayQuestions`。

Rollback 调用 `sendSnapshot(..., { full: false, trim: true })`，restore 调用 `sendSnapshot(..., { full: false })`。`client.start` 与 `client.delivered` 分别保存客户端 window 起点与已投递终点。对 `stream=2` 客户端，rollback 的尾部 patch 把 `messages` 设为空数组，`messageSliceOffset` 等于新的 `totalDisplayMessages`；Web 的 `mergeAgentSnapshot()` 保留 slice 之前的 messages，并丢弃被回滚 turn 的尾部。对同一类客户端，restore patch 的 `messageSliceOffset` 等于 `client.delivered`，`messages` 包含这个位置之后恢复的 messages。Legacy 客户端与历史分支客户端（`leafEntryId`）接收完整 display window。客户端 window 起点大于 0，且新的 total 小于或等于该起点时，Server 也发送完整 display window；`client.delivered` 未记录或小于客户端 window 起点时，或 restore 的 `client.delivered` 超过新的 total 时，Server 同样发送完整 display window。只有 rollback 的 patch 可以缩小客户端尾部；其他操作使 projection 缩小时，Server 发送完整 display window。在带 `messageSliceOffset` 的合并中，新的 total 小于当前视图的 total 时，`mergeAgentSnapshot()` 丢弃落在新 total 之后的 partial streaming message。

Snapshot 根据活动 leaf 暴露 rollback state。接收 snapshot 时，Web 在 composer 为空或仍保存同一份 rollback draft 时应用 draft，用户已经输入的其他文字保持不变；当前页面确认的 Rollback 用 user text 替换 composer 的当前内容。同一个 marker 的 draft 应用一次。Server 拒绝替代 prompt 且 marker 仍然有效时，Web 把发送的文本放回空 composer，Restore message 随仍携带该 marker 的权威 snapshot 恢复显示。Restore 移动回保存的 leaf，并追加 `pi-ark.rollback-restored` marker。发送成功后 composer 保持为空，rollback marker 不再是活动 leaf，restore 入口随之失效。

### Delete 与 shutdown

Delete 会清空 queue、中止运行中的 Agent、释放 subscription 和 runtime、关闭 clients，并删除 JSONL、Session attachment directory 和 metadata。删除入口先取消该 Session 待回送的分离委派结果，并把相关委派记录标记为已删除。delete、Workspace close、进程退出和空闲回收使用同一个 `teardownHandle()` 序列，见[空闲 Session 回收](#空闲-session-回收)。

Server shutdown 会依次清空所有 queue、中止 active Agent、释放 runtime 并关闭 WebSocket clients。

## Conversation projection

Server 使用 `SessionManager.getBranch()` 读取当前活动 branch 的完整 entry path，并通过 `sessionEntryToContextMessages()` 转换可显示 entry。该 display projection 保留 compact 前的原始 user、assistant 和 tool messages，并将每个 compaction entry 转换为一条 `compactionSummary` message。Compaction display message 还包含 `compaction`，其中包含 `tokensAfter`、`systemPromptTokens`、`summaryTokens`、`retainedTokens`、`durationMs`、`reason`、`summarizerInputTokens` 和 `summarizerOutputTokens`。Server 使用 `buildSessionProjection(entries, compactionEntryId, byId)` 重建该次压缩当时的上下文，再通过 SDK 的 `getCurrentSystemMessage()` 与 `estimateTokens()` 计算各组成；原生 entry 的 `tokensBefore` 与 `usage` 提供压缩前及摘要生成时的用量。Server 以 `performance.now()` 测量 `compaction_start` 到成功 `compaction_end` 的耗时，并通过 `appendCustomEntry()` 追加 `pi-ark.compaction-timing`，其 data 包含 `compactionEntryId`、`durationMs` 和 `reason`。压缩结束后调度权威 snapshot。System message 与 `display: false` 的 custom message 不进入 Web snapshot。AgentHandle 缓存该 display projection，Session message/tree 变化时清除 cache。pi JSONL 和 Agent runtime 的 compaction-aware context 保持原样。

Web 将 `/compact` 识别为命令并发送 `compact`，不把它作为 prompt 交给模型；命令可以携带 `instructions`，作为摘要的补充要求。AgentService 在 Session 空闲时调用 `AgentSession.compact()`，使用 Session 当前的 model 生成摘要；Session 正在运行或正在压缩时返回 409。压缩使用已有的 `compaction_start` 与 `compaction_end` 事件转发流程，并在完成后递增 update revision、调度一次权威 snapshot。

AgentHandle 持有 `activity`，记录 reload 与 compact 的 `kind`、`status`、`startedAt`、`finishedAt`、`durationMs` 和错误详情。compact 在开始时写入 running；成功 `compaction_end` 带 result 时清除 activity，由持久化的 Compact message 作为最终记录；失败、取消或 aborted 时保留 error activity 与原因。reload 在 `AgentService.reloadSessionResources()` 开始前写入 running，成功后写为 done 并保留，失败时写为 error。`submitPrompt()` 清除已完成或失败的 activity。Snapshot 携带 `activity`，Web 在 conversation 末尾显示同一条进度行；运行中带 spinner，完成后原地更新为结果或 Compact 行。该状态保存在 Session runtime，不写入 pi JSONL。

Server 默认向每个 WebSocket client 发送最新约 100 条 messages。分页起点向前对齐到 user、compaction summary 或 branch summary 边界，避免从一个 turn 的 assistant/tool result 中间开始。Snapshot 使用 `messageNumberOffset` 保存当前 display window 之前的 message 数量，使用 `messageSliceOffset` 保存本次 slice 的全局起点，并使用 `totalDisplayMessages` 保存完整 projection 数量。完整 snapshot 省略 `messageSliceOffset`，Web 用它替换当前列表；带 `messageSliceOffset` 的增量 snapshot 由 Web 保留该位置之前的 messages，并拼接 snapshot 携带的 messages。这些 numeric fields 只服务于分页与增量投递。

Rollback 与 restore 使用同一套增量投递机制传输尾部变化。Rollback patch 的 `messageSliceOffset` 等于新的 `totalDisplayMessages`，`messages` 为空；restore patch 的 `messageSliceOffset` 等于 `client.delivered`，`messages` 为恢复的尾部。Web 的 `mergeAgentSnapshot()` 保留 slice 之前的 messages，丢弃被回滚的尾部，并把 restore 的 messages 拼接到已有内容之后。两种 patch 只传输尾部变化，messages payload 不再随完整 display window 增长。Legacy 客户端与历史分支客户端（`leafEntryId`）接收完整 display window。客户端 window 起点大于 0，且新的 total 小于或等于该起点时，Server 也发送完整 display window；`client.delivered` 未记录或小于 window 起点时，或 restore 的 `client.delivered` 超过新的 total 时，Server 同样发送完整 display window。只有 rollback 的 patch 可以缩小客户端尾部，其他操作使 projection 缩小时同样发送完整 window。

每条持久化 projection message 还包含七字符短 `messageId`，格式为 `m` 加六位小写 base36。Server 使用 Session ID 生成 31-bit 奇数 multiplier 与 offset，再对 source entry 在 append-only Session entries 中的固定位置执行一一映射，因此同一 Session 中的 ID 不重复，并且新增 entry 不会改变已有 ID。Session source entry 上限是 10000000，达到上限后新的 prompt 返回错误。点击 Show earlier messages 后，Web 发送 `load-earlier`；Server 将该 client 的 window 起点向前移动一页，并发送扩展后的完整 snapshot。Permalink、sticky User、tool source link 和 target highlighting 使用 `messageId`；Fork 与 Rollback 继续使用 pi source entry ID。

`buildConversationSegments()` 只以 user message 划分 turn；compaction summary、branch summary、assistant message 与 tool result 都保留在当前 AI response 中。每轮 response 的第一个 segment 带 `aiStart` 标记，Web 只在该位置显示一次 AI 头像和 `AI` 标签。分页内容从 response 中间开始时，当前页面中的 response 前缀共同使用一次 `aiStart`。User source message 保留独立的用户头像、`User` 标签、短 Message ID 与操作按钮。每条 User source message 使用包含 header 与 content 的全宽色带；每个 theme 分别提供协调后的 User background、上/下 separator colors 和 User accent color，并保持 User accent 与该 theme 的 AI accent 可区分。色带没有左右 border、圆角或阴影，并延伸到当前 conversation 内容列的左右边界。色带通过上下 separator 及其外侧留白区分相邻内容，并使用左侧、上侧较大的非对称内部 padding。User permalink target 调整上下 separator 与 background，不改变色带外部尺寸。User 与 AI 的 role avatar 和 label 使用更大的尺寸，User 使用独立于 AI accent 的颜色。角色 header 与后续 feed 内容使用独立布局，因此头像不会缩进后续内容。含普通 text 或 image 的 assistant source message 在末尾渲染操作行：完成态显示 Copy Markdown、Fork session 和 Info，流式状态显示 Info；只包含 reasoning 和 toolCall 的 source message 不渲染操作行。Info 控制 source information 与 metrics 的显示。

- 没有 tool activity 的 turn 按 source message 和 content block 顺序展示为连续 feed。
- Active turn 将截至最新 tool activity 的连续过程放入带 Running 状态的 run collapse，并在外部保留后续的非工具 assistant output；没有保存状态时，`RunCollapse` 在 active 状态开始时默认展开，其中的 tool details 默认关闭。用户手动改变的 Run、Tool、Reasoning 和 Message Info disclosure 状态写入当前 Session 的 browser cache，并在切换 Session 或刷新页面后恢复。
- 已完成 tool turn 将最后一条非工具 assistant output 之前的过程放入 run collapse；`RunCollapse` 观察 active→completed 转换并自动折叠并更新缓存状态。permalink target 打开时展开对应 details，已保存的折叠状态不会遮挡目标；用户随后可以手动折叠。
- Idle 且缺少最后一条非工具 assistant output 的 tool turn 将全部过程放入 run collapse，并追加 warning segment。

Steering user message 由 pi 的 queue 投递。AgentService 在 `queue_update` 中比较旧 Queue 与新 steering texts，记录被投递的文本；随后的 user `message_end` 匹配该文本，并在 entry 写入后的微任务中追加 `pi-ark.steering` custom entry，data 保存目标 user entry ID。`buildSessionDisplayMessages()` 读取该标记，为对应 user message 加上 `steering: true`。`buildConversationSegments()` 不把 steering user message 当作 turn 边界，而是放进当前 AI response；active run 的 RunCollapse 和 completed run 的折叠 segment 都包含它。该 User 块显示 `Steering` 标签、保留 message link、sticky User 与 Rollback，并且不会触发错误的 Response interrupted。未标记的 user message 仍开始新 turn。

Turn renderer 在 segment 渲染前扫描当前页面的 projection messages，并通过 `toolCall.id` 与 tool result 的 `toolCallId` 建立 call/result 对应关系。Renderer 随后按每条 source message 的 content block 顺序生成 text 与 tool feed items。Text item 处理 text、image 和 reasoning；reasoning 使用较小字号与和普通 text 一致的行高。App 从浏览器 appearance 设置读取 `hideReasoning`，并传给 Chat renderer；启用后 renderer 跳过 thinking block 的 DOM 输出，Server snapshot、Session JSONL 和 model context 保持原内容。tool call 与 result 合并成单行折叠项，tool logo 位于 details summary 内，使展开内容与 details 左边界对齐。Completed 使用中性色；Running、Failed、Result 和 Saved 分别使用 theme 的 warning、danger、info 和 saved colors，并且只改变同一层 details 的 border、logo 与 status text。Tool permalink target 使用 details 内侧的 accent 标识，不增加外层 padding、背景或包围框。每个 theme 分别提供 Run palette 与 Tool palette：Run group 使用该 theme 的 tint surface，Tool row 和 Reasoning 使用更中性的 surface，并具有独立的 open surface 与 border color。Paper 的 Run group 使用低饱和 sage-gray tint，Tool row 使用浅白色；dark themes 和 Snow 使用对应 accent 倾向的外层 Run surface 与更亮的中性 Tool surface。Compact 与 branch summary 也使用 tool feed item。Compact 的收起高度为普通 tool row 的 3 倍，并展示压缩前后的用量、估算的上下文组成和压缩耗时。展开 tool item 后先显示 Call/Result 的消息 link 按钮，整段按钮包含 source Message ID 与复制图标；tooltip 使用 portal 到 document body 的 fixed 浮层。页面不展示短 Message ID；User header、sticky User 与 source link 的 aria-label 和复制链接继续使用该 ID。其后显示 arguments、result 或 summary。`buildToolCallGroups()` 接收 `hideReasoning`，在已配对结果的基础上按可见内容对连续的工具调用分组。开启 Hide reasoning 后，隐藏的 thinking block 和独立的 thinking-only assistant message 会保留在原始消息序列中，其前后的连续调用归入同一分组。可见的 Reasoning、普通正文、图片、Compact、branch summary 与独立结果继续中断分组；包含正文或图片的 message 中的 tool calls 保持原有显示。包含 `subagent` 调用的 message 独立显示，并中断前后的连续调用分组；`subagent` 的 summary 使用普通工具行 2 倍的最小高度。一次委派内的每个任务各渲染一张 tool item。summary 第一行是链接到该任务子 Session 的链接，内部包含分支 logo、`subagent` 文字、任务标题与任务状态；第一行右侧的展开按钮切换该任务的工具输入与结果，按钮点击不跳转。`subagentCallTasks()` 把任务记录上的 `startedAt`、`finishedAt` 与 `updatedAt` 带到卡片数据；任务带有 `startedAt` 时，卡片在任务标题与状态之间渲染浏览器本地 `HH:MM:SS` 启动时刻与时长，`time` 元素的 `title` 保存完整的本地日期与时间。时长来自导出的 `subagentElapsedMs(task, now)`，该函数按调用方传入的 `now` 计算：任务带有 `finishedAt` 时返回 `finishedAt` 与 `startedAt` 之差，只有 `startedAt` 时返回 `now` 与 `startedAt` 之差，缺少 `startedAt` 时返回 `undefined`，卡片据此不渲染这两项。卡片内的 `SubagentRuntime` 组件为 `state` 为 `running` 且带有 `startedAt` 的任务计时，该组件用一条每秒触发的 `window.setInterval` 更新自己的 `now` 状态；任务离开 `running` 或卡片卸载时清除这条 interval，因此每秒刷新只重新渲染这张卡片的计时部分，会话中的其他消息与卡片不参与刷新。Arguments 只显示该任务的输入，Result 只显示该任务的记录；tool result 的锚点只渲染在本次委派的第一张卡片上。子会话链接尚未到达时，第一行使用普通容器。`ToolCallSequence` 按单个 call 计数，默认隐藏较早调用并保留最后 3 个，使用 `show more tool calls (N)` / `show fewer tool calls` 切换，N 是本次展开的隐藏调用数量。分组使用首个 source message 与 call 的稳定标识保存 disclosure；早期 message 或 result 的 permalink target 在首次访问时展开分组。Arguments renderer 按顶层 key 分组，使用 heading 样式显示 key，并在下一行显示格式化 value；嵌套 object/array 使用无 JSON braces 和 quotes 的缩进文本。

每条持久化 source message 继续保留短 Message ID、entry ID 和 permalink anchor。配对的 tool result 不重复渲染，但 tool item 内保留 result anchor。浏览器 permalink 打开外层 run 并高亮对应 source message 或 tool item；`pi-ark://` 是 feed 中提供的 message link copy 格式。Warning segment 是前端显示状态，不写入 pi JSONL，也不分配 Message ID，不参与 Fork 或 Rollback。

Chat header 左侧按 title、rename action、runtime status 排列；title group 不占用剩余宽度，title 使用内容宽度并受 max-width 限制，rename action 与 title 保持 5px 间距。右侧只渲染 context usage 百分比数字和 Session information。Session information panel 保存 Session URL copy 与 conversation width controls。Web 将已知 lifecycle 和操作状态视为普通状态，其余错误文本使用 error status；error status 显示红灯、红色系背景与边框。移动端仅对 status text span 应用省略，status box 保持 visible overflow，使红灯和 halo 不受裁切。移动端 App Grid 使用 `minmax(0, 1fr)`，使 Chat 主列可以缩小到 viewport 宽度，避免 composer toolbar 的 min-content width 扩大整个页面。移动端的 model 下拉箭头以按钮为定位参照，展开菜单以 composer 为定位参照。Conversation 记录用户是否位于底部附近；底部用户继续跟随 event，向上阅读的用户保留当前 scroll position。Web 根据 user feed item top 与 scroll container top 的关系选择 sticky User bar，因此向上和向下滚动都会在 user item 越过顶部时切换。User bar 使用真实高度与等量负 margin 保持布局位置，并使用覆盖整条 bar 的 button 与不透明背景遮住下方内容；展开的 run summary 使用 sticky positioning 显示在该 bar 下方。Composer 和 queue 作为 Chat Grid 的底部行参与布局，conversation 使用剩余高度。

## Settings 与 pi resources

### Pi-Ark agent directory

Pi-Ark 默认使用 `PI_ARK_HOME/pi-agent`。`PI_ARK_AGENT_DIR` 可以覆盖该路径。

首次初始化时，Server 可以从 `PI_ARK_MIGRATE_AGENT_DIR` 或启动前的 `PI_CODING_AGENT_DIR` 复制以下文件：

- `auth.json`
- `settings.json`
- `models.json`
- `models-store.json`

迁移状态写入 `.pi-ark-migration.json`。完成初始化后，Server 将 `PI_CODING_AGENT_DIR` 设置为 Pi-Ark agent directory。

安装器创建 `PI_ARK_AGENT_DIR/secrets`，权限 0700，用于存放 `mcp.json` 中 `!command` 引用的密钥文件。安装过程只创建目录，不写入内容。

### Global settings

SettingsService 使用 pi 的 SettingsManager 和 ModelRuntime。`SettingsService.create()` 调用 `reloadProviderPlugins()`，读取 `PI_ARK_AGENT_DIR/provider-plugins` 下的 Provider 插件与 `provider-instances.json`，对每个有效实例调用 `ModelRuntime.registerProvider(instance.id, createProviderPluginConfig(...))`。实例 id 来自用户输入的渠道名 slug，实例名称作为 Provider 显示名，API key 保存在 `auth.json`。插件缺失或配置无效的实例不注册，诊断保存在 SettingsService 并显示在 Add custom provider 对话框。注册后立即用保存的模型目录回填各实例的模型列表，再在后台请求一次实例目录，因此重启后模型菜单直接可用。Provider 实例进入 Provider 列表、模型偏好、Session 模型接口和模型校验。`POST /api/settings/provider-plugins/reload` 重新读取插件与实例并重新注册，随后重载空闲 Session。

AgentSession 通过 `createAgentSession({ modelRuntime: settings.modelRuntime })` 共用这个 ModelRuntime，Provider 注册、credential 与模型快照在 Settings 和所有 Session 之间一致。`cache-retention.ts` 给 runtime 的 `streamSimple` 附加 `cacheRetention` 请求选项：Session 有覆盖时使用覆盖值，否则使用 `preferences.cacheRetention`；请求已经带值时保持原值，compaction 因此继续发送 `none`。默认值同时写入服务进程的 `PI_CACHE_RETENTION`，pi 的 cache warmer 按这个值计算续期时刻。`createGlobalSettingsManager()` 在 settings 文件没有 `cacheWarming` 时设为 `streaming`：pi `1.5.1` 把默认值改为 `idle`，会在回答结束后继续为 prompt cache 保温 30 分钟；Pi-Ark 保持升级前的 streaming 行为，settings 文件显式指定模式时按文件值。Session 覆盖保存在 `<workspace>/.pi-ark/sessions-meta.json` 的 `cacheRetention` 字段，打开 Session 时载入内存，删除 Session 时清除；fork 复制来源 Session 的覆盖。

Global settings 分布在以下文件：

- Workspace registry 和共享 `preferences`（Global prompt append、Files preferences、Terminal shell 设置、Skills 停用清单、Memory 全局默认值、删除审批全局默认、模型预设、Session automation（自动标题、自动分组与空闲压缩）和默认 prompt cache retention）：`PI_ARK_HOME/config.json`。
- Enabled models、default provider/model/thinking、queue modes、compaction 和 retry：`PI_ARK_AGENT_DIR/settings.json`。
- Credentials：`PI_ARK_AGENT_DIR/auth.json`。
- Custom models：`PI_ARK_AGENT_DIR/models.json`。

Theme、reasoning 显示、Markdown 换行与界面字号属于浏览器外观设置，保存在当前浏览器的 localStorage 中，不写入 Global config，也不在设备之间同步。读取历史 `config.json` 时，遗留的 `ui` 字段被忽略。

API key 通过 `ModelRuntime.login(provider, "api_key", interaction)` 写入。保存 credential 的断开操作调用 `ModelRuntime.logout(provider)`。Settings response 返回 credential 状态、来源和是否可以断开；credential 内容保留在服务端。

模型 checkbox 使用 `SettingsManager.getEnabledModels()/setEnabledModels()`。SettingsService 通过 pi 的 `resolveModelScopeWithDiagnostics()` 解析 exact reference、glob 和 thinking suffix；Session model API、模型切换校验和新 Session 创建使用同一 scope。全部当前可用模型均勾选时，Pi-Ark 将 `enabledModels` 保存为 `undefined`，沿用 pi 的“全部可用模型”语义。模型偏好保存要求至少一个当前可用模型，并要求 default 属于已勾选模型。

Settings 的 Refresh models 调用 `SettingsService.refreshModels()`，后者对同一个 `ModelRuntime` 执行 `refresh({ allowNetwork, force: true, signal })`：重新读取 `models.json`、重建 Provider 组合，并对带 `refreshModels` 的 Provider 执行其回调。pi 自带 Provider 的 `refreshModels` 在未设置 `PI_OFFLINE` 时请求 pi.dev 目录并把快照写入 `models-store.json`；Provider 插件实例的 `refreshModels` 按插件配置请求模型列表，Right Code 请求 `https://rightapi.io/v1/models`，并读取 `https://rightapi.io/models/public` 补充价格、上下文窗口与协议。插件实例的发现结果同时写入 `PI_ARK_AGENT_DIR/provider-model-cache.json`，服务重启或注册新实例后先用这份目录，不需要重新请求中转站。刷新在服务进程内更新 model snapshot，页面、新 Session 和已有 Session 的模型菜单直接使用新清单，不需要重启服务。单个 Provider 的目录请求失败时保留之前的快照，接口把失败的 Provider 和错误信息返回页面。可用模型在此次刷新前后新增的 reference 作为 `added` 返回，页面据此提示新增数量。插件模型按 `protocols` 正则映射到 Responses、Messages、Gemini 或 Completions，每个模型可以覆盖 Provider 的 `api` 与 `baseUrl`。

断开 Provider 后，SettingsService 从断开前的已勾选模型中保留仍可用的模型，并保留保存的启用规则里其他 Provider 的条目。没有剩余已勾选模型且还有其他可用模型时，SettingsService 选择第一个可用模型，并同步 default 与 thinking level。

### Terminal 设置

Server shell 配置保存在 `PI_ARK_HOME/config.json` 的 `preferences.terminal` 中，字段为 `shell`、`executable`、`args` 与 `env`。`shell` 接受 `auto | bash | zsh | fish | pwsh | powershell | git-bash | wsl | custom`；`executable` 是自定义程序的绝对路径，`args` 是附加参数的字符串数组，`env` 是字符串值的环境变量对象。缺失字段使用默认值（`shell: "auto"`、`executable: ""`、`args: []` 与 `env: {}`）。保存时校验配置结构及所选程序的可用性，自定义程序校验绝对路径和可执行状态；Windows 的自定义程序使用 `.exe` 或 `.com` 文件。

`discoverTerminalProfiles()` 根据 PATH 与平台的常见安装路径探测程序，并返回每个 profile 的 `id`、`label`、`executable`、`args` 与 `available`。Settings 选择器展示可用的 profiles，并提供 Auto 与 Custom executable。Auto 在 Windows 上优先使用 `pwsh`，其次使用 `powershell`；macOS 优先使用可执行的绝对 `SHELL` 路径，其次使用 `/bin/zsh`；Linux 优先使用可执行的绝对 `SHELL` 路径，其次使用 `/bin/bash`。

程序启动使用 node-pty 的 executable 与 args 参数，用户填写的 `args` 逐个追加到 profile 的默认参数后。PowerShell profiles 默认提供 `-NoLogo`，启动 PowerShell 时再追加 `-NoExit -Command` 与 UTF-8 初始化命令，设置 Console 的输入编码、输出编码和 `$OutputEncoding`，随后保留交互 shell。Unix 根据 `LC_ALL`、`LC_CTYPE` 和 `LANG` 确定当前字符编码，结合 `locale -a` 的可用列表保留有效的 UTF-8 locale，或选择平台的可用 UTF-8 locale。最终环境包含 `TERM=xterm-256color` 和 `COLORTERM=truecolor`，用户的 `env` 最后覆盖继承的环境变量。

Server shell 配置由所有 Workspace 共用，在创建新 Tab 时读取。浏览器外观使用 `fontFamily` 与 `fontSize`，保存在 localStorage 中，并通过偏好变更事件立即更新已打开的 xterm。默认字号为 13 px，范围为 10–30 px；默认字体列表为 `ui-monospace, "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace`，浏览器为中文字符选择可用的备用字体。归一化时将完整匹配历史默认值的字体列表更新为当前默认值，并保留合法字号；其他自定义字体保持原值。该迁移覆盖读取、保存与偏好变更事件，读取时在内存中生效，后续保存时写入新的字体列表。

### Subscription OAuth

Provider 的 `auth.oauth.isSubscription` 决定 UI 是否显示 subscription login。AuthFlowService 将 pi OAuth interaction 转换为可轮询状态，支持 info、auth URL、device code、progress、text/secret/manual code prompt、select prompt 和 cancel。

SettingsService 调用 `ModelRuntime.login(provider, "oauth", interaction, { getDeviceId })`。`getDeviceId` 使用 `SettingsManager.getOrCreateDeviceId()`，首次需要时生成 UUID，并将稳定的安装实例标识保存到 `PI_ARK_AGENT_DIR/settings.json`。OpenAI 的 ChatGPT subscription 登录使用该全局值作为 agent host ID。

Flow、events 和待回答 prompt 保存在服务内存中。每个 Provider 同时保留一个 pending flow；启动同一个 Provider 的新登录时，AuthFlowService 会取消此前的 pending flow，使 OAuth callback listener 和 ModelRuntime credential 操作可以释放。不同 Provider 的登录 flow 可以同时进行。Flow event 最多保留最近 50 条。

### Skills

`resource-loader.ts` 定义 skill 来源表：

| 作用域 | 目录 | 来源标记 | Origin |
|---|---|---|---|
| Built-in | `<install-root>/skills` | `built-in` | `built-in` |
| Global | `PI_ARK_AGENT_DIR/skills` | `managed` | `pi-ark` |
| Global | `~/.agents/skills` | `managed` | `agents` |
| Workspace | `<workspace>/.pi-ark/skills` | `managed` | `pi-ark` |
| Workspace | `<workspace>/.pi/skills` | `managed` | `pi` |
| Workspace | `<workspace>/.agents/skills`，沿父目录到仓库根目录 | `managed` | `agents` |

安装根目录由 `resource-loader.ts` 从自身模块位置向上解析，源码的 `apps/server/src` 与 release 的 `apps/server/dist` 都指向项目或安装根目录。没有仓库根目录时，`.agents/skills` 只扫描工作区目录。

`createResourceLoader()` 把 Pi-Ark 管理的三个目录加入 `additionalSkillPaths`，`.pi`、`.agents` 与 `~/.agents` 由 loader 自身发现。`skillsOverride` 按 `skill.filePath` 对照来源表，过滤对应停用清单中的名称。`reload()` 传入 `resolveProjectTrust: async () => true`，并在 `config.ts` 的 `ensureWorkspaceTrust()` 中把工作区写入 `PI_ARK_AGENT_DIR/trust.json`。loader 同时挂载 `createMcpExtension()`、`createCodemodeExtension()` 与 `createProviderPluginsExtension()`。`codemode` 注册为默认停用；Session 把 `codemode` 加入工具列表，再用初始活动工具集合将其排除。MCP extension 在 Session 启动时根据启用且 `exposure` 为 `codemode` 的 server 配置把 `codemode` 加入活动工具，连接后的工具即可从脚本调用。

`appendSystemPromptOverride` 在用户 append 之前插入 `Pi-Ark resource locations` 段，写明全局与工作区 skill 目录、`mcp.json` 位置，以及兼容目录的用途。

`SkillService` 每次请求调用 `loadSkillsFromDir()` 扫描来源表。扫描顺序与 Pi 一致：`.pi/skills`、各级 `.agents/skills`、`PI_ARK_AGENT_DIR/skills`、`~/.agents/skills`、安装根目录 `skills/`、`.pi-ark/skills`。同名 skill 保留先发现的项，后续同名项写入诊断。`SkillService` 保存选择时校验 `disabledBuiltin`、`disabledGlobal` 与 `disabledWorkspace`，对已注册的 Workspace 丢弃扫描结果中不存在的名称，去重后写入 `config.json`。保存完成后，`SkillService` 通过 `AgentService.reloadIdleSessions()` 批量刷新符合条件的空闲 Session。`POST /api/skills/reload` 也使用该路径。

`preferences.skills` 的读取、归一化与保存位于 `config.ts`。字段默认值为空数组与空对象；`disabledWorkspace` 以 Workspace ID 为键，保存时保留其他 Workspace 的停用记录。

### MCP server

Settings 的 MCP 类别分两阶段读取：先调用 `/api/mcp/configured` 渲染行，再调用 `/api/mcp` 填入状态、工具数量与诊断。`McpService.listConfigured()` 直接读取 `mcp.json`，不启动子进程也不连接 server，供 Composer 的 `$` 候选使用。`McpService.list()` 执行 `pi mcp list --json`，会连接每个已启用的 server，耗时取决于 server 的启动时间。

`McpService.ensureConfig()` 在 Server 启动时创建 `PI_ARK_AGENT_DIR/mcp.json`，文件已存在时保留原内容，并补齐缺失的内置条目。初始内容包含两个内置 server。`playwright` 的 `command` 为 `npx`，`args` 为 `@playwright/mcp@0.0.85`、`--browser=chromium`、`--headless` 与 `--caps=config,network,storage,devtools,vision`，`enabled` 为 `false`，`exposure` 为 `codemode`，并带 `description`。`exa` 的 `command` 取 `PI_ARK_NODE_PATH`，没有该变量时取服务进程的可执行文件，`args` 指向安装目录 `apps/server/dist/agent-tools/exa-proxy.js`，`enabled` 为 `true`，`exposure` 为 `codemode`，`description` 写明 `web_search_exa` 需要 `query` 与 `objective`，并说明 429 是临时限流、等待几秒后重试同一调用。已有配置缺少 `exa` 条目时，`ensureConfig()` 补上默认条目；`exa` 条目仍是早期的直连 `https://mcp.exa.ai/mcp` 形式且 `description` 为出厂文本时，`ensureConfig()` 把它换成排队代理并保留 `enabled`、`exposure`、`toolExposure`、`timeout` 与 `env`；其他自定义条目保持不变。该代理是 stdio server，内部转发到 Exa 托管 MCP，按账号额度排队、限速与重试 429，详见 `docs/design-agent-resources.md` 的内置 server 一节。`--browser=chromium` 使用 Playwright 自带的 Chromium，`--headless` 适配无显示的服务器。已有配置的 `args` 只含 `@playwright/mcp@0.0.85` 与可选的 `--caps` 时，`ensureConfig()` 补上 browser 与 headless 参数，其他自定义参数保持原样。

`McpService.list()` 运行 `process.execPath <pi-core-cli> mcp list --json`，工作目录为目标 Workspace，环境变量设置 `PI_CODING_AGENT_DIR` 与 `NO_COLOR=1`，超时 120 秒。调用前先执行 `ensureWorkspaceTrust()`，让命令读取工作区 `.pi/mcp.json`；同名条目按项目文件判断来源并标记为 `project`。Server 把返回的 `state` 映射为 `connected`、`starting`、`needs-sign-in`、`failed`，并把 `enabled` 为 false 的 server 显示为 `disabled`；`tools`、每个 server 的 `error` 与顶层 `errors` 进入列表和诊断。

子进程启动按命令类型选择方式：Windows 上以 `.exe` 或 `.com` 结尾的命令直接执行，使其路径中的空格不被命令解释器拆分；其他命令（例如 `npx.cmd`）仍经命令解释器执行。子进程输出按流增量解码，Windows 上先读取控制台的代码页（`chcp`）并据此选择解码器，例如 936 对应 `gbk`、65001 对应 `utf-8`，读取失败或代码页不受支持时回退到 UTF-8。

`McpService.setEnabled()` 校验 server 名称与 boolean，串行读取定义该 server 的文件：工作区 `.pi/mcp.json` 中存在同名条目时写回项目文件，否则写 `PI_ARK_AGENT_DIR/mcp.json`。只更新目标条目的 `enabled` 字段，以 temporary file 加 rename 原子写入，然后调用 `reloadIdleSessions()`。`McpService.setAdvanced()` 只接受 `playwright`，过滤 `args` 中已有的 `--caps=` 后按开关追加或移除 `--caps=config,network,storage,devtools,vision`，写回配置并重载空闲 Session。`mcp.json` 解析失败、条目不存在或写入失败时返回对应的 HTTP 错误。

`McpService.browserStatus()` 检查 Playwright 的浏览器缓存目录：设置 `PLAYWRIGHT_BROWSERS_PATH` 时取该变量的值，否则取平台缓存目录下的 `ms-playwright`，其中 macOS 是服务账号 home 下的 `Library/Caches`，Windows 是 `%LOCALAPPDATA%`（变量缺失时取 home 下的 `AppData/Local`），Linux 是 `XDG_CACHE_HOME`（变量缺失时取 home 下的 `.cache`）。状态检查识别 `chromium_headless_shell-<数字>` 与 `chromium-<数字>` 目录并优先使用 headless shell。`installBrowser()` 在状态为 `not-installed` 或 `failed` 时执行 `npx @playwright/mcp@0.0.85 install-browser chromium --only-shell`，设置 `npm_config_yes=true`，超时 15 分钟，并保留最多 64 KiB 的安装日志。安装目录出现后状态变为 `installed`；命令失败或没有生成目录时保持 `failed` 并保留日志。

### Extensions

`PI_ARK_AGENT_DIR/extensions` 是用户扩展目录，`ensurePiArkAgentState()` 在 Server 启动时创建该目录。`DefaultResourceLoader` 的 `agentDir` 指向 `PI_ARK_AGENT_DIR`，SDK 自动发现该目录下一层的 `.ts` 与 `.js` 文件、包含 `index.ts` 或 `index.js` 的目录，以及 `package.json` 中声明 `pi.extensions` 的目录。Workspace 下的 `.pi/extensions` 不加载，因为 pi-ark 以 `projectTrusted: false` 创建 `SettingsManager`。

`ExtensionService.list()` 每次请求重新扫描用户扩展目录，并用与 Session 相同的配置创建 `DefaultResourceLoader`，读取 `getExtensions()` 得到的扩展、注册工具、命令、加载错误与警告。响应字段为 `directory`、`extensions` 与 `diagnostics`。用户扩展的字段为 `name`、`path`、`entry`、`status`、`tools`、`commands` 与 `diagnostics`；`status` 取 `loaded` 或 `failed`，`tools` 中每项的 `active` 表示该工具会进入 Session 的模型工具列表，`commands` 中每项包含 `name` 与 `description`。

`AgentService` 在创建 Session 前调用 `extensionToolNames()` 收集用户扩展注册的工具名。只有 `exposure` 为 `direct` 或 `model-only`、且 `defaultActive` 不为 `false` 的工具加入 Session 的工具允许名单与初始活动工具。`<inline:...>` 与 `builtin:` 扩展的工具不参与收集，MCP 工具继续由 MCP extension 的 `codemode` 暴露机制管理。Global system prompt 预览使用同一套工具名，保证预览与运行时一致。

扩展运行在 Session 的 extension runtime 中。pi-ark 调用 `session.bindExtensions({})`，SDK 使用空操作 UI 上下文与 `print` 模式，扩展的事件钩子、工具、命令、Provider 注册与会话状态写入可用，需要用户确认或输入的 UI 调用返回空结果。扩展文件变化后，新建 Session 使用最新内容。Extensions 页面的 Refresh 读取列表后调用 `POST /api/extensions/reload`，通过 `AgentService.reloadIdleSessions()` 批量刷新符合条件的空闲 Session。

### Provider 插件

`PI_ARK_AGENT_DIR/provider-plugins` 保存 Provider 插件，一个 JSON 文件是一个 Provider 类型；文件名是插件 id，只允许小写字母、数字、下划线与连字符。`ensureProviderPluginState()` 在首次初始化时写入 `rightcode.json`、空的 `provider-instances.json` 与 `PI_ARK_AGENT_DIR/.pi-ark-provider-plugins.json` 标记；之后删除插件文件不会在启动时恢复。

插件字段包括 `version`、`name`、`description`、`baseUrl`、`api`、`models`、`protocols`、`defaultProtocol` 与 `modelDefaults`。`models.url` 提供 OpenAI 格式模型列表，`models.auth` 依次尝试 `bearer`、`x-api-key`、`x-goog-api-key` 或 `none`；`models.metadataUrl` 与 `metadataFormat: "rightcode-public"` 提供价格与支持的协议，公共目录的 `tiers` 是价格分档，`max_context_length` 是长上下文加价的分界点；`models.fallbackToMetadata` 在模型列表不可用时使用公共目录的 chat 模型名称。模型参数的取值顺序是：先按模型 id 从 Pi 的模型目录 `https://pi.dev/api/models/providers/<provider>` 取 `contextWindow`、`maxTokens` 与 `thinkingLevelMap`，目录请求覆盖 anthropic、openai、openai-codex、google、xai 与 deepseek，结果在进程内缓存 10 分钟，`PI_OFFLINE` 环境下跳过；id 未直接命中时依次去掉 `-high`、`-low`、`-medium`、`-xhigh`、`-tiered` 与八位日期后缀再查。Gemini 原生协议只接受 `minimal`、`low`、`medium`、`high` 四档，目录里的 `xhigh` 与 `max` 在这类模型上按不支持处理。目录没有命中时使用公共目录 `tiers` 的长度，再没有时用 `modelDefaults` 的正则规则与默认值。`protocols` 用模型 id 正则选择 `api` 与 `baseUrl`，`defaultProtocol` 处理未匹配模型；`modelDefaults` 提供 reasoning、上下文窗口、最大输出与输入类型，并支持按正则覆盖上下文窗口与最大输出。`compat` 与 `compatRules` 写入模型的 pi API 兼容字段；Right Code 为 Claude 5、Opus 4.7 与 Opus 4.8 设置 `forceAdaptiveThinking: true`，缺少该设置时 Opus 5.5 会返回 `requires adaptive thinking` 400。插件配置校验失败时保留文件并返回诊断，不注册使用该插件的实例。

Provider 实例保存在 `PI_ARK_AGENT_DIR/provider-instances.json`，字段为 `id`、`name` 与 `plugin`。实例 id 由用户输入的名称生成小写 slug，冲突时追加数字后缀；`name` 是渠道名，作为 Provider 显示名。API key 通过 `ModelRuntime.login(instance.id, "api_key")` 写入 `auth.json`。`SettingsService.createProviderInstance()` 注册 Provider、保存 credential 与实例文件，随即请求一次该实例的模型目录，返回时模型已可用；`deleteProviderInstance()` 删除 credential、注销 Provider、移除实例记录，并从已勾选模型与 default 中清理该 Provider。两个接口都会重载空闲 Session。

Provider 实例的模型目录保存在 `PI_ARK_AGENT_DIR/provider-model-cache.json`，每个实例记录 `signature`、`models` 与 `fetchedAt`。`signature` 由插件配置与实例组成，变化时丢弃对应目录。`providerInstanceModelCache()` 维护进程级的实例目录注册表，Settings 的模型运行时与每个 Session 的 extension 注册使用该注册表：签名一致时返回已有条目，否则先取磁盘上签名一致的目录，再退化为空目录。`persistProviderModelCaches()` 把注册表中带模型目录的条目写回该文件，两处注册的模型发现都通过这个函数写入。删除实例时 `forgetProviderInstanceModelCache()` 移除对应条目，随后重写文件；插件文件暂时缺失的实例保留原有条目。

`SettingsService.reloadProviderPlugins()` 读取插件、实例与保存的模型目录，注销旧实例 Provider 后重新注册；每个实例的目录由 `providerInstanceModelCache()` 取得，注册时把 `persistProviderModelCaches` 作为 `onModels` 回调传入。注册完成后再执行一次不联网的刷新，把缓存目录发布到模型快照，因此 Provider 注册、插件重载和实例删除后立即请求模型列表也能拿到完整清单。`createProviderPluginsExtension()` 在每个 Session 的 `extensionFactories` 中读取插件、实例与保存的模型目录并调用 `pi.registerProvider()`；注册从进程级注册表取得同一个目录对象，并传入同一个 `onModels` 回调，因此 Session 注册复用并重新发布已发现的模型清单，Session 侧的模型发现同样写入 `provider-model-cache.json`。

Settings 的 Models & providers 区域提供 Add custom provider、Reload provider plugins、Provider 状态行的 Disconnect 与 Delete provider。添加对话框列出 `GET /api/settings/provider-plugins` 返回的有效插件，提交 `pluginId`、Provider 名称与 API key 到 `POST /api/settings/provider-instances`。删除调用 `DELETE /api/settings/provider-instances/:providerId`。Provider 类型插件通过文件安装与卸载，由 `provider-plugins` skill 指导 Agent 操作；Extensions 页面只管理 pi extension 工具，不显示 Provider 插件。

`scripts/pi-ark.mjs` 的 `mcp` 子命令查找项目或安装包内的 pi core CLI，以 `PI_ARK_AGENT_DIR` 作为 `PI_CODING_AGENT_DIR`，把 `list`、`add`、`remove`、`login` 与 `logout` 参数透传给 `pi mcp`，并沿用子进程退出码。

`scripts/build-release.mjs` 在 staging 目录创建 `skills/`，把源码根目录的 `skills/` 整体复制到安装包；服务端从安装根目录读取 Built-in skill。

### System prompt

Global system prompt 的可选文件是：

```text
PI_ARK_AGENT_DIR/SYSTEM.md
PI_ARK_AGENT_DIR/APPEND_SYSTEM.md
```

Global preview 与实际 runtime 共用 DefaultResourceLoader 的创建流程。Loader 显式选择 Global replacement/append 文件，并通过 `appendSystemPromptOverride` 追加 `preferences.agent.systemPrompt.append`。Loader 的 `contextFilesInSystemPrompt` 由 `preferences.agent.projectInstructions.mode` 决定：`system` 模式传入真值，`noContextFiles` 为 `false`，Workspace 的 AGENTS.override.md、AGENTS.md 或 CLAUDE.md 进入 system prompt 的 `<project_context>` 段；`message` 模式传入假值，`noContextFiles` 为 `true`，这些文件改由 Session 消息注入。SettingsService、ResourceLoader 与 AgentSession 都使用 `SettingsManager.create(cwd, agentDir, { projectTrusted: false })`，将 pi 的设置来源统一到 Global。

`PI_ARK_HOME/config.json` 的共享 preferences 使用以下结构：

```json
{
  "preferences": {
    "agent": {
      "systemPrompt": { "append": "" },
      "projectInstructions": { "mode": "system", "append": "" }
    },
    "files": { "showHiddenFiles": true, "maxPreviewSizeMb": 10 },
    "terminal": { "shell": "auto", "executable": "", "args": [], "env": {} },
    "skills": {
      "disabledBuiltin": [],
      "disabledGlobal": [],
      "disabledWorkspace": {}
    },
    "memory": { "enabled": false, "autoIndex": false, "proactive": false, "reviewEntries": true },
    "approvals": { "deleteCommands": "on", "deleteCommandsDenyMessage": "不允许直接使用删除指令或删除代码。按工作区规范移动到指定的回收目录（如果没有规范那么建一个.recycle_bin目录使用）来替代删除指令。本次将拒绝删除指令/代码，但是接下来你要按规范执行回收来替代刚才的删除计划，不得直接跳过或放弃。" },
    "cacheRetention": "short"
  }
}
```

缺少 preferences 的既有 Global config 使用以上默认值。`GlobalPreferences.agent` 包含 `systemPrompt.append` 与 `projectInstructions`，后者保存项目指令文件的投递模式与追加文本，`mode` 取值为 `system` 或 `message`，默认 `system`；`preferences.skills` 保存 Skills 的停用清单，`preferences.approvals` 保存全局删除审批模式与自动拒绝文本，`preferences.modelPresets` 保存模型预设（`defaultPresetId` 与 `presets`），`preferences.cacheRetention` 保存模型请求使用的默认 prompt cache retention，取值为 `short` 或 `long`，缺失时按 `short` 处理。旧的布尔 `deleteCommands` 在读取时迁移为 `on` 或 `off`。Workspace 覆盖保存在 `<workspace>/.pi-ark/settings.json` 的 `approvals` 中，缺失时继承全局。历史 Global `agent.tools` 选择由统一启用的文件与搜索工具列表替代。历史 `<workspace>/.pi-ark/config.json` 保留为历史数据，当前实现从 Global 取得提示词、文件偏好与 Terminal 设置。`ensureWorkspaceState()` 创建 Session directory。Preferences GET 返回归一化后的 preferences，PUT payload 仅包含 `files`；system prompt PUT 使用独立的 `{ "append": "..." }` payload 更新 append；project instructions PUT 使用 `{ mode, append }` payload，`mode` 只接受 `system` 与 `message`；Terminal PUT 使用 `TerminalSettings` 更新 `preferences.terminal`；approvals PUT 使用 `{ deleteCommands, deleteCommandsDenyMessage }` payload 更新全局审批配置；Workspace approvals PUT 使用 `{ useGlobal, deleteCommands, deleteCommandsDenyMessage }`；cache retention PUT 使用 `{ "value": "short" | "long" }` payload 更新 `preferences.cacheRetention`，并同步服务进程的 `PI_CACHE_RETENTION`。这些写入入口共享 Global config 的串行原子写入，各入口保留其他设置字段。

### 项目指令文件

`project-instructions.ts` 调用 SDK 的 `loadProjectContextFiles({ cwd: workspace.path, agentDir: PI_ARK_AGENT_DIR })` 扫描指令文件，再渲染为纯文本。`projectInstructionsContent()` 一次返回渲染文本与文件摘要（`path`、`characters`、`empty`）。

`AgentService.buildSessionRuntime()`、`AgentService.getGlobalSystemPrompt()` 与 `ExtensionService` 的 resource loader 都按 `preferences.agent.projectInstructions.mode` 设置 `contextFilesInSystemPrompt`：`system` 模式让 pi SDK 把项目指令文件写入 system prompt 的 `<project_context>` 段，`message` 模式关闭 SDK 的上下文文件扫描。

`message` 模式下 `AgentService.buildSessionRuntime()` 在 `createAgentSession` 之前判断：`preferences.agent.projectInstructions.mode` 为 `message`，且本次是 Session 构建（`previous === undefined` 且 Session 没有消息）或资源重载（`previous !== undefined`）时，调用 `manager.appendCustomMessageEntry("pi-ark.project-instructions", content, false, { appendedAt, reason })` 追加消息，`reason` 取 `start` 或 `reload`。fork 与重新打开已有 Session 不追加。`system` 模式在这两个时机都不追加。设置值在运行时构建时读取并保存在 Session 句柄上。

`onEvent` 的 `compaction_end` 分支在压缩成功且未中止、且句柄保存的模式为 `message` 时，使用句柄保存的设置再追加一条消息，`reason` 为 `compact`，随后写入 `COMPACTION_TIMING`。该分支直接写 SessionManager，不调用 `session.prompt`。`rollbackState()` 在查找回滚标记时跳过末尾的项目指令消息，资源重载不影响已登记的回滚。

`buildSessionDisplayMessages()` 保留 `customType` 为 `pi-ark.project-instructions` 的 custom 消息，其他 `display` 为 `false` 的 custom 消息继续丢弃；保留的消息附加 `instructions: true` 与 `customType`，Web 端据此渲染设置卡片。接口与消息格式见[项目指令文件的注入设计](design-project-instructions.md)。

### Settings 的页面缓存

Settings 首次访问后保持挂载，并使用独立的 Suspense 容器，与 Files 和 Terminal 的 lazy loading 分开。类别顺序为 Appearance、Models & providers、Agent behavior、Memory、Skills、MCP、Extensions、Files、Terminal、Maintenance 和 Account。Appearance 的三个区域直接读写浏览器 localStorage，改动立即生效。切换页面时隐藏 Settings 的 DOM，保留已加载数据、所选类别、草稿（提示词与 Terminal shell 配置）、disclosure 和各类别的滚动位置。该状态位于当前页面内存中。Global settings 与模型清单独立加载，首屏以 Global settings 为依据。Add custom provider 对话框在打开时读取 Provider 插件列表；Reload provider plugins 重新读取插件与实例，并刷新 Global settings 与模型数据。Global system prompt preview 在展开时加载；Memory 类别打开后读取全局默认值、主动提议提示词及所选 Workspace 的设置。Skills、MCP 与 Extensions 数据在首次进入对应类别时加载，Terminal 配置与 release 信息在首次进入对应类别时加载。

Terminal 的自定义程序、附加参数和环境变量通过 Save shell settings 提交，Cancel 恢复已保存的内容；选择普通 profile 且其他字段保持已保存内容时立即保存。Terminal 使用独立的保存队列与请求序号，保留请求期间的新编辑内容。该类别的 Refresh settings 等待已有保存队列，再请求 Server 的设置和 profiles，并保留尚未保存的草稿。Memory 类别的 Refresh settings 重新读取全局默认值、主动提议提示词和所选 Workspace 的设置。其余类别的 Refresh settings 读取 Global settings 和模型数据，Maintenance 同时刷新 release 信息；Skills 与 MCP 使用各自的 Refresh 读取资源列表。离开页面时清空尚未提交的 API key，并暂停 subscription 轮询。

### Pi-Ark release 管理

Release manager 从 release 目录的 `RELEASE.json` 读取 Pi-Ark 与 bundled pi core 版本，并通过 GitHub Releases API 查询 stable channel。开发 checkout 没有 `RELEASE.json`，因此只提供版本和路径信息。

Instance-aware CLI 的 `update` command 执行以下流程：

1. 查询 GitHub 的 latest release，并选择当前操作系统与 architecture 对应的 artifact。
2. 下载并解压到临时目录；Linux 与 macOS 使用 tar，Windows 使用 PowerShell 的 `Expand-Archive`。
3. 检查 `RELEASE.json` 的 platform/architecture、必要的 Server/Web 文件、pi SDK import 和 node-pty native module。
4. 将 release 复制到 `PI_ARK_INSTALL_PREFIX/releases/<version>`。
5. 保存当前 release 为 `previous`，并写入 `pending-release.json`；POSIX 使用临时 symlink rename 切换 `current`，Windows 使用原子 JSON 替换更新 `release-state.json`。
6. Web update API 以 `--no-restart` 运行 CLI，把 CLI 的状态行解析为 `updateProgress`（stage、下载字节数与日志），并随 `GET /api/settings/release` 返回；Settings 在更新期间轮询该接口，显示步骤与下载进度。
7. 用户在对话框点击 Restart now 后，页面等待 5 秒，再请求 `POST /api/settings/release/restart`；服务端确认已安装的 release 处于 ready 状态后，在 500 ms 后触发 Server 正常关闭，释放 Agent runtime、WebSocket 和 Fastify；portable 后台管理器或 Linux systemd 下的 CLI supervisor 从新的 `current` 启动服务。页面轮询 `/api/health`，新进程响应后刷新页面。
8. CLI supervisor 请求新进程的 `/api/health`；启动检查通过后移除 pending state，检查失败时恢复 previous release 并重新启动。

CLI 在上述阶段输出状态行：检查 latest release、下载（每两秒输出已下载大小）、校验、安装、切换版本和重启。Web 更新只执行到安装，重启由 `/api/settings/release/restart` 触发；Roll back 仍在 Web 响应后等待 5 秒重启。重启等待期间，systemd 路径每五秒输出一次已等待时间，portable 路径在停止与启动阶段每十秒输出一次。

Instance-aware CLI 的 `rollback` command 对调 `current` 与 `previous`，写入 pending release state，并使用相同的健康检查与重启流程。Global data 和 Workspace data 位于 release 目录之外，更新与回退会保留这些数据。Maintenance 与 CLI 共享相同的 release state，页面展示 previous release 和稳定 CLI 的完整 Node 调用命令。

日常迭代使用 `<next-version>-dev.<iteration>` SemVer prerelease，其中 `<next-version>` 取大于所有已发布 tag 与已安装正式版本产物的最小正式版本，`<iteration>` 在同一正式版本下从 1 开始递增。开发 artifact 安装到本机 `/opt/pi-ark-dev/releases/<dev-version>`，并通过同一套 preflight、symlink 和 systemd 流程运行；该流程不会创建 Git tag 或 GitHub Release。正式 release 需要明确的发布安排。

## 数据存储

### Global data

| 路径 | 内容 |
|---|---|
| `PI_ARK_HOME/config.json` | Listen、TLS、auth hash、Workspace registry 和共享 preferences（提示词、项目指令设置、Files、Terminal shell、Skills 停用清单、Memory 全局默认值与删除审批全局默认） |
| `PI_ARK_HOME/tls/` | Setup 生成的 TLS key 和 certificate |
| `PI_ARK_HOME/memory/<store-id>.json` | 单个 Workspace 注册的 Memory 覆盖选项、条目与建议；按存储标识串行原子写入 |
| `PI_ARK_HOME/auth-sessions.json` | 登录 token 的 SHA-256 哈希、expiry 与 credential fingerprint |
| `PI_ARK_AGENT_DIR/auth.json` | pi provider credentials |
| `PI_ARK_AGENT_DIR/settings.json` | pi Global defaults |
| `PI_ARK_AGENT_DIR/mcp.json` | MCP server 定义、`args`、`enabled`、`exposure`、`toolExposure`、`timeout` 与 `description` |
| `PI_ARK_AGENT_DIR/trust.json` | 已信任的 Workspace 路径，供 pi core 读取工作区 `.pi` 配置 |
| `PI_ARK_AGENT_DIR/extensions` | 用户扩展文件与扩展目录；Server 启动时创建，Session 创建时加载 |
| `PI_ARK_AGENT_DIR/provider-plugins/` | Provider 插件 JSON；首次初始化写入 `rightcode.json`，用户可编辑或移走卸载 |
| `PI_ARK_AGENT_DIR/provider-instances.json` | Provider 实例记录（`id`、`name`、`plugin`） |
| `PI_ARK_AGENT_DIR/provider-model-cache.json` | Provider 实例最近一次发现的模型目录（`signature`、`models`、`fetchedAt`） |
| `PI_ARK_AGENT_DIR/skills/` | Global user skills |
| `PI_ARK_AGENT_DIR/models.json` | Custom provider/model config |
| `PI_ARK_AGENT_DIR/SYSTEM.md` | 可选 Global replacement prompt |
| `PI_ARK_AGENT_DIR/APPEND_SYSTEM.md` | 可选 Global append prompt |

Memory 的全局默认值保存在 `preferences.memory`，包含布尔字段（`enabled`、`autoIndex`、`proactive` 和 `reviewEntries`）。`reviewEntries` 控制 Agent 是否使用待复核条目，初始为开启，避免用户不常手动复核时 Memory 逐渐失去作用。Workspace 文件在 `overrides` 中保存显式覆盖值，缺失的覆盖字段继承全局默认值。读取没有 `overrides` 的旧版 v1 文件时，服务端将原有的 `enabled` 和 `autoIndex` 视为显式覆盖值。关闭 Memory 时，短索引、待复核条目和主动提议的生效值为 `false`，已保存的选择保持原值。

Workspace 注册记录的 `memoryStoreId` 指向对应的 Memory 文件。新注册的 Workspace 继承全局默认值；若继承启用状态，首次写入条目或建议时分配存储标识。保存显式覆盖值也会按需分配存储标识。改名沿用该标识。

### Workspace data

| 路径 | 内容 |
|---|---|
| `<workspace>/.pi-ark/sessions/*.jsonl` | pi session tree；Session 列表按文件缓存解析结果并依据 `size` 与 `mtimeMs` 更新缓存项 |
| `<workspace>/.pi-ark/subagent-runs/*.json` | 委派关系、配置快照、状态、结果引用与用量 |
| `<workspace>/.pi-ark/notebook.md` | Workspace Notebook 的 UTF-8 Markdown 文本 |
| `<workspace>/.pi-ark/skills/` | Workspace user skills |
| `<workspace>/.pi/skills/` | 兼容位置，Pi 自身读取的 Workspace skill |
| `<workspace>/.pi/mcp.json` | 兼容位置，项目级 MCP server 定义 |
| `<workspace>/.agents/skills/` | 兼容位置，Pi 从工作区到仓库根目录读取的 skill |
| `<workspace>/.pi-ark/sessions-meta.json` | Pin、Archive、groups 与 group 顺序、Session 的 prompt cache retention 覆盖、名称来源（`nameSource`）、自动命名与自动分组已处理的检查点编号（`autoNameTurns`、`autoGroupTurns`）、空闲压缩尝试标记（`idleCompactActivityAt`） |
| `<workspace>/.pi-ark/settings.json` | Workspace 级删除审批覆盖；缺失 `approvals` 时继承全局 |
| `<workspace>/.pi-ark/attachments/<session>/` | Session attachments |

Global config、Session metadata 和 Workspace Notebook 使用 temporary file 加 rename 的方式写入。Global config 使用服务进程级 write queue，Session metadata 按 Workspace 使用 write queue，Notebook 按目标文件使用 write queue。Web Notebook 在输入停止约 300 ms 后保存，并在 blur 或页面卸载时提交尚未保存的内容；同一页面的请求通过 Promise chain 按编辑顺序发送。

### 字号等级与界面缩放

界面字号只有七个等级，定义在 `apps/web/src/typography.ts`，在 `apps/web/src/styles.css` 中映射为 CSS 变量：

| 等级 | 变量 | 基准值 | 用途 |
|---|---|---|---|
| Micro | `--fs-micro` | 9 px | 徽标、计数、状态文字和工具行内的等宽短串 |
| Caption | `--fs-caption` | 10 px | 辅助说明、次级标签、行内代码和小按钮 |
| Dense | `--fs-dense` | 11 px | 密集行、字段说明、工具摘要和元信息行 |
| Interface | `--fs-ui` | 13 px | 按钮、输入框、导航、菜单项、列表标题和表单标签 |
| Reading | `--fs-reading` | 14 px | 对话 Markdown、Files Markdown 预览、对话框标题、错误提示、reasoning 与 composer 输入 |
| Section title | `--fs-section` | 20 px | 页面区块标题与空状态标题 |
| Page title | `--fs-page` | 26 px | 登录标题与空对话欢迎标题 |

每个变量按 `calc(<基准值> * var(--fs-scale))` 计算，`--fs-scale` 由 Appearance 中的 Text size 控制，范围 0.9 到 1.3，步进 0.05，默认 1。Markdown 内的标题使用相对单位随 Reading 等级缩放：h1 为 1.7em，h2 为 1.3em，h3 为 1.12em；行内代码为 0.86em。移动端媒体查询在需要更紧凑的文字时切换等级，不写像素值。Terminal 的字号由 xterm 自己的 `fontSize` 控制，不参与这套等级。

### Browser-local preferences

浏览器 localStorage 保存侧栏状态和宽度、Workspace 展开状态、conversation width、Files 文件列表宽度和外观设置。`pi-ark-files-browser-width` 保存桌面 Files separator 调整后的文件列表宽度；移动端的上下堆叠布局不使用该宽度。

`pi-ark-appearance` 保存 `{ "theme": "ark-dark", "hideReasoning": false, "markdownLineBreaks": true, "fontScale": 1, "showWorkingCount": true }`。读取时对每个字段做归一化：未知 theme 回退到 Ark Dark，缺失或非法 `fontScale` 回退到 1，`markdownLineBreaks` 与 `showWorkingCount` 默认为 `true`。历史 `pi-ark-theme` 键中保存的 theme 在首次读取时迁移到新键。启动时 `main.tsx` 在渲染前调用 `applyStoredAppearance()`，把 theme 写入 `data-theme`/`data-theme-group`，把字号倍率写入 `--fs-scale`，避免首屏使用默认外观。设置改动通过当前页面的自定义事件与同源标签页的 storage event 同步。

Terminal 使用 `pi-ark-terminal-appearance` 保存 `{ "fontFamily": "...", "fontSize": 13 }`，使用 `pi-ark-terminal-active:<window.location.pathname>:<workspaceId>` 保存每个 Workspace 最近选择的 Terminal Tab 标识。字体偏好变更通过当前页面的自定义事件和同源浏览器标签页的 storage event 同步。xterm 的显示状态保存在当前页面的已挂载组件中，Tab 的完整输出历史由 Server 的内存保存。

## HTTP API

### Public

| Method | Path | 用途 |
|---|---|---|
| GET | `/api/health` | Health check |
| POST | `/api/auth/login` | 登录 |

### Auth 与 UI

| Method | Path | 用途 |
|---|---|---|
| GET | `/api/auth/session` | 当前登录状态 |
| POST | `/api/auth/logout` | 退出 |

### Workspace 与 Files

| Method | Path | 用途 |
|---|---|---|
| GET/POST | `/api/workspaces` | 列出或添加 Workspace |
| PATCH/DELETE | `/api/workspaces/:workspaceId` | 重命名或关闭 Workspace |
| GET | `/api/directories` | 目录建议 |
| GET | `/api/workspaces/:workspaceId/files` | 目录列表 |
| GET | `/api/workspaces/:workspaceId/file-search` | 按关键词搜索 Workspace 文件；`q`、`limit` 与 `refresh` 为可选参数 |
| GET | `/api/workspaces/:workspaceId/file` | 文本或图片 preview metadata；执行 Global preview limit |
| POST | `/api/workspaces/:workspaceId/file-links/resolve` | 批量确认文件路径并返回 Files 的目标路径 |
| GET | `/api/workspaces/:workspaceId/image` | Files/Markdown image stream；执行 Global preview limit |
| GET | `/api/workspaces/:workspaceId/download` | 原始文件 stream download；不执行 preview limit |
| GET/PUT | `/api/workspaces/:workspaceId/notebook` | 读取或自动保存 Workspace Notebook |
| GET | `/api/workspaces/:workspaceId/memory` | 读取生效的 `enabled` 与 `autoIndex`，以及条目与建议 |
| GET/PATCH | `/api/workspaces/:workspaceId/memory/settings` | 返回 `{ defaults, overrides, effective }`，依次为全局默认值、显式覆盖值和 Workspace 的生效值。PATCH 支持部分字段（`enabled`、`autoIndex`、`proactive` 和 `reviewEntries`）；布尔值写入覆盖，`null` 清除覆盖以恢复继承，省略字段保持原值 |
| PUT | `/api/workspaces/:workspaceId/memory/settings` | 兼容旧客户端，接收 `enabled` 和 `autoIndex` 布尔值，将二者写为覆盖并返回与条目列表 GET 相同的结构 |
| POST/PATCH/DELETE | `/api/workspaces/:workspaceId/memory/entries`；编辑和删除后接 `/:entryId` | 新建、修订或删除条目；删除传入 `revision` |
| POST | `/api/workspaces/:workspaceId/memory/entries/:entryId/check-source` | 检查消息来源；来源失效时标为待复核 |
| GET | `/api/workspaces/:workspaceId/memory/proposals/:proposalId` | 建议、来源状态和可能重复的条目 |
| POST | `/api/workspaces/:workspaceId/memory/proposals/:proposalId/confirm` 或 `/dismiss` | 确认或驳回建议 |
| GET | `/api/workspaces/:workspaceId/memory/export` | 下载 Markdown |

### Terminal

| Method | Path | 用途 |
|---|---|---|
| GET | `/api/workspaces/:workspaceId/terminals` | 返回 `{ terminals: TerminalInfo[] }` |
| POST | `/api/workspaces/:workspaceId/terminals` | Body 为 `{ cols?: number, rows?: number }`，创建 Tab 并返回 HTTP 201 与 `TerminalInfo` |
| DELETE | `/api/workspaces/:workspaceId/terminals/:terminalId` | 关闭 Tab，释放 PTY 与输出，返回 HTTP 204 |

这些入口均校验 Workspace，Terminal 标识按 Workspace 查询。创建时默认使用 100 列与 30 行，列数和行数分别接受大于等于 2 与大于等于 1 的整数。返回的 `TerminalInfo` 使用以下结构：

```ts
interface TerminalInfo {
  id: string;
  title: string;
  createdAt: string;
  status: "running" | "exited";
  exitCode?: number;
  shell: string;
  cols: number;
  rows: number;
}
```

`createdAt` 是 ISO 时间，`shell` 是实际启动的可执行程序路径。

### Settings

| Method | Path | 用途 |
|---|---|---|
| GET/PUT | `/api/settings/global` | Global defaults 与兼容的 credential 保存入口 |
| PUT | `/api/settings/agent-defaults` | 立即保存 message queue、compaction 和 retry defaults |
| GET | `/api/settings/models` | Provider catalog model list |
| GET/PUT | `/api/settings/model-preferences` | 已认证 Provider 的模型清单、checkbox、default 和 thinking level |
| PUT | `/api/settings/model-presets` | Body 为 `{ defaultPresetId, presets }`，校验档位模型属于已勾选模型、档位配置的 thinking level 受该模型支持，保存后向连接的 Session 广播新的预设、重载空闲 Session，并返回保存的预设 |
| POST | `/api/settings/models/refresh` | 重新读取 `models.json` 并刷新 Provider 目录，返回 `{ preferences, added, errors }` |
| POST | `/api/settings/providers/:providerId/api-key` | 保存指定 Provider 的 API key |
| DELETE | `/api/settings/providers/:providerId/credential` | 删除指定 Provider 的保存 credential |
| GET | `/api/settings/provider-plugins` | 返回 Provider 插件目录、有效插件与诊断 |
| POST | `/api/settings/provider-plugins/reload` | 重新读取插件与实例、重新注册 Provider，重载空闲 Session，返回 `{ plugins, global, preferences }` |
| POST | `/api/settings/provider-instances` | Body 为 `{ pluginId, name, apiKey }`，创建 Provider 实例并返回 `{ providerId, global, preferences }` |
| DELETE | `/api/settings/provider-instances/:providerId` | 删除 Provider 实例、API key 与模型选择，返回 `{ global, preferences }` |
| GET | `/api/settings/session-models` | 当前已勾选且可用的 Session models |
| GET/PUT | `/api/settings/system-prompt` | 读取 effective prompt preview，或保存 Global append |
| GET/PUT | `/api/settings/project-instructions` | 返回 `{ settings, files, preview }`；PUT body 为 `{ mode, append }`，`files` 是第一个 Workspace 的文件摘要，`preview` 是 `message` 模式的渲染结果，`system` 模式返回空字符串 |
| GET/PATCH | `/api/settings/memory` | 返回 `{ defaults, prompt }`（`prompt` 为内置的主动提议提示词）。PATCH 支持部分布尔字段（`enabled`、`autoIndex`、`proactive` 和 `reviewEntries`），省略字段保持原值 |
| GET/PUT | `/api/settings/preferences` | GET 返回归一化的共享 preferences（包含 `agent.projectInstructions`、`terminal`、`memory`、`approvals` 和 `cacheRetention`）；PUT 使用仅含 `files` 的 payload 更新 Files preferences |
| PUT | `/api/settings/cache-retention` | Body 为 `{ value }`，保存默认 prompt cache retention 并返回 `{ cacheRetention }` |
| PUT | `/api/settings/approvals` | 使用 `{ deleteCommands, deleteCommandsDenyMessage }` 更新全局删除审批配置 |
| GET/PUT | `/api/settings/session-automation` | 读取或保存自动标题、自动分组与空闲压缩设置；返回 `{ settings, defaultPrompt }`，PUT 校验开关、命名指令长度、空闲窗口（5 到 1440 分钟的整数，上界大于下界）与辅助模型是否属于已启用模型 |
| GET/PUT | `/api/workspaces/:workspaceId/approvals` | 读取或保存 Workspace 审批覆盖；`useGlobal: true` 清除覆盖 |
| GET/PUT | `/api/settings/terminal` | GET 与 PUT 均返回 `{ settings, profiles, platform }`；PUT body 为 `{ shell, executable, args, env }`，保存 Global Terminal 设置 |
| GET | `/api/settings/release` | Pi-Ark、bundled pi core、安装状态、路径、命令、latest release 和 `updateProgress` |
| POST | `/api/settings/release/update` | 下载、校验并安装 latest Pi-Ark release，返回时保留运行的 release |
| POST | `/api/settings/release/restart` | 在用户确认后重启服务，使已安装的 release 生效 |
| POST | `/api/settings/release/rollback` | 切换到 previous Pi-Ark release |
| POST/GET/DELETE | `/api/settings/subscription-logins...` | OAuth flow start、poll 和 cancel |
| POST | `/api/settings/subscription-logins/:flowId/answer` | OAuth prompt answer |

### Skills、MCP 与 Extensions

| Method | Path | 用途 |
|---|---|---|
| GET | `/api/skills?workspaceId=` | 返回 `builtin`、`global`、`workspace` 三段 skill 列表（含 `origin`）与 `diagnostics` |
| PUT | `/api/skills/selection` | 保存 `disabledBuiltin`、`disabledGlobal` 与 `disabledWorkspace`，返回刷新后的列表、`selection` 与 `reloaded` |
| POST | `/api/skills/reload` | 重新加载空闲 Session，返回 `{ reloaded }` |
| GET | `/api/mcp?workspaceId=` | 连接每个已启用的 server，返回 `servers` 与配置级 `errors` |
| GET | `/api/mcp/configured` | 只读 `mcp.json`，返回名称、启用状态、exposure、描述与启动命令，不连接 server |
| PUT | `/api/mcp/servers/:name/state` | Body 为 `{ enabled: boolean }`，保存 server 启用状态 |
| PUT | `/api/mcp/servers/:name/advanced` | Body 为 `{ enabled: boolean }`，保存 playwright 的高级 capability 开关 |
| GET | `/api/mcp/browser` | 返回浏览器运行时状态、版本、目录与日志 |
| POST | `/api/mcp/install-browser` | 启动 Chromium headless shell 安装并返回当前状态 |
| GET | `/api/extensions?workspaceId=` | 返回用户扩展目录、用户扩展列表、注册工具与命令、加载状态和诊断 |
| POST | `/api/extensions/reload` | 重新加载空闲 Session，返回 `{ reloaded }` |

Skills、MCP 与 Extensions 的列表端点要求 `workspaceId`。MCP server 名称只允许字母、数字、`_` 与 `-`。`PUT /api/mcp/servers/:name/state` 的 body 包含 `enabled` 与 `workspaceId`，Project server 的开关写回工作区 `.pi/mcp.json`。`PUT /api/mcp/servers/:name/state` 与 `PUT /api/skills/selection` 保存后都会重新加载空闲 Session。

### Session

| Method | Path | 用途 |
|---|---|---|
| GET/POST | `/api/workspaces/:workspaceId/sessions` | List 或 create Session |
| POST | `/api/workspaces/:workspaceId/move` | 上移或下移一位并保存 Workspace 顺序，返回完整列表 |
| GET | `/api/workspaces/:workspaceId/session-statuses` | 已打开的 Session runtime 状态与 status/update revisions |
| PATCH/DELETE | `/api/workspaces/:workspaceId/sessions/:sessionId` | Metadata/name update 或 delete |
| POST | `/api/workspaces/:workspaceId/sessions/:sessionId/fork` | Fork |
| GET | `/api/workspaces/:workspaceId/sessions/:sessionId/subagents` | 父子关系与任务状态 |
| POST | `/api/workspaces/:workspaceId/sessions/:sessionId/reload` | 刷新指定的空闲主 Session 的资源，无需请求 body |
| POST | `/api/workspaces/:workspaceId/sessions/:sessionId/abort` | 停止 Session 及其当前等待的子任务 |
| POST | `/api/workspaces/:workspaceId/sessions/:sessionId/rollback` | Rollback |
| POST | `/api/workspaces/:workspaceId/sessions/:sessionId/rollback/restore` | Restore rollback |
| PATCH | `/api/workspaces/:workspaceId/sessions/:sessionId/queue/:itemId` | Queue reorder/mode，并返回权威 Queue state |
| DELETE | `/api/workspaces/:workspaceId/sessions/:sessionId/queue/:itemId` | 从 Queue 取回 message，并返回 text 与权威 Queue state |
| POST | `/api/workspaces/:workspaceId/sessions/:sessionId/queue/merge-follow-ups` | 按顺序合并全部 Follow-up，并返回权威 Queue state |
| GET/POST | `/api/workspaces/:workspaceId/session-groups` | List 或 create group |
| PATCH/DELETE | `/api/workspaces/:workspaceId/session-groups/:groupId` | Rename 或 delete group |
| POST | `/api/workspaces/:workspaceId/session-groups/:groupId/move` | Body 为 `{ direction: "up" \| "down" }`，移动 group 在侧栏中的位置并返回完整 group 列表 |
| POST | `/api/workspaces/:workspaceId/sessions/:sessionId/autoname` | 立即生成一次 Session 标题，返回 `{ name }`；子 Session 返回 `409`，模型请求失败返回 `502` |

Session 资源刷新返回 `204` 表示成功。目标 Session 忙碌或属于子 Session 时，返回 `409`。同一 Session 的并发刷新请求也返回 `409`。扩展加载出错时，在替换 runtime 之前返回 `422`，响应的 `error` 字段包含加载诊断。

## WebSocket

### Agent

Path：`/ws/agent/:workspaceId/:sessionId`

可选 query：

- `message`：打开包含指定短 Message ID 的 display window；纯数字值按旧 display position 兼容解析。
- `start`：从指定的全局 message offset 恢复已经加载的 display window。
- `leafEntryId`：展示历史分支，并保持当前活动 leaf；该连接使用历史 snapshot，支持 `load-earlier`。
- `snapshotsOnly=1`：只接收 heartbeat、初始 snapshot 与后续权威 snapshot，不接收 `agent-event`、`queue-state`、`subagent-state` 与 `notice`；浏览器缓存预取使用该模式。
- `stream=2`：接收增量 snapshot 与压缩后的 `message_update`；不带该参数时按旧协议接收完整 snapshot 与完整 `message_update`。

Browser commands：

- `prompt`
- `load-earlier`
- `abort`
- `compact`，可带 `instructions`
- `rename-session`
- `set-model`
- `set-thinking-level`
- `set-cache-retention`，`value` 为 `short` 或 `long`，写入该 Session 的 metadata 并影响后续模型请求
- `set-model-preset`，`presetId` 为预设 ID 或空字符串（空字符串清除覆盖并回到全局默认预设），写入该 Session 的 metadata；空闲时重建 runtime 以刷新 `subagent` 的档位菜单

Server messages：

- `model-presets`，在预设保存后发送给所有连接的 Session，`modelPresets` 为保存后的预设列表
- `snapshot`，其中 messages 包含 `messageId`，Session state 包含 `messageNumberOffset`、`messageSliceOffset`（完整 snapshot 省略该字段）、`totalDisplayMessages`、`targetMessageId`、`hasEarlierMessages`、`queueRevision` 和 `modelPresetId`（`null` 表示使用全局默认预设）
- `subagent-state`，其中 `subagents` 包含委派记录、来源与受管状态
- `queue-state`，其中包含 Queue items、`queueRevision` 和可选的 `confirmedOperationId`
- `agent-event`
- `notice`
- `error`
- `ping`，Server 每 15 秒发送一次，Web 只用于刷新连接活跃时间
- `session-deleted`
- `session-meta`，自动分组结果写入后发送，`groups` 为 Session 当前的 group ID 列表

### Terminal

Path：`/ws/terminal/:workspaceId/:terminalId?offset=0`

`offset` 默认为 `0`，表示浏览器已经接收的输出字符串的 UTF-16 长度。Server 校验 Workspace 与 Terminal 的归属，并在连接后发送 `ready`；其中 `data` 从请求的 offset 开始，`offset` 是当前完整输出的 UTF-16 总长度。新输出携带输出后的总长度，浏览器按 offset 接续和去重。

Browser messages：

```ts
{ type: "input", data: string }
{ type: "resize", cols: number, rows: number }
```

Server messages：

```ts
{ type: "ready", terminal: TerminalInfo, data: string, offset: number }
{ type: "output", data: string, offset: number }
{ type: "exit", exitCode: number }
{ type: "closed" }
{ type: "error", message: string }
{ type: "error", code: "INVALID_OFFSET", message: string, offset: number }
```

PTY 自然退出时发送 `exit`，随后继续保留 Tab 和连接；重新连接已退出的 Tab 时，先发送包含历史的 `ready`，再发送 `exit`。显式关闭 Tab 时发送 `closed` 并关闭所有订阅连接。offset 需要是位于历史长度范围内的非负整数；非法请求收到 `INVALID_OFFSET` 和当前总长度，随后连接以关闭码 `1008` 结束。Workspace 或 Terminal 的连接查询失败时，Server 发送 `error`，并使用关闭码 `1008`。

兼容入口 `/ws/terminal/:workspaceId` 和 `openTerminal` 导出继续提供按连接创建的临时 PTY，关闭 socket 时释放该进程。Web 的多 Tab 页面使用包含 Terminal 标识的新入口。

## Release 构建与安装

`npm run release:build` 从 Git checkout 在原生平台构建 release，目标 platform、Node architecture 与主机 architecture 相同。Artifact 包含编译后的 Server/Web、production dependencies、native node-pty、Built-in `skills/` 目录、运行脚本（`pi-ark.mjs`、`install-release.mjs`、`platform.mjs`、`setup.mjs`）和 `RELEASE.json`。

`scripts/release-source.mjs` 在构建前后读取源码 commit 与工作区状态。`RELEASE.json` 的 `sourceCommit` 记录该 commit，`sourceDirty` 记录构建期间的未提交源码状态。构建期间源码 commit 发生变化时，构建报错；正式版本从已提交的源码构建。开发版本可以记录 `sourceDirty: true`，发布准备从 `sourceDirty: false` 的开发 artifact 取得来源。

| 平台 | 原生 runner | Artifact |
|---|---|---|
| Linux x64 | `ubuntu-24.04` | `pi-ark-<version>-linux-x64.tar.gz` |
| Linux arm64 | `ubuntu-24.04-arm` | `pi-ark-<version>-linux-arm64.tar.gz` |
| macOS Intel x64 | `macos-15-intel` | `pi-ark-<version>-darwin-x64.tar.gz` |
| macOS Apple Silicon arm64 | `macos-15` | `pi-ark-<version>-darwin-arm64.tar.gz` |
| Windows x64 | `windows-2022` | `pi-ark-<version>-win32-x64.zip` |

构建脚本在 staging directory 中执行 `npm ci --omit=dev --include=optional`，并在对应 runner 上从源码编译 native dependencies。CI 的开发依赖安装同样使用源码编译，使 PTY 的行为检查与原生安装包使用相同的工具链。Windows 的 runner 使用 Visual Studio 2022 与 Python 3.12，通过 Node 调用 npm 的 JavaScript 入口，通过系统的 tar 创建 zip 并展开 npm workspace junctions。安装包使用方需要 Node.js 22.19 或更新版本；编译所需的 Python 与 C++ 工具属于源码构建环境。Linux 的运行工具为 Bash 与 tar，默认系统安装使用 systemd；portable 使用当前用户的后台管理器。macOS 使用系统 Bash 与 tar，Windows 使用 Git for Windows 的 Git Bash 及系统内置的 PowerShell。

`.github/workflows/release.yml` 在 `main` 或 `release/**` 分支发生 push 时执行原生构建，也支持 `workflow_dispatch`。每个 runner 解压实际 archive 后执行安装 smoke，覆盖带 Unicode 与空格的安装及数据路径、setup、HTTPS 登录、Files 预览与下载、Session API、PTY 命令输出、后台 start/restart/stop、重启后的认证保持、release rollback 和数据保留。该 runner 完成 smoke 后上传可发布的 archive。`check-ci-command.mjs` 保存各个命令的输出到 `dist/native-ci/`，失败时生成包含错误内容的 Actions annotation，并将同一目录中的日志上传为诊断 artifact。每个命令默认在 10 分钟后超时，超时摘要保留最后的输出，随后停止该命令的进程树；`PI_ARK_CI_COMMAND_TIMEOUT_MS` 可以调整该时长。

### 正式发布的编排

`scripts/release-process.mjs` 提供 `release:prepare`、`release:status` 与 `release:publish` 的源码命令入口。`prepare` 默认从 systemd MainPID 及其子进程定位 `pi-ark-dev.service` 的实际 Server，并根据 `/proc/<pid>/cmdline` 中的 Server 入口读取对应的 `RELEASE.json`，随后再次确认读取期间的 service 与 Server 进程一致。它使用 artifact 的 `sourceCommit`，并核对该 commit 的 package 版本与实际运行版本。`--source <Git ref>` 表示发布负责人确认的已提交源码。实例安装目录与 service unit 可以通过 `--prefix` 和 `--service-name` 指定。

每个正式版本的状态保存在 `.tmp/release-process/<version>/state.json`，候选源码位于该目录下的 `source` Git worktree，Git 操作的临时目录位于 `tmp`。状态包含来源记录、固定的 source commit、release commit、分支与工作区。命令锁协调同一版本的准备和发布操作。`prepare` 在 `release/<version>` 分支更新项目与 workspace 的 package/lock 版本，再提交并推送候选。共享开发工作区保留当前的内容。

候选需要修正时，`prepare --source <Git ref> --refresh` 使用新的已确认源码。候选 tree 等于新来源加 package 版本更新，后续的 merge commit 使用旧候选作为第一 parent，使用新来源作为第二 parent，并通过 `Pi-Ark-Source` trailer 记录来源。候选分支的 push 会携带来源 commit，其他 checkout 可以从该分支恢复来源。`pendingSource` 保存更新期间的来源与候选状态，完成后将旧记录保存在 `previous` 中。重复执行可以恢复 commit 或 push 中断；状态文件丢失时，命令从候选分支与来源 trailer 恢复记录。正式 tag 创建后，该版本继续沿用已发布的来源。

`status` 通过 GitHub API 显示候选或正式 tag 的 run、job 和步骤，失败时读取 `Native CI command failed` annotation；`--watch` 在有 API token 时默认每 30 秒查询，匿名查询时默认每 180 秒查询，以适应公共 API 的查询频率。Git push 沿用当前 Git 配置，GitHub API 使用可选的 `GH_TOKEN` 或 `GITHUB_TOKEN`。正式发布的完成状态还会核对 Release 类型、tag 与完整的非空安装包清单。

`scripts/release-candidate.mjs` 供源码命令和 tag workflow 共用。候选须来自 `release/<version>` 分支的成功 push run，run 的 commit 和源码 package 版本须与目标一致，所需的平台 artifacts 须完整且处于保留期。`publish` 确认候选后创建并推送 annotated `v<version>` tag。Tag workflow 按候选 run ID 和 artifact IDs 下载安装包，核对对应版本的归档文件名，再通过 `contents: write` 与 `actions: read` 权限发布 GitHub Release。已完整交付的同 commit 版本可以再次确认。

实例管理员在正式 Release 完成后通过现有的 `update`、安装器和 `rollback` 执行上线或恢复，运行实例的安装状态与发布工作区分别保存。

### Linux 系统安装

System installer 默认使用以下布局：

```text
/opt/pi-ark/
  current -> releases/<version>
  previous -> releases/<previous-version>
  releases/<version>/
  install.json
  bin/pi-ark.mjs
  bin/platform.mjs
  bin/pi-ark
  bin/pi-ark.cmd
/var/lib/pi-ark/
  config.json
  auth-sessions.json
  tls/
  pi-agent/
/etc/systemd/system/pi-ark.service
/usr/local/bin/pi-ark
```

Installer 默认创建专用的 `pi-ark` service account。`--migrate-data` 可以复制现有 Global data 并更新其中指向旧 data directory 的 TLS paths。Linux 系统安装在完成 release preflight 后生成最终的候选 unit，将其写入 `<prefix>/.unit-check-*/<service-name>` 并执行 `systemd-analyze verify`，检查完成后清理候选目录；候选验证通过后才切换版本并写入真实 unit。`WorkingDirectory` 使用直接的绝对路径，并将 `%` 转义为 `%%`；`ExecStart` 参数与 `Environment` 值分别使用 systemd 的带引号语法。安装器在 `daemon-reload` 后确认 `LoadState=loaded`，然后执行所选的启动安排。systemd 在每次启动前执行 release preflight，并通过稳定 CLI 的 `serve` 命令运行 supervisor；supervisor 从 `current` 启动 Server，并处理 release 切换后的健康检查与恢复。

### 当前用户安装与后台管理

macOS 与 Windows 默认使用 portable，Linux 通过 `--portable` 选择该模式。

| 平台 | 默认 prefix | 默认 data directory |
|---|---|---|
| macOS | `~/Library/Application Support/Pi-Ark/app` | `~/Library/Application Support/Pi-Ark/data` |
| Windows | `%LOCALAPPDATA%\Pi-Ark\app` | `%LOCALAPPDATA%\Pi-Ark\data` |
| Linux portable | `~/.local/share/pi-ark` | `~/.pi-ark` |

非 default instance 的应用目录名称使用 `-<instance>` 后缀，例如 `Pi-Ark-dev` 或 `pi-ark-dev`。Portable 使用当前用户的权限，并在关闭启动终端后继续运行。

`scripts/platform.mjs` 负责平台默认路径、archive 名称与解压、release staging、release state 和 HTTPS health request。POSIX 将 `current` 与 `previous` 保存为 symlink；Windows 将二者的绝对路径保存到 `<prefix>/release-state.json`；并发读取造成短暂的替换占用时，写入流程在 5 秒内重试原子 rename。`<prefix>/install.json` 记录安装模式、Node 路径、instance、data directory 和 CLI environment。

安装器在 `<prefix>/bin/` 中创建稳定的 `pi-ark.mjs` 与配套的平台模块，另提供 POSIX launcher 和 Windows `.cmd`。非 default instance 使用对应的 CLI 名称。稳定入口加载安装时的环境和当前 release；用户可以使用完整的 Node 调用路径，或自行将该目录加入 PATH。

`start` 创建 detached 后台管理器，并将输出写入 `<prefix>/logs/pi-ark.log`。管理器在 `<prefix>/run/daemon.json` 中保存自身状态，使用带随机 token 的 loopback HTTP control channel 接收 status 与 stop。命令锁串行执行 start/stop/restart。`status` 返回运行路径和 health 等信息，`logs` 输出日志，`logs --follow` 持续读取新增内容。`stop` 请求管理器停止 Server 并清理运行状态，`restart` 先停止再启动。`serve` 保持前台运行。

### 初始化与多实例

Setup 通过 production dependency `selfsigned@5.5.0` 生成 RSA 3072-bit、825 天有效期的自签名 TLS certificate，SAN 为 `localhost` 与 `127.0.0.1`；private key 与 certificate 保存在 `PI_ARK_HOME/tls/`。登录信息可通过原有 setup 参数或 `PI_ARK_USERNAME` 与 `PI_ARK_PASSWORD` 环境变量提供。

Multi-instance installation 通过 `PI_ARK_INSTANCE`、`PI_ARK_BASE_PATH`、`PI_ARK_SERVICE_NAME` 和 `PI_ARK_CLI_NAME` 描述当前实例。Installer 为非 default instance 生成 instance-aware CLI launcher，并在 Linux 系统安装中生成独立的 service unit。`--port` 更新已有 listen port，并保存后续 setup 的默认端口；Linux 系统安装的 `--deferred-restart` 在完成候选 unit 验证和加载状态确认后创建 transient systemd timer，将重启安排在安装器返回之后。自替换的安装包预先在独立配置与数据目录中完成启动、health 与版本确认；当前 Agent 在登记 timer 后报告重启前的确认结果并结束本轮操作，服务随后重启。重启后的检查可以由用户或后续独立 Session 执行。

Frontend 从 `document.baseURI` 推导 base path。所有 API、WebSocket、Files image 和 download URL 都经过同一个 base-path helper；Vite build 使用 relative asset URL。Nginx 在 public URL 上保留 base path，并通过带末尾 `/` 的 `proxy_pass` 将该前缀移除后发送给 Fastify。Fastify 的内部 routes 继续使用 `/api` 与 `/ws`。

Auth cookie name 包含 `PI_ARK_INSTANCE`，cookie Path 对应 `PI_ARK_BASE_PATH`。同一个 hostname 下的实例不会互相覆盖 auth cookie。各实例使用独立的 Global data 与 pi agent data；Workspace `.pi-ark` state 可以共享。同一个 Session 由一个实例执行写操作。

## Static assets 与 URL fallback

Server 从 `apps/web/dist` 读取 Web assets。带 hash 的文件使用一年 immutable cache，其他文件使用 `no-cache`。不存在扩展名的路径返回 `index.html`，支持浏览器页面刷新；不存在的带扩展名路径返回 404。

## 安全说明

- TLS key、credential、password hash 和 Workspace state 应由服务账号管理。
- Auth session 以 token 哈希保存在 `PI_ARK_HOME/auth-sessions.json`，服务重启后浏览器已有登录继续有效；Logout 和密码变更会使对应 session 失效。
- API 和 WebSocket 共用认证 hook。
- File API 使用 realpath 防止相对路径和 symlink 离开 Workspace；图片与下载 stream 从已打开并再次核对 Workspace 边界的 file descriptor 读取。
- `.pi-ark` state 无法通过 Files API 读取。
- Attachment filename 会清理，并在 Session directory 中添加随机前缀。
- HTML Markdown 使用 DOMPurify 清理，并把 `style`、`script`、`link`、`meta`、`base`、`iframe`、`form`、`object`、`embed` 替换为文本。
- Terminal 与 Agent tools 拥有服务进程的系统权限。
- Workspace path 是产品范围，不是操作系统权限隔离。
- 当前生产服务应使用权限明确的专用系统账号，并只注册该账号需要访问的目录。

## 构建与检查

```bash
npm run build
npm run check
npm run check:behavior
npm run check:setup
npm run check:platform
npm run check:file-links
npm run check:file-links-ui
npm run check:release-process
npm run check:release -- "path/to/extracted-artifact"
npm run check:subagents
npm run check:subagents-ui
npm run check:ui
npm run check:markdown-ui
npm run check:terminal
npm run check:terminal-appearance
npm run check:terminal-ui
npm run release:build
```

`check:release-process` 使用隔离 Git repository、bare remote 和受控的 GitHub API 响应，检查构建来源、候选准备、源码修正、中断恢复、tag 冲突、候选安装包复用和正式交付清单；该命令包含在 `check:behavior` 中。

`check:behavior` 里的 Session 资源刷新检查使用真实 SDK、模拟的模型响应和本地 stdio MCP server，覆盖资源变更后的工具调用、会话状态保留与并发请求。`check-steering` 使用真实 SDK Session 与受控模型响应，覆盖 Queue 转为 Steering 后的投递标记、display projection 的 `steering` 标志、Run 内分段，以及 reload activity 的 running 与 done snapshot。`check-approval-settings` 覆盖全局默认、Workspace 覆盖、继承与旧布尔迁移；`check-tool-approval-loop` 覆盖三种审批模式的运行时行为。`check-session-idle-compaction` 使用真实 `AgentService`、临时 Workspace 与受控模型响应，覆盖空闲窗口边界、设置归一化与校验、每个跳过条件、尝试标记、扫描打开的 Session、加载中的 Session、关闭时的中止与 dispose 之后的扫描。

`check:setup` 检查 setup 的参数与环境变量、TLS certificate、密码摘要与 HTTPS。`check:platform` 检查平台默认路径、release state、staging 与路径迁移。`check:release -- <artifact-dir>` 使用解压后的原生 artifact 执行 portable 安装 smoke，并确认服务重启后已有 auth cookie 仍有效；设置 `PI_ARK_SMOKE_ROLLBACK=1` 后还会覆盖版本切换与 rollback 的数据保留，Release workflow 使用该设置。

`check:subagents` 使用真实 SDK Session 与受控模型响应，覆盖并发限制、图片引用、结果截取、历史分支、停止、删除、恢复与工具注册，也覆盖 steering 消息结束委派等待后工具返回 `status: "running"`、子任务继续运行、结果只回送一次、Stop 取消分离委派的结果。`check:subagent-message` 使用同样的夹具，覆盖 steer 投递与子会话 transcript、interrupt 的中止与同一任务记录重发、queued 与 unknown 目标的拒绝、`isError` 规则；该脚本包含在 `check:behavior` 中。`check:subagents-ui` 构建项目，并自动创建临时 HTTPS 实例，使用临时数据目录与独立端口执行任务面板和双向导航的 Chromium 检查。设置 `PI_ARK_CHECK_FULL_UI=1` 后，该临时实例还会执行现有的 `check:ui` 脚本。`check:model-presets-ui` 使用解压后的 artifact 或项目构建，自动创建临时 HTTPS 实例，打开 Session information 面板并检查 Model preset 菜单是否被祖先元素裁剪，检查菜单选项是否可以点击，并检查所选预设是否写入 `.pi-ark/sessions-meta.json`，设置 `PI_ARK_CHECK_VIEWPORT`（格式 `<width>x<height>`）后使用指定的浏览器视口。

`check:file-links` 覆盖路径解析、文件访问规则、分片识别、队列去重、内存缓存、持久化确认结果的装载与有效期以及取消。`check:file-links-ui` 使用独立实例检查原文首显、延迟确认期间的输入响应、文件及目录跳转、相对链接、刷新、新标签页与长消息的批量处理。

`check:markdown-ui` 使用 `PI_ARK_CHECK_URL` 与 `PI_ARK_CHECK_WORKSPACE` 指定的临时 HTTPS 实例和独立 Workspace，检查 Keep line breaks 的默认值、保存与刷新，以及会话正文、Reasoning 和 Markdown 文件预览中的换行、段落、代码块、列表和表格；它还检查这些位置里的 `style` 与 `iframe` HTML 只显示文本，`body` 的内边距保持为零。

`check:typography` 检查七个等级的标识与基准值、倍率范围与步进夹取、像素换算，以及外观设置的字段归一化；该脚本包含在 `check:behavior` 中。`check:typography-ui` 使用 `PI_ARK_CHECK_URL` 指定的实例，检查 Text size 的等级清单与像素显示、倍率改变后的计算字号、刷新后的保持、按浏览器隔离以及移动端布局。

`check:terminal` 将对应的服务源码转为 JavaScript，再以独立 Node 进程使用临时配置与实际 PTY；该进程沿用安装版的 helper 启动方式，并在超时后清理进程树。该检查覆盖 Terminal 默认配置、合法与非法设置、旧 preferences 保存、跨平台 shell 解析、中文输入输出、多 Tab 隔离、断连继续运行、offset 增量回放、自然退出保留与关闭清理；该脚本也包含在 `check:behavior` 中。`check:terminal-appearance` 检查字体默认值、历史默认列表迁移、自定义字体、偏好事件与存储失败时的行为。`check:terminal-ui` 使用 `PI_ARK_CHECK_URL` 和 `PI_ARK_CHECK_WORKSPACE` 指定的独立 HTTPS 实例与工作目录，创建检查所需的临时 Workspace，并检查 Terminal 的浏览器交互。Terminal、Settings、Markdown 与完整 UI 检查的截图默认写入项目的 `.tmp/`，也可通过 `PI_ARK_CHECK_SCREENSHOT_DIR` 指定截图目录。

Behavior scripts 覆盖 conversation segmentation、Session snapshot/UI state/Session list cache 与占用统计、流式 message_update 压缩与增量 snapshot 合并、rollback 与 restore 的 trim/append snapshot patch（`scripts/check-streaming.ts` 与 `scripts/check-session-actions.ts`）、running Session snapshot 预取、Server display pagination、active Session Fork 与 group 继承、steering 投递标记、reload activity、attachments、OAuth flow、模型偏好与 credential 断开、Provider 插件解析与模型映射、Provider 实例创建和删除、Session 注册复用模型目录、Session actions、system prompt、删除命令识别与审批原因文本、Workspace Files schema、preview 和 download metadata、WebSocket 心跳与重连等待时间、手动 compact 命令解析。Chromium script 覆盖主要页面交互、dialog、rollback 后的 composer 草稿、编辑并发送替代 message（包含仍携带同一个 marker 的 snapshot 与 Server 拒绝后的文本恢复）、permalink、首次 loading snapshot、缓存 Session 的即时显示与后台更新、刷新后的 IndexedDB Session 列表、draft/attachment/disclosure 恢复、running Session 预取后的立即打开、Browser cache 存储大小与清理、连接中断后的自动重连与草稿和阅读位置保持、`/` 候选中插入内置 compact 命令、dark theme fold contrast、earlier message 加载、tool details、interrupted warning、Files 图片/超限下载、模型 checkbox/default 和 Settings 自动保存。
