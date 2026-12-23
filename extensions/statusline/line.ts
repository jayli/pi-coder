/**
 * line.ts — statusline 主行 / 状态行的纯格式化
 *
 * 这个模块**不 import pi / pi-tui**（只用结构化最小接口描述需要的字段），所以
 * `node --test` 能直接拿假对象跑满每个分支；pi 的真实 `Theme` / `ExtensionContext` /
 * `ReadonlyFooterDataProvider` 结构兼容，index.ts 里原样传进来即可。
 */

// 跨目录相对 import：后台任务 dock 的保留 status key 住在 background-tasks 那边。
// 与 line.test.ts 里 plan-mode 的 `STATUS_KEY` 同一套取舍：两份字面量一旦漂移，
// dock 行会静默退回拼接的第二行，没有任何报错 —— import 常量就永不发生。
import { STATUS_KEY as BACKGROUND_DOCK_STATUS_KEY } from "../background-tasks/status.ts";
// 口播流程的保留 status key 住在 voice 那边：主行末段的 `reporting`（用户 2026-10-04 加）
// 由 voice 发布、这里渲染；同一个键也要从第二行的扩展 status 列表里跳过。
import { REPORTING_LABEL, REPORTING_STATUS_KEY } from "../voice/status.ts";
// rewind 的保留 status key：有后台任务在跑时，这条（`◆ N checkpoints`）从第二行让位（用户 2026-12-05 定）。
import { STATUS_KEY as REWIND_STATUS_KEY } from "../rewind/status.ts";
// connect 的保留 status key：link 标记（`→ <peer>`）与 checkpoints 同一个让位口径
//（用户 2026-12-23 定：有后台任务就覆盖掉「连着哪个会话」）。
import { STATUS_KEY as CONNECT_STATUS_KEY } from "../connect/status.ts";
import { PROMPT_STATUS_KEY, WORKING_STATS_STATUS_KEY } from "../working-indicator/prompt-status.ts";

/** pi 的 Theme.fg 子集（方法声明双变，真实 Theme 可直接赋值）。 */
export interface StatuslineTheme {
	fg(color: string, text: string): string;
}

/**
 * `Ctx` 段的读数：`null` = 真的不知道（没有模型 / 没有 contextWindow），渲染成 `?`；
 * `estimated` = 压缩后本地估出来的（渲染成 `~42.0%`，见 context-estimate.ts 的文件头）。
 */
export interface ContextReading {
	percent: number | null;
	contextWindow?: number;
	estimated: boolean;
}

/** ctx 里渲染主行需要的部分（`thinkingLevel` 在 pi 的 ctx 上是 live getter，可选且可能抛）。 */
export interface StatuslineSource {
	model: { id?: string } | undefined;
	thinkingLevel?: string;
	getContextUsage(): { percent: number | null | undefined; contextWindow?: number } | undefined;
	/**
	 * 压缩后、下一条响应到达前的本地估算兜底（可选）。缺省时退回旧的 `?` 行为 ——
	 * 这个模块不认识 pi 的会话结构，投影与估算都在接线层做（见 `index.ts`）。
	 */
	getEstimatedContextUsage?(): { tokens: number; contextWindow: number } | undefined;
}

/** footerData 里需要的部分。 */
export interface StatuslineGitSource {
	getGitBranch(): string | null;
	getExtensionStatuses(): ReadonlyMap<string, string>;
}

export interface DiffStat {
	added: number;
	deleted: number;
}

export interface StatuslineState {
	streaming: boolean;
	/** 渲染路径只读，只有 index.ts 的事件回调会改。 */
	activeTools: Map<string, number>;
	/** undefined = 还没读到 / 不在 git 仓库。 */
	diffStat: DiffStat | undefined;
	/** 空闲占位 Tip 的轮换序号；任务结束后由 index.ts 递增。 */
	tipIndex: number;
	/**
	 * 本轮 Prompt 已确定的起点（0 起始的可见列号）、当时的终端宽度与文本。
	 * 文本不变时（计时 / token 读数变化）位置粘住，只在读数撞上时右移、读数缩短不回跳；
	 * 文本变化时（如异步摘要替换了较长的原文）按新文本宽度重新贴右。
	 */
	promptAnchor?: { width: number; column: number; text: string };
}

export const SEPARATOR = " | ";
/**
 * 后台任务 dock 接在第二行尾部时用的分隔符（用户 2026-12-05 定；2026-12-13 改为竖线）。
 *
 * 原先用 `·`（U+00B7），理由是「dock 是每秒在变的进度，左边那半是定位信息」。用户 2026-12-13
 * 改成与段间同一个 ` | `：两个相邻的分隔符都是 `·` 时（`📁 ~/x · ⚙ bg_5 running … · cd …`）
 * 读起来像三个平级列表项，而 dock 的 id / 状态 / 时长 / 命令是一个整体。竖线把「定位信息」
 * 与「后台任务」分得开，dock 内部仍用 `·`。上色与 `SEPARATOR` 同一个 `dim` 色槽：
 * 拼接处必须包 `dim(theme, …)`，裸字符串会落在终端默认前景（白），比左边的段更抢眼。
 */
export const DOCK_SEPARATOR = " | ";
export const ELLIPSIS = "…";
/**
 * 模型段前缀图标（取代早期的 `Model:` 文字标签，省 4 列；再早一版是 `⚡️`）。
 * `🅼` = U+1F17C NEGATIVE SQUARED LATIN CAPITAL LETTER M。源码里写转义、测试按码位钉死，
 * 防止以后被换成近形字符（`Ⓜ`(U+24C2) / `🅜`(U+1F15C) 长得几乎一样）。
 *
 * 与 `⚡️` 的两点差别，都是量出来的：
 * - **宽度 1 列，不是 2**：它不是 RGI emoji（`/^\p{RGI_Emoji}$/v` 不匹配，带不带 VS16 都一样），
 *   pi-tui `graphemeWidth` 于是走 `eastAsianWidth` → Ambiguous → 1；Ghostty 默认的
 *   `grapheme-width-method = unicode` 也按 1 列摆字，两边口径一致，`truncateToWidth` 的截断
 *   数学不受影响（整行比 `⚡️` 时代少 1 列）。也因此**不需要 VS16**：Apple Color Emoji 里
 *   查无 U+1F17C，加不加都是文本呈现，加了只会白占一个不可见码位。
 * **上色**：走 `dim`，与 `SEPARATOR`（` | `）同一个色槽 —— 图标是结构装饰，不该和模型 id
 * （`accent`）抢视觉重量。这一点与 `⚡️` 时代相反：那时包 `theme.fg` 只多出一对没有视觉效果的
 * ANSI 码（emoji 自带颜色，字形不吃前景色），所以刻意不包；U+1F17C 没有彩色字形（Apple Color
 * Emoji 里查无此码位），终端按普通文本渲染，`theme.fg` 对它**是**生效的。`BRANCH_ICON` 同此处理。
 *
 * 字形可得性（2026-09-28 用 fontTools 扫过 166 个 JetBrains / Maple 字体文件）：U+1F17C 在
 * Ghostty 字体栈的两个字体里**都没有**（`JetBrainsMonoNL Nerd Font Mono` / `Maple Mono SC NF`），
 * 靠系统回退渲染 —— macOS 侧有 `Lyth Mono Term`（advance = 0.604em，与 `M` 同宽，等宽对齐）、
 * `LXGW WenKai`、`YuGothic` 覆盖它，所以不会掉成缺字方块。与 `BRANCH_ICON` 同一套取舍。
 */
export const MODEL_ICON = "\u{1f17c}";
/**
 * 分支段前缀图标：`⌥`（U+2325，OPTION KEY）。用户 2026-12-20 定，从 `ᗌ`（U+15CC）改过来。
 * 更早还依次用过 `⎇`(U+2387) 与 `⑂`(U+2442, OCR FORK) 与 Powerline U+E0A0。
 * 源码里写转义、测试按码位钉死，防止以后被换成近形字符。
 * 宽度按 pi-tui `visibleWidth` 是 1 列、East Asian Width = Neutral（同 `ᗌ`），
 * 所以 `truncateToWidth` 的截断预算不用动。
 * 字形可得性（2026-12-20 扫本机字体）：U+2325 在 Ghostty 字体栈的 `JetBrainsMonoNL Nerd
 * Font Mono` 与 `Lyth Mono Term` 里都有，不需要系统回退。
 */
export const BRANCH_ICON = "\u2325";
/** 行首缩进：整行不顶格。 */
export const LEADING_INDENT = " ";
/**
 * 第三行的固定树形缩进：`   └ `（一格公共缩进 + 两格树枝缩进）。
 * 无论任务是运行中、空闲 Tip，还是只有 Prompt，第三行都保留这个层级标识。
 */
export const CONTEXT_TREE_PREFIX = `${LEADING_INDENT}  └ `;
/** 本扩展自己的 setStatus key（清残留用，渲染时也跳过）。 */
export const STATUSLINE_KEY = "statusline";
export const PROMPT_LABEL = "\u2726";
export const TIP_LABEL = "Tip:";
/** working-stats 只有时间时的前缀图标（用户 2026-12-17 定：从 `⏲` U+23F2 换成 `◴` U+25F4）。 */
export const WORKING_TIME_ICON = "\u25f4";
/** working-stats 带 token 读数时的前缀图标（用户 2026-12-17 定：从 `⚡︎` U+26A1+VS15 换成 `ϟ` U+03DF）。 */
export const WORKING_TOKEN_ICON = "\u03df";

/**
 * 空闲时第三行的英文短提示。都指向本仓库真实注册的命令；每次任务结束轮换一条，首屏固定展示
 * 第一条。数组内容刻意保持短句，窄终端由统一出口从尾部补 `…`，绝不折行。
 */
export const STATUS_TIPS = [
	"Save time on follow-ups: /recap summarizes the current conversation.",
	"Keep experiments isolated with /worktree new <name>.",
	"Mistyped a direction? /rewind restores an earlier prompt and its code state.",
	"Let a completion condition drive the work with /goal <condition>.",
	"Review long-running work with /background, then inspect or stop one task.",
	"Plan risky changes before editing with /plan.",
	"Use /tasks to inspect or clear the current task list.",
	"Pre-approve a safe delete scope with /sandbox-boundary allow <path>.",
	"Hear concise turn summaries with /voice on.",
	"Check the active permission mode with /plan-status.",
	"Running low on context? /compact shrinks it; /compact <focus> steers what stays.",
	"Let /init analyze the repo and write or refresh its memory file.",
	"Inspect or toggle auto-memory with /memory.",
	"Switch models on the fly with /model, or reasoning depth with /thinking.",
	"Branch the conversation with /fork, /tree, or /clone without losing the original.",
	"Pick up an earlier conversation with /resume.",
	"Save a session as markdown or jsonl with /export.",
	"Forget a shortcut? /hotkeys lists them all.",
] as const;
/**
 * 强制排在最前面的 status key，按这个数组的顺序排；不在表里的按注册顺序跟在后面。
 *
 * 为什么不是纯注册顺序：**模式指示必须在行首**。它跟着路径、checkpoint 计数这些
 * 会变长的段，而第二行是「超长只截断、不折行」—— 放尾部时一条长路径就能把它挤到看不见。
 * 注册顺序取决于 pi 加载扩展的顺序（目录字母序），写在那里的话改个文件名就会变，太脆。
 */
export const STATUS_PRIORITY = ["plan-mode"] as const;
const MAX_STATUS_ITEMS = 5;

/** 主行：`🅼 x/xhigh[/1M] | Ctx 0.0% | \u2325 branch (+a -b)[ | 状态]`，各段已着色。 */
export interface MainLineOptions {
	/**
	 * false = 分支段只画 `\u2325 <branch>`，把 `(+a -b)` 留给调用方（`composeFooterLines`
	 * 要把它钉在行尾，所以必须能单独拿到不带计数的那截）。默认 true。
	 */
	includeDiffStat?: boolean;
}

export function formatMainLine(
	theme: StatuslineTheme,
	source: StatuslineSource,
	git: StatuslineGitSource,
	state: StatuslineState,
	options: MainLineOptions = {},
): string {
	// 一次读两处用：上下文徽标与 `Ctx x%` 的分母必须是同一个窗口（虚拟模型的限额解析走它）。
	// 超宽路径（`renderMainLine`）只读一次再往下传 —— 估算档会跑 `buildSessionProjection()`，
	// 读两次就是白跑一遍整份会话投影。
	return joinSegments(theme, source, git, state, readContextUsage(source), options);
}

/** 主行四段的拼接（模型 | Ctx | 分支 | 状态）；`usage` 由调用方读一次后传进来。 */
function joinSegments(
	theme: StatuslineTheme,
	source: StatuslineSource,
	git: StatuslineGitSource,
	state: StatuslineState,
	usage: ContextReading | undefined,
	options: MainLineOptions = {},
): string {
	const segments = [
		formatModelSegment(theme, source, usage?.contextWindow),
		formatContextSegment(theme, usage),
		formatBranchSegment(theme, git.getGitBranch(), state.diffStat, options.includeDiffStat !== false),
		formatStateSegment(theme, git, state),
	].filter((segment): segment is string => Boolean(segment));
	return segments.join(dim(theme, SEPARATOR));
}

/**
 * footer 的完整输出：主行 + 可选状态行 + 固定的上下文第三行，行首恒缩进一格，超长只
 * 截断省略、绝不折行。`truncate` / `measure` 由 index.ts 注入 pi-tui 的
 * `truncateToWidth` / `visibleWidth`（ANSI / 宽字符安全），这样这条关键约定也能在单测里直接断言。
 *
 * dock 行（background-tasks 的保留键）**不再独占最后一行**（用户 2026-12-05 定）：它接在第二行
 * 尾巴上（`<状态区> | ⚙ bg_1 running 12s · <命令>`）一直顶到行尾，超宽部分由行尾的 `…` 折叠。
 * dock 仍接在第二行尾。第三行固定以树形前缀 `   └ ` 开头（用户 2026-12-17 定）：任务运行时
 * 左侧显示时长 · token 读数（无括号、muted，如 `◴ 0m 23s` / `ϟ 0m 23s · ↓ 4550 tokens`），
 * 右侧显示 `✦ …`（`✦` 走 accent、正文走 dim；正文放得下时原样显示、不再主动补 `…`，
 * 超宽截断时才留下一个）；空闲时显示
 * 左对齐的英文 `Tip: …`。Prompt 文本沿用原先 spinner 摘要的半屏上限；文本不变时位置粘住，
 * 左侧读数增长到撞上时才右移、读数缩短不回跳；文本变化（如异步摘要替换较长的原文）后按新
 * 正文宽度重新贴右；所有内容都在本行内从尾部截断。
 *
 * **有 dock 时 `rewind` 的 `◆ N checkpoints` 与 `connect` 的 `→ <peer>` 一起让位**
 *（用户 2026-12-05 定 checkpoints、2026-12-23 定 link 标记：有任务就隐藏，不按宽度决定）：
 * 两者都是最能掉的那段信息（checkpoint 数随时可看 `/rewind`，连着谁看输入框边框色或 `/link`），
 * 位置直接给 dock。
 *
 * `home` 非空时把扩展 status 里的 home 前缀缩成 `~`（`/Users/example/ttt/a` → `~/ttt/a`）：
 * 这条只作用于**没自带 ANSI** 的值 —— 发布侧自己着过色的文案属于它的版式，不动。
 *
 * 主行装不下时 **`(+a -b)` 优先**：分支名太长会把计数挤掉，而计数是用户 2026-11-23 点名
 * 必须看得见的信息，所以它被钉到最右列、让其余部分让位（详见 `renderMainLine`）。
 */
export function composeFooterLines(
	theme: StatuslineTheme,
	source: StatuslineSource,
	git: StatuslineGitSource,
	state: StatuslineState,
	width: number,
	truncate: (text: string, width: number, ellipsis: string) => string,
	measure: (text: string) => number,
	home?: string,
): string[] {
	if (width <= 0) return [];
	const lines = [renderMainLine(theme, source, git, state, width, truncate, measure)];
	const dockRows = readDockRows(git.getExtensionStatuses().get(BACKGROUND_DOCK_STATUS_KEY));
	const dock = dockRows[0];
	const statuses = formatExtensionStatuses(theme, git, { home, hideForDock: dock !== undefined });
	// 两半都空就不出第二行（与改这条之前一致：没有 status 也没有 dock 时只剩主行）。
	const head = [statuses, dock].filter((part): part is string => Boolean(part)).join(dim(theme, DOCK_SEPARATOR));
	if (head) lines.push(`${LEADING_INDENT}${head}`);
	// dock 值剩下的行各自成行：footer 行里不能有换行，否则 pi 的
	// 行宽计算会当成超宽行报错。行内缩进是发布侧的，这里只补 LEADING_INDENT。
	//（background-tasks 的 dock 现在恒为单行，这条分支保留给带多行的发布值。）
	for (const row of dockRows.slice(1)) lines.push(`${LEADING_INDENT}${row}`);
	lines.push(formatContextLine(theme, git, state, width, truncate, measure));
	// 主行已经由 `renderMainLine` 收到宽度内（且已按需把计数钉到右边界），不能再截一道 ——
	// 截两道会把 `…` 盖在计数上，正好是本轮要消灭的行为。
	return lines.map((line, index) => (index === 0 ? line : truncate(line, width, ELLIPSIS)));
}

/**
 * 第三行：固定以 `   └ ` 树形前缀开头。有回合在跑时，左侧展示 working-indicator 发布的
 * 时长 · token 读数（无括号、muted），右侧展示 Prompt 摘要（标签 accent、正文 dim、靠右）；
 * 空闲时展示一条命令 Tip（标签 accent、正文 dim）。
 *
 * Prompt 仍受半屏上限约束（沿用原 spinner 行尾摘要的长度口径），首次出现时靠右；之后
 * 文本不变时位置粘住：左侧读数增长到撞上时才右移，读数缩短不回跳；文本变化（如异步摘要
 * 替换较长的原文）后按新正文宽度重新贴右。正文放得下时原样显示、不再主动补 `…`，超宽时
 * 由截断留下一个 `…`；没有语法上的右侧留白。
 * Tip 可用整行余宽并保持左对齐。所有内容都先收进行宽，再由 `composeFooterLines` 的出口
 * 兜底一次，因而永远不会折行。
 */
function formatContextLine(
	theme: StatuslineTheme,
	git: StatuslineGitSource,
	state: StatuslineState,
	width: number,
	truncate: (text: string, width: number, ellipsis: string) => string,
	measure: (text: string) => number,
): string {
	const statuses = git.getExtensionStatuses();
	const prompt = singleLine(statuses.get(PROMPT_STATUS_KEY) ?? "");
	const workingStats = singleLine(statuses.get(WORKING_STATS_STATUS_KEY) ?? "");
	const tip = STATUS_TIPS[Math.abs(Math.floor(state.tipIndex ?? 0)) % STATUS_TIPS.length] ?? STATUS_TIPS[0];
	const treePrefix = CONTEXT_TREE_PREFIX.replace("└", () => dim(theme, "└"));
	if (!state.streaming) state.promptAnchor = undefined;
	if (state.streaming) {
		const prefix = `${theme.fg("accent", PROMPT_LABEL)} `;
		const prefixWidth = measure(`${PROMPT_LABEL} `);
		// 左侧永远是树形前缀 +（可选）读数；读数前带状态图标、无括号、整段 muted。
		const statsText =
			workingStats === ""
				? ""
				: `${workingStats.includes("tokens") ? WORKING_TOKEN_ICON : WORKING_TIME_ICON} ${workingStats}`;
		const leftContent =
			statsText === "" ? treePrefix : `${treePrefix}${theme.fg("muted", statsText)}`;
		const leftWidth = measure(leftContent);
		const bodyMaxWidth = Math.max(0, Math.floor(width / 2));
		const existingAnchor =
			state.promptAnchor?.width === width && state.promptAnchor.text === prompt
				? state.promptAnchor.column
				: undefined;
		// 没记录锚点时，按 Prompt 自己的宽度靠右定一个初始位置；它刻意不计入左侧读数，
		// 所以计时 / token 的常规变化不会影响起点。无 Prompt 的占位帧不记锚点，等真实文本
		// 到来时再定，避免恢复会话里占位 `…` 把长 Prompt 永久挤在最右一列。
		const initialBodyBudget = Math.min(bodyMaxWidth, Math.max(0, width - prefixWidth));
		const initialBody = formatPromptBody(prompt, initialBodyBudget, truncate, measure);
		const preferredStart = Math.max(
			0,
			width - prefixWidth - (prompt === "" ? 1 : measure(initialBody)),
		);
		const promptStart = Math.min(
			width,
			Math.max(existingAnchor ?? preferredStart, leftWidth + 1),
		);
		// 至少给 Prompt 留 `✦ ` + 一格正文（无 Prompt 时是占位 `…`）；连这个都放不下时左侧读数优先。
		const minPromptWidth = prefixWidth + 1;
		if (promptStart + minPromptWidth > width) {
			return truncate(leftContent, width, ELLIPSIS);
		}
		if (prompt !== "" || existingAnchor !== undefined) {
			state.promptAnchor = { width, column: promptStart, text: prompt };
		}
		// 正文继续受原 spinner 摘要的半屏上限约束。放得下时原样显示、不再主动补 `…`；
		// 超宽时由 truncate 从尾部截断并留下一个 `…`。末尾不再补任何右侧空白。
		const bodyBudget = Math.min(bodyMaxWidth, Math.max(0, width - promptStart - prefixWidth));
		const fitted = formatPromptBody(prompt, bodyBudget, truncate, measure);
		const content = `${prefix}${dim(theme, fitted)}`;
		const gap = " ".repeat(Math.max(1, promptStart - leftWidth));
		return `${leftContent}${gap}${content}`;
	}

	const prefix = `${treePrefix}${theme.fg("accent", TIP_LABEL)} `;
	const available = Math.max(0, width - measure(prefix));
	// Tip 没有半屏上限，但保留第三行固定的树形缩进与层级标识。
	const fitted = available > 0 ? truncate(tip, available, ELLIPSIS) : "";
	return truncate(`${prefix}${dim(theme, fitted)}`, width, ELLIPSIS);
}

/**
 * Prompt 正文的显示值。无 Prompt 时用 `…` 作加载占位；有正文且放得下时原样返回，不再
 * 主动补 `…`（用户 2026-12-20 定）；超宽时才让注入的 `truncate` 截断并留下一个 `…`。
 */
function formatPromptBody(
	text: string,
	maxWidth: number,
	truncate: (text: string, width: number, ellipsis: string) => string,
	measure: (text: string) => number,
): string {
	if (maxWidth <= 0) return "";
	if (text === "") return ELLIPSIS;
	if (measure(text) <= maxWidth) return text;
	return truncate(text, maxWidth, ELLIPSIS);
}

/** footer 发布值来自别的扩展；先折成单行，保证一个换行也不会把固定行数撑大。 */
function singleLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/**
 * 把 dock 值拆成 footer 行：空值 / 全空白 → 空数组（发布侧停表前的最后一帧），否则去掉纯空行。
 *
 * 值可以带**一个换行**（发布侧多行的兼容；background-tasks 的 dock 现在恒为单行）。
 * inline 之后第一行并进第二行、剩下的行各自成行；这些兼容行都排在固定 Prompt/Tip 行之前。
 */
function readDockRows(value: string | undefined): string[] {
	if (value === undefined) return [];
	return value.split(/\r?\n/).filter((row) => row.trim().length > 0);
}

/**
 * 主行：装得下就逐字节照旧；装不下时走 `fitMainLine` 的压缩阶梯。
 *
 * 用户 2026-12-21 定：**`Ctx` 的百分比与 `(+a -b)` 同等优先，两者全程不参与让位**。
 * 旧形态里两者都在「从尾部截断」的路径上（`pinDiffStat` 把不带计数的整行从尾部截掉），
 * 计数靠钉到最右列保住了，而夹在中间的百分比会被整段吃掉 —— 模型段却一个字符都不让。
 * 现在改成按固定阶梯让位，命中第一个装得下的即定稿（详见 `fitMainLine`）。
 *
 * 三种回退：
 * - 主行本来就装得下（常见情况）—— 逐字节不动；
 * - 阶梯走完仍然放不下「百分比 + 计数」（极窄终端）—— 退回 `pinDiffStat` 保计数；
 * - 连计数自己都放不下 —— 普通截断，不留半截计数。
 */
function renderMainLine(
	theme: StatuslineTheme,
	source: StatuslineSource,
	git: StatuslineGitSource,
	state: StatuslineState,
	width: number,
	truncate: (text: string, width: number, ellipsis: string) => string,
	measure: (text: string) => number,
): string {
	const usage = readContextUsage(source);
	const full = `${LEADING_INDENT}${joinSegments(theme, source, git, state, usage)}`;
	if (measure(full) <= width) return full;
	const fitted = fitMainLine(theme, source, git, state, usage, width, truncate, measure);
	if (fitted !== undefined) return fitted;
	const pinned = pinDiffStat(theme, source, git, state, usage, width, truncate, measure);
	return pinned ?? truncate(full, width, ELLIPSIS);
}

/** 分支名截断后的最小预算（`⌥ ` + 5 列名字 + `…`）：带图标截断至少得这么多列。 */
const MIN_BRANCH_WIDTH = 8;
/** 窄预算（带图标截不下时）退化成「只要名字」的最小列数：1 列名字 + `…`。 */
const MIN_BRANCH_NAME_WIDTH = 2;
/** 模型段截断后的最小预算（`🅼 ` + 1 列名字 + `…`）：再窄就整段丢，只留百分比。 */
const MIN_MODEL_WIDTH = 4;

/**
 * 主行的压缩阶梯（用户 2026-12-21 定）：**百分比与 `(+a -b)` 是保护段，永不截断**，
 * 其余部分按下面的顺序逐级让位，命中第一个装得下的即定稿。
 *
 * | 级 | 形态 | 让位的是什么 |
 * | --- | --- | --- |
 * | L1 | `model \| Ctx x% \| ⌥ branch` | 末段状态（`thinking` / 工具名 —— working-indicator 另有一份） |
 * | L2 | 同上，分支名带 `…` | 分支名：从尾部截断；**截到不足 `MIN_BRANCH_WIDTH` 就落到 L3** |
 * | L3 | `model \| x% \| ⌥ branch…` | `Ctx ` 标签（**数字保持一位小数**，只是少 4 列零信息标签），省下的列再给分支名一次机会 |
 * | L3b | `model \| x% \| name…` | 分支的 `⌥ ` 图标（2 列装饰）：剩下多少列全给名字，至少 1 列名字 + `…`（用户 2026-12-21 复报） |
 * | L3c | `🅼 id \| x% \| ⌥ branch…` | **模型后缀**（推理强度 + `/1M`）：只留 `🅼 <id>`，省下的列再给分支一次机会（先带图标、截不起再丢图标，用户 2026-12-23 定） |
 * | L4 | `model \| x%` | 分支：连 L3c 的 `name…` 都放不下（余量 ≤1 列）才整段丢 |
 * | L5 | `model… \| x%` → `x%` | 模型段从尾部截断；预算不足 `MIN_MODEL_WIDTH` 就整段丢 |
 *
 * L2 先于 L3 是刻意的：标签丢了就认不出那个百分比是上下文，而截断分支名只损失名字的后半截。
 * L3c 先于 L4 也是刻意的（用户 2026-12-23）：分支名尽量可见，哪怕只留一个缩略词 ——
 * 模型后缀（`/xhigh/1M`）是每轮可变的档位与静态窗口属性，比「在哪个分支上」更能让位。
 * 无后缀可折时（level/badge 都缺）bare==full，L3c 与 L3 同判、自动落空，零行为变化。
 * L5 是用户点名的最后一级 ——「如果空间还不够，就压缩 `deepseek-flash-qd/max/1M` 这个部分」。
 *
 * 计数钉在最右列、中间至少一格间隔（沿用 `pinDiffStat` 的预算口径）；不在 git 仓库时
 * 没有计数可钉，阶梯照走、只是没有右钉的尾巴。**装不下「百分比 + 计数」时返回 `undefined`**，
 * 交给调用方的 `pinDiffStat` → 普通截断两级回退。
 */
function fitMainLine(
	theme: StatuslineTheme,
	source: StatuslineSource,
	git: StatuslineGitSource,
	state: StatuslineState,
	usage: ContextReading | undefined,
	width: number,
	truncate: (text: string, width: number, ellipsis: string) => string,
	measure: (text: string) => number,
): string | undefined {
	const branch = git.getGitBranch();
	const separator = dim(theme, SEPARATOR);
	const stat = branch === null ? undefined : formatDiffStat(theme, state.diffStat);
	const statWidth = stat === undefined ? 0 : measure(stat);
	const indentWidth = measure(LEADING_INDENT);
	// 计数钉在行尾时，head 之后至少要留一格间隔（`LEADING_INDENT` 正好 1 列）。
	const contentBudget = width - indentWidth - (stat === undefined ? 0 : statWidth + indentWidth);
	if (contentBudget <= 0) return undefined;

	const model = formatModelSegment(theme, source, usage?.contextWindow);
	const labeled = formatContextSegment(theme, usage);
	const percent = formatContextPercent(theme, usage);
	const branchHead = branch === null ? undefined : formatBranchSegment(theme, branch, state.diffStat, false);

	/** 拼一段装得下的正文；超预算返回 `undefined`（这一级不出）。 */
	const join = (parts: Array<string | undefined>): string | undefined => {
		const content = parts.filter((part): part is string => Boolean(part)).join(separator);
		return measure(content) <= contentBudget ? content : undefined;
	};
	/** 把分支段截到「前缀宽 + 分隔符」之外剩下的预算里；不够最小宽度就返回 `undefined`。 */
	const fitBranch = (prefixWidth: number): string | undefined => {
		if (branchHead === undefined) return undefined;
		const room = contentBudget - prefixWidth - measure(separator);
		if (room < MIN_BRANCH_WIDTH) return undefined;
		const fitted = truncate(branchHead, room, ELLIPSIS);
		return measure(fitted) <= room ? fitted : undefined;
	};
	/**
	 * 窄预算退一步：丢掉装饰性的 `⌥ ` 图标，把剩下多少列全给分支名（用户 2026-12-21 复报：
	 * 明明还剩 4 列却因为不到 `MIN_BRANCH_WIDTH` 把分支整段丢了，空出来的全是空格）。
	 * 放得下完整名字就原样给，否则 `truncate` 从尾部补 `…`；余量不足 `MIN_BRANCH_NAME_WIDTH` 才不出。
	 */
	const fitBranchCompact = (prefixWidth: number): string | undefined => {
		if (branch === null) return undefined;
		const room = contentBudget - prefixWidth - measure(separator);
		if (room < MIN_BRANCH_NAME_WIDTH) return undefined;
		const fitted = truncate(theme.fg("accent", branch), room, ELLIPSIS);
		return measure(fitted) <= room ? fitted : undefined;
	};
	/** 正文 → 整行：计数钉在最右列（没有计数时左对齐、不补空）。 */
	const finish = (content: string): string => {
		const head = `${LEADING_INDENT}${content}`;
		if (stat === undefined) return head;
		const gap = " ".repeat(Math.max(1, width - measure(head) - statWidth));
		return `${head}${gap}${stat}`;
	};

	// L1：末段状态让位（`thinking` / 工具名另有 working-indicator 那一份）。
	const l1 = join([model, labeled, branchHead]);
	if (l1 !== undefined) return finish(l1);

	// L2：分支名从尾部截断（`Ctx ` 标签还在）；截不到最小宽度就落到 L3。
	const l2Branch = fitBranch(measure([model, labeled].join(separator)));
	if (l2Branch !== undefined) {
		const l2 = join([model, labeled, l2Branch]);
		if (l2 !== undefined) return finish(l2);
	}

	// L3：掉 `Ctx ` 标签（数字保持一位小数），省下的 4 列再给分支名一次机会；
	// 带图标仍截不起时退到 L3b：丢掉 `⌥ ` 图标，把剩下的列全给名字。
	const l3Prefix = measure([model, percent].join(separator));
	const l3Branch = fitBranch(l3Prefix) ?? fitBranchCompact(l3Prefix);
	if (l3Branch !== undefined) {
		const l3 = join([model, percent, l3Branch]);
		if (l3 !== undefined) return finish(l3);
	}

	// L3c：折模型后缀（去推理强度与 /1M），省下的列再给分支一次机会（用户 2026-12-23 定）。
	// 仅当有分支时尝试；无后缀可折时 bare==full，与 L3 同判、自动落空。
	if (branch !== null) {
		const bareModel = formatModelSegment(theme, source, usage?.contextWindow, false);
		const l3cPrefix = measure([bareModel, percent].join(separator));
		const l3cBranch = fitBranch(l3cPrefix) ?? fitBranchCompact(l3cPrefix);
		if (l3cBranch !== undefined) {
			const l3c = join([bareModel, percent, l3cBranch]);
			if (l3c !== undefined) return finish(l3c);
		}
	}

	// L4：分支整段去掉（连 L3c 的 `name…` 都放不下）。
	const l4 = join([model, percent]);
	if (l4 !== undefined) return finish(l4);

	// L5：模型段从尾部截断；连最小宽度都不到就整段丢，只留百分比。
	const room = contentBudget - measure(percent) - measure(separator);
	if (room >= MIN_MODEL_WIDTH) {
		const l5 = join([truncate(model, room, ELLIPSIS), percent]);
		if (l5 !== undefined) return finish(l5);
	}
	const bare = join([percent]);
	return bare === undefined ? undefined : finish(bare);
}

function pinDiffStat(
	theme: StatuslineTheme,
	source: StatuslineSource,
	git: StatuslineGitSource,
	state: StatuslineState,
	usage: ContextReading | undefined,
	width: number,
	truncate: (text: string, width: number, ellipsis: string) => string,
	measure: (text: string) => number,
): string | undefined {
	if (!git.getGitBranch()) return undefined;
	const stat = formatDiffStat(theme, state.diffStat);
	const available = width - measure(LEADING_INDENT);
	const statWidth = measure(stat);
	if (statWidth >= available) return undefined;
	const head = truncate(
		`${LEADING_INDENT}${joinSegments(theme, source, git, state, usage, { includeDiffStat: false })}`,
		available - statWidth,
		ELLIPSIS,
	);
	// 截断后可能短于预算（宽字符挤不下整字素），补空格把计数推到右边界；至少留一格间隔。
	const gap = " ".repeat(Math.max(1, width - measure(head) - statWidth));
	return `${head}${gap}${stat}`;
}

/**
 * 第二行：其它扩展 `ctx.ui.setStatus()` 的文本（模式指示 / cwd / rewind checkpoint …）。
 * 自带 ANSI 的原样渲染（那些扩展已经自己配过色），没色的统一给 muted；cwd 的路径正文例外，
 * 走与代码字符串相同的 `syntaxString`，图标仍保持 muted。
 *
 * 顺序：先按 `STATUS_PRIORITY`（模式指示排行首），其余按注册顺序。
 *
 * 五个保留键在这里被**跳过**：后台任务 dock 由 `composeFooterLines` 接在第二行尾部，
 * Prompt 摘要与时长 · token 读数独占第三行（`formatContextLine`）——
 * （所以不占 5 条预算、也不在自己那行里被 cwd 挤掉），口播的 `reporting` 由主行
 * 末段渲染（`formatStateSegment`）—— 不跳过它们就会同一件事显示两遍。
 *
 * 第三个条件是动态的：**有 dock 时 `rewind` 的 `◆ N checkpoints` 与 `connect` 的 `→ <peer>`
 * 都跳过**（`hideForDock`，用户 2026-12-05 / 2026-12-23 定：有任务就隐藏），把位置腾给 dock。
 */
export function formatExtensionStatuses(
	theme: StatuslineTheme,
	git: StatuslineGitSource,
	options: ExtensionStatusOptions = {},
): string {
	const entries = [...git.getExtensionStatuses().entries()].filter(
		([key, value]) =>
			key !== STATUSLINE_KEY &&
			key !== BACKGROUND_DOCK_STATUS_KEY &&
			key !== REPORTING_STATUS_KEY &&
			key !== PROMPT_STATUS_KEY &&
			key !== WORKING_STATS_STATUS_KEY &&
			!(options.hideForDock && DOCK_YIELDING_STATUS_KEYS.has(key)) &&
			value.trim().length > 0,
	);

	const rank = (key: string): number => {
		const index = (STATUS_PRIORITY as readonly string[]).indexOf(key);
		return index === -1 ? STATUS_PRIORITY.length : index;
	};
	// 稳定排序：同 rank 的保持 Map 的插入序（`Array.prototype.sort` 在现代 V8 上稳定）
	const ordered = entries
		.map((entry, index) => ({ entry, index }))
		.sort((a, b) => rank(a.entry[0]) - rank(b.entry[0]) || a.index - b.index)
		.map((wrapped) => wrapped.entry);

	const visible = ordered.slice(0, MAX_STATUS_ITEMS).map(([key, value]) => {
		// 预着色的文案不碰（它自己定了版式）；纯文本先缩 home 再上色。
		if (hasAnsi(value)) return value;
		const text = abbreviateHome(value.trim(), options.home);
		if (key === "cwd") return formatCwdStatus(theme, text);
		return theme.fg("muted", text);
	});
	return visible.join(dim(theme, SEPARATOR));
}

/** cwd status 的图标继续走 muted，路径正文改用代码字符串色 `syntaxString`。 */
function formatCwdStatus(theme: StatuslineTheme, text: string): string {
	if (text === "") return text;
	// 没有图标时（PI_CWD_ICON=""）整段就是路径；不要按空白把带空格的目录名切坏。
	if (text.startsWith("/") || text.startsWith("~") || text.startsWith(".")) {
		return theme.fg("syntaxString", text);
	}
	const separator = text.search(/\s/);
	if (separator === -1) return theme.fg("muted", text);
	const icon = text.slice(0, separator);
	const rest = text.slice(separator);
	const path = rest.trimStart();
	if (path === "") return theme.fg("muted", text);
	const spacing = rest.slice(0, rest.length - path.length);
	return `${theme.fg("muted", icon)}${spacing}${theme.fg("syntaxString", path)}`;
}

/**
 * 有后台任务 dock 时从第二行让位的保留键（用户 2026-12-05 定 checkpoints、2026-12-23 定 link）。
 * 两者都是「随时能从别处查到」的定位信息，而 dock 是每秒在变的进度，所以位置给它。
 */
const DOCK_YIELDING_STATUS_KEYS: ReadonlySet<string> = new Set([REWIND_STATUS_KEY, CONNECT_STATUS_KEY]);

/** `formatExtensionStatuses` 的可选项（两个都是用户 2026-12-05 要的行为）。 */
export interface ExtensionStatusOptions {
	/** home 目录（`""` / 缺省 = 不做 `~` 缩写）。 */
	home?: string;
	/** 跳过给 dock 让位的那几条（`◆ N checkpoints` 与 `→ <peer>`；有后台任务 dock 时用）。 */
	hideForDock?: boolean;
}

/**
 * 把字符串里的 home 目录前缀缩成 `~`：`/Users/example/ttt/a` → `~/ttt/a`（用户 2026-12-05 定）。
 *
 * 只在**路径边界**处缩写 —— 后缀是空或 `/` 才算命中，与 `tool-diff/title-row.ts` 的
 * `shortenPath` 同一个判据（`/Users/example2/x` 不能缩成 `~2/x`，`fake/Users/example/x` 里那段
 * 也不是前缀，前者由边界拦下、后者由 `startsWith` 天然拦下）。
 *
 * 一处与 `shortenPath` 不同：一个 status 值里可能出现**多个**路径（`A | B` 拼接、或者一句
 * 带两个路径的话），所以这里扫全文、按分隔符切分后逐段试；只有整段就是那个前缀时才缩。
 * 宁可少缩也不误缩：错了会让一个
 * 实际上在 home 外的路径看起来在 home 里。
 */
export function abbreviateHome(text: string, home: string | undefined): string {
	if (!home || home === "" || home === "/" || !text.includes(home)) return text;
	// 分隔符：空白（空格 / tab）与 `|` / `·` —— status 值可能是别人拼过的多段文本。
	// 切开的碎片逐个试，分隔符原样拼回去。
	return text
		.split(/(\s+|\||\u00b7)/)
		.map((token) => shortenHomeToken(token, home))
		.join("");
}

/** 单个 token 的 home 缩写：只有它是 `home` 本身或 `home/...` 才改，其余原样。 */
function shortenHomeToken(token: string, home: string): string {
	if (!token.startsWith(home)) return token;
	const rest = token.slice(home.length);
	if (rest !== "" && !rest.startsWith("/")) return token;
	return `~${rest}`;
}

/**
 * 上下文窗口徽标：**百万级窗口才加**（`/1M`），更小的窗口不加，免得每行都挂一串噪音。
 * 取 `getContextUsage().contextWindow` —— 与 `Ctx x%` 的分母同一个值（虚拟模型的限额解析也走它）。
 *
 * 取整容忍 ±10%：现实里的“1M”模型声明成 1048576（= 1 MiB，比 1M 多 4.9%），
 * 按小数点硬算会显示成 `1.048576M`，所以先看是否贴近整百万。
 */
export function formatContextWindowBadge(contextWindow: number | undefined): string | undefined {
	if (!contextWindow || contextWindow < 1_000_000) return undefined;
	const millions = contextWindow / 1_000_000;
	const nearest = Math.round(millions);
	const text = Math.abs(millions - nearest) < 0.1 ? String(nearest) : millions.toFixed(1);
	return `${text}M`;
}

/**
 * 模型图标 + id + 推理强度 + 上下文窗口：`🅼 qwen3.8-flash/max/1M`。
 *
 * `includeSuffix = false` 时只画 `🅼 <id>`（折掉推理强度与 `/1M` 徽标）—— 压缩阶梯 L3c
 * 用这个形态把省下的列让给分支名（用户 2026-12-23 定）。色槽不变：图标 `dim`、id `accent`。
 */
function formatModelSegment(
	theme: StatuslineTheme,
	source: StatuslineSource,
	contextWindow: number | undefined,
	includeSuffix = true,
): string {
	const id = readModel(source)?.id ?? "no-model";
	const head = `${dim(theme, MODEL_ICON)} ${theme.fg("accent", id)}`;
	if (!includeSuffix) return head;
	const level = readThinkingLevel(source);
	const badge = formatContextWindowBadge(contextWindow);
	// 推理强度走 `mdCode`（行内代码色，用户 2026-10-22 定）：它是**可变的值**，不该和模型名
	// 共用 `accent` —— 同一行里两个同色段读起来像一个名字。`/1M` 徽标是窗口的静态属性，
	// 仍走 `syntaxFunction`（那曾是整个后缀的槽位）。
	const suffix = [
		level === undefined ? undefined : `${dim(theme, "/")}${theme.fg("mdCode", level)}`,
		badge === undefined ? undefined : `${dim(theme, "/")}${theme.fg("syntaxFunction", badge)}`,
	]
		.filter((part): part is string => Boolean(part))
		.join("");
	return `${head}${suffix}`;
}

function formatContextSegment(theme: StatuslineTheme, usage: ContextReading | undefined): string {
	return `${dim(theme, "Ctx")} ${formatContextPercent(theme, usage)}`;
}

/**
 * 只画百分比读数（`0.0%` / `~42.0%` / `?`），不带 `Ctx ` 标签。
 *
 * 这是压缩阶梯 L3 用的形态（用户 2026-12-21 定）：标签是 4 列零信息，数字才是读数本身 ——
 * 空间不够时丢标签、**数字保持一位小数**，绝不为了省列把 `70.0%` 压成 `70%` 或截成半截。
 */
function formatContextPercent(theme: StatuslineTheme, usage: ContextReading | undefined): string {
	const percent = usage?.percent ?? null;
	const percentText = percent === null ? "?" : `${usage?.estimated ? "~" : ""}${percent.toFixed(1)}%`;
	return theme.fg(contextColor(percent), percentText);
}

/**
 * 分支段：`\u2325 branch (+a -b)` —— 行变更计数**并在分支名后面**，不再单独占一段
 * （用户 2026-10-31 定；此前是 `\u2325 branch | (+a,-b)`）。合并的两处细节：段间
 * 分隔从 ` | ` 变成一个空格，括号内的 `,` 也换成空格。计数与分支同属「这个工作区的
 * git 状态」，读起来是一件事，分开两段反而让主行多一个分隔符。
 *
 * 2026-11-23 加了 `withDiffStat = false` 那条路：`composeFooterLines` 在**主行装不下**时
 * 要单独把计数钉到行尾（宁可盖掉后面的字，也不能让它被截掉），所以这一段得能只画分支名。
 *
 * 不在 git 仓库时只画 `\u2325 no git`：合并前那一段是 `\u2325 no git | (no git)`，
 * 两个分支各说一遍同一件事；现在同处一段，重复的那半句直接去掉。
 */
function formatBranchSegment(
	theme: StatuslineTheme,
	branch: string | null,
	diffStat: DiffStat | undefined,
	withDiffStat: boolean,
): string {
	if (!branch) return dim(theme, `${BRANCH_ICON} no git`);
	const head = `${dim(theme, BRANCH_ICON)} ${theme.fg("accent", branch)}`;
	return withDiffStat ? `${head} ${formatDiffStat(theme, diffStat)}` : head;
}

/** 行变更计数 `(+a -b)`：括号 `dim`、新增 `success`、删除 `error`。 */
export function formatDiffStat(theme: StatuslineTheme, diffStat: DiffStat | undefined): string {
	return (
		`${dim(theme, "(")}${theme.fg("success", `+${diffStat?.added ?? 0}`)}${dim(theme, " ")}` +
		`${theme.fg("error", `-${diffStat?.deleted ?? 0}`)}${dim(theme, ")")}`
	);
}

/**
 * 末段状态（主行最后一段）：下面四档按优先级从高到低，只显示第一个命中的。
 *
 *   1. **口播流程中 → `reporting`**（voice 扩展发的保留 status）—— 用户 2026-10-04 要求
 *      显示在「thinking 和 bash 等字样显示的位置」。它**排在最前**：摘要阶段 `streaming`
 *      仍为真（回合还没 settle），排后面就会被 `thinking` 盖掉，而那正是最需要解释的
 *      「沉默几秒」窗口。
 *   2. 有工具在跑 → 工具名（并发带计数）
 *   3. 流式中 → `thinking`
 *   4. 空闲 → 整段不出现
 *
 * 四种文案都是小写状态词，同一档视觉重量，用同一个色槽（warning）。
 */
function formatStateSegment(
	theme: StatuslineTheme,
	git: StatuslineGitSource,
	state: StatuslineState,
): string | undefined {
	// 空串也当「没发布」：`formatExtensionStatuses` 对空值的判定是同一个口径。
	const reporting = git.getExtensionStatuses().get(REPORTING_STATUS_KEY);
	if (reporting && reporting.trim().length > 0) return theme.fg("warning", REPORTING_LABEL);
	const active = [...state.activeTools.entries()];
	if (active.length > 0) {
		const [name, count] = active[0] ?? ["tool", 1];
		const suffix = count > 1 ? `×${count}` : active.length > 1 ? `+${active.length - 1}` : "";
		return theme.fg("warning", `${name}${suffix}`);
	}
	return state.streaming ? theme.fg("warning", "thinking") : undefined;
}

function contextColor(percent: number | null): string {
	if (percent === null) return "dim";
	if (percent >= 90) return "error";
	if (percent >= 70) return "warning";
	return "success";
}

/**
 * 读 `Ctx` 段的数值，三级：pi 的实测/推算值 → 压缩后的本地估算 → `?`。
 *
 * pi 在「最近一次压缩之后、还没有任何响应」时返回 `percent: null`（源码注释明说是压缩前的
 * usage 不可信），那就是 `?` 的来源；此时用投影估算值顶上，渲染成 `~x%` 以示区别。
 * 只有估算接口也拿不到东西（老 pi / 拿不到 contextWindow）时才退回 `?`。
 */
function readContextUsage(source: StatuslineSource): ContextReading | undefined {
	let usage: { percent: number | null | undefined; contextWindow?: number } | undefined;
	try {
		usage = source.getContextUsage();
	} catch {
		return undefined;
	}
	if (!usage) return undefined;
	const percent = usage.percent ?? null;
	if (percent !== null) return { percent, contextWindow: usage.contextWindow, estimated: false };
	const estimate = readEstimatedContextUsage(source);
	const contextWindow = usage.contextWindow ?? estimate?.contextWindow;
	if (!estimate || !contextWindow || contextWindow <= 0) {
		return { percent: null, contextWindow, estimated: false };
	}
	return { percent: (estimate.tokens / contextWindow) * 100, contextWindow, estimated: true };
}

/** 本地估算接口在拿不到投影 / 估算失败时一律当「没有」，不影响主行渲染。 */
function readEstimatedContextUsage(
	source: StatuslineSource,
): { tokens: number; contextWindow: number } | undefined {
	try {
		return source.getEstimatedContextUsage?.();
	} catch {
		return undefined;
	}
}

/** thinkingLevel 在 stale ctx 上同样可能抛，一律兜底成「无 level」。 */
function readThinkingLevel(source: StatuslineSource): string | undefined {
	try {
		const level = source.thinkingLevel;
		return typeof level === "string" && level.length > 0 ? level : undefined;
	} catch {
		return undefined;
	}
}

/** ctx.model 在 stale ctx 上也可能抛，一律走这里取。 */
function readModel(
	source: StatuslineSource,
): { id?: string; contextWindow?: number } | undefined {
	try {
		return source.model;
	} catch {
		return undefined;
	}
}

const ANSI_PATTERN = /\u001b\[[0-9;]*m/;

function hasAnsi(value: string): boolean {
	return ANSI_PATTERN.test(value);
}

function dim(theme: StatuslineTheme, text: string): string {
	return theme.fg("dim", text);
}
