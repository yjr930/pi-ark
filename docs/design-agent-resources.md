# Agent 资源联合设计：Skills、MCP、Extensions 与 Provider 插件

状态：已实现。页面行为见[功能与交互设计](product-and-interaction.md)，模块与数据流见[程序实现架构](architecture.md)，操作步骤见[使用手册](user-guide.md)。

本文档合并四项设计：Skills 管理（Global 与 Workspace 两级）、内置 MCP server（`playwright` 与 `exa`）的接入、用户扩展（Extensions）的加载与工具接入，以及 Provider 插件与自定义 Provider 实例。这些资源在 pi-ark 里共用发现、诊断与生效流程。

## 实现入口

| 入口 | 文件 | 职责 |
|---|---|---|
| 资源加载 | `apps/server/src/resource-loader.ts` | 定义三个 skill 目录，创建带 `additionalSkillPaths` 与 `skillsOverride` 的 loader，并挂载 MCP 与 codemode extension |
| Skill 服务 | `apps/server/src/skills.ts` | 扫描三段 skill、处理同名冲突、应用停用清单、保存选择并重新加载空闲 Session |
| MCP 服务 | `apps/server/src/mcp.ts` | 初始化 `mcp.json`、读取 `pi mcp list --json`、保存启用状态、检查并安装浏览器运行时 |
| 配置 | `apps/server/src/config.ts` | 读取、归一化和保存 `preferences.skills` |
| HTTP API | `apps/server/src/index.ts` | 管理 Agent 资源，提供单个 Session 的刷新与批量刷新端点 |
| Skills 页面 | `apps/web/src/components/SkillsSettings.tsx` | 三段 skill 列表、Workspace 选择器、启用复选框和 Refresh |
| MCP 页面 | `apps/web/src/components/McpSettings.tsx` | server 列表、启用开关、连接状态、诊断和浏览器运行时 |
| 扩展服务 | `apps/server/src/extensions.ts` | 扫描 `PI_ARK_AGENT_DIR/extensions`、读取加载结果与诊断、收集扩展工具名 |
| Provider 插件 | `apps/server/src/provider-plugins.ts` | 扫描插件 JSON、校验配置、存储 Provider 实例、注册 Provider 与模型发现 |
| Extensions 页面 | `apps/web/src/components/ExtensionsSettings.tsx` | 扩展列表、加载状态、注册工具与命令、安装目录和 Refresh |
| 命令行 | `scripts/pi-ark.mjs` | `pi-ark mcp` 子命令，透传 pi core 的 `mcp` 命令 |
| 发布 | `scripts/build-release.mjs` | 把源码根目录的 `skills/` 复制到安装包 |

## 1. 设计目标

- 系统自带一批 skill，与用户 skill 分开存放、分开展示、分别控制启用。
- 用户在 Global 与 Workspace 两个作用域管理自己的 skill。
- 浏览器能力通过 MCP server 提供，内置一份 `playwright` server 配置，由用户控制启用。
- 网页检索与页面抓取通过内置的 `exa` server 提供，默认启用，不需要密钥；该 server 是 Pi-Ark 自带的本地排队代理，转发到 Exa 的托管 MCP 并处理限流。
- 系统自带 skill 与 MCP server 的启用状态可在 Settings 页面修改，修改后对空闲 Session 生效，新建 Session 使用最新状态。
- 通用 MCP server 通过 `pi-ark mcp` 命令与 `mcp.json` 管理，Settings 页面只展示列表与启用开关。
- 用户可以通过文件系统安装 pi extension，扩展注册的工具在新建 Session 中可用，Settings 页面能查看加载状态与诊断。
- 用户可以通过 Provider 插件定义中转站 Provider 类型，并在 Settings 中创建多个 Provider 实例；每个实例拥有自己的渠道名与 API key。插件文件可安装、编辑与卸载，Agent 通过 `provider-plugins` skill 维护。

## 2. 资源模型

### 2.1 资源类型

| 资源 | 提供的内容 | 生效方式 |
|---|---|---|
| Skill | 操作流程与领域说明 | 名称与描述进入 system prompt，正文按需读取 |
| MCP server | 可执行工具 | 工具注册到 Session，按 exposure 决定模型可见性 |
| Extension | 事件钩子、工具、命令与资源 | Session 创建时加载，注册的工具进入工具集合 |
| Provider 插件 | Provider 类型、base URL、模型列表地址、鉴权与协议映射 | Provider 实例注册为独立 Provider，进入 Settings 与 Session 的模型运行时 |

### 2.2 两类来源

| 来源 | 作用域 | 存放位置 | 可编辑 | 启用控制 |
|---|---|---|---|---|
| Built-in | Global | 安装根目录 `skills/` | 否 | 是 |
| User | Global | `PI_ARK_AGENT_DIR/skills/` | 是 | 是 |
| User | Global | `~/.agents/skills/`（兼容位置） | 是 | 是 |
| User | Workspace | `<workspace>/.pi-ark/skills/` | 是 | 是 |
| User | Workspace | `<workspace>/.pi/skills/`（兼容位置） | 是 | 是 |
| User | Workspace | `<workspace>/.agents/skills/`，并沿父目录读到仓库根目录（兼容位置） | 是 | 是 |
| User | Global | `PI_ARK_AGENT_DIR/extensions/` | 是 | 否（移走文件即卸载） |
| User | Global | `PI_ARK_AGENT_DIR/provider-plugins/<id>.json` | 是 | 否（移走文件即卸载） |

Built-in 与 User 来源由 pi-ark 管理。用户扩展只支持 User Global，Workspace 下的 `.pi/extensions` 不加载。Provider 插件也是 User Global 文件，卸载方式是移走插件文件；Provider 实例记录在 `PI_ARK_AGENT_DIR/provider-instances.json`。

Pi-Ark 管理的目录是 `PI_ARK_AGENT_DIR/skills/` 与 `<workspace>/.pi-ark/skills/`。`.pi`、`.agents` 与 `~/.agents` 是 Pi 自身的发现位置，用于复用项目已有 skill；界面上可以停用，新增 skill 写入 Pi-Ark 管理的目录。

扫描顺序与 Pi 的加载顺序一致：`.pi/skills`、`.agents/skills`（从工作区到仓库根目录）、`PI_ARK_AGENT_DIR/skills`、`~/.agents/skills`、安装根目录 `skills/`、`.pi-ark/skills`。同名 skill 保留先发现的项，后续同名项写入诊断。没有仓库根目录时，`.agents/skills` 只扫描工作区目录。

### 2.3 MCP server 来源

| 来源 | 存放位置 | 管理方式 |
|---|---|---|
| Built-in | `PI_ARK_AGENT_DIR/mcp.json` 的 `playwright` 与 `exa` 条目 | pi-ark 初始化，用户只改启用 |
| User | `PI_ARK_AGENT_DIR/mcp.json` 的其他条目 | 通过 `pi-ark mcp` 命令或直接编辑 `mcp.json` |
| Project | `<workspace>/.pi/mcp.json` | 读取并展示，启用开关写回该文件 |

Pi 只在受信任的项目里读取 `.pi/mcp.json`。Pi-Ark 把注册进配置的工作区视为已信任，写入 `PI_ARK_AGENT_DIR/trust.json`，Session 创建时以 `resolveProjectTrust` 返回已信任。

### 2.4 Provider 插件

Provider 插件是 Pi-Ark 自己的 JSON 文件，不使用 pi extension。每个插件定义一个 Provider 类型，包含 `version`、`name`、`description`、`baseUrl`、`api`、`models`、`protocols`、`defaultProtocol` 与 `modelDefaults` 等字段。插件文件放在 `PI_ARK_AGENT_DIR/provider-plugins/<id>.json`，文件名是插件 id。

`models.url` 返回 OpenAI 格式的模型列表；`models.auth` 支持 `bearer`、`x-api-key`、`x-goog-api-key` 与 `none`，可以是数组并按顺序尝试。`models.metadataUrl` 与 `metadataFormat: "rightcode-public"` 用于补充价格与支持的协议，公共目录的 `tiers` 是价格分档，`max_context_length` 是长上下文加价的分界点。模型参数的取值顺序是：先按模型 id 从 Pi 的模型目录取上下文窗口、最大输出与思考档位，目录覆盖 anthropic、openai、openai-codex、google、xai 与 deepseek 的模型，id 匹配时依次去掉 `-high`、`-low`、`-medium`、`-xhigh`、`-tiered` 与八位日期后缀，Gemini 原生协议只接受 `minimal`、`low`、`medium`、`high` 四档，目录里的 `xhigh` 与 `max` 在这类模型上按不支持处理；目录没有命中时使用公共目录 `tiers` 的长度；再没有时使用 `modelDefaults` 的正则规则与默认值。`PI_OFFLINE` 环境下跳过目录请求。`protocols` 用模型 id 正则选择 `api` 与 `baseUrl`，`defaultProtocol` 用于没有匹配的模型。`modelDefaults` 提供 reasoning、上下文窗口、最大输出与输入类型，并支持按正则覆盖上下文窗口与最大输出；`compat` 与 `compatRules` 提供 pi API 兼容字段，Right Code 对 Claude 5、Opus 4.7 与 Opus 4.8 设置 `forceAdaptiveThinking: true`，使 Opus 5.5 使用 adaptive thinking。

Provider 实例是插件的使用记录，保存在 `PI_ARK_AGENT_DIR/provider-instances.json`，字段为 `id`、`name` 与 `plugin`。实例 id 由用户输入的 Provider name 生成小写 slug，冲突时追加数字后缀；`name` 是渠道名，作为 Provider 显示名。API key 由 pi credential store 保存到 `auth.json`，Provider id 是实例 id。每个实例最近一次发现的模型目录写在 `PI_ARK_AGENT_DIR/provider-model-cache.json`，重启后先用这份目录，再在后台请求一次中转站更新。`providerInstanceModelCache()` 维护进程级的实例目录注册表，Settings 与每个 Session 的注册共用该注册表，签名一致时复用已有目录。

SettingsService 启动时读取插件、实例与保存的模型目录，对每个有效实例调用 `ModelRuntime.registerProvider()`，Provider 配置的 `refreshModels` 使用实例保存的 credential 调用插件的模型发现逻辑。失败或插件缺失的实例不注册，错误进入 Provider 插件诊断。`createResourceLoader()` 挂载 `createProviderPluginsExtension()`，新 Session 读取插件、实例与保存的模型目录并注册同样的 Provider；注册从进程级注册表取得同一个目录对象，并以 `persistProviderModelCaches()` 作为 `onModels` 回调，因此 Session 注册复用并重新发布已发现的模型清单，Session 侧的模型发现同样写入 `provider-model-cache.json`。删除实例时移除注册表条目并重写文件。修改插件或实例后，`/reload` 或新 Session 生效。

`provider-plugins` skill 记录插件目录、JSON 格式、Right Code 默认插件、安装与卸载步骤、Provider 实例创建与维护方式。`ensureProviderPluginState()` 只在首次初始化时写入 `rightcode.json` 与空实例文件；之后删除插件文件不会自动恢复。

Right Code 默认插件使用 `https://rightapi.io/v1`、`https://rightapi.io/v1/models` 与 `https://rightapi.io/models/public`。每个 Right Code 渠道创建一个实例并使用该渠道的 API key。Claude 使用 Messages，GPT、Codex 与 Grok 使用 Responses，Gemini 使用 Gemini 原生，DeepSeek、GLM、Kimi 与 MiniMax 优先 Messages。插件参数由用户维护，更新后点击 Reload provider plugins。

#### 中转站流的 event 行归一化

部分中转站的 SSE 帧只写 `data:` 行，不带 `event:` 行，而 `@earendil-works/pi-ai` 按事件名接收帧。Server 在读取流时为这一类帧补上事件行。

补齐的条件是帧里没有 `event:` 行，并且 JSON 负载的 `type` 属于 Anthropic 事件集合：`message_start`、`message_delta`、`message_stop`、`content_block_start`、`content_block_delta`、`content_block_stop`、`ping` 与 `error`。Server 按该 `type` 补上同名的 `event:` 行，帧内其他字节保持原样；已有 `event:` 行的帧与 OpenAI 兼容的负载保持原样。

实现位于 `apps/server/src/sse-event-names.ts`，由 `apps/server/src/index.ts` 在进程启动时安装；行为检查是 `scripts/check-sse-event-names.ts`，随 `check:behavior` 执行。

Right Code 渠道在失败的流里返回 `data: {"type":"error","error":{"type":"upstream_error","message":"Upstream access forbidden, please contact administrator"}}`，不带 event 行。pi-ai 丢弃未命名的帧之后，Session 只显示 `Anthropic stream ended before message_stop`；补齐事件行之后，该帧以 `error` 事件进入 pi-ai，Session 保存的错误文本是渠道返回的原文。

## 3. 目录与发布布局

```text
<install-root>/skills/<skill-name>/SKILL.md          # Built-in，随版本更新
$PI_ARK_AGENT_DIR/skills/<skill-name>/SKILL.md       # User Global
<workspace>/.pi-ark/skills/<skill-name>/SKILL.md     # User Workspace
<workspace>/.pi/skills/<skill-name>/SKILL.md         # 兼容位置，Pi 自身读取
<workspace>/.agents/skills/<skill-name>/SKILL.md     # 兼容位置，Pi 自身读取
~/.agents/skills/<skill-name>/SKILL.md               # 兼容位置，Pi 自身读取
$PI_ARK_AGENT_DIR/provider-plugins/<plugin-id>.json  # Provider 类型插件
$PI_ARK_AGENT_DIR/provider-instances.json            # Provider 实例记录
$PI_ARK_AGENT_DIR/provider-model-cache.json          # Provider 实例的模型目录缓存
```

- `scripts/build-release.mjs` 在打包时把源码根目录的 `skills/` 复制到安装包，并随安装进入安装根目录。
- 安装根目录由 `apps/server/src/resource-loader.ts` 从自身模块位置向上解析，与服务端自身位置一致。
- Built-in 目录由 release 管理，pi-ark 更新版本时整体替换，用户的启用与停用记录保存在 `config.json`。
- Workspace 的 `.pi-ark/skills` 按需创建，`ensureWorkspaceState()` 只负责 `sessions` 目录。
- 兼容位置由项目自身维护，Pi-Ark 启动时读取，开关状态按作用域保存。

## 4. 启用状态与配置

启用状态写在 `PI_ARK_HOME/config.json` 的 `preferences.skills` 下。

```json
{
  "preferences": {
    "skills": {
      "disabledBuiltin": ["browser"],
      "disabledGlobal": ["pdf-tools"],
      "disabledWorkspace": { "<workspace-id>": ["release-check"] }
    }
  }
}
```

- 停用清单按 skill 名称记录，加载后名称在集合内不重复。
- Built-in 的停用记录独立保存，用户停用过的内置 skill 在升级后保持停用。
- 停用清单保存时按当前扫描结果归一化，丢弃已不存在的名称。
- 启用状态按 Workspace ID 存储，Workspace 移除后停用记录保留，重新注册同名 Workspace 时行为可预期。

MCP server 的定义与启用状态主要写在 `PI_ARK_AGENT_DIR/mcp.json`，pi core 的 MCP extension 直接读取该文件。`enabled`、`exposure`、`toolExposure`、`timeout` 与 server 定义保存在一起；Settings 页面只修改 `enabled`，其他字段由 `pi-ark mcp` 命令或直接编辑文件修改。工作区 `.pi/mcp.json` 里的 server 以 Project 来源展示，开关写回该文件。

## 5. 服务端模块

| 模块 | 职责 |
|---|---|
| `resource-loader.ts` | 定义 skill 来源表（Pi-Ark 目录、`.pi`、`.agents`、`~/.agents`），创建带 `additionalSkillPaths` 与 `skillsOverride` 的 `DefaultResourceLoader`，挂载 MCP、codemode 与 Provider 插件 extension，以 `noContextFiles: true` 关闭 system prompt 的项目上下文，并把资源位置与安装规则写入 system prompt |
| `skills.ts` | `SkillService` 扫描全部 skill 来源、处理同名冲突、应用停用清单、保存选择并重新加载空闲 Session |
| `mcp.ts` | `McpService` 初始化 `mcp.json`、读取 `pi mcp list --json`（含工作区 `.pi/mcp.json`）、保存启用状态、检查并安装浏览器运行时 |
| `extensions.ts` | `ExtensionService` 扫描用户扩展、读取加载结果与诊断、收集扩展工具名并重载空闲 Session |
| `provider-plugins.ts` | Provider 插件文件扫描与校验、实例存储、模型目录缓存、Provider 注册、模型发现与协议映射 |
| `config.ts` | `SkillSelection` 的归一化、校验、读取与原子保存；启动时创建扩展目录 |
| `index.ts` | 创建 `SkillService`、`McpService` 与 Provider 插件实例端点；启动时初始化 Provider 插件目录与实例文件 |

- Skill 行字段为 `name`、`description`、`scope`、`source`、`origin`、`location`、`enabled` 与 `explicitOnly`。
- Skill 的 `location` 是 skill 目录；MCP server 的启动命令或 URL 由列表结果的 `transport` 字段返回。
- `SkillService` 不单独保存完整列表；每次请求重新扫描目录，并与保存的停用清单合并。

## 6. 加载与生效

- Built-in、Global 与 Workspace 的 Pi-Ark 目录存在时通过 `additionalSkillPaths` 传给 `DefaultResourceLoader`；`.pi`、`.agents` 与 `~/.agents` 由 loader 自身发现。
- `skillsOverride` 把 `skill.filePath` 对照来源表，再根据对应作用域的停用清单过滤。
- `reload()` 传入 `resolveProjectTrust: async () => true`，工作区按已注册即已信任处理；`ensureWorkspaceTrust()` 同时写入 `PI_ARK_AGENT_DIR/trust.json`，供 `pi mcp` 命令读取项目配置。
- system prompt 开头的 `Pi-Ark resource locations` 段写明安装位置，`appendSystemPromptOverride` 把它放在用户 append 之前。
- `DefaultResourceLoader` 的 `noContextFiles` 由 `preferences.agent.projectInstructions.mode` 决定：`system` 模式（默认）把它设为 `false`，AGENTS.override.md、AGENTS.md 与 CLAUDE.md 进入 system prompt 的 `<project_context>` 段；`message` 模式把它设为 `true`，这些文件由 `project-instructions.ts` 渲染为 `pi-ark.project-instructions` 会话消息，在新建 Session、资源重载与压缩后注入，见[项目指令文件的注入设计](design-project-instructions.md)。
- MCP 通过 `createMcpExtension` 挂载，`codemode` 通过 `createCodemodeExtension` 挂载。
- 用户扩展由 `DefaultResourceLoader` 从 `PI_ARK_AGENT_DIR/extensions` 自动发现，与 MCP、codemode 的 inline 扩展共用同一个 loader。
- `extensionToolNames()` 只收集 `exposure` 为 `direct` 或 `model-only`、且 `defaultActive` 不为 `false` 的用户扩展工具，并加入 Session 的工具允许名单与初始活动工具。
- `codemode` 注册为默认停用；Session 把 codemode 加入可用工具，再用初始活动工具集合将其排除。MCP extension 在 Session 启动时根据启用且 `exposure` 为 `codemode` 的 server 配置把 `codemode` 加入活动工具。
- MCP 扩展在 `session_start` 启动后台连接，在 `session_shutdown` 关闭旧连接。Settings → MCP 提供连接状态和诊断。
- Composer 的 `/reload` 为当前空闲主 Session 重新读取资源，并按最新资源重建工具允许名单与初始活动工具。替换流程见[程序实现架构](architecture.md#session-创建与恢复)。
- 保存 MCP 启用状态或 Skill 选择，以及显式请求 Extensions 或 Skills 重载时，服务端通过 `reloadIdleSessions()` 批量更新符合条件的空闲 Session。正在运行的 Session 继续使用原有资源。新建 Session 或从磁盘恢复 Session 时加载最新资源。
- Global system prompt 预览使用与目标 Workspace 相同的停用集合，保证预览与运行时一致。

## 7. 内置 skill

### 7.1 首批清单

| Skill | 用途 | 依赖 |
|---|---|---|
| `browser` | 用 MCP `playwright` server 打开网页、点击、输入、截图 | `playwright` MCP server 已启用且浏览器运行时已安装 |
| `mcp-servers` | 接入、验证和维护 MCP server，包含密钥通道与排查步骤 | 无 |
| `pdf` | 抽取 PDF 每页文字，并按页渲染图片，两路结果合并成对文档的理解 | poppler 的 `pdfinfo`、`pdftotext`、`pdfimages` 与 `pdftoppm` |
| `skill-authoring` | 创建、修改或安装 skill 到 Pi-Ark 管理的目录 | 无 |

后续新增内置 skill 时同时更新本表与 `docs/index.md`。

### 7.2 browser skill 的内容要点

- 打开页面后先取页面快照，再按快照里的元素引用执行点击或输入。
- 脚本用 `describeNamespace("playwright")` 或 `searchTools()` 找到 `mcp__playwright__*` 工具，再通过 `tools.<name>(args)` 调用。
- 一次脚本完成打开页面、取快照、定位元素、点击与截图，减少模型往返。
- 文本结果用 `text()` 输出，截图用 `image()` 输出图片。
- 需要保存页面证据时使用整页截图，需要表达当前屏幕时使用视口截图。
- 页面依赖异步加载时，用 `browser_wait_for` 等待目标元素出现再继续。
- 脚本失败时保留部分输出，按 `Script error` 调整参数后重试。
- 工具不可用时，先确认 `playwright` server 已启用、浏览器运行时已安装。

### 7.3 mcp-servers skill 的内容要点

- 说明 server 定义文件、命令行入口、支持的传输与生效时机。
- 给出 stdio 与 HTTP 两种添加命令，以及 server 名与工具标识符的命名规则。
- 规定搜索类 server 保持 `exposure` 为 `codemode`，需要直接可见时用 `toolExposure` 单独放开。
- 说明写入 `description` 会影响系统提示词与 `searchTools()` 的排序。
- 列出密钥的三条通道与推荐顺序，密钥目录为 `PI_ARK_AGENT_DIR/secrets`。
- 给出用户自行写入密钥的四步流程，密钥内容不进入对话。
- 给出验证命令与排查顺序，包括 `mcp.log` 与 OAuth 登录。

### 7.4 pdf skill 的内容要点

- 双通道：`pdftotext` 抽取每页文字，`pdftoppm` 按页渲染图片，两路结果合并成对文档的理解。
- `scripts/pdf.mjs` 提供 `probe`、`text` 与 `pages` 三个子命令，只用 Node 标准库，运行依赖 poppler 的 `pdfinfo`、`pdftotext`、`pdfimages` 与 `pdftoppm`。
- `probe` 按页面特征给出通道建议：非空白字符不足 50 个的页面为 `render-required`，有大图或有 5 行以上表格状排版的页面为 `render-recommended`，其余为 `text-only`。文档超过 40 页时只打印摘要与压缩后的页码列表。
- 渲染默认 150 DPI 与 JPEG 质量 85，A4 页面得到 1240x1754 像素，位于 read 工具的 2000 像素缩放上限以内。poppler 0.58.0 之前的版本拒绝 `-jpegopt` 时，脚本去掉该参数重试一次，输出行标注 `poppler default quality`。
- 文字通道默认按阅读顺序输出，`--layout` 保留横向排版供表格页使用；`--out` 把长文本写入文件，再用 read 的 `offset` 与 `limit` 分段读取。
- 缺少 poppler 时脚本以 `缺少命令` 报错，并按平台给出一条安装命令（Debian 与 Ubuntu 的 `apt-get`、Fedora 与 RHEL 的 `dnf`、macOS 的 `brew`、Windows 的 `scoop` 或 conda-forge）；模型不接受图片输入时退回文字通道。

## 8. MCP 接入

### 8.1 配置模型

`PI_ARK_AGENT_DIR/mcp.json` 是 Pi-Ark 管理的 MCP server 配置文件。工作区里的 `.pi/mcp.json` 也会被读取，其中的 server 以 Project 来源展示。

- stdio server 使用 `command`、`args`、`env`、`cwd`。
- HTTP server 使用 `url`、`headers`、`oauth`。
- 两类 server 都支持 `timeout`、`enabled`、`exposure`、`toolExposure` 与 `description`。
- `env` 与 `headers` 的值支持 `${VAR}` 引用环境变量，也支持 `!command` 形式的取值命令。
- server 名称只允许字母、数字、`_` 与 `-`。
- SSE 传输不受支持。

### 8.2 命令行与配置文件

- pi-ark 提供 `pi-ark mcp` 子命令，透传 pi core 的 `mcp` 命令，并设置 `PI_CODING_AGENT_DIR` 指向 `PI_ARK_AGENT_DIR`。
- `pi-ark mcp list --json` 输出每个 server 的 `name`、`scope`、`source`、`enabled`、`exposure`、`transport`、`state`、`tools` 与 `errors`；界面列表使用其中的名称、启用状态、exposure、transport、连接状态、工具与错误信息，`playwright` 与 `exa` 的来源标记为 Built-in，工作区 `.pi/mcp.json` 里的 server 标记为 Project。
- `pi-ark mcp add <name>` 写 `PI_ARK_AGENT_DIR/mcp.json`，stdio 用 `--env` 与 `--` 后的命令定义，HTTP 用 `--url`、`--header`、`--bearer-token-env-var`。加 `-l` 时写工作区 `.pi/mcp.json`。
- `pi-ark mcp remove <name>` 删除配置，已保存的 OAuth 凭据保留。
- `pi-ark mcp login <name>` 与 `pi-ark mcp logout <name>` 处理 OAuth 登录与退出。
- 密钥通过 `--env`、`--header` 与 `--bearer-token-env-var` 引用环境变量，pi-ark 不提供单独的密钥存储界面。
- 安装器创建 `PI_ARK_AGENT_DIR/secrets` 目录并保持 0700，`env` 与 `headers` 的值用 `!command` 引用该目录下的文件。用户自行写入密钥时只接触该目录，密钥内容不进入对话。
- 用户可以直接编辑 `PI_ARK_AGENT_DIR/mcp.json`，格式与 pi 的 `mcp.json` 一致。
- Settings 的启用开关写入定义该 server 的文件：工作区 `.pi/mcp.json` 里的 server 写回项目文件，其他 server 写回 `PI_ARK_AGENT_DIR/mcp.json`。
- 项目级配置依赖项目信任。Pi-Ark 在 Workspace 注册时把路径写入 `PI_ARK_AGENT_DIR/trust.json`，每次读取 MCP 列表前重新确认。
- 配置变化后，Settings 页面通过 `Refresh` 按钮重新执行 `pi-ark mcp list --json` 并更新列表。
- 新 Session 启动时读取最新配置，运行中的 Session 需要重建后使用新配置。

### 8.3 内置 server 定义

`PI_ARK_AGENT_DIR/mcp.json` 由 pi-ark 初始化为以下内容。`enabled` 由 Settings 页面的开关修改，`exposure` 由 `pi-ark mcp` 命令或配置文件修改。

```json
{
  "mcpServers": {
    "exa": {
      "command": "<服务进程使用的 node>",
      "args": ["<安装目录>/apps/server/dist/agent-tools/exa-proxy.js"],
      "enabled": true,
      "exposure": "codemode",
      "description": "Web search and page content fetching (Exa). ... A result that mentions 429 means Exa is throttling the account, which is temporary: wait a few seconds and retry the same call instead of switching to another tool."
    },
    "playwright": {
      "command": "<服务进程使用的 node>",
      "args": ["<安装目录>/node_modules/@playwright/mcp/cli.js", "--browser=chromium", "--headless", "--caps=config,network,storage,devtools,vision"],
      "enabled": false,
      "exposure": "codemode",
      "description": "Browser automation for web pages"
    }
  }
}
```

- 首次启动且 `mcp.json` 不存在时写入上面的内容；已有的 `mcp.json` 保留原内容，缺少 `exa` 条目时补上该条目。
- `@playwright/mcp` 0.0.85 是 Server 的依赖，随发布包安装到 `<安装目录>/node_modules/@playwright/mcp`。
- `playwright` 的 `command` 取 `PI_ARK_NODE_PATH`，没有该变量时取服务进程的可执行文件；`args` 的第一项是该包的 `cli.js`，每个 Session 直接启动 node，不产生 npm 包装进程。
- `playwright` 固定版本 `0.0.85`，默认 `enabled: false`，用户首次启用时进入浏览器运行时检查。
- 早期版本写入的 `playwright` 条目以 `npx @playwright/mcp@0.0.85` 启动。`ensureConfig()` 在 Server 启动时把这种条目迁移为 node 启动，并保留原有的 `enabled`、`exposure`、`description`、额外参数与其他字段。
- 迁移只处理 `command` 为 `npx` 或 `npm`、且 `args[0]` 等于 `@playwright/mcp@0.0.85` 的条目；其他 `command` 或包版本的条目保持原样。
- 安装目录包含发布版本号，因此升级到新版本后，`ensureConfig()` 把 `command` 为 node、且 `args[0]` 指向其他发布目录 `cli.js` 的 `playwright` 条目改为指向当前安装目录的 `cli.js`，`command` 取当前的 node 可执行文件，其余参数与其他字段保持不变。
- `playwright` 条目以 node 启动、且 `args` 只含启动项与可选的 `--caps` 时，`ensureConfig()` 补上 `--browser=chromium` 与 `--headless`；迁移与参数补齐在同一次调用内完成，后续启动不再因该条目写文件。
- `exa` 是 Pi-Ark 自带的本地 stdio server，默认 `enabled: true`，不需要密钥与额外运行时；`command` 取 `PI_ARK_NODE_PATH`，没有该变量时取服务进程的可执行文件。
- 早期版本写入的 `exa` 条目是直连 `https://mcp.exa.ai/mcp` 的远程形式。`ensureConfig()` 遇到这种条目（`url` 指向 `mcp.exa.ai` 且 `description` 仍是出厂文本）时把它换成排队代理，保留 `enabled`、`exposure`、`toolExposure`、`timeout` 与 `env`；其他自定义条目保持原样。
- `exposure` 默认 `codemode`，模型通过脚本调用工具，工具声明不常驻请求。

#### exa 的限流与排队

Exa 按账号限制每秒请求数：无密钥的免费连接约每秒 3 个请求，且搜索与抓取共享这份额度；付费档位为 Starter 每秒 10 个、Developer 每秒 25 个、Growth 每秒 50 个，抓取端点在三档都是每秒 100 个。超过额度时上游返回 429，重试几秒后即可恢复。

`exa-proxy.ts` 是这份限制的承载位置。它维护先进先出的等待队列，用令牌间隔控制发出速率，同一时刻的在途请求数由档位决定；遇到 429 时按 1 秒、2 秒、4 秒退避重试，成功次数累积后把速率上调 8%，触发 429 时把速率减半，于是付费账号会逐步跑满自己的额度。每个 Session 启动一个代理进程，速率与下一次可发送时刻记录在 `PI_ARK_AGENT_DIR/exa-proxy/state.json`，多个 Session 共享同一份调度。

档位由 MCP 条目的环境变量决定：`EXA_API_KEY` 或 `PI_ARK_AGENT_DIR/secrets/exa` 提供密钥后默认使用 `auto`，从每秒 10 个起步、上限每秒 50 个；`EXA_PLAN` 可声明 `free`、`starter`、`developer`、`growth` 或 `auto`。`EXA_INITIAL_QPS`、`EXA_SEARCH_QPS`、`EXA_FETCH_QPS`、`EXA_SEARCH_IN_FLIGHT` 与 `EXA_FETCH_IN_FLIGHT` 分别覆盖起始速率、两个池的上限与并发数。

### 8.4 工具暴露

`@playwright/mcp` 0.0.85 的 README 列出 61 个 `browser_*` 工具，默认连接暴露 25 个核心工具（包括 `browser_navigate`、`browser_snapshot`、`browser_click`、`browser_type`、`browser_take_screenshot`、`browser_wait_for`）。首版决定整个 `playwright` server 使用 `codemode` 暴露：

- 连接后暴露的工具不进入请求声明，MCP 相关声明只有 `codemode` 一个工具。
- 模型按 browser skill 的指导写脚本，通过 `tools.mcp__playwright__browser_*` 调用工具。
- `direct` 与 `toolExposure` 方案作为备选，首版不采用。

### 8.5 浏览器运行时

- 浏览器二进制不进入 pi-ark 发布包，安装到 Playwright 的浏览器缓存目录；设置 `PLAYWRIGHT_BROWSERS_PATH` 时取该变量的值，否则 Linux 使用服务用户 home 下的 `.cache/ms-playwright`，macOS 使用 `Library/Caches/ms-playwright`，Windows 使用 `%LOCALAPPDATA%` 下的 `ms-playwright`。
- 用户在 Settings 启用 `playwright` server 时，Server 检查缓存目录中是否存在 Chromium 目录。
- 缺失时 Server 自动执行 `node <安装目录>/node_modules/@playwright/mcp/cli.js install-browser chromium --only-shell`。
- 安装任务在 Server 内串行执行，同一时间只允许一个任务。
- 安装状态取 `Not installed`、`Installing`、`Installed`、`Failed`。
- 安装失败时保留日志，server 保持停用；再次打开启用开关可以重试。
- Settings 页面在 Browser runtime 区域展示目标目录、状态与失败日志。

### 8.6 截图与结果

- `browser_take_screenshot` 不带 `filename` 时把图片作为 image result 返回，并把文件写入输出目录。
- `browser_take_screenshot` 带 `filename` 时把图片保存到指定文件，返回文件结果。
- codemode 脚本用 `image()` 把截图输出给模型。
- pi-ark 的 Web 端已经能渲染 tool result 中的图片，点击可以放大。
- 页面正文与快照文本按现有 tool result 展示，长文本保留折叠。

### 8.7 安装流程中的推荐步骤

- 安装流程不自动启用浏览器能力。
- Settings 的 MCP 页面在 `playwright` 行显示 `Recommended` 标记和 Browser runtime 区域。
- 推荐步骤不阻塞其他功能，用户可以从 MCP 页面随时进入。
- `browser` 的启用状态由 `playwright` MCP server 控制；Skills 页面不为该行提供开关，未启用时显示 Disabled 与到 MCP 打开的提示。

## 9. Extensions

### 9.1 目录与布局

`PI_ARK_AGENT_DIR/extensions` 是唯一扩展目录，`ensurePiArkAgentState()` 在 Server 启动时创建。该目录支持三种布局：

| 布局 | 入口 |
|---|---|
| 单文件 | `<name>.ts` 或 `<name>.js` |
| 目录与入口文件 | `index.ts` 或 `index.js` |
| 带依赖的目录 | `package.json` 中的 `pi.extensions` 字段声明一个或多个入口 |

Workspace 下的 `.pi/extensions` 不加载，因为 `SettingsManager` 以 `projectTrusted: false` 创建。扩展可以在 `resources_discover` 中返回 skill、prompt 与 theme 路径，这些资源按临时作用域加入 Session。

### 9.2 加载与工具接入

- `DefaultResourceLoader` 的 `agentDir` 为 `PI_ARK_AGENT_DIR`，SDK 自动发现扩展目录，与 MCP、codemode 的 inline 扩展共用同一个 loader。
- `ExtensionService.list()` 用与 Session 相同的 loader 配置执行 `reload()`，读取 `getExtensions()` 的扩展、工具、命令、错误与警告。每次请求重新加载，列表反映当前文件。
- `extensionToolNames()` 只收集 `exposure` 为 `direct` 或 `model-only`、且 `defaultActive` 不为 `false` 的用户扩展工具。`<inline:...>` 与 `builtin:` 扩展不参与收集，MCP 工具继续由 `codemode` 暴露机制管理。
- `AgentService` 在创建 Session 前把收集到的工具名加入 `createAgentSession` 的 `tools` 参数与初始活动工具；Global system prompt 预览使用同一套工具名。
- 扩展注册与内置工具同名的工具时，同名工具覆盖内置实现，因为 SDK 在建立工具表时先写入内置工具、再写入扩展工具。
- 改动扩展文件后，可以在当前主 Session 执行 `/reload` 应用更新，或通过 Settings → Extensions 批量[刷新空闲 Session](#6-加载与生效)。
- 扩展运行在 Session 的 extension runtime 中。pi-ark 调用 `session.bindExtensions({})`，SDK 使用空操作 UI 上下文与 `print` 模式；事件钩子、工具、命令与会话状态写入可用，确认、选择与输入返回空结果。

### 9.3 状态与诊断

- `status` 取 `loaded` 或 `failed`。目录中的入口文件没有加载成功时标记为 `failed`。
- `tools` 中每项的 `active` 表示工具会进入 Session 的模型工具列表；`active` 为 false 的工具已注册，但需要显式激活。
- `commands` 每项包含 `name` 与 `description`，页面显示为 `/命令名`，Composer 的 `/` 列表同时展示 skill 与扩展命令。
- `diagnostics` 来自 loader 的错误与警告，按扩展入口归属。不在扩展目录内的加载错误（例如 `settings.json` 中声明的其他路径）进入响应的顶层 `diagnostics`。
- 目录下不以 `.ts` 或 `.js` 结尾的单文件、没有入口的目录与 dotfile 不进入列表。

### 9.4 边界

- 第一版不提供启用开关，卸载方式是从扩展目录移走文件或目录。
- 扩展在 Session 进程内执行，拥有服务账号权限；安装扩展等同于授予该扩展同等的系统权限。
- 交互式 UI 不可用；需要用户回答时使用 Agent 自带的提问工具。

## 10. Settings 页面

### 10.1 Skills

页面分三段，顺序固定：

1. Built-in skills：复选框、名称、描述、状态、目录与 View。
2. Global skills：复选框、名称、描述、来源标记、目录与 View。
3. Workspace skills：顶部 Workspace 选择器，默认使用 URL 指定的 Workspace，没有指定时使用第一个 Workspace，行结构与 Global 相同。

来源标记取 `Built-in` 与 `Managed`，状态取 `Enabled`、`Disabled` 与 `Explicit only`。

- Global 段包含 `PI_ARK_AGENT_DIR/skills` 与 `~/.agents/skills` 的 skill；Workspace 段包含 `.pi-ark/skills`、`.pi/skills` 与各级 `.agents/skills`。View 展开后的 Origin 显示 skill 来自哪一类目录。
- Built-in 行同样提供启用与 View，没有编辑与删除。
- 页面顶部显示启用 skill 数量、模型可见 description 的总字符数与估算 token。
- View 展开 Source、Scope、Origin、Mode 与 Location，并提示在 Terminal 打开该目录下的 `SKILL.md` 阅读正文。
- 创建与编辑通过 Terminal 完成，页面给出目录路径。
- Diagnostics 区域列出扫描错误与同名冲突。

### 10.2 MCP

页面只有一个列表，覆盖内置、用户与项目 server：

- 每行包含名称、来源、transport、exposure、启用开关、连接状态、注册动作数量与诊断。`playwright` 行额外显示 Advanced capabilities 开关，默认开启，在 server 启用后可操作。
- 来源取 `Built-in`、`User` 与 `Project (.pi/mcp.json)`。Project 行的开关写回工作区 `.pi/mcp.json`，其他行写回 `PI_ARK_AGENT_DIR/mcp.json`。
- `browser` skill 的状态跟随 `playwright` 的启用状态，Skills 页面不为它提供开关。
- `playwright` 行带 `Recommended` 标记与 Browser runtime 区域。
- 页面不提供添加、编辑、删除与 OAuth 登录按钮，这些操作通过 `pi-ark mcp` 命令完成。
- 需要登录的行显示 `Needs sign-in` 与命令 `pi-ark mcp login <server>`。
- 浏览器未安装或上次安装失败时，打开启用开关触发自动安装，行内显示安装状态、目标目录与失败日志。
- 连接状态取 `Starting`、`Connected`、`Needs sign-in`、`Failed`、`Disabled`。
- `Refresh` 重新执行 `pi-ark mcp list --json`，更新列表和连接状态。要将手动修改的 MCP 配置应用到当前主 Session，请在 Composer 中执行 `/reload`。
- 页面首次进入 MCP 类别时读取一次，停留在该类别期间不自动刷新。
- 列表为空时显示 `pi-ark mcp add <name>` 提示。
- `browser` 的启用状态由 `playwright` MCP server 控制；Skills 页面不为该行提供开关，未启用时显示 Disabled 与到 MCP 打开的提示。

### 10.3 Extensions

Extensions 类别显示已加载扩展数量、注册工具数量与扩展列表。每行包含名称、加载状态、注册工具数量、扩展路径、工具标记、命令和诊断。列表上方的 Refresh 会读取最新加载结果，并请求刷新符合条件的空闲 Session。页面底部显示 Install directory 路径与文件布局说明；列表为空时显示添加文件的提示。

扩展命令同时进入 Composer 的 `/` 列表：skill 插入 `/skill:名称`，扩展命令插入 `/名称`，两者不再共用裸 `/名称` 命名空间。

## 11. API

| 方法与路径 | 作用 |
|---|---|
| `GET /api/skills?workspaceId=` | 返回 Built-in、Global、Workspace 三段列表、来源、状态与诊断 |
| `PUT /api/skills/selection` | 保存 `disabledBuiltin`、`disabledGlobal` 与 `disabledWorkspace` |
| `POST /api/skills/reload` | 重建 loader 并重新加载空闲 Session |
| `GET /api/mcp?workspaceId=` | 返回 server 列表、状态、工具数量与诊断 |
| `PUT /api/mcp/servers/:name/state` | 保存启用状态，`workspaceId` 决定 Project server 的写入文件 |
| `PUT /api/mcp/servers/:name/advanced` | 保存 playwright 的高级 capability 开关 |
| `GET /api/mcp/browser` | 返回浏览器安装状态、版本、目录与安装日志 |
| `POST /api/mcp/install-browser` | 启动浏览器运行时安装并返回当前状态 |
| `GET /api/extensions?workspaceId=` | 返回扩展目录、扩展列表、注册工具与命令、加载状态与诊断 |
| `POST /api/extensions/reload` | 重新加载空闲 Session |
| `POST /api/workspaces/:workspaceId/sessions/:sessionId/reload` | 刷新指定的空闲主 Session，见 [Session API](architecture.md#session) |

## 12. 诊断与升级

- `mcp.json` 解析失败、server 连接失败与浏览器安装失败时，诊断进入 Settings 页面。
- `pi-ark mcp list --json` 返回的 `errors` 与每个 server 的 `error` 进入列表诊断。
- 需要 OAuth 登录时，行内显示 `pi-ark mcp login <server>` 命令提示。
- 配置文件变化后，Settings 页面通过 `Refresh` 重新读取列表；新 Session 使用最新配置。
- Skill 名称冲突保留先发现的项，冲突项进入诊断。
- 同名冲突下停用只作用于胜出的项。
- 内置 skill 升级时整体替换 `skills/`，用户停用记录保留。
- `mcp.json` 已存在时 Server 保留原内容，内置 server 的版本与启用状态由该文件保存。

## 13. 实施顺序（已完成）

1. 抽取 `createResourceLoader()`，加入 `additionalSkillPaths` 与 `skillsOverride` 支持。
2. 增加 `SkillService` 与 Skills 页面，覆盖 Built-in、Global、Workspace 三段。
3. 挂载 `createMcpExtension` 与 `createCodemodeExtension`，初始化 `mcp.json`。
4. 增加 MCP 列表与启用开关、`pi-ark mcp` 命令透传、手动刷新、浏览器自动安装与推荐标记。
5. 加入 `browser` 内置 skill，与 MCP 页面联动显示依赖状态。
6. 增加用户扩展目录、`ExtensionService`、扩展工具名接入 Session 工具集合与 Extensions 页面。
7. 更新 `docs/product-and-interaction.md`、`docs/architecture.md`、`docs/user-guide.md` 与 `docs/index.md`。
8. 接入 `.pi`、`.agents` 与 `~/.agents` 的 skill 来源、工作区 `.pi/mcp.json` 的 server 来源、工作区信任，以及安装位置提示与 `skill-authoring` 内置 skill。

