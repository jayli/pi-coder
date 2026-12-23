/**
 * background-tasks/status.ts — statusline 底部任务 dock 行的纯格式化层。
 *
 * 不 import pi / pi-tui —— 颜色由主题的 `fg(slot, text)` 注入，`node --test` 能直接
 * 断言每条文案与色槽。与 `plan-mode/render.ts` 同形。
 *
 * ## 行形态（用户 2026-09-29 定的排版）
 *
 *   ⚙ bg_1 running 12s · npm run test --silent…
 *
 * 图标 dim（U+2699，实测 pi-tui `visibleWidth` = 1 列，不加 VS16）、id `accent`、
 * 状态词按结局着色（running → warning；exit 0 → success；非 0 / killed → error）、
 * 时长 muted、命令 dim。**命令恒在行尾**：这里只按 `STATUS_COMMAND_MAX` 粗截一刀，
 * 最终按终端宽度收口的是 statusline 扩展的 `truncateToWidth` —— 所以 id / 状态 / 时长
 * 永远看得见，超宽只截命令。
 *
 * ## 恒为一行（没有第二行）
 *
 * 曾经在「本轮已结束（`agent_settled`）而任务还在跑」时补第二行 `└ Task is still running`。
 * **用户 2026-12-13 去掉**：dock 行本身已经写着 `running` 与实时时长，那句提示是复述。
 * 现在状态文案与轮次状态无关，`formatBackgroundStatus` 只吐一行、不含换行。
 *
 * ## 显示哪个任务
 *
 * 永远一行：优先最新启动（startedAt 最大）的 **running** 任务；没有 running 时显示
 * 最新一个尚在驻留窗口（`TERMINAL_LINGER_MS`）内的终态任务。同类里其余的任务折叠成
 * 行尾的 `(+N)`。终态行由 `index.ts` 的秒级 tick 在驻留窗口过后自动清掉。
 *
 * ## 与 statusline 扩展的关系
 *
 * `STATUS_KEY` 是保留键：`index.ts` 用 `ctx.ui.setStatus(STATUS_KEY, …)` 发布，
 * `statusline/line.ts` 的 `composeFooterLines` 把这个键从**第二行**里摘出来、接在第二行尾巴上
 * （`<状态区> | ⚙ bg_1 running 12s · <命令>`，用户 2026-12-05 定；段间分隔符
 * 2026-12-13 从 `·` 改成竖线）—— 既不占 5 条 status 的
 * 预算，也不再自己占一行。有它的时候 `rewind` 的 `◆ N checkpoints` 与 `connect` 的 `→ <peer>`
 * 一起让位（两个键都在 line.ts 那边 import）。line.ts 直接 import 这里的常量，两份字面量永不漂移（与 plan-mode 的
 * `STATUS_KEY` 同一套跨目录 import 取舍）。
 */

import { formatElapsed, truncateCommand, type TaskStatus } from "./registry.ts";

/** statusline 侧的保留 status key（`index.ts` 发布、`statusline/line.ts` 接在第二行尾）。 */
export const STATUS_KEY = "background-tasks";

/** 终态任务的行在消失前驻留多久。`PI_BACKGROUND_TASKS_DOCK_LINGER_MS` 可覆盖（测试加速用）。 */
export const TERMINAL_LINGER_MS = 10_000;

/** dock 行里命令的粗截上限；终端宽度收口在 statusline 侧。与终态通知里展示的命令同长。 */
export const STATUS_COMMAND_MAX = 120;

/** 秒级刷新周期：运行时长每秒跳一次（弹窗期间由 index.ts 冻结）。 */
export const DOCK_TICK_MS = 1_000;

/**
 * ⚙ U+2699 GEAR。实测 pi-tui `visibleWidth` = 1 列（不是 RGI emoji，不走 2 列的
 * emoji 口径，也不需要 VS16）。源码里写转义、测试按码位钉死，防近形字符替换。
 */
export const DOCK_ICON = "\u2699";

/** 渲染 dock 行需要的任务最小面（registry 的 `BackgroundTask` 结构兼容）。 */
export interface BackgroundStatusTask {
	id: string;
	command: string;
	status: TaskStatus;
	startedAt: number;
	endedAt: number | undefined;
	exitCode: number | undefined;
	signal: string | undefined;
}

export interface BackgroundStatusTheme {
	fg(color: string, text: string): string;
}

/**
 * 状态词与色槽：running 橙、exit 0 绿、非 0 / killed / 带信号退出 红。
 *
 * 导出给 `table.ts` 复用（用户 2026-10-16 定：总览表不新造词汇）。参数收窄到只读这三个
 * 字段，所以 dock 行与总览表的状态词永远不会漂移。
 */
export function statusWord(task: {
	status: TaskStatus;
	exitCode: number | undefined;
	signal: string | undefined;
}): { word: string; slot: string } {
	if (task.status === "running") return { word: "running", slot: "warning" };
	if (task.status === "killed") return { word: "killed", slot: "error" };
	if (task.exitCode === 0) return { word: "exit 0", slot: "success" };
	return { word: `exit=${task.exitCode ?? task.signal ?? "?"}`, slot: "error" };
}

/**
 * dock 行文案；没有任何该显示的任务时返回 `undefined`（index.ts 据此清键停表）。
 *
 * 选取规则：有 running 只看 running（最新一个，其余 `(+N)`）；否则看驻留窗口内的
 * 终态任务（同规则）。`(+N)` 放在命令**之前**：dock 行超宽时只有行尾的命令会被
 * 终端宽度截掉，计数放前面才能永远看得见。`lingerMs` 由调用方注入（index.ts 读 env），
 * 默认 10s。
 *
 * 恒为**单行**、不含换行（第二行的结轮提示 2026-12-13 已去掉）。
 */
export function formatBackgroundStatus(
	theme: BackgroundStatusTheme,
	tasks: readonly BackgroundStatusTask[],
	now: number,
	lingerMs: number = TERMINAL_LINGER_MS,
): string | undefined {
	const running = tasks.filter((task) => task.status === "running");
	const lingering = tasks.filter(
		(task) => task.status !== "running" && (task.endedAt ?? now) >= now - lingerMs,
	);
	const pool = running.length > 0 ? running : lingering;
	if (pool.length === 0) return undefined;

	// 最新启动的赢；startedAt 相同时取数组靠后的（registry 按启动顺序插入）。
	let pick = pool[0]!;
	for (const task of pool) {
		if (task.startedAt >= pick.startedAt) pick = task;
	}
	const extra = pool.length - 1;

	const { word, slot } = statusWord(pick);
	const elapsedMs = (pick.endedAt ?? now) - pick.startedAt;
	// `(+N)` 在命令之前：超宽时只有行尾的命令被截，计数永远看得见。
	const parts = [
		theme.fg("dim", DOCK_ICON),
		theme.fg("accent", pick.id),
		theme.fg(slot, word),
		theme.fg("muted", formatElapsed(elapsedMs)),
	];
	if (extra > 0) parts.push(theme.fg("muted", `(+${extra})`));
	parts.push(theme.fg("dim", "\u00b7"));
	parts.push(theme.fg("dim", truncateCommand(pick.command, STATUS_COMMAND_MAX)));
	return parts.join(" ");
}
