/**
 * Tests for thinking-collapse/light.ts — Think 行上那道「从左到右扫过的灯光」。
 *
 * Run with:  node --test clients/pi/extensions/thinking-collapse/light.test.ts
 *
 * 纯逻辑、不碰 pi / pi-tui（宽度函数注入），所以 `node --test` 能直跑。
 *
 * 用户 2026-12-08 定：`/thinkflow off` 的行行模式**不再**做淡出 / 淡入两拍过渡（硬切），
 * 改成整行压暗 + 一道灯光自左向右扫过；速度与带宽都从 spinner 文案那道影子（`working-indicator`
 * 的 `label-shadow.ts`：20 列/秒、6 列宽）出发：带宽 12 列（两倍）、速度经两次「再快一倍」
 * 定在 **160 列/秒**（八倍），间隔按用户的「太短了，两秒一次」定在 **2000ms**（同一天）。
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	DEFAULT_LIGHT_TIMING,
	LIGHT_LEVELS,
	decodeLightMark,
	encodeLightMark,
	lightCenterAt,
	lightSchedule,
	lightSegments,
	lightStrengthAt,
	normalizeLightTiming,
	paintLight,
	restyleSegment,
	type LightPaint,
} from "./light.ts";

/** 假宽度：CJK 全角算 2 列，其余算 1 列；ANSI 序列算 0 列（与 pi-tui `visibleWidth` 同口径）。 */
function widthOf(text: string): number {
	let width = 0;
	let i = 0;
	while (i < text.length) {
		const esc = /^(\u001b\[[0-9;]*[a-zA-Z]|\u001b[\]_][^\u0007\u001b]*(?:\u0007|\u001b\\))/.exec(text.slice(i));
		if (esc) {
			i += esc[0].length;
			continue;
		}
		const ch = String.fromCodePoint(text.codePointAt(i) ?? 0);
		const code = ch.codePointAt(0) ?? 0;
		const wide =
			(code >= 0x1100 && code <= 0x115f) ||
			(code >= 0x2e80 && code <= 0xa4cf) ||
			(code >= 0xac00 && code <= 0xd7a3) ||
			(code >= 0xf900 && code <= 0xfaff) ||
			(code >= 0xfe30 && code <= 0xfe6f) ||
			(code >= 0xff00 && code <= 0xff60) ||
			(code >= 0xffe0 && code <= 0xffe6);
		width += wide ? 2 : 1;
		i += ch.length;
	}
	return width;
}

/** 剥掉所有终端转义，拿回可见文字。 */
function visible(text: string): string {
	return text
		.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "")
		.replace(/\u001b[\]_][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "");
}

/** 记录调用的假上色器（用真 SGR 包，这样断言能用 `visible()` 剥干净）。 */
function createPaint(): LightPaint & { calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		dimOpen: () => {
			calls.push("dim");
			return "\u001b[2m";
		},
		dimClose: "\u001b[22m",
		litOpen: (strength) => {
			calls.push(`lit:${strength}`);
			return `\u001b[1m`;
		},
		litClose: "\u001b[22m",
	};
}

describe("默认时序", () => {
	it("sweeps every two seconds at 160 columns/s over a 24-column band", () => {
		// 带宽 24 列 = `working-indicator` 那道影子（6 列）的四倍：用户 2026-12-08 先定 12 列
		// （影子的两倍，实测「宽度没问题」），同日再要求「宽度再增加两倍」⇒ 12 × 2 = 24。
		//
		// 速度：40 → 80（用户说「太慢」）→ **160 列/秒**（用户又说「再快一倍」）。
		// 间隔：用户说原来的「扫完立刻重来」太密，要**两秒一次** ⇒ 2000ms。
		assert.equal(DEFAULT_LIGHT_TIMING.columnsPerSecond, 160);
		assert.equal(DEFAULT_LIGHT_TIMING.periodMs, 2_000);
		assert.equal(DEFAULT_LIGHT_TIMING.bandColumns, 24);
		assert.equal(LIGHT_LEVELS > 1, true, "亮度必须分档，否则软边退化成硬边（看着像选中一段字符）");
	});

	it("clamps non-finite / out-of-range input back into a usable range", () => {
		for (const raw of [
			{ periodMs: Number.NaN, columnsPerSecond: Number.NaN, bandColumns: Number.POSITIVE_INFINITY },
			{ periodMs: -5, columnsPerSecond: -5, bandColumns: -1 },
			{ periodMs: 0, columnsPerSecond: 0, bandColumns: 0 },
		]) {
			const t = normalizeLightTiming(raw);
			assert.ok(Number.isFinite(t.periodMs) && t.periodMs > 0, JSON.stringify(raw));
			assert.ok(Number.isFinite(t.columnsPerSecond) && t.columnsPerSecond > 0, JSON.stringify(raw));
			assert.ok(Number.isFinite(t.bandColumns) && t.bandColumns > 0, JSON.stringify(raw));
		}
	});
});

describe("时间轴", () => {
	it("lights the same columns of a short and a long row at the same instant", () => {
		// 这是「行发生切换后扫过位置依旧保持」的实现基础（用户 2026-12-08 定）：位置只由
		// 「时间」决定，与**这一行到底有多长**无关 —— 换行那一帧光斑还在原来那一列，
		// 只是换成了新行的字符。
		// 160 列/秒 ⇒ 50ms 走 8 列，正好还压在 10 列的短行上。
		for (const elapsed of [15, 30, 45, 60]) {
			const center = lightCenterAt(elapsed);
			const short = lightSegments("abcdefghij", center, undefined, widthOf);
			const long = lightSegments("abcdefghij" + "z".repeat(90), center, undefined, widthOf);
			const strengths = (segments: typeof short): number[] => {
				const out: number[] = [];
				for (const segment of segments) {
					for (let i = 0; i < segment.text.length; i++) out.push(segment.strength);
				}
				return out.slice(0, 10);
			};
			assert.deepEqual(strengths(short), strengths(long), `elapsed=${elapsed} 换行后光斑位置跑掉了`);
		}
	});

	it("starts with the band touching the left edge and moves right at a constant speed", () => {
		// 起点：带子刚好贴在行首（中心 = −半宽 + 0.5，`+0.5` 让中心对得上首字符的可见中心）
		assert.equal(lightCenterAt(0), -DEFAULT_LIGHT_TIMING.bandColumns / 2 + 0.5);
		// 160 列/秒 ⇒ 6.25ms 一列
		assert.equal(lightCenterAt(6.25) - lightCenterAt(0), 1);
		assert.equal(lightCenterAt(62.5) - lightCenterAt(0), 10);
	});

	it("sweeps the row, then waits out the rest of the two-second period", () => {
		// 用户 2026-12-08 定：**两秒一趟**（原先「扫完整行立刻重来」在宽终端上也只要一两秒一轮，
		// 看着一刻不停）。所以周期是固定参数，与行宽无关；行宽只决定「扫完之后静止多久」。
		const cols = 100;
		const timing = { ...DEFAULT_LIGHT_TIMING };
		assert.equal(timing.periodMs, 2_000);

		// 周期到点回到起点
		assert.equal(lightCenterAt(timing.periodMs), lightCenterAt(0), "周期到点回到起点");
		// 周期内最后一刻光斑还在行尾附近（没有跳回）
		const lastMoment = lightCenterAt(timing.periodMs - 1);
		assert.ok(lastMoment > cols - timing.bandColumns, `周期末尾光斑应还在行尾：${lastMoment}`);

		// 100 列的行 + 12 列带子 ⇒ 从左边飞到右边要 (100 + 12) / 160 = 0.7s，
		// 剩下的 1.3s 灯已经飞出去 ⇒ `lightSchedule` 报 null 并排到下一趟。
		const flying = lightSchedule(100, cols);
		assert.ok(flying.center !== null, "0.1s 时光斑还在行上");
		assert.ok(flying.nextChangeMs > 0 && flying.nextChangeMs <= 7, `下一列应在 7ms 内：${flying.nextChangeMs}`);

		const idle = lightSchedule(1_000, cols);
		assert.equal(idle.center, null, "1s 时光斑已飞出行外 ⇒ 静止段");
		assert.equal(idle.nextChangeMs, 1_000, "静止段一直排到下一趟开始");

		// 亮灯的那 0.7s 里灯是在走的，下一帧应当很短
		assert.ok(lightSchedule(600, cols).nextChangeMs <= 7);
	});

	it("keeps a stable position while the row is still growing", () => {
		// 流式期间行宽每帧都在变，但位置只由时间决定，所以同一时刻的位置不受内容长短影响。
		const at = lightCenterAt(500);
		assert.equal(at, lightCenterAt(500), "同一参数下必须幂等");
		// 周期固定 ⇒ 行宽不再影响位置；周期参数本身当然参与（同一时刻位置跟着变）
		assert.notEqual(lightCenterAt(1_500, { periodMs: 1_000 }), lightCenterAt(1_500), "周期参数确实参与位置计算");
	});
});

describe("形状", () => {
	it("is 1 at the centre and falls smoothly to 0 at the band edges", () => {
		const half = DEFAULT_LIGHT_TIMING.bandColumns / 2;
		assert.equal(lightStrengthAt(10, 10, DEFAULT_LIGHT_TIMING.bandColumns), 1);
		assert.equal(lightStrengthAt(10 - half, 10, DEFAULT_LIGHT_TIMING.bandColumns), 0);
		assert.equal(lightStrengthAt(10 + half, 10, DEFAULT_LIGHT_TIMING.bandColumns), 0);
		// 软边：中心两侧对称，且中间值落在 0 与 1 之间
		const quarter = lightStrengthAt(10 + half / 2, 10, DEFAULT_LIGHT_TIMING.bandColumns);
		assert.equal(quarter, lightStrengthAt(10 - half / 2, 10, DEFAULT_LIGHT_TIMING.bandColumns));
		assert.ok(quarter > 0 && quarter < 1, `软边中间值：${quarter}`);
		// 硬边（band = 1）时仍然不出现负强度
		assert.ok(lightStrengthAt(0, 0, 1) > 0);
	});

	it("fades the band edges over several columns instead of a hard step", () => {
		// 用户 2026-12-08 要的「光照边缘几个字符渐暗」：从带子边缘往里，每一列的亮度都真的更高，
		// 而且最外那几列都落在中间亮度（不是 0 → 峰值的硬台阶）。
		const band = DEFAULT_LIGHT_TIMING.bandColumns;
		const half = band / 2;
		const strengths: number[] = [];
		for (let offset = 0; offset <= half; offset++) strengths.push(lightStrengthAt(offset, 0, band));
		for (let i = 1; i < strengths.length; i++) {
			const step = (strengths[i - 1] as number) - (strengths[i] as number);
			assert.ok(step > 0, `亮度必须逐列下降：${strengths.join(",")}`);
			assert.ok(step < 0.5, `单列跨度不能是一整跳（相邻列差 ${step.toFixed(3)}）`);
		}
		// 带子最外三列：越往里越亮、逐列递增 —— 这就是那段「渐暗」区
		const outer = [half - 1, half - 2, half - 3].map((offset) => lightStrengthAt(offset, 0, band));
		for (const value of outer) assert.ok(value > 0, `边缘列必须已经亮起来了：${outer.join(",")}`);
		assert.ok((outer[0] as number) < (outer[1] as number) && (outer[1] as number) < (outer[2] as number));
		// 峰值那一列是 1（中心）
		assert.equal(lightStrengthAt(0, 0, band), 1);
	});
});

describe("分段", () => {
	it("merges neighbouring columns of equal strength and never rewrites visible text", () => {
		const line = "Think: abcdefghij";
		const segments = lightSegments(line, 4, undefined, widthOf);
		assert.equal(segments.map((s) => s.text).join(""), line, "分段拼回去必须与原文逐字相同");
		assert.equal(segments.length < line.length, true, "同强度相邻列必须合并");
		// 段数不能超过档数太多（否则每帧塞进上百对转义）
		assert.ok(segments.length <= LIGHT_LEVELS + 2, `段数 ${segments.length}`);
	});

	it("measures columns by visible width, so wide characters light up as a whole cell", () => {
		// `中` 占 2 列：光斑中心落在第 1 列（`中` 的前半格）与第 2 列（后半格）时，整格一起算。
		const line = "中文";
		const atFirstHalf = lightSegments(line, 1, undefined, widthOf);
		const atSecondHalf = lightSegments(line, 2, undefined, widthOf);
		assert.equal(atFirstHalf.map((s) => s.text).join(""), line);
		assert.equal(atSecondHalf.map((s) => s.text).join(""), line);
		// 没有半个字被拆开的情况
		for (const segments of [atFirstHalf, atSecondHalf]) {
			for (const segment of segments) {
				assert.equal(/^\u0000/.test(segment.text), false);
				assert.equal(segment.text.includes("\udc00"), false, "不许切半个代理对");
			}
		}
	});

	it("carries existing ANSI sequences through untouched and at zero width", () => {
		// 渲染后的行自带 pi 的颜色 / 斜体转义：它们必须整条留在某一段里，
		// 既不参与列计算，也不被拆开（拆开就是屏幕上漏出 `38;2;…m` 这种残尾）。
		const line = "\u001b[23mThink: \u001b[3m\u001b[38;2;90;90;100mab\u001b[39m";
		const segments = lightSegments(line, 3, undefined, widthOf);
		assert.equal(segments.map((s) => s.text).join(""), line, "转义必须原样带过");
		assert.equal(visible(segments.map((s) => s.text).join("")), "Think: ab");
		assert.equal(widthOf(line), 9, "转义占 0 列");
	});

	it("returns a fully dim row (not null) when the light is off the row", () => {
		// 用户 2026-12-08 定：整行常态就是压暗的，灯只是把一段字符**提亮**。所以光斑不在行上时
		// 仍然要给出分段（强度全 0 = 最暗那一档），否则静止段整行会亮回去、看着像闪一下。
		for (const center of [-100, 500, null]) {
			const segments = lightSegments("Think: abc", center, undefined, widthOf);
			assert.equal(segments.every((segment) => segment.strength === 0), true, `center=${center}`);
			assert.equal(segments.map((segment) => segment.text).join(""), "Think: abc");
		}
	});
});

describe("上色", () => {
	it("dims unlit text and lights the band, without changing visible content", () => {
		const line = "Think: abcdefghij";
		const segments = lightSegments(line, 4, undefined, widthOf);
		const paint = createPaint();
		const out = paintLight(line, segments, paint);
		assert.equal(visible(out), line, "可见内容不变");
		assert.equal(paint.calls.some((call) => call.startsWith("lit:")), true, "扫过时必须有提亮段");
		assert.equal(paint.calls.includes("dim"), true, "没被照到的必须是暗段");
	});

	it("returns the line byte-for-byte when there is no painter", () => {
		const line = "\u001b[23mThink: \u001b[3mabc";
		const paint = createPaint();
		assert.equal(paintLight(line, null, paint), line);
		assert.deepEqual(paint.calls, [], "不上色的路径一个调用都不许有");
	});

	it("is a single dim segment when the light is off the row", () => {
		// 静止段整行压暗：一帧只有一对转义，且每次渲染出的字符串完全相同（不会无谓重绘）。
		const line = "Think: abcdefghij";
		const segments = lightSegments(line, null, undefined, widthOf);
		const paint = createPaint();
		const first = paintLight(line, segments, paint);
		paint.calls.length = 0;
		const second = paintLight(line, segments, paint);
		assert.equal(first, second, "静止段的帧必须彼此相同");
		assert.deepEqual(paint.calls, ["dim"], "整行只用一次暗色开标签");
	});
});

describe("段内重贴（内层 SGR 会把我们的颜色重置掉）", () => {
	it("re-applies the style after every inner SGR and closes at the end", () => {
		// pi 给 thinking 正文套 `theme.fg("thinkingText", …)`，结尾是 `\x1b[39m`；
		// 行内 code span 又是 `\x1b[38;2;…m…\x1b[39m`。它们都会把我们包的暗色 / 亮色重置，
		// 所以每个 SGR 之后必须重贴一次。
		const open = "\u001b[38;2;10;10;10m";
		const close = "\u001b[39m";
		const styled = restyleSegment("\u001b[38;2;230;192;123mcode\u001b[39m tail", open, close);
		assert.equal(styled.startsWith(open), true);
		assert.equal(styled.endsWith(close), true);
		// 两个内层 SGR 之后都重贴了
		assert.equal(styled.split(open).length - 1, 3, `应重贴两次：${JSON.stringify(styled)}`);
		assert.equal(visible(styled), "code tail", "可见文字不变");
	});

	it("leaves escape-free text alone apart from the wrapping pair", () => {
		const open = "\u001b[2m";
		const close = "\u001b[22m";
		assert.equal(restyleSegment("abc", open, close), `${open}abc${close}`);
		assert.equal(restyleSegment("", open, close), "", "空段不产出任何转义（免得每帧多一截）");
	});

	it("does not split an OSC / APC sequence", () => {
		// 超链接是 OSC-8：不能在它中间插东西（插了终端就认不出链接）
		const link = "\u001b]8;;https://example.com\u001b\\text\u001b]8;;\u001b\\";
		const styled = restyleSegment(link, "\u001b[2m", "\u001b[22m");
		assert.equal(styled, `\u001b[2m${link}\u001b[22m`, `OSC 序列里不许插东西：${JSON.stringify(styled)}`);
	});
});

describe("标记（渲染后上色的抓手）", () => {
	it("round-trips the sweep width and strips itself out", () => {
		const mark = encodeLightMark(137);
		const line = `\u001b[23mThink: \u001b[3mabc${mark}`;
		const decoded = decodeLightMark(line);
		assert.ok(decoded !== null);
		assert.equal(decoded.sweepCols, 137);
		assert.equal(decoded.line, "\u001b[23mThink: \u001b[3mabc", "剥掉后必须与没加标记时逐字节相同");
	});

	it("is zero-width and survives being seen by marked", () => {
		// 标记是 APC 序列：终端忽略、pi-tui `visibleWidth` 跳过、marked 当普通字符。
		assert.equal(widthOf(encodeLightMark(137)), 0);
		assert.equal(/[@\]\[(]/.test(encodeLightMark(137)), false, "标记里不许有会被 marked 规则吃掉的字符");
	});

	it("returns null for a line that carries no mark", () => {
		assert.equal(decodeLightMark("Think: abc"), null);
	});

	it("strips every occurrence, not just the first", () => {
		// 行尾裸 URL 会把紧跟在后面的标记吸进 URL token，渲染器把它复制成两份
		// （一份在 OSC-8 的 href 里、一份在链接文字里）。只剥第一份就会把第二份漏到屏幕上。
		const mark = encodeLightMark(95);
		const line = `\u001b]8;;https://x.dev${mark}\u001b\\https://x.dev${mark}\u001b]8;;\u001b\\`;
		const decoded = decodeLightMark(line);
		assert.ok(decoded !== null);
		assert.equal(decoded.sweepCols, 95);
		assert.equal(decoded.line.includes("\u001b_pi:thinklight="), false, `标记必须全部剥掉：${JSON.stringify(decoded.line)}`);
		assert.equal(decoded.line, "\u001b]8;;https://x.dev\u001b\\https://x.dev\u001b]8;;\u001b\\", "剥完后链接结构必须完整");
	});
});
