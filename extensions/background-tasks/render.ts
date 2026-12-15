/**
 * background-tasks/render.ts — 三个工具调用块 + 终态通知的**展示形态**纯逻辑层。
 *
 * 不 import pi / pi-tui —— 颜色由主题的 `fg(slot, text)` 注入、折行由 index.ts 那侧做
 * （那边才拿得到真 theme 与 `wrapTextWithAnsi`），所以 `node --test` 能直接断言结局分类、
 * 标题装饰、树前缀、预览截断这些**决定**。与 `status.ts`（dock 行）、`plan-mode/render.ts`
 * 同一套取舍：纯模块定形态，接线模块上色折行。
 *
 * ## 形态（用户 2026-09-30 定：参照 plan 工具调用块）
 *
 * `run_in_background` / `background_output` / `background_kill` 原先走 pi 的默认工具壳：
 * 整块套 `toolSuccessBg` 底色、`Box(1, 1)` 的 paddingY 给上下各一行空行、标题只有加粗
 * 工具名、结果全文平铺（且被 pi 默认裁到 10 行）。终态通知同理套 `customMessageBg` 底色。
 * `bg_wait`（pi-subagents 注册的后台等待工具）同一套形态 —— 用户 2026-10-18 定，它原先仍是
 * 默认壳（底色 + 上下空行 + `bg_wait id="…"` 标题）。
 * 现在统一改成本机 bash / plan 块同族的树形观感：
 *
 * ```
 * • run_in_background
 *   │ 已在后台启动 bg_1（pid 12345）。
 *   └ 日志：/…/bg_1.log
 * ```
 *
 * 终态通知（`✓ 后台任务 bg_1 结束` → 圆点顶格、对号移行末，标题改用英文
 * `Background task bg_1 finished ✔` —— 用户 2026-10-17 定，与 dock 的 `running` / 表头同一种
 * 语言；正文那几行仍是中文通知原文）：
 *
 * ```
 * • Background task bg_1 finished ✔
 *   │ 后台任务 bg_1 已成功结束（exit 0），运行 5s。
 *   │ 完整日志：/…/bg_1.log
 *   └ ┌──────┬────────────┬─────────┬──────┐
 *     │ id   │ command    │ status  │ time │
 * ```
 *
 * （末尾那张任务总览表同时出现在 `run_in_background` 的结果块里 —— 用户 2026-10-18 定。）
 *
 * **标记只属于终态通知，且恒为 `✔`**（用户 2026-09-30 分三轮定下）：对号在这套界面语言里的
 * 意思是「任务跑完了」，而 `run_in_background` 成功恰恰意味着任务才刚开始；叉号对工具块
 * 也是多余的 —— 圆点颜色已经是结局灯。所以**工具块只有圆点、无任何标记**；终态通知
 * 保留「圆点 + 行末 `✔`」，且**只要结束就是 `✔`**（失败时圆点变红、正文写失败原因，
 * 而不是把对号换成叉）。详见 `bgToolTitleParts` / `bgNotificationTitleParts`。
 *
 * 三件事由本模块定：
 *
 *   1. **结局分类**（`classifyBgToolOutcome` / `classifyBgNotificationOutcome`）—— 成功 /
 *      没成但不是错 / 真错误 / 执行中。三个工具的正常返回都带 `details.ok`（true=成功，
 *      false=参数错/找不到任务/杀不掉），pi 眼里 `ok:false` 仍是正常返回（`isError` 为 false），
 *      所以分类必须读 details，不能只看 isError。
 *   2. **标题行的点与标记**（`bgToolTitleParts` / `bgNotificationTitleParts`）—— 工具块：
 *      绿 `•`（成功）/ 灰 `•`（没成但不是错、执行中）/ 红 `•`（真错误），均无标记；
 *      终态通知：`•`+行末 `✔`（只要结束就是 ✔；exit 0 绿、killed / 非 0 红，成败靠点色）。
 *      用 `success` / `dim` / `error` 三个语义槽，与 plan 块、dock 行同一套配色哲学。
 *   3. **树前缀**（`bgResultTreePrefixes`）—— 除末行外每行 `│ `，**末行 `└ `**。
 *
 * 几何与 plan 块是**同一张表**：标题行从状态圆点起**顶格**（圆点是这一块的状态灯，贴着
 * 左边界块与块才分得开），正文树前面挂 **2 列**缩进（`BODY_INDENT`），于是 `•` 在列 0、
 * `│` / `└` 在列 2、正文在列 4 —— `│` 正好落在 `run_in_background` 首字母 `r` 正下方。
 * 结构符 `│` / `└` 走 `dim` 槽且**自成一段 SGR**（不让后面正文的颜色透上来），正文走
 * **结果正文色**（皮肤 `vars.bashOutput`，没定义时退回 `toolOutput` 槽；
 * 用户 2026-10-06 定：与 bash 工具调用后显示的输出结果同色，而不是 `text` 槽的 fg）。
 *
 * ## 预览截断（保留 pi 默认壳原有的行为）
 *
 * pi 的默认结果壳把正文裁到 `FALLBACK_PREVIEW_LINES`（10）行并给一条
 * `... (N more lines, ctrl+o to expand)` 提示；换成 self 壳后这条裁剪会消失，所以本模块
 * 自己补回来（`PREVIEW_MAX_LINES` + `previewMoreLinesHint`），否则 `background_output`
 * 一次 30000 字符的返回会平铺满屏。展开态（ctrl+o，`expanded`）不裁，与 bash / tool-diff
 * 块一致。截断按**折行之后**的视觉行数算（与树前缀同口径）。
 *
 * ## 连续调用折叠时的标题后缀
 *
 * `taskCountSuffix` 给出 ` (5 tasks)`（用户 2026-12-13 定）：默认只有多成员分组才带，单块时
 * 返回空串；单任务合并形态（2026-12-15 定，有表快照的单任务块）传 `minCount = 1` 也带
 * ` (1 tasks)`。分组状态本身在 `group.ts`。
 */

/** 树前缀：`│ ` = 还有下文，`└ ` = 末行。各自 2 列（box-drawing 字符 + 空格）。 */
export const TREE_PIPE = "│ ";
export const TREE_LAST = "└ ";

/**
 * 正文树的前导缩进与树形 gutter 的几何（与 plan-mode/index.ts 同值）：
 * `•` 在列 0、`│` / `└` 在列 2、正文在列 4。
 */
export const BODY_INDENT = "  ";
export const GUTTER_WIDTH = 2;

/**
 * 正文色：**先看皮肤 `vars.bashOutput`，没有则用主题的 `toolOutput` 槽**。
 *
 * 用户 2026-10-06 定：后台任务（工具块与终态通知）的正文要**与 bash 工具调用后显示的
 * 输出结果同色**。那个颜色是扩展自造的（本机四套皮肤下它都比 `text` 暗 —— pi-coder-1337
 * `#999999` vs `#f8f8f2`，是「输出」而非「要逐字读的正文」的语义）。
 *
 * 它以前是皮肤 `colors` 里的自定义 key（pi ≤ 1.1.0 对未知 key 放行），**pi 1.2.0 的 strict
 * schema 把那条路断了**（多一个 key 整份皮肤作废、回退 system）—— 现在写在皮肤文件的
 * `vars` 里，由 `../theme-extra/colors.ts` 读出来转成转义串（`index.ts` 的 `pickBodySlot`）。
 *
 * 回退的意义：内置 dark / light 与 pi-coder-catppuccin 都没这个色，那时用所有工具输出共用的
 * `toolOutput` —— 那些皮肤下 bash 输出本色也是它，两边自动同色。
 */
export const BODY_TEXT_VAR = "bashOutput";
/** 第一优先级取不到时用的**官方槽位名**（走 `theme.fg()`）。 */
export const BODY_TEXT_TOKEN = "toolOutput" as const;

/**
 * 非展开态下正文最多渲染的**视觉行**数（与 pi 默认壳的 `FALLBACK_PREVIEW_LINES` 同值，
 * 保持从默认壳换到 self 壳后截断行为不回归）。展开态（ctrl+o）不受此限。
 */
export const PREVIEW_MAX_LINES = 10;

/**
 * 一次工具调用 / 一条终态通知的**展示结局**。
 *
 * `pending` 是「结果还没到」（执行中），不由 `classifyBgToolOutcome` 产生 —— 那个函数
 * 只在有结果时被调用。
 */
export type BgToolOutcome = "pending" | "success" | "declined" | "error";

/** 标题行的点与标记能用的语义槽（三套本机皮肤与 pi 内置 dark/light 都有）。 */
export type BgToolSlot = "dim" | "success" | "error";

/**
 * 把一次工具结果分类成展示结局。
 *
 * 判定顺序：**isError 优先**（真错误压过 details 里的任何字段），然后看 details 的 `ok`
 * 是不是**严格 true**，其余一律 `declined`。
 *
 * 为什么「其余」都算没成而不是「算成功」：三个工具的每种非成功返回都带 `details.ok === false`
 * （空 command / 工作目录不存在 / 找不到任务 / 杀不掉），而 details 缺失只可能是历史会话里的
 * 旧形状或异常路径 —— 那种情况画个灰点比画个绿点诚实（工具块无标记，点色就是全部结局信号，
 * 绿点会被读成「已办成」）。
 */
export function classifyBgToolOutcome(isError: boolean, details: unknown): BgToolOutcome {
	if (isError) return "error";
	if (details !== null && typeof details === "object") {
		const record = details as { ok?: unknown };
		if (record.ok === true) return "success";
	}
	return "declined";
}

/**
 * 终态通知的展示结局（读 `sendMessage` 时写进 `details.task` 的那份任务快照）。
 *
 *   exit 0                    → success（绿 `•`）
 *   被 kill / 非 0 退出      → error（红 `•`）
 *   exit 0 但 failureSignals 非空 → error（红 `•`；2026-11-25，管道吞码 / 脚本自己吞错）
 *   task 缺失 / 形状认不出   → error（旧形状或异常路径，画红比画绿诚实）
 *
 * 只有两态，**刻意不用四态里的 declined**：改形之前本渲染器就是一个二值判定
 * （`failed = killed || exit !== 0`），本次只换形状不换语义；而且 dock 行（`status.ts`）
 * 同样把 killed 与非 0 退出都归到 `error` 槽，两处一致。被主动 kill 的任务读成红色不算
 * 误报：它确实没把活干完。注意这个分类现在**只决定圆点颜色**（结局灯）—— 行末标记
 * 恒为 `✔`（只要结束就是 ✔，见 `bgNotificationTitleParts`），成败靠点色与正文区分。
 */
export function classifyBgNotificationOutcome(task: unknown): BgToolOutcome {
	if (task === null || typeof task !== "object") return "error";
	const record = task as { status?: unknown; exitCode?: unknown; failureSignals?: unknown };
	if (record.status === "killed") return "error";
	if (typeof record.exitCode === "number" && record.exitCode !== 0) return "error";
	// exit 0 但输出里写着失败（2026-11-25）：这也是没干成，画绿点等于把红说成绿。
	// 旧消息没这个字段 → undefined → 照旧绿（历史块重放不变形）。
	if (Array.isArray(record.failureSignals) && record.failureSignals.length > 0) return "error";
	return "success";
}

/**
 * `bg_wait`（pi-subagents 的后台等待工具）的结局分类。
 *
 * 它的 `details` 形状与本扩展三个工具不同（`{ mode: "management", results, completions?, wait? }`，
 * 没有 `ok`），所以不能复用 `classifyBgToolOutcome`：那样每个成功等到的结果都会被画成灰点。
 *
 *   isError                     → error（红）
 *   details.completions 非空   → success（绿）：真的等到了结果
 *   其余（没等到 / 时间窗到了 / 让路）→ declined（灰）：没办成但不是错
 *
 * 「没有可等的运行」（`No active run matched …`）落在 declined —— 与 `background_output`
 * 的「没有这个任务」同一档：模型下一步自己就能纠正，不需要红点示警。
 */
export function classifyBgWaitOutcome(isError: boolean, details: unknown): BgToolOutcome {
	if (isError) return "error";
	if (details !== null && typeof details === "object") {
		const completions = (details as { completions?: unknown }).completions;
		if (Array.isArray(completions) && completions.length > 0) return "success";
	}
	return "declined";
}

/** 工具块标题行该画什么：只有点的色槽（工具块**不打任何标记**）。 */
export interface BgToolTitleParts {
	dotSlot: BgToolSlot;
}

/**
 * 标题的数量后缀（用户 2026-12-13 定）：` (5 tasks)` / ` (4 outputs)`。
 *
 * 连续调用折叠成一块后只剩一块画正文，标题必须自己回答「这块代表几个」。单块
 * （`count < minCount`）默认返回空串 —— 那时标题与改这条之前**逐字节相同**，历史块重放不变形。
 * `minCount = 1` 给单任务合并形态用（用户 2026-12-15 定）：` (1 tasks)`。
 */
export function taskCountSuffix(count: number, noun = "tasks", minCount = 2): string {
	if (!Number.isFinite(count) || count < minCount) return "";
	return ` (${Math.floor(count)} ${noun})`;
}

/**
 * `background_output` 折叠分组的标题后缀（用户 2026-12-15 定）：` (4 outputs)`。
 *
 * 与 `taskCountSuffix` 同一个理由，只是名词换掉 —— 这些块读的是输出、不是任务。
 */
export function outputCountSuffix(count: number): string {
	return taskCountSuffix(count, "outputs");
}

/**
 * `background_kill` 折叠分组的标题后缀（用户 2026-12-15 定）：` (N kills)`。
 */
export function killCountSuffix(count: number): string {
	return taskCountSuffix(count, "kills");
}

/**
 * 折叠分组正文的那一行汇总（用户 2026-12-13 定，第二轮；2026-12-15 扩到单任务）：
 * `All 1 tasks in the background.` / `All 5 tasks in the background.`
 *
 * 早先把最新那条的「已启动 / 命令 / 日志」三行整段搬上屏，可命令一长就折成三四行，五个任务
 * 连着起时那几行几乎一模一样 —— 真正新增的信息只有下面那张表。所以有表时正文只留这一行，
 * 其余交给表；**单任务也用同一行**（用户 2026-12-15 定）：只有一个任务时也走合并形态，
 * 只不过表里只有一行。**0 / 异常返回 `undefined`**（保留完整三行）。
 *
 * 折行、预览截断、表都不受影响：这是「正文该写什么」，不是「怎么排」。
 */
export function groupSummaryLine(count: number): string | undefined {
	if (!Number.isFinite(count) || count < 1) return undefined;
	return `All ${Math.floor(count)} tasks in the background.`;
}

/**
 * 批量终态通知正文的那一行汇总（用户 2026-12-13 定）：`3 background tasks finished.`
 *
 * 与 `groupSummaryLine` 同一个理由：同一次碰撞里结束三个任务时，三段「已成功结束 / 命令 /
 * 日志 / 输出尾部」叠起来占十几行，而它们的结局与耗时下面那张表已经全写了。
 * **单任务通知不受影响**（`count <= 1` 返回 `undefined`）—— 那时它是会话里唯一一条结局陈述。
 */
export function batchSummaryLine(count: number): string | undefined {
	if (!Number.isFinite(count) || count < 2) return undefined;
	return `${Math.floor(count)} background tasks finished.`;
}

/**
 * 终态通知折叠组的标题后缀（用户 2026-12-15 定）：` (10 tasks finished)`。
 *
 * 折叠成一块后只剩最新那条的标题，标题必须自己回答「这一批一共结束了几个」。单成员
 * （`count <= 1`）返回空串 —— 那时标题与改这条之前逐字节相同。
 */
export function noticeCountSuffix(count: number): string {
	if (!Number.isFinite(count) || count < 2) return "";
	return ` (${Math.floor(count)} tasks finished)`;
}

/** 终态通知标题行该画什么：点的色槽 + 行末标记（恒为 `✔`，与点同色）。 */
export interface BgNotificationTitleParts extends BgToolTitleParts {
	mark: "✔";
	markSlot: BgToolSlot;
}

/**
 * **工具调用块**的标题装饰（run_in_background / background_output / background_kill）：
 * 只有圆点，**不打任何标记**（用户 2026-09-30 分两轮定下）。
 *
 * 点的颜色就是结局灯：绿 = 成功（`success`）、灰 = 执行中 / 没办成（`dim`）、
 * 红 = 真错误（`error`）。为什么两个标记都不要：
 *
 *   - **`✔` 不要**：对号在这套界面语言里的意思是「任务跑完了」，而 `run_in_background`
 *     成功恰恰意味着任务**才刚开始**、还在后台跑 —— 给它打对号会被读成「已经结束」，
 *     并与紧接着那条终态通知的 ✔ 撞车。
 *   - **`✘` 也不要**：工具块已经有圆点表达结局，再叠一个叉是同一件事说两遗；而且
 *     `background_kill` 这类调用里，「没办成」（找不到任务 / 已终态）是模型自己下一步
 *     就能纠正的普通分支，不是需要警示的故障 —— 正文里已经写了原因（`没有这个任务：
 *     bg_9（已知：bg_1）`），灰点 + 那句正文就够了。
 *
 * 代价（已接受）：declined 与 pending 的圆点同为 `dim`，两者在标题行上不可区分 ——
 * 但 pending 没有正文（结果未到），declined 有，所以屏幕上仍分得开。
 */
export function bgToolTitleParts(outcome: BgToolOutcome): BgToolTitleParts {
	switch (outcome) {
		case "success":
			return { dotSlot: "success" };
		case "error":
			return { dotSlot: "error" };
		default:
			return { dotSlot: "dim" };
	}
}

/**
 * **终态通知**的标题装饰：圆点 + 行末 `✔`。**只要结束就是 `✔`**（用户 2026-09-30 定）：
 * 这条通知是「任务结束了」的报告，`✔` 断言的是「结束」而非「成功」 —— 所以 exit 0、
 * 被 kill、非 0 退出都打 `✔`，成败由**圆点颜色**（结局灯）与正文（`已成功结束` /
 * `已失败结束（exit=1）`）表达，而不是靠换一个叉号。
 *
 *   exit 0                 → 绿 `•` + 行末绿 `✔`
 *   killed / 非 0 / 认不出 → 红 `•` + 行末红 `✔`（红点 + 红 ✔ + 正文，失败仍一眼可辨）
 *
 * 通知与工具块不同，**保留标记**：它是会话里唯一一条「任务结局」的权威陈述，而且模型
 * 会因为它被叫醒开新一轮。点与标记**同色**（markSlot 恒等于 dotSlot）—— 分成两个字段
 * 只是为了让调用方不必自己再推一遍。
 */
export function bgNotificationTitleParts(outcome: BgToolOutcome): BgNotificationTitleParts {
	const { dotSlot } = bgToolTitleParts(outcome);
	return { dotSlot, mark: "✔", markSlot: dotSlot };
}

/**
 * 每行的树前缀：末行 `└ `，其余 `│ `。
 *
 * 0 行返回空数组（调用方据此不画正文），1 行返回 `["└ "]`（只有一行时它就是末行）。
 * 传入的行数是**折行 + 预览截断之后**的视觉行数 —— 折行碎片与截断提示行各算独立行，
 * 否则一个折成三行的长句会在第一片就画上 `└`，看起来像树提前结束了。
 *
 * `closeLast = false` 用于「这块正文后面还跟着别的东西」（`run_in_background` 与终态通知的任务
 * 总览表，见 `table.ts`）：此时**每一行都挂 `│ `**，树的收口交给后面那个子块的首行
 * （表格顶边框就是 `└ ┌──…`）。用户 2026-10-16 选的正是这个形态。
 */
export function bgResultTreePrefixes(lineCount: number, closeLast = true): string[] {
	if (lineCount <= 0) return [];
	const prefixes: string[] = [];
	for (let index = 0; index < lineCount; index += 1) {
		prefixes.push(closeLast && index === lineCount - 1 ? TREE_LAST : TREE_PIPE);
	}
	return prefixes;
}

/**
 * 预览被裁时的提示行文案（不含树前缀与缩进，由调用方挂）。`hidden` 是被裁掉的视觉行数。
 *
 * 措辞与 pi 默认壳的 `... (N more lines, ctrl+o to expand)` 同族（`…` 用 U+2026，与
 * bash-command-collapse 的截断提示一致）；`ctrl+o` 是 `app.tools.expand` 的默认绑定
 * （本机 keybindings.json 未改绑它，与 bash-command-collapse 的 `resolveExpandKey` 默认同值）。
 */
export function previewMoreLinesHint(hidden: number): string {
	return `… (${hidden} more line${hidden === 1 ? "" : "s"}, ctrl+o to expand)`;
}

/**
 * 正文被整段收成一行时的摘要文案（用户 2026-12-13 定）：`… (12 lines, ctrl+o to expand)`。
 *
 * 与 `previewMoreLinesHint` 是**两套措辞**，不能互相顶替：那个说的是「省了 N 行」（预览
 * 被裁掉的部分），这个说的是「正文共 N 行」（整段正文一行都不画）。`count` 是**正文行数**，
 * 含空行 —— 用户 2026-12-13 确认按这个口径。
 *
 * 单数走 `1 line`，`count < 1` 仍给 `0 lines`（调用方不会传，但函数不抛）。
 */
export function linesCollapsedHint(count: number): string {
	return `… (${count} line${count === 1 ? "" : "s"}, ctrl+o to expand)`;
}

/**
 * 把 `background_output` 的结果文本拆成 header 与正文。
 *
 * 结果形状是 `header\n\nbody`（`index.ts` 的 execute 用 `${header}\n\n${body}` 拼的）：
 * header = status / offset / `Log:` / WARNING 行，body = 本次增量输出。**找不到空行就返回
 * `undefined`** —— 调用方据此退回今天的 10 行预览，不拿整段正文当 header 丢掉。
 *
 * 按**第一个**空行切：正文里可以有多个空行，不能拿最后一个。
 */
export function splitOutputHeaderBody(text: string): { header: string[]; body: string[] } | undefined {
	const lines = text.split("\n");
	const index = lines.findIndex((line) => line.trim() === "");
	if (index < 0) return undefined;
	return { header: lines.slice(0, index), body: lines.slice(index + 1) };
}

/**
 * 折叠态要留的 header 行（用户 2026-12-13 定）：status + WARNING + `Log:`。
 *
 * `offset … → …` 那行在正常情况下不画 —— 它说的是「这次读了哪一段」，而增量读语义下那段
 * 数字本身不携带信息。**带备注时保留**：括号里是缓冲丢弃 / 超长截尾的事实（`index.ts` 把
 * `notes` 接在 offset 行尾），那种情况必须让用户看见。
 */
export function collapsedOutputHeaderLines(header: readonly string[]): string[] {
	return header.filter((line) => !(line.startsWith("offset ") && !line.includes("(")));
}

/**
 * 折叠态的正文摘要行：`… (N lines, ctrl+o to expand)` 或 `(no new output)`。
 *
 * 「无新输出」有两种形状都算：正文全是空行，或者正文就是 `index.ts` 写进去的那句
 * `(no new output)`。两种都直接回那句原文（**不套** `linesCollapsedHint`，否则会变成
 * `… (1 line, ctrl+o to expand)` —— 而那行恰恰不是要展开的东西）。
 */
export function outputBodySummaryLine(body: readonly string[]): string {
	if (body.every((line) => line.trim() === "")) return "(no new output)";
	if (body.join("").trim() === "(no new output)") return "(no new output)";
	return linesCollapsedHint(body.length);
}

/**
 * 会被缩略的标签行：只要标签后面跟一个空格就命中。
 *
 * `Log: ` 是本扩展三个工具结果里的标签；`Full log: ` 是终态通知正文里的同一个东西。
 */
export const LOG_LINE_LABELS = ["Log:", "Full log:"] as const;

/**
 * 日志路径行**永不折行**：放不下就把路径前段换成 `…`，只留装得下的尾部。
 *
 * 用户 2026-10-28 定：`Log: <很长的日志绝对路径>` 折行后会把树切成
 *
 * ```
 * │ Log:
 * │ /Users/…/bg_2.l
 * │ og
 * ```
 *
 * 末尾那个 `og` 是纯噪声 —— 路径本来就是要复制去用的东西，折行反而让人以为路径分两行。
 * 现在退化成一行 `Log:…agent/bg-tasks/<session>/bg_2.log`：**去掉了标签后的空格**（与用户
 * 给的样例一致）好给路径多留一列，且保留最有用的尾巴（文件名）。
 *
 * 三条规则：
 *
 *   1. 不是日志行（没有 `Log: ` / `Full log: ` 前缀）→ 原样返回，绝不碰别的正文。
 *   2. 放得下（`widthOf(line) <= width`）→ 一个字都不动（含标签后那个空格）。
 *   3. 放不下 → `Log:…` + 原路径最长的一个尾部，且**不超预算**；窄到连一个字符都放不下时
 *      至少交出 `Log:…`（宁多一列也不把路径整个噜掉）。
 *
 * 宽度由调用方注入（`piTui.visibleWidth`）—— 本模块不 import pi-tui，与整个文件的取舍一致；
 * 尾部按**码点**切（路径是 ASCII，不拆代理对）。二分是因为「尾部越长行越宽」单调。
 */
export function fitLogLine(line: string, width: number, widthOf: (text: string) => number): string {
	const label = LOG_LINE_LABELS.find((candidate) => line.startsWith(`${candidate} `));
	if (label === undefined) return line;
	const budget = Math.max(0, Math.floor(width));
	if (widthOf(line) <= budget) return line;
	const head = `${label}…`;
	const tail = Array.from(line.slice(label.length + 1));
	let low = 0;
	let high = tail.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (widthOf(head + tail.slice(tail.length - mid).join("")) <= budget) low = mid;
		else high = mid - 1;
	}
	return head + tail.slice(tail.length - low).join("");
}
