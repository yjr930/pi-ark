# Pi-Ark Session 自动命名与自动分组设计

> 状态：设计。本文描述方案，当前实现尚未包含这些行为。

## 目标

Pi-Ark 为新建的普通 Session 提供两项自动能力：Agent 完成前几个 turn 后自动生成标题，以及把未分组的 Session 归入用户已有的分组。

- 自动命名在第 1、第 2、第 3 个 turn 结束时各调用一次大模型生成标题；用户手动改过标题的 Session 不再自动命名。
- 自动分组只处理没有任何分组的 Session，只使用当前 Workspace 已有的分组；模型判断没有合适的组时保持未分组。
- 两项能力在 Settings 中各有一个开关，命名使用的 prompt 由用户在 Settings 中编辑。
- 两项能力共用同一批检查点和同一个辅助模型。

## 术语

| 术语 | 含义 |
|---|---|
| turn | 一条 user message 送达 Agent，到 Agent 结束本轮回复的过程 |
| 检查点 | 一个 turn 结束后的自动命名与自动分组判断 |
| 检查点编号 | 当前分支中 user message 的条数，不包含 steering message |
| 辅助模型 | 自动命名和自动分组发起独立请求时使用的模型 |
| 名称来源 | Session 标题由自动命名写入还是由用户手动写入 |
| 未分组 Session | `groups` 字段为空的 Session |

## 现状与接入点

| 能力 | 现有实现 | 自动化的接入方式 |
|---|---|---|
| 标题 | `AgentSession.setSessionName` 追加 session info 并广播 `session_info_changed` | 检查点任务调用同一个方法写入标题 |
| 分组 | `sessions-meta.json` 的 `groups` 字段与 Workspace 的分组清单 | 检查点任务把一个已有分组标识写入 `groups` |
| turn 结束 | pi 的 `agent_settled` 事件 | `AgentService` 在该事件中登记检查点任务 |
| 模型请求 | `ModelRuntime.completeSimple` | 检查点任务发起一次普通文本请求 |
| 设置 | `config.json` 的 `preferences` | 新增 `sessionAutomation` 字段 |

## 检查点

检查点在 `agent_settled` 事件中登记，且仅当 `aborted` 为 false。事件处理只把任务放入队列，Session 的运行状态照常回到 Ready。

检查点编号取当前分支中 user message 的条数，包含刚刚结束的 turn 的 user message，steering message 不计入。`buildSessionDisplayMessages` 已经为 steering message 设置 `steering` 标记，统计时跳过这类消息。Session 重新打开后编号由会话文件重新计算，服务重启不改变编号。

编号大于 3 时不启动任务。每个 Session 的 Session metadata 记录已经处理过的编号：

| 字段 | 内容 |
|---|---|
| `autoNameTurns` | 已经处理过命名检查点的编号 |
| `autoGroupTurns` | 已经处理过分组检查点的编号 |

两个字段是去重并按升序保存的整数数组。编号在处理失败时同样写入，避免同一个 turn 内重复请求；下一个 turn 的检查点会再次尝试。每个 Session 最多发起 3 次命名请求与 3 次分组请求。

Rollback 截短分支后，删除两个字段中大于当前编号的项。用户回退到第 1 个 turn 之前并重新发送消息时，重新发送后的 turn 会再次触发对应检查点。

## 自动命名

### 参与条件

以下条件同时满足时启动命名请求：

1. Settings 中 Automatic session titles 开启。
2. Session 是普通 Session，没有 subagent origin。
3. Session 的名称来源不是用户。
4. 检查点编号在 1 到 3 之间。
5. 该编号不在 `autoNameTurns` 中。

### 名称来源

`SessionMetadata` 增加 `nameSource` 字段，取值 `auto` 或 `user`。

- 自动命名写入标题时写入 `nameSource: "auto"`。
- 功能上线前创建的 Session 没有该字段。Session 当前标题为空时按 `auto` 处理，已有标题时跳过自动命名。
- `PATCH /api/workspaces/:workspaceId/sessions/:sessionId` 带 `name` 字段时写入 `nameSource: "user"`。WebSocket 的 `rename-session` 命令走同一个方法，因此同样写入。
- Fork 出来的 Session 由系统在标题后追加 `(fork)`，写入 `nameSource: "user"`。
- Subagent Session 的标题来自委派任务标题，不参与自动命名。

### 标题的应用

模型返回的正文先做规范化：取第一行，去掉引号与 Markdown 标记，合并连续空白，去掉结尾标点，截断到 60 个字符。规范化后为空的结果按失败处理。

应用结果前重新读取 Settings 与 Session metadata。开关已经关闭，或 `nameSource` 已经变为 `user` 时丢弃结果。

应用时调用 `handle.session.setSessionName` 写入标题。当前打开的 Chat 收到 `session_info_changed`，标题与侧栏条目立即更新。第 2、第 3 个检查点的结果覆盖前一次自动生成的标题。生成的标题与当前标题一致时不写入，避免重复的 session info 记录。

### 手动命名命令

Composer 提供内置命令 `/autoname`。提交后 Web 调用 `POST /api/workspaces/:workspaceId/sessions/:sessionId/autoname`，Server 立即对当前 Session 发起一次命名请求。

- 命令不修改开关、名称来源与检查点记录。
- 名称来源是用户时同样执行，因为命令是用户的主动操作。
- Session 正在运行、正在压缩或正在提交附件时，Composer 提示等待本轮结束。
- 标题写入后通过 `session_info_changed` 更新页面；完成后状态行短暂显示 `Session title updated`，失败时显示原因。

## 自动分组

### 参与条件

以下条件同时满足时启动分组请求：

1. Settings 中 Automatic session grouping 开启。
2. Session 是普通 Session，没有 subagent origin。
3. Session 的 `groups` 为空。
4. Workspace 至少有一个分组。
5. 检查点编号在 1 到 3 之间，且不在 `autoGroupTurns` 中。

### 分组的选择

请求中给出 Workspace 的分组清单，每个分组附带该组最近 3 个 Session 的标题作为示例。示例标题取 Session 名称，名称为空时取首条 user message。

模型回答一个已有分组的名称，或者回答 `NONE`。回答先按分组名称做大小写不敏感的全等匹配；全等匹配失败时，再查找回答中唯一包含的分组名称。两者均无结果时保持未分组。

分组成功后写入 `groups: [groupId]` 并记录检查点编号。Session 从此不再是未分组状态，第 2、第 3 个检查点不会再次请求分组。

用户在 Manage groups 中把 Session 移出全部分组后，Session 重新成为未分组状态。第 3 个检查点之前，自动分组会再次判断；第 3 个检查点之后不再判断。

自动分组只写入分组归属，不改动 `pinned` 与 `archived`。

## 模型调用

### 辅助模型

`sessionAutomation` 增加 `utilityModel` 字段。空值表示使用该 Session 当前的模型；非空值是 `{ provider, id }`，保存时校验该模型位于已启用的模型清单内。

请求时如果辅助模型不在模型清单中（Provider 被删除或模型被移除），回退到该 Session 当前的模型。

### 请求参数

检查点任务调用 `ModelRuntime.completeSimple`，传入单个 user message，不携带会话的工具、system prompt 与上下文。

- `maxTokens` 为 128。
- 请求不设置 `reasoning`，因此不启用 thinking。
- 请求使用 `AbortSignal.timeout(20_000)` 设置超时。
- 请求失败、超时、返回正文为空都按失败处理，检查点编号仍然记入。

### 命名请求的输入

命名 prompt 来自 Settings 中的模板，模板中的 `{{conversation}}` 替换为对话摘要。

对话摘要包含当前分支前三条 user message 和最近一条 assistant 文本。user message 每条截断到 400 个字符，assistant 文本截断到 800 个字符，摘要总长上限 3000 个字符。user message 中 `Attached files:` 起的段落不发送。

默认模板：

```
Write a title for the conversation below.
Use the language the user writes in.
Describe the concrete task or subject, 2 to 6 words.
Return only the title on one line, with no quotes and no trailing punctuation.

Conversation:
{{conversation}}
```

### 分组请求的输入

分组 prompt 由 Pi-Ark 固定提供，不随设置变化。

```
Choose at most one existing group for the session below.
Answer with the exact name of one group from the list, or answer NONE when no group fits the session subject.
Return the name only, with no quotes and no explanation.

Groups:
{{groups}}

Session:
{{conversation}}
```

`{{groups}}` 的每一行是一个分组，格式为 `- 分组名称 (examples: 标题一; 标题二)`。`{{conversation}}` 使用与命名相同的摘要规则。

## 设置

### 存储

`config.json` 的 `preferences` 增加 `sessionAutomation`：

```json
{
  "preferences": {
    "sessionAutomation": {
      "autoName": { "enabled": true, "prompt": "Write a title for the conversation below. ..." },
      "autoGroup": { "enabled": false },
      "utilityModel": null
    }
  }
}
```

默认值是自动命名开启、自动分组关闭、辅助模型跟随 Session 当前模型，命名模板使用上文的默认模板。

### 接口

- `GET /api/settings/session-automation` 返回 `{ settings, defaultPrompt }`。
- `PUT /api/settings/session-automation` 校验并保存整个 `sessionAutomation` 对象，返回与 GET 相同的结构。
- `GET /api/settings/preferences` 返回的 `preferences` 同时包含 `sessionAutomation`，与其他偏好字段一致。
- 校验规则：两个 `enabled` 是布尔值；`prompt` 是 1 到 4000 个字符并包含 `{{conversation}}`；`utilityModel` 为空或已启用模型清单中的 `{ provider, id }`。

保存后的设置对下一个检查点生效，已经发出的请求使用启动时的设置。

### 页面

Settings 的 Agent behavior 类别新增 Session automation 区块，位于 System prompt 与 Agent defaults 之间。

- 辅助模型选择器：第一项是 Same as the Session，其余是已启用的模型。选项文字与 Model presets 的模型选择一致，显示模型名称、Provider 名称与模型标识。
- Automatic session titles 开关，说明文字为第 1、2、3 个 turn 结束后生成标题，用户手动改名后停止。
- Naming prompt 编辑区：多行文本框、占位符说明，以及 Save、Cancel 与 Reset to default 按钮。
- Automatic session grouping 开关，说明文字为只把未分组的 Session 分到一个已有分组，没有合适的组时保持未分组。

开关切换后立即保存，保存结果通过原有 notice 提示。命名 prompt 的 Save 在内容为空、缺少 `{{conversation}}` 或与已保存内容一致时不可操作。Reset to default 把文本框恢复为 `defaultPrompt`，仍需 Save 提交。保存失败时区块内显示错误信息。

## 失败、并发与生命周期

每个 Session 的检查点任务串行执行，同一个 Session 同时只有一个任务。任务异步运行，不阻塞 Agent 回到 Ready，也不改变 Session 的运行状态。

结果应用前重新读取 Settings、Session metadata 与 Session 是否存在。Session 已删除、开关已关闭或名称来源已变为用户时丢弃结果。

服务重启后不补做中断的检查点。已写入的 `autoNameTurns` 与 `autoGroupTurns` 保留。

自动命名与自动分组失败时不向对话插入消息，服务端日志记录一次错误信息。

## WebSocket

命名写入标题后由 pi 的 `session_info_changed` 覆盖，Chat 已有对应处理，会刷新侧栏。

分组写入后 `AgentService` 向该 Session 的客户端发送 `{ "type": "session-meta", "groups": ["group-id"] }`。Chat 收到该消息后调用 `onSessionChanged`，侧栏刷新分组归属。

## 服务端改动

| 文件 | 改动 |
|---|---|
| `apps/server/src/session-metadata.ts` | `SessionMetadata` 增加 `nameSource`、`autoNameTurns`、`autoGroupTurns`，同步 normalize 与 patch 类型 |
| `apps/server/src/config.ts` | `GlobalPreferences` 增加 `sessionAutomation`，增加 `normalizeSessionAutomationSettings` 与 `saveSessionAutomationSettings` |
| `apps/server/src/session-automation-settings.ts` | 新增模块：设置类型、默认命名模板、归一化与保存校验 |
| `apps/server/src/session-automation.ts` | 新增模块：对话摘要、标题与分组解析、模型请求、任务队列、结果应用 |
| `apps/server/src/agents.ts` | `agent_settled` 登记检查点；`updateSession` 写入名称来源；`create` 写入 `nameSource: "auto"`；`fork` 写入 `nameSource: "user"`；提供写入标题、写入分组与会话标题清单的入口 |
| `apps/server/src/index.ts` | 新增 `GET` 与 `PUT /api/settings/session-automation` |
| `apps/web/src/types.ts` | `GlobalSettings` 增加 `sessionAutomation` 与辅助模型类型 |
| `apps/web/src/api.ts` | 新增读取与保存 `sessionAutomation` 的请求方法，以及 `/autoname` 的请求方法 |
| `apps/web/src/slash-commands.ts` | 内置命令清单增加 `/autoname` 与命令参数解析 |
| `apps/web/src/components/SessionAutomationSettings.tsx` | 新增 Session automation 设置区块与提示词编辑 |
| `apps/web/src/components/Settings.tsx` | 将 Session automation 区块嵌入 Agent behavior 类别 |
| `apps/web/src/components/Chat.tsx` | 处理 `session-meta` 消息 |
| `scripts/check-session-automation.ts` | 新增行为检查，加入 `package.json` 的 `check:behavior` |

`session-automation.ts` 把模型请求作为依赖注入，默认实现调用 `ModelRuntime.completeSimple`。行为检查替换该依赖，不发起网络请求。

## 行为检查

`scripts/check-session-automation.ts` 覆盖以下行为：

1. 第 1 个 turn 结束后写入标题，`autoNameTurns` 记录编号 1。
2. 第 2、第 3 个 turn 各覆盖一次标题，第 4 个 turn 不再请求。
3. 用户在第 2 个 turn 前重命名后，第 2、第 3 个 turn 不再请求命名。
4. 命名请求返回空正文时按失败处理，第 2 个 turn 再次请求。
5. 自动分组关闭时，未分组 Session 不发起分组请求。
6. 分组回答匹配不到已有分组时保持未分组，并记录检查点编号。
7. 分组回答匹配到分组时写入 `groups`，第 2、第 3 个 turn 不再请求分组。
8. 检查点编号大于 3 时不发起任何请求。
9. 请求进行中关闭开关时丢弃返回结果。
10. Subagent Session 不参与自动命名与自动分组。
11. 命名模板缺少 `{{conversation}}` 时保存请求被拒绝。
12. 辅助模型不在模型清单中时回退到 Session 当前模型。
13. Rollback 后 `autoNameTurns` 中大于当前编号的项被删除。

## 文档同步

实现时同步更新以下文档：

- `docs/product-and-interaction.md`：Session 列表标题行为与 Settings 的 Session automation 区块。
- `docs/architecture.md`：Session metadata 字段、自动任务模块、`session-meta` 消息与新增接口。
- `docs/user-guide.md`：开关与命名 prompt 的操作步骤。
- `docs/index.md` 与 `AGENTS.md`：文档索引。
