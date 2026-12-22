/**
 * assistant-message-bar — 纯逻辑：assistant 正文块行首加 `•`、正文左边距 1 格 → 2 格
 *
 * 用户 2026-12-12 定的形态（与 `user-message-bar` 的 `›` 成对：那个管用户消息，这个管正文）：
 *
 *     • 正文输出
 *       正文输出
 *
 *       正文输出正文输出
 *
 * 两件事：**只有第一条正文行**行首画 `•` 再空一格；**正文每一行**（续行、折行、代码、列表、
 * 引用、表格）整体右移一格 —— 原先是 1 格左内边距，现在是 2 格。
 *
 * ## 尺寸不变量（承重，别改成「补空格」）
 *
 * 多出来的那一格**从行尾补白里等量吃掉**，所以每行可见宽度、折行位置、右边距、
 * 整行补白与改之前一模一样。绝不能直接在前面插一格了事：`Markdown.render()` 已经把每行补到
 * 整宽，插一格就是超宽，而 pi-tui 主屏渲染器发现任何一行超过终端宽度就**直接抛错**
 * （`tui-main-screen.js` 先把整屏 dump 进 `pi-tui-crash.log`，再 throw
 * `Rendered line N exceeds terminal width`），整个 TUI 会崩掉。
 *
 * 也**不改** `Markdown.paddingX`：那个是左右对称的（`renderBlock` 里左右各 `paddingX` 格），
 * 改成 2 会连右边距一起变、并让正文提前一列折行 —— 用户要的只是左边距。
 *
 * `Markdown` 的右边距保证行尾至少有一格补白，所以正常情况下一定吃得下。`outputPad = 0`
 * （pi 的设置项）时行首没有内边距、标记那一格也得从行尾借，借不够就先少空那一格；连一格都借
 * 不出来（正文正好铺满一行）时这一块**不画标记**，宁可少画也不能撑宽。
 *
 * ## 只动正文块
 *
 * thinking 行（pi 用另一个 `Markdown` 或 `Text` 渲染，仍在 1 格内边距上）与 pi 自己插的空行
 * 一格不碰。调用方按 `contentContainer.childLines` 把每个正文块的**行区间**划好再传进来
 * （`textBlockRanges`，两种布局都认：pi-tui ≤1.10 的 `parts`、≥1.11 的 `entries`）。
 *
 * 本模块不 import pi / pi-tui：行数组与取色源都由调用方注入，`node --test` 能直跑。
 */

/** 首行标记：`•`（U+2022），宽度 1 列。 */
export const BULLET_GLYPH = "\u2022";

/** 正文到左边缘的列数（用户要的两格）。 */
export const BODY_INDENT = 2;

/** 默认取色槽：皮肤的强调色 `accent`（用户 2026-12-17 定：正文前的 `•` 从灰的 `muted` 换成 accent）。 */
export const DEFAULT_COLOR_NAME = "accent";

/** 首选槽位取不到时的兜底顺序（皮肤可能不定义 `accent`）。 */
const FALLBACK_COLOR_NAMES = ["muted", "selectedBg", "toolDiffAdded", "text"];

const ESC = "\u001b";
const BEL = "\u0007";

/**
 * 零宽（不占列）序列：`Markdown` 的行首行尾都可能挂着 SGR / OSC 133 的 zone 标记；另两种是
 * 终端里的字符集切换与键盘模式，属防御性覆盖。
 */
const ANSI_PART = [
	`${ESC}\\[[0-9;:?]*[ -/]*[@-~]`, // CSI（SGR 颜色、光标移动）
	`${ESC}\\][^${BEL}]*(?:${BEL}|${ESC}\\\\)`, // OSC（OSC 133 zone 标记），BEL 或 ST 收尾
	`${ESC}[()][0-9A-Za-z]`, // 字符集切换
	`${ESC}[=>]`, // 键盘模式
].join("|");

const LEADING_ANSI = new RegExp(`^(?:${ANSI_PART})*`);
const ONLY_ANSI = new RegExp(`^(?:${ANSI_PART})*$`);
const FULL_ANSI = new RegExp(ANSI_PART, "g");

/** 一行在剥掉 ANSI 后是否还有正文（pi 补出来的整行空白行没有）。 */
export function hasVisibleContent(line: string): boolean {
	return line.replace(FULL_ANSI, "").trim().length > 0;
}

/**
 * 图片行（kitty / iTerm2 内联图）：这类行**不带** `Markdown` 的内边距，位置由协议自己定，
 * 加标记或缩进都会把它顶歪。判据与 pi-tui 的 `isImageLine` 相同。
 */
export function isImageLine(line: string): boolean {
	return line.includes("\u001b_G") || line.includes("\u001b]1337;File=");
}

/**
 * 行尾「纯空格补白」这段的下标区间，没有则 `undefined`。判定要求空格后面**只有**零宽序列，
 * 否则那段空格是正文里的空格，动它会吃掉真正的字符。
 */
export function trailingSpaceRun(line: string): { start: number; end: number } | undefined {
	const last = line.lastIndexOf(" ");
	if (last < 0) return undefined;
	if (!ONLY_ANSI.test(line.slice(last + 1))) return undefined;
	let start = last;
	while (start > 0 && line[start - 1] === " ") start -= 1;
	return { start, end: last + 1 };
}

/** 拆成「行首零宽序列 / 左内边距格数 / 其余」三段。 */
function splitLine(line: string): { head: string; pad: number; body: string } {
	const head = LEADING_ANSI.exec(line)?.[0] ?? "";
	const rest = line.slice(head.length);
	let pad = 0;
	while (rest[pad] === " ") pad += 1;
	return { head, pad, body: rest.slice(pad) };
}

/**
 * 从 `body` 的行尾吃掉 `count` 格补白；吃不下（补白不够）时返回 `undefined`。
 *
 * 只吃**整行末尾**那段纯空格（后面最多跟零宽序列），所以正文里、代码里的空格不受影响。
 */
function eatTrailing(body: string, count: number): string | undefined {
	if (count <= 0) return body;
	const padding = trailingSpaceRun(body);
	if (!padding) return undefined;
	const spare = padding.end - padding.start;
	if (spare < count) return undefined;
	return body.slice(0, padding.end - count) + body.slice(padding.end);
}

/**
 * 给**正文首行**加标记：行首换成 `•` + 空格（正文原来在内边距后面，现在还在第 `indent` 列），
 * 多占的那一格从行尾补白里吃掉 —— 可见宽度一格不变。
 *
 * 返回 `undefined` = 这一行装不下（行首内边距比自己需要的还多、或行尾补白不够），
 * 调用方据此整块不画标记。
 */
export function addBulletToLine(line: string, bullet: string, indent: number = BODY_INDENT): string | undefined {
	if (isImageLine(line)) return undefined;
	const { head, pad, body } = splitLine(line);
	// 目标前缀宽度：标记 1 列 + 到 `indent` 列的那几格空格
	const gap = Math.max(1, indent - 1);
	const prefix = `${bullet}${" ".repeat(gap)}`;
	const needed = visibleWidthOf(prefix) - pad;
	const trimmed = eatTrailing(body, needed);
	if (trimmed === undefined) {
		// 退一步：少空那一格（标记紧贴正文），只要行尾补得回标记自己占的宽度
		const tight = visibleWidthOf(bullet) - pad;
		const minimal = eatTrailing(body, tight);
		if (minimal === undefined) return undefined;
		return `${head}${bullet}${minimal}`;
	}
	return `${head}${prefix}${trimmed}`;
}

/**
 * 给正文**续行**补足到 `indent` 列：在行首多补 `indent - pad` 格，同样从行尾补白里吃掉。
 *
 * 补白不够时这一行原样返回（少一格缩进，但绝不撑宽）。已经是 `indent` 或更宽行首的行不动。
 */
export function addBodyIndentToLine(line: string, indent: number = BODY_INDENT): string {
	if (isImageLine(line)) return line;
	const { head, pad, body } = splitLine(line);
	const extra = indent - pad;
	if (extra <= 0) return line;
	const trimmed = eatTrailing(body, extra);
	if (trimmed === undefined) return line;
	return `${head}${" ".repeat(pad + extra)}${trimmed}`;
}

/** 一段文本在终端里占几列（标记与内边距都只有 ASCII 空格与 `•`，逐字符数即可）。 */
function visibleWidthOf(text: string): number {
	let width = 0;
	for (const char of text.replace(FULL_ANSI, "")) {
		const code = char.codePointAt(0) ?? 0;
		// 全角 / 宽字符：标记与空格用不到，这里只为不把将来的双宽字形算错
		const wide =
			(code >= 0x1100 && code <= 0x115f) ||
			(code >= 0x2e80 && code <= 0xa4cf) ||
			(code >= 0xac00 && code <= 0xd7a3) ||
			(code >= 0xf900 && code <= 0xfaff) ||
			(code >= 0xfe30 && code <= 0xfe6f) ||
			(code >= 0xff00 && code <= 0xff60) ||
			(code >= 0xffe0 && code <= 0xffe6);
		width += wide ? 2 : 1;
	}
	return width;
}

/**
 * 在一个行区间 `[start, end)` 里给**第一条有正文的行**加标记，(可选) 给其余有正文的行补缩进。
 *
 * `indentContinuation = false` 时只加标记（`user-message-bar` 的 Box 场景），本扩展用得到的是
 * 默认的 `true`。没有可标的行、或首行装不下时**原样返回同一个数组**（调用方据此跳过替换）。
 */
export function decorateTextBlock(
	lines: readonly string[],
	range: readonly [number, number],
	bullet: string,
	options: { indent?: number; indentContinuation?: boolean } = {},
): readonly string[] {
	const indent = options.indent ?? BODY_INDENT;
	const indentContinuation = options.indentContinuation ?? true;
	const from = Math.max(0, range[0]);
	const to = Math.min(lines.length, range[1]);

	/** 先收改动、后一次拷贝：什么都没有变时**连数组都不新开**（每帧都会跑一遍）。 */
	const changes: Array<[number, string]> = [];
	let marked = false;
	for (let index = from; index < to; index += 1) {
		const line = lines[index];
		if (line === undefined || !hasVisibleContent(line) || isImageLine(line)) continue;
		if (!marked) {
			const withBullet = addBulletToLine(line, bullet, indent);
			// 首行装不下就不画这一块的标记（续行照样补缩进，保持整块对齐）
			if (withBullet !== undefined) changes.push([index, withBullet]);
			marked = true;
			continue;
		}
		if (!indentContinuation) continue;
		const indented = addBodyIndentToLine(line, indent);
		if (indented !== line) changes.push([index, indented]);
	}
	if (changes.length === 0) return lines;

	const next = [...lines];
	for (const [index, line] of changes) next[index] = line;
	return next;
}

/** 取色源：pi 的 `Theme` 实例（只用到这两个方法，注入后本模块与 pi 解耦）。 */
export interface ThemeColorSource {
	getFgAnsi(color: string): string;
	getBgAnsi(color: string): string;
}

/**
 * 取标记字形的 ANSI（不含字形与后面的空格）。皮肤连兜底槽位都没有时返回 `undefined` ——
 * 调用方照样画标记，只是不上色（标记是正文里的普通字符，不上色不影响任何布局）。
 *
 * 槽位既可能是前景槽（`accent` / `muted`）也可能是背景槽：`Theme.fg()` 只认前景槽、拿背景槽的名字去调会抛
 * `Unknown theme color`，所以背景槽这里做一次 38/48 的等值转换（两个函数除这一个数字外完全同形）。
 */
export function resolveBulletAnsi(
	source: ThemeColorSource | undefined,
	preferred: string = DEFAULT_COLOR_NAME,
): string | undefined {
	if (!source) return undefined;
	for (const name of [preferred, ...FALLBACK_COLOR_NAMES]) {
		const ansi = colorAnsi(source, name);
		if (ansi) return ansi;
	}
	return undefined;
}

/** 一个槽位名 → 前景 ANSI：先当 fg 用，失败再当 bg 用（背景槽转前景）。 */
function colorAnsi(source: ThemeColorSource, name: string): string | undefined {
	try {
		const fg = source.getFgAnsi(name);
		if (fg.startsWith("\u001b[38;")) return fg;
	} catch {
		// 不是这个皮肤的前景槽：接着试背景槽
	}
	try {
		const bg = source.getBgAnsi(name);
		if (bg.startsWith("\u001b[48;")) return bg.replace("\u001b[48;", "\u001b[38;");
	} catch {
		// 也不是背景槽
	}
	return undefined;
}

/**
 * 组装标记字形：有色就 `色 + 加粗 + • + 关粗体 + 关前景`，无色就是裸 `•`。
 *
 * 关粗体（`22m`）与关前景（`39m`）**必须**分开写、且都在字形之后的第一时间：标记后面那格空格
 * 与正文都不该继承这两项样式。
 */
export function buildBullet(ansi: string | undefined, glyph: string = BULLET_GLYPH): string {
	return ansi === undefined ? glyph : `${ansi}\u001b[1m${glyph}\u001b[22m\u001b[39m`;
}

/**
 * 取色源可能直接抛（会话替换窗口里 `ctx.ui.theme` 那层 Proxy 会抛）：那种情形当作「没有皮肤」，
 * 画裸字形。这个异常绝不能穿过 `render()` —— 渲染 tick 里抛出去会直达 `uncaughtException`。
 */
function safeBulletAnsi(state: { theme: () => ThemeColorSource | undefined; colorName: string }): string | undefined {
	try {
		return resolveBulletAnsi(state.theme(), state.colorName);
	} catch {
		return undefined;
	}
}

/** `AssistantMessageComponent` 上本模块要用到的那一丁点形状（类的"私有"字段运行时就是普通属性）。 */
interface MarkdownSlotLike {
	kind?: string;
	markdown?: unknown;
}

interface ContentContainerLike {
	children?: unknown[];
	childLines?: ChildLinesLike;
}

/**
 * `Container.childLines` 的两种形状：
 *   - pi-tui ≤1.10：普通对象 `{width, children, parts, lines}`，`parts[i]` 就是第 i 个孩子的行；
 *   - pi-tui ≥1.11：`ChildLines` 类 `{width, children, entries, height, joined}`，`entries[i]` 是
 *     `{kind:"lines", lines}` 或 `{kind:"nested", childLines}`（纯 Container 子组件不再拍平）。
 */
interface ChildLinesLike {
	width: number;
	children: unknown[];
	parts?: string[][];
	entries?: Array<{ kind?: string; lines?: string[]; childLines?: ChildLinesLike }>;
	height?: number;
}

export interface AssistantLike {
	markdownSlots?: MarkdownSlotLike[];
	contentContainer?: ContentContainerLike;
}

/** 一个子布局占几行：`entries` 形态按项算（nested 递归），`parts` 形态直接数长度。 */
function layoutHeight(layout: ChildLinesLike): number {
	if (Array.isArray(layout.entries)) {
		let total = 0;
		for (const entry of layout.entries) total += entryHeight(entry);
		return total;
	}
	if (typeof layout.height === "number") return layout.height;
	return layout.parts?.reduce((sum, part) => sum + (part?.length ?? 0), 0) ?? 0;
}

/** 单项高度：`lines` 数行数，`nested` 递归子布局。认不出的项算 0 行（不抛）。 */
function entryHeight(entry: { kind?: string; lines?: string[]; childLines?: ChildLinesLike } | undefined): number {
	if (!entry) return 0;
	if (entry.kind === "nested") return entry.childLines ? layoutHeight(entry.childLines) : 0;
	return entry.lines?.length ?? 0;
}

/**
 * 正文块在整条消息行数组里占的区间（`[start, end)`）。
 *
 * 按渲染后的子布局算：第 i 个孩子占的行数累加即得偏移。两种布局都认 —— pi-tui ≤1.10 的
 * `parts[i].length`，≥1.11 的 `entries[i]`（`lines` 数行数、`nested` 递归子布局高度）。
 * 判据只用公开的 `markdownSlots`（`kind === "text"` 的那些 `Markdown` 实例）与 `children` 的
 * 身份比较，不读任何私有字段名 —— pi 改了内部结构时退化成「找不到区间」，即不画标记，不抛。
 * 正文块自己是纯 Container（`nested`）时，只要它的子布局里含那个 `Markdown` 就同样划出区间。
 */
export function textBlockRanges(component: AssistantLike): Array<[number, number]> {
	const texts = new Set<unknown>();
	for (const slot of component.markdownSlots ?? []) {
		if (slot.kind === "text" && slot.markdown) texts.add(slot.markdown);
	}
	const layout = component.contentContainer?.childLines;
	if (texts.size === 0 || !layout) return [];

	const ranges: Array<[number, number]> = [];
	let offset = 0;
	for (const [index, child] of layout.children.entries()) {
		const entry = layout.entries?.[index];
		const count = layout.entries ? entryHeight(entry) : (layout.parts?.[index]?.length ?? 0);
		if (texts.has(child) || (entry?.kind === "nested" && layoutHasText(entry.childLines, texts))) {
			ranges.push([offset, offset + count]);
		}
		offset += count;
	}
	return ranges;
}

/** 子布局里（含更深的嵌套）是否含某个正文 `Markdown`。 */
function layoutHasText(layout: ChildLinesLike | undefined, texts: Set<unknown>): boolean {
	if (!layout) return false;
	for (const [index, child] of layout.children.entries()) {
		if (texts.has(child)) return true;
		const entry = layout.entries?.[index];
		if (entry?.kind === "nested" && layoutHasText(entry.childLines, texts)) return true;
	}
	return false;
}

/**
 * 把「每个正文块首行 `• ` + 其余行缩进两格」一次性贴到行数组上。
 * 没有任何一块真的变了时返回**同一个数组**（调用方据此跳过替换）。
 */
export function decorateMessageLines(
	lines: readonly string[],
	ranges: ReadonlyArray<readonly [number, number]>,
	bullet: string,
	indent: number = BODY_INDENT,
): readonly string[] {
	let result: readonly string[] = lines;
	for (const range of ranges) {
		result = decorateTextBlock(result, range, bullet, { indent });
	}
	return result;
}

/**
 * 装上「正文块首行 `• ` + 左边距两格」补丁，返回**本次是否真的装了**。
 *
 * `/reload` 之后是 `false`（补丁已在，只换了取色源）；原型形状不认识（没有 `render`）时也是
 * `false` 且什么都不做 —— 不猜、不抛，宁可这个特性不生效。
 */
export function installAssistantMessageBar(options: {
	/** pi 的 `AssistantMessageComponent` 类（扩展 import 到的就是 pi 渲染用的那个类）。 */
	AssistantMessageComponent: { prototype: Record<string | symbol, unknown> };
	/** 取当前皮肤的 Theme，渲染时求值 —— `ctx.ui.theme` 是跨 `/theme` 换肤的活 Proxy。 */
	theme: () => ThemeColorSource | undefined;
	/** 取色槽位名，默认 `accent`。 */
	colorName?: string;
	/** 字形，默认 `•`（U+2022），宽度必须是一列。 */
	glyph?: string;
}): boolean {
	const prototype = options.AssistantMessageComponent.prototype;
	const glyph = options.glyph ?? BULLET_GLYPH;

	/** 原型上的补丁状态。`Symbol.for` 走全局注册表：`/reload`（模块重新求值）后仍认得出这个原型
	 *  已经被包过，于是只**更新**取色源，不重包一层（旧的 ctx 可能已作废，取色源必须换成新的）。 */
	const PATCH_KEY = Symbol.for("pi-assistant-message-bar.state");
	interface State {
		theme: () => ThemeColorSource | undefined;
		colorName: string;
		bullet: () => string;
	}

	const existing = prototype[PATCH_KEY] as State | undefined;
	if (existing) {
		existing.theme = options.theme;
		if (options.colorName !== undefined) existing.colorName = options.colorName;
		return false;
	}

	const original = prototype.render;
	if (typeof original !== "function") return false;

	const state: State = {
		theme: options.theme,
		colorName: options.colorName ?? DEFAULT_COLOR_NAME,
		bullet: () => glyph,
	};
	state.bullet = () => buildBullet(safeBulletAnsi(state), glyph);
	prototype[PATCH_KEY] = state;

	/**
	 * 上一帧的结果缓存（按**源数组身份 + 标记字形**）：pi 每帧都要渲染全部消息，而同一个源数组
	 * 算出来的标记逐字节相同 —— 不缓存的话长会话里每帧都要为每条消息重算一遍区间、新开一个数组
	 * （pi 自己的 `zoneLines` 就是同一个理由）。
	 *
	 * 键里必须带上**标记字形**：`/theme` 换肤后皮肤对象的引用不一定变（`ctx.ui.theme` 是个活
	 * Proxy），只按源数组身份命中会把旧颜色一直缓存下去；而字形字符串本身就编码了颜色。
	 */
	let cache: { source: readonly string[]; bullet: string; lines: readonly string[] } | undefined;

	prototype.render = function (this: AssistantLike, ...args: unknown[]): unknown {
		const rendered = (original as (...args: unknown[]) => readonly string[]).apply(this, args);
		if (!Array.isArray(rendered) || rendered.length === 0) return rendered;
		try {
			const bullet = state.bullet();
			if (cache && cache.source === rendered && cache.bullet === bullet) return cache.lines;
			const lines = decorateMessageLines(rendered, textBlockRanges(this), bullet);
			if (lines !== rendered) cache = { source: rendered, bullet, lines };
			return lines;
		} catch {
			// 渲染 tick 里的异常没人接得住（直达 pi 的 uncaughtException 会把进程带走）：这一帧不加标记。
			return rendered;
		}
	};
	return true;
}
