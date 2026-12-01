# 交互式提问工具

本文档描述 Pi-Ark 的交互式提问能力：Agent 通过工具向用户提出带选项的问题，用户在会话里作答或放弃，答案回到 Agent 的上下文。文档按当前实现编写，涉及 `apps/server/src/questions.ts`、`apps/server/src/agent-tools/question.ts`、`apps/server/src/agents.ts`、`apps/web/src/components/QuestionCard.tsx`、`apps/web/src/components/BackgroundQuestions.tsx` 和 `apps/web/src/components/Chat.tsx`。

## 工具接口

Agent 有两个提问工具，参数结构相同，一次调用是一个问题组。

| 工具 | 返回时机 | 用途 |
|---|---|---|
| `question` | 用户作答或放弃后返回 | 后续动作依赖答案 |
| `question_background` | 调用后立即返回 | 答案不影响当前正在做的工作 |

参数是 `questions` 数组，每个元素包含以下字段：

- `header`：界面上的短标题，可选。
- `question`：完整问句，必填。
- `options`：选项列表，每项包含 `label` 与可选的 `description`。
- `multiSelect`：是否允许选择多个选项，默认为单选。
- `allowCustom`：是否允许自由输入，默认允许。

工具不接受超时字段。参数规范化会丢弃空问句、没有选项的问题和重复的选项标签，一个问题组最多保留 8 个问题，每个问题最多保留 12 个选项。

`question` 的返回结果是 `{"status":"answered","answers":[{"index":0,"selected":["Summary"],"custom":""}]}`，或者 `{"status":"unanswered","reason":"...","answers":[]}`。`reason` 取值包括 `dismissed`（用户点击 Unanswered）、`user_prompt`（用户直接发送了新 message）、`aborted`（运行被停止）、`rollback`（会话回滚）、`deleted`（会话被删除）。

`question_background` 的返回结果是 `{"status":"pending","token":"Q3"}`。`token` 是会话内的短编号，供后续答案消息引用问题。后台问题不再互相替代，可以同时保留多个问题组。

## 回答与放弃的通道

Session 正在等待 `question` 时，答案写入该工具调用的 tool result，Agent 循环在该工具返回后继续。

`question_background` 的答案无法追加成第二个 tool result，因为 tool result 与 tool call 一一对应。答案作为一条 user message 投递，文本由 `formatOutcomeMessage()` 生成：

```text
[问题回答] Q3 「输出格式」请选择输出格式 → Summary；自由输入：按季度拆分
```

文本包含问题编号、问题原文和选项标签，因此即使原始提问已经被压缩，Agent 仍然能读懂答案。投递使用 `session.prompt(..., { streamingBehavior: "steer" })`：Session 空闲时立即开始新一轮推理；Session 正在运行时作为 steering message 排入队列，在当前回合的工具调用结束后、下一次 LLM 调用之前生效，并排在用户的 Follow-up 消息之前。

用户关闭后台问题时，Server 只移除待答状态，不向 Agent 发送消息。关闭结果写入 `pi-ark.question-state` custom entry，`data` 包含 `toolCallId`、`token`、`status`、`reason` 和 `answers`。custom entry 不进入模型上下文，也不显示在会话中。答案投递失败时，Server 写入一条 `status` 为 `pending` 的 custom entry，把问题放回待答面板，并把 Session 标记为 error。

## 状态推导

阻塞问题的状态由会话消息推导，后台问题的待答状态保存在 Session runtime，服务重启与会话分支不需要独立的状态存储。推导规则如下：

- assistant message 中工具名为提问工具且带 `id` 的 toolCall 建立问题组，模式由工具名决定。
- 带 `pending` 结果的 toolResult 把编号写入问题组。
- 带 `answered` 或 `unanswered` 结果的 toolResult 结算阻塞问题组。
- 以 `[问题回答] Q3` 开头的 user message 把对应编号的后台问题组结算为 `answered`。
- `pi-ark.question-answer` custom message 按编号结算旧版本写入的后台问题组。
- `pi-ark.question-state` custom entry 记录用户关闭后台问题的状态，按最新一条 entry 判断；`status` 为 `pending` 的 entry 表示问题重新打开。

Snapshot 的 `questions` 只包含阻塞问题组，用于会话中的问题卡片。待答的后台问题通过 `backgroundQuestions` 暴露，内容为 Session runtime 的 pending 集合。

会话回滚到答案之前时，答案消息随分支消失，Server 重新从剩余消息恢复后台问题。关闭产生的 `pi-ark.question-state` entry 也随分支消失时，同一规则恢复问题。阻塞问题的待答状态由「存在 toolCall、没有对应 toolResult」直接推出。

进程在一次阻塞提问期间终止时，会话文件会留下没有结果的 toolCall。Server 在创建 Session 时补写一条 `unanswered`、`reason` 为 `aborted` 的 tool result，使后续模型请求的消息顺序保持完整。

## 循环行为

- 后台问题可以同时保留多个，新增问题组不再结算旧的后台问题。
- 用户发送新 message、Stop、会话回滚只结算阻塞问题。后台问题保持待答，用户仍可在 Composer 面板作答。
- 会话删除结算全部问题。
- 回滚在结算阻塞问题后中止仍在运行的回合，等待 Session 空闲再执行回滚。
- 阻塞问题在工具执行期间监听中止信号。信号中止时该工具返回 `unanswered`，因此 End Session 的运行不会留下悬挂的工具调用。
- 未结算的阻塞问题存在时，Session runtime 状态带上 `waitingForAnswer`，Session 仍处于 running。后台问题不计入 `waitingForAnswer`。

## 子会话转交

子 Session 不注册 `question` 与 `question_background`。子 Session 的系统说明要求子 Agent 在需要用户决策时结束任务，并在结果中给出 `Needs user decision` 段落，列出问题、候选选项和需要决策的原因。

父 Agent 收到该结果后，在自己的 Session 里调用提问工具。用户作答后，父 Agent 把答案作为新任务发送给同一个子 Session。用户交互只发生在父 Session，子 Session 页面不渲染问题卡片。

## 接口

HTTP routes 为答案与放弃提供直接入口：

| Method 与 path | 行为 |
|---|---|
| `POST /api/workspaces/:workspaceId/sessions/:sessionId/questions/:toolCallId/answer` | 提交 `answers` 数组 |
| `POST /api/workspaces/:workspaceId/sessions/:sessionId/questions/:toolCallId/dismiss` | 放弃整组；后台问题只关闭面板卡片，不通知 Agent |

Agent WebSocket 支持两条命令：`answer-question`（带 `toolCallId` 与 `answers`）与 `dismiss-question`（带 `toolCallId`）。问题已结算时返回 409。

Snapshot 包含 `questions`（阻塞问题组）、`backgroundQuestions`（待答的后台问题组）和 `waitingForAnswer`；`waitingForAnswer` 只表示阻塞问题。Session status 响应同样包含 `waitingForAnswer`。

## 界面

阻塞问题卡片替换普通 tool row，显示在发起提问的 assistant message 中：

- 卡片 header 显示提问图标、标题、`Answer to continue`，以及 `Waiting`、`Answered` 或 `Unanswered` 状态。
- 待答时逐个显示问题与选项。每个问题带序号，选项使用按钮，在整行宽度内单列竖排；单选点击后替换选择，多选可以叠加；每个问题默认提供自由输入行。
- 卡片底部左侧显示已答数量与总数（形如 `1 of 3 answered`），右侧提供 `Unanswered` 与 `Submit answers`。整组至少有一项作答时才能提交。
- 已结算的卡片只显示问题与最终答案；放弃时显示放弃原因。
- 卡片使用 `--fs-*` 字号变量，与 Appearance 中的字号倍率一起缩放。

后台问题不进入会话流。会话中不显示后台问题的 tool call、tool result 或问题卡片，待答问题显示在 Composer 顶部的问题面板中：

- 面板默认折叠为一行，标题行显示 `Questions`、待答数量、第一条问题预览与展开箭头，右侧保留 `Close all`。点击标题行展开卡片，再点一次收起；收起状态仍可直接关闭全部问题。
- 展开后每个问题组显示为一张卡片，标题带编号（形如 `Q3 · Question`），副标题为 `Answer when you have time`；卡片内容与阻塞问题相同。
- 卡片底部提供 `Close` 与 `Send answer`；卡片 header 还提供关闭图标。关闭只移除该问题，不通知 Agent。
- 多张卡片在展开后的面板内纵向排列，超出高度时面板内部滚动。
- 提交后卡片立即从面板消失。Session 正在运行时，答案先显示在 Queue 中，标记为 Steering；随后作为 steering user message 显示在当前 Run 的折叠区域内，并带 `Steering` 标签。Session 空闲时，答案立即作为 user message 进入会话。两种情况下答案消息都以 `[问题回答] Q3` 开头。

## 检查

`scripts/check-questions.ts` 覆盖参数规范化、答案解析、状态推导、结算 entry 与回答文本。`scripts/check-question-loop.ts` 覆盖后台问题作为 user message 投递、多问题并存、关闭、Stop 后保留以及重新打开 Session 后的恢复。
