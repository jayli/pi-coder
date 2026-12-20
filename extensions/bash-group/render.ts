/**
 * bash-group / render —— `Bash` 分组的画法：组头两行封顶。
 *
 * 目标形态（用户 2026-12-13 定）：
 *
 *     • Bash (4 tool calls • 3 success 1 failure)
 *       └ Run cd /Users/example/jayli/litellm-any && git commit -m "feat(pi): 后台任务 dock…
 *
 * ## 恒为两行
 *
 * 这是整个特性的全部价值：连续 N 条 bash 在屏幕上的高度**与 N 无关**。组头一行 +
 * 正文一行，新命令到了就**替换**正文那一行。所以这里**没有** `Explored` 那套
 * `GROUP_MAX_ROWS` / `… +N` —— 行数上限在结构上就不需要。
 *
 * ## 正文只显示**最新一条已吐完参数**的成员
 *
 * 正在流式到达的那条不进正文（不拿半截命令当正文），但它已经在组头的 `running` 里被数着。
 * 「已吐完参数」由 `group.ts` 的 `readyIds` 判定，见 `latestReadyMember`。
 *
 * ## 一个成员都没 ready 时连组头都不画
 *
 * 与 `Explored` 同一条约定（用户 2026-10-07 定）：宁可一帧都不出，也不先冒一个空壳
 * `• Bash` 再等正文长出来。
 *
 * ## 展开态（ctrl+o）返回空
 *
 * 组头消失，每个成员由各自的 `renderCall` / `renderResult` 恢复成完整块（命令 + 输出预览 +
 * `Took`）—— 接线在 `bash-command-collapse.ts`，那里判 `context.expanded`。这是「折叠只是
 * 默认视图」的既有出口，与 `Explored` / `background-tasks` 一致。
 *
 * ## 列位表（与 `Explored` / bash 命令行同一张）
 *
 * ```text
 * 列 0    列 2            列 4
 * •       Bash (...)      ← 组头顶格
 *         └               Run …     ← 正文：2 列缩进 + `└ ` + 正文
 * ```
 *
 * 所以正文的宽度预算是 `width - 4`（左边距 2 + `└ ` 2），那个扣减在 `line.ts` 的
 * `renderBashBody` 里做，这里只把整宽传下去。
 *
 * ## 组头末尾的离线摘要（2026-12-15 定）
 *
 * `• Bash (1 tool call • 1 success) ▸ Run tests` —— `)` 后面接最近一条已就绪命令的
 * 一句话英文摘要（`summary.ts`，纯模板、不调模型），行宽不够时截尾补 `…`；` ▸ ` 走 `dim`，
 * 摘要走 `muted`。组里有多个成员时取**最新已就绪**的那条（与正文最后一行同向）。
 */

import {
	countsFor,
	groupOfBash,
	isMemberReady,
	latestReadyMember,
	argsOf,
	type BashGroup,
} from "./group.ts";
import { commandOf, renderBashBody, truncateToWidth, visibleLength } from "./line.ts";
import { summarizeBashCommand } from "./summary.ts";
import { groupHeaderSegments, groupHeaderText, type GroupCounts, type HeaderSegment } from "./title.ts";

/** `• Bash` 的可见宽度（圆点 1 + 空格 1 + `Bash` 4）。 */
const BULLET_TITLE_WIDTH = 6;

/**
 * 计数分段按可见宽度截断（纯文本上截，之后再上色）。
 *
 * 只有 `width` 给了、且计数本体确实宽过终端时才走到：12 条 bash 的
 * `• Bash (12 tool calls • 11 success 1 failure • 1 running)` 就 57 列 —— pi-tui
 * 对宽过终端的行直接抛错杀进程（2026-12-20 `Explored` 组头 58 列在 50 列终端实测崩溃），
 * 摘要那层已经让过位，计数本体也得有兜底。
 */
function truncateSegments(segments: HeaderSegment[], budget: number): HeaderSegment[] {
	const out: HeaderSegment[] = [];
	let remaining = budget;
	for (const segment of segments) {
		if (remaining <= 0) break;
		const w = visibleLength(segment.text);
		if (w <= remaining) {
			out.push(segment);
			remaining -= w;
			continue;
		}
		const clipped = truncateToWidth(segment.text, remaining);
		if (clipped !== "") out.push({ text: clipped, slot: segment.slot });
		break;
	}
	return out;
}

/** 一个什么都不画的组件（被折叠的成员块、以及展开态的组头都用它）。 */
export const EMPTY_COMPONENT = {
	render(): string[] {
		return [];
	},
	invalidate(): void {},
};

/** 组头那一行：固定白圆点 + 加粗的 `Bash` + 分段上色的计数 + 可选的摘要后缀。 */
export function renderHeader(theme: any, counts: GroupCounts, summary?: string, width?: number): string {
	// 圆点用 `text` 槽（**固定白色**，用户 2026-12-13 定：不随成败变色），后面补一个
	// 前景复位，颜色不会洇到 `Bash` 上 —— 与 `Explored` / bash 命令行同一手法。
	const dot = `${theme.getFgAnsi("text")}\u2022\u001b[39m`;
	const title = theme.fg("toolTitle", theme.bold("Bash"));
	const fullText = `• ${groupHeaderText(counts)}`;
	const overflow = width !== undefined && visibleLength(fullText) > width;
	const segments = overflow
		? truncateSegments(groupHeaderSegments(counts), Math.max(0, width - BULLET_TITLE_WIDTH))
		: groupHeaderSegments(counts);
	const rest = segments
		.map((segment) => theme.fg(segment.slot, segment.text))
		.join("");
	// 计数本体都放不下时摘要必然也放不下（renderHeaderSummary 的 budget <= 0），不再调它。
	return `${dot} ${title}${rest}${overflow ? "" : renderHeaderSummary(theme, counts, summary, width)}`;
}

/** 摘要右端与终端右缘的最小留白（用户 2026-12-15 定：至少 3 列，不顶格）。 */
export const SUMMARY_RIGHT_MARGIN = 3;

/** 组头末尾的 ` ▸ 摘要`：超 `width` 时截摘要尾部补 `…`，放不下连 ` ▸ ` 都不画；右端至少留 3 列。 */
function renderHeaderSummary(theme: any, counts: GroupCounts, summary: string | undefined, width: number | undefined): string {
	const text = summary?.trim();
	if (!text) return "";
	const separator = " \u25b8 ";
	const headerWidth = visibleLength(`\u2022 ${groupHeaderText(counts)}`);
	const budget = width === undefined
		? Number.POSITIVE_INFINITY
		: width - headerWidth - visibleLength(separator) - SUMMARY_RIGHT_MARGIN;
	if (budget <= 0) return "";
	const shown = Number.isFinite(budget) ? truncateToWidth(text, budget) : text;
	if (!shown) return "";
	return `${theme.fg("dim", separator)}${theme.fg("muted", shown)}`;
}

/** 正文最多画几行命令（用户 2026-12-13 定：超过五行就藏最早的几条）。 */
export const MAX_BODY_ROWS = 5;

/**
 * 正文要画哪些成员（**按调用顺序正序**，不是只有最新那条）。
 *
 * 用户 2026-12-13 实测反馈：「多个连续的 bash 执行往往比较快，瞬间完成 —— 上一行被下一行
 * 冲掉，用户感觉不到执行了多条命令；有命令被冲掉后就直接不显示了，信息缺失」。所以改成与
 * `Explored` 同一个模式：**向下累加**，新命令追加在后面。
 *
 * 超过 `MAX_BODY_ROWS` 时**保留最新的 N 条**（最早的藏起来）—— 新命令永远看得见，被藏的
 * 是「已经翻上去的」那部分，而屏幕下方的滚动本身就是这个方向。
 *
 * 未就绪的成员不画（不能拿半截命令当正文，口径与改这条之前一致）。
 */
export function bodyMembers(group: BashGroup): string[] {
	const ready = group.members.filter((id) => isMemberReady(id));
	return ready.length > MAX_BODY_ROWS ? ready.slice(ready.length - MAX_BODY_ROWS) : ready;
}

/**
 * 被藏起来的命令条数（0 = 全部都在画）。
 *
 * 非零时组头下面先画一行 `  └ … +N`，再画保留下来的那几行 —— 用户给的样例：
 *
 *     • Bash (2 tool calls • 2 success)
 *       └ … +1
 *         Run command 2
 *
 * 与 `Explored` 的 `… +N` 同一个含义：告诉你上面还有 N 条没显示。
 */
export function hiddenBodyCount(group: BashGroup): number {
	const ready = group.members.filter((id) => isMemberReady(id));
	return Math.max(0, ready.length - MAX_BODY_ROWS);
}

/** 正文那一行：`  ` + `└ `（`dim`）+ 命令（委托 `line.ts`）。 */
export function renderBody(theme: any, args: unknown, width: number, corner = "└ "): string {
	return renderBashBody(theme, args, width, corner);
}

/** 续行的前缀：两个空格占住 `└ ` 的位置，命令文字对齐到同一列。 */
const BODY_CONTINUATION = "  ";

/** `… +N` 那一行：`  ` + `└ `（`dim`）+ `… +N`（`muted`）。 */
export function renderHiddenHint(theme: any, hidden: number): string {
	const corner = theme.fg("dim", "└ ");
	return `  ${corner}${theme.fg("muted", `… +${hidden}`)}`;
}

/**
 * 分组树的组件。
 *
 * 每帧按当前状态重算（行列表极短，纯字符串拼接），所以成员增减、状态变化、正文增加
 * 都立刻可见 —— 缓存反而要多一套失效逻辑，不值得。
 *
 * 正文**向下累加**（用户 2026-12-13 定，见 `bodyMembers`）：每条已就绪的命令占一行，
 * 超过 `MAX_BODY_ROWS` 时藏最早的、并在最前面画一行 `… +N`。
 */
export function createBashGroupTree(options: { groupId: string; theme: any; expanded: boolean }) {
	return {
		render(width: number): string[] {
			// 展开态：组头消失，成员各自渲染。
			if (options.expanded) return [];
			const group: BashGroup | undefined = groupOfBash(options.groupId);
			if (!group || group.members.length === 0) return [];
			// 一个成员都没吐完参数 → 组头也不画（避免空壳）。
			if (!group.members.some((id) => isMemberReady(id))) return [];
			const theme = options.theme;
			const latestId = latestReadyMember(group);
			const latestCommand = latestId === undefined ? undefined : commandOf(argsOf(latestId));
			const summary = latestCommand ? summarizeBashCommand(latestCommand) : undefined;
			const lines: string[] = [renderHeader(theme, countsFor(group), summary, width)];
			const hidden = hiddenBodyCount(group);
			// `… +N` 占住树角的那个位置，所以它之后的正文行一律用缩进（不再有第二个 `└ `）。
			if (hidden > 0) lines.push(renderHiddenHint(theme, hidden));
			let drawn = 0;
			for (const id of bodyMembers(group)) {
				const corner = hidden === 0 && drawn === 0 ? "└ " : BODY_CONTINUATION;
				const body = renderBody(theme, argsOf(id), width, corner);
				if (body === "") continue;
				lines.push(body);
				drawn += 1;
			}
			return lines;
		},
		invalidate(): void {},
	};
}
