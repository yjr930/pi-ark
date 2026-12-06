# 委派期间的 steering 与子会话消息

本文描述父 Session 通过 `subagent` 工具委派任务期间，Pi-Ark 处理 steering 消息与子会话追加消息的实现。

涉及的代码位置包括 `apps/server/src/steering-gate.ts`、`apps/server/src/subagents.ts`、`apps/server/src/agents.ts`、`apps/server/src/agent-tools/subagent.ts`、`apps/server/src/agent-tools/subagent-message.ts`，以及负责消息分段的 `apps/web/src/conversation.ts` 与 `apps/web/src/components/Chat.tsx`。

## 术语

| 术语 | 含义 |
|---|---|
| steering 消息 | Session 运行期间排入 steering 队列、在下一个回合边界送入模型的 user message |
| soft steering | 不中止子会话当前回合、只在下一个回合边界生效的追加消息 |
| 委派 | 父 Session 通过 `subagent` 工具发起的一组任务 |
| 分离派发 | `subagent` 工具在子任务结束之前返回 `status: "running"` 快照，子任务继续执行 |
| run 记录与 task 记录 | 一次委派对应一条 run 记录，记录保存在 `<workspace>/.pi-ark/subagent-runs/`（`apps/server/src/subagent-store.ts:22`），其中的 `tasks` 数组每个元素是一条 task 记录（`apps/server/src/subagent-types.ts:7-25`） |
| continuation | 由 `Promise.allSettled` 派生的后续处理，负责在任务全部结束时收尾并回送结果（`apps/server/src/subagents.ts:216-222`） |

## 背景

pi 的 agent loop 只在回合边界读取 steering 队列，读取点分别是循环开始（`node_modules/@earendil-works/pi-agent-core/dist/agent-loop.js:90`）、`prepareNextTurn` 之后（`agent-loop.js:112-117`）以及每个回合的 `turn_end` 之后（`agent-loop.js:191`）。

工具调用的等待过程没有读取点：`executeToolCallsSequential`（`agent-loop.js:400`）等待 `executePreparedToolCall`（定义位置 `agent-loop.js:568`），两层等待之间没有 steering 轮询。

`SubagentService.run` 把整个委派作为一次工具调用处理（`apps/server/src/subagents.ts:116-130`）。工具调用返回之前，父 Session 的 loop 停在这一轮工具调用里；如果这次等待一直持续到子任务结束，排队的 steering 消息要到那时才被模型读到。

用户在 Session 运行期间提交的 prompt 走 follow-up 队列：`AgentService.submitPrompt` 在会话处于流式状态时调用 `queueFollowUp`（`apps/server/src/agents.ts:618-619`），`queueFollowUp` 再调用 `session.followUp()`（`apps/server/src/agents.ts:639-645`）。agent loop 只在准备停止的位置读取 follow-up 消息（`node_modules/@earendil-works/pi-agent-core/dist/agent-loop.js:196-203`），所以 follow-up 不会结算委派的等待，这条 prompt 要等委派等待结束、loop 到达停止点之后才进入模型上下文。

SDK 本身提供向运行中的会话投递消息的入口：`AgentSession.steer()` 把文本写入 steering 队列、发出 `queue_update`，并返回 `queued` 或 `handled`（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js:1901`，`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.d.ts:176`）。

## 目标与非目标

### 目标

1. 父 Session 在子任务运行期间收到 steering 消息后继续行动，模型能在同一轮里看到这条消息并作出新的决定。
2. 父 Session 可以向运行中的子会话追加消息，这类消息作为 soft steering 在子会话的下一个回合边界生效。
3. 父 Session 可以中断子会话当前运行，并用新消息重发；重发使用同一个子 Session 和同一条委派任务记录。

### 非目标

1. 追加消息与重发都作用在已存在的子 Session 上，一次委派只在开始时创建所需的子 Session。
2. 全部改动位于 Pi-Ark 的 server 代码，依赖的 `@earendil-works/pi-agent-core` 与 `@earendil-works/pi-coding-agent` 保持原有版本。
3. 服务端只执行投递与状态记录，是否中断、重发什么内容、追加消息写成什么，由主 Agent 决定。

## 设计总览

实现分为三个部分：steering gate 让委派等待可以被 steering 消息结束，子会话消息通道把父 Session 的消息送进运行中的子会话，结果回送在委派结束之后把结果作为消息送回父 Session。

流程如下：用户提交 steering 时，gate 从 `queue_update` 观察到非空的 steering 队列并结束等待；`subagent` 工具返回一份仍在运行的状态快照，子任务继续执行；父 Session 的 loop 在本次回合的 `turn_end` 之后读到这条 steering，模型继续工作；子任务全部结束后，分离出的 continuation 把结果作为一条以 `[Delegation result]` 开头的 user message 投递回父 Session。

子会话消息通道由 `subagent_message` 工具提供：steer 模式把消息排进子会话的 steering 队列，interrupt 模式中止子会话当前运行，由任务执行器在同一任务记录上重新 prompt。

## 详细设计

### steering gate

模块 `apps/server/src/steering-gate.ts` 对外提供 `{ queued(): boolean; wait(): Promise<void>; close(): void }`（`apps/server/src/steering-gate.ts:6`）。

`queued()` 读取 `session.getSteeringMessages().length > 0`（`apps/server/src/steering-gate.ts:15`）；`getSteeringMessages()` 返回内部数组（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js:2099`），该数组在投递时被就地修改（`agent-session.js:807-810`），所以 gate 每次只读长度，不保留数组引用。

`wait()` 返回的 Promise 在观察到非空 steering 队列时 resolve（`apps/server/src/steering-gate.ts:28-31`）；`close()` 取消 `session.subscribe`（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.d.ts:413`）返回的取消函数、清理定时器，并结算尚未返回的 `wait()` 调用（`apps/server/src/steering-gate.ts:32-38`）。

事件来源是 `queue_update`，其负载包含 `steering` 与 `followUp` 两个文本数组（`agent-session.d.ts:59-62`）。

`queued()` 只读 steering 数组，因此 `queue_update` 中 `followUp` 部分的到达不会结算 `wait()`。

gate 忽略队列重建产生的瞬时事件：`runQueueRebuild` 先把 `handle.rebuildingQueue` 置为 true（`apps/server/src/agents.ts:1338`），调用 `session.clearQueue()`（`apps/server/src/agents.ts:1344`），再逐条 `session.steer`（`apps/server/src/agents.ts:1345`），最后在 `finally` 中把标志复位（`apps/server/src/agents.ts:1357`）。重建期间 `clearQueue` 发出一次空队列事件，随后的 `steer` 逐步补回队列，这些事件不代表用户新提交了消息；`isSuppressed()` 返回 true 时 gate 跳过判断（`apps/server/src/steering-gate.ts:18`），该回调接到 `() => handle.rebuildingQueue`（接线位置 `apps/server/src/agents.ts:1008`，字段定义 `apps/server/src/agents.ts:76`，事件入口的同类判断 `apps/server/src/agents.ts:1160`）。

重建结束时的最后一次 `queue_update` 发生在标志复位之前，之后没有新事件通知 gate，因此订阅之外还有一个 250 ms 的重复检查（`apps/server/src/steering-gate.ts:4`，`apps/server/src/steering-gate.ts:24`）。这个定时器调用 `unref()`，并在 `close()` 中清理（`apps/server/src/steering-gate.ts:25`，`apps/server/src/steering-gate.ts:35`）；落在抑制窗口内的到达由下一次检查发现。

gate 接在 `AgentService.subagentTool` 的 dispatch 闭包内（`apps/server/src/agents.ts:1002-1019`）。该闭包持有 `handle` 与 `handle.session`，并在同一个闭包的 `finally` 中调用 `close()`（`apps/server/src/agents.ts:1018`）；`SubagentService.run` 通过 `options.steering` 接收 `() => gate.wait()`（`apps/server/src/agents.ts:1012`，`apps/server/src/subagents.ts:28-33`）。

### 委派等待可分离

`operations` 建立之后同时得到 continuation（`apps/server/src/subagents.ts:210-222`），`Promise.race` 在 continuation 与 `gate.wait()` 之间竞争（`apps/server/src/subagents.ts:227`）。

steering 先到时，`execute` 返回当前 run 的状态快照，`status` 为 `running`（`apps/server/src/subagents.ts:228-235`）；子任务继续执行，`executeTask` 的工作不受影响。快照用 `structuredClone(run)` 生成（`apps/server/src/subagents.ts:229`），与 `publish` 的做法一致（`apps/server/src/subagents.ts:192`）。

continuation 先结束时返回完整结果，`status` 为 `settled`（`apps/server/src/subagents.ts:237`）。

清理动作在 continuation 内部完成：`signal.removeEventListener` 与 `releaseControls` 在 `Promise.allSettled` 结算之后执行（`apps/server/src/subagents.ts:216-221`）。`execute` 的 `finally` 只在 continuation 未曾建立时执行同一套清理（`apps/server/src/subagents.ts:198`，`apps/server/src/subagents.ts:238-243`），因此两种情况各清理一次。

`calls` 的条目为 `{ early, continuation }`（类型定义 `apps/server/src/subagents.ts:35`，写入位置 `apps/server/src/subagents.ts:127`）。`run` 返回 `early`，同一 `toolCallId` 的重复调用返回同一个 `early`（`apps/server/src/subagents.ts:119-121`）；`dispose` 等待全部 `early` 与 continuation（`apps/server/src/subagents.ts:415-419`）。

分离之后 `publish` 继续保存记录、广播 `subagent-state`，并停止调用 `onUpdate`（`apps/server/src/subagents.ts:189-197`）。工具调用返回之后，子任务的进度不再写入该工具调用的结果。

`controls` 与 abort 监听保留到任务结束（`apps/server/src/subagents.ts:210-215`）。`controls` 承担三项职责：`stop` 靠它中止子任务并等待 `control.done`（`apps/server/src/subagents.ts:397-405`）；`managesSession` 靠它让资源刷新路径看到受管子会话（`apps/server/src/subagents.ts:98-100`，`apps/server/src/agents.ts:920`）；每个任务自己的 `finally` 靠它移除条目并 resolve `done`（`apps/server/src/subagents.ts:210-214`）。

### `subagent` 工具的结果字段

工具结果包含 `status: "settled" | "running"` 字段，由 `subagentResult()` 的第二个参数生成（`apps/server/src/subagents.ts:422-424`，`apps/server/src/agent-tools/subagent.ts:45`）。

分离返回时 `isError` 为 false；完整返回时 `isError` 按任务状态推导，任一任务未完成即为 true（`apps/server/src/agent-tools/subagent.ts:46`）。

dispatch 的返回类型为 `{ run: SubagentRun; status: "settled" | "running" }`（`apps/server/src/agent-tools/subagent.ts:14`，类型定义 `apps/server/src/subagents.ts:27`）。

工具描述与 `promptGuidelines` 包含三条说明：收到 steering 消息时先返回运行中状态，完整结果稍后以 `[Delegation result]` 消息送回；对运行中的子会话继续用 `subagent_message` 发送指令，不再调用 `subagent`；收到 `[Delegation result]` 之后按其中的 `sessionId` 与 `resultLink` 读取并处理结果（描述文本 `apps/server/src/agent-tools/subagent.ts:19`，指引 `apps/server/src/agent-tools/subagent.ts:27-29`）。

分离返回的结果示例：

```json
{
  "runId": "8b1f…",
  "status": "running",
  "tasks": [
    { "sessionId": "a24c…", "title": "读取服务端调度", "state": "running", "sessionLink": "pi-ark://workspace/demo/session/a24c…" }
  ]
}
```

### 子会话消息工具

工具 `subagent_message` 的实现放在 `apps/server/src/agent-tools/subagent-message.ts`，在 `buildSessionRuntime` 的自定义工具列表中注册（`apps/server/src/agents.ts:1110`）。父 Session 的活动工具列表包含 `subagent_message`（`apps/server/src/agents.ts:1106`），系统提示预览的工具列表同样包含它（`apps/server/src/agents.ts:1050`）。子 Session 的活动工具列表排除 `subagent_message`（`apps/server/src/agents.ts:1106`），委派配置也把它从子会话工具中过滤掉（`apps/server/src/agents.ts:1006`）。

参数定义：

| 参数 | 类型 | 说明 |
|---|---|---|
| `message` | string，必填，1–16000 字符 | 要送达子会话的文本（`apps/server/src/agent-tools/subagent-message.ts:22`） |
| `sessionIds` | string 数组，必填，1–8 项，去重 | 本次父 Session 名下正在运行的子会话（`apps/server/src/agent-tools/subagent-message.ts:23`） |
| `mode` | `"steer"` 或 `"interrupt"`，默认 `"steer"` | 追加消息的方式（`apps/server/src/agent-tools/subagent-message.ts:24`） |

目标的归属与状态由 `SubagentStore.findTask` 校验（`apps/server/src/subagent-store.ts:74-81`）：目标不存在或 `run.parentSessionId` 与当前父 Session 不同时返回 `rejected`，`reason` 为 `unknown`（`apps/server/src/subagents.ts:263-264`）。

服务端随后检查 control 与 `task.state`：`task.state` 为 `queued` 时返回 `rejected`，`reason` 为 `queued`（`apps/server/src/subagents.ts:265`）；`task.state` 不是 `running` 或 control 还没有会话对象时返回 `rejected`，`reason` 为 `finished`（`apps/server/src/subagents.ts:266-267`）。服务关闭期间，全部目标返回 `rejected`，`reason` 为 `unavailable`（`apps/server/src/subagents.ts:260`）。

steer 模式的实现是 `await control.session.steer(message)`（`apps/server/src/subagents.ts:275-277`）。文本进入子会话的 steering 队列，在子会话的下一个回合边界被读取（`agent-loop.js:90`，`agent-loop.js:112-117`，`agent-loop.js:191`）；返回值为 `queued` 时该目标记为 `queued`，输入处理消费了这段文本时该目标记为 `rejected`，`reason` 为 `handled`（`apps/server/src/subagents.ts:277`）。投递抛出异常时，`reason` 为异常文本（`apps/server/src/subagents.ts:278-280`）。

steer 模式不要求子会话处于流式输出状态：`steer()` 在会话尚未开始流式输出时同样把文本排入队列（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js:1918-1929`），任务刚进入 running、prompt 尚未开始的短窗口也能收到追加消息。

文本入队时子会话 runtime 产生自己的 `queue_update`，子会话的 handle 沿用既有逻辑登记投递并在 `message_end` 之后写入 `pi-ark.steering` custom entry（`apps/server/src/agents.ts:1159-1164`，`apps/server/src/agents.ts:1285-1296`，`apps/server/src/agents.ts:1187`，`apps/server/src/agents.ts:1299-1316`）。子会话页面因此把这条追加消息显示为当前 run 内的 Steering 消息：`buildSessionDisplayMessages` 依据该 entry 设置 `steering: true`（`apps/server/src/session-display.ts`），`buildConversationSegments` 的 `isSteeringUser` 不把它当作 turn 边界（`apps/web/src/conversation.ts`），Chat 的 User 块按该标志显示 `Steering` 标签（`apps/web/src/components/Chat.tsx`）。

返回结果是每个目标一条处置记录：

```json
{
  "results": [
    { "sessionId": "a24c…", "status": "queued" },
    { "sessionId": "b73d…", "status": "rejected", "reason": "queued" }
  ]
}
```

`status` 取值为 `queued`（已排进 steering 队列）、`interrupted`（已中止当前运行并安排重发）与 `rejected`（未投递，`reason` 说明原因）；全部目标都被拒绝时工具结果 `isError` 为 true（`apps/server/src/agent-tools/subagent-message.ts:30`）。

工具使用 `executionMode: "sequential"`，与 `subagent` 保持一致（`apps/server/src/agent-tools/subagent-message.ts:26`，`apps/server/src/agent-tools/subagent.ts:41`）。

### 中断与重发

`TaskControl` 带可选字段 `pending?: { text: string }`（`apps/server/src/subagents.ts:41`）。

interrupt 模式的处理顺序：写入 `control.pending`，然后 `await control.session.abort()`（`apps/server/src/subagents.ts:268-272`）；`abort()` 内部调用 `agent.abort()` 并等待 `waitForIdle()`（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js:2112-2122`）。

这条路径不触碰 `control.controller`：`executeTask` 在该 signal 上注册了中止会话的监听（`apps/server/src/subagents.ts:289`，`apps/server/src/subagents.ts:319`），任务结束路径把 signal 中止视为 `cancelled`（`apps/server/src/subagents.ts:365`，`apps/server/src/subagents.ts:381`），`finally` 还会再中止一次非空闲会话（`apps/server/src/subagents.ts:386`）。中止 control 会让整条任务判为取消并进入清理，中断重发只停止子会话当前这一轮。

`executeTask` 的 prompt 段是一个循环（`apps/server/src/subagents.ts:343-379`）。每轮开始前记录 `previousEntries` 与 `beforeUsage`（`apps/server/src/subagents.ts:344-346`），`session.prompt` 返回后检查 `control.pending`：存在时清空该字段、把任务状态设回 `running`、调用 `publish()` 保存与广播，然后用新文本重新 prompt（`apps/server/src/subagents.ts:371-378`）。

每轮的用量按差值累加到同一个 `totals` 对象（`apps/server/src/subagents.ts:342`，`apps/server/src/subagents.ts:349-354`）。结果摘录、`resultEntryId` 与 `resultLink` 按该轮最后一条 assistant message 计算，只保留最后一轮的值（`apps/server/src/subagents.ts:355-364`）。

被中止的一轮在子会话 transcript 中留下一条 `stopReason` 为 `aborted` 的 assistant message（`node_modules/@earendil-works/pi-agent-core/dist/agent.js:368-383`），重发的 user message 追加在其后。

重发文本由 `[Delegated task update]`、父消息正文、原始 `[Original task]` 与 `[Expected result]` 组成（`apps/server/src/subagents.ts:378`），并保留同一份参考数据说明（`apps/server/src/subagents.ts:340`）。

任务状态保持 `running`，结果写回同一条 run 记录与同一个 task，子会话上下文保留，`sessionId` 与 `sessionLink` 不变（记录结构 `apps/server/src/subagent-types.ts:7-25`）。

结果处置规则：`abort()` 完成之后 control 仍属于当前任务时，该目标记为 `interrupted`；control 已移除或任务已结束时记为 `rejected`，`reason` 为 `finished`（`apps/server/src/subagents.ts:271-272`）。

### 结果回送

`AgentService.deliverDelegationResult(handle, run, toolCallId)` 负责投递（`apps/server/src/agents.ts:1023-1042`）。

投递文本以 `[Delegation result]` 开头，正文是 `subagentResult(run, "settled")` 的 JSON，末尾一句说明可以用 `read_pi_ark_link` 按 `resultLink` 读取完整结果（`apps/server/src/agents.ts:1026`）。

流式投递使用 `handle.session.prompt(text, { streamingBehavior: "steer" })`（`apps/server/src/agents.ts:1031`），与后台问题答案的用法一致（`apps/server/src/agents.ts:686`）；父 Session 空闲时使用普通 prompt，由 SDK 在 `prompt` 内开始新一轮推理（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js:1718`）。

父 Session 处于空闲时，投递前在 `handle.steeringDeliveries` 中登记文本（字段定义 `apps/server/src/agents.ts:95`，登记位置 `apps/server/src/agents.ts:1030`），随后的 user `message_end` 由 `markDeliveredSteering` 写入 `pi-ark.steering`（`apps/server/src/agents.ts:1187`，`apps/server/src/agents.ts:1299-1316`）。`buildSessionDisplayMessages` 据此加上 `steering: true`（`apps/server/src/session-display.ts`），`buildConversationSegments` 因此不把它当作 turn 边界（`apps/web/src/conversation.ts`）。

流式投递时 pi 自己也会产生一次 `queue_update`，`recordSteeringDeliveries` 会补上同样的登记（`apps/server/src/agents.ts:1159-1164`，`apps/server/src/agents.ts:1285-1296`）。主动登记覆盖空闲投递这条路径，两种情况下这条结果消息与随后的一轮回复都显示在原委派所在的 run 内（`apps/web/src/conversation.ts` 的 `isSteeringUser` 与折叠范围）。

两条路径可能为同一文本留下两条登记，`markDeliveredSteering` 在匹配成功之后清理同文本的重复登记（`apps/server/src/agents.ts:1304-1306`）。

投递前的运行环境检查：`handle.closing`、`handle.resourceReload` 或 `run.parentDeleted` 存在时跳过（`apps/server/src/agents.ts:1024`）；按 key 从 `this.handles` 重新取 handle，取到的对象与持有对象不同时跳过（`apps/server/src/agents.ts:1025`）；用 `withRuntimeOperation` 增加 `activeOperations`（`apps/server/src/agents.ts:1028`，`apps/server/src/agents.ts:909-914`）；分离时记下 `handle.runtimeId`，投递前比较该值（`apps/server/src/agents.ts:1009`，`apps/server/src/agents.ts:1014`）。

失败处理：捕获 prompt 错误后等待 `session.waitForIdle()`，重试一次；仍然失败时广播 `{ type: "notice", message }`（`apps/server/src/agents.ts:1032-1040`）。结果继续保存在 run 记录中，用户可以在委派卡片上查看。

投递只发生一次，由以下机制保证：

1. 单次 continuation：`Promise.allSettled` 只结算一次，只有由它派生的 continuation 会调用回送，并且只在竞争结果为 steering 时登记回送（`apps/server/src/subagents.ts:216-234`）。
2. armed 标记：键为 `${workspace.path}:${parentSessionId}:${toolCallId}`（`apps/server/src/subagents.ts:102`）；分离时置为 armed（`apps/server/src/subagents.ts:246-248`），`deliverDetached` 在调用回送之前检查并删除该条目（`apps/server/src/subagents.ts:250-255`）。
3. runtimeId 校验：分离时记录 `handle.runtimeId`，投递时不一致就跳过，覆盖 `replaceSessionRuntime` 更换 runtime 的情况（`apps/server/src/agents.ts:1009`，`apps/server/src/agents.ts:1014`，`apps/server/src/agents.ts:945-966`）。
4. 重启：armed 标记与 continuation 都只存在于进程内（`apps/server/src/subagents.ts:89`），`SubagentStore.loadWorkspace` 在加载时把活动任务改写为 `interrupted`（`apps/server/src/subagent-store.ts:32-39`）。

停止与删除走另一条路径：`cancelDetached` 删除该父 Session 的 armed 标记（`apps/server/src/subagents.ts:111-114`），调用入口为 `abort`、`delete`、`closeWorkspace` 与 `dispose`（`apps/server/src/agents.ts:872`，`apps/server/src/agents.ts:536`，`apps/server/src/agents.ts:1449`，`apps/server/src/agents.ts:1478`）。

### 生命周期保护

`canReloadResources` 包含待投递判断：父 Session 空闲、队列为空时，还有 detached 结果未回送就不允许刷新（`apps/server/src/agents.ts:916-921`）。刷新会替换 runtime 并清空 `steeringDeliveries`（`apps/server/src/agents.ts:945-966`，其中 `apps/server/src/agents.ts:952` 清空投递记录），投递随后被 runtimeId 校验跳过。

`rollback` 与 `restoreRollback` 使用同一个判断：存在待投递结果时返回 409（`apps/server/src/agents.ts:437`，`apps/server/src/agents.ts:466`）。回滚调用 `navigateTree` 把最新一轮 user 与 assistant 消息移出分支并写入 `pi-ark.rollback` 标记，稍后的投递会落在不含 `subagent` 调用的分支上。

`delete` 先把该 Session 的 armed 标记删除，再停止子任务（`apps/server/src/agents.ts:531-538`）；删除完成时把父 Session 或子 Session 标记为已删除（`apps/server/src/agents.ts:565`）。

`abort` 先把该 Session 的 armed 标记删除，再停止子任务并中止会话（`apps/server/src/agents.ts:870-885`）。用户按下 Stop 之后，结果不再作为新一轮输入出现。

`dispose` 先对全部 handle 调用 `cancelDetached`，再等待子任务收尾（`apps/server/src/agents.ts:1477-1490`，`apps/server/src/subagents.ts:415-419`）。

`closeWorkspace` 在关闭每个 handle 时调用 `cancelDetached`（`apps/server/src/agents.ts:1442-1458`）。

`replaceSessionRuntime` 之后，旧 runtime 的投递因 runtimeId 不一致被跳过（`apps/server/src/agents.ts:945-966`，`apps/server/src/agents.ts:1009`，`apps/server/src/agents.ts:1014`）。

### 界面行为

卡片状态由 `subagent-state` 驱动：服务端在每次 publish 时向父 Session 与相关子 Session 广播该消息（`apps/server/src/agents.ts:217-221`），Web 在收到该消息时把它合并进 snapshot（`apps/web/src/components/Chat.tsx`）。

卡片优先使用活动 run 的任务列表（`subagentCallTasks`），状态文字优先使用任务状态（`subagentStateLabel`，`apps/web/src/subagent-view.ts`）。分离返回之后，工具结果已经存在，卡片继续按任务状态显示 `running`；子任务结束时状态随记录更新。

界面上可观察的行为：父 Session 的 run 在子任务仍在运行时继续产出；委派结果作为一条带 `Steering` 标签的 user message 出现在原委派所在的 run 内（`apps/web/src/conversation.ts` 的分段与 `apps/web/src/components/Chat.tsx` 的 User 块）。

Queue 的显示规则与普通 steering 一致：Steering 行在父 Session 的 loop 读取该消息之后从队列移除（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js:807-810`，`apps/server/src/agents.ts:1159-1164`）。

`steeringMode` 默认为 `one-at-a-time`（`node_modules/@earendil-works/pi-coding-agent/dist/core/settings-defaults.js:6`），每次回合边界只投递一条 steering 消息（`node_modules/@earendil-works/pi-agent-core/dist/agent.js:72-82`，`node_modules/@earendil-works/pi-agent-core/dist/agent.js:340`），其余的等下一次边界生效。

## 被否决的备选方案

queued 状态的目标直接拒绝，不把消息并入任务指令。新建子会话的 `AgentSession` 在 `executeTask` 内部才创建（`apps/server/src/subagents.ts:311-317`），queued 任务没有可投递的会话对象；把文本并入 `task.task` 会改写已记录的委派指令，并与 `executeTask` 构造 prompt 的时机竞争（`apps/server/src/subagents.ts:340-347`）。当前实现对 queued 目标返回 `rejected` 与 `reason: "queued"`（`apps/server/src/subagents.ts:265`），工具说明提示等任务进入 running 之后再发送（`apps/server/src/agent-tools/subagent-message.ts:18`）。

分离点保留 `controls` 与 abort 监听，不在工具返回时释放。`stop` 依靠 control 找到仍在运行的子任务（`apps/server/src/subagents.ts:397-405`），`managesSession` 依靠 control 让资源刷新路径看到受管子会话（`apps/server/src/subagents.ts:98-100`，`apps/server/src/agents.ts:920`），`control.done` 依靠任务自身的 `finally` 结算（`apps/server/src/subagents.ts:210-214`）。在分离点释放 control 会让 Stop 找不到这些任务，子会话的资源刷新会替换掉 `executeTask` 正在使用的 `AgentSession`，`control.done` 也会提前 resolve。第二次委派的拒绝条件同时检查 `controls` 与 `task.state`（`apps/server/src/subagents.ts:147`），保留 control 同时守住这一处。

去重标记只保存在进程内的 `detached` 表，记录文件里不写投递标记。`pi-ark.steering` custom entry 已经承担了界面分段的职责（`apps/server/src/session-display.ts`），记录文件的 `version: 1` 格式保持兼容（`apps/server/src/subagent-types.ts:26-27`，加载校验 `apps/server/src/subagent-store.ts:29`）。

## 接口与数据变化

`subagent` 的参数不变，结果 JSON 增加 `status` 字段，取值 `settled` 或 `running`；`details` 仍是完整的 `SubagentRun`（`apps/server/src/agent-tools/subagent.ts:46`）。

`subagent_message` 的参数与结果结构见「子会话消息工具」一节。

本次没有新增 WebSocket 消息：卡片状态沿用 `subagent-state`（`apps/server/src/agents.ts:217-221`），结果投递走 `prompt`，产生既有的 `message_start`、`message_end`、`queue-state` 与 snapshot 流程。

`SubagentRun` 不新增字段，记录格式保持 `version: 1`（`apps/server/src/subagent-types.ts:26-27`，加载校验 `apps/server/src/subagent-store.ts:29`）。armed 标记只存在于进程内（`apps/server/src/subagents.ts:89`），进程重启之后不再投递上一次运行的结果。

## 风险与对策

| 风险 | 依据 | 对策 |
|---|---|---|
| 在分离点提前清理 control 与 abort 监听，导致 Stop 无法中止子任务、受管子会话的运行时被资源刷新替换 | `apps/server/src/subagents.ts:153-166`，`apps/server/src/subagents.ts:186-188`，`apps/server/src/subagents.ts:210-215`，`apps/server/src/subagents.ts:397-405`，`apps/server/src/agents.ts:920` | 清理动作放进 continuation，`controls` 保留到任务结束 |
| 回送到已被替换或已删除的 Session | `apps/server/src/agents.ts:945-966`，`apps/server/src/agents.ts:1024-1025`，`apps/server/src/agents.ts:531-538` | 按 key 从 `handles` 重新解析、比较 `runtimeId`、检查 `closing` 与 `parentDeleted`，不使用 `getOrOpen` |
| 父 Session 空闲后仍允许资源刷新，回送被跳过 | `apps/server/src/agents.ts:916-921`，`apps/server/src/subagents.ts:105-108` | 在 `canReloadResources` 增加 `hasDetached` 判断 |
| 子任务运行期间允许回滚或恢复，分支丢掉 `subagent` 调用 | `apps/server/src/agents.ts:437`，`apps/server/src/agents.ts:466` | 两个入口都检查 `hasDetached` 并返回 409 |
| 分离结果被标为错误，模型重复委派并遇到活动委派的拒绝 | `apps/server/src/agent-tools/subagent.ts:46`，`apps/server/src/subagents.ts:147` | 分离结果的 `isError` 为 false，`status` 明确写为 `running`，工具描述与指引说明改用 `subagent_message` |
| 结果消息被当作新的 turn 显示 | `apps/server/src/agents.ts:1030`，`apps/server/src/agents.ts:1285-1296`，`apps/server/src/agents.ts:1299-1316`，`apps/server/src/session-display.ts`，`apps/web/src/conversation.ts` | 投递前登记 `steeringDeliveries`，投递后由 `markDeliveredSteering` 写 custom entry |
| 关闭服务时未等待仍在运行的子任务 | `apps/server/src/subagents.ts:415-419`，`apps/server/src/agents.ts:1477-1490` | `calls` 保留 continuation，`dispose` 等待全部 `early` 与 continuation；关闭期间 `message` 返回 `unavailable`（`apps/server/src/subagents.ts:260`） |
| 父 Session 的 Stop 需要覆盖已经分离的子任务 | `apps/server/src/agents.ts:870-873`，`apps/server/src/subagents.ts:186-188`，`apps/server/src/subagents.ts:397-405` | Stop 走 `AgentService.abort` 到 `subagents.stop`，中止每个 control 自己的 `AbortController` 并等待 `control.done`；工具信号同时桥接到同一批 control |
| 重启后待投递结果丢失 | `apps/server/src/subagent-store.ts:32-39`，`apps/server/src/subagents.ts:89` | 任务被改写为 `interrupted` 并带说明文本，模型在后续任务中看到中断状态；armed 标记随进程消失，结果不再投递 |
| 中断响应的延迟取决于子会话当前工具的退出速度 | `node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js:2112-2122` | `subagent_message` 在 `abort()` 完成之后给出 `interrupted`，重发在同一任务记录上进行；退出时间由当前工具的实现与正在执行的命令决定 |
