# Pi-Ark 功能与交互设计

## 产品定位

Pi-Ark 是面向个人或受控团队环境的 pi coding agent Web UI。服务端维护允许访问的 Workspace registry，浏览器在一个界面中完成 Agent 对话、文件阅读、命令行操作和配置管理。

原生安装包覆盖 Linux x64/arm64、macOS Intel x64/Apple Silicon arm64 和 Windows x64。macOS 与 Windows 默认安装到当前用户的应用目录，Linux 默认使用专用 service account 与 systemd，也可选择 portable。Portable 的 `start` 在后台运行，关闭启动终端后服务继续运行；稳定 CLI 提供 start、stop、restart、status 与 logs，`serve` 用于前台运行。

每个 Session 固定归属于一个 Workspace。Agent tools、Files 和 Terminal 都以该 Workspace 的绝对目录为工作范围。

## 设计原则

- Workspace 是文件与 Session 的组织范围；设置由 Global 统一管理。
- Provider 凭证、默认 model 和服务外观属于 Global scope。
- Session 可以覆盖当前对话使用的 model 和 thinking level，同时保留 Global default。
- 破坏性操作使用确认对话框，并明确说明将保留或删除的数据。
- 长内容和工具执行过程逐层折叠，最终回答与重要状态保持可见。
- URL 保存当前页面、Workspace、Session 和目标 Message ID，使浏览器刷新和分享链接可以恢复位置。
- 同一个 hostname 可以通过不同的 base path 提供多个实例；每个实例拥有独立的 Global settings、provider credentials 和登录状态。登录状态保存在实例的 Global data，服务重启后浏览器已有登录继续有效。
- 多个实例可以共享 Workspace `.pi-ark` state；用户在同一时刻从一个实例操作指定的 Session。
- 所有列表、选择器、对话框和确认操作使用 Pi-Ark 组件，并保持一致的紧凑尺寸。

## 信息架构

登录后的应用由侧栏和主内容区组成。

侧栏包含以下区域：

1. Workspaces：选择、添加、重命名和关闭 Workspace。
2. 页面导航：Agent、Files、Terminal 和 Settings。
3. Sessions：提供 Notebook 和 Memory 快捷入口及 Session 列表。标题栏提供归档 Session 切换、内部链接、新增 Session group 和新建 Session。

主内容区根据当前页面展示对应功能。URL query 保存页面与选择状态；Session 和 message 也可以使用 `pi-ark://` 内部链接定位。

## Workspace

### 添加 Workspace

用户通过 Workspaces 标题旁的加号打开 Add workspace 对话框。目录必须是服务端已经存在、服务账号可以访问的绝对目录。目录输入会请求服务端建议，并允许用户设置显示名称。

添加成功后，Pi-Ark 将 Workspace 写入 Global registry，创建 `<workspace>/.pi-ark/` 状态目录，并切换到新 Workspace。

Workspace 行右侧在存在运行中的 Session 时显示带圈数字，例如 ① 表示该 Workspace 有 1 个 Session 正在运行，② 表示 2 个；带圈数字使用弱化文字颜色，没有底色和边框，数量为 0 时不显示。Appearance 中的 Working session count 关闭后，该数字在侧栏隐藏。

### 调整顺序、重命名与关闭

操作菜单中的 Move up 与 Move down 把该 Workspace 与相邻条目交换位置。新的顺序写入 Global registry，并在侧栏立即显示；刷新页面或换一个浏览器后顺序保持。列表第一个条目的 Move up 和最后一个条目的 Move down 显示为不可用。

Rename 只修改侧栏显示名称。Workspace ID 和目录路径保持不变。

Close 从 Global registry 中取消注册。确认对话框明确显示 Workspace 名称和路径；项目文件、附件和 Session 继续保留在服务器目录中。关闭 Workspace 时，Server 释放该 Workspace 的 Terminal 进程和输出，浏览器释放对应的 Terminal 页面。

### 空 Workspace 状态

Registry 为空时，主内容区显示 No open workspace，并提供 Add workspace 操作。Settings 的 Global 页面仍然可用。

## Session 管理

### Session 列表

Session 标题优先使用用户设置的名称，其次使用首条 user message。开启自动标题后，普通 Session 在第 1、第 2、第 3 个 turn 结束时由模型生成标题，后一次的标题覆盖前一次。用户手动改过标题的 Session 不再自动改名，Subagent Session 与 Fork 出来的 Session 不参与自动标题。每个 Session 使用单行 row，标题在可用宽度内省略；列表不直接显示日期，悬停 Session row 时通过原生 tooltip 显示 `Last Updated: xxxx-xx-xx xx:xx:xx`。置顶 Session 额外显示 Pin 图标。

Session row 的右侧状态区域使用以下优先级：Agent 正在运行时显示 warning color spinner；最近一次 Agent run 以 error 结束时显示 danger color 感叹号；Session 处于 Ready 且有尚未查看的输出时显示绿色 unread dot。Running 和 Error 期间暂时隐藏 unread dot，未查看的输出记录继续保留，回到 Ready 后恢复对应的提示。在可见的 Agent 页面查看对应 Session 后，当前浏览器确认当时的更新序号并清除 unread dot。较旧的状态响应会保留已经确认的查看进度。Error 状态持续到下一次 Agent run 更新状态。Server process 提供当前运行状态。已查看记录保存在当前浏览器中，刷新网页后仍使用该进度判断后续输出。

Session 存在待答的阻塞问题时，Session row 显示提问图标；后台问题不改变 Session 列表状态。

每个 Session 提供以下操作：

- Rename：修改 Session 标题。保存后会话标题与左侧列表立即更新，Agent 正在运行时也可以修改。
- Copy session link：复制 `pi-ark://` 内部链接。
- Manage groups：将 Session 同时分配到多个 group。
- Pin 或 Unpin：调整活跃 Session 的置顶状态。
- Archive 或 Restore：在活跃区域和 Archived 区域之间移动 Session。
- Delete：确认后删除 pi JSONL、Session metadata 和对应附件目录。

### Session group

Sessions 标题栏右侧依次显示 Show archived sessions、Open Pi-Ark session link、New session group 和 New session 四个图标按钮。用户可以创建、重命名和删除 group，并通过 group 菜单的 Move up 与 Move down 调整 group 在侧栏中的顺序；位于首位的 group 的 Move up 与位于末位的 group 的 Move down 不可操作。一个 Session 可以出现在多个 group 中；未分配 group 的 Session 显示在 Ungrouped。开启自动分组后，未分组的普通 Session 在第 1、第 2、第 3 个 turn 结束时由模型判断能否归入已有的 group；没有合适的 group 时保持未分组，已有 group 时自动归入其中一个。删除 group 会移除 group 本身及 Session 的对应关联，不会删除 Session。

### Workspace Notebook

Session 列表上方并列显示 Notebook 和 Memory。两个快捷入口在选中时保留虚线边框，通过背景、文字和边框颜色标识选中状态，省去左侧的绿色描边。打开 Notebook 后，主内容区显示当前 Workspace 的纯文本 Markdown 笔记编辑器；输入停止约 300 ms 后自动保存，离开输入框或页面时立即提交尚未保存的内容。Header 显示 Loading notes、Saving、Saved 或 Save failed。每个 Workspace 使用独立的 `.pi-ark/notebook.md`，再次打开 Notebook 时恢复保存内容。

### Workspace Memory

**Memory** 展示当前 Workspace 的长期经验。页面使用紧凑的页头，条目卡片通过字号和间距区分标题、摘要及元数据，便于查看类型、状态和来源。页头单独提供 **Memory settings** 按钮，点击后进入 [Settings → Memory](#memory) 并选中当前 Workspace。列表保留搜索与筛选（类型、状态），并提供条目编辑、置顶、复核、归档、删除和导出。编辑框的 **Review after** 按 `yyyy/mm/dd` 输入，字段下方说明到期后条目显示 **Needs review** 并保留在 Memory 中。Notebook 里选中文本会显示 **Save to Memory**。点击后进入预填正文的草稿，用户保存后才添加条目。

主 Session 的 Agent 可以提出保存建议。聊天的工具结果显示 **Review memory**，点击后进入建议审阅。Memory 页也列出仍待确认的建议。用户可查看来源、修改内容、驳回建议，或选择新建条目与更新现有条目。来自历史分支的建议要确认已复核来源。普通工具结果展示读取记录；切换 Workspace 后显示该 Workspace 的独立列表。

### 新建与选择

新建 Session 后，应用切换到 Agent 页面并打开新 Session。尚未发送 message 的 Session 不进入侧栏列表；发送首条 message 后，该 Session 立即出现在侧栏列表，标题使用这条 message 的文本。在未发送状态切换到别的 Session 或 Workspace 后，再次点击 New session 会回到这个未发送的 Session，Composer 中尚未发送的内容随之恢复。切换 Workspace 时，应用优先恢复 URL 指定的 Session，其次恢复该 Workspace 上次查看的 Session，最后选择第一个未归档的普通 Session，并把选中的 Session 写回 URL。首次加载某个 Workspace 且浏览器没有缓存时，Session 列表加载期间主内容区显示 Loading sessions，侧栏不显示其他 Workspace 的 Session。同一浏览器再次打开该 Workspace 时，侧栏先显示缓存列表，Server 返回后替换。侧栏的 Session 列表展示普通 Session，subagent 通过会话状态栏的列表与内部链接进入。

## Agent conversation

### 加载状态

首次打开 Session 且浏览器没有缓存时，WebSocket 建立后页面继续显示 Loading conversation。首个 snapshot 到达前，欢迎内容和 composer 保持隐藏，Session 相关的 header controls 保持 disabled。进度条采用 indeterminate 样式，因为服务端不提供百分比。

浏览器使用 IndexedDB 保存最近 50 个 Session 的 snapshot、Session UI state 和每个 Workspace 的 Session 列表，并按 Pi-Ark 实例与登录账号隔离。刷新页面或切换 Workspace 时，Session 列表立即使用缓存渲染，同时向 Server 请求最新列表。正在 running 的 Session 在后台保持一条只接收 snapshot 的连接，Server 每次产生权威 snapshot 时更新这些 Session 的缓存 conversation。切回这些 Session 时，页面立即显示缓存 conversation 和 controls，状态显示 Refreshing conversation，并在后台连接 Server；权威 snapshot 到达后替换缓存内容。UI state 恢复 composer 中尚未发送的 text、attachments，以及 Running、Tool、Reasoning、Compact 和 Message Info 的展开或折叠状态。浏览器刷新后继续使用同一 cache。Settings → Maintenance 的 Browser cache 显示这些缓存占用的存储大小，并提供 Clear browser cache；清理删除当前实例与账号的缓存，Session history 与 Settings 保持不变。切换 Session 时，旧 WebSocket 的后续事件不会更新新 Session。

Server 初始 snapshot 默认只包含最新约 100 条 messages，并提供完整 projection 的全局 offset 和总数。顶部 Show earlier messages 每次请求 Server 将当前 client 的 display window 向前扩展一页，直至显示完整活动 branch。

### 空 Session 与运行状态

没有 message 的 Session 显示欢迎内容和 composer。发送 message 后，user message 通过流式 event 立即进入 conversation；Server 在 message 持久化完成后发送权威 snapshot。会话状态栏左侧依次显示标题、编辑标题按钮和状态；标题组不占用剩余空间；标题使用实际文字宽度并受当前 max-width 限制，编辑按钮紧跟标题。右侧只显示 context 百分比数字和 Session information。复制 Session URL 与 conversation width 选项位于 Session information panel。状态在连接、加载、重连、工作、运行工具和就绪之间变化。会话连接中断后，状态显示 `Reconnecting…`，页面按 500 ms 起步、逐次翻倍、上限 10 秒的间隔自动重连，成功后显示最新的 conversation 内容，composer 草稿和阅读位置保持原样。Server 以 1008 关闭连接并拒绝重连时，状态显示 `Disconnected`；`Disconnected` 和其他错误状态使用完整红灯，并增加红色系底色和边框；移动端只省略过长的状态文字，不裁切红灯。移动端 Chat 主列始终限制在 viewport 内，header、conversation、sticky User row、Running 和 composer 不产生页面横向溢出。存在等待作答的问题时，状态显示 `Waiting for answer`；存在等待审批的删除命令时，状态显示 `Waiting for approval`。

通过 steering 投递的 user prompt 属于当前 AI run，不开始新的 turn。该 User 块显示在当前 Run 的折叠区域内，并带 `Steering` 标签；它保留 User header、message link copy、sticky User 与可用的 Rollback。Run 完成后折叠该区域，展开后仍可查看 steering prompt。steering prompt 不会让上一段输出显示 `Response interrupted`；真正的运行中断仍显示该提示。

每个 turn 的 User 内容显示为一条独立的全宽色带，并保留用户头像、`User` 标签、短 Message ID、内部链接与 Rollback。User 色带使用与 conversation 和 AI feed 有区分的 theme background，只有上、下 separator，没有左右 border、圆角或阴影；色带延伸到当前 conversation 内容列的左右边界。上下 separator 的外侧保留更大的垂直间距。色带内部使用非对称 padding，其中左侧和上侧的留白大于右侧和下侧。Ark Dark、Graphite、Midnight、Paper 和 Snow 分别使用与自身背景和 AI accent 协调的 User palette；User accent 与 AI accent 保持可区分。User 与 AI 的头像和名称都使用更大的尺寸。该轮 AI response 只在开头显示一次 AI 头像和 `AI` 标签，后续 text、image、reasoning、tool 与 Compact items 按原始顺序连续排列。User 与 AI 的角色头像只占用 header 行，后续 feed 内容继续使用 conversation 的完整宽度。

正在执行的 turn 将 commentary、tool call 和 tool result 放入带 Running 状态和工具消息数量的 run collapse。没有该 Session 的已保存 disclosure 状态时，Running 默认展开，最新的非工具 assistant output 保持可见。Agent settled 后，该 run collapse 自动折叠并显示用时和工具消息数量，最后一条非工具内容保持展开。用户随后手动改变的折叠状态在 Session 切换后恢复。

Agent settled 且缺少最后一条非工具内容的历史 turn 在 run collapse 后显示紧凑的 Response interrupted warning。该 turn 因 provider error 结束时，warning 在标题下方显示 Session 保存的 errorMessage；内容为空的失败 assistant message 在 AI 标题下显示同一错误，而不是空白回复。Automatic retry 进行期间，conversation 底部显示带 attempt 和错误原因的 Retrying warning，retry 完成后清除。运行结束后，Session status 为 error 时，chat header 的状态显示 Error，并在 tooltip 中给出保存的错误原因。

### 项目指令卡片

Pi-Ark 在 Session 消息方式下把项目指令作为一条消息放在 Session 中。这条消息不显示为 User 色带，没有头像、角色标签、消息操作、Rollback 与 fork 入口，用户不能在会话中撤回、编辑或改写它。会话中显示为一条低存在感的折叠行：文件图标、`Project instructions added to this session` 与字符数。项目指令文件通过 system prompt 交付时，会话中没有这条折叠行。

折叠行默认收起，展开后在等宽文本块中显示实际发送给模型的完整文本，文本超过高度上限时在块内滚动。卡片使用比 User 色带更弱的边框与背景，permalink 指向这条消息时只加深卡片边框。对话分段不把这条消息当作 User turn 边界，也不把它归入 User 色带；会话开头的这条消息作为独立段落显示，资源重载与压缩后追加的副本位于对应的 AI response 段内。

### 工具展示

Conversation renderer 将内容投影为 text 与 tool 两类 feed items。Text item 包含普通文字、图片和 reasoning，并直接显示在连续 feed 中；reasoning 使用较小字号和与普通 text 一致的行高。Global Hide reasoning 启用后，conversation 隐藏 reasoning disclosure 和内容，同时保留 Session history 中的原始 reasoning。含普通 text 或 image 的 assistant source message 在末尾显示操作行：已完成的 message 默认显示 Copy Markdown、Fork session 和 Info，流式 message 显示 Info。操作行的左侧显示该消息的时间，格式为 `YYYY-MM-DD HH:mm:ss`，使用浏览器所在的时区；操作按钮保留在右侧。只包含 reasoning 和 toolCall 的 message 不显示该操作行。Info 控制的信息栏默认折叠，展开后显示 source Message ID、内部链接、model、context 和 input/output token；流式 message 只显示当前可用的信息。

每个 tool call 与对应 tool result 合并为一行 tool item。工具 logo 位于折叠框的 summary 内，后面依次显示工具名称、实际摘要和状态；展开内容与折叠框左边界对齐。直接调用 MCP 工具时显示 `mcp - 工具名`。通过 `codemode` 调用工具时，标题按调用开始的顺序显示工具名，例如 `[codemode] edit | read | mcp@web_search_exa | read`。重复调用保留各自的位置。缺少工具调用记录时，标题显示 `[codemode]`。列表过长时，展开工具调用条即可查看完整标题。Completed 使用中性色；Running 使用 warning color，Failed 使用 danger color，Result 使用 info color，Saved 使用 saved color。状态颜色作用于同一层折叠框的 border、logo 和状态文字，Running 不增加外层背景或包围框。Tool permalink target 使用折叠框内侧的 accent 标识，不改变 row 的外部尺寸。所有 themes 都将大 Run group 与内部 Tool row 分成两层 palette：Run group 使用 theme tint，Tool row 和 Reasoning 使用更亮、更中性的 surface。Paper 的 Run group 使用低饱和 sage-gray tint，Tool row 使用浅白色；其他 themes 使用相同的外层 tint、内层 neutral 逻辑。bash 优先显示 command，文件工具优先显示 path，其他工具显示 query、pattern、URL、紧凑 arguments 或 result 文本。连续 tool items 使用紧凑的内部上下间距和行间距。

Tool item 在没有已保存 disclosure 状态时默认关闭；active Running 默认展开时，正在 Running 的 tool item 和已完成的最新 tool item 都保持关闭，用户仍可手动展开。切换 Session 后，页面恢复用户对 Tool、Reasoning、Compact 和 Message Info 的展开状态。已完成 tool item 的 message permalink target 在页面打开时展开对应 Run、Tool 和 tool group，即使此前保存了折叠状态；用户可以随后手动折叠。展开后第一行显示 Call/Result 的消息 link 按钮，整段文字与图标区域都可以复制对应的 `pi-ark://` link；tooltip 在页面浮层中显示，下面按 Arguments 和 Result 显示参数与文字或图片结果。Arguments 不显示整段 JSON；每个 key 使用更深一层的 heading 样式，value 在下一行，嵌套 object/array 使用缩进文本，空 arguments 显示 `No arguments`。展开内容的底部左侧显示最后的时间，格式为 `YYYY-MM-DD HH:mm:ss`，使用浏览器所在的时区；已有结果时采用配对的 tool result 时间，等待结果期间采用 tool call 所在消息的时间。错误结果显示 Failed 状态和错误颜色。

连续的工具调用按可见内容分组，默认保留最后 3 个 tool call；较早的调用通过 `show more tool calls (N)` 与 `show fewer tool calls` 展开或折叠，N 是被折叠调用的数量。一个 message 中的多个调用分别计数。Hide reasoning 开启后，分组会跳过隐藏的 thinking block，包括只包含 thinking 的独立 message，因此这些内容前后的连续调用归入同一分组。可见的 Reasoning、普通正文、图片、Compact、branch summary 和独立结果继续中断分组，含普通正文或图片的 message 保持原有显示。分组保留原始 message 与 permalink，展开状态随 Session UI cache 保留，较早调用的 permalink target 会在首次访问时展开对应分组。

`subagent` tool 按任务渲染卡片，一次委派的每个任务各占一张卡片，卡片使用普通 tool row 2 倍的最小高度。卡片第一行的分支 logo、`subagent` 文字、任务标题与该任务的状态组成打开子会话的链接，链接到该任务的子 Session；第一行右侧的展开按钮切换这张卡片的工具输入与结果。任务一旦开始运行，卡片第一行在任务标题与状态之间显示本地的启动时刻（`HH:MM:SS`）与已运行时长，例如 `10:23:45 · 72s`；启动时刻的 `title` 给出完整的本地日期与时间。运行中的卡片每秒更新一次时长，任务以 `completed`、`failed`、`cancelled` 或 `interrupted` 结束后改用结束时刻与启动时刻的差值，时长停止变化。尚未开始的任务（例如 `queued`）不显示这两项。视口宽度不超过 360 px 时，卡片保留时长并省略启动时刻，状态与展开按钮继续留在行内。子会话链接尚未到达时，第一行显示为普通行，展开按钮照常可用。`subagent` tool 独立于连续 tool call 的分组显示。包含 `subagent` 调用的 message 中断前后普通调用的连续分组，同一 message 中的混合调用按原顺序保留，同一 message 中的多个 `subagent` 调用各自显示一张卡片。

Compact 的收起高度为普通 tool row 的 3 倍。收起时显示 Duration、Before、After、System prompt、Summary、Retained 和 Saved；After 与各组成的 token 用量使用 pi SDK 估算，并以 `≈` 标记。展开后显示 source Message ID、内部链接、压缩触发原因、生成摘要的 input/output token 用量，以及 pi 保存的 Markdown summary。耗时来自 Server 对后续压缩事件的记录。历史字段使用已有记录展示，空字段显示 `—`；System prompt 尚未记录时，After 显示已知部分并附加 `+ system`。compact 前的原始会话继续通过 earlier message 分页展示。

页面不再展示短 Message ID；User header、sticky User 与 source link 通过 aria-label 标识对应消息。Tool call message 与 tool result message 继续保留各自的 source entry ID 和 permalink anchor。Permalink 指向其中任一 source message 时，外层 run collapse 和对应 tool item 自动展开。

### Agent 提问

Agent 可以通过提问工具向用户提交一个带选项的问题组。阻塞问题以卡片形式显示在发起提问的 assistant message 中，替换普通 tool row；后台问题显示在 Composer 顶部的问题面板中，不进入会话流。

- 阻塞卡片 header 显示提问图标、`Question` 标题、副标题 `Answer to continue`，以及 `Waiting`、`Answered`、`Unanswered` 状态。
- 待答卡片逐个显示问题：可选的 header、问句、选项按钮和自由输入行。单选点击后替换选择，多选可以叠加；选项可以带描述。一组问题全部列在卡片里，选项在整行宽度内单列竖排。每个问题带序号，卡片底部显示已答数量与总数。
- 卡片底部提供 `Unanswered` 与 `Submit answers`。整组至少有一个选项或自由输入时才能提交，提交期间按钮显示 Sending。全部问题已答时，已答数量使用就绪色。
- 已答卡片显示最终选择与自由输入，放弃卡片显示放弃原因，两者都不再响应点击。
- 阻塞提问等待作答时，header status 显示 `Waiting for answer`；Session 列表中对应的 Session 显示提问图标。
- 用户直接发送新 message 时，未作答的阻塞问题被记为 Unanswered，新 message 按当前运行状态发送或进入 Follow-up Queue。

后台问题在 Composer 顶部显示为独立面板，会话继续运行。

- 面板默认折叠为一行，显示 `Questions`、待答数量、第一条问题预览与展开箭头，右侧保留 `Close all`。点击标题行展开完整卡片，再点一次收起；收起状态仍可直接关闭全部问题。
- 展开后每张卡片显示编号（形如 `Q3 · Question`）、副标题 `Answer when you have time`、问题与选项。卡片底部提供 `Close` 与 `Send answer`，header 提供关闭图标；多张卡片纵向排列，超出高度时面板内部滚动。
- 提交后卡片立即消失。Session 正在运行时，答案先进入 Queue 并标记为 Steering，在当前回合的工具调用结束后生效，排在 Follow-up 消息之前；Session 空闲时，答案立即作为 user message 进入会话。答案消息以 `[问题回答] Q3` 开头。
- 关闭只移除该问题，Agent 不会收到取消通知；新 message、Stop 和会话回滚都保留后台问题。

问题卡片使用 `--fs-*` 字号变量，与 Appearance 中的整体字号倍率一起缩放。

### 删除指令审批

Agent 的 `bash` 命令包含删除文件的命令时，Pi-Ark 按有效审批规则处理。Settings → Agent behavior 的 Command approval 卡片内包含 Global defaults 与 Workspace overrides；每个 Workspace 默认使用全局默认，也可以选择 `Custom` 保存自己的模式与反馈文本。改动对下一次工具调用生效。

- 全局默认与 Workspace 覆盖都提供 `Ask for approval`、`Allow`、`Auto-deny` 三种模式。
- `Ask for approval` 暂停命令并在会话中显示审批卡片。卡片显示在发起命令的工具行下方，顶部为盾牌图标、`Delete command needs approval` 和 `Waiting` 状态；正文显示完整命令和识别到的删除命令；底部提供 `Deny` 与 `Approve`。批准后命令执行，工具行回到 Running 与 Completed；拒绝后该调用显示 Failed，并附上拒绝原因。
- `Allow` 不显示卡片，删除命令直接执行。
- `Auto-deny` 不显示卡片，命令在执行前被阻止，工具行显示 Failed 和自动拒绝原因。模型收到 `[删除审批] <用户配置的文本>` 与命令。自动拒绝文本可在 Global defaults 或 Workspace 的 Custom 配置中编辑，最多 2000 个字符。
- Workspace overrides 选择一个 Workspace，并选择 `Use global default` 或 `Custom`。选择继承时不保存独立的审批覆盖；选择 Custom 时可以独立设置三种模式和自动拒绝文本。设置区显示全局默认与当前生效模式。
- 子 Session 执行的删除命令在父 Session 中审批。卡片标明 `Subagent` 与任务标题，并提供 `Open subagent session` 链接。多个待审批请求各自显示一张卡片，按请求顺序堆叠。
- `Ask for approval` 等待审批时 header status 显示 `Waiting for approval`，Session 列表中对应的 Session 显示盾牌图标；子 Session 页面的 Parent Agent 状态显示 `waiting for approval`。
- Composer 顶部显示待审批数量和 `Show request` 按钮，点击后滚动到第一张卡片。待审批的工具调用不进入 `show more tool calls` 折叠。

审批卡片使用 `--fs-*` 字号变量，与 Appearance 中的整体字号倍率一起缩放。

### Message 标识与链接

每条持久化 snapshot message 使用 Session 内唯一的七字符短 Message ID，格式为 `m` 加六位小写 base36，例如 `m04k9z2`。Server 根据 Session ID 与 source entry 在 append-only Session entries 中的固定位置，通过 31-bit 一一映射生成 ID；ID 不写回 pi JSONL。单个 Session 最多支持 10000000 个 source entries，达到上限后 Server 拒绝新的 prompt。User header、assistant text 的 Info 信息栏与 tool item 的展开内容只提供 `pi-ark://` message link copy 按钮，不提供绝对浏览器 URL copy 按钮。内部链接可以通过侧栏的 Open Pi-Ark session link 对话框打开；带 Message ID query 的浏览器 URL 可以定位并高亮目标 source message。旧的纯数字 message target 继续按原 display position 解析，并由 Server 返回对应的短 Message ID。

### 消息中的文件链接

会话中的标准 Markdown 文件链接与自动识别的文件路径都可以打开 Files。相对路径基于当前 Workspace，Files 的 Markdown 预览中的相对链接基于当前文件所在的目录。点击文件链接后预览该文件，点击目录链接后显示该目录；页面 URL 保存文件路径，刷新与新标签页可以恢复目标。从 Agent 点击文件链接时，浏览器保留原会话的历史记录；使用返回手势或返回按钮可以恢复原会话、阅读位置、草稿与展开状态，前进操作可以再次打开 Files。在 Files 内继续浏览时更新当前的 Files 记录，因此一次返回即可回到原会话。

消息先显示原文，视区附近的内容在稳定约 1.5 秒后开始补充文件链接。浏览器利用空闲时间分片识别正文与 inline code，并批量确认文件是否存在，确认后的路径保持原有文字和字号。路径确认期间仍可输入与操作页面。代码块保留代码展示，外部链接与内部 Session 链接沿用各自的交互。

标准本地链接在确认前点击时立即发起异步确认，确认后打开 Files；已经确认的链接支持浏览器的修饰键操作。Copy Markdown、Session 的原始内容与现有提示词保持原样。

### 消息中的图片

Conversation 中的 Markdown 图片按当前 Workspace 解析。地址先进行一次 percent-encoding 解码，再按解码后的路径解析。相对路径基于 Workspace 根目录；Workspace 内的绝对路径转换为 Workspace-relative path 后读取。`http://`、`https://`、`data:`、`blob:` 等带 URI scheme 的地址和 `//host/...` 形式的地址按原文加载。Workspace 外的绝对路径、通过 `..` 离开 Workspace 的相对路径、包含控制字符的地址和超过 2048 个字符的地址保持原文。对话中的 Markdown 图片最大高度为 420 px，点击图片打开 lightbox。Files 的 Markdown 预览仍按当前文件所在目录解析相对图片路径。

### Agent 读取内部链接

Agent 自带 `read_pi_ark_link`，用户可以在消息中提供 Pi-Ark 的 Workspace、Session 或 Message link。工具按当前服务的 Workspace registry 解析目标，并返回目标内容及其来源标识。Message link 接受短 Message ID 和旧数字目标，返回的 Message link 使用短 Message ID。工具与页面共用完整活动分支的 display projection，因此也可以读取 compact 之前的消息。

Workspace link 返回 Session 摘要。Session link 默认返回末尾 20 条消息，并提供从 1 开始的 `start` 与最多 100 条的 `limit`。Message link 默认返回目标消息，`context` 可以增加前后各最多 20 条消息。结果包含短 Message ID、source entry ID、当前 display position、role、timestamp 和可用的 model 或 tool 信息。

正文包含文本、reasoning、tool arguments、tool result 和 summary；图片以 MIME type 说明表示。单次结果最多为 48 KiB，较长的正文通过 `nextContentOffset` 和 `offset` 继续读取，更多条目通过分页位置继续读取。读取保持目标 Session 的运行状态与活动分支。

### Agent 读取网页

Agent 自带 `webfetch`，可以按 URL 读取网页正文。HTML 页面转换成 Markdown 并保留链接，JSON、XML 与纯文本按原样返回。单次最多返回 5 MiB 的响应体，页面更大时结果末尾标注被截断。需要 JavaScript 渲染、登录、点击或截图的页面继续使用浏览器工具。

### Subagent 任务

Agent 可以通过 `subagent` 委派独立任务。每个任务必须指定当前 Session 模型预设中的档位，档位决定子 Session 的模型与 thinking level；档位为「与主会话相同」时沿用父 Session 的模型与 thinking level。子 Session 在同一个 Workspace 中工作；父 Agent 可以通过工具的可选 `sessionId` 继续向已有的子 Session 发送任务，已有的子 Session 保留自身的上下文，新一轮任务按该轮档位切换模型与 thinking level。每次委派支持 1–8 个任务，每个父 Session 同时执行的任务上限为 4，服务实例同时执行的任务上限为 8。

委派进行中，用户提交一条 Steering 消息时，`subagent` 工具调用随即返回到对话中，卡片显示该任务仍在运行，子任务继续执行。父会话的模型读到这条 Steering 消息之后继续工作，用户因此可以在委派期间追加要求。子任务结束时，卡片按委派记录更新为 `completed`、`failed`、`cancelled` 或 `interrupted`。

委派进行中提交的普通 prompt 按 Follow-up 处理，`subagent` 工具调用继续等待，子任务全部结束之后才返回到对话中，父会话的模型在这之后读到这条 message。用户希望立即把委派交回对话并当场追加要求时，先在 Queue 中把这条 message 切换为 Steering。

子任务全部结束后，父会话收到一条以 `[Delegation result]` 开头的 user message，其中列出每个任务的 `sessionId`、状态、结果摘录与结果链接。这条消息带 `Steering` 标签，并留在原委派所在的 run 内，之后的一轮回复也属于这个 run。父会话正在运行时，这条消息作为 Steering 消息排队，在当前回合的工具调用结束后生效；父会话空闲时，这条消息立即开始新一轮推理。

父 Agent 可以用 `subagent_message` 向仍在运行的子会话追加消息。`mode` 为 `steer` 时，文本进入子会话的 steering 队列，子会话在当前工作结束后读到它；`mode` 为 `interrupt` 时，子会话当前一轮被中止，同一个子会话与同一条任务记录用这段文本重新开始。工具结果按目标返回 `queued`、`interrupted` 或 `rejected`，`rejected` 的 `reason` 取以下值：

- `queued`：任务还没有开始运行。
- `unknown`：目标不属于当前父会话。
- `finished`：任务已经结束。
- `handled`：输入处理消费了这段文本。
- `unavailable`：服务正在关闭。

存在 subagent 时，父会话的状态左侧显示分支 logo 与 `running / complete / total` 数量。数量按子 Session 合并，`running` 统计最新状态为 `running` 的子 Session，`complete` 统计最新状态为 `completed` 的子 Session，`total` 统计保留的子 Session。点击 logo 可以展开或收起 agent 列表。

列表中每个 agent 使用一行，内容为标题、状态与最后更新时间，点击该行进入对应的子 Session。列表按最后更新时间倒序排列，最大高度为 `32vh` 与 `320 px` 中的较小值，溢出内容在列表内滚动。上方显示 `queued` 与 `running` 的 agent；底部的 Completed 分组包含 `completed`、`failed`、`cancelled` 与 `interrupted` 的 agent。Completed 初始折叠，出现新的结束状态时自动折叠，用户可以手动展开。再次委派后，对应的 agent 回到上方的活动列表，并沿用同一行与数量统计。

子会话的顶部显示 Parent Agent 栏，包含父会话的标题、运行状态与相同的 subagent 数量入口。点击父会话的标题可以返回当前父会话，Open parent request 定位本轮委派时的父消息。子会话的角色名称使用 `Parent Agent` 与 `SubAgent`，消息 header、sticky header 与消息信息栏使用相同名称；角色的配色与头像沿用原有样式，普通会话继续使用 `User` 与 `AI`。

子会话的空消息状态显示 `SubAgent conversation`，并说明 Parent Agent 管理该会话。子 Session 始终隐藏 Composer，后续任务由父 Agent 的工具委派进入。运行中的子任务显示 `The parent is managing this task.`，并提供 Stop；父 Session 的 Stop 会停止其当前等待的子任务。浏览器重连后，snapshot 恢复最新的任务状态；服务中断后，遗留任务显示 `interrupted`。父子 Session 的关系独立于 Session group。

子会话收到父 Agent 通过 `subagent_message` 追加的消息时，该消息显示为带 `Steering` 标签的 User 块，并位于子会话当前 run 的折叠区域内。`mode` 为 `interrupt` 时，被中止的一轮以中止状态保留在子会话的 transcript 中，以 `[Delegated task update]` 开头的消息排在其后，子 Session 与委派记录保持不变。

存在待送达的委派结果时，父会话的 Stop 会停止仍在运行的子任务并取消尚未送达的结果，Rollback 与 `/reload` 按 Server 返回的原因提示等待。删除父 Session 会取消尚未送达的委派结果；删除子 Session 会把对应的任务记录标记为已删除，委派记录继续保留。

引用与结果链接可以携带 `leafEntryId`，用于保留当时的历史分支。历史页面显示 Historical conversation branch 与 Open current conversation，用户可以切换到当前对话。页面中的内部 Session 或 Message 链接在应用内跳转；带修饰键的点击可以使用浏览器的新标签页操作。历史页面复制的消息链接保留分支参数。

### Composer

Composer 的最大宽度固定为 Compact 宽度。Compact、Wide 和 Full 只改变 conversation message 区域的宽度。Composer 作为 Agent 页面 Grid 的底部行参与布局，queue 增高时 conversation 使用剩余高度。

Composer 支持三种召唤方式：输入 `/` 打开内置命令、skill 与扩展命令列表、`$` 打开 MCP server 列表、`@` 打开当前 Workspace 的文件列表。候选按关键词匹配，`$server/` 继续列出该 server 的工具。弹层显示在 composer 上方，ArrowUp 与 ArrowDown 移动选择，Enter 或 Tab 插入，Esc 关闭，鼠标点击也可以插入。列表开头依次显示内置命令 `/autoname`、`/compact` 和 `/reload`。输入 `/compact` 并按 Enter 会立即压缩当前 Session 的上下文，命令后面可以附带一段文字来补充摘要要求。Skill 插入 `/skill:name`，扩展命令插入 `/name`，MCP 候选插入 `$server` 或 `$server/tool`，文件候选插入 `@relative/path`。文件候选在停止输入 120 毫秒后请求 Server，列表超过上限时弹层底部提示细化关键词。MCP 候选先读取配置文件，直接列出已启用的 server，同时在后台连接 server 补齐工具列表；输入 `server/` 时如果工具列表尚未就绪，弹层显示 Searching。

`/autoname` 立即对当前 Session 发起一次命名请求，命令不接受参数。它不受自动命名开关与手动改名限制，也不会修改后续检查点的记录。请求期间标题旁显示 `Naming session…`；完成后标题与侧栏条目更新，状态行短暂显示 `Session title updated`，失败时显示 `Naming failed` 和原因。Session 正在运行、正在压缩或正在提交附件时，页面提示等待本轮结束。

`/reload` 用于当前空闲的主 Session。选中候选并插入后，再按 Enter 提交，命令不接受参数。这项会话操作不产生模型回合。请求期间，conversation 末尾立即出现 `Reloading session resources` 进度行，标题旁同时显示 `Reloading session resources…`；完成后进度行更新为 `Session resources reloaded` 并显示耗时，标题旁短暂显示结果。失败时进度行显示 `Reload failed` 和原因。Session 还有待处理事项（活动回合、队列消息、待答问题或待送达的委派结果）时，页面提示处理后重试。

### Session 操作进度

`/compact`、`/reload`、SDK 自动触发的 compaction 和空闲压缩在 conversation 末尾使用同一条 Session activity 行提供进度。

- compact 开始时显示 `Compacting context` 与 spinner；完成后该行由 Compact 行替代，Compact 行继续展示压缩摘要、token 用量和耗时。失败或取消时显示 `Compaction failed` 或 `Compaction stopped` 和原因，保留到下一次发送 message。
- 空闲压缩在浏览器打开该 Session 时同样显示这条进度行。浏览器没有打开该 Session 时，压缩在后台完成，页面不显示进度；之后打开该 Session 时，会话里已有对应的 Compact 行，Session activity 行不补显示这次压缩。
- reload 开始时显示 `Reloading session resources` 与 spinner；完成后更新为 `Session resources reloaded` 和耗时，失败时显示 `Reload failed` 和原因。结果行保留到下一次发送 message。
- activity 由 Server 放进 snapshot，所有已连接 client 看到同一状态；页面刷新或重新连接后，运行中的操作继续显示进度。compact 的最终记录是持久化的 Compact message；reload 的最终记录保留在当前 Session runtime 中。

发出请求时，Composer 清除命令并保留待发送的附件。请求期间可以继续编辑草稿。成功后，Composer 使 `/` 和 `$` 的候选缓存失效，下次使用对应的候选列表时重新读取资源。

输入框为空时显示 `Send message here`。输入框会随内容增长，最多显示十行，之后使用内部滚动。Enter 发送，Shift+Enter 换行；输入法正在组合文字时，Enter 交给输入法处理。Send 与 Stop 始终显示；Agent active 时 Send 提交 Follow-up，Session idle 时 Send 提交普通 prompt，Stop 在 Session idle 时为 disabled。

Composer 提供当前 Session 的 model 与 thinking 选择器，选择器直接显示当前模型名称，不显示 `MODEL` 与 `THINKING` 提示文字。Model 列表来自当前可用凭证，每个选项的第二行显示 `Provider 名称 · model id`，同名模型可以按 Provider 区分。Thinking 选项来自所选 model 的 pi capability。选择结果只影响当前 Session。

Conversation 在视图位于底部时跟随新输出，跟随状态使用 24 px 的底部间距：视图底部与内容底部的间距不超过 24 px 时视为位于底部，从 Files 返回时保存的跟随状态按同一间距记录。内容高度变化时同样跟随新输出，这类变化包括（展开或收起 run collapse、展开或收起 tool call row、streaming Markdown 重新排版、图片排版），它们发生在两次 snapshot 之间。用户向上滚动离开底部后跟随停止，后续 event 保留当前阅读位置；用户滚动回到底部后跟随恢复。点击 `Show earlier messages` 加载更早的 message 后，新加载的内容插入在当前位置上方，视图保持加载前的阅读位置。指针位于 Composer 区域时，滚轮在没有可滚动的内部元素时移动 conversation；Composer 内部的元素（Queue、Composer 顶部的问题面板、候选列表、Select 菜单）自身可以滚动时，滚轮继续滚动该元素。User message 的顶部越过 conversation 顶部时，该 message 显示为不透明的 sticky User bar；向上滚动并让原 message 重新进入顶部后，bar 立即切换到前一个 user message。点击 sticky User bar 的任意位置会定位到原 message，并将目标 message 放在 sticky bar 下方且保留 8 px 间距。已经展开的 run collapse summary 以不透明的 sticky row 固定在 User bar 下方。Message permalink 继续使用平滑定位。

### Queue

Session 正在运行时，新 message 默认进入 Follow-up queue。Web 在提交后立即增加本地 Follow-up row 并显示 Scheduling；Server 接受 Queue item 后发送轻量 `queue-state`，正式 row 替换本地 row。提交或连接失败时，本地 row 显示 Failed，并允许用户清除。Queue 区分 Steering 和 Follow-up，并使用紧凑的 message rows 显示文本摘要。

调整顺序、切换消息模式、Edit 和 Merge follow-ups 都先在 Web 中显示 optimistic 结果。Server 使用 operation ID 确认该操作，并通过 Queue revision 更新权威状态；失败时页面恢复 Server 返回的 Queue。Mode 切换后的 item 追加到目标模式分组末尾。Composer 已有文字或 attachments 时，Edit 显示覆盖确认对话框；确认后 row 立即移除，Server response 到达后 queued text 进入 composer。Merge follow-ups 立即按照当前顺序将全部 Follow-up text 显示为一条 Follow-up。Global settings 决定每种 Queue 的默认投递方式。Queue 使用独立的最大高度和滚动区域，并由 composer 所在的 Grid row 占用页面空间。

### 附件与图片

每条 message 最多包含 8 个附件，单个附件最大 10 MB，总大小最大 20 MB。附件按钮支持普通文件和图片；剪贴板中的图片会进入附件队列，普通文字粘贴保持浏览器原生行为。

支持预览的图片格式包括 PNG、JPEG、GIF 和 WebP。发送前显示缩略图和删除操作；发送后的图片可以打开 lightbox。

### Assistant response actions

含普通 text 或 image 的已完成 assistant item 在内容末尾默认提供以下操作；只包含 reasoning 和 toolCall 的 message 不显示操作行。Info 展开的信息栏显示 model、context 使用百分比、`I/input token`、`O/output token`、source Message ID 和内部链接：

- Copy Markdown：复制 assistant response 的文字 Markdown。
- Fork session：从该 response 对应的 session entry 创建新分支，并要求输入新 Session 名称。新 Session 自动继承原 Session 的全部 Session groups。AI working 时，已经完成并持久化的旧 assistant response 仍可 Fork；原 Session 继续运行。
- Info：展开或折叠该 source message 的信息栏。

### Rollback 与 Restore

Rollback 按钮显示在当前分支最后一条可回退的 user message 上。正常完成的 AI response 使用最后一条完成的 assistant output 作为 rollback target；settled 且显示 Response interrupted 的 response 使用该 turn 最后的 assistant/tool message 作为 fallback target，因此对应 User message 也可以 Rollback。确认后，Pi-Ark 将当前分支移动到该 user turn 之前，将 user message 文本放回 composer，并显示 Restore message。

当前页面确认 Rollback 后，Web 用 user message 文本替换 composer 的当前内容。其他 client 触发的 rollback 通过 snapshot 应用 draft：composer 为空时填入，composer 已经保存同一份 draft 时保留该文本，已有其他文字时保留这些文字。同一个 rollback marker 的 draft 填入一次；发送替代 message 后，仍携带该 marker 的权威 snapshot 保持 composer 的当前内容。Server 拒绝替代 prompt 且 marker 仍然有效时，发送的文本在 composer 为空时返回 composer，Restore message 随仍携带该 marker 的权威 snapshot 恢复显示；发送成功后 composer 保持为空，Restore message 随 marker 失效而消失。

Rollback 只改变 conversation branch，不修改 Workspace 文件。用户可以恢复原分支，也可以编辑 composer 后发送替代 message；发送新 message 后，Restore message 消失。存在待送达的委派结果时，Rollback 与 Restore 返回等待提示。

### Session information

Header 的 Session information 面板显示创建时间、更新时间、消息数量、context token、context window、context 使用百分比、input token 总量、output token 总量、模型调用总耗时、Model speed、费用、prompt cache retention 和 Model preset，并提供 Copy session URL 与 Compact、Wide、Full conversation width 选项。Input total 与 Output total 在 token 数量后以 `123003 / 360s` 的形式分别显示输入阶段与输出阶段的累计耗时：输入阶段从发起模型请求到首个输出 token，输出阶段从首个输出 token 到请求结束。两段耗时都不包含工具执行、等待作答和空闲时间。Model speed 紧跟在 Output total 之后，以 `840 ms / 48.3 tok/s` 的形式显示首字延迟与输出速率，由最近 5 次模型请求计算：首字延迟取这些请求的中位数，输出速率取窗口内的输出 token 总数除以生成时长。模型正在生成时该行随输出更新，此时输出 token 数以 `≈` 标记为估算值，请求结束后改用 provider 报告的 output token。这些数值由当前 Server 进程在运行时测量，进程重启后从下一次模型请求重新累计。Model preset 行提供 Global default 与各个预设的选项，选择后立即写入该 Session 的 metadata，并刷新 `subagent` 的档位菜单；Session 运行中与打开历史分支时不可操作。在 Settings 中保存预设后，打开中的 Session 立即用新的预设列表更新该行。Model preset 菜单展开后位于视口内，选项可以点击；面板靠近视口底部时菜单向上展开，并在可用高度内滚动。cache retention 行显示当前生效值与来源（Default 或 Session override），右侧的 short 与 long 按钮切换当前 Session 使用的保留时长；切换写入该 Session 的 metadata，从下一个模型请求开始生效，打开历史分支时不可操作。复制按钮的文字保持单行，复制完成后的 Session URL copied 也保持单行。桌面端的面板宽度为 350px，窄屏中的面板按屏幕宽度调整；底部空间不足时，复制按钮和 conversation width 控件按整个控件换行排列。

## Files

Files 页面的目录 breadcrumb 横跨文件列表和阅读区域，长目录路径可以使用整个页面宽度。breadcrumb 下方的左侧区域显示目录内容，右侧区域显示选中文件，并在阅读区域顶部单独显示文件路径。目录列表顶部的 Up one level 返回父目录；目录导航始终限制在 Workspace 内。

桌面端可以拖动文件列表与阅读区域之间的 separator，调整后的文件列表宽度保存在浏览器 localStorage。移动端使用上下堆叠布局。预览文件时，目录路径右侧的 Hide directory 可以收起文件列表，阅读区域使用腾出的高度。Show directory 可以恢复文件列表，当前的文件预览保持原样。进入目录时，页面显示该目录的文件列表。每个文件和目录右侧的 action menu 可以复制服务器绝对路径或 Workspace-relative path；每个文件的 menu 还提供 Download。

Markdown 文件使用与 conversation 相同的安全 Markdown renderer，相对图片路径基于当前文件所在目录。PNG、JPEG、GIF 和 WebP 文件在阅读区域内按可用空间预览，其他文本文件使用代码视图。选中文件的 header 始终提供 Download；binary file 或超过 Workspace 预览上限的文件显示下载状态，不读取文件内容。Global Settings 的 Files 类别可以控制 dotfile 显示和最大预览大小；预览大小默认是 10 MB，可以设置为 1–100 MB。Pi-Ark 自身的 `.pi-ark` 状态目录始终不进入文件列表。

## Terminal

Terminal 页面使用 xterm.js，每个 Tab 在 Workspace 目录中启动独立的 PTY。首次进入当前 Workspace 的 Terminal 时，页面读取已有的 Tab；列表为空时自动创建首个 Tab。Tab 栏使用紧凑的单行布局，活动 Tab 使用中性色背景与细底线，加号紧邻 Tab 列表并提供 New terminal tab。Tab 的标题使用 `Tab 1` 这样的简短名称，并保留独立的关闭按钮。Tab 上的关闭按钮释放对应进程和输出；关闭最后一个 Tab 后，页面显示 No terminal tabs，并提供 New terminal 与 Refresh tabs。

页面顶部显示 Workspace 路径，并提供工具栏操作（Copy、Paste 和 Fit）。Copy 在存在选区时可用，Paste 在当前 Tab 已连接且正在运行时可用。Tab 栏右端的 Terminal details 使用省略号图标；鼠标悬停、键盘聚焦或触屏点击时，悬浮详情显示连接信息及已退出进程的 exit code。普通连接中断后，页面自动重连，连接详情提供 Retry；重新连接时继续接收尚未收到的输出。Escape、外部点击或再次点击 Terminal details 可以关闭详情，切换 Tab 或页面时同样关闭。容器尺寸变化时，终端自动调整行列数；Fit 主动适配当前容器。

工具栏的图标按钮提供 hover 与键盘聚焦说明。复制成功等操作反馈显示为终端区域右上角的紧凑悬浮卡片，并在 2.8 秒后消失；错误反馈保留关闭按钮。提示与连接详情覆盖在页面上方，终端正文的位置和可用高度保持稳定。

粘贴使用系统、浏览器和 xterm 的默认行为，工具栏的 Paste 通过浏览器剪贴板读取文字并交给 xterm 粘贴。Ctrl+Shift+C 或 Cmd+C 复制当前选区，Ctrl+C 沿用终端程序的中断行为。输入法组合文字期间，按键由输入法和 xterm 处理。

App 按已访问的 Workspace 保持 Terminal 页面及各 Tab 的 xterm DOM 挂载。切换 Tab、页面或 Workspace 时隐藏对应的终端界面，返回后立即显示保留的状态（输出、阅读位置和选区）。Server 在当前运行生命周期内保留所有 Tab 的独立进程和完整输出；浏览器刷新后重新连接这些 Tab 并回放历史。shell 自然退出后，Tab 和输出保留到显式关闭；关闭 Workspace 或 Server shutdown 时释放相关资源。

Settings → Terminal 提供共享的 Server shell 设置，以及当前浏览器的字体设置。Server 自动发现可用的 shell profiles，支持以下选择（Auto、Bash、Zsh、Fish、PowerShell、Windows PowerShell、Git Bash、WSL 和自定义程序）。Auto 在 Windows 上优先使用 PowerShell（pwsh），其次使用 Windows PowerShell；在 macOS 上使用有效的 `SHELL`，其次使用 `/bin/zsh`；在 Linux 上使用有效的 `SHELL`，其次使用 `/bin/bash`。PowerShell 启动时设置 UTF-8 编码，Unix 继承有效的 UTF-8 locale，并支持环境变量覆盖。默认字体列表使用系统的等宽字体，浏览器为中文字符选择可用的备用字体。历史默认字体列表在读取时采用新的默认值，并保留用户选择的字号；用户自定义的其他字体列表保持原值。

Terminal 命令使用 Pi-Ark 服务账号的系统权限，并以 Workspace 目录作为启动目录。

## Settings

### 类别导航与全局配置

Settings 中的 Server 设置由实例保存，其中 Memory 提供全局默认值和 Workspace 覆盖选项。Appearance 与 Terminal 字体的设置保存在当前浏览器中。桌面端的左侧按类别导航，右侧显示当前类别；移动端使用可横向滚动的类别导航。移动端的顶部栏跟随当前 theme，侧栏在展开时显示阴影。类别如下：

- Appearance：Theme 区域使用紧凑的色样按钮（Ark Dark、Graphite、Midnight、Paper、Snow）；Text size 区域用滑杆调整全部界面文字的整体倍率，范围 90% 到 130%，并列出七个字号等级的名称、用途与当前像素值；Sidebar 区域包含 Working session count 开关；Conversation 区域包含 Hide reasoning 和 Keep line breaks。这些设置都保存在当前浏览器，改动立即生效。
- Models & providers：Provider 插件与自定义 Provider 实例、Provider credential 管理、write-only API key、subscription login、模型清单刷新与插件模型发现、模型可见清单、default model、default thinking level 和 default prompt cache retention。
- Agent behavior：全局 System prompt append、按需展开的 effective prompt preview、可选 replacement/append 文件路径、Project instructions（注入方式开关、检测到的文件清单、附加文本与注入文本预览）、Session automation（辅助模型、自动标题、自动分组、空闲压缩开关与空闲时间窗口）、Steering、Follow-up、automatic compaction、automatic retry 和删除命令的全局/Workspace 审批配置。
- Memory：全局默认值、Workspace 覆盖选项和主动提议提示词预览。
- Skills：Built-in、Global 与当前 Workspace 的 skill 列表和启用状态。
- MCP：MCP server 列表、启用开关、连接状态、诊断与浏览器运行时。
- Extensions：用户安装的扩展、加载状态、注册工具与命令、诊断和安装目录。
- Files：dotfile 显示和文本、Markdown 与图片的最大预览大小。
- Terminal：Server shell profile、自定义程序的绝对路径、附加参数、环境变量、浏览器字体和键盘操作说明。
- Maintenance：Pi-Ark version、bundled pi core version、install mode、release channel、latest/previous release、install/data/package paths、更新、更新步骤与下载进度、回退，以及指向稳定 CLI 的完整 Node 调用命令（status、logs 与 restart 等）；Browser cache 显示当前实例与账号的缓存占用的存储大小，并提供 Clear browser cache。
- Account：Sign out。

Keep line breaks（按原文换行）默认开启，会话和 Markdown 文件中的普通文本会按原文的单次换行显示。关闭后，同一段落内的普通换行合并显示，空行继续分隔段落。该设置在切换后立即保存并应用到当前页面，刷新后保留选择。

Settings 在首次访问后保留在当前页面的内存中。页面切换保留已加载的数据、所选类别、各类别的滚动位置和草稿（提示词与 Terminal shell 设置）。模型数据独立加载；Project instructions 在首次进入 Settings 时加载，在 Agent behavior 类别中由 Refresh settings 重新读取；effective prompt preview 在展开时加载；Skills、MCP 与 Extensions 数据在首次进入对应类别时加载；Terminal shell 设置在首次进入 Terminal 类别时加载；release 信息在首次进入 Maintenance 时加载。Refresh settings 主动重新读取当前类别需要的数据；在 Terminal 类别中刷新时，页面更新 Server 配置与 profiles，同时保留尚未保存的草稿和刷新期间的新编辑内容。离开 Settings 时，页面清空尚未提交的 API key，并暂停 subscription 登录的轮询。

模型 checkbox 使用填色表示启用，使用空白状态表示关闭。切换非默认模型的启用状态时，页面保留当前的 default model 和 Default thinking level。关闭 default model 时，页面选择模型列表中第一个仍启用的模型作为新 default，并将 thinking level 调整为新 default 支持的等级。最后一个启用的模型保持启用，并显示 Select at least one model 提示。Models & providers 下方的 Model presets 卡片维护全局预设。顶部以文字显示当前默认预设的名称，右侧提供 Add preset。预设名称以一行按钮列表展示，每个按钮带档位数量；选中一个预设后，下方只显示该预设的卡片。卡片在查看状态以文字列出轨位名、给 Agent 看的描述文字、模型与 thinking level，右上角提供 Edit。进入编辑状态后可以改名、修改档位字段、增删档位、删除预设，底部提供 Cancel 与 Save presets。卡片标题右侧的五角星把该预设设为全局默认；默认预设的五角星保持点亮，点击其他预设的五角星会进入编辑状态，保存后生效。模型选择中的 Same as main Session 表示沿用主会话的模型与 thinking level，此时 thinking level 显示 Inherits main Session；选择具体模型后该档位必须选择 thinking level。档位名在预设内不重复，Agent 用它在 `subagent` 参数中指定档位；描述文字随档位一起出现在 `subagent` 工具说明中。Save presets 在存在未填写的名称、描述或 thinking level 时保持不可操作，保存后广播新的预设并重载空闲 Session 的档位菜单。至少保留一个预设与每个预设的一个档位。Models & providers 下方的 Prompt cache retention 卡片提供 Default retention 选择，选中 short 或 long 后立即保存，作为没有 Session 覆盖时的默认值；已有 Session 在 Session information 中单独设置的值不被覆盖。

Models shown in Pi-Ark 标题行在标题说明右侧依次提供 Provider 筛选器、Refresh models 按钮与搜索框。Provider 筛选器列出全部已连接的 Provider，包括尚未加载模型的实例，不提供全部选项；初次进入时选中当前管理的 Provider，该 Provider 没有模型时选中 default model 所在的 Provider，其次列表中的第一个 Provider。列表只显示所选 Provider 的模型，搜索框在所选 Provider 内匹配模型名称与标识。所选 Provider 没有加载到模型时，列表提示点击 Refresh models 获取模型。点击 Refresh models 后按钮显示 Refreshing，模型 checkbox 与星标暂时不可操作；刷新完成后列表原地更新，提示显示新增模型数量，没有新增时显示 No new models。刷新不重启服务，当前 Session 的模型保持不变。服务启动时使用上次保存的模型目录，重启后模型清单直接可用，后台再请求一次中转站更新。部分 Provider 目录请求失败时，列表保留刷新前的内容，并提示失败的 Provider 名称。

自定义 Provider 由 Provider 插件与 Provider 实例组成。Provider 插件是 `PI_ARK_AGENT_DIR/provider-plugins` 下的 JSON 文件，定义 Provider 类型、base URL、模型列表地址、鉴权方式与协议映射；首次初始化会写入 Right Code 插件 `rightcode.json`。Provider 实例在 Settings 中创建：点击 Add custom provider，选择 Provider type，输入渠道名作为 Provider name，粘贴 API key，然后点击 Add provider。实例使用插件配置注册为独立 Provider，名称是用户输入的渠道名，Provider 标识由名称生成。Refresh models 调用该插件实例的模型发现逻辑。Reload provider plugins 重新读取插件文件并重新注册实例，插件参数更新后使用这个操作。

Provider 状态行显示插件名称，并提供 Disconnect 与 Delete provider。Disconnect 只删除该实例保存的 API key，保留实例与插件；Delete provider 删除实例、API key 与该实例在模型清单中的选择，其他 Provider 的已启用模型保持启用，Provider 插件文件保留。Provider 插件本身通过文件安装与卸载，由 Agent 使用 `provider-plugins` skill 操作，Extensions 页面不管理 Provider 插件。Right Code 插件默认提供 `https://rightapi.io` 的地址与协议映射；每个渠道创建一个实例并使用该渠道的 API key，Refresh models 请求 `https://rightapi.io/v1/models`，并用 `https://rightapi.io/models/public` 补充价格、上下文窗口与支持的协议。

Settings 默认在选择、切换或输入完成后立即保存，页面底部不提供统一 Save 操作。Theme 在选择时立即预览并写入服务配置；模型 checkbox、default model、default thinking level 和 Agent defaults 在选择后保存。Manage Provider 选择器用于切换当前管理的 Provider，展开后顶部提供搜索框，按 Provider 名称、标识、认证状态和说明匹配输入的字符串。新 Session 的 default 由模型行右侧的星标决定。API key、Global system prompt append 与 Project instructions 需要用户确认，因此 Save 和 Cancel 显示在各自的 section 内。Terminal 的自定义程序、附加参数和环境变量通过 Save shell settings 提交，Cancel 恢复已保存的配置；选择普通 shell profile 且其他字段保持已保存内容时，选择结果立即保存。pi 保存 API key 和 OAuth credential，浏览器接收 credential 状态与来源。使用保存 credential 的 Provider 显示 Disconnect；确认后，Pi-Ark 删除该 credential，并从仍可用的已勾选模型中保留 default，或选择第一个仍可用模型。需要安装实例标识的 subscription login 由 Server 自动生成并复用 Global device ID，页面省略该输入项。同一个 Provider 再次启动 subscription login 时，Server 会取消此前仍在等待的登录，使新的登录 flow 可以继续。

Update Pi-Ark 根据当前操作系统与 architecture 安装完整的 release artifact，其中包含经过同一版本检查的 Pi-Ark、pi-coding-agent、pi-ai 和 native dependencies。更新过程保留 Global data 与 Workspace data，并将当前 release 记录为 previous release；POSIX 切换 `current` symlink，Windows 更新 `release-state.json`。点击 Update to `<version>` 打开确认对话框，点击 Update Pi-Ark 后对话框切换为检查、下载、校验、安装和重启五个步骤。下载步骤显示进度条、已下载大小、总大小与百分比；校验和安装步骤显示当前处理的 release 版本。安装完成后对话框停在重启步骤，并显示 Restart now 按钮和「点击后 5 秒重启」的说明。点击 Restart now 后按钮显示 5 秒倒计时，倒计时结束调用重启接口；Server 正常关闭，后台管理器或 Linux systemd 下的 supervisor 从当前 release 重新启动并执行 health check，启动检查失败时恢复 previous release。重启期间对话框显示 Restarting Pi-Ark，页面在新进程响应 `/api/health` 后自动刷新。关闭对话框后，尚未执行的重启在 Maintenance 中以 Restart to update 按钮继续。更新失败时对话框显示失败的步骤与错误信息，并提供 Try again 重新执行。Roll back 将当前与上一 release 对调。Maintenance 从相同的 release state 显示 previous release，并提供稳定 CLI 的完整 Node 调用命令。Development checkout 和带 `dev` prerelease 的本机安装会显示 development 状态；development build 不显示 stable update 操作。

### Project instructions

**Settings → Agent behavior → Project instructions** 管理项目指令文件的交付方式。区块由以下控件组成（注入方式开关、检测到的文件列表、附加文本编辑区、预览与 Save project instructions）。

注入方式开关给用户两种选择。开关打开时，Pi-Ark 为每个新建 Session 生成一条隐藏的项目指令消息，内容来自检测到的文件与附加文本；开关关闭时，项目指令文件进入 system prompt，Session 中没有这条消息，附加文本也不发送。开关默认关闭，也就是默认使用 system prompt 交付。开关下方的说明解释这条规则，并指向区块上方的 Preview effective prompt。

Detected files 逐行显示文件的绝对路径、字符数与 `empty` 标记。这些文件来自 Workspace 及其父目录中的 `AGENTS.override.md`、`AGENTS.md` 与 `CLAUDE.md` 系列文件；文件内容只有空白时字符数为 0 并显示 `empty`。没有检测到文件时，列表位置显示说明文字。两种交付方式下这个列表都显示。

Additional instructions after the generated text 使用代码编辑样式的文本框，内容追加在生成的文件清单与优先级说明之后。开关关闭时文本框不可编辑，已保存的内容仍然显示在文本框里，下方提示说明这段文字只作用于 Session 消息方式，需要往 system prompt 追加内容时使用 Global system prompt append。

Preview injected instructions 只在开关打开时出现，展开后显示将要作为消息发送的完整文本。开关关闭时，区块在预览位置显示一行说明：指令文件通过 system prompt 交付，用户可以展开上方的 Preview effective prompt 查看结果。

开关与附加文本都需要 Save project instructions 确认，保存结果显示在页面顶部；Cancel 恢复已保存的内容，保存失败时区块内显示原因。设置对下一个新建 Session、资源重载与下一次压缩生效；Session 消息方式下，资源重载时 Pi-Ark 追加一条新的项目指令消息，会话里因此出现第二张项目指令卡片。

### Session automation

**Settings → Agent behavior → Session automation** 管理自动标题、自动分组与空闲压缩。区块包含 Utility model 选择器、Automatic session titles 开关、Automatic session grouping 开关、Compact inactive Sessions 开关、Inactive time before compaction 与 Upper limit for inactive time 输入框，以及 Naming prompt 编辑区。初始状态为自动标题开启、自动分组关闭、空闲压缩关闭、Utility model 使用 Same as the Session，空闲时间取默认值 50 与 59 分钟。

Utility model、Automatic session titles、Automatic session grouping 与 Compact inactive Sessions 在更改后立即保存，保存结果显示在页面顶部。Utility model 的第一项是 Same as the Session；其余选项来自已启用的模型，选择结果用于命名与分组请求。

Compact inactive Sessions 控制空闲压缩。开关说明表示 Pi-Ark 在 Session 的不活动时长达到 Inactive time before compaction 且小于 Upper limit for inactive time 时压缩该 Session 的上下文，压缩作为后台工作执行，浏览器没有打开该 Session 时同样执行。开关切换后立即保存，成功提示为 `Idle compaction enabled.` 或 `Idle compaction disabled.`。

Inactive time before compaction 与 Upper limit for inactive time 是数值输入框，初始值为 50 与 59，取值范围为 5 到 1440 分钟，Upper limit for inactive time 必须大于 Inactive time before compaction。输入框在失去焦点或按下 Enter 时提交。合法的值立即保存，页面顶部显示 `Idle compaction time saved.` 或 `Idle compaction upper limit saved.`。值与已保存值相同时页面只整理输入框的显示内容。不是整数或超出 5 到 1440 时，输入框下方显示 `Enter a whole number of minutes from 5 to 1440.`，输入内容恢复为已保存的值。下界大于等于上界时，页面显示 `The value must be less than Upper limit for inactive time (<maxMinutes> minutes).`。上界小于等于下界时，页面显示 `The value must be greater than Inactive time before compaction (<minutes> minutes).`。

开关关闭时输入框仍然可以编辑，保存期间输入框不可操作，开关仍然可以点击。

空闲压缩只处理未归档、不属于 Subagent、存在 message 且当前没有运行中工作的 Session。Session 的不活动时长达到上界时 Pi-Ark 保持原状，进程停止期间经过的时间窗口不补做。

Naming prompt 使用代码编辑样式的文本框，指令会附加在会话上下文之后发送。该指令不写入会话记录，后续模型请求也不包含它。Save naming prompt 在内容为空、超过 4000 个字符或与已保存内容一致时不可操作；Reset to default 把文本框恢复为内置指令，仍需保存。保存失败时区块内显示原因。

### Memory

**Settings → Memory** 集中配置四个选项（**Enable Memory**、**Include short index**、**Use entries needing review**、**Proactive suggestions**）。初始状态为 Memory 关闭、短索引关闭、Agent 使用待复核条目、主动提议关闭。用户可选择 Workspace，为每个选项分别指定继承全局、开启或关闭。Workspace 选择器与覆盖选项使用 Pi-Ark 的共用下拉菜单。展开覆盖选项的菜单时，菜单可以加宽以完整显示 **Use global default**。选项旁显示全局默认值和所选 Workspace 的生效值。保存提示位于设置组底部，开关和设置行保持原位。窄屏时，分类栏会滚动到当前类别的标签。

展开 **Proactive suggestion prompt** 可查看 Pi-Ark 内置的主动提议提示词。页面标明该段是否在所选 Workspace 的主 Session 中生效。**Enable Memory** 和 **Proactive suggestions** 均开启时，该段会在主 Session 的下一轮加入。短索引独立配置，建议仍由用户审阅并确认。

### Skills

Skills 类别按固定顺序显示三段列表：Built-in skills、Global skills 和 Workspace skills。Built-in 区域说明 skill 随 Pi-Ark release 更新；Global 区域说明 skill 来自 Pi-Ark agent 目录与 `~/.agents/skills`；Workspace 区域说明 skill 来自 `.pi-ark/skills`、`.pi/skills` 与 `.agents/skills`，顶部提供 Workspace 选择器，默认使用 URL 指定的 Workspace，没有指定时使用第一个 Workspace。

每一行包含启用复选框、skill 名称、来源标记（Built-in 或 Managed）、状态（Enabled、Disabled 或 Explicit only）、description、skill 目录和 View。勾选或取消勾选后立即保存，页面显示 Saving selection；保存完成后通知 `Skill selection saved. New Sessions use the updated set.`，列表按服务端返回结果更新。保存失败时恢复服务端列表并显示错误。Built-in skill 行同样可以停用；停用记录按名称保存，release 更新后继续有效。

页面顶部显示启用 skill 数量、模型可见 description 的总字符数和估算 token；Explicit only 的 skill 不进入模型可见 description 统计。Refresh 重新扫描全部来源目录。扫描失败、同名 skill 冲突或 skill 文件解析失败时，Diagnostics 区域列出路径与说明。View 展开 Source、Scope、Origin、Mode 与 Location；Origin 显示 skill 来自 Pi-Ark、项目 `.pi`、项目 `.agents` 或用户 `.agents` 目录。正文通过 Terminal 打开该目录下的 SKILL.md 阅读。

`browser` 是内置 skill，它的启用状态由 `playwright` MCP server 控制。该行不显示启用复选框，只显示由 MCP 控制的状态；`playwright` 未启用时状态为 Disabled，并显示 “Enable playwright in MCP to use this skill.”，用户到 MCP 类别打开 `playwright` 后该 skill 随之启用。

### MCP

MCP 类别使用一个列表显示所有 server，列表使用 URL 指定的 Workspace，没有指定时使用第一个 Workspace。每行包含名称、来源（Built-in、User 或 Project (.pi/mcp.json)）、启用开关、连接状态、Transport、Exposure、注册动作数量（Registered actions）和诊断。Project 来源的开关写回工作区 `.pi/mcp.json`。`playwright` 行额外显示 Advanced capabilities 开关，默认开启；开启时 `args` 带 `--caps=config,network,storage,devtools,vision`，关闭时移除该参数。该开关只在 `playwright` 启用后可操作，未启用时显示为禁用并提示先启用 server。连接状态取 Starting、Connected、Needs sign-in、Failed 或 Disabled。`playwright` 行额外显示 Recommended 标记和 Browser runtime 区域。`exa` 是内置的远程 server，默认启用，提供网页检索与页面抓取，行内没有高级能力开关与浏览器运行时区域。

启用开关保存 server 的 `enabled` 字段。启用 `playwright` 时，页面先检查浏览器运行时；未安装或上次安装失败时自动开始安装 Chromium headless shell，并在 Browser runtime 区域显示 Installing 状态与目标目录，页面轮询安装状态。安装完成后保存启用状态；安装仍在进行或失败时，server 保持未启用，页面显示对应提示，失败日志显示在 `playwright` 行内。其他 server 的开关直接保存。

`playwright` 行显示 Browser runtime 状态（Not installed、Installing、Installed 或 Failed）、已安装版本与目标目录。Needs sign-in 的行显示 `pi-ark mcp login <server>` 命令提示。页面不提供添加、编辑、删除和 OAuth 登录按钮；server 定义通过 `pi-ark mcp` 命令或直接编辑 `mcp.json` 管理。登记进 Pi-Ark 的 Workspace 按已信任项目处理，项目 `.pi/mcp.json` 里的 server 出现在列表中并带 Project 来源。配置文件解析失败或 `pi-ark mcp list --json` 返回错误时，列表上方显示 Configuration errors。

Refresh 重新执行列表读取并更新连接状态、注册动作数量和诊断。页面首次进入 MCP 类别时读取一次，停留在该类别期间不自动刷新。打开时先读取 `mcp.json` 渲染 server 行，行内状态显示 Checking connection、注册动作显示 `—`；随后连接 server 的请求完成后填入连接状态、工具数量与诊断。连接失败时保留已渲染的行并显示错误提示。列表为空时显示 `pi-ark mcp add <name>` 提示。

### Extensions

Extensions 类别显示用户扩展目录、已加载扩展数量、注册工具数量和扩展列表。列表使用 URL 指定的 Workspace，没有指定时使用第一个 Workspace。每行包含名称、加载状态（Loaded 或 Failed）、注册工具数量、扩展路径、工具标记、命令和诊断。工具标记显示工具名，带 ` · on demand` 表示工具已注册但没有自动激活；不带该后缀表示模型可以直接调用。扩展命令同时进入 Composer 的 `/` 列表，选中后插入 `/命令名`。加载失败的行显示错误原因，没有注册工具的扩展显示 No tools registered。

Refresh 重新读取扩展目录与加载结果，然后批量刷新符合条件的空闲 Session。通知会显示完成刷新的 Session 数量；没有 Session 完成刷新时，通知提示新建 Session 可使用更新后的扩展。页面首次进入 Extensions 类别时读取一次，停留在该类别期间不自动刷新。页面不提供启用开关、安装与删除按钮；用户把 `.ts` 或 `.js` 文件放入 Install directory 显示的目录，或放入包含 `index.ts` 或 `index.js` 的目录、包含 `pi.extensions` 声明的 `package.json` 目录，然后新建 Session。列表为空时显示添加文件的提示。

扩展的交互式 UI 调用在 Pi-Ark 中返回空结果。扩展可以通过事件钩子、注册工具、命令与会话状态写入工作。

### 配置的生效方式

pi 加载 Global prompt 资源后加入 Global system prompt append。Pi-Ark 在创建 Session runtime 或执行 [`/reload`](#composer) 时重新读取这项设置。文件与搜索工具（`read`、`bash`、`edit`、`write`、`ls`、`grep` 和 `find`）在父子 Session 新建和恢复时统一启用，effective prompt preview 使用相同的文件与搜索工具。父子 Session 自带 `read_pi_ark_link`，父 Session 还自带 `subagent` 与 `subagent_message`，子 Session 的后续委派由父 Session 组织。

保存 Skill 选择、修改 MCP server 的启用状态或点击 Extensions 的 Refresh 后，Server 批量更新符合条件的空闲 Session。正在运行的 Session 继续使用当前资源。新建 Session 使用最新资源。

`playwright` 的浏览器运行时安装在 Playwright 的浏览器缓存目录：设置 `PLAYWRIGHT_BROWSERS_PATH` 时取该变量的值，否则 Linux 使用服务账号 home 下的 `.cache/ms-playwright`，macOS 使用 `Library/Caches/ms-playwright`，Windows 使用 `%LOCALAPPDATA%` 下的 `ms-playwright`。Files 的设置保存后立即用于所有 Workspace 的后续文件请求。Terminal 的 Server shell 设置在新建 Tab 时生效，已有 Tab 继续使用各自启动时的配置。浏览器的 Font family 和 Font size 在修改后立即应用到该浏览器已打开的 Tab，Reset font defaults 恢复默认字体列表和 13 px 的字号；字号范围为 10–30 px。

## 桌面与移动布局

桌面侧栏可以折叠，并可以通过 separator 拖动到 220 至 460 px。侧栏折叠状态、侧栏宽度、Files 文件列表宽度、Workspaces 展开状态、conversation width 和 theme、字号、reasoning 显示与 Markdown 换行设置存放在浏览器 localStorage。Session snapshot、draft、attachments 与 disclosure 状态使用最多 50 个 Session 的 IndexedDB cache，并按实例与账号隔离；Settings → Maintenance 可以清理。Terminal 的字体设置和每个 Workspace 最近选择的 Tab 也保存在 localStorage，Terminal 的 xterm 界面状态保存在当前页面的内存中。

移动端使用 drawer sidebar 和顶部 mobile bar。drawer 打开时，scrim 覆盖 drawer 之外的完整应用内容，其中包括页面 header、composer 和其他浮动控件；drawer 位于 scrim 上方。点击页面入口或 Session 后，drawer 自动关闭。Composer、对话框和 Settings actions 使用适合窄屏的布局。Composer 的 model 下拉箭头位于 model 按钮内，停止键位于输入区右侧，展开的模型列表与输入区对齐。

## 对话框与反馈

普通对话框共享紧凑的 card、header、field 和 action 样式。Delete 与 Disconnect Provider 等会删除数据的操作使用 danger 样式；Rollback 使用 neutral secondary 样式。

异步操作通过页面 status、Settings notice、dialog error 或全局错误提示反馈。Copy Markdown、Copy internal link 和 device code copy 使用短暂的 Copied 状态确认操作完成。
