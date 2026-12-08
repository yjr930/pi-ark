# 进程重启后的运行恢复

> 状态：计划中。本文描述 Pi-Ark 在进程重启之后继续进行中的 Agent 回合的设计。标注「当前实现」的内容来自现有代码，其余内容为计划。
> 代码位置引用以 commit `10cfa72` 为准，并行改动涉及的引用使用当前工作区（`scripts/platform.mjs:151`、`scripts/platform.mjs:163`、`scripts/install-release.mjs:70-74` 与 `apps/server/src/agents.ts:208`）。工作区中 `apps/server/src/agents.ts`、`scripts/platform.mjs` 与 `scripts/install-release.mjs` 正在并行修改，实现阶段开始时需要按当时的代码复核行号。

本文新增 `apps/server/src/run-journal.ts` 与 `apps/server/src/run-recovery.ts`，并修改 `apps/server/src/agents.ts`、`apps/server/src/index.ts`、`scripts/platform.mjs` 与 `apps/web/src/components/Chat.tsx` 等现有文件，另加一个新行为检查 `scripts/check-run-recovery.ts`。

## 背景与问题

当前实现中，服务由 systemd 单元托管。单元模板由 `systemdServiceUnit()` 生成（`scripts/platform.mjs:150`），`[Service]` 段在一行字符串内设置 `Restart=always` 与 `RestartSec=5`（`scripts/platform.mjs:153`）。内核 OOM 终止服务进程之后，单元进入 `oom-kill` 失败状态，`Restart=always` 继续生效。本机 `journalctl -u pi-ark.service` 记录显示 2026-12-08 14:42:27 出现 `Failed with result 'oom-kill'`，14:42:32 出现 `Scheduled restart job`，14:42:33 服务重新启动。启动器在服务子进程退出之后等待 1 秒重新拉起子进程（`scripts/pi-ark.mjs:377` 启动子进程，`scripts/pi-ark.mjs:411` 退出之后执行 `delay(1000)`）。

服务重启这件事在当前实现中已经工作。缺少的能力是回合的继续。

用户观察到的现象是回合停在半途。当前实现把一次 Agent 回合表示为进程内的 promise 链：`AgentService.prompt` 取得 handle 之后进入 `submitPrompt`（`apps/server/src/agents.ts:598`，`apps/server/src/agents.ts:605`），`submitPrompt` 等待 `session.prompt` 返回（`apps/server/src/agents.ts:617`，`apps/server/src/agents.ts:621`），`session.prompt` 进入 `_startRun`（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js:1509`），`_startRun` 依次等待 `agent.prompt` 与后续的 `agent.continue()`（`agent-session.js:1534-1549`）。进程结束时这条 promise 链消失，进程内没有留下等待者。启动阶段不打开 Session，handle 只在请求到达时按需创建（`apps/server/src/agents.ts:984-1001`）。用户重新打开页面时看到一个空闲的 Session，最后一条消息停在 user message、未完成的工具调用或工具结果上。

本机在 2026-12-08 19:12 CST 出现过一个观察样本：一个委派子任务中断，`SubagentStore` 在加载时把活动任务改写为 `interrupted`，错误文本来自 `apps/server/src/subagent-store.ts:32-38`。服务没有继续该回合，父会话停住，直到用户输入「继续」。这次中断的具体原因没有确认。

根本约束是运行状态只保存在进程内。队列保存在 `handle.queue`（`apps/server/src/agents.ts:75`），待答问题保存在 `handle.pendingQuestions`（`apps/server/src/agents.ts:71`），待审批项保存在 `handle.pendingApprovals`（`apps/server/src/agents.ts:72`），运行状态保存在 `handle.runtimeState`（`apps/server/src/agents.ts:84`），子任务派发保存在 `SubagentService` 的派发表（`calls`、`controls` 与 `detached`，`apps/server/src/subagents.ts:87-89`）。进程结束之后这些对象全部消失。

进程结束之后保留下来的数据包括 Session JSONL（`<workspace>/.pi-ark/sessions/*.jsonl`）、Session metadata（`<workspace>/.pi-ark/sessions-meta.json`，原子写入见 `apps/server/src/session-metadata.ts:46-56`）、子任务记录（`<workspace>/.pi-ark/subagent-runs/*.json`，加载逻辑见 `apps/server/src/subagent-store.ts:21-40`）与 Session 附件（`<workspace>/.pi-ark/attachments/<session>/`）。恢复设计的输入来自这些数据，加上恢复机制自己写入的运行日志。

JSONL 的尾部形状决定恢复动作。当前实现的持久化顺序是：user message 在请求开始之前写入文件（`node_modules/@earendil-works/pi-agent-core/dist/agent-loop.js:59`），assistant message 在流结束之后写入（`agent-loop.js:325`），每个工具结果在工具结束之后写入（`agent-loop.js:671-674`），并行批次的结果在整批结束之后依次写入（`agent-loop.js:450-455`），落盘动作由 `message_end` 处理（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js:831-845`）。进程收到 SIGKILL 时，文件尾部是下列形状之一：只有 user message；带未完成工具调用的 assistant message；没有后续 assistant message 的 toolResult；带 `stopReason` 为 `stop` 的 assistant message。压缩摘要只在摘要写完之后生成一条 compaction entry，中断的压缩不留下部分 entry。

## 术语

| 术语 | 含义 |
|---|---|
| 运行日志 | 每个 Session 一份的恢复记录文件 `<workspace>/.pi-ark/run-journal/<sessionId>.json`，保存一个进行中或刚结束的 Agent 回合的边界状态 |
| 运行回合 | 一条 user message 送达模型到 `agent_settled` 之间的过程，覆盖模型流式输出、工具执行、提问等待与审批等待这些阶段 |
| 恢复运行 | 进程启动之后，恢复扫描依据运行日志与会话文件重建状态，并继续该回合的过程 |
| 中断工具调用 | 会话文件中存在 tool call、没有对应 toolResult 的调用 |
| 租约 | 运行日志中声明持有该 Session 的进程信息，包含 `ownerPid`、`bootId` 与 `heartbeatAt` |
| 恢复扫描 | 进程启动之后遍历已注册 Workspace 与运行日志，计算结果并执行恢复动作的后台任务 |
| 继续指令 | 恢复运行写入会话的一条 custom message，用于让模型在同一分支上继续工作 |

## 目标与范围边界

### 目标

1. 进程在回合的任意阶段结束之后，重启的实例继续该回合，或者在无法继续时给出明确状态。
2. 恢复动作有次数上限，确定性故障不会形成重启风暴。
3. 恢复机制与现有机制（中止、回滚、Fork、压缩、删除、资源刷新）互不干扰。

### 范围之内

| 场景 | 计划中的处理 |
|---|---|
| 用户 prompt 回合在任意阶段中断 | 按会话尾部形状在三种动作中选择（回退重发、合成结果之后继续，或只继续） |
| 更新或回滚引起的重启 | 关闭路径在 `dispose` 中止回合之前写入 `interruptReason: "shutdown"`（`apps/server/src/agents.ts:1478-1490`），恢复扫描把这次中止当作可继续的中断 |
| 内核 OOM 终止服务进程 | 与上一个场景相同的恢复流程，日志中的 `memoryPressure` 决定是否自动继续 |
| 未捕获异常导致子进程退出 | 与 OOM 相同，启动器在 1 秒内拉起新进程（`scripts/pi-ark.mjs:411`） |
| 队列中的 steering 与 followUp 消息 | 从日志重建队列，按原模式与原顺序重新入队 |
| 阻塞问题等待中 | 阶段 1 合成为 `unanswered` 结果，阶段 2 恢复为可操作卡片 |
| 删除审批等待中 | 阶段 1 合成拒绝文本，阶段 2 恢复为可操作卡片 |
| 委派中的子任务 | 子会话只做修复，父会话收到中断结果的合成记录 |

### 范围之外

| 场景 | 理由 |
|---|---|
| 用户主动按 Stop | 用户意图是停止，自动继续违背该意图；当前实现的中止会清空队列并结算待答项（`apps/server/src/agents.ts:870-885`） |
| Terminal 中的进程 | PTY 由 node-pty 管理（`apps/server/src/terminal.ts:58`），进程随单元结束，恢复需要重放 shell 状态 |
| 自动命名与自动分组的模型请求 | 检查点在 `agent_settled` 之后登记（`apps/server/src/agents.ts:1215`），下一个检查点会重新尝试 |
| 中断的上下文压缩 | 摘要写完才生成 compaction entry，重试从压缩之前的会话继续 |
| 已删除或已回滚的 Session | 会话文件不存在，或分支已经移动，恢复动作会改写用户已经确认的历史 |
| 服务从未注册的 Workspace | 目录中的日志保持原样，等待该 Workspace 重新注册 |

## 方案对比

| 方案 | 覆盖范围 | 工程成本 | 风险 | 对 OOM 的影响 |
|---|---|---|---|---|
| A 运行日志与启动恢复 | 用户回合与交互状态（队列、提问、审批与委派），覆盖全部中断阶段 | 中：新增两个模块，在既有事件边界增加写入点 | 合成结果可能改变模型对工具失败的判断 | 无直接改善，配合内存加固降低发生频率 |
| B Agent 回合放到子进程 | 与 A 相同，并且进程死亡不再终止回合 | 高：需要重做事件转发、WebSocket 广播、工具宿主与资源生命周期 | 工具执行跨进程之后，文件与 PTY 的归属变复杂 | 子进程独立退出，主进程可以继续服务 |
| C 更新重启等待空闲 | 只覆盖更新与回滚引起的重启 | 低：重启之前等待会话空闲 | 长回合会推迟发版；OOM 与异常路径不适用 | 无改善 |
| D 仅界面提示并手动继续 | 无自动恢复 | 低：状态字段加一条提示 | 用户需要自己判断从哪里继续 | 无改善 |

服务在 OOM 之后已经自动重启，因此这里缺少的能力是回合的继续，方案 A 直接建立在这条既有重启行为之上。A 的输入已经存在于磁盘，A 不改变回合的执行模型，失败面限于新增模块与少量写入点。C 只覆盖一种重启原因，D 把恢复成本留给用户，两者都作为 A 的降级选项保留。B 列为阶段 4：它把「进程存活」与「回合存活」分开，代价是重做事件与工具的跨进程边界，属于 A 稳定之后的独立工作。

## 详细设计

### 运行日志与字段

计划：每个 Session 一份 JSON 文件，路径为 `<workspace>/.pi-ark/run-journal/<sessionId>.json`，目录与 `subagent-runs` 同级（`apps/server/src/subagent-store.ts:22`）。文件名使用 Session ID，恢复扫描按 Workspace 目录列举。日志只保存恢复所需的边界状态，会话内容仍以 JSONL 为准。

| 字段 | 类型 | 写入点 | 用途 |
|---|---|---|---|
| `version` | number | 日志创建 | 格式版本，当前为 1 |
| `workspaceId` 与 `workspacePath` | string | 日志创建 | 校验日志与注册 Workspace 的对应关系 |
| `sessionId` 与 `sessionFile` | string | 日志创建 | 定位 Session JSONL |
| `runtimeId` | string | 打开 handle | 区分同一 Session 的不同 runtime（现有字段 `apps/server/src/agents.ts:1146`） |
| `turnId` | string | prompt 之前 | 标识一个运行回合 |
| `phase` | 枚举 | 各写入点 | 标记回合阶段，取值（`prompting`、`streaming`、`tool`、`question`、`approval`、`subagent`、`compacting` 与 `settled`） |
| `promptText`、`attachments` | string、string[] | prompt 之前 | 回退重发所需的原始文本与附件路径 |
| `promptUserEntryId` | string 或 null | prompt 之前 | 回退的起点 |
| `toolCalls` | 数组 | 工具开始与结束 | 元素为 `{toolCallId, toolName, startedAt, finishedAt}` |
| `question` | 对象或 null | 提问开始与结算 | `{toolCallId, mode, token}` |
| `approval` | 对象或 null | 审批开始与结算 | `{approvalId, toolCallId, command}` |
| `subagent` | 对象或 null | 委派开始与结束 | `{runId, toolCallId, sessionIds}` |
| `queue` | 数组 | 队列变更 | 元素为 `{id, mode, text, attachments}` |
| `lease` | 对象 | 心跳 | `{ownerPid, bootId, heartbeatAt}` |
| `attempts` | 对象 | 每次恢复运行 | 自动恢复记录，包含 `{count, firstAttemptAt, lastAttemptAt}` |
| `memoryPressure` | boolean | 堆监控退出之前 | 标记本次中断来自内存压力 |
| `decision` | 对象或 null | 恢复扫描 | `{action, reason, at}` |
| `state` | 枚举 | 创建与关闭 | 标记日志状态，取值（`running`、`recovered` 与 `closed`） |
| `interruptReason` | 枚举或 null | 中止与关闭之前 | 中断来源，取值（`shutdown`、`memory`、`user-abort`、`workspace-close` 与 `delete`）；恢复动作按它区分服务重启与用户停止 |

### 写入点与原子写入

| 写入点 | 计划接入的位置 | 写入内容 |
|---|---|---|
| prompt 之前 | `submitPrompt` 准备文本与附件之处（`apps/server/src/agents.ts:611-615`），以及子会话的 prompt 入口（`apps/server/src/subagents.ts:342-345`） | `turnId` 与 `phase: "prompting"`，另存明文与附件路径 |
| 模型流式开始与结束 | `agent_start` 与 `agent_settled` 的现有事件处理（`apps/server/src/agents.ts:1191-1200`） | `phase: "streaming"` 与 `phase: "settled"` |
| 工具开始与结束 | `tool_execution_start` 与 `tool_execution_end`（`agent-loop.js:417`，`agent-loop.js:648`） | `toolCalls` 条目与 `phase: "tool"` |
| 提问开始与结算 | `askQuestion` 与 `settleQuestions`（`apps/server/src/agents.ts:721`，`apps/server/src/agents.ts:755`） | `question` 字段 |
| 审批开始与结算 | `requestDeleteApproval` 与 `settleApprovals`（`apps/server/src/agents.ts:786`，`apps/server/src/agents.ts:781`） | `approval` 字段 |
| 队列变更 | `queue_update` 事件与队列重建（`apps/server/src/agents.ts:1159-1164`） | `queue` 数组 |
| `agent_settled` | 同一事件（`apps/server/src/agents.ts:1197-1200`） | `phase: "settled"`，随后 `state: "closed"` |
| 中止与关闭 | `abort`、`dispose` 与进程退出（`apps/server/src/agents.ts:870-885`，`apps/server/src/agents.ts:1478-1490`，`apps/server/src/index.ts:465-475`） | 先写 `interruptReason`，再写 `state: "closed"`；服务重启写 `shutdown`，用户停止写 `user-abort`。`dispose` 中止回合时会发出 `agent_settled`，该事件在 `interruptReason` 为服务重启时跳过日志关闭 |
| 心跳 | 5 秒定时器 | `lease.heartbeatAt` |

写入采用项目现有的原子写入方式：按目标路径串行化的写入队列，先写临时文件 `.<pid>.tmp`（权限 0o600），再执行 rename（`apps/server/src/session-metadata.ts:46-56`，`apps/server/src/subagent-store.ts:45-56`）。日志每次整体重写，文件只包含一个 JSON 对象。恢复扫描读取失败或 JSON 解析失败时按无日志处理，会话保持现有行为。

高频事件不逐条写入。`message_update` 的到达频率等于 token 频率，日志只在边界写入（工具边界、提问与审批边界、队列变更与回合边界）。`message_end` 在落盘之前到达（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js:831-845`），日志不保存事件携带的 entry id；恢复扫描从会话文件读取真实尾部，日志只提供判据。

### 启动恢复扫描与租约

计划：在 `await app.listen(config.listen)`（`apps/server/src/index.ts:477`）之后调用 `runRecovery.scan()`。扫描在后台执行，不阻塞监听，也不阻塞 HTTP 请求。扫描开始时把待处理的日志登记为 `scanning` 状态的占位条目，浏览器连接之后从 `statuses()` 读到该条目。

扫描顺序：

1. 用 `workspaces.list()` 取得已注册 Workspace（`apps/server/src/workspaces.ts:45`）。
2. 对每个 Workspace 列出 `.pi-ark/run-journal` 下的 JSON 文件，读取 `state`，跳过 `closed`。
3. 读取租约，判定是否有其他实例持有该 Session。
4. 打开 Session（`ensureWorkspaceState` 与 `SessionManager.findById`，参照 `apps/server/src/agents.ts:986-987`），从会话文件重新计算尾部形状。
5. 按决策矩阵执行动作，写入 `decision` 与 `state`。

租约判定规则：同时检查 `ownerPid` 对应的进程存在、`bootId` 等于本次启动的 boot id 与 `heartbeatAt` 在 60 秒以内这些条件。这些条件同时满足时认定另一个实例持有该 Session，本次扫描跳过。boot id 在 Linux 上读取 `/proc/sys/kernel/random/boot_id`，其他平台退化为进程启动时间与 `os.uptime()` 的比较（计划）。

交错执行：相邻 Session 之间等待 200 毫秒，同时处理的 Session 上限为 2。扫描只处理已注册的 Workspace，未注册目录中的日志保持原样。

### 恢复决策矩阵

计划：恢复扫描按会话尾部形状与日志判据选择动作，下表列出全部分支。

| 会话尾部 | 日志判据 | 动作 | 说明 |
|---|---|---|---|
| 只有 user message，没有 assistant | `phase` 为 `prompting` 或 `streaming` | 回退并重发 | `branch(userEntry.parentId)` 之后 `prompt(同一文本)`，下一次请求只有一条 user message；`parentId` 为空时用 `resetLeaf`（`node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js:1213-1216`） |
| assistant 带 toolCall，缺少对应 toolResult | `toolCalls` 中存在未完成条目 | 合成结果之后继续 | 逐个补齐缺失结果，再写入继续指令 |
| toolResult 之后没有 assistant message | `phase` 为 `tool` 且尾部是 toolResult | 只继续 | 写入继续指令，由模型读取已有结果 |
| assistant 的 `stopReason` 为 `aborted` | `interruptReason` 为 `shutdown` | 写入继续指令 | 上游已经写入中止响应（`node_modules/@earendil-works/pi-agent-core/dist/agent.js:368-383`），服务重启之前的中止由恢复机制接管 |
| assistant 的 `stopReason` 为 `aborted` | `interruptReason` 为 `memory` | 展示提示并等待用户 | 内存压力下的自动继续会重复同一条件，见「重试与崩溃循环防护」 |
| assistant 的 `stopReason` 为 `aborted` | `interruptReason` 为 `user-abort`，或日志已经关闭 | 关闭日志 | 用户主动停止，恢复扫描不接管（`apps/server/src/agents.ts:870-885`） |
| assistant 的 `stopReason` 为 `stop` | 任意 | 关闭日志 | 回合已经完成 |
| 尾部是 compaction entry，或 `phase` 为 `compacting` | `turnId` 存在 | 只继续，不重做压缩 | 摘要写完才有 entry，压缩之前的会话仍然完整 |
| 尾部是 compaction entry，或 `phase` 为 `compacting` | 没有 `turnId`（手动压缩） | 关闭日志 | 手动压缩不产生 Agent 回合，下一次压缩由用户发起 |
| 尾部是 question toolCall，没有结果 | `question` 字段存在 | 合成 `unanswered` 结果之后继续 | 沿用 `healDanglingQuestions` 的形状（`apps/server/src/agents.ts:849-866`） |
| 尾部是 bash toolCall，没有结果，`approval` 存在 | `approval` 字段存在 | 合成拒绝文本之后继续 | 命令没有执行 |
| 尾部是 subagent toolCall，没有结果 | `subagent` 字段存在 | 合成中断结果之后继续 | 加载 run 记录时，`SubagentStore` 已经把它改写为 `interrupted`（`apps/server/src/subagent-store.ts:32-38`） |
| 无日志，或 `state` 为 `closed` | 任意 | 跳过 | 保持当前行为 |

矩阵读取会话尾部与日志判据，不依赖时间判断。回退重发只用于矩阵第一行的尾部（只有 user message，没有 assistant message）。重发所需的图片从被回退的 user message 内容中读取，日志中的附件路径只用于队列项。会话中一旦存在已经落盘的 assistant message，工具调用的外部效果可能已经发生，这时选择合成结果。叶子指针不持久化，加载时重建为文件中的最后一条非 session entry（`node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js:754-765`），因此回退与随后的 prompt 必须在同一次恢复运行中完成；`branch()` 本身不写入文件（`session-manager.js:1202-1207`）。

### 中断工具结果的合成

计划：恢复模块为每个缺失结果的工具调用追加一条 `{role: "toolResult"}` 消息，写入方式与现有修复逻辑一致（`apps/server/src/agents.ts:849-866`），底层为 `SessionManager.appendMessage`（`node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js:868-880`）。追加的消息进入会话投影（`apps/server/src/session-display.ts:44`），下一次请求直接使用该投影。追加之前按 `toolCallId` 检查已有结果；追加两次会产生两条结果，上游不做去重。

| 工具 | 合成文本 | `isError` | `details` |
|---|---|---|---|
| `question`、`question_background` | `{"status":"unanswered","reason":"aborted","answers":[]}` | false | `{resumed: true}` |
| `bash`（审批等待） | `[删除审批] 会话被中止，该命令没有执行。命令：<command>` | true | `{resumed: true, approvalAborted: true}` |
| `subagent` | `subagentResult(run)` 的 JSON，`status` 为 `interrupted`，`tasks` 来自 run 记录 | true | 完整 run（`apps/server/src/subagents.ts:422`） |
| 文件与搜索工具（`read`、`edit`、`write`、`ls`、`grep`、`find` 与 `webfetch`） | 固定文本，说明服务在工具结束之前重启，重新执行之前先读取现状 | true | `{resumed: true}` |
| 其他工具（MCP、`codemode`、`memory_*`） | 同上固定文本 | true | `{resumed: true}` |

文本约定：

- 审批文本由 `formatApprovalDenialReason(command, "aborted")` 生成（`apps/server/src/tool-approvals.ts:224-226`），与现有拒绝路径的模型可见文本相同。
- 子会话结果的 `details` 保存完整 run，Web 的委派卡片从 `details.tasks` 读取任务（`apps/web/src/subagent-view.ts:56-59`）。
- 固定文本使用英文，与上游插入的占位结果一致（`node_modules/@earendil-works/pi-ai/dist/api/transform-messages.js:155`）。

幂等性检查：扫描先收集会话分支中已有的 `toolCallId` 集合，集合中的调用不再追加。追加完成之后把日志中对应的 `toolCalls` 条目置为已补。重复扫描与重复恢复因此不会产生第二条结果。

### 继续指令与可见标记

计划：恢复运行调用 `session.sendCustomMessage({customType: "pi-ark.resume", content, display: true, details}, {triggerTurn: true})`。当前实现的 `sendCustomMessage` 在 `triggerTurn` 为真且会话未流式输出时调用 `_startRun`（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.js:2006-2013`），因此发出 `agent_settled`，运行状态回到 `ready`（`apps/server/src/agents.ts:1197-1200`）。模型在请求中看到 `role` 为 `user` 的文本（`node_modules/@earendil-works/pi-coding-agent/dist/core/messages.js:97-104`）。

不使用 `agent.continue()`：它绕过 `_startRun`，运行期间 `isStreaming` 与 `isIdle` 保持原值，也不发出 `agent_settled`（`node_modules/@earendil-works/pi-agent-core/dist/agent.js:254-276`）。Pi-Ark 有三处逻辑依赖这些值（回滚判断、资源刷新判断与运行状态），对应三处行号（`apps/server/src/agents.ts:437`、`apps/server/src/agents.ts:916-920` 与 `apps/server/src/agents.ts:1197-1200`）。

可见标记：`display: true` 让 custom message 进入会话投影（`apps/server/src/session-display.ts:44`），投影为它附加 `resumed: true` 与恢复动作。Web 按项目指令卡片标记的现有做法渲染分隔条（`apps/server/src/session-display.ts:46`，`apps/web/src/components/Chat.tsx:376`）。`display: false` 的 custom message 只进入模型上下文，用于不需要用户注意的修复型提示。

与自动化的关系：检查点在 `agent_settled` 且未中止时登记（`apps/server/src/agents.ts:1215`），检查点编号取投影中的 user message 条数（`apps/server/src/agents.ts:323`）。custom message 的 `role` 为 `custom`，不计入编号。恢复运行结束之后，自动命名与自动分组会在同一编号上重新判断；该编号已经处理过时跳过请求（见 `docs/design-auto-naming-and-grouping.md` 的检查点规则）。

### 排队消息恢复

计划：日志的 `queue` 字段在每次队列变更时整体重写。当前实现的队列元素为 `{id, mode, text, images}`（`apps/server/src/agents.ts:46`），图片来自附件（`apps/server/src/agents.ts:612`）。日志保存 `{id, mode, text, attachments}`，附件以路径表示。

恢复顺序：先按 steering 顺序调用 `session.steer`（`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session.d.ts:616`），再按 followUp 顺序调用 `session.followUp`（`agent-session.d.ts:627`，当前实现的入口 `apps/server/src/agents.ts:639-645`）。队列恢复完成之后才写入继续指令，继续指令排在用户消息之后。

附件处理：恢复时从 `<workspace>/.pi-ark/attachments/<session>/` 读取路径对应的文件。文件缺失时丢弃该条消息，并向客户端发送 notice。

与用户中止的关系：`abort` 清空队列（`apps/server/src/agents.ts:878`），随后日志写入 `state: "closed"`。恢复扫描只处理 `state: "running"` 的日志，因此用户在重启之前执行的 Stop 不会被恢复。

### 提问与工具审批的恢复

阶段 1（计划）：阻塞问题按 `unanswered` 与 `aborted` 结算，工具结果形状沿用现有修复逻辑（`apps/server/src/agents.ts:863-865`）。`deriveQuestionGroups` 从会话推导问题状态（`apps/server/src/questions.ts:179`），后台问题在恢复之后仍然可以回答。审批按现有拒绝文本合成结果，卡片保持关闭。

阶段 2（计划）：恢复后的卡片保持可操作。用户回答之后，恢复模块把 `{status: "answered", reason: "user_prompt", answers}` 写入该 `toolCallId` 的 toolResult，再写入继续指令；`deriveQuestionGroups` 会把它读为已回答（`apps/server/src/questions.ts:179`），`settledQuestionIds` 从 custom entry 读取结算标记（`apps/server/src/questions.ts:239`）。审批批准时，恢复模块只在日志记录命令尚未执行的情况下重新执行该命令，并把结果写入原 `toolCallId`；拒绝时写入 `formatApprovalDenialReason` 文本（`apps/server/src/tool-approvals.ts:224-226`）。

约束：待审批项只存在于 `handle.pendingApprovals`（`apps/server/src/agents.ts:72`），日志是它唯一的落盘形式。批准重放要求日志保存命令原文与 `startedAt`，同一个 `approvalId` 只允许重放一次。

### 子会话的恢复

子会话的回合由父会话的 `subagent` 工具调用持有。计划：子会话日志只做修复，补齐缺失的工具结果并把日志置为 `closed`，不启动新的模型运行。父会话的结果由「中断工具结果的合成」一节的合成记录提供。

当前实现已经在加载时把活动任务改写为 `interrupted`（`apps/server/src/subagent-store.ts:32-38`），错误文本说明服务在任务结束之前停止。父会话按合成结果读到 `interrupted` 状态，模型据此决定下一步。

重新委派同一个子 Session 在当前实现中允许：拒绝条件只检查活动的 control 与活动任务状态（`apps/server/src/subagents.ts:140-147`），`interrupted` 不属于活动状态（`apps/server/src/subagent-types.ts:45`）。恢复机制不自动重新委派，重新委派由模型在看到合成结果之后发起，避免重复执行非幂等的任务。

### 重试与崩溃循环防护

计划：每次自动恢复把日志的 `attempts.count` 加一，并记录 `lastAttemptAt`。同一 `turnId` 的自动恢复上限默认为 3 次，时间窗口为 10 分钟。窗口内达到上限时，日志写入 `state: "closed"` 与失败原因。

内存压力：堆监控在退出之前把 `memoryPressure` 写入全部活动日志。恢复扫描遇到该标记时只打开会话并展示提示，等待用户手动继续，避免同一次内存压力在重启之后立即重复。

启动级保护：每个 boot id 一份计数文件 `<workspace>/.pi-ark/run-journal/.boot/<bootId>.json`，单个 boot 内自动恢复的回合总数上限为 10。计数在扫描开始之前写入，扫描结束后保留。

手动继续：`POST /api/workspaces/:workspaceId/sessions/:sessionId/resume` 清除 `attempts` 与 `memoryPressure`，随后执行同一次恢复运行。接口返回恢复动作与写入的继续指令位置。

恢复运行失败时保留日志，`decision` 记录错误文本与动作，下一次重启不重复同一个失败动作。

### 状态与界面

计划：`statuses()` 增加 `recovery` 字段。当前返回结构见 `apps/server/src/agents.ts:276-289`，读取接口为 `GET /api/workspaces/:workspaceId/session-statuses`（`apps/server/src/index.ts:303-305`）。`recovery` 字段取以下值（`none`、`scanning`、`running`、`failed` 与 `waiting`）。

界面行为：

- 侧栏徽标：`waiting` 显示恢复等待图标，与现有状态文案（`waitingForAnswer` 与 `waitingForApproval`）并列（`apps/web/src/components/Chat.tsx:835`，`apps/web/src/types.ts:121-129`）。
- 会话内分隔条：继续指令对应的记录显示恢复原因与次数；合成结果的工具行按 `isError` 显示失败，`details.resumed` 为真时增加「服务重启」标注。
- 提示文本：自动继续时为 `The service restarted during this turn. Pi-Ark resumed it automatically.`，等待用户继续时为 `Pi-Ark paused this turn after a service restart. Continue to resume it.`
- 设置：Global Settings 增加 Run recovery 区块，字段为 `enabled` 与 `maxAttempts`，保存在 `PI_ARK_HOME/config.json` 的 `preferences.runRecovery`（保存模式参照 `apps/server/src/config.ts:44-57` 与 `apps/server/src/session-automation-settings.ts:18-47`），接口为 `GET` 与 `PUT /api/settings/run-recovery`（接口模式参照 `apps/server/src/index.ts:169-170`）。

### 与其他机制的关系

| 机制 | 关系 |
|---|---|
| 中止（Stop） | 清空队列并结算待答问题与待审批项（`apps/server/src/agents.ts:870-885`），日志写入 `closed`，恢复扫描跳过该 Session |
| 回滚与恢复回滚 | 回滚要求会话空闲且队列为空（`apps/server/src/agents.ts:437`，`apps/server/src/agents.ts:466`）；恢复运行期间会话处于流式状态，两个操作互斥 |
| Fork | 新 Session 复制来源分支，不复制日志；恢复只处理已有日志 |
| 压缩 | 压缩在 `compaction_end` 收尾（`apps/server/src/agents.ts:1170-1185`）；中断的压缩不留 entry，恢复按压缩之前的会话继续 |
| 资源刷新 | 刷新替换 runtime 并更换 `runtimeId`（`apps/server/src/agents.ts:1146`）；恢复运行之前校验日志中的 `runtimeId` |
| 删除 | 删除 Session 时同时移走日志与附件（计划），当前删除入口为 `apps/server/src/agents.ts:531` |
| 两个实例同 Workspace | 租约决定持有者，租约过期之前另一个实例不接管 |
| Session 自动化 | 见「继续指令与可见标记」一节；恢复运行会触发一次检查点判断 |

## 内存与重启加固（配套）

恢复机制处理中断之后的继续，内存加固降低中断的发生频率。commit `10cfa72` 的单元模板在一行字符串内设置基础字段（`Restart=always`、`RestartSec=5` 与其余单元选项，`scripts/platform.mjs:153`），模板没有设置 `OOMPolicy`、`MemorySwapMax` 与 `NODE_OPTIONS`；systemd 对服务单元的默认 `OOMPolicy` 为 `stop`。2026-12-08 18:05 的 OOM 事件中，内核终止的进程是单元内的终端子进程（RSS 4.44 GiB），整个单元随之下线并重启。

工作区中正在进行的安装参数改动已经给单元模板加入可配置的内存上限（`scripts/platform.mjs:151` 的默认值为 `1536M` 与 `2048M`，安装参数为 `--memory-high` 与 `--memory-max`，`scripts/install-release.mjs:70-74`）。阶段 3 从这组默认值出发，补上本节余下的字段。

计划中的单元模板改动（`scripts/platform.mjs:163`）：

```
OOMPolicy=continue
MemoryHigh=1536M
MemoryMax=2048M
MemorySwapMax=1G
Environment=NODE_OPTIONS=--max-old-space-size=1024
```

| 设置 | 作用 | 代价 |
|---|---|---|
| `OOMPolicy=continue` | 内核终止单元内某个进程之后保留单元；服务子进程被杀时由启动器重新拉起（`scripts/pi-ark.mjs:411`） | 单元可能缺少一个终端子进程 |
| `MemoryHigh=1536M` | cgroup 内先回收与限流 | 长回合变慢，请求延迟上升 |
| `MemoryMax=2048M` | 设置 cgroup 内存上限，机器级 OOM 不再由本单元触发 | 超过上限时仍有进程被杀 |
| `MemorySwapMax=1G` | 限制单元的交换使用 | 交换空间已经占用 6.5 GiB，配额过低会提前触发 cgroup OOM |
| `NODE_OPTIONS=--max-old-space-size=1024` | 显式设置 V8 老生代上限，`MemoryMax` 会改变 V8 计算出的默认值 | 接近上限时以 V8 abort 结束，替代内核 SIGKILL |

`--max-old-space-size` 取 `MemoryMax` 的一半左右，为堆外内存留出空间。两个实例同时运行时，两个 `MemoryMax` 之和要低于机器内存扣除其他常驻进程之后的可用量。上表的两个上限使用安装参数的默认值，可以按实例调整；阶段 3 实现时以 `install.json` 中保存的值为准。

本机内存为 7.24 GiB。交换空间为 8 GiB，已用 6.5 GiB。本机 Node 的默认老生代上限为 2240 MiB。开发实例当前占用约 1.0 GiB，cgroup 峰值为 1.68 GiB。默认实例在 2026-12-08 14:42 终止之前的峰值是 5.9 GiB。

堆监控（计划）：在 `apps/server/src/index.ts` 的 `shutdown()` 与 `exit()` 旁边（`apps/server/src/index.ts:465-471`）增加每 5 秒一次的采样，读取 `v8.getHeapStatistics()` 的 `used_heap_size` 与 `heap_size_limit`，以及 `process.memoryUsage().rss`。达到堆上限的 85% 或 RSS 1.8 GiB 时，先向活动日志写入 `memoryPressure: true`，再调用现有 `exit()` 路径。`dispose` 在 `memoryPressure` 为真时把 `interruptReason` 写为 `memory`，避免关闭路径把它改写为 `shutdown`。`exit()` 走 `agents.dispose()`，后者中止非空闲 Session（`apps/server/src/agents.ts:1486`），中止路径写入 `stopReason` 为 `aborted` 的 assistant message（`node_modules/@earendil-works/pi-agent-core/dist/agent.js:368-383`），恢复扫描走决策矩阵的 `aborted` 行。

其余内存手段（计划）：工作区中的并行改动已经增加 60 秒一次的空闲扫描（`apps/server/src/agents.ts:208`）；阶段 3 在此基础上给 `handles` 增加容量上限，只关闭同时满足条件的 handle（条件为：没有客户端、会话空闲、队列为空与没有待答问题）；给终端输出增加字节预算（`apps/server/src/terminal.ts:21`，`apps/server/src/terminal.ts:58`）；把快照预取的连接数从 6 降低（`apps/web/src/session-prefetch.ts:23`）。`MAX_SESSION_MESSAGES` 当前为 10000000（`apps/server/src/session-display.ts:5`）。

内存压力标记同时影响恢复决策。带标记的中断来自运行环境，自动继续会在同一个条件下重复，因此这类 Session 只展示提示并等待用户继续。

## 行为检查与验证计划

计划：新增 `scripts/check-run-recovery.ts`，结构参照 `scripts/check-steering.ts`：临时 `PI_ARK_HOME` 与临时 Workspace，替换 `session.agent.streamFunction` 为桩流（`scripts/check-steering.ts:47`），用 `AgentService` 与固定模型驱动完整的恢复流程。

| 检查 | 覆盖内容 | 判据 |
|---|---|---|
| 决策矩阵 | 决策矩阵的十行尾部形状 | 每一行产生预期动作，请求中的 user message 条数与工具结果条数符合预期 |
| 回退重发 | 第一行的尾部形状 | 下一次请求只有一条 user message，没有重复的 user 文本 |
| 租约接管 | 心跳过期、boot id 变化、进程不存在 | 前两种由本次扫描接管，第三种跳过 |
| 幂等 | 同一个 `toolCallId` 连续恢复两次 | 会话中只有一条合成结果 |
| 次数上限 | 同一 `turnId` 连续失败 3 次 | 第 4 次不自动恢复，状态为 `failed` |
| 状态与事件 | 恢复运行结束 | 发出 `agent_settled`，`runtimeState` 回到 `ready`，`statusRevision` 增加 |
| 队列 | steering 与 followUp 的混合队列 | 恢复之后模式与顺序不变，附件路径可读 |
| 提问与审批 | 阻塞问题与待审批项各一 | 阻塞问题得到 `unanswered` 结果，审批得到拒绝文本 |

手工验证使用独立测试实例与内存上限：

```
systemd-run --scope -p MemoryMax=1200M --unit=pi-ark-recovery-drill <node> <release>/apps/server/dist/index.js
```

在回合进行中触发 `MemoryMax`，观察内核终止单元、启动器重新拉起进程与恢复扫描继续该回合的完整过程。检查点：日志 `state` 从 `running` 变为 `recovered`，会话末尾出现一条 `pi-ark.resume` 记录，状态接口返回 `recovery: "none"`。

## 实施顺序

| 阶段 | 交付 | 依赖 | 状态 |
|---|---|---|---|
| 阶段 1 运行日志与自动恢复 | 交付物（`run-journal.ts`、`run-recovery.ts`、启动扫描、决策矩阵、合成结果、继续指令与次数上限）与决策矩阵、回退重发、租约接管、幂等、次数上限的检查 | 无 | 计划 |
| 阶段 2 队列与交互恢复 | 交互恢复项（队列落盘与重建、提问卡片恢复与审批恢复） | 阶段 1 | 计划 |
| 阶段 3 内存加固 | 内存加固项（单元模板、堆监控、终端字节预算、handle 淘汰与预取下调） | 阶段 1 | 计划 |
| 阶段 4 worker 进程选项 | 回合执行迁移到子进程，事件转发与工具宿主 | 阶段 1 至阶段 3 | 计划 |

阶段 1 是最小可用集合，只覆盖用户 prompt 回合与合成结果。阶段 2 补齐用户可见的交互状态。阶段 3 降低阶段 1 的触发频率，两者互不阻塞。阶段 4 把回合生命周期与进程生命周期分开，属于独立设计。

## 风险与未决问题

| 风险 | 说明 | 处理 |
|---|---|---|
| 两个实例同时恢复 | 租约依赖 pid、boot id 与心跳；同一 Workspace 由两个实例注册时，心跳延迟会导致误判 | 心跳阈值 60 秒，接管之前重新读取日志并比较 `turnId` |
| 工具的外部效果重复 | 合成失败结果之后，模型可能重新执行非幂等命令 | 合成文本要求先读取现状；恢复机制不重放命令 |
| 伪造用户意图 | 把未回答的问题写成 `answered` 会构造用户从未给出的答案 | 阶段 1 只写 `unanswered`；`answered` 只来自用户的真实操作 |
| 自动命名副作用 | 恢复运行产生 `agent_settled`，触发一次检查点判断 | 检查点编号按 user message 计数，custom message 不增加编号；已处理的编号跳过请求 |
| 运行日志的耐久性 | 原子写入使用 rename，没有 fsync（`apps/server/src/session-metadata.ts:46-56`） | 进程终止场景可用；断电场景需要额外的 fsync，列为后续工作 |
| 超大 Session 的恢复成本 | 恢复需要打开并投影会话，本机最大会话为 136 MB | 超过阈值时改为展示提示并等待用户继续 |
| Provider 对 custom message 的处理 | custom message 映射为 `role: "user"`（`node_modules/@earendil-works/pi-coding-agent/dist/core/messages.js:97-104`），部分 Provider 对连续 user message 有额外要求 | 请求之前检查最后一条消息的角色，异常时改用 `prompt` 写入一条普通 user message |
| 打开 handle 之前的状态显示 | 扫描打开 Session 之前，`statuses()` 中没有该 Session 的条目（`apps/server/src/agents.ts:276-289`） | 扫描开始时登记 `scanning` 占位条目，浏览器连接后从 `statuses()` 读到 |
| UNVERIFIED：systemd 之外的进程管理器 | `Restart=always` 的结论来自 systemd 单元模板（`scripts/platform.mjs:153`），macOS 与 Windows 的后台管理器行为未验证 | 恢复扫描只依赖日志与租约，不依赖单元管理器 |
| 代码位置的行号漂移 | 本文的代码引用对应 commit `10cfa72`；工作区正在并行修改 `scripts/platform.mjs`、`scripts/install-release.mjs` 与 `apps/server/src/agents.ts` | 阶段 3 实现时重读这些文件并更新行号，把本文的 `OOMPolicy`、`MemorySwapMax` 与 `NODE_OPTIONS` 与并行改动合并 |

## 涉及代码位置

| 文件 | 计划改动 | 用途 |
|---|---|---|
| `apps/server/src/run-journal.ts` | 新增模块 | 日志读写、原子写入、心跳与租约字段 |
| `apps/server/src/run-recovery.ts` | 新增模块 | 启动扫描、决策矩阵、合成结果、继续指令、次数上限 |
| `apps/server/src/agents.ts` | 增加日志写入点、`recovery` 状态字段、手动继续入口，在 `dispose` 收尾日志 | 回合边界与运行状态 |
| `apps/server/src/index.ts` | 监听之后启动扫描、设置接口、堆监控 | 生命周期与设置 |
| `apps/server/src/config.ts` | 增加 `preferences.runRecovery` | 设置保存 |
| `apps/server/src/session-display.ts` | 投影附加 `resumed` 标记 | 分隔条数据 |
| `apps/server/src/subagents.ts` | 子会话 prompt 前后写日志，恢复时只做修复 | 子会话恢复 |
| `apps/server/src/subagent-store.ts` | 保持现有 `interrupted` 改写，补充日志收尾 | 子会话恢复 |
| `apps/server/src/terminal.ts` | 输出字节预算 | 内存 |
| `apps/server/src/agent-tools` | 不改动 | 工具结果的既有形状保持不变 |
| `apps/web/src/components/Chat.tsx` | 恢复分隔条与提示文本 | 界面 |
| `apps/web/src/types.ts` | 增加 `recovery` 字段 | 界面类型 |
| `apps/web/src/components/RunRecoverySettings.tsx` | 新增设置区块 | 设置界面 |
| `scripts/platform.mjs` | 单元模板增加 `OOMPolicy`、`MemorySwapMax` 与 `NODE_OPTIONS` | 部署 |
| `scripts/check-run-recovery.ts` | 新增行为检查 | 验证 |
| 相关文档（`docs/architecture.md`、`docs/product-and-interaction.md` 与 `docs/user-guide.md`） | 实现时同步更新 | 文档 |
