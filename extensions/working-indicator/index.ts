/**
 * working-indicator.ts — 语义化 working spinner 文案 + 状态读数
 *
 * pi 内置的 working loader 在流式期间只显示一句固定的 "Working"，看不出当前
 * 在做什么。这个扩展用 `ctx.ui.setWorkingMessage()` 显示当前状态与 Think 文本流，
 * 同时通过 `setStatus("working-stats", …)` 把当前段的 token 数与运行时长发布给 statusline。
 *
 * 状态全称：
 *   bash 工具          → Tools Calling
 *   read 工具          → Reading
 *   edit 工具          → Editing
 *   write 工具         → Writing
 *   模型推理中         → Thinking
 *   其他（含未知工具） → Working
 *
 * 有 Think text flow 时直接把它放在 spinner 后面，不加任何图标或前缀，例如
 * `⠋ which is a notable architectural smell.`；没有 Think text flow 时显示完整状态词 +
 * `(esc to interrupt)`，例如 `⠏ Tools Calling (esc to interrupt)`，不再保留尾随省略号。
 * Think 文本流沿用 `thinkingText` 暗色 + 斜体，并单独参与扫光；标签扫光与它互斥：
 * 有 Think 文本流时只扫文本流，没有时才扫完整状态词，`(esc to interrupt)` 保持 muted 静态。
 *
 * 数字读数（`D · ↓ N tokens`，无括号，例如 `0m 23s · ↓ 4550 tokens`）不再挤在 spinner 里，
 * 而是由 statusline 第三行左侧以 muted 显示；没有当前活动段时只显示时长 `D`。
 *
 * statusline 读数时间始终带分和秒：<1h 用 `0m 23s` / `2m 43s`，≥1h 用 `1h 23m 32s`；
 * 回合结束符沿用旧的 `formatDuration`（<60s 仍可显示 `42s`）。
 *
 * token 口径说明：`↓ N tokens` 是**当前这一小段的产出量**，不是回合累加值。每次推理段
 * （`thinking_start`）、每次工具参数段（`toolcall_start`）都从 0 重新开始数 —— 否则一个
 * 回合里跑几次工具，数字会一路涨上去，看不出「这次 bash 命令有多大」。实现上按段类型
 * 分成独立的计数器（推理段 / 工具参数段各一份），显示的数跟着当前文案走：`Thinking` 配
 * 推理段的数，`Tools Calling` / `Reading` / `Editing` / `Writing` 配工具参数段的数。
 * 正文段（`text_delta`）刻意不计：它从不显示，累加只会污染后面几段的数。
 *
 * 四个实测得来的实现前提（都验证过）：
 *   1. **`usage.output` 在流式期间恒为 0**（probe 实测：thinking_start /
 *      toolcall_start / 多个 text_delta 时点全是 0），所以 token 数只能从
 *      流式字符估算，不能读 usage。
 *   2. **`toolcall_start` 的 `partial.content[contentIndex].name` 已经带
 *      工具名**（probe 实测 `block.type=toolCall block.name=bash`），所以
 *      参数还在流式生成时就能显示工具态，不必等到 `tool_execution_start`。
 *   3. 现有扩展没人用过 `setWorkingMessage` / `setWorkingIndicator`（grep
 *      0 命中；`setStatus` 只被 simple-task / cwd-statusline 用在 footer），
 *      所以不存在同名覆盖冲突。
 *   4. **`toolcall_checkpoint` 不在扩展能看到的事件联合里** —— pi-ai 的
 *      `AssistantMessageEvent` 只有 start / text_* / thinking_* /
 *      toolcall_{start,delta,end} / done / error；checkpoint 是 TUI / session
 *      编码器内部用的 `MessageFrame`，在事件流下游。所以每个参数 delta 都会
 *      以 `toolcall_delta` 到达扩展，段级计数本身就是完整的，不需要为恢复会话的
 *      catch-up 补一段（补了反而会和 delta 重复计数）。
 *
 * 时长口径说明：秒数是**回合级**时钟（从 `agent_start` 起算），不是每个活动
 * 各自计时。这样 `Working` 和 `Tools Calling` 发布到 statusline 的时长是同一个数，
 * 不会因为状态切换而跳回 0 —— 切换活动时时钟若重置，读秒就失去了"这个回合
 * 已经花了多久"的意义。**token 数正好相反，是段级的**：时长答"这个回合跑了多久"，
 * token 答"当前这一段产出了多少"，两个口径刻意不同。
 *
 * 当前回合用户输入仍会压平并（必要时）异步压成一句 Prompt 摘要，但它不再挤在 spinner 行尾：
 * 这里通过 `setStatus("working-prompt", …)` 发布纯文本，由 statusline 固定在第三行显示
 * `✦ …`。压平规则见 `flattenPrompt`：
 * 多行折成一句（行间按两侧字符决定补不补空格，CJK 折行处不插空格）、缩进 / 制表符 /
 * 连续空格折叠、ANSI 转义与零宽字符剥掉、Markdown 排版噪声（列表符号 / 引用 / 标题 /
 * 代码围栏标记行）剥掉 —— 截断针对整段而不只是第一行。几个要点：
 *   - 提示词有**两个捕获口**（共用同一个 `applyPrompt`）：
 *     - `input` 事件（"Fired when user input is received, before agent processing"）：
 *       普通消息就是用户敲的原文，skill / 模板命令是展开前的原始命令行。**扩展命令
 *       （如 /init）例外** —— pi 在 `input` 事件之前就把原始命令行消费掉了
 *       （`agent-session.prompt()` 先走 `_tryExecuteExtensionCommand`，命中即 return），
 *       扩展能看到的只有命令 handler 经 `sendUserMessage` 发出的那段提示词，所以 /init
 *       显示的是它构造的提示词压平后的前排字符而不是 "/init …"。
 *     - `message_start` 事件（**只看 `role === "custom"` 且 `display !== false`**）：补
 *       `pi.sendMessage(..., { triggerTurn: true })` 这条**不发 `input`** 的路 —— `/send`
 *       的对端接收、connect 的 reply 回注等。根因与取舍见那个 handler 上方的注释。
 *   - 压平在捕获时**算一次并缓存**（`promptText`），不在每次 refresh 里重算 ——
 *     refresh 每个流式 delta 都会跑，几十 KB 的粘贴不能每次都重新扫一遍。
 *   - 流式中 steer / followUp 也会触发 `input`，摘要跟着更新成最新一条指令。
 *   - **长提示词会异步请模型压成一句话**（`summary-request.ts` 决策 / 提示词 / 清洗，
 *     这里只负责发请求与回包护栏）：原文超过可用宽度 `PI_WORKING_SUMMARY_TRIGGER` 倍
 *     （默认 1，即只要放不下就压）时，拿**同一个可用宽度**算出一个目标列数，让
 *     模型按「一句话说清这段提示词要干什么」返回；请求与主回合并行，不 `await`、不阻
 *     塞任何渲染路径；回来了就顶掉原文，没回来 / 超时 / 报错 / 返回空串就一直显示截断
 *     后的原文，并隔 `PI_WORKING_SUMMARY_RETRY_MS`（默认 3s）**再试一次** —— 每个提示词
 *     最多请求两次，第二次仍失败就放弃（新提示词 / 回合结束会作废待重试的那次）。摘要
 *     回来超长也不追问：按可见宽度正常截断就行（再要一次只会让这一格来回跳）。压平后的
 *     原文也参与判断（不像旧实现那样只看第一行）：只要整段超出阈值就请求，所以多行
 *     粘贴的长提示词同样能拿到摘要。
 *     代价：本机网关给这些模型路由在 `extra_body` 里**写死了 thinking**
 *     （`thinking: {type: enabled}` + `reasoning_effort: max`，客户端关不掉），所以这次
 *     请求一定带着思考：实测 3-20s、600-1400 个 thinking token。默认用当前会话模型，
 *     想省钱 / 提速可以 `PI_WORKING_SUMMARY_MODEL=provider/modelId` 换成便宜快的模型，
 *     或者 `PI_WORKING_SUMMARY_LLM=off` 整个关掉。
 *   - spinner 行尾只服务于 Think 文本流；数字读数与 Prompt 摘要由 statusline 第三行统一排版，
 *     沿用原来的半屏上限，超宽截断时才由截断留下 `…`（放得下不主动补），不再需要把
 *     working message 凑到终端整宽。
 *   - 模型请求仍用 `availableSummaryTextWidth` 计算目标长度，所以要求模型写的长度与专用行
 *     最终可显示的宽度保持一致。
 *   - 开关：`PI_WORKING_SUMMARY=off` 整段关闭；`PI_WORKING_SUMMARY_LLM=off` 只关掉
 *     模型压缩（退回「压平 + 截断」）；`PI_WORKING_SUMMARY_TRIGGER=<n>` 调触发倍数
 *     （默认 1 = 只要放不下就请求；调大则先容忍截断，见 `SUMMARY_TRIGGER_RATIO`）；
 *     `PI_WORKING_SUMMARY_MODEL=provider/modelId` 指定摘要模型（缺省用
 *     当前会话模型，也可以用便宜快的模型，摘要只是个附带请求）；
 *     `PI_WORKING_SUMMARY_GAP=<n>` 调整请求预算里的最小间隔（默认 1 列）。
 *
 * ## spinner 幻彩帧（`spinner-frames.ts`）
 *
 * pi 的 working spinner 是十帧盲文 + 单色 accent。本扩展把它换成**同族盲文按调色板轮换颜色**
 * 的幻彩帧：accent → success → warning → syntaxKeyword → toolDiffAdded → toolDiffRemoved →
 * toolTitle，每色 ≈1.5s（19 帧 × 80ms = 1520ms；1500ms 不是 80ms 的整数倍，取最近的 19 帧，
 * 差 1.3%；初版 400ms → 800ms → 1520ms，一路按需求放慢），旋转速度与 pi 默认完全一致
 * （同一套十帧盲文、同一个 80ms 帧间隔），所以看着只是「那只熟悉的 spinner 在变色」。
 *
 * 帧表只能**预烘颜色**：`ctx.ui.setWorkingIndicator({ frames })` 的自定义帧是 verbatim 渲染的
 * （pi 的 Loader 里 `renderIndicatorVerbatim` 为真时不套 `spinnerColorFn`），颜色得自己带在帧
 * 字符串里。于是换主题后必须重装帧表 —— `refresh()` 每秒读主题时顺手比一下色板指纹（同主题
 * 稳定、换肤必变），变了才重装（重装会把动画相位复位，所以不能进每秒 tick 里无脑调）。
 * 帧表怎么排、色槽撞车怎么去重、单色主题怎么降级，全在 `spinner-frames.ts` 头注释里（纯模块，
 * 12 条 `node --test` 用例）。
 *
 * 三个装帧表的时机：
 *   - `agent_start`：回合开始、spinner 还没渲染，相位复位看不见；同时把「上一回合被
 *     `ask_user_question` 顶掉」与「换会话时 pi 的 `resetExtensionUI()` 把 indicator 还原成
 *     默认帧」这两种情况一并补回来。
 *   - `refresh()` 里的指纹比对：`/theme` 换肤后一秒内自愈。
 *   - `ask_user_question` 的 `tool_execution_end`：那个扩展在问卷期间冻结 spinner（单帧 ⠿），
 *     退出时无参 `setWorkingIndicator()` 恢复的是 **pi 的默认帧**（它不知道本扩展的彩帧），
 *     所以问卷一结束就补装，免得这一回合剩下的时间掉回单色。
 *
 * 七个色槽在当前主题里可能撞色（实测 pi-coder-summer-night 的 success == toolDiffAdded、warning ==
 * toolTitle），撞车的只留一个；如果最后只剩一种颜色（单色主题 / `NO_COLOR` / 恒等 `fg`），
 * 干脆不下发帧表、保持 pi 默认 spinner —— 装一张每帧长得都一样的「动画」表没有意义。
 * 开关：`PI_SPINNER_RAINBOW=off` 回到单色 accent；`PI_SPINNER_COLOR_HOLD=<帧数>` 调每种
 * 颜色持续多久（默认 19 帧 ≈ 1.5s；1 = 每帧一换，在 80ms 帧率下是频闪，不是幻彩）。
 *
 * ## Think 行尾文本
 *
 * 对话内容里的 thinking block 由 `thinking-collapse.ts` 在组件建树前过滤掉，因此不会再留下
 * `Think:` 区域或 `Thought for …` 收尾。reasoning delta 到达时，这里直接把摘要器选出的短句接到
 * spinner 后面（直接显示 `<文本流>`，无图标）：正文沿用 `thinkingText` 暗色 + 斜体，只有正文
 * 参与扫光，放不下就从尾部省略。段落摘要沿用 `summary.ts` 的随机冷却，正文用 `think-spinner.ts`
 * 在同一状态上收口。
 *
 * Think 结束后不立刻撤掉行尾文本：`thinking_end` / `toolcall_start` 会把最后一帧冻结成残影，
 * bash / read / write 等流式参数与工具执行阶段继续保留（状态读数仍跟着当前工具走，spinner
 * 不显示工具前缀）。
 * 残影一直留到旁白开始（`text_start` / `text_delta`）、下一段 Think 开始或回合收尾；这样
 * “Think 刚结束就空白”的断层消失，又不会被旁白和后续工具反复带回来。
 *
 * ## 标签扫光（`label-shadow.ts`）
 *
 * 用户 2026-10-28 要的效果：一道有渐变的黑影**从左到右快速划过整个状态词**，像有个东西飞过去
 * 遮住了光，单词中间被压暗一下又立刻亮回来；**两秒一次**。压暗方式是**字色混向黑**（用户定：
 * 不用 `\x1b[2m` 那种由终端自己决定深度的 faint，也不用主题的 muted 槽）。
 *
 * 用户 2026-12-17 定：标签扫光与 Think 文本扫光互斥。有 Think text flow（live 或工具阶段残影）
 * 时只扫 Think 文本，前面不显示任何前缀；没有 Think text flow 时，完整状态词
 * （`Tools Calling` / `Thinking` / `Working` 等）统一开启扫光，`(esc to interrupt)` 保持静态。
 *
 * 时间轴是**恒定速度**而不是「每周期固定时长」（用户定：不管单词多长，划过的速度一样）：
 * 默认 20 列/秒，两秒一趟 ⇒ 一趟能走 40 列。`Working`（7 列）约 0.65s 飞过、剩下 1.35s 词上
 * 无影子。
 *
 * **跨状态连续**（用户 2026-10-28 定）：影子位置只由**回合时钟**决定（`shadowColumnAt`），与标签
 * 宽度无关。所以扫到单词一半时状态切换了，影子在**原位置**继续往右扫（换个更长的词就是同一道
 * 影子接着走）；如果新标签比影子位置还短（影子已经飞到它后面），这一帧就不画，**等两秒间隔
 * 到点再从左边重来** —— 不会出现「影子瞬移回句首」。
 *
 * 实现上三件事值得记住：
 *   - **定时器是自排程的一次性 setTimeout，不是 50ms interval**：`shadowSchedule` 返回
 *     「下一帧要等多久」，静止段里那个值就是「下一趟开始还有多久」，所以 2/3 的时间一次重绘
 *     都不发。流式期间 `message_update` 每秒会调几十次 `refresh()`，所以重复排帧要按
 *     「到点时刻差 < 5ms 就当同一帧」去重，否则定时器一直在被推倒重建。
 *   - **静止段与带子完全在标签外的那两帧必须走 `paint.plain(label)` 一条路径**：`refresh()` 靠
 *     `message === lastMessage` 去重，如果静止时把标签拆成 7 个同色段，字符串就每周转都不一样，
 *     会变成每秒几十次无用重绘。`shadowSegments` 在这两种情况下返回 `null`。
 *   - **颜色只从主题的活值现取**（`theme.colors[LABEL_COLOR]` + `theme.getColorMode()`）：换肤后
 *     下一个 1s tick 自然就用新色，不需要额外的失效逻辑；拿不到具体色值（主题 `text` 是空串 /
 *     终端没报颜色 / pi-tui 缺那几个函数）就退回静态标签 —— 不猜颜色。
 *
 * 开关：`PI_LABEL_SHADOW=off` 整个关掉；`PI_LABEL_SHADOW_PERIOD_MS` / `_SPEED`（列/秒）/
 * `_BAND`（带宽列数）/ `_STRENGTH`（深处压暗比例，默认 0.72）四个旋钮，默认值见
 * `DEFAULT_SHADOW_TIMING`。
 *
 * ## bash 行尾 `●`（2026-12-05 按用户要求整段删除）
 *
 * 曾经的做法：bash 执行超过 1 秒后在 `⠼ Tools Calling (…)` 行尾挂一颗 `●`，按 500ms 亮灭闪。
 * 用户 2026-12-05 要求「闪烁动画去掉、`●` 本身也不要」：登记簿、门槛、亮灭节拍、排程定时器、
 * 拼在左段末尾的那 2 列，全部从这里删掉；`bash-spinner.ts` 与它的用例保留但不再被引用。
 *
 * 同一轮修过的标签口径保留：`executingTools` 用 `toolCallId → 工具名` 的 Map —— 并行批次里
 * 先结束的工具不会把还在跑的工具名清掉。标签仍取最后启动的那个。
 *
 * ## 回合结束符 `✻ Churned for 3m 37s · done 11:52 PM`（turn-marker.ts）
 *
 * 用户 2026-10-07 定：一轮对话跑完 spinner 直接消失、不留痕迹，要求把它原地换成一条静态
 * 结束符。文本 / 词表 / 时钟 / 条目契约都在 `turn-marker.ts`（十个词随机取一个、12 小时制
 * `11:52 PM`、整行 dim 色 —— 与 recap 行里 `Recap:` 标签同档；纯模块，单测在
 * `turn-marker.test.ts`）；这里只管时机与落点：
 *   - 落点是**会话条目**（`pi.appendEntry(TURN_MARKER_ENTRY_TYPE, { text })` +
 *     `pi.registerEntryRenderer`），不是编辑器上方的 widget（用户 2026-10-26 定，替换
 *     10-07 的 widget 方案）。widget 那条路的病根：它占的是编辑器上方那一格，`agent_start`
 *     时必须显式清掉（否则盖在活 spinner 上）⇒ **用户一敲下一句，上一回合的结束符就消失了**。
 *     会话条目活在 chat 流里，往上滚仍在、`/resume` 与重开也仍在。`type: "custom"` 的条目
 *     不进模型上下文（pi 的 `convertToLlm` 直接丢弃），所以零 token 成本；也不再需要 widget
 *     那套「行尾补空行」间隔补偿 —— `CustomEntryComponent` 自带一条前导空行。
 *   - 时机：`agent_settled`（回合真正结束 —— `agent_end` 之后还可能自动重试 / 压缩 / 排队消息）。
 *     时长 = `agent_start` → `agent_settled` 的墙钟，复用 spinner 读秒的同一个 `formatDuration`，
 *     结束时长不会与 spinner 最后一帧对不上。
 *   - 只认正常完成：结局在 `agent_before_settle` 记下（`agent_settled` 不带载荷），`aborted` /
 *     `error` 不写 —— ESC 打断保持现状，spinner 直接消失。
 *   - **还有后台任务在跑就不写**（2026-12-15 修复，见下）。
 *   - 不做任何清理：条目一旦写进会话就是历史，`agent_start` 不再碰它（这正是这次改动的目的）。
 *   - 开关 `PI_TURN_MARKER=off`。
 *
 * ## 为什么还有后台任务在跑时不写结束符（`workStillPending`）
 *
 * `run_in_background` 的任务终态会发 `<background-task-notification>` 并 `triggerTurn`。
 * 如果它落在 `agent_settled` 之后到达，就会在已写的结束符下面再起一轮，把「· done HH:MM」
 * 顶进内容流中间（实测 5 任务用例：结束符写于 12:07:57.335，bg_5 在 12:07:57.390 才结束，
 * 通知随即起下一轮）。判据由 background-tasks 扩展回：有 running 任务、有 pendingNotices
 * 待投递、或有终态任务正在 `finishTask`（worktree 清理 → 入队通知）里，都算还有后台工作；
 * 探不到同样 fail-open。
 *
 * 代价：每个正常完成的回合多一次进程内 RPC，对端不在时等一次超时 —— pi 的 `EventBus` 只
 * 暴露 `emit`/`on`/`clear`（`dist/core/event-bus.js`），**没有 listenerCount**，无法在
 * 「没对端」时零成本短路，所以超时值是这里唯一的成本旋钮
 * （`PI_TURN_MARKER_PROBE_TIMEOUT_MS`，默认 300ms）。探测放在 completed 判断**之后**，
 * 被打断 / 报错的回合一次都不问。
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import * as piTui from "@earendil-works/pi-tui";
import {
	DEFAULT_MIN_GAP,
	availableSummaryTextWidth,
	flattenPrompt,
} from "./working-summary.ts";
import {
	DEFAULT_FRAMES_PER_COLOR,
	SPINNER_INTERVAL_MS,
	buildSpinnerPalette,
	type SpinnerPalette,
} from "./spinner-frames.ts";
import {
	DEFAULT_TRIGGER_RATIO,
	TARGET_WIDTH_RATIO,
	buildSummaryRequestPrompt,
	cleanSummaryText,
	planSummaryRequest,
} from "./summary-request.ts";
import { buildContinuationSummaryPrompt, isContinuationPhrase } from "./summary-continuation.ts";
import {
	DEFAULT_SHADOW_TIMING,
	labelWidth,
	paintLabel,
	shadowSchedule,
	shadowSegments,
	type ShadowPaint,
	type ShadowTiming,
} from "./label-shadow.ts";
import { hasActiveBackgroundWork } from "../background-tasks/probe.ts";
import { PROMPT_STATUS_KEY, WORKING_STATS_STATUS_KEY } from "./prompt-status.ts";
import {
	advanceThinkSpinner,
	formatThinkSpinnerBody,
	formatThinkSpinnerFlow,
	type ThinkSpinnerState,
} from "./think-spinner.ts";
import {
	THINKFLOW_CONFIG_FILENAME,
	loadThinkflowConfig,
	saveThinkflowConfig,
	thinkflowConfigPath,
} from "../thinking-collapse/thinkflow.ts";
import { createLightPaint } from "../thinking-collapse/light-render.ts";
import {
	DEFAULT_LIGHT_TIMING,
	lightSchedule,
	lightSegments,
	normalizeLightTiming,
	paintLight,
	type LightPaint,
	type LightTiming,
} from "../thinking-collapse/light.ts";
import {
	TURN_MARKER_ENTRY_TYPE,
	formatEndClock,
	formatTurnMarker,
	pickTurnVerb,
	turnMarkerTextFromEntry,
} from "./turn-marker.ts";
import { formatTerminalTitle } from "./terminal-title.ts";

type ActivityKey = "thinking" | "tools" | "edit" | "write" | "read" | "working";

/**
 * 有 Think text flow 时直接显示文本流，不带前缀；没有 Think text flow 时显示完整状态词 +
 * `(esc to interrupt)`，避免 spinner 太单薄。
 */
const ACTIVITY_FULL_LABELS: Record<ActivityKey, string> = {
	thinking: "Thinking",
	tools: "Tools Calling",
	edit: "Editing",
	write: "Writing",
	read: "Reading",
	working: "Working",
};
const TOOL_ACTIVITY: Record<string, ActivityKey> = {
	bash: "tools",
	edit: "edit",
	write: "write",
	read: "read",
};
const INTERRUPT_HINT = "(esc to interrupt)";
/**
 * 问卷工具名（`ask-user-question/` 扩展注册的）。它在问卷期间把 working indicator 冻结成单帧、
 * 退出时无参恢复成 pi 的**默认**帧（见文件头「spinner 幻彩帧」），所以本扩展要在它结束时补装彩帧。
 */
const ASK_USER_QUESTION_TOOL = "ask_user_question";

/**
 * 弹窗期间 spinner 冻结在这一帧（与 `ask-user-question` 扩展同字同族：盲文全集字符，
 * 看起来是「spinner 停住了」而不是换了个东西）。pi-tui Loader 对单帧 indicator 不起
 * 动画定时器，所以冻结帧 = 停掉 80ms 重绘。
 */
const FROZEN_SPINNER_FRAME = "⠿";

/** spinner 标签用正文色（正常白）；Think 文本流仍走 thinkingText 暗色 + 斜体。 */
const LABEL_COLOR = "text";
/** running message 行尾 Think 文本的样式：沿用 thinking 块的暗色 + 斜体。 */
const THINK_TEXT_COLOR = "thinkingText";
const ITALIC_ON = "\u001b[3m";
const ITALIC_OFF = "\u001b[23m";

/**
 * spinner（"⠧ " 2 列）+ Text 组件 paddingX（左右各 1 列）占掉的列数：
 * working message 的可见宽度预算 = 终端列数 − 4（见文件头注释）。
 */
const SPINNER_AND_PADDING_COLUMNS = 4;

const SUMMARY_ENABLED = (process.env.PI_WORKING_SUMMARY ?? "").toLowerCase() !== "off";
/**
 * 提示词太长时请模型压成一句话的开关（`PI_WORKING_SUMMARY_LLM=off` 关掉，退回「只截断」）。
 * `PI_WORKING_SUMMARY=off` 时整段摘要都不显示，自然也不用请求。
 */
const SUMMARY_LLM_ENABLED = SUMMARY_ENABLED && (process.env.PI_WORKING_SUMMARY_LLM ?? "").toLowerCase() !== "off";
/**
 * 延续短语的摘要延续开关（`PI_WORKING_SUMMARY_CONTINUATION=off` 关掉，退回「短语原样显示」）。
 * 依赖 LLM 摘要：关掉 `PI_WORKING_SUMMARY_LLM` 时这条路径自然也不存在。
 */
const SUMMARY_CONTINUATION_ENABLED =
	SUMMARY_LLM_ENABLED && (process.env.PI_WORKING_SUMMARY_CONTINUATION ?? "").toLowerCase() !== "off";
/**
 * 超过可用宽度的多少倍才请求摘要（`PI_WORKING_SUMMARY_TRIGGER`，默认 1）。
 * 1 = 只要放不下（哪怕只多一列）就请求；调大则先容忍截断：1.2 ≈ 截断丢掉近两成原文才压，
 * 2 = 丢掉一半以上才压。小于 1 的值无意义（退回默认）。
 */
const SUMMARY_TRIGGER_RATIO = (() => {
	const parsed = Number.parseFloat(process.env.PI_WORKING_SUMMARY_TRIGGER ?? "");
	return Number.isFinite(parsed) && parsed >= 1 ? parsed : DEFAULT_TRIGGER_RATIO;
})();
/**
 * 摘要请求用哪个模型（`PI_WORKING_SUMMARY_MODEL=provider/modelId`，如 `litellm-any/deepseek-flash`）。
 * 缺省 / 解析不到时用当前会话模型 —— 摘要只是个附带请求，不该因为配置写错就消失。
 */
const SUMMARY_MODEL_SPEC = (process.env.PI_WORKING_SUMMARY_MODEL ?? "").trim();
/** 摘要请求的硬超时，到点 abort。本机这些路由都带着强制 thinking，实测一次「压一句话」
 * 要 3-20s（qwen3.8-flash 在 max 档上偏慢），所以比 recap 的 30s 再宽一点；回合结束时
 * 还会提前 abort（那时摘要已经没人看）。超时只是白花一次请求，不影响主任务。 */
const SUMMARY_TIMEOUT_MS = 45_000;
/** 摘要请求失败后的默认重试延时（`PI_WORKING_SUMMARY_RETRY_MS` 覆盖）。 */
const DEFAULT_SUMMARY_RETRY_DELAY_MS = 3_000;
/**
 * 首次请求失败后延时多久再试一次（`PI_WORKING_SUMMARY_RETRY_MS`，默认 3s；0 = 立即重试）。
 * 失败多半是一次抖动（上游 5xx / 连接被掐 / 只出了 thinking 没出正文），隔几秒再要一次
 * 常常就有了；**只重试这一次**（见 `SUMMARY_MAX_ATTEMPTS`）。
 */
const SUMMARY_RETRY_DELAY_MS = (() => {
	const raw = (process.env.PI_WORKING_SUMMARY_RETRY_MS ?? "").trim();
	if (raw === "") return DEFAULT_SUMMARY_RETRY_DELAY_MS;
	const value = Number(raw);
	return Number.isFinite(value) && value >= 0 ? value : DEFAULT_SUMMARY_RETRY_DELAY_MS;
})();
/** 摘要请求最多尝试几次：首次 + 一次重试；第二次仍失败就彻底放弃。 */
const SUMMARY_MAX_ATTEMPTS = 2;
/**
 * 摘要请求的 maxTokens。**必须给 thinking 留足份额**：本机网关给这些路由强制
 * `thinking: {type: enabled}` + `reasoning_effort: max`（`gateway/config.yaml` 的
 * `extra_body`），客户端关不掉；实测「压一句话」光思考就要 600-1400 token，预算给小了
 * 思考会把额度吃光、正文一个字都不剩（实测 80 / 512 / 2048 全被 thinking 吃满）。
 * 1024 在 deepseek-flash / qwen3.8-flash / deepseek-flash-qd 上都稳定留下正文。
 *
 * 另：**不要传 `temperature: 0`** —— 这几个 max 档路由在 0 温度下会退化成停不下来的
 * 长思考（2048 额度也被吃光且零正文），默认温度下 3s 就正常返回。
 */
const SUMMARY_MAX_TOKENS = 1024;
/**
 * 估算 statusline 第三行左侧（树形前缀 + 读数 + 间距）占多宽的余量，只用于请求模型时
 * 算目标长度。请求发生在 `input` 事件里，那时这一回合还没开始、真实读数不存在，只能按
 * `24m 21s · ↓ 13744 tokens` 这类偏长的值估一个保守值：宽终端上真正起作用的是半屏上限，
 * 这个估计只在窄终端里生效，估小了反而会让摘要被截。
 */
const SUMMARY_LEFT_WIDTH_ESTIMATE = 34;
/**
 * 幻彩 spinner 开关（`PI_SPINNER_RAINBOW=off` 回到 pi 默认的单色 accent 十帧）。
 */
const SPINNER_RAINBOW_ENABLED = (process.env.PI_SPINNER_RAINBOW ?? "").toLowerCase() !== "off";
/**
 * 标签扫光开关（`PI_LABEL_SHADOW=off` 关闭，标签回到静态单色）。
 * 动画的时间轴与形状在 `label-shadow.ts`（纯模块，13 条用例）。
 */
const LABEL_SHADOW_ENABLED = (process.env.PI_LABEL_SHADOW ?? "").toLowerCase() !== "off";
/**
 * 扫光的可调参数（都能用 env 覆盖，`PI_LABEL_SHADOW_*`）：周期 / 速度（列每秒）/ 带宽 /
 * 最深处的压暗强度。默认值见 `DEFAULT_SHADOW_TIMING`：两秒一趟、20 列/秒、6 列宽的软边带、
 * 最深处压到原色的 28%。
 */
const SHADOW_TIMING: ShadowTiming = {
	periodMs: envNumber("PI_LABEL_SHADOW_PERIOD_MS", DEFAULT_SHADOW_TIMING.periodMs),
	columnsPerSecond: envNumber("PI_LABEL_SHADOW_SPEED", DEFAULT_SHADOW_TIMING.columnsPerSecond),
	bandColumns: envNumber("PI_LABEL_SHADOW_BAND", DEFAULT_SHADOW_TIMING.bandColumns),
	maxStrength: envNumber("PI_LABEL_SHADOW_STRENGTH", DEFAULT_SHADOW_TIMING.maxStrength),
};
/**
 * spinner 行尾 Think 文本的扫光。沿用旧 Think 展示区的独立旋钮，节奏与带宽不跟标签影子共用：
 * 灯光只作用于 spinner 里的 Think 文本，标签本身仍不扫。
 */
const THINK_LIGHT_ENABLED = (process.env.PI_THINK_LIGHT ?? "").trim().toLowerCase() !== "off";
const THINK_LIGHT_TIMING: LightTiming = normalizeLightTiming({
	periodMs: envNumber("PI_THINK_LIGHT_PERIOD_MS", DEFAULT_LIGHT_TIMING.periodMs),
	columnsPerSecond: envNumber("PI_THINK_LIGHT_SPEED", DEFAULT_LIGHT_TIMING.columnsPerSecond),
	bandColumns: envNumber("PI_THINK_LIGHT_BAND", DEFAULT_LIGHT_TIMING.bandColumns),
});
/**
 * pi 自身按 16ms 节流重绘；扫光算出的逐列间隔可能比它短，封底在这里，免得排出一串永远不会
 * 上屏的定时器。静止段仍由 `lightSchedule` 给出长间隔，不空转。
 */
const THINK_LIGHT_TICK_MS = (() => {
	const raw = Number((process.env.PI_THINK_LIGHT_TICK_MS ?? "").trim());
	return Number.isFinite(raw) && raw >= 5 ? raw : 16;
})();
/** 解析 env 里的正数；缺省 / 解析不出就用默认值（`normalizeTiming` 还会再夹一次范围）。 */
function envNumber(name: string, fallback: number): number {
	const raw = (process.env[name] ?? "").trim();
	if (raw === "") return fallback;
	const value = Number(raw);
	return Number.isFinite(value) ? value : fallback;
}
/**
 * 影子往哪个方向压暗：把标签本色按 `strength` 混向**黑**（用户 2026-10-28 选的「字色压暗」）。
 *
 * 为什么不是 `\x1b[2m`（SGR 2 faint）：那是终端自己决定压多暗，各终端差异极大，而且 faint 与
 * 正文色不是同一条色相 —— 看着像「字变淡了」而不是「一道影子遮住了光」。混向黑能在深浅两种
 * 皮肤上都真的变暗，且两个色值都是主题自己的。
 *
 * 拿不到主题的具体色值（`text` 被设成空串 / 终端没报颜色 / pi-tui 缺函数）时返回 null，调用方
 * 退回静态标签 —— 动画是装饰，任何一步拿不到真色值就不猜。
 */
function createShadowPaint(theme: ExtensionContext["ui"]["theme"]): ShadowPaint | null {
	const ops = SHADOW_COLOR_OPS;
	if (ops === null) return null;
	let base: unknown;
	let mode: string;
	try {
		base = theme.colors[LABEL_COLOR];
		mode = theme.getColorMode();
	} catch {
		return null;
	}
	if (base === undefined) return null;
	const black = ops.rgbColor(0, 0, 0);
	// 每个量化档的转义只算一次：一帧最多 8 段，但每秒可能有 20 帧。
	const ansiCache = new Map<number, string>();
	const ansiFor = (strength: number): string => {
		const cached = ansiCache.get(strength);
		if (cached !== undefined) return cached;
		const ansi = ops.foregroundAnsi(ops.mixColors(base, black, strength), mode);
		ansiCache.set(strength, ansi);
		return ansi;
	};
	return {
		plain: (text) => theme.fg(LABEL_COLOR, text),
		shaded: (text, strength) => `${ansiFor(strength)}${text}\x1b[39m`,
	};
}
/**
 * 回合结束符开关（`PI_TURN_MARKER=off` 关闭，回到「回合结束 spinner 直接消失」）。
 * 关掉后不写会话条目，也不注册渲染器。形状 / 条目契约 / 12 小时制时钟都在 `turn-marker.ts`。
 */
const TURN_MARKER_ENABLED = (process.env.PI_TURN_MARKER ?? "").toLowerCase() !== "off";
/**
 * 结束符的色槽：`dim`，与 recap 行里 `Recap:` 标签同档（用户 2026-10-07 定）。整行
 * （含行首 `✻`）一个色段，所以只有一个槽位。
 */
const TURN_MARKER_COLOR = "dim";
/**
 * 结束符条目的行首缩进（**列数**）。
 *
 * 会话条目的渲染器直接返回行，没有 `Text` 的 `paddingX=1` 那一格；而同一屏里的用户消息、
 * recap 行、工具块都带一格缩进，留一格让结束符与它们对齐（与旧 widget 方案看的行首位置一致）。
 */
const TURN_MARKER_INDENT = " ";
/**
 * 结束符前那次后台任务探测的超时（`PI_TURN_MARKER_PROBE_TIMEOUT_MS`）。
 *
 * 装了对应扩展时对端回的是内存快照、毫秒级就到，这个值只在**没装**的时候起作用：
 * pi 的事件总线没有 listenerCount（见文件头），探不到对端时只能等满一次超时。300ms 够
 * 拿到快照、又不至于让「多数回合」在这一格上有可感觉的停顿。测试用它把用例压快。
 */
export const DEFAULT_TURN_MARKER_PROBE_TIMEOUT_MS = 300;
export const TURN_MARKER_PROBE_TIMEOUT_MS = (() => {
	const raw = (process.env.PI_TURN_MARKER_PROBE_TIMEOUT_MS ?? "").trim();
	if (raw === "") return DEFAULT_TURN_MARKER_PROBE_TIMEOUT_MS;
	const value = Number(raw);
	return Number.isFinite(value) && value > 0 ? value : DEFAULT_TURN_MARKER_PROBE_TIMEOUT_MS;
})();
/**
 * 幻彩里每种颜色持续的**帧数**（`PI_SPINNER_COLOR_HOLD`，默认 19 帧 × 80ms = 1520ms ≈ 1.5s
 * 一换色；1500ms 不是 80ms 的整数倍，取最近帧数）。解析不到 / 小于 1 时退回默认；
 * `spinner-frames.ts` 里还会再兜一次非有限值。
 */
const SPINNER_COLOR_HOLD = (() => {
	const parsed = Number.parseInt(process.env.PI_SPINNER_COLOR_HOLD ?? "", 10);
	return Number.isFinite(parsed) && parsed >= 1 ? parsed : DEFAULT_FRAMES_PER_COLOR;
})();
const SUMMARY_MIN_GAP = (() => {
	const parsed = Number.parseInt(process.env.PI_WORKING_SUMMARY_GAP ?? "", 10);
	return Number.isFinite(parsed) && parsed >= 1 ? parsed : DEFAULT_MIN_GAP;
})();

/** Think 结束后冻结的最后一帧；工具阶段只读它，不再推进摘要冷却。 */
interface ThinkFlowSnapshot {
	text: string;
	spinnerState: ThinkSpinnerState | undefined;
	scroll: boolean;
	startedAt: number;
}

/** 终端列数；拿不到（非 TTY）或异常窄时退回 80。每次刷新现读，resize 自愈。 */
function terminalWidth(): number {
	const cols = process.stdout.columns;
	return Number.isFinite(cols) && cols >= 20 ? Math.floor(cols) : 80;
}

/**
 * `label-shadow.ts` 需要的颜色运算（真实现来自 pi-tui）。单独列出来是因为这些导出是**较新**的
 * pi-tui 才有的：扩展拷到别的 pi 上时，缺函数只会让影子退化成静态标签，而不是让整个扩展加载失败
 * （ESM 的静态命名导入在链接期检查，缺一个导出就整个文件加载不了 —— `theme-extra/colors.ts` 记过同一个坑）。
 */
interface ShadowColorOps {
	parseColor(value: string | number): unknown;
	mixColors(first: unknown, second: unknown, amount: number): unknown;
	foregroundAnsi(color: unknown, mode: string): string;
	rgbColor(r: number, g: number, b: number): unknown;
}

/** 从 pi-tui 的命名空间对象里组一份 ops；缺任何一个函数就返回 null（= 关掉影子动画）。 */
function shadowColorOpsFrom(tui: unknown): ShadowColorOps | null {
	const candidate = tui as Partial<ShadowColorOps> | null | undefined;
	const { parseColor, mixColors, foregroundAnsi, rgbColor } = candidate ?? {};
	if (
		typeof parseColor !== "function" ||
		typeof mixColors !== "function" ||
		typeof foregroundAnsi !== "function" ||
		typeof rgbColor !== "function"
	)
		return null;
	return { parseColor, mixColors, foregroundAnsi, rgbColor };
}

const SHADOW_COLOR_OPS = shadowColorOpsFrom(piTui);

/** 摘要用哪个模型：`PI_WORKING_SUMMARY_MODEL` 解析得到就用它，否则用当前会话模型。 */
function resolveSummaryModel(ctx: ExtensionContext): NonNullable<ExtensionContext["model"]> | undefined {
	if (SUMMARY_MODEL_SPEC !== "") {
		const slash = SUMMARY_MODEL_SPEC.indexOf("/");
		if (slash > 0) {
			const found = ctx.modelRegistry.find(SUMMARY_MODEL_SPEC.slice(0, slash), SUMMARY_MODEL_SPEC.slice(slash + 1));
			if (found !== undefined) return found;
		}
	}
	return ctx.model;
}

/**
 * 请求模型摘要时假定的可用宽度（列）。与渲染共用 `availableSummaryTextWidth`，只是左段
 * 宽度是估计值 —— 请求发生在 `input` 事件里，这一回合还没开始，真实左段还不存在
 * （见 `SUMMARY_LEFT_WIDTH_ESTIMATE`）。
 */
function summaryRequestBudgetWidth(): number {
	const termWidth = terminalWidth();
	return availableSummaryTextWidth({
		leftWidth: SUMMARY_LEFT_WIDTH_ESTIMATE,
		totalWidth: termWidth - SPINNER_AND_PADDING_COLUMNS,
		maxWidth: Math.floor(termWidth / 2),
		widthOf: visibleWidth,
		minGap: SUMMARY_MIN_GAP,
	});
}

/** 从消息 content 里抽纯文本（string 或 text 块数组；其它块类型丢掉）。 */
function textFromContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block) => (block as { type?: unknown; text?: unknown })?.type === "text")
		.map((block) => (block as { text?: unknown }).text)
		.filter((text): text is string => typeof text === "string")
		.join("\n");
}

/** 从 assistant 响应里抽文本（只走了 thinking 的空回复会得到空串 → 放弃这次摘要）。 */
function textFromAssistant(message: unknown): string {
	return textFromContent((message as { content?: unknown } | undefined)?.content);
}

/**
 * 从 session 分支里倒序取**上一条** user 文本消息（延续短语的上下文兜底，见 `input` 处理）。
 * 时序上安全：`input` 事件在消息落盘之前触发（pi 的 `prompt()` 先跑 input handlers 再追加
 * 消息），所以分支里最后一条 user 消息就是上一轮的，不会取到当前这条。工具结果是
 * `toolResult` role，按 `role === "user"` 过滤天然排除。拿不到 / stale ctx 一律返回 null ——
 * 上下文只是增强，缺了它退回现状（短语原样显示）。
 */
function previousUserPromptText(ctx: ExtensionContext): string | null {
	try {
		const branch = ctx.sessionManager?.getBranch?.() ?? [];
		for (let index = branch.length - 1; index >= 0; index--) {
			const entry = branch[index] as
				| { type?: string; message?: { role?: string; content?: unknown } }
				| undefined;
			if (entry?.type !== "message" || entry.message?.role !== "user") continue;
			const text = textFromContent(entry.message.content).trim();
			if (text !== "") return text;
		}
	} catch {
		// stale ctx / session manager 不可用：当没有上下文。
	}
	return null;
}

/** 读秒间隔。1s 足够 —— 显示精度就是秒，更密的 tick 只是白做渲染。 */
const TICK_MS = 1000;

/**
 * 时长格式化：<60s → `42s`；≥60s → `1m 23s`；≥1h → `1h 23m 32s`。
 * 分钟段在超过 1 小时后仍然保留（不折算成纯分钟），符合 `1h 23m 32s` 的形状。
 *
 * 导出是为了可测：小时档要真跑一小时才能触发，所以三个分支用单测覆盖，
 * 分钟档另外用一次真实的长任务抓帧验证（见 README）。
 */
export function formatDuration(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
	return `${minutes}m ${seconds}s`;
}

/**
 * statusline 左侧读数专用：时间始终带分和秒（准备阶段也显示 `0m 0s`，不缩成 `0s`）；
 * 超过 1 小时继续沿用 `1h 2m 3s` 的全段格式。
 */
export function formatStatusDuration(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	if (totalSeconds < 3600) {
		const minutes = Math.floor(totalSeconds / 60);
		const seconds = totalSeconds % 60;
		return `${minutes}m ${seconds}s`;
	}
	return formatDuration(ms);
}

export default function (pi: ExtensionAPI) {
	/** `/thinkflow` 的落盘设置；默认 off = spinner 行尾显示摘要，on = 保留最新 token 的滚动尾窗。 */
	let thinkflowFile = thinkflowConfigPath();
	let thinkflowScroll = false;

	/** 回合起始时刻；null 表示当前不在回合内（不渲染、不起定时器）。 */
	let turnStartedAt: number | null = null;
	/**
	 * 本次 run 的结局（`agent_before_settle` 记录、`agent_settled` 消费一次就清）：
	 * 结束符只在 `completed` 时画 —— ESC 打断 / 报错收尾保持现状（spinner 直接消失）。
	 */
	let turnOutcome: "completed" | "aborted" | "error" | null = null;

	/**
	 * 当前回合的用户输入**压平后**的原文（`input` 事件捕获后立刻 `flattenPrompt`
	 * 一次并缓存，见文件头注释）；null = 还没捕获到（恢复的会话自动继续等），
	 * 此时不显示摘要。刻意不存原文再每次 refresh 重算 —— refresh 每个流式 delta 都跑。
	 */
	let promptText: string | null = null;
	/**
	 * 模型压出来的一句话（异步到达；null = 还没到 / 没请求 / 请求失败）。显示时优先于
	 * `promptText`：到了就换上摘要，一直到回合结束都不会再变（每个提示词最多请求两次，
	 * 首次失败会隔几秒重试一次；回来的摘要再长也只截断、不再追问）。
	 */
	let promptSummaryText: string | null = null;
	/**
	 * 每次 `input` 递增的序号。模型回包可能比提示词换得慢（用户已经开始下一轮 / 流中
	 * steer），回包拿它对一下：不是自己那一次就丢掉，绝不把旧提示词的摘要贴到新的上面。
	 */
	let promptSeq = 0;
	/** 上一次 `input` 的原文，用来吃掉同一条消息的重复 `input` 事件（见 `input` 处理里）。 */
	let lastInputText: string | null = null;
	/**
	 * 上一次被 `message_start` 捕获的 custom 消息文本（去重键）。同一个 custom 消息理论上
	 * 只发一次 `message_start`，但重试 / 队列重放路径下不能假设，所以照样按文本去重 ——
	 * 重复触发会让 `applyPrompt` 作废在飞的摘要请求重来（`input` 侧同一个理由）。
	 * `agent_settled` / `session_shutdown` 与 `lastInputText` 一起清掉。
	 */
	let lastMessageStartText: string | null = null;
	/** 在飞的摘要请求；`abort()` 停掉它（新提示词 / 回合结束 / 会话关掉）。 */
	let summaryAbort: AbortController | null = null;
	/**
	 * 待执行的摘要重试定时器（首次失败后延时重试一次）。`cancelSummaryRequest()` 会把它
	 * 一并清掉 —— 新提示词 / 回合结束 / 会话替换之后，那次重试已经没人要了。
	 */
	let summaryRetryTimer: ReturnType<typeof setTimeout> | null = null;
	/**
	 * 上一回合的模型摘要（`agent_settled` 时从 `promptSummaryText` 留存）。延续短语
	 * （`继续` / `ok`）的摘要请求拿它当「上一任务」上下文 —— 它已经是浓缩的一句话，
	 * 正是该携带的东西。`session_shutdown` 清掉：换会话后没有延续性可言。
	 */
	let lastTurnSummary: string | null = null;
	/**
	 * 上一次发布给 statusline 的 token / 时长读数（null = 已清空，undefined = 尚未发布）。
	 * 16ms 扫光帧也会调 `refresh()`，读数没变时不重复 `setStatus`，避免 footer 无谓重绘。
	 */
	let lastWorkingStats: string | null | undefined;

	/**
	 * 当前展示用的 Prompt 文本（摘要优先；摘要关闭 / 无提示词时为空串）。
	 */
	function activePromptText(): string {
		if (!SUMMARY_ENABLED) return "";
		return promptSummaryText ?? promptText ?? "";
	}

	/** 读会话显示名（stale ctx / 老版本宿主一律当没有）。 */
	function sessionNameOf(ctx: ExtensionContext): string | undefined {
		try {
			return ctx.sessionManager?.getSessionName?.();
		} catch {
			return undefined;
		}
	}

	/**
	 * 把终端标题栏同步成当前状态（用户 2026-12-20 定，只兼容 Rex Terminal / Ghostty 内核）：
	 * `prompt` 非空 → `π - 目录名 - 完整摘要`（直接跟 statusline 第三行的完整文本，不提前缩略、
	 * 不主动补 `…`，缩略交给标题栏自己）；空串 → pi 自己的标题
	 * `π - [sessionName - ]目录名`（任务结束与 pi 退出时恢复）。
	 *
	 * 包 try/catch：stale ctx / 老版本宿主没有 `setTitle`，不让主回合挂掉。
	 */
	function syncTerminalTitle(ctx: ExtensionContext | null, prompt: string): void {
		if (ctx === null) return;
		try {
			// 只有交互式 TUI 有终端标题栏（print / json / rpc 不写，与 statusline 同一道闸）。
			if (ctx.mode !== "tui") return;
			const title = formatTerminalTitle({
				cwd: ctx.cwd,
				sessionName: sessionNameOf(ctx),
				prompt,
			});
			ctx.ui.setTitle(title);
		} catch {
			// stale ctx / 老版本宿主没有 setTitle：标题栏最多不更新，不影响主回合。
		}
	}

	/**
	 * 把当前 Prompt 摘要发布给 statusline。这里只发布原始短文本；`✦` 标签、半屏上限、
	 * Tip 占位与最终截断都由 statusline 统一负责，避免两个扩展各自维护一套行宽算法。
	 */
	function syncPromptStatus(ctx: ExtensionContext | null, visible = true): void {
		if (ctx === null) return;
		const value = visible && SUMMARY_ENABLED ? (promptSummaryText ?? promptText) : null;
		try {
			ctx.ui.setStatus(PROMPT_STATUS_KEY, value === null || value === "" ? undefined : value);
		} catch {
			// stale ctx / 老版本宿主没有 setStatus：statusline 最多不更新，不影响主回合。
		}
	}

	/**
	 * 把当前读数发布到 statusline 第三行左侧（无括号；muted 与排版由 statusline 负责）。
	 * `null` 清掉占位，让空闲态能回到 Tip。
	 */
	function syncWorkingStats(ctx: ExtensionContext | null, value: string | null): void {
		if (ctx === null || lastWorkingStats === value) return;
		lastWorkingStats = value;
		try {
			ctx.ui.setStatus(WORKING_STATS_STATUS_KEY, value ?? undefined);
		} catch {
			// stale ctx / 老版本宿主没有 setStatus：不影响主回合。
		}
	}

	/**
	 * 按段类型分开的 token 估算计数器：宽字符（CJK，终端占 2 列）按 1 token 计，
	 * 窄字符按 1/4 token 计（下方 `wide` 从 pi-tui 的 `visibleWidth` 反推，不是自己维护码点表）。
	 *
	 * 以前这个口径与 `tool-diff.ts` 的 `estimateTokens` 共用 —— 那边标题行后来改成显示
	 * `(+N -M)` 行数而不是 token 数，函数已经删掉，所以估算只留这里一份。
	 *
	 * 每段各自一份、段开始时清零，所以显示出来的数永远是「当前这一小段」的量。
	 * 分开存而不是共用一个累加值，还有一个原因：工具执行期间上游可能还在推 reasoning 帧，
	 * 共用一个累加值会把推理字符算进 bash 命令的数里。
	 *
	 * 这里做**增量累加**而不是每秒重算整串：宽/窄字符数是可加的，所以
	 * 逐 delta 累加与对完整文本一次性计算等价，但代价从 O(全文) 降到 O(delta)。
	 *
	 * 正文段（text）不在表里：它的 token 数从不显示，累加只会污染其它段。
	 */
	type CounterKind = "thinking" | "toolcall";
	const counters: Record<CounterKind, { wide: number; narrow: number }> = {
		thinking: { wide: 0, narrow: 0 },
		toolcall: { wide: 0, narrow: 0 },
	};

	/** 新一小段开始：该段的计数器清零，从头重新数。 */
	function resetCounter(kind: CounterKind): void {
		counters[kind].wide = 0;
		counters[kind].narrow = 0;
	}

	/** 逐 delta 累加宽/窄字符数到对应段。 */
	function accumulate(kind: CounterKind, text: string): void {
		if (text === "") return;
		const points = [...text].length; // 按码点计，代理对不会算成 2 个字符
		const wide = Math.max(0, visibleWidth(text) - points);
		counters[kind].wide += wide;
		counters[kind].narrow += Math.max(0, points - wide);
	}

	function tokenEstimate(kind: CounterKind): number {
		const counter = counters[kind];
		return Math.ceil(counter.wide + counter.narrow / 4);
	}

	/**
	 * 正在执行的工具：`toolCallId → 工具名`（`tool_execution_start` 落账、`_end` 销账）。
	 * 一个批次里可能**并行**执行多个工具（pi 的 parallel tool mode），只留一个字符串会在
	 * 先结束的那个上把名字清掉 —— 长 bash 还在跑、文案却掉回 `Working`。标签取**最后启动**
	 * 的那个（沿用原语义：执行态压过推理态，看启动序）。
	 */
	const executingTools = new Map<string, string>();

	/** 最后启动且仍在执行的工具名；没有则 null。 */
	function executingToolName(): string | null {
		let name: string | null = null;
		for (const toolName of executingTools.values()) name = toolName;
		return name;
	}

	/** 参数正在流式生成的工具（`toolcall_start` → `toolcall_end`）。 */
	let streamingTool: string | null = null;
	/** 是否处于推理段（`thinking_start` → `thinking_end`）；标签与行尾 Think 文本共用。 */
	let thinking = false;
	/**
	 * 当前 reasoning 段已经到达的原文、起点与摘要状态。这是供 spinner 展示的内存副本；原 thinking
	 * block 仍按 pi 原逻辑留在 session / 模型上下文里，只是由 thinking-collapse 从对话外观隐藏。
	 */
	let thinkingText = "";
	let thinkingStartedAt: number | null = null;
	let thinkSpinnerState: ThinkSpinnerState | undefined;
	/** Think 结束后保留的残影；工具阶段继续显示，旁白开始 / 新 Think / 回合结束才清掉。 */
	let thinkResidual: ThinkFlowSnapshot | null = null;

	let timer: ReturnType<typeof setInterval> | null = null;
	let ctxRef: ExtensionContext | null = null;
	let lastMessage: string | null = null;
	/**
	 * spinner 文案的下一帧定时器：标签影子与 Think 文本扫光共用一条自排程链。一次性、按算出的
	 * 下一列/下一趟时刻延时；静止段不空转。两者互斥（有 Think 文本时不扫标签），所以一帧只需
	 * 跟着当前那一种动画走。
	 */
	let animationTimer: ReturnType<typeof setTimeout> | null = null;
	/** 已经排上的那一帧到点的绝对时刻（`animationTimer === null` 时为 0）。 */
	let animationDueAt = 0;
	/**
	 * 弹窗（`ui_prompt_start` → `ui_prompt_end`）期间为 true：所有定时器暂停、spinner 冻结成
	 * 单帧，`refresh()` 早退。目的：pi 的主屏渲染每次重绘都把视口钉在底部，弹窗期间任何
	 * 周期性重绘（Loader 的 80ms 动画、本扩展的 1s 读秒）都会把用户手动上翻的滚动位置立刻
	 * 拉回去 —— 长内容弹窗（plan-mode 批准框）因此看不全。冻结后终端自己的回滚不再被抢。
	 */
	let uiPromptActive = false;
	/**
	 * 上一次装上去的色板指纹（`spinner-frames.ts` 的 `signature`）：`refresh()` 每秒拿当前主题
	 * 现算一次，指纹变了才重装帧表 —— `/theme` 换肤后一秒内自愈，且相位只在真的换色时复位。
	 */
	let spinnerSignature: string | null = null;

	/**
	 * 当前该显示哪个状态全称，以及该配哪一段的 token 计数。
	 *
	 * 优先级：正在执行 > 参数流式中 > 推理中。执行态压过推理态是有意的 ——
	 * 工具执行期间上游可能还在推 reasoning 帧，但用户关心的是"命令在跑"。
	 * 未列进 TOOL_ACTIVITY 的工具直接回落 Working，不再往下走推理态（沿用原语义）。
	 */
	function currentActivity(): { full: string; counter: CounterKind | null } {
		const working = { full: ACTIVITY_FULL_LABELS.working, counter: null };
		const executing = executingToolName();
		if (executing !== null) {
			const key = TOOL_ACTIVITY[executing];
			return key === undefined
				? working
				: { full: ACTIVITY_FULL_LABELS[key], counter: "toolcall" };
		}
		if (streamingTool !== null) {
			const key = TOOL_ACTIVITY[streamingTool];
			return key === undefined
				? working
				: { full: ACTIVITY_FULL_LABELS[key], counter: "toolcall" };
		}
		if (thinking) return { full: ACTIVITY_FULL_LABELS.thinking, counter: "thinking" };
		return working;
	}

	/** 当前 spinner 状态全称与 statusline 读数；读数不带括号，muted 与排版由 statusline 负责。 */
	function buildParts(now: number): { full: string; stats: string } {
		const duration = formatStatusDuration(now - (turnStartedAt ?? now));
		const activity = currentActivity();
		return {
			full: activity.full,
			stats:
				activity.counter === null
					? duration
					: `${duration} · ↓ ${tokenEstimate(activity.counter)} tokens`,
		};
	}

	/** 当前主题下的幻彩色板（现算；`theme.fg` 是 live proxy，换肤后同一调用就能拿到新色）。 */
	function spinnerPalette(ctx: ExtensionContext): SpinnerPalette {
		return buildSpinnerPalette((token, text) => ctx.ui.theme.fg(token, text), {
			framesPerColor: SPINNER_COLOR_HOLD,
		});
	}

	/**
	 * 把色板装到 pi 上（不判重、不兜异常）。`frames === null`（当前主题挑不出两种可区分的颜色）
	 * 时退回 pi 默认帧。
	 */
	function applySpinnerPalette(ctx: ExtensionContext, palette: SpinnerPalette): void {
		spinnerSignature = palette.signature;
		if (palette.frames === null) {
			ctx.ui.setWorkingIndicator();
			return;
		}
		ctx.ui.setWorkingIndicator({ frames: palette.frames, intervalMs: SPINNER_INTERVAL_MS });
	}

	/**
	 * 无条件装幻彩帧表。失败静默：调用点都是「旧 ctx 也不该掀翻宿主」的位置（`agent_start` /
	 * `tool_execution_end`）—— 旧 ctx 会抛 `This extension ctx is stale…`，那种情况下什么都没必要做。
	 */
	function installRainbowSpinner(ctx: ExtensionContext): void {
		if (!SPINNER_RAINBOW_ENABLED) return;
		try {
			applySpinnerPalette(ctx, spinnerPalette(ctx));
		} catch {
			// 旧 ctx：不去碰 UI。
		}
	}

	/**
	 * 只在主题指纹变了时重装（`refresh()` 每秒调一次）。重装会把动画相位复位，所以不能无脑调 ——
	 * 换肤那一瞬间本来就要全屏重绘，那一下复位看不见。
	 */
	function syncRainbowSpinner(ctx: ExtensionContext): void {
		if (!SPINNER_RAINBOW_ENABLED) return;
		const palette = spinnerPalette(ctx);
		if (palette.signature === spinnerSignature) return;
		applySpinnerPalette(ctx, palette);
	}

	/** 只清当前 live 段；不清已经冻结的残影。 */
	function clearActiveThinking(): void {
		thinking = false;
		thinkingText = "";
		thinkingStartedAt = null;
		thinkSpinnerState = undefined;
	}

	/** 彻底撤掉 Think 流与残影（旁白开始、回合收尾时用）。 */
	function clearThinkFlow(): void {
		clearActiveThinking();
		thinkResidual = null;
	}

	/** 新 reasoning 段：清掉旧残影，原文、计时与摘要冷却一起从零开始。 */
	function beginThinking(now = Date.now()): void {
		clearThinkFlow();
		thinking = true;
		thinkingStartedAt = now;
	}

	/**
	 * reasoning 段结束：把当前最后一帧冻结成残影，随后清空 live 状态。
	 * 调用方可以接着进入工具参数流 / 工具执行；残影会一直跟着 spinner，直到旁白打断。
	 */
	function finishThinking(now = Date.now()): void {
		if (thinking && thinkingText.trim() !== "") {
			thinkResidual = {
				text: thinkingText,
				spinnerState: thinkSpinnerState,
				scroll: thinkflowScroll,
				startedAt: thinkingStartedAt ?? now,
			};
		}
		clearActiveThinking();
	}

	/** 收一个 thinking delta，并在同一稳定段状态上推进原来的随机冷却摘要器。 */
	function appendThinking(delta: string, now = Date.now()): void {
		if (!thinking) beginThinking(now);
		thinkingText += delta;
		if (!thinkflowScroll) {
			const elapsed = thinkingStartedAt === null ? 0 : Math.max(0, now - thinkingStartedAt);
			thinkSpinnerState = advanceThinkSpinner(thinkSpinnerState, thinkingText, elapsed);
		}
	}

	/**
	 * 生成 Think 文本的扫光上色器。常态直接用 thinking 块原来的 `thinkingText` 前景色（不再
	 * 混黑），光斑只在原色与更亮的峰值之间插值；开闭转义再夹入斜体，于是标签和行尾文本互不
	 * 影响。
	 */
	function createThinkingPaint(ctx: ExtensionContext): LightPaint | null {
		const paint = createLightPaint(
			ctx.ui.theme as unknown as Parameters<typeof createLightPaint>[0],
			SHADOW_COLOR_OPS,
			THINK_TEXT_COLOR,
			0,
		);
		if (paint === null) return null;
		return {
			dimOpen: () => `${ITALIC_ON}${paint.dimOpen()}`,
			dimClose: `${paint.dimClose}${ITALIC_OFF}`,
			litOpen: (strength) => `${ITALIC_ON}${paint.litOpen(strength)}`,
			litClose: `${paint.litClose}${ITALIC_OFF}`,
		};
	}

	/** 不扫光时的 Think 文本：保留原 thinkingText 色与斜体，但不要外层 working message 的 muted。 */
	function staticThinkingText(ctx: ExtensionContext, body: string): string {
		if (process.env.TERM === "dumb" || process.env.NO_COLOR) return body;
		try {
			return `${ITALIC_ON}${ctx.ui.theme.fg(THINK_TEXT_COLOR, body)}${ITALIC_OFF}`;
		} catch {
			return body;
		}
	}

	/**
	 * 给 spinner 行尾的纯文本加当前主题的暗色 + 斜体，并按旧 Think 灯的 2s/160cols/24cols 时间轴
	 * 扫光。返回的 `nextChangeMs` 只在灯光开启且主题支持真彩时非 null。
	 */
	function paintThinkingText(
		ctx: ExtensionContext,
		body: string,
		now: number,
		startedAt: number | null,
	): { styled: string; nextChangeMs: number | null } {
		const staticText = staticThinkingText(ctx, body);
		if (!THINK_LIGHT_ENABLED || process.env.TERM === "dumb" || process.env.NO_COLOR) {
			return { styled: staticText, nextChangeMs: null };
		}
		const paint = createThinkingPaint(ctx);
		if (paint === null) return { styled: staticText, nextChangeMs: null };
		const elapsed = startedAt === null ? 0 : Math.max(0, now - startedAt);
		const schedule = lightSchedule(elapsed, visibleWidth(body), THINK_LIGHT_TIMING);
		const segments = lightSegments(body, schedule.center, THINK_LIGHT_TIMING, visibleWidth);
		return {
			styled: paintLight(body, segments, paint),
			nextChangeMs: Math.max(THINK_LIGHT_TICK_MS, schedule.nextChangeMs),
		};
	}

	/**
	 * 只在没有 Think text flow 时调用：给完整状态词（如 `Tools Calling`）上好标签色并按
	 * 回合时钟扫光。
	 * 主题色解析不出来 / 关闭扫光时退回整段纯色。`label` 未染色（纯文本）。
	 *
	 * 灯光是否出现由调用方按「有没有 Think text flow」决定；回归扫光时位置仍由回合时钟
	 * 现算（见 `label-shadow.ts` 的 `shadowColumnAt`），不会从句首重来。
	 */
	function paintWorkingLabel(
		ctx: ExtensionContext,
		label: string,
		now: number,
	): { styled: string; nextChangeMs: number | null } {
		const plainLabel = (): { styled: string; nextChangeMs: null } => ({
			styled: ctx.ui.theme.fg(LABEL_COLOR, label),
			nextChangeMs: null,
		});
		if (!LABEL_SHADOW_ENABLED) return plainLabel();
		const paint = createShadowPaint(ctx.ui.theme);
		if (paint === null) return plainLabel();
		// 宽度用 pi-tui 的 `visibleWidth`（与折行/摘要同一套实现），所以宽字符也按整格算。
		const schedule = shadowSchedule(now - (turnStartedAt ?? now), labelWidth(label, visibleWidth), SHADOW_TIMING);
		const segments = shadowSegments(label, schedule, SHADOW_TIMING, visibleWidth);
		return { styled: paintLabel(label, segments, paint), nextChangeMs: schedule.nextChangeMs };
	}

	/**
	 * 刷新文案。只在字符串真的变了时才调 `setWorkingMessage`，避免每秒无谓重渲染。
	 *
	 * `ctx.ui` 的读取（取主题、写文案）包在 try/catch 里：会话被替换或 `/reload` 之后，
	 * 旧 ctx 会抛 `This extension ctx is stale after session replacement or reload`，
	 * 而这个异常发生在**读 `ctx.ui` 这一步**（比组件 render 更早），漏网的定时器回调
	 * 足以掀翻宿主进程 —— recap / simple-task 都踩过同一个坑。
	 *
	 * 主题每次现读（`/theme` 换主题后一秒内自愈），刻意不订阅主题变更事件。
	 */
	function refresh(): void {
		// 弹窗期间不碰 UI：定时器已停，但 tool_execution_start 等事件路径仍可能调到这里。
		if (uiPromptActive) return;
		const ctx = ctxRef;
		if (ctx === null || turnStartedAt === null) return;
		let message: string;
		let nextChange: number | null = null;
		try {
			const now = Date.now();
			const parts = buildParts(now);
			// 读数进 statusline；spinner 本身只保留标签和可选的 Think text flow。
			syncWorkingStats(ctx, parts.stats);
			// Think 文本分两层：live 段持续更新；结束后冻结成残影，工具参数流与执行阶段继续
			// 挂在 spinner 行尾。只有旁白开始（text_start / text_delta）才把残影撤掉。
			let thinkSource: {
				text: string;
				spinnerState: ThinkSpinnerState | undefined;
				scroll: boolean;
				startedAt: number | null;
				active: boolean;
			} | null = null;
			if (thinking && thinkingText !== "") {
				thinkSource = {
					text: thinkingText,
					spinnerState: thinkSpinnerState,
					scroll: thinkflowScroll,
					startedAt: thinkingStartedAt,
					active: true,
				};
			} else if (thinkResidual !== null) {
				thinkSource = {
					text: thinkResidual.text,
					spinnerState: thinkResidual.spinnerState,
					scroll: thinkResidual.scroll,
					startedAt: thinkResidual.startedAt,
					active: false,
				};
			}
			let summaryNextChange: number | null = null;
			let spinnerState = thinkSource?.spinnerState;
			if (thinkSource?.active && !thinkSource.scroll) {
				const elapsed =
					thinkSource.startedAt === null ? 0 : Math.max(0, now - thinkSource.startedAt);
				thinkSpinnerState = advanceThinkSpinner(thinkSpinnerState, thinkSource.text, elapsed);
				spinnerState = thinkSpinnerState;
				// 冷却中有新候选时，按摘要自己的到期时刻排一帧；否则静止的灯光段会把随机冷却
				// 拖到下一个 delta / 1s tick，失去原摘要器“与灯光解耦”的节奏。
				if (
					thinkSpinnerState !== undefined &&
					thinkSpinnerState.evaluatedLength !== thinkSource.text.length &&
					elapsed < thinkSpinnerState.nextSwitchAtMs
				) {
					summaryNextChange = Math.max(1, Math.ceil(thinkSpinnerState.nextSwitchAtMs - elapsed));
				}
			}
			let flowBody: string | null = null;
			if (thinkSource !== null) {
				const bodyWidth = terminalWidth() - SPINNER_AND_PADDING_COLUMNS;
				const body = thinkSource.scroll
					? formatThinkSpinnerFlow(thinkSource.text, bodyWidth, visibleWidth)
					: formatThinkSpinnerBody(
							spinnerState,
							thinkSource.text,
							bodyWidth,
							visibleWidth,
							truncateToWidth,
						);
				if (body !== "") flowBody = body;
			}
			if (flowBody !== null && thinkSource !== null) {
				// 有 Think text flow：不加任何图标或前缀，直接显示文本流；唯一一道光也只作用在它上面。
				const paintedBody = paintThinkingText(ctx, flowBody, now, thinkSource.startedAt);
				message = paintedBody.styled;
				nextChange = paintedBody.nextChangeMs;
				if (summaryNextChange !== null) {
					nextChange = nextChange === null ? summaryNextChange : Math.min(nextChange, summaryNextChange);
				}
			} else {
				// 没有 Think text flow：显示完整状态词 + `(esc to interrupt)`；扫光只作用在状态词上，
				// 括号提示保持 muted 静态。
				const paintedLabel = paintWorkingLabel(ctx, parts.full, now);
				message = `${paintedLabel.styled}${ctx.ui.theme.fg("muted", ` ${INTERRUPT_HINT}`)}`;
				nextChange = paintedLabel.nextChangeMs;
			}
			// 主题指纹变了就重装幻彩帧表（换肤后一秒内自愈）；指纹没变这里什么都不做。
			syncRainbowSpinner(ctx);
		} catch {
			// 旧 ctx：停掉定时器，别再拿它去碰 UI。
			stopActivity();
			return;
		}
		if (message === lastMessage) {
			// 文字没变（比如扫光落在强度全 0 的尾部），但影子下一位可能已经要变：照样把下一帧
			// 排上，不然动画会靠每秒的 tick 才动一下。
			armAnimationFrame(nextChange);
			return;
		}
		lastMessage = message;
		try {
			ctx.ui.setWorkingMessage(message);
		} catch {
			stopActivity();
			return;
		}
		armAnimationFrame(nextChange);
	}

	/**
	 * 排扫光的下一帧（一次性定时器，自排程）。`null`（未开动画 / 解不出色值）或弹窗中不排；
	 * 已经在排的那个先清掉 —— 每次 `refresh()` 算出的都是「从现在算起」的最新延时，
	 * 多留着旧的那个只会多打一次无用重绘。
	 */
	function armAnimationFrame(nextChangeMs: number | null): void {
		if (nextChangeMs === null || uiPromptActive || ctxRef === null || turnStartedAt === null) {
			stopAnimationTimer();
			return;
		}
		const dueAt = Date.now() + Math.max(1, nextChangeMs);
		// 流式期间 `message_update` 每秒几十次调 `refresh()`：每次都重排会让定时器不停被推倒重建。
		// 算出来的到点时刻与已排的那个相差不到 5ms 就当同一帧，不动它。
		if (animationTimer !== null && Math.abs(dueAt - animationDueAt) < 5) return;
		stopAnimationTimer();
		animationDueAt = dueAt;
		animationTimer = setTimeout(() => {
			animationTimer = null;
			refresh();
		}, Math.max(1, nextChangeMs));
		// unref：动画不许把进程吊住。
		animationTimer.unref?.();
	}

	function startTimer(ctx: ExtensionContext): void {
		stopTimer();
		ctxRef = ctx;
		timer = setInterval(refresh, TICK_MS);
		// unref：读秒定时器不该把进程吊住（退出时不必等它）。
		timer.unref?.();
	}

	function stopTimer(): void {
		if (timer !== null) {
			clearInterval(timer);
			timer = null;
		}
		stopAnimationTimer();
		ctxRef = null;
	}

	/** 停掉扫光的下一帧（幂等）。弹窗 / 回合结束 / 旧 ctx 三处都调它。 */
	function stopAnimationTimer(): void {
		if (animationTimer !== null) {
			clearTimeout(animationTimer);
			animationTimer = null;
		}
		animationDueAt = 0;
	}

	/**
	 * 弹窗开始：停掉本扩展的三个定时器，并把 spinner 冻结成单帧。
	 *
	 * 冻结单帧是这里**最关键**的一步：pi 的 working indicator 是 pi-tui 的 `Loader`，它自带
	 * 一个 80ms 的帧动画定时器，每帧都 `requestRender()` —— 比本扩展 1s 的读秒快 12.5 倍，
	 * 是把视口钉回底部的主因。`Loader.restartAnimation()` 遇 `frames.length <= 1` 直接返回，
	 * 所以装一个单帧就能停掉那个 interval（`ask-user-question` 扩展用的是同一手法）。
	 *
	 * 不用 `stopTimer()`：它会把 `ctxRef` 置 null，弹窗结束就没法恢复了。
	 */
	function pauseForUiPrompt(ctx: ExtensionContext): void {
		if (uiPromptActive) return;
		uiPromptActive = true;
		if (timer !== null) {
			clearInterval(timer);
			timer = null;
		}
		stopAnimationTimer();
		try {
			ctx.ui.setWorkingIndicator({ frames: [ctx.ui.theme.fg("accent", FROZEN_SPINNER_FRAME)] });
		} catch {
			// 旧 ctx / 宿主不支持：冻结失败不影响正确性，只是弹窗期间仍会重绘
		}
	}

	/**
	 * 弹窗结束：重装幻彩帧表（`installRainbowSpinner` 无条件装，正好覆盖掉冻结帧）、
	 * 重启读秒定时器、立即刷一次文案（把弹窗期间走过的秒数补上）。
	 *
	 * 只在真的处于回合中（`ctxRef` 与 `turnStartedAt` 都在）时重启定时器 —— 弹窗可能
	 * 发生在回合外（比如 `/plan` 命令弹的确认框），那时不该凭空起一个读秒。
	 */
	function resumeAfterUiPrompt(): void {
		if (!uiPromptActive) return;
		uiPromptActive = false;
		const ctx = ctxRef;
		if (ctx === null) return;
		// 恢复帧表：幻彩开着就重装彩帧（无条件装，正好覆盖掉冻结帧）；关着就回到 pi 默认帧，
		// 否则单帧冻结会卡住。
		if (SPINNER_RAINBOW_ENABLED) installRainbowSpinner(ctx);
		else {
			try {
				ctx.ui.setWorkingIndicator();
			} catch {
				// 旧 ctx：不碰 UI
			}
		}
		if (turnStartedAt !== null && timer === null) {
			timer = setInterval(refresh, TICK_MS);
			timer.unref?.();
		}
		refresh();
	}

	/**
	 * 回合结束符：写一条会话条目（形状 / 词表 / 条目契约见 `turn-marker.ts`）。
	 *
	 * 为什么是会话条目而不是 working message / widget（用户 2026-10-26 定）：
	 *   - working message 走不通 —— pi 在应用层 `agent_end` 就 `clearStatusIndicator("working")`，
	 *     `setWorkingMessage` / `setWorkingVisible` 只在流式期间有效，扩展没有让 statusContainer
	 *     在回合外继续渲染的接口。
	 *   - 旧的 widget 方案能留在编辑器上方，但它占的是**那一格**：下一回合的 `agent_start`
	 *     必须把它清掉（不清就盖在活 spinner 上）⇒ 用户一敲下一句，上一回合的结束符就消失。
	 *     用户要的正好相反：这行属于对话流，应该留在历史里。
	 *   - `type: "custom"` 的会话条目不进模型上下文（pi 的 `convertToLlm` 直接丢弃），所以
	 *     零 token 成本；它是真历史，往上滚 / `/resume` / 重开都还在。
	 *
	 * 只写文本，不写颜色：渲染器拿 `theme` 的 live proxy 上色，`/theme` 换肤后重绘就自愈
	 * （把转义序列烘进条目的话，历史颜色会永远钉在旧皮肤上）。
	 *
	 * 无 UI（`pi -p` / json / rpc）不写：结束符是屏幕装饰，那些模式里没人画它，写进去只会
	 * 让会话日志多出无意义的条目（旧 widget 方案同样靠 `ctx.hasUI` 挡住）。
	 *
	 * 包 try/catch：`pi.appendEntry` 在 stale 运行时（会话被替换 / `/reload`）会抛，而结束符
	 * 只是装饰 —— 抛了就当没写，不能把回合收尾弄挂。
	 */
	function writeTurnMarker(ctx: ExtensionContext, text: string): void {
		try {
			if (!ctx.hasUI) return;
			pi.appendEntry<{ text: string }>(TURN_MARKER_ENTRY_TYPE, { text });
		} catch {
			// stale runtime / 宿主不支持：静默跳过。
		}
	}

	/**
	 * 结束符条目的渲染器。
	 *
	 * pi 会在**加载时**注册它、在会话回放 / 实时追加时按 `customType` 调它，所以它必须是无状态
	 * 纯函数：只读 `entry.data.text`，不碰本扩展的闭包状态（回放历史条目时那些状态早就没了）。
	 *
	 * 形状不对 / 不是本扩展的条目 → 返回 `undefined`（不画，也不报错）。
	 *
	 * 宽度拿 `truncateToWidth` 裁一行：结束符恒单行，窄终端下宁可截断也不折行（折行会让下面
	 * 那条前导空行看上去像两条）。
	 */
	if (TURN_MARKER_ENABLED) {
		pi.registerEntryRenderer<{ text?: unknown }>(TURN_MARKER_ENTRY_TYPE, (entry, _options, theme) => {
			const text = turnMarkerTextFromEntry(entry);
			if (text === null) return undefined;
			return {
				render: (width: number) => [
					truncateToWidth(`${TURN_MARKER_INDENT}${theme.fg(TURN_MARKER_COLOR, text)}`, width, ""),
				],
				invalidate() {},
			};
		});
	}

	/** 现在还有会触发后续回合的后台工作吗（running / 通知待投递 / finishTask 未收尾）。 */
	async function backgroundTasksBusy(): Promise<boolean> {
		try {
			return await hasActiveBackgroundWork(pi.events, { timeoutMs: TURN_MARKER_PROBE_TIMEOUT_MS });
		} catch {
			return false;
		}
	}

	/** 还有后台工作就说明这一轮还没真正做完。 */
	async function workStillPending(): Promise<boolean> {
		return await backgroundTasksBusy();
	}

	/** 旧 ctx（会话被替换 / `/reload`）：停掉所有定时器、清掉账本，别再拿它去碰 UI。 */
	function stopActivity(): void {
		stopTimer();
		cancelSummaryRequest();
	}

	/** 从 `toolcall_start` 的 partial 里取工具名。 */
	function toolNameFromPartial(event: { contentIndex?: number; partial?: unknown }): string | null {
		const partial = event.partial as { content?: unknown[] } | undefined;
		const index = event.contentIndex;
		if (!Array.isArray(partial?.content) || typeof index !== "number") return null;
		const block = partial.content[index] as { name?: unknown } | undefined;
		return typeof block?.name === "string" ? block.name : null;
	}

	/** 停掉在飞的摘要请求与待重试的那次（幂等）。它们只是附带请求，停了也不会影响主任务。 */
	function cancelSummaryRequest(): void {
		if (summaryRetryTimer !== null) {
			clearTimeout(summaryRetryTimer);
			summaryRetryTimer = null;
		}
		if (summaryAbort !== null) {
			summaryAbort.abort();
			summaryAbort = null;
		}
	}

	/**
	 * 提示词太长时**异步**让模型压一句话（决策 / 提示词 / 清洗都在 `summary-request.ts`）。
	 * 发出去就返回，不 `await`：主回合跟这个请求完全并行，请求慢 / 失败只意味着这一格继续
	 * 显示截断后的原文。回包三重护栏：abort 过的、序号换了的、提示词已经清掉的（回合结束）
	 * 一律丢弃。
	 *
	 * 首次失败（报错 / 45s 超时 / 只出了 thinking 没出正文）会隔 `SUMMARY_RETRY_DELAY_MS`
	 * 自动重试**一次**（`attempt`），第二次仍失败就彻底放弃。重试前要再确认这次请求
	 * 仍然有效：新提示词 / 回合结束 / 会话替换都会经过 `cancelSummaryRequest()`（清掉待
	 * 重试的定时器、把 `summaryAbort` 置空），`retryLater` 靠 `summaryAbort === controller`
	 * 认出「已被取消」并放弃 —— 45s 超时虽然也 abort，但不碰 `summaryAbort`，所以那算
	 * 失败、照常重试。
	 */
	function requestPromptSummary(
		ctx: ExtensionContext,
		prompt: string,
		seq: number,
		attempt = 0,
		continuationContext?: string,
	): void {
		if (ctx.mode !== "tui") return; // print / json / rpc 没有 working 行，白花请求。
		const model = resolveSummaryModel(ctx);
		if (model === undefined) return;

		// 延续短语（`continuationContext` 非 undefined）宽度上放得下、但语义上值得压：
		// 绕过宽度触发线，直接拿上一任务 + 短语去要一句融合后的标签。普通提示词仍走
		// 「放不下才请求」的原判定。
		let requestPromptText: string;
		if (continuationContext !== undefined) {
			const targetWidth = Math.max(1, Math.floor(summaryRequestBudgetWidth() * TARGET_WIDTH_RATIO));
			requestPromptText = buildContinuationSummaryPrompt(prompt, continuationContext, targetWidth);
		} else {
			const plan = planSummaryRequest({
				promptWidth: visibleWidth(prompt),
				budgetWidth: summaryRequestBudgetWidth(),
				triggerRatio: SUMMARY_TRIGGER_RATIO,
			});
			if (!plan.needed) return;
			requestPromptText = buildSummaryRequestPrompt(prompt, plan.targetWidth);
		}

		const controller = new AbortController();
		summaryAbort = controller;
		const timeout = setTimeout(() => controller.abort(), SUMMARY_TIMEOUT_MS);
		timeout.unref?.();

		/** 这次算失败：还有额度就排一次重试（已被取消 / 提示词换了 / 回合结束了就不排）。 */
		const retryLater = (): void => {
			if (attempt + 1 >= SUMMARY_MAX_ATTEMPTS) return;
			if (summaryAbort !== controller) return;
			if (seq !== promptSeq || promptText === null) return;
			summaryRetryTimer = setTimeout(() => {
				summaryRetryTimer = null;
				requestPromptSummary(ctx, prompt, seq, attempt + 1, continuationContext);
			}, SUMMARY_RETRY_DELAY_MS);
			summaryRetryTimer.unref?.();
		};

		void (async () => {
			try {
				const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
				// 取不到 key：3 秒后也不会变好，不重试；已取消（极端情况下是超时）同样直接退出。
				if (!auth.ok || controller.signal.aborted) return;
				const response = await ctx.modelRegistry.complete(
					model,
					{
						messages: [
							{
								role: "user",
								content: [{ type: "text", text: requestPromptText }],
								timestamp: Date.now(),
							},
						],
					},
					{
						apiKey: auth.apiKey,
						headers: auth.headers,
						signal: controller.signal,
						maxTokens: SUMMARY_MAX_TOKENS,
						// 刻意**不**传 temperature：0 会让这些 max 档路由退化成停不下来的长思考（见
						// `SUMMARY_MAX_TOKENS` 注释），默认温度反而稳。
						cacheRetention: "none",
					},
				);
				if (controller.signal.aborted || seq !== promptSeq || promptText === null) return;
				const text = cleanSummaryText(textFromAssistant(response));
				if (text === "") {
					// 只出了 thinking / 只回了装饰（清洗后空）：当成失败，值得再要一次。
					retryLater();
					return;
				}
				promptSummaryText = text;
				syncPromptStatus(ctxRef);
				if (turnStartedAt !== null) syncTerminalTitle(ctxRef ?? ctx, activePromptText());
				refresh();
			} catch {
				// 超时 / 中断 / 网络错误 / 模型不可用：延时重试一次；第二次仍失败就一直显示
				// 截断后的原文（摘要只是增强，不打扰主回合）。
				retryLater();
			} finally {
				clearTimeout(timeout);
				if (summaryAbort === controller) summaryAbort = null;
			}
		})().catch(() => {});
	}

	pi.on("session_start", async () => {
		thinkflowFile = thinkflowConfigPath();
		thinkflowScroll = loadThinkflowConfig(thinkflowFile).scroll;
	});

	pi.registerCommand("thinkflow", {
		description: "Think text in the spinner: off = switching summary (default), on = rolling live tail",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg !== "" && arg !== "status" && arg !== "on" && arg !== "off") {
				ctx.ui.notify(`Usage: /thinkflow on | off (currently: ${thinkflowScroll ? "on" : "off"})`, "warning");
				return;
			}
			if (arg === "on" || arg === "off") {
				thinkflowScroll = arg === "on";
				thinkSpinnerState = undefined;
				try {
					saveThinkflowConfig(thinkflowFile, { scroll: thinkflowScroll });
				} catch (err) {
					ctx.ui.notify(
						`Could not persist the thinkflow toggle (${
							err instanceof Error ? err.message : String(err)
						}); it still applies for this session`,
						"warning",
					);
				}
			}
			refresh();
			ctx.ui.notify(
				`Thinkflow: ${thinkflowScroll ? "on (rolling live tail)" : "off (switching summary)"} (${THINKFLOW_CONFIG_FILENAME}: ${thinkflowFile})`,
				"info",
			);
		},
	});

	/**
	 * 把一条提示词交给摘要管线（`input` 与 `message_start` 两个捕获口共用）。
	 *
	 * 做的事固定五步：换序号 → 作废在飞的摘要请求与旧摘要 → 压平并缓存原文 → 发布给
	 * statusline / 标题栏 → 放得下就直出、放不下（或它是延续短语）就异步请模型压一句。
	 * 两个捕获口只在**去重**上不同（各自维护 `lastInputText` / `lastMessageStartText`），
	 * 语义完全一致 —— 「只要有任务在跑就有提示词，不管它从哪来」。
	 */
	function applyPrompt(text: string, ctx: ExtensionContext): void {
		promptSeq += 1;
		cancelSummaryRequest();
		promptSummaryText = null;
		promptText = SUMMARY_ENABLED ? flattenPrompt(text) : null;
		syncPromptStatus(ctx);
		// 回合进行中的 steer / followUp：标题跟着新指令走；回合外的提示词等 agent_start 再写。
		if (turnStartedAt !== null) syncTerminalTitle(ctx, activePromptText());
		if (SUMMARY_LLM_ENABLED && promptText !== null && promptText !== "") {
			// 延续短语（`继续` / `ok` / `go ahead` …）单独看没有任务语义：带上上一任务的
			// 上下文（上一回合的摘要优先，没有则退回分支里上一条 user 消息）让模型融合成
			// 一句。上下文两者都拿不到时退回现状（短语原样显示，不发请求）。
			const continuationContext =
				SUMMARY_CONTINUATION_ENABLED && isContinuationPhrase(text)
					? lastTurnSummary ?? previousUserPromptText(ctx)
					: undefined;
			if (continuationContext !== null) {
				requestPromptSummary(ctx, promptText, promptSeq, 0, continuationContext);
			}
		}
	}

	pi.on("input", async (event, ctx) => {
		// 在 agent 处理前触发：普通消息是用户原文，skill/模板命令是展开前的原始
		// 命令行，扩展命令的 sendUserMessage 也会再触发一次（source=extension）。
		// 流式中的 steer / followUp 同样走这里，摘要随之更新成最新指令。
		// 压平在这里算一次并缓存（refresh 每个 delta 都跑，不能每次重扫整段）。
		//
		// 同一条文本重复触发时直接复用：扩展命令的 sendUserMessage 会让同一条消息
		// 走两次 `input`，第二次不该把在飞的摘要请求作废重来。
		if (event.text === lastInputText) return;
		lastInputText = event.text;
		applyPrompt(event.text, ctx);
	});

	/**
	 * `pi.sendMessage(..., { triggerTurn: true })` 送来的任务（`/send` 的对端接收、
	 * connect 的 reply 回注等）**不发 `input` 事件** —— pi 的 `sendCustomMessage` 直接走
	 * `_startRun({ messageType: "custom" })` 或 `agent.followUp()`，两条路都不经过
	 * `prompt()`，所以上面那个 `input` 捕获口看不到它们。2026-12-22 实测：这类任务在
	 * statusline 第三行只剩占位 `…`、标题栏退回 pi 原标题。
	 *
	 * 补这个口而不是去给每个 `sendMessage` 使用者加钩子：agent loop 对**每一条真正进入
	 * 执行流的消息**都发一次 `message_start`（`runAgentLoop` 对 `initialMessages`、内层
	 * 循环对 `preparedMessages + pendingMessages` 各发一次），无论它起于用户敲字、
	 * `sendUserMessage`、还是 `sendMessage` 的 triggerTurn / 排队投递 —— 是唯一能同时覆盖
	 * 空闲触发与流式中排队两条路的统一入口。
	 *
	 * 只认 `role === "custom"`：`role: "user"` 的消息**必然**先走过 `input`（`prompt()` /
	 * `sendUserMessage()` / `steer()` / `followUp()` 全都过 `_runInputHandlers`），
	 * 再接一次会拿到展开后的文本（skill / 模板命令与 `input` 的原文不同），把在飞的
	 * 摘要请求作废重来 —— 那是退步不是补漏。`assistant` / `toolResult` / `system` /
	 * `bashExecution` / `branchSummary` / `compactionSummary` 都不是任务指令，一律跳过。
	 *
	 * `display === false` 的 custom 消息也跳过：它们是 `before_agent_start` 注入的**上下文**
	 * （core-rules 的规则正文、simple-task 的清单、plan-mode 的说明），由 `_prepareRun` 排在
	 * 真正的任务消息**之后**拼进同一批 —— 不排除的话每轮的最后一条 `message_start` 都是一段
	 * 记忆索引，摘要会被它盖掉。显式 `display: false` 才算注入（未声明 `display` 的照常算）。
	 */
	pi.on("message_start", async (event, ctx) => {
		const message = event.message as
			| { role?: unknown; content?: unknown; display?: unknown }
			| undefined;
		if (message?.role !== "custom") return;
		if (message.display === false) return;
		const text = textFromContent(message.content);
		if (text === "" || text === lastMessageStartText) return;
		lastMessageStartText = text;
		applyPrompt(text, ctx);
	});

	pi.on("agent_start", async (_event, ctx) => {
		turnStartedAt = Date.now();
		turnOutcome = null;
		resetCounter("thinking");
		resetCounter("toolcall");
		executingTools.clear();
		streamingTool = null;
		clearThinkFlow();
		lastMessage = null;
		lastWorkingStats = undefined;
		syncPromptStatus(ctx);
		syncTerminalTitle(ctx, activePromptText());
		// print / json 模式没有 working loader 行，起定时器只是白跑。
		if (ctx.hasUI) {
			// 回合开始时装帧表：此刻 spinner 还没渲染（流式开始才出现），相位复位看不见；
			// 换会话后 pi 的 resetExtensionUI() 会把 indicator 还原成默认帧，这里一并补回来。
			installRainbowSpinner(ctx);
			startTimer(ctx);
			refresh();
		}
	});

	pi.on("message_update", async (event) => {
		const streamEvent = event.assistantMessageEvent as
			| { type?: string; delta?: string; contentIndex?: number; partial?: unknown }
			| undefined;
		switch (streamEvent?.type) {
			// 三个 *_start 都是一小段的起点：该段计数器清零，从头重新数。
			case "thinking_start":
				resetCounter("thinking");
				beginThinking();
				break;
			case "thinking_end":
				finishThinking();
				break;
			// 旁白开始 = Think 残影的终点：正文一出现就立刻撤掉；即便后端没发 text_start，
			// 第一个 text_delta 也会把它清掉。两者都不计 token。
			case "text_start":
				clearThinkFlow();
				break;
			case "toolcall_start": {
				finishThinking();
				const name = toolNameFromPartial(streamEvent as { contentIndex?: number; partial?: unknown });
				if (name !== null) streamingTool = name;
				resetCounter("toolcall");
				break;
			}
			case "toolcall_end":
				streamingTool = null;
				// 刻意不清零 toolcall 计数器：`tool_execution_start` 紧接着就到，执行期间
				// 显示的仍然是这条命令的量；清零会让整个执行期显示 `↓ 0 tokens`。
				break;
			// delta 按自己的类型归到对应段，于是推理帧不会算进工具命令的数里。
			case "thinking_delta":
				if (!thinking) {
					resetCounter("thinking");
					beginThinking();
				}
				accumulate("thinking", typeof streamEvent.delta === "string" ? streamEvent.delta : "");
				appendThinking(typeof streamEvent.delta === "string" ? streamEvent.delta : "");
				break;
			case "toolcall_delta":
				accumulate("toolcall", typeof streamEvent.delta === "string" ? streamEvent.delta : "");
				break;
			case "text_delta":
				clearThinkFlow();
				break;
		}
		refresh();
	});

	pi.on("tool_execution_start", async (event) => {
		executingTools.set(event.toolCallId, event.toolName);
		// 参数流式阶段可能没拿到名字（partial 缺块），执行态是权威来源，这里补上。
		streamingTool = null;
		refresh();
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		executingTools.delete(event.toolCallId);
		// 问卷退出时会把 indicator 恢复成 pi 的默认帧（它不知道本扩展的彩帧），这里补装回去。
		if (event.toolName === ASK_USER_QUESTION_TOOL) installRainbowSpinner(ctx);
		refresh();
	});

	pi.on("agent_before_settle", async (event) => {
		// 结局只有这里能拿到（`agent_settled` 不带载荷），结束符按它决定写不写。
		turnOutcome = event.outcome;
	});

	/**
	 * `agent_settled` 才是回合真正结束（`agent_end` 之后还可能自动重试、自动压缩
	 * 或继续排队的后续消息 —— 那些阶段 spinner 仍在转，所以不能提前停表）。
	 */
	pi.on("agent_settled", async (_event, ctx) => {
		// 结束符要用回合时长与结局，两者都得在清状态之前取出来。
		const settledAt = Date.now();
		const startedAt = turnStartedAt;
		const completed = turnOutcome === "completed";
		// 留存本回合的摘要给下一回合的延续短语用（`继续` 这类输入要带上「上一任务」才
		// 有语义）。摘要没算成（短提示词 / 请求失败）就不动旧值 —— 宁可延续到更早的任务，
		// 也不清空。回合被打断同样留存：下一句 `继续` 续的就是被打断的那件事。
		if (promptSummaryText !== null) lastTurnSummary = promptSummaryText;
		syncPromptStatus(ctx, false);
		syncWorkingStats(ctx, null);
		syncTerminalTitle(ctx, "");
		stopActivity();
		clearThinkFlow();
		turnStartedAt = null;
		turnOutcome = null;
		lastMessage = null;
		promptText = null;
		promptSummaryText = null;
		lastInputText = null;
		lastMessageStartText = null;
		try {
			ctx.ui.setWorkingMessage(); // 无参 = 恢复 pi 默认文案
		} catch {
			// 旧 ctx，忽略
		}
		// 结束符：写一条会话条目，历史里留一行「跑了多久 · 几点结束」。
		// 只认正常完成；`startedAt === null`（没见到 agent_start，比如中途重载）不写。
		if (!TURN_MARKER_ENABLED || !completed || startedAt === null) return;
		// 还有后台任务在跑、或后台终态通知还没投递就不写（见文件头）：那行「done」
		// 此刻是假的。探测放在上面两道判断之后，被打断 / 报错的回合一次都不问。
		if (await workStillPending()) return;
		// 探测是异步的（最多一个超时），这段窗口里可能已经起了**新回合**（后台任务完成会
		// `triggerTurn` 唤醒一轮、用户也可能直接发了下一句）。旧 widget 方案在这里要让位；
		// 现在写的是会话条目 —— 它就属于刚结束的那一轮，新回合开不开都不该被吞掉。
		writeTurnMarker(
			ctx,
			formatTurnMarker(pickTurnVerb(), formatDuration(settledAt - startedAt), formatEndClock(new Date(settledAt))),
		);
	});

	/**
	 * 弹窗期间冻结一切周期性重绘，让用户能上翻看长内容（plan-mode 批准框）。
	 * 事件由 pi 的 `withUIPrompt` 发出，覆盖 select / confirm / input / editor / custom
	 * 五种对话框；嵌套弹窗靠 `uiPromptDepth` 计数，只在最外层进出时发事件，所以这里
	 * 不用自己防嵌套。
	 */
	pi.on("ui_prompt_start", async (_event, ctx) => {
		pauseForUiPrompt(ctx);
	});
	pi.on("ui_prompt_end", async () => {
		resumeAfterUiPrompt();
	});

	pi.on("session_info_changed", async (_event, ctx) => {
		// pi 自己改会话名时会先调 updateTerminalTitle 覆盖标题：运行中重新钉回摘要标题，
		// 空闲时恢复带新 sessionName 的 pi 原标题。
		syncTerminalTitle(ctx, turnStartedAt !== null ? activePromptText() : "");
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		syncPromptStatus(ctxRef, false);
		syncWorkingStats(ctxRef, null);
		syncTerminalTitle(ctx, "");
		stopActivity();
		clearThinkFlow();
		turnStartedAt = null;
		turnOutcome = null;
		promptText = null;
		promptSummaryText = null;
		lastTurnSummary = null;
		// 去重键也要清：新会话里用户可能又敲一条与上一会话最后一条完全相同的提示词，
		// 留着旧值会把它当成「重复的 input」直接跳过。
		lastInputText = null;
		lastMessageStartText = null;
	});
}
