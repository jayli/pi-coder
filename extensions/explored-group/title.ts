/**
 * explored-group / title —— 组头括号里的计数文字（用户 2026-12-14 定）。
 *
 * `Explored` 与 `Bash` 共用同一套分段逻辑（实现在这里），只有名词不同：
 *
 *     • Explored (6 actions • 6 success)
 *     • Bash (4 tool calls • 3 success 1 failure)
 *     • Explored (2 actions • 1 success • 1 running)
 *
 * ## 分段规则（与 Bash 组逐字同构）
 *
 * - 每个分段前面都用 ` • `，**唯一例外**是 `failure` 紧跟在 `success` 后面时用一个空格
 *   （同一个“结局”视觉组的两个数字）；没有 `success` 时它回到 ` • `。
 * - 左右括号各自是一段 `muted`：收尾的 `)` 不跟着最后一段（success 绿 / failure 黄）变色，
 *   与开头的 `(` 同色（用户 2026-12-14 定）。
 * - 0 的分段整段不写（全成功不写 `0 failure`）。
 * - `success` 恒为单数形式；名词（actions / tool calls）与 `failure` 按 1 分单复数；
 *   `running` 不区分。
 * - 负数 / 非有限值归 0，小数向下取整。
 * - 返回**分段**（含各自的前导分隔符）而不是整串：成功段 `toolDiffAdded`（绿）、
 *   失败段 `warning`（黄）、其余 `muted`，渲染层逐段上色。
 *
 * 纯函数、零 pi 依赖，`node --test` 能直跑。
 */

/** 一个分组此刻的计数快照。 */
export interface GroupCounts {
	/** 成员总数。 */
	total: number;
	/** 已成功结束的成员数。 */
	ok: number;
	/** 已失败 / 中止的成员数。 */
	error: number;
	/** 还在跑（或还没出结果）的成员数。 */
	running: number;
}

/** 主题色槽 —— 只有这三种：成功绿、失败黄、其余压暗。 */
export type HeaderSlot = "muted" | "toolDiffAdded" | "warning";

export interface HeaderSegment {
	/** **含自己的前导分隔符**（` (`, ` • `, ` `），拼起来就是括号内全文。 */
	text: string;
	slot: HeaderSlot;
}

/** 计数字后面的名词（按单复数给出两种写法）。 */
export interface HeaderNoun {
	singular: string;
	plural: string;
}

export const ACTION_NOUN: HeaderNoun = { singular: "action", plural: "actions" };

/** 计数归一：负数 / 非有限值 → 0，小数向下取整。 */
function normalize(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.max(0, Math.floor(value));
}

function nounFor(count: number, noun: HeaderNoun): string {
	return count === 1 ? noun.singular : noun.plural;
}

/**
 * 计数 → 组头分段。顺序固定：总数 → 成功 → 失败 → 在跑，末尾再单独一段 `)`（`muted`）。
 */
export function groupHeaderSegments(counts: GroupCounts, noun: HeaderNoun): HeaderSegment[] {
	const total = normalize(counts.total);
	const ok = normalize(counts.ok);
	const error = normalize(counts.error);
	const running = normalize(counts.running);

	const segments: HeaderSegment[] = [
		{ text: ` (${total} ${nounFor(total, noun)}`, slot: "muted" },
	];
	if (ok > 0) segments.push({ text: ` • ${ok} success`, slot: "toolDiffAdded" });
	// 失败段紧跟在成功段后面时只隔一个空格（同一个“结局”视觉组）；没有成功段时回到 ` • `。
	if (error > 0) {
		segments.push({
			text: `${ok > 0 ? " " : " • "}${error} failure${error === 1 ? "" : "s"}`,
			slot: "warning",
		});
	}
	if (running > 0) segments.push({ text: ` • ${running} running`, slot: "muted" });

	// 右括号单独一段 `muted`：不跟着最后一段（success 绿 / failure 黄）变色，与左括号同色。
	segments.push({ text: ")", slot: "muted" });
	return segments;
}

/** 完整组头文字（含标题，不含圆点）—— 供测试与断言用。 */
export function groupHeaderText(title: string, counts: GroupCounts, noun: HeaderNoun): string {
	return `${title}${groupHeaderSegments(counts, noun)
		.map((segment) => segment.text)
		.join("")}`;
}

/** `Explored` 组头的分段（名词固定为 action(s)）。 */
export function exploredHeaderSegments(counts: GroupCounts): HeaderSegment[] {
	return groupHeaderSegments(counts, ACTION_NOUN);
}

/** 组头尾巴：` ▸ N lines`（整段 muted；单数 line；非法值归 0）。 */
export function exploredResultsSegment(lines: number): HeaderSegment {
	const value = normalize(lines);
	return { text: ` ▸ ${value} ${value === 1 ? "line" : "lines"}`, slot: "muted" };
}

/**
 * 尾巴放得进整行才要：`▸ N lines` 只在 `• Explored` + 计数 + 尾巴 ≤ `width` 时返回，
 * 否则 `null`（不画尾巴 —— 计数比尾巴重要，先牺牲它）。
 *
 * 宽度量度由调用方注入（渲染侧传 pi-tui 的 `visibleWidth`），这里只量**纯文本**
 * （圆点 + 标题 + 分段），上色后的 ANSI 不参与。计数本体在极窄终端仍可能放不下 ——
 * 那一步由渲染层用 `truncateToWidth` 兜底整行（pi-tui 对宽于终端的行直接抛错杀进程）。
 */
export function exploredResultsSegmentIfFits(
	counts: GroupCounts,
	resultLines: number | undefined,
	width: number,
	widthOf: (text: string) => number,
): HeaderSegment | null {
	if (resultLines === undefined) return null;
	const tail = exploredResultsSegment(resultLines);
	// 与渲染出来的行同形：圆点 + 空格 + 标题 + 计数分段（不含尾巴）
	const line = `• ${exploredHeaderText(counts)}`;
	if (widthOf(line) + widthOf(tail.text) > width) return null;
	return tail;
}

/** 完整的 `Explored` 组头文字（含标题，不含圆点）；给了 resultLines 就拼上结果行数尾巴。 */
export function exploredHeaderText(counts: GroupCounts, resultLines?: number): string {
	const segments = exploredHeaderSegments(counts);
	if (resultLines !== undefined) segments.push(exploredResultsSegment(resultLines));
	return `Explored${segments.map((segment) => segment.text).join("")}`;
}
