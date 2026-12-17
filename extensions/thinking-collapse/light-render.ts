/**
 * light-render.ts — 灯光扫过的**渲染层接线**：把 `light.ts` 的纯逻辑接到 pi-tui 的 `Markdown` 上。
 *
 * ## 为什么必须打 `Markdown.prototype.render` 补丁
 *
 * pi 的扩展 API 里跟 Markdown 有关的只有 `registerMarkdownTransformer`，它是**字符串级**的 ——
 * 改完仍交给内置渲染器再解析一次。而实测（2026-12-08，真 pi-tui `Markdown` + 真 marked）：
 * **往 markdown 源里逐段插颜色转义会打断 marked 的 inline 配对** ——
 * `**粗体**` 只剩 `粗体**`、`_下划线_` / `~~删除~~` 原样漏出、`<http://…>` 不再变成自动链接。
 * 转义序列在 marked 眼里只是普通字符，正好落在 `**` / `_` / `~~` 的中间。
 *
 * 所以颜色只能在**渲染之后**加：出口行尾巴挂一个零宽 APC 标记（`light.ts` 的 `encodeLightMark`），
 * 本补丁在 `render()` 的输出行上找它、剥掉它、按它给的扫描宽度算光斑位置并逐段上色。
 *
 * ## 补丁为什么打得中（跨模块实例，本机实测过）
 *
 * `pi` 命令跑的是 `dist/bundle/cli.js`，pi-tui 被**内联**进 chunk，不是 node_modules 里那份；
 * 真正让补丁生效的是 pi 扩展加载器的 virtualModules 分支 —— 扩展 `import` 的
 * `@earendil-works/pi-tui` 被指向加载器那份 bundle 自己的命名空间，也就是 pi 渲染时用的同一个类。
 * 与 `fenceless-code-block` 同一个前提。
 *
 * ## 动画怎么推帧
 *
 * 补丁**不认识时间**，只认调用方给的「已过毫秒」：`lightSweepClock` 由扩展注册定时器往里写，
 * 或者直接读 `Date.now() - startedAt`。每一帧都要 `invalidate()` 让 `Markdown` 丢掉渲染缓存
 * （`Markdown.render()` 按 `text` + `width` 缓存，不 invalidate 就永远返回旧行）。
 *
 * 定时器由扩展自己排（`thinking-collapse.ts`）：自排程的一次性 `setTimeout`，`unref()`，
 * 流式期间才跑 —— 与 `working-indicator` 排扫光帧、spinner 动画同一套做法。
 *
 * ## 降级
 *
 * 拿不到主题的活色值（`text` 槽是空串 / 终端没报颜色 / pi-tui 缺那几个颜色函数）就**只剥标记、
 * 不上色**：行照旧显示，只是没有那道光。任何一步拿不到都不猜、不抛。
 */

import {
	DEFAULT_LIGHT_TIMING,
	decodeLightMark,
	lightSchedule,
	lightSegments,
	normalizeLightTiming,
	paintLight,
	restyleSegment,
	type LightPaint,
	type LightTiming,
} from "./light.ts";
import type { WidthFn } from "./window.ts";

/** 补丁标记：`Symbol.for` 走全局注册表，`/reload`（模块重新求值）后仍认得出这个原型包过了。 */
const PATCH_KEY = Symbol.for("pi-thinking-light.patched");

/** 颜色运算接口（真实现来自 pi-tui）。单独列出来是因为这些导出是较新的 pi-tui 才有的。 */
interface ColorOps {
	parseColor(value: string | number): unknown;
	mixColors(first: unknown, second: unknown, amount: number): unknown;
	foregroundAnsi(color: unknown, mode: string): string;
	rgbColor(r: number, g: number, b: number): unknown;
}

/** 只用到主题的一小撮能力 —— 单测里可以喂一个只有 `colors` / `getColorMode` / `fg` 的假对象。 */
export interface LightTheme {
	colors: Record<string, unknown>;
	getColorMode(): string;
	fg(color: string, text: string): string;
}

export interface InstallLightSweepOptions {
	/** pi-tui 的 `Markdown` 类（扩展侧 import 到的就是 pi 渲染用的那个类）。 */
	Markdown: { prototype: Record<string | symbol, unknown> };
	/** 可见宽度函数（pi-tui 的 `visibleWidth`）。 */
	measure: WidthFn;
	/** 颜色运算；缺任何一个函数就只剥标记不上色。 */
	colorOps?: ColorOps | null;
	/** 时间轴 / 形状参数；缺省见 `DEFAULT_LIGHT_TIMING`（两秒一趟、160 列/秒、24 列宽）。 */
	timing?: Partial<LightTiming>;
	/** 时钟：返回「这一帧距灯光时间基准过了多少毫秒」。默认 `lightElapsedMs`（与推帧定时器同一份基准）。 */
	clock?: () => number;
	/**
	 * 取主题的函数。**必须由调用方提供** —— `Markdown` 实例的 `this.theme` 是
	 * markdownTheme（heading / link / code 那套函数），**不是** pi 的 `Theme`，上面没有
	 * `colors`（实测）。pi-tui 也不导出全局主题单例。所以扩展把 `ctx.ui.theme` 注入进来。
	 *
	 * 返回 `undefined` = 这一帧拿不到主题 ⇒ 只剥标记、不上色。
	 */
	resolveTheme?: () => LightTheme | undefined;
	/**
	 * **每条带标记的行渲染时**的回调：`/thinkflow off` 的摘要内容替换挂在这里。
	 *
	 * 为什么还需要这一层：pi-tui 的 `Markdown` 对同文本相同宽度走渲染缓存，灯光推帧时
	 * 不会重新跑 transformer；旧帧的内容只能在这一层替换（摘要切换节拍由状态自己的随机
	 * 冷却决定，与灯光趟号解耦 —— 见 `summary.ts`）。
	 *
	 * 回调在**剥掉标记之后、上色之前**执行：返回非空字符串就用它替换本帧的这一行
	 * （替换后的行照样被灯光照亮，光斑位置与文本无关 ⇒ 换内容那一帧灯不跳）；
	 * 返回 `null` / `undefined` 表示本帧保持原样。
	 */
	onLightPass?: (info: {
		line: string;
		sweepCols: number;
		elapsedMs: number;
		pass: number;
		/** 这一行的段键（`encodeLightMark` 里那个）；空串表示出口侧没带。 */
		key: string;
	}) => string | null;
}

/** 动画开关（`PI_THINK_LIGHT=off` 只剥标记、不上色）。 */
const ENABLED = (process.env.PI_THINK_LIGHT ?? "").trim().toLowerCase() !== "off";

/** 可调参数：`PI_THINK_LIGHT_PERIOD_MS`（间隔毫秒）/ `PI_THINK_LIGHT_SPEED`（列/秒）/ `PI_THINK_LIGHT_BAND`（带宽列数）。 */
function envNumber(name: string, fallback: number): number {
	const raw = (process.env[name] ?? "").trim();
	if (raw === "") return fallback;
	const value = Number(raw);
	return Number.isFinite(value) ? value : fallback;
}

/**
 * 实际生效的时间轴参数（env 覆盖后的默认值）。
 *
 * 导出的原因：**推帧定时器与上色必须用同一份参数与同一个时钟** —— 扩展按「下一列 / 下一趟」
 * 排定时器（`lightSchedule`），排出来的时刻得跟渲染层算出的位置对得上，否则灯会一顿一顿地走。
 */
export const LIGHT_SWEEP_TIMING: LightTiming = normalizeLightTiming({
	periodMs: envNumber("PI_THINK_LIGHT_PERIOD_MS", DEFAULT_LIGHT_TIMING.periodMs),
	columnsPerSecond: envNumber("PI_THINK_LIGHT_SPEED", DEFAULT_LIGHT_TIMING.columnsPerSecond),
	bandColumns: envNumber("PI_THINK_LIGHT_BAND", DEFAULT_LIGHT_TIMING.bandColumns),
});

/** 灯光的时间基准（模块求值时刻为 0）。补丁与推帧定时器共用它。 */
const LIGHT_EPOCH = Date.now();

/** 这一帧距灯光时间基准过了多少毫秒。 */
export function lightElapsedMs(): number {
	return Date.now() - LIGHT_EPOCH;
}

/**
 * 暗色底：把行色混向**黑**（用户要的「原本是比较暗的字体」）。
 *
 * 这是常态色，也是光斑带的**下限** —— 带子边缘那几个字符的亮度从它开始连续向峰值提升，
 * 带子外面与带子边缘逐列连着，所以边界上看不到台阶。
 */
const DIM_AMOUNT = 0.55;
/** 峰值：行色混向**白**（光斑中心那一列）。带子里的每一列都是「暗色 → 峰值」之间的插值。 */
const LIT_AMOUNT = 0.85;

/**
 * 组一份上色器：常段 = 行色混向黑（最暗档），亮段 = 在**暗色与峰值之间**逐档插值。
 *
 * 关键在「从暗色插到峰值」而不「每次都从行色混向白」（用户 2026-12-08 定）：后者在带子边缘
 * （`strength → 0`）算出的是**行色本色**，比带子外的暗色亮一大截 —— 于是带子边界上是一道硬边，
 * 看着像「一个方块选中了几个字」。插值则让亮度随位置连续变化：带子最外一列就是暗色，向内
 * 逐列变亮到峰值，渐亮区自然就出来了。
 *
 * 拿不到具体色值、或颜色运算不接受这个值时返回 `null`，调用方只剥标记、不上色（装饰性动画，
 * 任何一步拿不到都不猜）。**颜色运算一律包在 try/catch 里** —— 实测 pi-tui 的 `rgbToOklab`
 * 收到不认的值会抛 `Cannot destructure property 'r' of 'undefined'`，那个异常绝不能穿过
 * `Markdown.render()` 把整帧带崩。
 *
 * `colorToken` 选主题色槽；`dimAmount = 0` 表示常态保留该色槽原色，只让光斑向上提亮。
 */
export function createLightPaint(
	theme: LightTheme,
	ops: ColorOps | null,
	colorToken = "text",
	dimAmount = DIM_AMOUNT,
): LightPaint | null {
	if (ops === null) return null;
	let base: unknown;
	let mode: string;
	try {
		base = theme.colors[colorToken];
		mode = theme.getColorMode();
	} catch {
		return null;
	}
	// 空串 = 「用终端默认前景」，没有具体色值可混（拿不到真色值就不猜）
	if (base === undefined || base === null || base === "") return null;

	// 主题色的两种形状都得收（实测）：
	//   - **真 pi 主题**给的是已 parse 的**颜色对象** `{kind:"rgb",r,g,b}` —— 直接用；
	//   - 单测 / 旧版主题给的是 **hex 字符串** `"#e5e5e7"` —— 必须先 `parseColor`，
	//     否则 pi-tui 的 `mixColors` 会抛 `Cannot destructure property 'r' of 'undefined'`。
	//
	// ⚠️ 曾经按 `typeof base !== "string"` 就 return null，结果真机上永远不上色
	// （测试全绿却看不到灯）—— 颜色对象那一支必须走通。
	let parsed: unknown = base;
	if (typeof base === "string") {
		try {
			parsed = ops.parseColor(base);
		} catch {
			return null;
		}
		if (parsed === undefined || parsed === null) return null;
	}

	const black = ops.rgbColor(0, 0, 0);
	const white = ops.rgbColor(255, 255, 255);
	/** 把一次颜色运算整段包起来：任何一步抛都退成 `null`（不上色）。 */
	const mix = (first: unknown, second: unknown, amount: number): unknown => {
		try {
			return ops.mixColors(first, second, amount);
		} catch {
			return null;
		}
	};
	const ansi = (color: unknown): string | null => {
		if (color === null || color === undefined) return null;
		try {
			return ops.foregroundAnsi(color, mode);
		} catch {
			return null;
		}
	};
	// 两端的颜色：暗色（带外 / 带边缘）与峰值（带中心）。带内每一档在两者之间插值。
	const normalizedDimAmount = Number.isFinite(dimAmount)
		? Math.min(1, Math.max(0, dimAmount))
		: DIM_AMOUNT;
	const dimColor = mix(parsed, black, normalizedDimAmount);
	const peakColor = mix(parsed, white, LIT_AMOUNT);
	const dimAnsi = ansi(dimColor);
	if (dimAnsi === null) return null;
	// 每个量化档的转义只算一次：一帧最多十几段，但每秒有几十帧。
	const litCache = new Map<number, string | null>();
	return {
		dimOpen: () => dimAnsi,
		dimClose: "\u001b[39m",
		litOpen: (strength) => {
			if (!litCache.has(strength)) litCache.set(strength, ansi(mix(dimColor, peakColor, strength)));
			// 某一档算不出来就退回暗色：宁可灯不亮，也不能让异常漏出去。
			return litCache.get(strength) ?? dimAnsi;
		},
		litClose: "\u001b[39m",
	};
}

/**
 * 给一行（`Markdown.render()` 的输出）剥标记 + 上色。
 *
 * 剥离与上色分两步，**剥标记这一步永不失败**（否则屏幕上会漏出 `\u001b_pi:thinklight=…`）。
 * 上色只在拿得到上色器时做。
 */
export function paintRenderedLine(
	line: string,
	options: {
		measure: WidthFn;
		timing: Partial<LightTiming>;
		elapsedMs: number;
		paint: LightPaint | null;
		onLightPass?: (info: {
			line: string;
			sweepCols: number;
			elapsedMs: number;
			pass: number;
			key: string;
		}) => string | null;
		/** 原行左侧内边距列数（pi-tui Markdown 的 `paddingX`）；替换整行时补回，行首位置不变。 */
		leftPad?: number;
		/** 原行可见总宽（终端宽度）；替换整行后补足行尾，保持与其它行等宽。 */
		lineWidth?: number;
	},
): string {
	const decoded = decodeLightMark(line);
	if (decoded === null) return line;
	const { line: clean, sweepCols, key } = decoded;

	// 摘要内容替换（`/thinkflow off`）：在**剥标记之后、上色之前**换内容。
	// 这样新文本同样会被下面的 `lightSegments` 照亮，而光斑位置只由 `elapsedMs` 决定 ⇒ 不跳。
	let body = clean;
	if (options.onLightPass !== undefined) {
		const timing = normalizeLightTiming(options.timing);
		const pass = Math.floor(Math.max(0, options.elapsedMs) / timing.periodMs);
		try {
			const replaced = options.onLightPass({ line: clean, sweepCols, elapsedMs: options.elapsedMs, pass, key });
			if (typeof replaced === "string" && replaced !== "") {
				// 替换字符串是扩展出口（`Think: …`），不带 pi-tui 给整行加的 paddingX 内边距。
				// 不补回去行就左移顶格（2026-12-15 实测），所以按原行左侧内边距与总宽恢复版式。
				const left = " ".repeat(Math.max(0, Math.floor(options.leftPad ?? 0)));
				let fitted = left + replaced;
				if (options.lineWidth !== undefined && Number.isFinite(options.lineWidth)) {
					const room = options.lineWidth - options.measure(fitted);
					if (room > 0) fitted += " ".repeat(room);
				}
				body = fitted;
			}
		} catch {
			// 回调抛异常绝不能穿过 `Markdown.render()` 把整帧带崩：这一帧就当没换内容。
			body = clean;
		}
	}

	if (options.paint === null) return body;
	const { center } = lightSchedule(options.elapsedMs, sweepCols, options.timing);
	const segments = lightSegments(body, center, options.timing, options.measure);
	return paintLight(body, segments, options.paint);
}

/** `Markdown` 实例上我们要用到的那一丁点形状（类的"私有"字段在运行时就是普通属性）。 */
interface MarkdownLike {
	theme?: unknown;
	/** pi-tui Markdown 的左右内边距（默认 1）。 */
	paddingX?: number;
}
type RenderFn = (this: MarkdownLike, width: number) => readonly string[];

/**
 * 装上「渲染后上色」补丁。返回**本次是否真的装了**：`/reload` 之后是 `false`（补丁已在），
 * 原型的形状不认识（没有 `render`）时也是 `false` 且什么都不做 —— 不猜、不抛。
 */
export function installLightSweep(options: InstallLightSweepOptions): boolean {
	const prototype = options.Markdown.prototype;
	if (prototype[PATCH_KEY]) return false;

	const original = prototype.render;
	if (typeof original !== "function") return false;
	prototype[PATCH_KEY] = true;

	const timing = normalizeLightTiming({
		...LIGHT_SWEEP_TIMING,
		...options.timing,
	});
	const clock = options.clock ?? lightElapsedMs;

	const patched: RenderFn = function (this: MarkdownLike, width) {
		const lines = original.call(this, width);
		if (!lines.some((line) => line.includes("\u001b_pi:thinklight="))) return lines;
		const rawPad = this.paddingX;
		const leftPad = typeof rawPad === "number" && Number.isFinite(rawPad) ? Math.max(0, Math.floor(rawPad)) : 0;
		// 关灯：不上色，但**仍然**走 `onLightPass` —— 用户 2026-12-08 定「摘要照常刷新，
		// 关灯只是为了关动画」。上色传 `paint: null`（`paintRenderedLine` 会跳过光斑计算）。
		if (!ENABLED) {
			return lines.map((line) =>
				paintRenderedLine(line, {
					measure: options.measure,
					timing,
					elapsedMs: clock(),
					paint: null,
					onLightPass: options.onLightPass,
					leftPad,
					lineWidth: width,
				}),
			);
		}

		// 主题由调用方注入（`this.theme` 是 markdownTheme，没有 `colors` —— 实测）
		let theme: LightTheme | undefined;
		try {
			theme = options.resolveTheme?.();
		} catch {
			theme = undefined;
		}
		const paint = theme === undefined ? null : createLightPaint(theme, options.colorOps ?? null);
		const elapsedMs = clock();
		return lines.map((line) =>
			paintRenderedLine(line, {
				measure: options.measure,
				timing,
				elapsedMs,
				paint,
				onLightPass: options.onLightPass,
				leftPad,
				lineWidth: width,
			}),
		);
	};
	prototype.render = patched;
	return true;
}
