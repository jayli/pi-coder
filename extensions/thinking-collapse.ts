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
 *   - 行尾**不顶格**：可见宽度比终端少 3 列（`window.ts` 的 `RIGHT_INSET`，用户 2026-10-27 定为 3 列、
 *     2026-12-08 短暂改成 5 列后当天改回 3 列：顶格不好看，要离右边框约 3 个英文字符）。窄到扣完这 3 列就装不下「标签 + `…` + 1 列正文」时不扣。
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
 *   - `off`（**出厂默认**）—— **摘要 spinner**（用户 2026-12-08 定，2026-12-15 改切换节拍）：
 *     这一行**不再承载流式文本**，屏幕上是一句滞定的摘要。摘要从流式到达的原文里**抽**
 *     （完全离线，不调模型，见 `./thinking-collapse/summary.ts`）：跳过 `Let me` / `So` /
 *     `Now` 这类过程话，只保留带断言形态的完整句，取最后一个。切换**不跟灯光绑定**，
 *     而是每次换句后抽一个随机冷却：`[0.4s, 1.1s]` 分段加权，`[0.4s, 0.7s]` 占 3/4、
 *     `(0.7s, 1.1s]` 占 1/4（中位数 0.6s，用户 2026-12-15 定）；
 *     冷却期里的新候选只留最新一句，到点才换。首帧抽不到就退回到**原文首行**
 *     （用户要求：Think 不能空）。
 *   - `on` —— 一条连续横向滚动的行：文字像水流一样从右往左涌进来，行尾永远
 *     是最新 token（`window.ts` 的 `buildThinkingWindow`）。**这个模式没有任何变化。**
 *
 * 两种模式都**恰好一行**，都扣同样的右侧留白（`RIGHT_INSET` = 3 列）。
 *
 * 切换点的实现散布在两层，别只看一处：transformer 负责「这一帧长什么样」，而内容替换
 * 在渲染层补丁（`light-render.ts` 的 `onLightPass` → 本文件的 `summaryFrameLine`）——
 * pi-tui 的 `Markdown` 对同文本相同宽度走渲染缓存，灯光推帧时不会再跑 transformer；
 * 两层共用同一份按稳定段键存的状态（`advanceSummary` 纯函数）。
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
import * as piTui from "@earendil-works/pi-tui";
import { Markdown, visibleWidth } from "@earendil-works/pi-tui";

import { installLightSweep, LIGHT_SWEEP_TIMING, lightElapsedMs, type LightTheme } from "./thinking-collapse/light-render.ts";
import {
	advanceSummary,
	formatSummaryLine,
	type Summary,
	type SummaryAdvance,
} from "./thinking-collapse/summary.ts";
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
import { encodeLightMark, lightSchedule } from "./thinking-collapse/light.ts";
import {
	buildThinkingWindow,
	countMarkdownHooks,
	escapeMarkdownHooks,
	ITALIC_OFF,
	ITALIC_ON,
	joinAllLines,
	normalizeTabs,
	rowBudget,
	stripUnpairedBackticks,
	truncateTail,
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

/** 灯光扫过开关（`PI_THINK_LIGHT=off` 只剥标记、不上色、不推帧）。 */
const LIGHT_ENABLED = (process.env.PI_THINK_LIGHT ?? "").trim().toLowerCase() !== "off";

/**
 * 推帧间隔（毫秒）的下限。`PI_THINK_LIGHT_TICK_MS` 可调，但不会小于 pi 自己的渲染节流
 * （`MIN_RENDER_INTERVAL_MS` = 16ms）—— 再密会被 pi 剔掉，白耗一次 `requestRender`。
 *
 * 实际上推帧不是固定间隔：每次用 `lightSchedule` 算出「下一列 / 下一趟」还要多久，按那个数
 * 排一次性定时器（`label-shadow.ts` 同一套做法）。160 列/秒 ⇒ 一列 6.25ms，比 pi 的节流还密，
 * 所以封底到 16ms（= 每帧 2.6 列，看不出跳格）。
 */
const LIGHT_TICK_MS = (() => {
	const raw = Number((process.env.PI_THINK_LIGHT_TICK_MS ?? "").trim());
	return Number.isFinite(raw) && raw >= 5 ? raw : 16;
})();

/** 探针 widget 的 key：只为从工厂里把 tui 句柄骗到手（注册完立刻注销）。 */
const LIGHT_PROBE_KEY = "thinking-collapse-light-probe";

/**
 * 当前会话的主题。**必须由扩展注入** —— `Markdown` 实例的 `this.theme` 是 markdownTheme
 * （heading / link / code 那套函数），上面**没有 `colors`**（实测），pi-tui 也不导出全局主题
 * 单例。拿不到就保持 `undefined` ⇒ 补丁只剥标记、不上色（不猜颜色）。
 */
let lightTheme: LightTheme | undefined;

/** 从 pi-tui 的命名空间对象里组一份颜色运算；缺任何一个函数就关掉上色（只剥标记）。 */
function lightColorOpsFrom(tui: unknown): {
	parseColor(value: string | number): unknown;
	mixColors(first: unknown, second: unknown, amount: number): unknown;
	foregroundAnsi(color: unknown, mode: string): string;
	rgbColor(r: number, g: number, b: number): unknown;
} | null {
	const candidate = tui as Record<string, unknown> | null | undefined;
	const { parseColor, mixColors, foregroundAnsi, rgbColor } = candidate ?? {};
	if (
		typeof parseColor !== "function" ||
		typeof mixColors !== "function" ||
		typeof foregroundAnsi !== "function" ||
		typeof rgbColor !== "function"
	)
		return null;
	return { parseColor, mixColors, foregroundAnsi, rgbColor } as never;
}

export default function (pi: ExtensionAPI) {
	/**
	 * 灯光扫过的渲染层补丁：只有带标记的那一行会被剥标记 + 上色，其它 Markdown 输出逐字节不变。
	 *
	 * 装在扩展工厂里（模块求值期就装），与 `fenceless-code-block` 同一套做法 —— 补丁为什么
	 * 打得中（bundle 内联 vs 加载器 virtualModules）见 `light-render.ts` 的文件头。
	 */
	installLightSweep({
		Markdown,
		measure: visibleWidth,
		colorOps: lightColorOpsFrom(piTui),
		resolveTheme: () => lightTheme,
		// 摘要 spinner：每帧带标记的行都会经过这里；切换节拍由状态自己的随机冷却决定
		// （与灯光趟号解耦，见 summary.ts）。这一层必须同步且极便宜 —— 冷却期内
		// `advanceSummary` 是纯函数、原样返回同一个对象。
		onLightPass: ({ sweepCols, elapsedMs, key }) => summaryFrameLine(sweepCols, elapsedMs, key),
	});

	// 测试专用：把**扩展实际 patch 的那个 `Markdown` 类**挂到 globalThis 上。
	//
	// 为什么需要：扩展 `import "@earendil-works/pi-tui"` 拿到的是**加载器 alias 指向的那份**
	// （bundle 形态下是 bundle 自己的命名空间），而测试从磁盘 `import` 的 `pi-tui/dist/index.js`
	// 是**另一个模块实例** —— `Markdown.prototype` 不是同一个对象，补丁只打在扩展那一份上。
	// pi 的库入口又不导出 `Markdown` / `visibleWidth`，测试没有别的途径拿到同一份。
	//
	// 只在 `PI_TEST_EXPOSE_TUI=1` 时挂（e2e 在加载扩展前设好），生产路径一个字节都不多。
	if (process.env.PI_TEST_EXPOSE_TUI === "1") {
		(globalThis as Record<string, unknown>)[Symbol.for("pi-thinking-light.tui")] = { Markdown, visibleWidth };
	}

	/** 推帧用的 tui 句柄（`session_start` 用探针 widget 拿到）。 */
	let lightTui: { requestRender?: () => void } | undefined;
	let lightTimer: ReturnType<typeof setTimeout> | undefined;
	/** 已经排上的那一帧到点的时刻（`lightTimer === undefined` 时不看）。 */
	let lightDueAt = 0;
	/** 弹窗期间（`ui_prompt_start` → `ui_prompt_end`）暂停推帧，否则会把用户上翻的滚动位置拉回底部。 */
	let lightPaused = false;
	/**
	 * 屏幕上现在是不是有一条 live Think 行（正在流式思考的那条，不是摘要行、不是历史行）。
	 *
	 * **只有 live 行**挂灯光标记：transformer 用 `context.isStreaming && thinkingStreaming` 判定，
	 * 非 live 行（历史 / 恢复会话 / 定型后的摘要）一律不挂标记、不推帧。
	 * 曾经「只要有 Think 文字就有动画，不依赖流式」——定型的 Think 行也挂标记，于是流式期间
	 * 一次 resize（宽度变 ⇒ 所有 Markdown 缓存失效、历史重渲染）把所有历史 thinking 行都挂上
	 * 灯标，灯光每帧改它们 ⇒ regular 模式下 `firstChanged < viewportTop` ⇒ `fullRender(true)`
	 * 清屏重画整份 transcript（2026-12-16 实测每 ~0.7s 一次）。
	 */
	let lightRowOnScreen = false;
	/**
	 * 当前这一行按多宽扫（= 出口行预算，见 `encodeLightMark`）。
	 *
	 * 推帧定时器要用它算「这一趟还剩多久」，所以 transformer 每次出口都记一份。
	 */
	let lightSweepCols = 0;

	/**
	 * 每条 Think 行自己的原文，按段键索引。
	 *
	 * 为什么不直接把原文塞进标记：标记是 APC 控制序列，内容会随每次渲染长到几十 KB，
	 * 还要跟 `visibleWidth` / 终端处理打交道，风险远大于收益。
	 *
	 * 为什么不靠单一的模块级变量：**补丁可能同时渲染多条带标记的行**（历史消息 + live 行），
	 * 而 transformer 每次只写一份全局值 —— 一渲染历史消息，屏幕上那条 live 行的摘要就会被
	 * 另一段文本的摘要顶掉（实测 e2e 里就是这个串）。所以出口处把「段键 → 原文」登记进表，
	 * 补丁按标记里的键回来查。
	 */
	const summaryTextByKey = new Map<string, string>();

	/**
	 * 渲染补丁每帧要的那一行（`/thinkflow off` 的摘要 spinner）。
	 *
	 * 返回 `null` = 本帧不换内容（滚动模式、没在行行模式、或这个键没登记过原文）。
	 *
	 * 两个参数都不能用全局值：
	 *   - `sweepCols` —— 补丁可能同时拿到多条带标记的行，每条行自己的标记才是它的预算；
	 *   - `key` —— 同上，同一帧里不同行属于不同段。
	 */
	function summaryFrameLine(sweepCols: number, elapsedMs: number, key: string): string | null {
		if (thinkflowScroll) return null;
		const text = summaryTextByKey.get(key);
		if (text === undefined) return null;
		const prev = summaryStates.get(key);
		const next = advanceSummary(prev, text, elapsedMs);
		if (next !== prev) summaryStates.set(key, next);
		// 首帧抽不到摘要 ⇒ 退回首行原文（用户要求三：Think 不能空）
		const fallback = text === "" ? "" : firstRowFallback(text, sweepCols);
		const line = writeSummaryLine(next.summary, fallback, sweepCols);
		// 替整行时保留 pi 给 thinking 块的默认文字色（`thinkingText`）：正常路径由 pi 的
		// `defaultTextStyle.color` 加上，但整行替换绕过了那一层（关灯 / 无上色器时最明显）。
		return applyThinkingTextColor(line);
	}

	/** 把 pi 给 thinking 块的默认文字色套到一行上；主题拿不到或应用失败时原样返回。 */
	function applyThinkingTextColor(line: string): string {
		if (!ansiCapable() || lightTheme === undefined) return line;
		try {
			return lightTheme.fg("thinkingText", line);
		} catch {
			return line;
		}
	}

	/**
	 * 首帧占位：thinking 的第一行原文（切到行宽）。
	 *
	 * 为什么不用 `buildThinkingRowView({ index: 0 })`：那个函数要的是 `availableWidth`（补丁只能给
	 * `sweepCols`，它已经是扣过 `RIGHT_INSET` 的整行预算），再进去会重复扣一次留白。这里只需要
	 * 一条不折行的字符串，并且**不挂标签**（`writeSummaryLine` 会补）—— 所以直接用 `joinAllLines`
	 * 的产物截一下。
	 *
	 * 截到 `contentWidth`（已扣标签）后再交给 `writeSummaryLine`，所以最后只会再裁一次、不累加。
	 */
	function firstRowFallback(text: string, sweepCols: number): string {
		const budget = rowBudget(sweepCols, visibleWidth);
		const first = joinAllLines(normalizeTabs(text).split(/\r\n|[\n\r]/)).trim();
		if (first === "") return "";
		return truncateTail(first, budget.contentWidth, visibleWidth);
	}

	/** 登记一条原文（带容量上限，`Map` 保持插入顺序）；被挤掉的键连同摘要状态一起清。 */
	function rememberSummaryText(key: string, text: string): void {
		summaryTextByKey.delete(key);
		summaryTextByKey.set(key, text);
		while (summaryTextByKey.size > SUMMARY_STATE_LIMIT) {
			const oldest = summaryTextByKey.keys().next();
			if (oldest.done) break;
			summaryTextByKey.delete(oldest.value);
			summaryStates.delete(oldest.value);
		}
	}

	/** 停掉灯光推帧。 */
	function stopLight(): void {
		if (lightTimer !== undefined) {
			clearTimeout(lightTimer);
			lightTimer = undefined;
		}
	}

	/**
	 * 排灯光的下一帧。
	 *
	 * 条件：开关开着 + 行行模式 + 屏幕上是 Think 行 + 没在弹窗里 + 拿得到 tui。
	 * 推帧只调 `tui.requestRender()`，上色由渲染层补丁按同一个时钟现算位置。
	 *
	 * 延时不是固定值：`lightSchedule` 算「走到下一列」或「下一趟开始」还要多久（两秒间隔里的
	 * 静止段就排一个长定时器，不空转），封底到 `LIGHT_TICK_MS`（pi 自己的渲染节流）。
	 */
	function armLight(): void {
		if (!LIGHT_ENABLED) {
			stopLight();
			return;
		}
		if (thinkflowScroll || !lightRowOnScreen || lightPaused || lightTui?.requestRender === undefined) {
			stopLight();
			return;
		}
		const { nextChangeMs } = lightSchedule(lightElapsedMs(), lightSweepCols, LIGHT_SWEEP_TIMING);
		const delay = Math.max(LIGHT_TICK_MS, nextChangeMs);
		const dueAt = Date.now() + delay;
		// 流式期间 transformer 每帧都会被调：已经排上的那一帧不比这次晚就不动它，
		// 否则定时器会被不停推倒重建、一帧都发不出来。
		if (lightTimer !== undefined && lightDueAt <= dueAt) return;
		stopLight();
		lightDueAt = dueAt;
		lightTimer = setTimeout(() => {
			lightTimer = undefined;
			try {
				lightTui?.requestRender?.();
			} catch {
				// 拿不到 tui（会话已换 / 非 TUI）：这一帧就算了，不能把异常漏给宿主。
				return;
			}
			armLight();
		}, delay);
		// unref：动画不许把进程吊住。
		lightTimer.unref?.();
	}

	/**
	 * `/thinkflow` 的状态：`false`（默认）= 行行切换；`true` = 水流滚动。
	 *
	 * `PI_THINKFLOW=on|off` 只改**初始值**（写盘值优先，命令永远能自己改回来）。
	 */
	let thinkflowFile = thinkflowConfigPath();
	let thinkflowScroll = initialThinkflowScroll(thinkflowFile);

	/**
	 * 滚动模式（`/thinkflow on`）的水流相位。行行模式现在是摘要 spinner，不再切行，
	 * 所以这个相位只属于 `buildThinkingWindow` 那条路（保留以备切回）。
	 */
	let flowState: { rows: number; width: number; phase: "settle" } | undefined;

	/**
	 * `/thinkflow off` 的摘要切换状态（每个段键一份）。
	 *
	 * 流式期间用**稳定段键**（`liveSummaryKey`，`thinking_start` 时分配）—— 以前用内容哈希
	 * （`thoughtRunKey`），每个 token 都变 ⇒ 冷却状态每次从零开始、每帧都能切摘要（晃动眼的根因）。
	 * 定型后的历史 / 恢复行用内容哈希（文本固定）。恢复会话时多条历史消息会先后渲染，
	 * 所以不能共用一个全局槽。
	 *
	 * 容量与 `SUMMARY_STATE_LIMIT` 一致，靠 `rememberSummaryText` 挤掉最老键时同步裁剪。
	 */
	const summaryStates = new Map<string, SummaryAdvance>();
	/** 摘要状态表的容量上限（超出丢最老的，`Map` 保持插入顺序）。 */
	const SUMMARY_STATE_LIMIT = 200;
	/**
	 * 摘要行的出口：`Think: ` + 正文，**恰好一行**（用户要求二：永不折行）。
	 *
	 * 与 `buildThinkingRowView` 共用同一套出口链（`rowBudget` → 删落单反引号 → 转义 markdown 钩子
	 * → 尾部兜底截断），宽度口径用 `hookAwareWidth` 的含义等价地手算：先按可见宽度裁，再转义，
	 * 转义后超预算就再裁一次。摘要是一句话，重点在前半段 ⇒ 从**尾部**截断（与滚动行相反）。
	 */
	function writeSummaryLine(summary: Summary | null, fallback: string, availableWidth: number): string {
		const budget = rowBudget(availableWidth, visibleWidth);
		const body = formatSummaryLine(summary, fallback);
		if (body === "") return budget.label;

		const limit = budget.contentWidth;
		// 先按可见宽度裁（转义会插反斜杠、让原文变长，所以预算里先扣掉要插入的数量）
		let content = stripUnpairedBackticks(body);
		content = truncateTail(content, Math.max(1, limit - countMarkdownHooks(content)), visibleWidth);
		content = stripUnpairedBackticks(escapeMarkdownHooks(content));
		// 转义可能让原文宽度重新超预算：用带转义开销的口径再收一次
		if (visibleWidth(content) + countMarkdownHooks(content) > limit) {
			content = truncateTail(content, Math.max(1, limit - countMarkdownHooks(content)), visibleWidth);
			content = stripUnpairedBackticks(escapeMarkdownHooks(content));
		}

		const label = budget.label;
		if (label === "") return content;
		// 整行斜体（含 `Think: ` 标签）：pi 给 thinking 块的默认样式本就是斜体，经 Markdown 渲染用
		// chalk 包上 `\x1b[3m…\x1b[23m` —— 而 chalk 会把行内的 `\x1b[23m` 换回 `\x1b[3m`，所以改动前
		// 屏幕上的标签实际一直是斜体。灯光整行替换路径绕过了那层默认样式，这里显式夹上开关保持一致。
		return ansiCapable() ? ITALIC_ON + label + content + ITALIC_OFF : label + content;
	}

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
	 * 流式 thinking 的**稳定段键**（`thinking_start` / 首个 delta 时分配，整个段不变）。
	 *
	 * 为什么不能按内容哈希：markdown 每个 token 都在变，内容哈希也跟着变 ⇒ 摘要状态每次拿到
	 * 新的空状态，冷却期形同虚设、每帧都可能换摘要。段键稳定后状态才能跨帧保持。
	 */
	let liveSummaryKey: string | undefined;
	let summaryRunSeq = 0;

	/**
	 * 分配一个新的流式段键。**只用十六进制字符**（`f` 前缀 + 序号）：灯光标记的内容约定
	 * 就是「ASCII 十六进制与 `:`」（见 `light.ts` 的 `encodeLightMark`），老历史键以长度
	 * 数字开头，`f` 前缀保证永不与它们撞上。
	 */
	function nextLiveSummaryKey(): string {
		summaryRunSeq += 1;
		return `f${summaryRunSeq.toString(16)}`;
	}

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
		liveSummaryKey = undefined;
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
		stopLight();
		hydrateRunDurations(ctx);
		try {
			lightTheme = ctx.ui?.theme as LightTheme | undefined;
		} catch {
			// stale ctx / 非 TUI：拿不到主题就只剥标记、不上色
			lightTheme = undefined;
		}

		// 推帧需要一个 tui 句柄。扩展 API 里只有 `setWidget` 的工厂参数会把 tui 交给扩展
		// （与 `below-editor-after-statusline` 同一手法）：注册一个 render 返回空数组的探针，
		// 拿到 tui 后立刻注销 —— 整个过程在同一个同步块里，出不了帧、屏幕上看不到东西。
		if (!LIGHT_ENABLED || ctx.mode !== "tui" || !ctx.hasUI) return;
		try {
			ctx.ui.setWidget(
				LIGHT_PROBE_KEY,
				(tui) => {
					lightTui = tui as { requestRender?: () => void };
					return { render: (): string[] => [], invalidate() {} };
				},
				{ placement: "aboveEditor" },
			);
			ctx.ui.setWidget(LIGHT_PROBE_KEY, undefined);
		} catch {
			// 没有 UI / ctx 已失效：拿不到 tui 就是不推帧，行照旧显示（只是灯不动）。
			lightTui = undefined;
		}
	});

	// 弹窗期间停表：pi 的主屏渲染每次重绘都把视口钉在底部，任何周期性重绘都会把用户手动
	// 上翻的滚动位置立刻拉回去（`working-indicator` 踩过同一个坑）。
	pi.on("ui_prompt_start", async () => {
		lightPaused = true;
		stopLight();
	});
	pi.on("ui_prompt_end", async () => {
		lightPaused = false;
		armLight();
	});

	// thinking 块的起止（段计时与摘要都在同一条边界上）。
	//
	// 这里**不碰灯光**：推帧由 transformer 自己按 live 行判（`lightRowOnScreen`），事件只管段计时与摘要。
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
				// 稳定段键：`thinking_start` 必开新段；不发 start 的后端在首个 delta 补一个。
				if (streamEvent.type === "thinking_start" || liveSummaryKey === undefined) {
					liveSummaryKey = nextLiveSummaryKey();
				}
				thinkingStreaming = true;
				// 段计时：起点只认**第一次**看到这个 contentIndex 的时刻（`thinking_start` 优先，
				// 不发 start 的后端退到第一个 delta）。
				if (!runStartedAt.has(contentIndex)) runStartedAt.set(contentIndex, Date.now());
				if (streamEvent.type === "thinking_delta") appendRunText(contentIndex, streamEvent.delta);
				// 流式期间屏幕上一定有 Think 行（还没换摘要）⇒ 开灯。transformer 也会自己判
				// 一次（`lightRowOnScreen`），这里先开上是因为 **transformer 不一定每个 delta
				// 都被调**（pi 的重绘节奏与事件是两条路）。
				lightRowOnScreen = true;
				armLight();
				break;
			// thinking_end 是正常收尾；text_* / toolcall_* 是兼底 —— 个别后端不发 thinking_end
			// （pi 自带的 pi-messages provider 实测一个都没有），不能让摘要一直等下去，
			// 也不能让段的表一直开着。
			//
			// 这里**不停灯**：收表后这一行下一次渲染会换成 `Thought for …` 摘要，transformer 在
			// 那里停灯（查不到秒数时，非 live 行也不再挂标记/推帧）。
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
		description: "Thinking line animation: on = scrolling stream, off = summary spinner (on | off)",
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
				if (next) stopLight();
				else armLight();
				ctx.ui.notify(
					next
						? "Thinkflow: on (one rolling line, newest token at the tail)"
						: "Thinkflow: off (one summary line, switches on a random 1.0-2.0s cooldown)",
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

		// 「这一行是不是当前正在流式的那条思考行」**只认 `context.isStreaming`**（pi 逐组件给的：
		// 只有正在流式那条消息的组件是 true，历史 / 恢复会话 / 已成型的组件永远是 false），
		// 不能用全局 `thinkingStreaming`。否则流式期间窗口 resize（宽度变 ⇒ 所有 Markdown 缓存
		// 失效、整份历史重渲染）会把**历史** thinking 行全当成 live：共用同一个 `liveSummaryKey`、
		// 挂上灯光标记；灯光每 16ms 改它们 ⇒ regular 模式下 `firstChanged < viewportTop` ⇒
		// `fullRender(true)` 清屏重画整份 transcript（2026-12-16 实测每 ~0.7s 一次）。
		// 再并上 `thinkingStreaming`：thinking_end 到 message_end 之间 `isStreaming` 仍为 true，
		// 但那一行已经该换成 `Thought for …` 摘要（用户 2026-10-26 定的口径：不等整条消息）。
		const live = context.isStreaming && thinkingStreaming;

		// 收尾：非 live + 查得到实测秒数 ⇒ 只留一行摘要。这是**唯一**的收尾形态
		// （`/think-tail` 已删）。查不到秒数就不自造数字，退回下面。
		if (!live) {
			const elapsed = runDurationsByKey.get(thoughtRunKey(markdown));
			if (elapsed !== undefined) {
				// 摘要行不是 Think 文字 ⇒ 不挂标记、不扫。流式期间历史行重渲染也会走到这里，
				// 只有确实没有 live Think 行在流（`!thinkingStreaming`）时才停灯，免得把同一帧里
				// 排在后面的 live 行的灯提前停掉。
				if (!thinkingStreaming) {
					lightRowOnScreen = false;
					stopLight();
				}
				return buildThoughtSummary(markdown, elapsed, context.availableWidth, visibleWidth);
			}
		}

		const useAnsi = ansiCapable();
		// 滚动模式（默认）：与改造前逐字节相同。
		if (thinkflowScroll) {
			lightRowOnScreen = false;
			stopLight();
			return buildThinkingWindow(markdown, context.availableWidth, visibleWidth, useAnsi);
		}

		// 行行模式 = **摘要 spinner**（用户 2026-12-08 定；2026-12-15 改成随机冷却切换，
		// 与灯光趟号解耦）：
		//
		// 这一行**不再跟随 token 增长**。屏幕上是一句滞定的摘要，切换节奏由摘要状态自己的
		// 随机冷却决定（每次换句后抽 [0.4s, 1.1s]，下段 [0.4s, 0.7s] 占 3/4、上段 1/4，中位数 0.6s）—— 冷却期内的新候选只留最新一句。
		// 真正的内容替换也会在渲染补丁里发生（`onLightPass` → `summaryFrameLine`）—— 因为
		// pi-tui 的 `Markdown` 对同文本同宽度走缓存，灯光推帧时不再跑 transformer。
		//
		// 这里做三件事：用稳定段键登记本条原文（供 `summaryFrameLine` 用）、推进一次摘要状态、
		// 挂标记并开灯。出口内容是**首帧占位**：这一帧抽得到就显示摘要，抽不到就是首行原文
		// （用户要求三：Think 不能空）。
		//
		// 标记必须挂在**行尾**：挂行首会被 marked 当正文吃掉，还会拆开 `_x_` / `~~x~~` 配对（实测）。
		const budget = rowBudget(context.availableWidth, visibleWidth);

		// 段键：live 行必须是**稳定段键**（`liveSummaryKey`，不随 token 变）—— 用内容哈希的话
		// 每个 token 一个新键，冷却状态每次从空开始、每帧都能换摘要。非 live 行（历史 / 恢复 /
		// 定型但没有实测秒数）用内容哈希 `thoughtRunKey`（与 `thought.ts` 的秒数表同一口径），
		// **任何时候都不能与 live 行共用键**——那样历史行会被显示成 live 的同一句摘要。
		// 登记「段键 → 原文」：渲染补丁按标记里的键回来查这一段该显示什么。
		const key = live && liveSummaryKey !== undefined ? liveSummaryKey : thoughtRunKey(markdown);
		rememberSummaryText(key, markdown);

		const state = summaryStates.get(key);
		const advanced = advanceSummary(state, markdown, lightElapsedMs());
		if (advanced !== state) summaryStates.set(key, advanced);
		const fallback = markdown === "" ? "" : firstRowFallback(markdown, budget.width);
		// 整行斜体开关（`writeSummaryLine` 里按 `ansiCapable()` 处理，含 `Think: ` 标签）——
		// 与 pi 给 thinking 块的默认斜体样式一致。
		const line = writeSummaryLine(advanced.summary, fallback, budget.width);

		// 非 live 行（历史 / 恢复 / 定型但没有实测秒数）：静态 Think 行，**不挂灯光标记、不推帧**。
		// 挂了就会每帧变 ⇒ regular 模式下落在视口之上就是把整份 transcript 清屏重画一遍。
		if (!live) {
			if (!thinkingStreaming) {
				lightRowOnScreen = false;
				stopLight();
			}
			return line;
		}

		// 屏幕上就是 live Think 行 ⇒ 开灯（推帧由 `armLight` 负责，它看的是同一个「有没有 Think 行」）
		lightRowOnScreen = true;
		// 推帧定时器要拿扫描宽度算「这一趟还剩多久」—— 与标记里那个数是同一个（预算宽度）。
		lightSweepCols = budget.width;
		armLight();
		// 灯光标记（零宽 APC，渲染层剥掉）。两个约束：
		//
		//   1. **标记本身不占列**，任何时候都能挂 —— 之前试过「没余量就不挂」，结果正文总是填满
		//      或被截到预算宽度，几乎永远没余量，灯就从来不亮了。
		//   2. 只有**行尾是裸 URL / `](`** 时才需要前面垫一个空格（实测：紧跟在后面会被 marked
		//      吸进 URL token，渲染成超链接文本的一部分）。那个空格占 1 列，会把行顶超预算 ⇒
		//      垫不了就不挂那一帧（代价是那一帧退回静态行，换行照旧硬切）。
		if (!useAnsi) return line;
		// 摘要行永远不会以裸 URL 结尾（它是一句自然语言），但这条判断很便宜，留着当兼底。
		const needsSpacer = /(?:\]\(|https?:\/\/|ftp:\/\/|www\.)[^\s]*$/.test(line);
		if (!needsSpacer) return `${line}${encodeLightMark(budget.width, key)}`;
		const room = budget.width - visibleWidth(line);
		return room >= 1 ? `${line} ${encodeLightMark(budget.width, key)}` : line;
	});
}
