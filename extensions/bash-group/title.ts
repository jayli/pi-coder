/**
 * bash-group / title —— 组头那行括号里的计数文字。
 *
 * 目标形态（用户 2026-12-13 定）：
 *
 *     • Bash (4 tool calls • 3 success 1 failure)
 *     • Bash (1 tool call • 1 success)
 *     • Bash (2 tool calls • 1 success • 1 running)
 *
 * 分段逻辑与 `Explored` 共用同一份实现 —— 在 `../explored-group/title.ts`
 *（`groupHeaderSegments` / `groupHeaderText` 的参数化版本）。这里只把标题与名词
 *（`tool call(s)`）固定下来，保住 Bash 侧原有的导出 API。
 *
 * 分隔符规律、0 的分段不写、单复数、非法计数归一都在共享实现里（与该文件头的历史说明一致）：
 * 每个分段前面都用 ` • `，唯一的例外是 `failure` 紧跟在 `success` 后面时用一个空格；
 * 成功段 `toolDiffAdded`（绿）、失败段 `warning`（黄）、其余 `muted`。
 *
 * 纯函数、零 pi 依赖，`node --test` 能直跑（与 `group.ts` 同一约定）。
 */

import {
	groupHeaderSegments as buildSegments,
	groupHeaderText as buildText,
	type GroupCounts,
	type HeaderNoun,
	type HeaderSegment,
	type HeaderSlot,
} from "../explored-group/title.ts";

export type { GroupCounts, HeaderNoun, HeaderSegment, HeaderSlot } from "../explored-group/title.ts";

const BASH_NOUN: HeaderNoun = { singular: "tool call", plural: "tool calls" };

/**
 * 计数 → 组头分段。顺序固定：总数 → 成功 → 失败 → 在跑；**最后一段**带 `)`。
 */
export function groupHeaderSegments(counts: GroupCounts): HeaderSegment[] {
	return buildSegments(counts, BASH_NOUN);
}

/** 完整的组头（含 `Bash`，不含圆点）—— 供测试与断言用。 */
export function groupHeaderText(counts: GroupCounts): string {
	return buildText("Bash", counts, BASH_NOUN);
}
