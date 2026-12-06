# 项目指令文件的注入设计

状态：已实现。模块与数据流见[程序实现架构](architecture.md)，Agent 资源的来源见[Agent 资源联合设计](design-agent-resources.md)。

本文档描述 Pi-Ark 如何把工作区的 `AGENTS.override.md`、`AGENTS.md` 与 `CLAUDE.md` 文件送进 Session。这些文件在本文档中称为项目指令文件。

## 目标

- 项目指令文件以 user 角色消息进入对话，不进入 system prompt。
- 文件内容与文件顺序由 pi SDK 的发现逻辑决定，Pi-Ark 不另行实现目录遍历。
- 新建 Session、资源重载与上下文压缩之后，模型都能在当前上下文看到项目指令文件。
- 设置页面可以关闭注入、追加一段用户指令，并预览最终发送给模型的内容。

## 实现入口

| 入口 | 文件 | 职责 |
|---|---|---|
| 文件扫描与渲染 | `apps/server/src/project-instructions.ts` | 导出消息类型标识、扫描文件、渲染文本、组合扫描与渲染、读取设置 |
| 设置模型 | `apps/server/src/project-instructions-settings.ts` | 默认值、归一化、校验与 append 长度上限 |
| 设置存储 | `apps/server/src/config.ts` | 读写 `preferences.agent.projectInstructions` |
| 注入 | `apps/server/src/agents.ts` | 在 Session 构建、资源重载与压缩结束时追加消息 |
| 资源加载 | `apps/server/src/resource-loader.ts` | 以 `noContextFiles: true` 创建 `DefaultResourceLoader` |
| 显示投影 | `apps/server/src/session-display.ts` | 保留项目指令消息，并标记为设置卡片 |
| HTTP API | `apps/server/src/index.ts` | 读取与保存设置，返回文件摘要与渲染预览 |

## 投递路径

`DefaultResourceLoader` 以 `noContextFiles: true` 创建，pi SDK 不再把项目指令文件写入 system prompt 的 `<project_context>` 段。其他 system prompt 来源保持不变：`SYSTEM.md`、`APPEND_SYSTEM.md`、Pi-Ark 的资源位置说明与 `preferences.agent.systemPrompt.append`。

`scanInstructionFiles()` 调用 pi SDK 导出的 `loadProjectContextFiles({ cwd, agentDir })`，`cwd` 是 Workspace 路径，`agentDir` 是 `PI_ARK_AGENT_DIR`。文件顺序与 SDK 返回值一致：先取 agent 目录的上下文文件，再从最上层父目录到 Workspace 目录依次取上下文文件。同一目录内按 `AGENTS.override.md`、`AGENTS.md`、`AGENTS.MD`、`CLAUDE.md`、`CLAUDE.MD` 的顺序取第一个存在的文件。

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

## 设置

设置保存在 `PI_ARK_HOME/config.json` 的共享 preferences：

```json
{
  "preferences": {
    "agent": {
      "projectInstructions": { "enabled": true, "append": "" }
    }
  }
}
```

默认值为 `{ "enabled": true, "append": "" }`。读取时缺失或类型不正确的字段回落到默认值，`append` 去掉首尾空白并截断到 20000 个字符。保存时 `enabled` 必须是 boolean，`append` 必须是字符串，`append` 去掉首尾空白后超过 20000 个字符返回 400。

## 注入规则

| 场景 | 是否追加 | `reason` |
|---|---|---|
| 新建空 Session | 追加 | `start` |
| 资源重载（`/reload`、批量刷新空闲 Session、设置引起的重载） | 追加 | `reload` |
| 上下文压缩成功结束 | 追加 | `compact` |
| 从历史分支创建 fork | 不追加 | 无 |
| 打开已有 Session | 不追加 | 无 |
| `enabled` 为 `false` | 不追加 | 无 |

Session 构建在 `createAgentSession` 之前追加消息，因此第一条用户消息之前的上下文已经包含项目指令文件。压缩结束的回调是同步事件处理函数，设置值在 Session 运行时构建时读取并保存在 Session 句柄上；追加动作直接写 SessionManager，不调用 `session.prompt`。

资源重载会在共享 SessionManager 的当前叶子上再追加一条消息，因此重载后的 Session 同时保留旧的项目指令消息与新生成的消息。压缩成功时同样追加一条新消息，使压缩摘要之后的上下文重新包含项目指令文件。

## 显示卡片

`buildSessionDisplayMessages()` 的投影保留 `custom_message` 且 `customType` 为 `pi-ark.project-instructions` 的条目，其他 `display` 为 `false` 的 custom 消息继续丢弃。保留下来的消息附带 `instructions: true` 与 `customType`，继续携带 `entryId` 与 `messageId`，Web 端据此渲染设置卡片。消息正文是渲染后的完整文本，回链、分页与历史分支视图沿用现有显示投影。

## HTTP API

| 方法与路径 | 作用 |
|---|---|
| `GET /api/settings/project-instructions` | 返回 `{ settings, files, preview }` |
| `PUT /api/settings/project-instructions` | Body 为 `{ enabled, append }`，校验并保存后返回与 GET 相同结构 |

`settings` 是保存的 `{ enabled, append }`。`files` 是第一个已注册 Workspace 的文件摘要数组，每项为 `{ path, characters, empty }`；没有 Workspace 时使用 `process.cwd()`。`preview` 与 Session 收到的消息使用同一个渲染函数，`enabled` 为 `false` 时仍渲染，供设置页面展示将要注入的内容。

## 行为检查

`scripts/check-project-instructions.ts` 覆盖设置默认值、归一化与校验，零文件、单文件、空文件与追加段的渲染结果，新建 Session 的消息条目与 `display` 标记，fork 不重复追加，以及显示投影的 `instructions` 标记。`scripts/check-system-prompt.ts` 断言 system prompt 不含 Workspace 的 `AGENTS.md` 内容；`scripts/check-session-reload.ts` 断言资源重载后新增一条项目指令消息。
