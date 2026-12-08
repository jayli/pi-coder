/**
 * Thinking Window Extension（文件名沿用 thinking-collapse.ts）
 *
 * 把 assistant 的 thinking 块渲染成**一条连续横向滚动的行**，避免大段推理刷屏。
 * 纯显示层：session / 模型上下文里的原文完全不变。
 *
 * 形状永远是：
 *
 *     Think: …最新写下的 token 一直追加在行尾
 *
 * 设计意图是「一条不间断的 token 流」：
 *   - **不分段、不换行**：thinking 里所有换行（模型自己折的行、空行分段、列表项、代码围栏内）
 *     全部拼进这同一条行 —— 上一段结束后，下一段直接接续在上一段的结尾，**不另起一行**。
 *     于是 Think 区域从头到尾只有一行在滚动，不会看到「换行重新起头」的动作。
 *   - **段落接缝（原文空行处）中文 ↔ 中文补一个逗号**，免得两段无缝粘连读起来像一句话
 *     （`第一段，第二段`）；上一段末尾本来就有标点时不重复补，英文 / 中英混排仍按空格规则。
 *     段内折行（没有空行）不补逗号 —— 否则模型自己折的每一行都会多一个。
 *   - 整行超出终端宽度时从**头部**丢掉溢出字符、行首补一个 `…`，行尾永远是最新写下的 token；
 *     放得下就全量显示，不补 `…`。
 *   - 行尾**不顶格**：可见宽度比终端少 5 列（`window.ts` 的 `RIGHT_INSET`，用户 2026-10-27 定为 3 列、
 *     2026-12-08 改为 5 列：顶格不好看，要离右边框约 5 个英文字符）。窄到扣完这 5 列就装不下「标签 + `…` + 1 列正文」时不扣。
 *   - 行首带 `Think: ` 标签（顶格，无竖线 gutter），始终钉在这一行最前面。
 *
 * 这里**没有**「短段回填补满整行」的逻辑：曾经有过（最后一段太短时把被顶出去的开头拉回来
 * 拼满行，还配过 `isStreaming` 闸门只在定型后补），但它会不断改变整行构成、打断「token 持续
 * 流动」的观感，已整体移除。现在短 thinking 就是短，行尾留白，不补。
 *
 * 标签用 `\x1b[23m` 关掉斜体再 `\x1b[3m` 打开，于是标签是正常字形、正文仍是 pi 给 thinking
 * 块的斜体 + thinkingText 颜色（终端不支持 ANSI 时不夹这对控制码）。
 *
 * 刻意**不再**输出 `… (123 tokens hidden)` 提示行：底部 spinner 已经在数 token 了。
 *
 * ## 硬性不折行（本扩展的核心约束）
 *
 * 本扩展输出的行必须**恰好一行**，绝不允许被 pi 二次折行 —— thinking 内容不会被仔细阅读，
 * 格式整洁比内容完整更重要，所以宁可截掉字符（补 `…`）也不折行。全行拼接、头部截断、
 * 反引号配对、**marked 转义钩子**（防 email / 未配对 `](` 规则吃掉我们自己插入的 ANSI 转义 ——
 * 那是用户 2026-10-12 报的折行真因）、出口兜底截断的全部实现与理由
 * 都在 `./thinking-collapse/window.ts`
 * （那个模块**不 import pi / pi-tui**，宽度函数注入，因此 `node --test` 能直接跑它）。
 *
 * 行宽度量用 pi-tui 的 `visibleWidth`（和 pi 自己的渲染器同一套实现），所以本扩展预裁出来的
 * 行在 pi 那边不会再被二次折行。
 *
 * 窗口本身没有可调的参数 —— 曾经有过 `/thinking-collapse off | on | <n>` 与给 thinking
 * 上彩虹色的 `/rainbow`，都已移除。
 *
 * ## `/thinkflow on | off`：两种加载动效
 *
 *   - `off`（**出厂默认**）—— 行行切换：按终端宽度切行，屏幕只留**已经填满的那一行**；正在被 token 填的那一行
 *     不显示，填满的瞬间才做一次老行淡出（faint）→ 新行淡入（faint）→ 常态
 *     （`buildThinkingRowView` + `advanceFlow`）。开头第一行例外：还没有完整行时它逐字长出。
 *   - `on` —— 一条连续横向滚动的行：文字像水流一样从右往左涌进来，行尾永远
 *     是最新 token（`window.ts` 的 `buildThinkingWindow`）。
 *
 * 两种模式都**恰好一行**，都扣同样的右侧留白（`RIGHT_INSET` = 5 列）。
 *
 * 状态落盘在 `~/.pi/agent/thinkflow.json`（`{"scroll": true|false}`，见
 * `./thinking-collapse/thinkflow.ts`）；`PI_THINKFLOW=on|off` 只改**初始值**（写盘值优先，
 * 命令永远能自己改回来）。
 *
 * ## 收尾：`Thought for 23s (234 tokens)`
 *
 * thinking 一结束（`thinking_end`，不等整条消息）就换成一行摘要。这是**唯一**的收尾形态 ——
 * 曾经有过 `/think-tail on` 把最后那截推理留在 `Think: ` 后面当残影，用户 2026-12-08 要求
 * 把这个开关与 on 的逻辑整个删掉。秒数只算 Think 段（实测），token 由 thinking 原文现算；
 * 细节、段键与已接受的边缘情形都在 `./thinking-collapse/thought.ts` 头部。
 *
 * 查不到秒数时**绝不显示摘要**（宁可保持原形态，也不自造一个数字）。
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

import {
	buildThoughtSummary,
	thoughtRunKey,
} from "./thinking-collapse/thought.ts";
import {
	THINKFLOW_CONFIG_FILENAME,
	loadThinkflowConfig,
	saveThinkflowConfig,
	thinkflowConfigPath,
} from "./thinking-collapse/thinkflow.ts";
import {
	advanceFlow,
	buildThinkingRowView,
	buildThinkingWindow,
	rowBudget,
	type FlowState,
} from "./thinking-collapse/window.ts";

/** 终端明显不支持 ANSI 时不要夹控制码，否则会把 `\x1b[23m` 当字面字符画出来。 */
function ansiCapable(): boolean {
	return process.env.TERM !== "dumb" && !process.env.NO_COLOR;
}

/**
 * 「段键 → 实测毫秒」表的上限。一个会话可以跑几百条消息，每条消息一两段 thinking —— 不封顶
 * 就是一条永远不会收缩的内存。超了丢最老的（Map 保持插入顺序），丢掉的段下一次渲染退回当前模式的原形态（滚动行 / 切行的当前行），
 * 代价只是「很久以前那一段不再显示摘要」。
 */
const RUN_DURATION_LIMIT = 400;

export default function (pi: ExtensionAPI) {
	/**
	 * `/thinkflow` 的状态：`false`（默认）= 行行切换；`true` = 水流滚动。
	 *
	 * `PI_THINKFLOW=on|off` 只改**初始值**（写盘值优先，命令永远能自己改回来）。
	 */
	let thinkflowFile = thinkflowConfigPath();
	let thinkflowScroll = initialThinkflowScroll(thinkflowFile);

	/**
	 * 行行模式的过渡相位。live 消息同一时刻只有一条，所以一个槽就够；
	 * `message_start` / `message_end` 都清掉，避免跨消息重放动画。
	 */
	let flowState: FlowState | undefined;

	/**
	 * 当前这一轮 thinking 是否**仍在流式输出**。
	 *
	 * 为什么不用 `context.isStreaming`：那个标志属于**整条 assistant 消息**，要到
	 * `message_end`（回答正文、工具调用全部写完）才翻假 —— 于是 thinking 早早写完了，
	 * 摘要还要等整轮结束才换上来。thinking 自己的边界在流式事件里：`thinking_end`（上游
	 * Anthropic 协议的 `content_block_stop`，本机网关实测会在正文/工具调用之前发）。
	 *
	 * 事件顺序上这个标志天然来得及：`agent-session.js` 先 `await _emitExtensionEvent(...)`
	 * 再 `_emit(...)` 通知 UI，所以本处理器总是在 pi 重渲染（每个 message_update 都调
	 * `updateContent` + `requestRender`）**之前**把它改好，那一帧就已经是摘要形态。
	 *
	 * 只用一个布尔量：同一消息里“thinking → 正文 → 又 thinking”（交错思考）时，先写完的那个
	 * 块在第二个块流式期间会被当成“仍在流式”。要精确到块得拿 markdown 文本去和 contentIndex 对，
	 * 一旦对不上就是**整段都不换摘要**（比这个边缘情形差得多），所以不做。
	 */
	let thinkingStreaming = false;

	/**
	 * 当前 thinking 段里已经写下的原文（按 contentIndex 分槽）。`thinking_end` 与
	 * `message_end` 都从这里截段文本算段键 —— 与渲染器拿到的 markdown 同一口径（见 `thoughtRunKey`）。
	 *
	 * 用 Map 而不是单个字符串：交错思考同一条消息里会有多个块，收表时得知道是哪一段。
	 */
	const runTexts = new Map<number, string>();
	/** 当前消息里各 thinking 段的表起时刻（毫秒）；`thinking_end` 收表后删掉。 */
	const runStartedAt = new Map<number, number>();
	/**
	 * 当前消息里**已经收表**的段（contentIndex → 毫秒）。`message_end` 靠它给没测到的段补齐、
	 * 并算出「同一消息里连续 thinking 块」的求和键。
	 */
	const runDurations = new Map<number, number>();
	/**
	 * 全局的「段键 → 实测毫秒」表。渲染器只能按内容查（context 里没有消息身份、没有
	 * contentIndex），所以键就是归一后的文本哈希，详见 `thoughtRunKey`。
	 *
	 * 登记的口径只有一种：**渲染器会看到的那一条 markdown**。live 是 `message_end` 时按
	 * 「连续 thinking 块」分组求和；恢复会话是 `hydrateRunDurations` 里同一分组套 `durationMs`。
	 */
	const runDurationsByKey = new Map<string, number>();

	/** 记一条实测（带容量上限：超了丢最老的，Map 保持插入顺序）。 */
	function rememberRun(key: string, ms: number): void {
		runDurationsByKey.delete(key);
		runDurationsByKey.set(key, ms);
		while (runDurationsByKey.size > RUN_DURATION_LIMIT) {
			const oldest = runDurationsByKey.keys().next();
			if (oldest.done) break;
			runDurationsByKey.delete(oldest.value);
		}
	}

	/** 清掉「当前消息」那一层状态（新消息开始 / 消息结束都得清）。 */
	function resetMessageRuns(): void {
		runTexts.clear();
		runStartedAt.clear();
		runDurations.clear();
		flowState = undefined;
	}

	/**
	 * 启动时的初始模式：`PI_THINKFLOW=on|off` 优先（只改初始值、不写盘），否则读配置文件。
	 *
	 * 环境变量只认 `on` / `off` 两个词：拼错 / 空值一律当作「没说」而落到写盘值，
	 * 因此「设错一个环境变量」不会把用户已经存好的选择静默抹掉。
	 */
	function initialThinkflowScroll(configFile: string): boolean {
		const env = (process.env.PI_THINKFLOW ?? "").trim().toLowerCase();
		if (env === "on") return true;
		if (env === "off") return false;
		return loadThinkflowConfig(configFile).scroll;
	}

	/**
	 * 收一段的表：把实测毫秒记进全局表。
	 *
	 * 时钟异常（起点丢了 / 倒挂）时不记：宁可这一段保持原形态，也不要写一个 0s 进去 ——
	 * 0s 会在屏幕上与真实秒数一样可信。
	 */
	function finishRun(contentIndex: number, now: number): void {
		const startedAt = runStartedAt.get(contentIndex);
		const text = runTexts.get(contentIndex);
		runStartedAt.delete(contentIndex);
		if (startedAt === undefined || text === undefined) return;
		const elapsed = now - startedAt;
		if (!(elapsed >= 0)) return;
		runDurations.set(contentIndex, elapsed);
		rememberRun(thoughtRunKey(text), elapsed);
	}

	/** 逐 delta 累加当前段的原文（`thinking_end` 若给了完整文本，会整段覆盖）。 */
	function appendRunText(contentIndex: number, delta: unknown): void {
		if (typeof delta !== "string" || delta === "") return;
		runTexts.set(contentIndex, (runTexts.get(contentIndex) ?? "") + delta);
	}

	/**
	 * 恢复会话 / 新会话：用每条 assistant 消息的 `durationMs` 预填历史 thinking 的秒数。
	 *
	 * 会话文件里没有 thinking 段的独立时间戳，`durationMs` 是整条响应的时长（比 Think 段略长）
	 * —— 这是恢复路径唯一能拿到的数。登记口径与 live 那一路的 `message_end` 完全一致：
	 * 每组**连续非空** thinking 块拼成一条 markdown（渲染器就这么拼），组键 → `durationMs`。
	 */
	function hydrateRunDurations(ctx: ExtensionContext): void {
		try {
			for (const entry of ctx.sessionManager.getEntries()) {
				if (entry.type !== "message") continue;
				const message = entry.message;
				if (!message || message.role !== "assistant") continue;
				const durationMs = (message as { durationMs?: unknown }).durationMs;
				if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) continue;
				for (const group of thinkingGroups(message.content ?? [])) {
					const joined = group
						.map((item) => item.text)
						.filter((text) => text !== "")
						.join("\n\n");
					if (joined !== "") rememberRun(thoughtRunKey(joined), durationMs);
				}
			}
		} catch {
			// 会话管理不可用 / 条目形状不对：不预填就是了，live 那一路照旧
		}
	}

	/**
	 * 把消息内容切成「连续 thinking 块」的组 —— 渲染器就是这个口径（`assistant-message.js`
	 * 只把相邻的 thinking 块拼成一条 markdown，遇到正文/工具调用就断开）。
	 * `contentIndex` 是块在**整条消息**里的下标，所以组内不能用数组下标去查段时长。
	 */
	function thinkingGroups(
		content: readonly { type?: string; thinking?: string }[],
	): Array<Array<{ contentIndex: number; text: string }>> {
		const groups: Array<Array<{ contentIndex: number; text: string }>> = [];
		let current: Array<{ contentIndex: number; text: string }> = [];
		for (let index = 0; index < content.length; index++) {
			const block = content[index];
			if (block && block.type === "thinking") {
				const text = typeof block.thinking === "string" ? block.thinking.trim() : "";
				current.push({ contentIndex: index, text });
				continue;
			}
			if (current.length > 0) groups.push(current);
			current = [];
		}
		if (current.length > 0) groups.push(current);
		return groups;
	}

	pi.on("session_start", async (_event, ctx) => {
		// `PI_THINKFLOW` 是初始值（写盘值优先 —— 命令永远能自己改回来）。
		thinkflowFile = thinkflowConfigPath();
		thinkflowScroll = initialThinkflowScroll(thinkflowFile);
		resetMessageRuns();
		hydrateRunDurations(ctx);
	});

	// thinking 块的起止（段计时与摘要都在同一条边界上）。
	pi.on("message_start", async (event) => {
		if (event.message.role === "assistant") {
			thinkingStreaming = false;
			resetMessageRuns();
		}
	});

	// 一条消息结束：给同一条消息里没测到 `thinking_end` 的段补 `durationMs`，再把「连续块」
	// 拼成一条 markdown 的组登记秒数（渲染器就是这么把它们拼起来的）。
	pi.on("message_end", async (event) => {
		thinkingStreaming = false;
		const message = event.message.role === "assistant" ? event.message : undefined;
		const durationMs = (message as { durationMs?: unknown } | undefined)?.durationMs;
		const fallback = typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : undefined;

		if (fallback !== undefined) {
			for (const [contentIndex, text] of runTexts) {
				if (!runDurations.has(contentIndex) && text.trim() !== "") {
					runDurations.set(contentIndex, fallback);
					rememberRun(thoughtRunKey(text), fallback);
				}
			}
		}

		// 连续 thinking 块：渲染器把它们按 `trim()` + '\n\n' 拼成一条 markdown，原样重放一遍求键。
		// 组的**段时长之和**才是这一条 markdown 对应的思考耗时；缺任何一段就整组不登记
		// （宁可将这一组退回原形态，也不拿残缺的和去冒充）。
		for (const group of thinkingGroups(message?.content ?? [])) {
			const timed = group.filter((item) => item.text !== "");
			if (timed.length === 0) continue;
			if (!timed.every((item) => runDurations.has(item.contentIndex))) continue;
			let total = 0;
			for (const item of timed) total += runDurations.get(item.contentIndex) ?? 0;
			rememberRun(
				thoughtRunKey(
					timed
						.map((item) => item.text)
						.join("\n\n"),
				),
				total,
			);
		}

		resetMessageRuns();
	});
	pi.on("message_update", async (event) => {
		const streamEvent = event.assistantMessageEvent;
		const contentIndex = typeof streamEvent?.contentIndex === "number" ? streamEvent.contentIndex : 0;
		switch (streamEvent?.type) {
			case "thinking_start":
			case "thinking_delta":
				thinkingStreaming = true;
				// 段计时：起点只认**第一次**看到这个 contentIndex 的时刻（`thinking_start` 优先，
				// 不发 start 的后端退到第一个 delta）。
				if (!runStartedAt.has(contentIndex)) runStartedAt.set(contentIndex, Date.now());
				if (streamEvent.type === "thinking_delta") appendRunText(contentIndex, streamEvent.delta);
				break;
			// thinking_end 是正常收尾；text_* / toolcall_* 是兼底 —— 个别后端不发 thinking_end
			// （pi 自带的 pi-messages provider 实测一个都没有），不能让摘要一直等下去，
			// 也不能让段的表一直开着。
			case "thinking_end":
				thinkingStreaming = false;
				if (typeof streamEvent.content === "string" && streamEvent.content.trim() !== "") {
					runTexts.set(contentIndex, streamEvent.content);
				}
				finishRun(contentIndex, Date.now());
				break;
			case "text_start":
			case "text_delta":
			case "toolcall_start":
			case "toolcall_delta":
				thinkingStreaming = false;
				// 兼底收表：只收**已经开表但还没收**的那些段，`message_end` 还给没收的补 durationMs。
				for (const index of [...runStartedAt.keys()]) finishRun(index, Date.now());
				break;
		}
	});

	// `/thinkflow on|off`：水流滚动 / 行行切换。
	pi.registerCommand("thinkflow", {
		description: "Thinking line animation: on = scrolling stream, off = row-by-row (on | off)",
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg === "on" || arg === "off") {
				const next = arg === "on";
				try {
					saveThinkflowConfig(thinkflowFile, { scroll: next });
				} catch (err) {
					ctx.ui.notify(
						`Could not persist the thinkflow toggle (${err instanceof Error ? err.message : String(err)}); it still applies for this session`,
						"warning",
					);
				}
				thinkflowScroll = next;
				// 换模式时丢掉相位：否则切到行行模式的第一帧会拿着上一个模式的行数去比对
				flowState = undefined;
				ctx.ui.notify(
					next
						? "Thinkflow: on (one rolling line, newest token at the tail)"
						: "Thinkflow: off (row by row, only the current line is shown)",
					"info",
				);
				return;
			}
			if (arg !== "" && arg !== "status") {
				ctx.ui.notify(`Usage: /thinkflow on | off (currently: ${thinkflowScroll ? "on" : "off"})`, "warning");
				return;
			}
			ctx.ui.notify(
				`Thinkflow: ${thinkflowScroll ? "on" : "off"} (${THINKFLOW_CONFIG_FILENAME}: ${thinkflowFile})`,
				"info",
			);
		},
	});

	pi.registerMarkdownTransformer((markdown, context) => {
		if (context.messageType !== "assistant-thinking") return markdown;

		// 收尾：thinking 已定型 + 查得到实测秒数 ⇒ 只留一行摘要。这是**唯一**的收尾形态
		// （`/think-tail` 已删）。`!thinkingStreaming` 让摘要在 `thinking_end` 就换上来，
		// 不必等整条消息；查不到秒数就不自造数字，退回当前模式的原形态。
		if (!thinkingStreaming) {
			const elapsed = runDurationsByKey.get(thoughtRunKey(markdown));
			if (elapsed !== undefined) return buildThoughtSummary(markdown, elapsed, context.availableWidth, visibleWidth);
		}

		const useAnsi = ansiCapable();
		// 滚动模式（默认）：与改造前逐字节相同。
		if (thinkflowScroll) {
			return buildThinkingWindow(markdown, context.availableWidth, visibleWidth, useAnsi);
		}

		// 行行模式：一次算行数、一次按相位取行。两次调用必须用同一个 `markdown`，
		// 否则 `rows` 与 `line` 会出自不同文本。
		//
		// 非流式（历史消息 / 恢复会话）也走这里，与 spec §边界情形 5 一致：直接渲染最后一行，
		// 不带动画。`advanceFlow` 给首帧就是 `settle + flowRowIndex`，所以无需单独分支 ——
		// 但**不能**把 `flowState` 带到下一帧历史重渲染上去（宽度不变时它会推进相位）。
		//
		// 注意**不能**用「要渲染的就是当前行 ⇒ 直接返回 `current.line`」那个早退：`current.line`
		// 是**最后一行**，而流式期间显示的是**已经填满的上一行**（`flowRowIndex`）—— 两者只在
		// 首行还没填满（`rows - 1 === flowRowIndex(rows)`）时重合。淡入那一帧恰好是「刚填满的整行」，
		// 它必须带 faint（否则「两拍」退化成「老行暗一下 → 新行硬切」），所以早退必须把 faint 排除在外。
		const budget = rowBudget(context.availableWidth, visibleWidth);
		const current = buildThinkingRowView(markdown, context.availableWidth, visibleWidth, useAnsi);
		if (!context.isStreaming) return current.line;
		const frame = advanceFlow(flowState, current.rows, budget.width);
		flowState = frame.state;
		if (!frame.faint && frame.index === current.rows - 1) return current.line;
		return buildThinkingRowView(markdown, context.availableWidth, visibleWidth, useAnsi, {
			index: frame.index,
			faint: frame.faint,
		}).line;
	});
}
