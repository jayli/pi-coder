/**
 * light.ts — Think 行上那道「自左向右扫过的灯光」。
 *
 * 用户 2026-12-08 定：`/thinkflow off` 的行行模式**去掉**淡出 / 淡入两拍过渡（改成硬切），
 * 换成一整行压暗 + 一道灯光从左扫到右。带宽是 spinner 文案那道影子
 * （`working-indicator/label-shadow.ts`：6 列宽）的**四倍**（24 列，2026-12-08 晚用户要求「宽度再增加两倍」）；速度经两次「再快一倍」
 * 定在 **160 列/秒**（影子的八倍），间隔按用户的「现在的间隔太短，两秒一次」定在 **2000ms**。
 * 光斑边缘不是硬边：带内亮度从暗色连续爬到峰值，所以最外那几个字符是**渐暗 / 渐亮**的过渡
 * （用户 2026-12-08 追加要求，与影子的软边同一个意思）。
 *
 * ## 为什么上色必须在**渲染之后**做
 *
 * 实测（2026-12-08，真 pi-tui `Markdown` + 真 marked）：往 markdown 源里逐段插颜色转义会**打断
 * marked 的 inline 配对** —— `**粗体**` 只剩 `粗体**`、`_下划线_` / `~~删除~~` 原样漏出、
 * `<http://…>` 不再变成自动链接。转义序列在 marked 眼里只是普通字符，正好落在 `**` / `_` / `~~`
 * 的中间。所以本模块只提供**纯逻辑**（哪一列被照多亮），上色由调用方在 `Markdown.render()` 的
 * 输出行上做 —— 见 `thinking-collapse.ts` 里对 `Markdown.prototype.render` 的那一层包壳。
 *
 * ## 时间轴（`lightCenterAt` / `lightSchedule`）
 *
 * 一趟扫过 = 光斑从行左边缘外飞进来、匀速穿过整行、从右边缘外飞出去；之后**静止等到下一趟**
 * （`periodMs`，默认 2s，用户 2026-12-08 定）—— 与 `working-indicator` 那道影子的节奏一致：
 * 扫一趟、停住、两秒后再扫。
 * **位置只由时间决定，与内容宽度无关** —— 这是「行发生切换后扫过位置依旧保持」的实现基础：
 * 换行那一帧只要给同一个 `elapsedMs`，光斑就还在原来那一列（用户 2026-12-08 定）。
 *
 * 周期**固定**（`periodMs`）而不是按行宽算：按行宽算出的周期在宽终端上拉得很长、在窄终端上
 * 连成一串（原先就是这样：整行扫完立刻重来，所以看着一刻不停）。用户要的只是「两秒一次」这个
 * 节奏，所以周期与行宽解耦。
 *
 * `lightSchedule` 同时给出「灯还在不在这一行上」与「下一帧该在多少毫秒后」：静止段用后者排
 * 一个长定时器，不空转推帧（与 `label-shadow.ts` 的 `shadowSchedule` 同一套做法）。
 *
 * ## 形状（`lightStrengthAt`）
 *
 * 升余弦：中心 1，两侧各 `bandColumns / 2` 处平滑降到 0（不是硬边的一格亮 —— 硬边看着像选中了
 * 一段字符）。强度按 `LIGHT_LEVELS` 量化，同强度的字符合成一段，一帧只多出几个 ANSI 前缀。
 *
 * **强度 0 不是「不上色」，是「最暗」**：整行常态就是压暗的，灯光是把一段字符从暗色连续提亮到
 * 峰值（颜色怎么混见 `light-render.ts` 的 `createLightPaint`）。于是光斑边缘那几个字符是**渐亮**
 * 的（与 `working-indicator` 影子边缘的过渡同理），不会在带子边界上留一道硬台阶。
 *
 * ## 为什么按字符中心算距离
 *
 * 宽度函数是注入的（真实现是 pi-tui 的 `visibleWidth`）。用字符自己的可见中心
 * `col + width / 2` 去比距离，宽字符（CJK）也是「整格一起亮」，不会半个字亮半个字暗。
 *
 * ## 标记（`encodeLightMark` / `decodeLightMark`）
 *
 * 出口行尾巴上挂一个**零宽 APC 序列**，记下「这一行该按多宽扫」。pi 的 Markdown 组件在
 * `render()` 里认它、剥掉它、按它算周期，然后交给本模块分段上色。它不含 `@` / `]` / `[` / `(`，
 * 所以 marked 的任何 inline 规则都吃不到它；APC 终端忽略、pi-tui `visibleWidth` 跳过 ⇒ 0 列。
 */

import type { WidthFn } from "./window.ts";

/** 光斑的时间轴与形状参数。 */
export interface LightTiming {
	/** 两次扫过之间的间隔（毫秒，含「灯已经飞出这一行」的静止段）。 */
	periodMs: number;
	/** 光斑飞行的速度（可见列 / 秒）—— 与行宽无关。 */
	columnsPerSecond: number;
	/** 光斑带的总宽度（可见列）：中心最亮，两侧渐隐到暗色。 */
	bandColumns: number;
}

/**
 * 默认值：**两秒一趟**、**160 列/秒**、24 列宽。
 *
 * 带宽 24 列 = `working-indicator` 那道影子（6 列）的四倍：用户 2026-12-08 先定 12 列（影子的两倍，
 * 实测「宽度没问题」），同日再要求「宽度再增加两倍」⇒ 12 × 2 = 24。
 * 速度：40 → 80 → **160 列/秒**，两次都是用户同日嫌慢要求「再快一倍」。
 * 间隔 2s 也是用户同日定的：原先「扫完整行立刻重来」在宽终端上也只要一两秒就一轮，看着一刻不停；
 * 现在固定两秒一趟，扫完之后静止到下一次（与影子「两秒一趟」的观感一致）。
 */
export const DEFAULT_LIGHT_TIMING: LightTiming = {
	periodMs: 2_000,
	columnsPerSecond: 160,
	bandColumns: 24,
};

/**
 * 强度量化档数。
 *
 * 每档 = 从暗色到峰值的一步，默认 16 档 ⇒ 一步 6.25%：终端里看不出台阶，而一帧的 ANSI 段数
 * 本来就被「一段同强度文字」合并到最多「光斑宽度 + 2」个，档位再密也不多花转义。
 */
export const LIGHT_LEVELS = 16;

/** 上色接口：真实现由调用方给（从主题色连续混向白），单测里给假实现。 */
export interface LightPaint {
	/** 最暗那一档（常态段，即灯没照到的文字）。 */
	dimOpen(): string;
	dimClose: string;
	/** 提亮段的开 / 闭转义，`strength` 是量化后的档位（`0 < strength <= 1`，越大越亮）。 */
	litOpen(strength: number): string;
	litClose: string;
}

/** 行里的一段同强度文字（相邻同强度的字符已经合并）。 */
export interface LightSegment {
	text: string;
	/** 已经量化过的亮度档；`0` = 最暗（不是「没颜色」），`1` = 峰值。 */
	strength: number;
}

/** 非有限 / 越界的参数一律夹回可用范围（env 解析出来的数可能是 NaN）。 */
export function normalizeLightTiming(timing: Partial<LightTiming> = {}): LightTiming {
	const number = (value: number | undefined, fallback: number, min: number, max: number): number => {
		if (value === undefined || !Number.isFinite(value)) return fallback;
		return Math.min(max, Math.max(min, value));
	};
	return {
		periodMs: number(timing.periodMs, DEFAULT_LIGHT_TIMING.periodMs, 200, 60_000),
		columnsPerSecond: number(timing.columnsPerSecond, DEFAULT_LIGHT_TIMING.columnsPerSecond, 1, 4_000),
		bandColumns: number(timing.bandColumns, DEFAULT_LIGHT_TIMING.bandColumns, 1, 800),
	};
}

/** 扫描宽度（列）的下限：窄到光斑比行还宽时也按这个算，免得周期趋近 0。 */
const MIN_SWEEP_COLS = 1;

/** 把毫秒取模到 `[0, periodMs)`；非有限值当 0（坏时间戳不许抛穿渲染路径）。 */
function wrapElapsed(elapsedMs: number, periodMs: number): number {
	if (!Number.isFinite(elapsedMs) || !(periodMs > 0)) return 0;
	return ((elapsedMs % periodMs) + periodMs) % periodMs;
}

/**
 * 某一时刻光斑的中心列（可能是负数 = 还在行左边外面）。
 *
 * **位置只由时间决定**（与行宽无关）—— 这是「换行后扫过位置依旧保持」的实现基础。
 * 起点是「带子刚好贴在行左边缘」（中心 = `−半宽 + 0.5`，`+0.5` 让中心对得上首字符的可见中心），
 * 之后按 `columnsPerSecond` 匀速右移；`elapsedMs` 先按 `periodMs` 取模，所以每两秒重新从左开始。
 */
export function lightCenterAt(elapsedMs: number, timing: Partial<LightTiming> = {}): number {
	const t = normalizeLightTiming(timing);
	const elapsed = wrapElapsed(elapsedMs, t.periodMs);
	return -t.bandColumns / 2 + 0.5 + (elapsed / 1000) * t.columnsPerSecond;
}

/** `lightSchedule` 的结果。 */
export interface LightSchedule {
	/** 光斑中心列；`null` = 这一趟对这个行已经结束（静止段，画面上没有光斑）。 */
	center: number | null;
	/** 多少毫秒后渲染结果会变（下一列，或静止段的开始 / 结束）。 */
	nextChangeMs: number;
}

/**
 * 某一时刻光斑的位置 + 下一帧的延时。
 *
 * `sweepCols` 是这一行的可见宽度，**只影响「看不看得见」，不影响位置**（位置来自时间）。
 * 两种结果：
 *   - 带子还在这一行身上（或正从左边飞进来）：`center` 是具体列，`nextChangeMs` = 走到下一列的时间；
 *   - 带子的**尾边**已经过了行右边界：`center = null`，`nextChangeMs` = 本趟还剩多少（到下一趟开始）。
 *     这一帧不画光斑（整行就是暗色），并且一直不画到周期到点 —— 这就是用户要的「两秒一趟」。
 *
 * 行比「一趟能飞的距离」还长时（默认 2s × 160 列/秒 = 320 列）一趟扫不完：周期到点时带子直接
 * 回到左边重来。恒速与「两秒一趟」只能二选一，选后者（与 `label-shadow.ts` 同一取舍）。
 */
export function lightSchedule(
	elapsedMs: number,
	sweepCols: number,
	timing: Partial<LightTiming> = {},
): LightSchedule {
	const t = normalizeLightTiming(timing);
	const elapsed = wrapElapsed(elapsedMs, t.periodMs);
	const center = lightCenterAt(elapsed, t);
	const cols = Number.isFinite(sweepCols) ? Math.max(0, Math.floor(sweepCols)) : 0;
	if (center - t.bandColumns / 2 >= cols) {
		return { center: null, nextChangeMs: Math.max(1, t.periodMs - elapsed) };
	}
	const stepMs = 1000 / t.columnsPerSecond;
	return { center, nextChangeMs: Math.max(1, Math.ceil(stepMs - (elapsed % stepMs))) };
}

/** 某一列离光斑中心 `column` 的亮度：中心 1，带子边缘 0（升余弦，软边）。
 *
 * 返回值是**归一化亮度**，不是「要不要上色」：0 就是不带光的那一档（`paint.dimOpen()`），
 * 中间值由 `createLightPaint` 连续混向白 —— 带子边缘那几个字符因此是渐亮的（用户 2026-12-08 定）。
 */
export function lightStrengthAt(column: number, center: number, bandColumns: number): number {
	const half = Math.max(0.5, bandColumns / 2);
	const distance = Math.abs(column - center);
	if (distance >= half) return 0;
	return 0.5 * (1 + Math.cos((Math.PI * distance) / half));
}

/** 量化到 `LIGHT_LEVELS` 档。 */
function quantizeStrength(raw: number): number {
	const clamped = Math.min(1, Math.max(0, raw));
	return Math.round(clamped * LIGHT_LEVELS) / LIGHT_LEVELS;
}

/** 从 `pos` 开始的 ANSI / OSC / APC 转义序列长度，不是序列则返回 0。 */
function escapeLength(text: string, pos: number): number {
	if (text.charCodeAt(pos) !== 0x1b) return 0;
	const rest = text.slice(pos);
	const match = /^(\u001b\[[0-9;]*[a-zA-Z]|\u001b[\]_][^\u0007\u001b]*(?:\u0007|\u001b\\))/.exec(rest);
	return match ? match[0].length : 0;
}

/**
 * 把一行切成「同强度连续段」。
 *
 * `center === null`（光斑整块不在这行上：还在左边外面 / 这一趟已经飞过去）时全线强度为 0 ——
 * 也就是整行压暗的那一帧，**不是不上色**。静止段的每一帧都是同一个字符串（`paintLight` 的
 * 输出与时间无关），所以不会造成无谓重绘。
 *
 * 转义序列整条留在当前段里，既不参与列计算、也不被拆开（拆开就会在屏幕上漏出 `38;2;…m` 残尾）。
 */
export function lightSegments(
	line: string,
	center: number | null,
	timing: Partial<LightTiming> = {},
	widthOf: WidthFn,
): LightSegment[] {
	const t = normalizeLightTiming(timing);
	const lit = center !== null && Number.isFinite(center) ? center : null;
	const segments: LightSegment[] = [];
	let col = 0;
	let i = 0;
	while (i < line.length) {
		const escLen = escapeLength(line, i);
		if (escLen > 0) {
			append(segments, line.slice(i, i + escLen), 0, true);
			i += escLen;
			continue;
		}
		const ch = String.fromCodePoint(line.codePointAt(i) ?? 0);
		const width = Math.max(0, widthOf(ch));
		const strength =
			lit === null ? 0 : quantizeStrength(lightStrengthAt(col + width / 2, lit, t.bandColumns));
		append(segments, ch, strength, false);
		col += width;
		i += ch.length;
	}
	return segments;
}

/** 往段数组尾上并一段：同强度就合并，否则新开一段。 */
function append(segments: LightSegment[], text: string, strength: number, isEscape: boolean): void {
	const last = segments[segments.length - 1];
	// 转义序列跟着上一段走（它是上一段的样式），不打断合并；可见字符按强度合并。
	if (last !== undefined && (isEscape || last.strength === strength)) {
		last.text += text;
		return;
	}
	segments.push({ text, strength });
}

/** 拼出最终那一行。`segments === null`（不打算上色）时原样返回。 */
export function paintLight(line: string, segments: LightSegment[] | null, paint: LightPaint): string {
	if (segments === null) return line;
	let out = "";
	for (const segment of segments) {
		if (segment.strength > 0) {
			out += restyleSegment(segment.text, paint.litOpen(segment.strength), paint.litClose);
		} else {
			out += restyleSegment(segment.text, paint.dimOpen(), paint.dimClose);
		}
	}
	return out;
}

/**
 * 用一对 SGR 包住一段文字，并在**每一个内层 SGR 之后**重贴开头的那个。
 *
 * 为什么必须重贴：pi 给 thinking 正文套 `theme.fg("thinkingText", …)`（结尾是 `\x1b[39m`），
 * 行内 code span 又是 `\x1b[38;2;…m…\x1b[39m` —— 我们夹在外面的颜色一旦遇到这些内层 reset
 * 就失效，后面那截文字会退回 pi 自己的颜色（实测：灯扫到一半行尾就暗回去了）。
 *
 * **OSC / APC 序列整条跳过**：往超链接（OSC-8）中间插东西会让终端认不出链接。
 * 空段直接返回空串（免得每帧多一截无用的转义）。
 */
export function restyleSegment(text: string, open: string, close: string): string {
	if (text === "") return "";
	if (open === "" && close === "") return text;
	let out = open;
	let i = 0;
	while (i < text.length) {
		const escLen = escapeLength(text, i);
		if (escLen === 0) {
			out += text[i];
			i++;
			continue;
		}
		const sequence = text.slice(i, i + escLen);
		out += sequence;
		// 只有 SGR（CSI … m）会把我们的样式重置掉；OSC / APC 不会，也不需要重贴。
		if (sequence.startsWith("\u001b[") && sequence.endsWith("m")) out += open;
		i += escLen;
	}
	return out + close;
}

// =============================================================================
// 标记：告诉渲染层「这一行要按多宽扫」
// =============================================================================

/** 标记前缀（APC，终端忽略 / `visibleWidth` 跳过）。刻意不含 `@` `]` `[` `(`，marked 吃不到。 */
const MARK_PREFIX = "\u001b_pi:thinklight=";
const MARK_SUFFIX = "\u0007";

/**
 * 给出口行挂上扫描宽度标记。
 *
 * `key` 是这条 Think 行的**段键**（流式期间是稳定段键 `liveSummaryKey`，定型 / 历史行是
 * `thoughtRunKey` 内容哈希）：摘要状态靠它回头查「这一段该显示哪句摘要」（同一个终端帧里
 * 可能有多条带标记的行 —— 历史消息 + live 行，不能靠模块级的单一变量区分）。
 *
 * 标记内容只允许 ASCII 十六进制与 `:`，所以它对 marked 的任何 inline 规则都是惰性的，
 * 也不会被 `visibleWidth` 算进列宽（APC 整条跳过）。
 */
export function encodeLightMark(sweepCols: number, key = ""): string {
	const cols = Number.isFinite(sweepCols) ? Math.max(MIN_SWEEP_COLS, Math.floor(sweepCols)) : MIN_SWEEP_COLS;
	// key 里的 `:` 是合法字符；不含 `\u0007` 就不会跟终止符打架（`thoughtRunKey` 只产十六进制）
	const safeKey = key.replace(/[^0-9a-zA-Z]/g, "").slice(0, 16);
	return `${MARK_PREFIX}${cols}${safeKey === "" ? "" : `:${safeKey}`}${MARK_SUFFIX}`;
}

/**
 * 从一行里找出标记、**剥掉全部**并还原扫描宽度与段键；没有标记返回 `null`。
 *
 * 为什么要剥全部：行尾裸 URL 会把紧跟在后面的标记吸进 URL token，pi 的渲染器在 OSC-8 超链接里
 * 把它复制成两份（一份在 `href` 里、一份在链接文字里）。只剥第一份就会把第二份漏到屏幕上
 * （实测）。
 */
export function decodeLightMark(line: string): { line: string; sweepCols: number; key: string } | null {
	let sweepCols: number | undefined;
	let key = "";
	let out = "";
	let i = 0;
	while (i < line.length) {
		const start = line.indexOf(MARK_PREFIX, i);
		if (start < 0) {
			out += line.slice(i);
			break;
		}
		const from = start + MARK_PREFIX.length;
		const end = line.indexOf(MARK_SUFFIX, from);
		if (end < 0) {
			// 只有前缀没有终止符：不是我们写的标记，整段原样带过
			out += line.slice(i, from);
			i = from;
			continue;
		}
		const payload = line.slice(from, end);
		const [colsPart, keyPart] = payload.split(":", 2);
		const cols = Number(colsPart);
		if (!Number.isFinite(cols)) {
			out += line.slice(i, from);
			i = from;
			continue;
		}
		if (sweepCols === undefined) sweepCols = cols;
		if (key === "" && keyPart !== undefined) key = keyPart;
		out += line.slice(i, start);
		i = end + MARK_SUFFIX.length;
	}
	if (sweepCols === undefined) return null;
	return { line: out, sweepCols, key };
}
