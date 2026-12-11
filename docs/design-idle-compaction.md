# Pi-Ark Session 空闲压缩设计

> 状态：已实现。本文描述当前的 Session 空闲压缩行为。

## 目标

Pi-Ark 在用户配置的空闲时间窗口内压缩 Session 上下文，减少用户下次打开该 Session 时的输入 token 数量。

- 功能默认关闭，默认窗口为 50 到 59 分钟。
- 扫描在 Server 进程内后台执行，Session 在浏览器中打开与否都不影响扫描。
- 压缩使用该 Session 当前的模型，与 `/compact` 共用同一个执行函数。
- 空闲压缩独立于 pi 的阈值压缩：阈值压缩在接近 context limit 时触发，空闲压缩按 Session 的不活动时长触发。
- 空闲时间达到窗口上限的 Session 保持原状，进程停止期间经过的窗口不补做。

## 术语

| 术语 | 含义 |
|---|---|
| 空闲时间 | 当前时间与 Session 最后一条 message 活动时间的差，单位为毫秒 |
| 空闲窗口 | `minutes` 分钟到 `maxMinutes` 分钟之间的区间，下界包含、上界不包含 |
| 候选 Session | 通过文件级过滤、可以进入压缩尝试的 Session |
| 尝试标记 | `<workspace>/.pi-ark/sessions-meta.json` 中该 Session 的 `idleCompactActivityAt` 字段 |
| 扫描 | 每 60 秒遍历全部 Workspace 与 Session 的一轮执行 |
| 失败等待期 | 进程内记录的 30 分钟等待期，期间意外失败的 Session 不参与候选 |

## 现状与接入点

| 能力 | 现有实现 | 空闲压缩的接入方式 |
|---|---|---|
| 上下文压缩 | `AgentSession.compact()`，`/compact` 通过 `AgentService.compact()` 调用 | 扫描调用 `AgentService.compactSessionRuntime()`，手动入口与扫描入口共用该函数体 |
| Session activity | `session-activity.ts` 记录 compact 的进行中、完成与失败状态 | `compactSessionRuntime()` 调用 `beginActivity()` 与 `finishActivity()`，复用同一状态 |
| 压缩耗时 | `compaction_end` 事件写入 `pi-ark.compaction-timing` custom entry（`COMPACTION_TIMING_TYPE`） | 复用该事件处理 |
| 空闲时间 | `readSessionList()` 返回的 `modified` 字段 | 扫描按该字段计算空闲时间 |
| 空闲回收 | `SESSION_IDLE_SWEEP_MS` 定时器每 60 秒调用 `runIdleSweep()` | 新增独立的 `IDLE_COMPACTION_SWEEP_MS` 定时器与 `runIdleCompactionSweep()` |
| Session metadata | `<workspace>/.pi-ark/sessions-meta.json` | 新增 `idleCompactActivityAt` 字段 |
| 设置 | `config.json` 的 `preferences.sessionAutomation` | 新增 `idleCompact` 字段 |
| 判断规则 | 新增 `apps/server/src/session-idle-compaction.ts` | 时间窗口、候选过滤、runtime 跳过条件、尝试标记比较与错误归类 |

`session-idle-compaction.ts` 中的函数只读取传入的状态并返回判断结果，行为检查直接调用这些函数。

## 触发条件（时间窗口）

扫描由独立的定时器驱动，周期为 `IDLE_COMPACTION_SWEEP_MS`（60 秒），定时器通过 `unref()` 注册，进程退出不等待该定时器。

每轮扫描开始时读取 `preferences.sessionAutomation.idleCompact`；`enabled` 为 false 时该轮扫描直接结束。

Session 落在空闲窗口内的条件是 `idleMs >= minutes * 60000` 且 `idleMs < maxMinutes * 60000`，由 `idleCompactionDue()` 判断。

空闲窗口的下界包含、上界不包含：空闲时间正好等于 `minutes` 分钟时参与压缩，正好等于 `maxMinutes` 分钟时保持原状。

空闲时间取自 `readSessionList()` 返回的 `modified` 字段，该字段的值是最后一条 user 或 assistant message 的时间戳；没有 message 时间时取 Session header 的时间，两者都不可用时取文件的修改时间。

上限对应的设计考虑是 provider prompt cache 的寿命：缓存过期后压缩要按未命中缓存读取完整上下文，因此空闲时间达到上限的 Session 不参与压缩。

上一轮扫描尚未结束时 `idleCompacting` 为 true，定时器到期后不再启动新的扫描。

## 参与条件与跳过条件

### 文件级过滤

扫描在打开 runtime 之前用 `isIdleCompactionCandidate()` 过滤 Session 列表，出现以下情况时跳过该 Session：

- Session 已归档。
- Session 是 Subagent Session；判断依据是委派记录的 `origin`，或者该 Session 存在委派任务记录。
- Session 的 `messageCount` 为 0。
- 空闲时间不在空闲窗口内。
- `idleCompactActivityAt` 等于当前活动时间。
- 该 Session 在进程内的失败时间距当前时间不足 `IDLE_COMPACTION_ERROR_BACKOFF_MS`（30 分钟）。

### Runtime 级判定

扫描打开 runtime 之后用 `shouldIdleCompactSession()` 判定，出现以下情况时跳过压缩：

- handle 处于 closing，或者正在刷新资源。
- 空闲时间不在空闲窗口内。
- `session.isIdle` 为 false。
- `session.isCompacting` 为 true。
- `session.isBashRunning` 为 true。
- runtime state 为 `running`。
- `activeOperations` 大于 0。
- queue 长度大于 0。
- `session.pendingMessageCount` 大于 0。
- 存在待回答的 question。
- 存在待处理的 approval。
- 该 Session 有运行中的 subagent 任务、待回送的分离委派结果，或者自身是运行中的子任务。

`hasActiveSubagentWork()` 提供 subagent 判断，空闲回收使用同一个函数。

判定在打开 runtime 之后执行，并且在 `withRuntimeOperation()` 内重复执行；operation 内的判定把本次操作本身从 `activeOperations` 中扣除，因此该字段只反映其他操作。

打开后判定不通过时，扫描结束本次尝试，不输出尝试日志，也不写入尝试标记。

压缩 operation 在被接受之前被 handle 拒绝（closing 或资源刷新）时，扫描同样结束本次尝试，不输出尝试日志。

## 扫描流程

`runIdleCompactionSweep()` 在定时器到期时启动一轮扫描，`sweepIdleCompactions()` 执行实际工作。

1. 读取 `preferences.sessionAutomation.idleCompact`；开关关闭时本轮扫描结束。
2. 遍历 `this.workspaces.list()` 返回的全部 Workspace。
3. 每个 Workspace 读取 Session 列表、Session metadata 与委派记录。
4. 按 Session 列表的顺序逐个处理候选 Session，处理函数为 `compactIdleSession()`。
5. 一个 Workspace 处理失败时记录 `[idle-compaction] Sweep failed for Workspace <workspaceId>`，并继续下一个 Workspace。
6. 一个 Session 处理失败时写入进程内失败时间，记录 `[idle-compaction] Session <sessionId> failed`，并继续下一个 Session。

### 已加载的 Session

- 扫描直接使用 runtime registry 中的 handle，就地压缩，压缩后 handle 保持加载。
- 已连接的 client 不阻止该压缩；压缩期间 client 收到与 `/compact` 相同的进度与结果。
- 压缩在 `withRuntimeOperation()` 内执行，`activeOperations` 在压缩期间加 1。

### 未加载的 Session

- 扫描通过 `getOrOpen()` 打开 Session runtime。
- 打开失败时扫描写入进程内失败时间，记录 `[idle-compaction] Could not open Session <sessionId>`，并输出 `outcome` 为 `error` 的尝试日志。
- 打开后 registry 中的 handle 发生变化，或者 handle 进入 closing 时，扫描结束本次尝试。
- 打开后出现已连接 client 时，扫描结束本次尝试，runtime 保持加载。
- 压缩尝试产生 `compacted`、`nothing` 或 `error` 结果之后，扫描通过 `teardownHandle(handle, { closeReason: "Idle compaction" })` 释放扫描打开的 runtime。
- operation 内判定为 `skipped` 时，扫描结束本次尝试，该 runtime 保持加载。
- 释放前扫描检查 handle 仍是 registry 中的对象、没有已连接的 client、没有活动 operation。
- 释放登记在 `evictions` 中，期间到达的打开请求等待该释放结束。
- 压缩开始时 handle 记录在 `idleCompactingHandle`，关闭流程据此中止进行中的压缩。

## 防重复压缩

### 分支检查

- 扫描读取 `sessionManager.getBranch()` 返回的活动分支，找到最后一个 `type` 为 `compaction` 的 entry。
- 该 entry 之后存在 `type` 为 `message` 的 entry 时，扫描执行压缩。
- 该 entry 之后没有 message entry 时，扫描输出 `outcome` 为 `nothing`、`detail` 为 `No messages after the last compaction` 的尝试日志，写入尝试标记，然后结束本次尝试。
- `compaction` entry 之后的 custom entry（压缩耗时记录）与 custom message（项目指令消息）不参与该判断。
- pi 报告 `Nothing to compact (session too small)` 或 `Already compacted` 时，`idleCompactionErrorOutcome()` 把该失败归类为 `nothing`，扫描同样写入尝试标记。

### 尝试标记

- 尝试标记保存在 `<workspace>/.pi-ark/sessions-meta.json`，字段名为 `idleCompactActivityAt`，值为尝试时该 Session 最后一条 message 活动时间的 ISO 字符串。
- 压缩结果为 `compacted` 或 `nothing` 时写入尝试标记。
- 压缩意外失败时不写尝试标记，只写入进程内的失败时间，该 Session 在 30 分钟内不参与候选。
- 压缩追加的 entry 不属于 message 类型，因此 `readSessionList()` 计算的活动时间在压缩前后保持一致。
- 活动时间未变化的 Session 在后续窗口中由文件级过滤跳过；进程重启后从 `sessions-meta.json` 读到同一个标记，同样跳过。
- Session 收到新 message 后活动时间变化，该 Session 重新进入空闲窗口时再次成为候选。
- `normalizeIdleCompactActivityAt()` 接受毫秒数与日期字符串，统一保存为 `new Date(ms).toISOString()`；无法解析的值被丢弃，显式传入 `undefined` 清除该字段。

## 与空闲回收和关闭流程的关系

- 空闲回收的定时器与空闲压缩的定时器都以 60 秒为周期，两者各自用 `unref()` 注册。
- 压缩通过 `withRuntimeOperation()` 执行，该调用把 `activeOperations` 加 1，并刷新 `lastUsedAt`。
- 空闲回收要求 `activeOperations` 为 0，因此压缩期间该 Session 不会被回收。
- 加载中的 Session 在压缩开始时刷新 `lastUsedAt`，空闲回收的时间判定从该时刻重新计算。
- 扫描打开的 Session 在压缩尝试产生结果后由扫描自己释放，释放复用 `teardownHandle()`，与 delete、Workspace close 和空闲回收使用同一个序列。
- `dispose()` 设置 `disposed` 标志，清除空闲回收与空闲压缩的定时器，调用 `idleCompactingHandle.session.abortCompaction()` 中止进行中的压缩，然后等待空闲回收与空闲压缩的扫描任务结束。
- 扫描在每个 Workspace 开始之前与每个 Session 开始之前检查 `disposed`；关闭开始后，扫描结束剩余工作。
- 被中止的压缩输出 `outcome` 为 `error` 的尝试日志，`detail` 为中止原因，不写入尝试标记。
- `dispose()` 在等待扫描之后等待 `evictions` 中的释放，最后遍历 registry 释放全部 handle。

## 设置

### 存储

`preferences.sessionAutomation.idleCompact` 保存在 `PI_ARK_HOME/config.json`：

```json
{
  "preferences": {
    "sessionAutomation": {
      "idleCompact": { "enabled": false, "minutes": 50, "maxMinutes": 59 }
    }
  }
}
```

- `enabled` 控制扫描是否执行。
- `minutes` 是空闲窗口的下界，单位为分钟，默认值来自 `DEFAULT_IDLE_COMPACT_MINUTES`。
- `maxMinutes` 是空闲窗口的上界，单位为分钟，默认值来自 `DEFAULT_IDLE_COMPACT_MAX_MINUTES`。
- `minutes` 与 `maxMinutes` 的取值是 `MIN_IDLE_COMPACT_MINUTES` 到 `MAX_IDLE_COMPACT_MINUTES` 的整数，即 5 到 1440。
- `maxMinutes` 必须大于 `minutes`。

### 归一化

`normalizeSessionAutomationSettings()` 读取已保存的设置：

- `enabled` 不是布尔值时回退到 false。
- `minutes` 不是 5 到 1440 的整数时回退到 50。
- `maxMinutes` 不是 5 到 1440 的整数时回退到 59。
- `minutes` 与 `maxMinutes` 都合法但 `maxMinutes` 不大于 `minutes` 时，空闲窗口整体回退到 50 与 59，归一化结果不产生空窗口。
- 缺少 `idleCompact` 对象时使用默认值。

### 校验

`validateSessionAutomationSettings()` 校验保存请求，失败时返回状态码 400：

| 失败条件 | 错误消息 |
|---|---|
| `idleCompact.enabled` 不是布尔值 | `Automatic compaction of inactive sessions must be on or off` |
| `minutes` 不是 5 到 1440 的整数 | `The idle compaction start must be an integer from 5 to 1440 minutes` |
| `maxMinutes` 不是 5 到 1440 的整数 | `The idle compaction limit must be an integer from 5 to 1440 minutes` |
| `maxMinutes` 不大于 `minutes` | `The idle compaction limit must be greater than its start` |

保存请求必须包含 `autoName`、`autoGroup` 与 `idleCompact` 对象；缺少 `idleCompact` 时返回 400。

### 接口

- `GET /api/settings/session-automation` 返回 `{ settings, defaultPrompt }`，`settings` 是归一化后的 `sessionAutomation`，其中包含 `idleCompact`。
- `PUT /api/settings/session-automation` 校验并保存整个 `sessionAutomation` 对象，返回与 GET 相同的结构。
- `GET /api/settings/preferences` 返回的 `preferences` 同样包含 `sessionAutomation`。
- 保存后的设置对下一轮扫描生效；进行中的扫描使用该轮开始时读取的值。

### 页面

Settings → Agent behavior → Session automation 区块包含以下控件：

- 开关 `Compact inactive Sessions`，默认关闭。
- 开关说明：`Pi-Ark compacts the Session when it has been inactive for at least Inactive time before compaction and less than Upper limit for inactive time. Compaction runs as background work, including for Sessions that are not open in the browser.`
- 字段 `Inactive time before compaction`，默认显示 50。
- 字段 `Upper limit for inactive time`，默认显示 59。
- 字段提示分别说明取值范围 5 到 1440 分钟、默认值以及取值之间的大小关系。
- 区块说明列出 Model generated titles、session grouping 与 idle compaction of inactive Sessions。

输入框类型为 `number`，`min` 为 5，`max` 为 1440，`step` 为 1。

字段在 `blur` 时提交，按 Enter 触发 `blur`。

- 合法且与已保存值相同时，页面只整理输入框的显示文本，不发送请求。
- 合法且与已保存值不同时，页面立即保存，成功提示为 `Idle compaction time saved.` 或 `Idle compaction upper limit saved.`。
- 不是整数或超出 5 到 1440 时，页面显示 `Enter a whole number of minutes from 5 to 1440.`，并把输入框恢复为已保存的值。
- 下界输入大于等于上界时，页面显示 `The value must be less than Upper limit for inactive time (<maxMinutes> minutes).`，并把输入框恢复为已保存的值。
- 上界输入小于等于下界时，页面显示 `The value must be greater than Inactive time before compaction (<minutes> minutes).`，并把输入框恢复为已保存的值。

开关切换后立即保存，成功提示为 `Idle compaction enabled.` 或 `Idle compaction disabled.`。

保存期间输入框不可操作，开关仍然可以点击；开关关闭时输入框仍然可以编辑。

每次保存都发送完整的 `sessionAutomation` 对象，服务器返回的设置重新填入页面。

## 日志

每轮扫描为每次尝试输出以 `[idle-compaction]` 开头的结构化日志，内容是 JSON：

| 字段 | 内容 |
|---|---|
| `workspaceId` | Workspace 标识 |
| `sessionId` | Session 标识 |
| `idleMs` | 尝试时的空闲时间，单位为毫秒 |
| `outcome` | `compacted`、`nothing` 或 `error` |
| `detail` | 可选，失败原因或 `nothing` 的说明 |
| `tokensBefore` | 可选，压缩前的 token 数量，来自 `CompactionResult` |
| `estimatedTokensAfter` | 可选，压缩后的估算 token 数量，来自 `CompactionResult` |

`tokensBefore` 与 `estimatedTokensAfter` 只在对应值为数字时输出，`compacted` 的日志通常包含它们。

以下情况输出 warning：

- 整轮扫描抛出错误：`[idle-compaction] Sweep failed`。
- 一个 Workspace 处理失败：`[idle-compaction] Sweep failed for Workspace <workspaceId>`。
- 一个 Session 处理失败：`[idle-compaction] Session <sessionId> failed`。
- 打开 Session 失败：`[idle-compaction] Could not open Session <sessionId>`。
- 写入尝试标记失败：`[idle-compaction] Could not record the attempt for <sessionId>`。
- 释放 runtime 失败：`[idle-compaction] Release failed for <sessionId>`。
- 关闭流程中止压缩失败：`[idle-compaction] Abort on shutdown failed`。

打开 Session 失败时同时输出 `outcome` 为 `error` 的尝试日志，该次尝试在日志中同时产生 warning 与尝试记录。

## 行为检查

`scripts/check-session-idle-compaction.ts` 列在 `npm run check:behavior` 中，位置在 `scripts/check-session-automation.ts` 之后。

该脚本覆盖以下行为：

1. 默认值、逐字段归一化、空闲窗口整体回退与校验消息，包含状态码 400。
2. 时间窗口的下界包含、上界不包含，以及上下界相邻的毫秒位置。
3. 每个跳过条件单独使 `shouldIdleCompactSession()` 返回 false。
4. 尝试标记的比较与显式清除。
5. 候选过滤：空 Session、已归档 Session、Subagent Session、窗口之外的活动时间、失败等待期内与等待期结束后的 Session。
6. 活动时间变化后 Session 重新成为候选。
7. pi 的 `Nothing to compact (session too small)` 与 `Already compacted` 归类为 `nothing`。
8. 未加载的 Session 由扫描打开、压缩并释放，日志包含 token 字段，尝试标记等于尝试时的活动时间。
9. 未变化的 Session 在下一轮扫描中不被打开，也不输出日志。
10. 清除尝试标记后，分支检查把该 Session 记为 `nothing` 并写入尝试标记。
11. 空闲时间超过上限的 Session 保持原状。
12. 已加载且已连接 client 的 Session 就地压缩，runtime 保持加载。
13. 开关关闭时扫描不执行任何操作。
14. 关闭流程中止进行中的压缩，该次尝试记为 `error` 且不写尝试标记。
15. `dispose()` 之后扫描不执行任何操作。

该脚本使用真实 `AgentService`、临时 Workspace 与受控模型响应，压缩摘要由夹具模型生成，不发起网络请求。

## 文档同步

实现与后续改动同步更新以下文档：

- `docs/architecture.md`：`session-idle-compaction.ts` 模块、Session automation 的空闲压缩小节、`sessions-meta.json` 的 `idleCompactActivityAt` 字段、设置存储说明与 Session automation 接口。
- `docs/product-and-interaction.md`：Agent behavior 的类别说明、Session automation 区块与 Session activity 的压缩进度。
- `docs/user-guide.md`：开启开关、配置空闲窗口与错过窗口的行为。
- `docs/index.md` 与 `AGENTS.md`：文档索引与文档职责。
