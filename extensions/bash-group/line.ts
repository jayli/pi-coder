/**
 * bash-group / line —— 命令行那一行的渲染契约、纯文本兜底，以及组正文的组装。
 *
 * ## 为什么这里是「回调注册」而不是直接 import
 *
 * 把一条命令画成「一行已上色的文本」需要 `bash-command-collapse.ts` 里的一整套东西：
 * shell 分词的 `renderCommandLines`（它顺带做了 `Run` 加粗、行尾 `…`、语法高亮）、
 * `abbreviateCommandPaths`（折叠态长地址缩略）、`PI_BASH_HIGHLIGHT` 开关。那些都在一个
 * 2400 行的文件里、且**不许改**（用户 2026-12-13 明确「着色逻辑保持原样」）。
 *
 * 所以反过来：由 `bash-command-collapse.ts` 在本扩展里**注册一个函数**，本扩展只管
 * 「什么时候要一行」以及「拿不到时画什么」。
 *
 * ## 为什么挂在 `globalThis` 的 symbol 上而不是模块级变量
 *
 * pi 的加载器**不保证**给两个扩展同一个模块实例（`explored-group/registry.ts` 的文件头
 * 记过这条实测）。模块级 `let` 会出现「A 注册了、B 读不到」—— 而那条路径的失败形态是
 * **静默退化成纯文本**，排查起来只能靠猜。用 `Symbol.for(...)` 键在 `globalThis` 上，
 * 两边拿到的一定是同一格。
 *
 * ## 兜底是给**契约本身**准备的，不是在给某一装载错误打补丁
 *
 * 审查（2026-12-13）指出一个事实，诚实记下：`createBashGroupTree` 只可能从
 * `bash-command-collapse.ts` 里构造，而回调也是在那个文件里注册的 —— 所以**真实会话里**
 * 「树在画、回调却不在」这个组合出现不了（只装 `bash-group` 时根本没人构造那棵树）。
 *
 * 那么兜底还有什么用：① 它把「一行命令长什么样」从状态机里分离出来，让 `line.test.ts`
 * 能不依赖 pi 就测正文组装；② 回调将来若改成可选的（比如换个主题/换个人接管命令行），
 * 退化路径已经在位、不用临时补。它**不是**给某一个可以预见的装载错误准备的。
 *
 * 纯逻辑部分零 pi 依赖（`plainBashLine` 自己实现宽度累加，不 import pi-tui），
 * `node --test` 能直跑。
 */

/** 把一条命令画成「一行已上色的文本」；返回 `undefined` = 这条命令不该画。 */
export type BashLineRenderer = (args: unknown, width: number, theme: any) => string | undefined;

/** 回调在 `globalThis` 上的键（跨模块实例共享）。 */
const RENDERER_KEY = Symbol.for("pi-bash-group:line-renderer");

/** 正文左边的树前缀：`  ` + `└ ` = 4 列（与 `Explored` 同一张列位表）。 */
const BODY_PREFIX_WIDTH = 4;
/** `Run ` 前缀（与 `bash-command-collapse.ts` 的 `COMMAND_PROMPT` 同值）。 */
const COMMAND_PROMPT = "Run ";
/** 行尾溢出标记。 */
const ELLIPSIS = "…";

/** 注册命令行渲染实现（`bash-command-collapse.ts` 在 factory 里调一次）。 */
export function registerBashLineRenderer(fn: BashLineRenderer): void {
	(globalThis as unknown as Record<symbol, unknown>)[RENDERER_KEY] = fn;
}

/** 读回调；没注册时返回 `undefined`（调用方退化成纯文本）。 */
export function getBashLineRenderer(): BashLineRenderer | undefined {
	return (globalThis as unknown as Record<symbol, BashLineRenderer | undefined>)[RENDERER_KEY];
}

/** 供测试：清掉已注册的回调。 */
export function resetBashLineRendererForTesting(): void {
	delete (globalThis as unknown as Record<symbol, unknown>)[RENDERER_KEY];
}

/** 取 `args.command`：只认**非空**字符串（纯空白也算空）。 */
export function commandOf(args: unknown): string | undefined {
	const command = (args as { command?: unknown } | null | undefined)?.command;
	if (typeof command !== "string") return undefined;
	if (command.trim() === "") return undefined;
	return command;
}

/**
 * 兜底：`Run ` + 命令**首行**，超 `width` 时从尾部砍字符并补 `…`。
 *
 * 按码点累加（不用 `[...text]` 的 grapheme 细分 —— 这里只是兜底路径，不该为它引入
 * `Intl.Segmenter`）。宽字符（CJK）按 2 列算：`codePoint > 0x1100` 的近似判定与
 * pi-tui 的 `visibleWidth` 同源思路，够用。
 */
export function plainBashLine(command: string, width: number): string | undefined {
	const first = command.split("\n")[0] ?? "";
	if (first.trim() === "") return undefined;
	if (first === command && command.trim() === "" ) return undefined;
	const budget = Math.max(1, width);
	if (visibleLength(COMMAND_PROMPT + first) <= budget) return COMMAND_PROMPT + first;
	// 留一列给 `…`
	const room = Math.max(0, budget - visibleLength(COMMAND_PROMPT) - 1);
	let out = "";
	let used = 0;
	for (const ch of first) {
		const w = charWidth(ch);
		if (used + w > room) break;
		out += ch;
		used += w;
	}
	return COMMAND_PROMPT + out + ELLIPSIS;
}

/** 单字符可见宽度（CJK / 全角按 2 列）。 */
function charWidth(ch: string): number {
	const code = ch.codePointAt(0) ?? 0;
	// 组合字符与零宽字符不占列
	if (code === 0x200b || (code >= 0x300 && code <= 0x36f)) return 0;
	if (
		(code >= 0x1100 && code <= 0x115f) ||
		(code >= 0x2e80 && code <= 0xa4cf) ||
		(code >= 0xac00 && code <= 0xd7a3) ||
		(code >= 0xf900 && code <= 0xfaff) ||
		(code >= 0xfe30 && code <= 0xfe6f) ||
		(code >= 0xff00 && code <= 0xff60) ||
		(code >= 0xffe0 && code <= 0xffe6)
	) return 2;
	return 1;
}

function visibleLength(text: string): number {
	let total = 0;
	for (const ch of text) total += charWidth(ch);
	return total;
}

/**
 * 可见宽度（CJK / 全角按 2 列）—— 与 `plainBashLine` 同一套口径，导出给组头摘要算预算。
 */
export { visibleLength };

/**
 * 截到 `budget` 列以内，超出时尾部补 `…`（`…` 自身占 1 列）。
 *
 * 与 `plainBashLine` 的截断同一手法：按码点累加，CJK 按 2 列算。
 */
export function truncateToWidth(text: string, budget: number): string {
	const max = Math.floor(budget);
	if (max <= 0) return "";
	if (visibleLength(text) <= max) return text;
	if (max === 1) return ELLIPSIS;
	let out = "";
	let used = 0;
	for (const ch of text) {
		const w = charWidth(ch);
		if (used + w + 1 > max) break;
		out += ch;
		used += w;
	}
	out = out.replace(/\s+$/, "");
	return out + ELLIPSIS;
}

/**
 * 正文那一行：`  ` + 前缀 + 命令（回调画，或纯文本兜底）。
 *
 * `corner` 默认 `└ `（树的第一行）；续行传两个空格 —— 用户 2026-12-13 家的多行正文：
 *
 *     • Bash (2 tool calls • 2 success)
 *       └ Run command1
 *         Run command2
 *
 * 宽度预算在这里扣掉 4 列（左边距 2 + 前缀 2），所以回调拿到的是**正文可用列**。
 * 极窄终端也不产生负预算（`Math.max(1, ...)`）。
 *
 * 返回空串 = 这条成员不该画正文（命令为空 / 非字符串）。
 */
export function renderBashBody(theme: any, args: unknown, width: number, corner = "└ "): string {
	const command = commandOf(args);
	if (command === undefined) return "";
	const budget = Math.max(1, width - BODY_PREFIX_WIDTH);
	const renderer = getBashLineRenderer();
	const body = renderer?.(args, budget, theme) ?? plainBashLine(command, budget);
	if (body === undefined || body === "") return "";
	return `  ${theme.fg("dim", corner)}${body}`;
}
