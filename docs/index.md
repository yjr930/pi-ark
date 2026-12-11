# Pi-Ark 文档

本文档目录是 Pi-Ark 的统一文档入口。README 负责项目概览和快速开始，`docs/` 负责产品行为、实现方式和完整操作说明。

## 文档索引

| 文档 | 面向读者 | 内容 |
|---|---|---|
| [功能与交互设计](product-and-interaction.md) | 产品设计、前端开发、测试 | 功能范围、信息架构、交互状态、对话行为和响应式设计 |
| [程序实现架构](architecture.md) | 开发和运维 | 前后端模块、pi SDK 集成、数据流、存储、API、安全和部署 |
| [使用手册](user-guide.md) | 使用者和管理员 | 安装、登录、Workspace、Session、Agent、Skills、MCP、Files、Terminal 和 Settings 操作 |
| [Pi 集成调研](research.md) | 开发 | pi SDK 选型、公开 API、事件和 session 存储背景 |
| [Claude Code 调研：System prompt](research-claude-code-system-prompt.md) | 开发 | 提示词的组成、自定义方式、公开模板和外泄事件（[资料时效](research-claude-code-system-prompt.md#资料时效)） |
| [Claude Code 调研：Agent 间的通信机制](research-claude-code-agent-communication.md) | 开发 | Subagent 委派、Agent Teams 的消息与任务表、跨会话消息（[资料时效](research-claude-code-agent-communication.md#资料时效)） |
| [Claude Code 调研：Memory](research-claude-code-memory.md) | 开发 | 项目指令、自动记忆、会话记录和上下文压缩（[资料时效](research-claude-code-memory.md#资料时效)、[从业者分析](research-claude-code-memory.md#从业者分析)） |
| [Pi-Ark Memory 设计](design-memory.md) | 产品设计、开发 | Workspace 的长期经验、用户确认、按需召回和设计依据 |
| [Agent 资源联合设计](design-agent-resources.md) | 产品设计、开发 | Skills、MCP、Extensions 与 Provider 插件的分层来源、启用管理、实现入口、内置 skill 与浏览器能力接入 |
| [项目指令文件的注入设计](design-project-instructions.md) | 产品设计、开发 | AGENTS.md 与 CLAUDE.md 的扫描、`system` 与 `message` 两种投递模式、压缩后再次注入、设置项与显示卡片 |
| [交互式提问工具](design-question-tool.md) | 产品设计、开发 | 提问工具的参数、两种挂起模式、答案通道、状态推导、子会话转交与界面 |
| [删除指令审批](design-tool-approval.md) | 产品设计、开发 | 删除命令的识别范围、全局/Workspace 审批模式、自动拒绝、`tool_call` 拦截、审批状态、子会话转交与界面 |
| [Session 自动命名与自动分组](design-auto-naming-and-grouping.md) | 产品设计、开发 | 检查点时机、名称来源、分组选择、辅助模型、设置项与失败处理（计划中） |
| [Session 空闲压缩](design-idle-compaction.md) | 产品设计、开发 | 空闲窗口、扫描流程、参与与跳过条件、尝试标记、与空闲回收的关系、设置项与日志 |
| [委派期间的 steering 与子会话消息](design-subagent-steering.md) | 产品设计、开发 | 委派等待的 steering gate、子会话追加消息、中断重发、结果回送与生命周期保护 |
| [进程重启后的运行恢复](design-run-resume.md) | 产品设计、开发 | 运行日志、启动恢复扫描与租约、恢复决策矩阵、中断工具结果的合成、继续指令、恢复上限与内存加固（计划中） |

## 信息来源

文档按以下顺序确认 Pi-Ark 的当前行为：

1. `apps/server/src/` 和 `apps/web/src/` 中的当前实现。
2. `scripts/check-*.ts` 与 `scripts/check-*.mjs` 中的行为检查。
3. `package.json`、`scripts/setup.mjs` 和 `scripts/pi-ark.mjs` 中的命令入口。
4. README 和 `docs/` 中的说明。

代码行为、配置字段、API、存储位置或用户交互发生变化时，同一个 commit 必须更新对应文档。实现与文档出现差异时，应先依据代码和行为检查确认当前状态，然后修正文档。

## 文档职责

- README 只保留项目定位、核心能力、快速开始、常用命令和文档入口。
- 功能与交互设计文档描述用户看到的行为、状态和操作结果。
- 程序实现架构文档描述模块职责、数据流、存储和运行机制。
- 使用手册按照用户完成任务的顺序描述操作步骤。
- Pi 集成调研记录技术选型依据和上游 pi API 背景。
- Claude Code 调研分别记录 system prompt、agent 间的通信机制和 memory 设计，按官方文档、发布记录和带版本的第三方资料标明出处。
- Pi-Ark Memory 设计记录跨 Session 的使用流程、借鉴依据和后续计划。
- Agent 资源联合设计记录 Skills、MCP、Extensions 与 Provider 插件的资源模型、服务端与页面实现入口，以及内置 `browser`、`pdf`、`mcp-servers`、`skill-authoring` 与 `provider-plugins` skill、`playwright` server、MCP 密钥目录、用户扩展目录与 Provider 插件目录的接入。
- 项目指令文件的注入设计记录 AGENTS.override.md、AGENTS.md 与 CLAUDE.md 的扫描、投递模式、消息格式、注入规则、设置项、接口与显示卡片字段。
- 交互式提问工具文档记录提问工具的参数、两种挂起模式、答案通道、状态推导、子会话转交与界面行为。
- 删除指令审批文档记录删除命令的识别范围、全局/Workspace 审批模式、自动拒绝文本、拦截时机、审批状态、子会话转交与界面行为。
- Session 自动命名与自动分组文档记录检查点、名称来源、分组选择、辅助模型、设置项与失败处理。
- Session 空闲压缩文档记录空闲窗口、扫描周期、参与与跳过条件、已加载与未加载 Session 的处理、尝试标记、与空闲回收及关闭流程的关系、设置项与日志。
- 委派期间的 steering 与子会话消息文档记录 steering gate、委派等待的分离、`subagent` 工具的结果字段、子会话追加消息工具、中断重发、结果回送，以及回送前后的刷新、回滚与删除判断。

## 维护检查表

提交涉及产品行为的改动前，应完成以下文档检查：

- 新增或修改页面、按钮、对话框、状态提示时，更新功能与交互设计文档和使用手册。
- 新增或修改服务端模块、API、WebSocket 消息、存储格式或数据目录时，更新程序实现架构文档。
- 修改安装、启动、环境变量、CLI 或部署方式时，更新 README、使用手册和程序实现架构文档。
- 修改 pi SDK 的集成方式时，更新程序实现架构文档和 Pi 集成调研。
- 新增文档或调整文档职责时，更新本索引和 `AGENTS.md` 中的文档索引。
- 调整 Skills、MCP、Extensions 或 Provider 插件，或调整内置 skill 的来源、启用状态、页面行为、配置格式或浏览器运行时行为时，更新 Agent 资源联合设计文档、功能与交互设计、程序实现架构和使用手册。
- 修改提问工具的参数、挂起行为、答案通道或问题卡片时，更新交互式提问工具文档、功能与交互设计、程序实现架构和使用手册。
- 修改删除命令的识别范围、审批模式与作用域、自动拒绝文本、审批状态、接口或审批卡片时，更新删除指令审批文档、功能与交互设计、程序实现架构和使用手册。
- 修改自动命名与自动分组的触发时机、名称来源规则、分组选择、辅助模型或设置项时，更新 Session 自动命名与自动分组文档、功能与交互设计、程序实现架构和使用手册。
- 修改空闲压缩的空闲窗口、扫描周期、参与与跳过条件、尝试标记、设置项或日志字段时，更新 Session 空闲压缩文档、功能与交互设计、程序实现架构和使用手册。
- 修改 steering gate 的判断、委派等待的分离、`subagent` 工具的结果字段、子会话追加消息或结果回送的时机，或调整回送前后的刷新、回滚与删除判断时，更新委派期间的 steering 与子会话消息文档、功能与交互设计、程序实现架构和使用手册。
- 修改项目指令文件的发现、投递模式、消息格式、注入时机、设置项、接口或显示卡片时，更新项目指令文件的注入设计文档、程序实现架构和 AGENTS.md 中的文档索引。
