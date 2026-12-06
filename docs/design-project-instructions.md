# 项目指令文件的注入设计

状态：已实现。模块与数据流见[程序实现架构](architecture.md)，Agent 资源的来源见[Agent 资源联合设计](design-agent-resources.md)。

本文档描述 Pi-Ark 如何把工作区的 `AGENTS.override.md`、`AGENTS.md` 与 `CLAUDE.md` 文件送进 Session。这些文件在本文档中称为项目指令文件。投递方式由 `preferences.agent.projectInstructions.mode` 决定，取值为 `system` 与 `message`。

## 目标

- 项目指令文件有两种投递模式：`system` 由 pi SDK 写入 system prompt，`message` 注入为一条隐藏的会话消息。
- 默认模式是 `system`，沿用 pi SDK 的投递路径，行为与引入消息注入之前一致。
- 文件内容与文件顺序由 pi SDK 的发现逻辑决定，Pi-Ark 不另行实现目录遍历。
- `message` 模式下，新建 Session、资源重载与上下文压缩之后，模型都能在当前上下文看到项目指令文件。
- 设置页面可以选择投递模式、追加一段用户指令，并在 `message` 模式下预览最终发送给模型的内容。

## 实现入口

| 入口 | 文件 | 职责 |
|---|---|---|
| 文件扫描与渲染 | `apps/server/src/project-instructions.ts` | 导出消息类型标识、扫描文件、渲染文本、组合扫描与渲染、读取设置 |
| 设置模型 | `apps/server/src/project-instructions-settings.ts` | 投递模式的默认值、归一化与校验，以及 append 长度上限 |
| 设置存储 | `apps/server/src/config.ts` | 读写 `preferences.agent.projectInstructions` |
| 注入 | `apps/server/src/agents.ts` | 在 `message` 模式的 Session 构建、资源重载与压缩结束时追加消息 |
| 资源加载 | `apps/server/src/resource-loader.ts` | 按 `contextFilesInSystemPrompt` 设置 `DefaultResourceLoader` 的 `noContextFiles` |
| 显示投影 | `apps/server/src/session-display.ts` | 保留项目指令消息，并标记为设置卡片 |
| HTTP API | `apps/server/src/index.ts` | 读取与保存设置，返回文件摘要与 `message` 模式的渲染预览 |

## 投递模式

`system` 模式把项目指令文件放进 system prompt。`createResourceLoader()` 的 `contextFilesInSystemPrompt` 为真时把 `noContextFiles` 设为 `false`，`DefaultResourceLoader` 调用 pi SDK 的上下文文件扫描，结果进入 system prompt 的 `<project_context>` 段。该模式不追加会话消息。

`message` 模式把项目指令文件放进一条隐藏的会话消息。`contextFilesInSystemPrompt` 为假时 `noContextFiles` 为 `true`，pi SDK 不把项目指令文件写入 system prompt，Pi-Ark 改为渲染一条 `pi-ark.project-instructions` 消息。

其他 system prompt 来源在两种模式下相同：`SYSTEM.md`、`APPEND_SYSTEM.md`、Pi-Ark 的资源位置说明与 `preferences.agent.systemPrompt.append`。

| 场景 | `mode` | `noContextFiles` | 项目指令文件的位置 | 会话消息 |
|---|---|---|---|---|
| 默认 | `system` | `false` | system prompt 的 `<project_context>` 段 | 不追加 |
| 设置选择消息注入 | `message` | `true` | `pi-ark.project-instructions` 会话消息 | 新建、重载与压缩后追加 |

`AgentService.buildSessionRuntime()`、`AgentService.getGlobalSystemPrompt()` 与 `index.ts` 里的 `ExtensionService` 都读取同一份 preferences，把 `contextFilesInSystemPrompt` 设为 `mode === "system"` 的结果。保存新模式后，新建的 Session 与下一次资源重载按新模式执行；切到 `system` 模式之前已经注入的会话消息保留在历史记录中。

`scanInstructionFiles()` 调用 pi SDK 导出的 `loadProjectContextFiles({ cwd, agentDir })`，`cwd` 是 Workspace 路径，`agentDir` 是 `PI_ARK_AGENT_DIR`。文件顺序与 SDK 返回值一致：先取 agent 目录的上下文文件，再从最上层父目录到 Workspace 目录依次取上下文文件。同一目录内按 `AGENTS.override.md`、`AGENTS.md`、`AGENTS.MD`、`CLAUDE.md`、`CLAUDE.MD` 的顺序取第一个存在的文件。`message` 模式的消息内容与设置页面的文件摘要都来自这次扫描。

## 消息格式

消息的 `customType` 是 `pi-ark.project-instructions`，Session entry 的 `type` 是 `custom_message`，`display` 为 `false`。`details` 记录追加时间与触发原因：

```json
{ "appendedAt": 1760000000000, "reason": "start" }
```

`reason` 取值 `start`、`reload` 或 `compact`。消息内容是渲染后的纯文本，由标题、文件块与可选的用户追加段组成。

文件非空时，标题之后每个文件对应一个块，块之间空一行：

```text
Project instruction files are attached to this session below. They are the rule source for this session.

Order and precedence, from highest to lowest:
- A file closer to the working directory takes precedence over files in parent directories.
- In the same directory, AGENTS.override.md replaces AGENTS.md or CLAUDE.md.
- A request the user makes in this conversation takes precedence over these files when the two conflict.

Files marked empty="true" contain no rules. Read every file before acting.

<file path="/abs/path/AGENTS.md" characters="12383">
...verbatim content...
</file>
```

文件内容写入块内；内容末尾没有换行时补一个换行，使结束标签另起一行。`characters` 是文件内容的字符数。内容去掉首尾空白后为空的文件使用 `<file path="..." characters="0" empty="true"></file>`。没有任何文件时，标题替换为 `No project instruction files were found for this session (AGENTS.override.md, AGENTS.md, CLAUDE.md family).`，不再出现文件块。

`preferences.agent.projectInstructions.append` 去掉首尾空白后非空时，在最后追加一段，段前空一行：

```text
Additional instructions from the user's settings:
<append text>
```

这段只在 `message` 模式使用，写入这条消息的末尾。

## 设置

设置保存在 `PI_ARK_HOME/config.json` 的共享 preferences：

```json
{
  "preferences": {
    "agent": {
      "projectInstructions": { "mode": "system", "append": "" }
    }
  }
}
```

默认值为 `{ "mode": "system", "append": "" }`。读取时 `mode` 只接受 `system` 与 `message`；缺少 `mode` 时读取历史的布尔 `enabled` 字段，`true` 对应 `message`，`false` 对应 `system`；两者都不存在或取值无效时回落到 `system`。`append` 去掉首尾空白并截断到 20000 个字符。

保存时 `mode` 必须是 `system` 或 `message`，否则返回 400，错误文本为 `Project instructions mode must be system or message`；`append` 必须是字符串，去掉首尾空白后超过 20000 个字符返回 400。保存请求只接受 `mode` 与 `append` 两个字段，历史的 `enabled` 字段不再被接受。

## 注入规则

`message` 模式的追加时机：

| 场景 | 是否追加 | `reason` |
|---|---|---|
| 新建空 Session | 追加 | `start` |
| 资源重载（`/reload`、批量刷新空闲 Session、设置引起的重载） | 追加 | `reload` |
| 上下文压缩成功结束 | 追加 | `compact` |
| 从历史分支创建 fork | 不追加 | 无 |
| 打开已有 Session | 不追加 | 无 |

`system` 模式在以上每个场景都不追加消息，项目指令文件由 system prompt 提供。

Session 构建在 `createAgentSession` 之前追加消息，因此第一条用户消息之前的上下文已经包含项目指令文件。压缩结束的回调是同步事件处理函数，设置值在 Session 运行时构建时读取并保存在 Session 句柄上；追加动作直接写 SessionManager，不调用 `session.prompt`。

资源重载会在共享 SessionManager 的当前叶子上再追加一条消息，因此重载后的 Session 同时保留旧的项目指令消息与新生成的消息。压缩成功时同样追加一条新消息，使压缩摘要之后的上下文重新包含项目指令文件。

## 显示卡片

`buildSessionDisplayMessages()` 的投影保留 `custom_message` 且 `customType` 为 `pi-ark.project-instructions` 的条目，其他 `display` 为 `false` 的 custom 消息继续丢弃。保留下来的消息附带 `instructions: true` 与 `customType`，继续携带 `entryId` 与 `messageId`，Web 端据此渲染设置卡片。消息正文是渲染后的完整文本，回链、分页与历史分支视图沿用现有显示投影。`system` 模式新建的 Session 没有这种条目；切到 `system` 模式之前注入的条目留在历史记录中，仍按卡片渲染。

## HTTP API

| 方法与路径 | 作用 |
|---|---|
| `GET /api/settings/project-instructions` | 返回 `{ settings, files, preview }` |
| `PUT /api/settings/project-instructions` | Body 为 `{ mode, append }`，校验并保存后返回与 GET 相同结构 |

`settings` 是保存的 `{ mode, append }`。`files` 是第一个已注册 Workspace 的文件摘要数组，每项为 `{ path, characters, empty }`，在两种模式下都返回；没有 Workspace 时使用 `process.cwd()`。`preview` 是设置页面展示的、将要注入的完整文本，使用与 Session 消息相同的渲染函数，`mode` 为 `system` 时返回空字符串，因为该模式的投递内容由 system prompt 预览展示。

## 行为检查

`scripts/check-project-instructions.ts` 覆盖设置默认值、归一化（包含历史布尔 `enabled` 的映射）与校验，零文件、单文件、空文件与追加段的渲染结果，`system` 模式下新建 Session 没有项目指令消息且 system prompt 含有 `AGENTS.md` 内容，`message` 模式下新建 Session 的消息条目、`display` 标记与 system prompt 不含文件内容，fork 不重复追加，以及显示投影的 `instructions` 标记。`scripts/check-system-prompt.ts` 断言默认 `system` 模式的 system prompt 含有 Workspace 的 `AGENTS.md` 内容，并在切到 `message` 模式后不含该内容；`scripts/check-session-reload.ts` 断言 `message` 模式重载后新增一条项目指令消息，`system` 模式重载不新增条目且 system prompt 含有文件内容。
