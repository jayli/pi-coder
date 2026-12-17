/**
 * Tests for thinking-collapse/light-render.ts — 渲染层的「剥标记 + 上色 + 推帧」。
 *
 * Run with:  node --test clients/pi/extensions/thinking-collapse/light-render.test.ts
 *
 * 纯逻辑：这里的 `Markdown` / 主题 / 颜色运算都是假的（只有形状），被测的是
 * 「补丁只动带标记的那一行」「静止帧逐字节不变」「时间推进时光斑真的在走」。
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	createLightPaint,
	installLightSweep,
	paintRenderedLine,
	type LightTheme,
} from "./light-render.ts";
import { encodeLightMark } from "./light.ts";

/** 剥掉所有终端转义，拿回可见文字。 */
function visible(text: string): string {
	return text
		.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "")
		.replace(/\u001b[\]_][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "");
}

/** 假宽度：CJK 算 2 列，其余 1 列，转义 0 列。 */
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
		width += code >= 0x2e80 && code <= 0xa4cf ? 2 : 1;
		i += ch.length;
	}
	return width;
}

/** 假颜色运算：`foregroundAnsi` 把混色比例编成**合法**的 SGR（`\x1b[38;2;R;G;Bm`），断言能读出强度。 */
const fakeColorOps = {
	parseColor: (value: string | number) => value,
	mixColors: (first: unknown, second: unknown, amount: number) => ({ first, second, amount }),
	foregroundAnsi: (color: unknown, _mode: string) => {
		const c = color as { amount: number };
		const v = Math.round(c.amount * 255);
		return `\u001b[38;2;${v};${v};${v}m`;
	},
	rgbColor: (r: number, g: number, b: number) => ({ r, g, b }),
};

const theme: LightTheme = {
	colors: { text: "#abcdef" },
	getColorMode: () => "truecolor",
	fg: (_color, text) => text,
};

/** 造一个假的 `Markdown` 类（只有 `render`），返回它与实例。 */
function fakeMarkdown(renderLines: (width: number) => readonly string[]): {
	Markdown: { prototype: Record<string | symbol, unknown> };
	instance: { render(width: number): readonly string[]; theme?: unknown };
} {
	class Fake {
		// 真 `Markdown` 实例的 `theme` 是 markdownTheme（没有 `colors`）—— 刻意在这里放一个
		// 同形状的假对象，钉住「补丁不能从 `this.theme` 取色」这条（实测踩过）。
		theme: unknown = { heading: (t: string) => t, code: (t: string) => t };
		render(width: number): readonly string[] {
			return renderLines(width);
		}
	}
	return { Markdown: Fake as unknown as { prototype: Record<string | symbol, unknown> }, instance: new Fake() };
}

describe("paintRenderedLine", () => {
	it("strips the mark and leaves the text alone when there is no painter", () => {
		const line = `\u001b[23mThink: \u001b[3mabc ${encodeLightMark(60)}`;
		const out = paintRenderedLine(line, { measure: widthOf, timing: {}, elapsedMs: 0, paint: null });
		assert.equal(out, "\u001b[23mThink: \u001b[3mabc ", "只剥标记，不上色");
	});

	it("returns an unmarked line byte-for-byte", () => {
		const line = "\u001b[23mThink: \u001b[3mabc";
		assert.equal(paintRenderedLine(line, { measure: widthOf, timing: {}, elapsedMs: 0, paint: null }), line);
	});

	it("never changes visible text or width", () => {
		const paint = createLightPaint(theme, fakeColorOps);
		assert.ok(paint !== null);
		// 标记前那个垫出来的空格也属于这一行（防 marked 把它吸进行尾裸 URL），所以基准带着它
		const body = "\u001b[23mThink: \u001b[3malpha \u001b[38;2;230;192;123mcode\u001b[39m 中文 ";
		const line = `${body}${encodeLightMark(60)}`;
		for (const elapsedMs of [0, 250, 900, 1999, 5000]) {
			const out = paintRenderedLine(line, { measure: widthOf, timing: {}, elapsedMs, paint });
			assert.equal(visible(out), visible(body), `elapsed=${elapsedMs} 可见文字变了`);
			assert.equal(widthOf(out), widthOf(body), `elapsed=${elapsedMs} 行宽变了`);
			assert.equal(out.includes("\u001b_pi:thinklight="), false, "标记必须被剥掉");
		}
	});

	it("moves the lit band as time advances", () => {
		const paint = createLightPaint(theme, fakeColorOps);
		assert.ok(paint !== null);
		const body = "Think: " + "a".repeat(40);
		const line = `${body} ${encodeLightMark(47)}`;
		// 亮度用假颜色运算编进 SGR 的第一分量：值越大越亮。
		const peakColumn = (out: string): number => {
			let best = -1;
			let bestAmount = -1;
			for (const match of out.matchAll(/\u001b\[38;2;(\d+);\d+;\d+m/g)) {
				const amount = Number(match[1]);
				const column = visible(out.slice(0, match.index)).length;
				if (amount > bestAmount) {
					bestAmount = amount;
					best = column;
				}
			}
			assert.ok(best >= 0, `应存在上色段：${JSON.stringify(out)}`);
			return best;
		};
		// 160 列/秒 ⇒ 6.25ms 一列。两个时刻都选在带子确实还压在行上的区间（一趟到 ~330ms 就飞出去了）。
		const early = peakColumn(paintRenderedLine(line, { measure: widthOf, timing: {}, elapsedMs: 100, paint }));
		const later = peakColumn(paintRenderedLine(line, { measure: widthOf, timing: {}, elapsedMs: 200, paint }));
		assert.ok(later > early, `光斑应该往右走：${early} → ${later}`);
	});

	it("fades the band edges between the dim base and the peak", () => {
		// 用户 2026-12-08 要的「光照边缘几个字符渐暗」：带子里的亮度必须**逐列递增**，
		// 而且最外几列落在暗色与峰值之间（不是从暗色一步跳到峰值）。
		const paint = createLightPaint(theme, fakeColorOps);
		assert.ok(paint !== null);
		const body = "Think: " + "a".repeat(40);
		const out = paintRenderedLine(`${body} ${encodeLightMark(47)}`, {
			measure: widthOf,
			timing: {},
			elapsedMs: 200,
			paint,
		});
		// 逐列取色：一个 SGR 之后的一个字符就是那个亮度
		const columns: Array<{ column: number; amount: number }> = [];
		for (const match of out.matchAll(/\u001b\[38;2;(\d+);\d+;\d+m(.)/g)) {
			columns.push({ column: visible(out.slice(0, match.index)).length, amount: Number(match[1]) });
		}
		assert.ok(columns.length >= 3, `应有个好几个段：${JSON.stringify(columns)}`);
		const dimAmount = Number(/\u001b\[38;2;(\d+);/.exec(out)?.[1]);
		// 带子开始那一段必须比暗色亮，且不到峰值
		const amounts = columns.map((entry) => entry.amount).filter((amount) => amount !== dimAmount);
		assert.ok(amounts.length >= 3, `带内应有多个亮度档：${JSON.stringify(amounts)}`);
		const peak = Math.max(...amounts);
		assert.ok(amounts.some((amount) => amount > dimAmount && amount < peak), `边缘要有中间档：${JSON.stringify(amounts)}`);
	});

	it("keeps a dim base everywhere outside the band", () => {
		const paint = createLightPaint(theme, fakeColorOps);
		assert.ok(paint !== null);
		const body = "Think: " + "a".repeat(40);
		const out = paintRenderedLine(`${body} ${encodeLightMark(47)}`, {
			measure: widthOf,
			timing: {},
			elapsedMs: 200,
			paint,
		});
		// 混向黑的 amount = 0.55 ⇒ 转义里的第一分量是 round(0.55*255) = 140
		assert.equal(out.includes("\u001b[38;2;140;140;140m"), true, `暗段应是混向黑：${JSON.stringify(out)}`);
	});

	it("replaces the line through onLightPass, before painting", () => {
		// 摘要 spinner 的切换点：`/thinkflow off` 每趟灯扫过就换一句。
		// 替换必须发生在**上色之前** —— 否则新文本没被照亮（灯只照旧文本）。
		const paint = createLightPaint(theme, fakeColorOps);
		assert.ok(paint !== null);
		const seen: Array<{ sweepCols: number; pass: number; key: string }> = [];
		const out = paintRenderedLine(`Think: old ${encodeLightMark(47, "1a2b3c4d")}`, {
			measure: widthOf,
			timing: { periodMs: 2_000 },
			elapsedMs: 2_100, // 第 1 趟
			paint,
			onLightPass: (info) => {
				seen.push({ sweepCols: info.sweepCols, pass: info.pass, key: info.key });
				return "Think: new";
			},
		});
		assert.deepEqual(seen, [{ sweepCols: 47, pass: 1, key: "1a2b3c4d" }], "回调应拿到宽度/趟号/段键");
		assert.equal(visible(out).includes("new"), true, `应显示替换后的文本：${JSON.stringify(out)}`);
		assert.equal(visible(out).includes("old"), false, "旧文本必须整个换掉");
		// 替换后的行照样上色（有 SGR 前缀）
		assert.equal(out.includes("\u001b[38;2;"), true, "替换后的文本也要被灯光照亮");
	});

	it("keeps the original line padding when onLightPass replaces the body", () => {
		// 替换字符串来自扩展出口（不带 Markdown 的 paddingX 内边距）；不补回就会顶格。
		const padX = 1;
		const width = 30;
		const original = `${" ".repeat(padX)}Think: old${" ".repeat(width - padX - 10 - padX)}`;
		const out = paintRenderedLine(`${original}${encodeLightMark(20)}`, {
			measure: widthOf,
			timing: {},
			elapsedMs: 0,
			paint: null,
			onLightPass: () => "Think: new",
			leftPad: padX,
			lineWidth: width,
		});
		assert.equal(visible(out).startsWith(" Think: new"), true, `行首内边距必须保留：${JSON.stringify(visible(out))}`);
		assert.equal(widthOf(out), width, "补足到原行宽");
	});

	it("keeps the original line when onLightPass returns null", () => {
		const body = "Think: keep me";
		const out = paintRenderedLine(`${body}${encodeLightMark(20)}`, {
			measure: widthOf,
			timing: {},
			elapsedMs: 0,
			paint: null,
			onLightPass: () => null,
		});
		assert.equal(out, body, "返回 null ⇒ 原样（这条路径连标记都剥掉了）");
	});

	it("survives an onLightPass that throws (never breaks the frame)", () => {
		// 回调是扩展代码，抛异常绝不能穿过 Markdown.render() 把整帧带崩
		const body = "Think: safe";
		const out = paintRenderedLine(`${body}${encodeLightMark(20)}`, {
			measure: widthOf,
			timing: {},
			elapsedMs: 0,
			paint: null,
			onLightPass: () => {
				throw new Error("boom");
			},
		});
		assert.equal(out, body, "抛异常 ⇒ 这一帧当没换内容");
	});

	it("still calls onLightPass when the light is disabled (paint = null)", () => {
		// 用户 2026-12-08 选的口径：关灯只关动画，摘要照常刷新
		let calls = 0;
		paintRenderedLine(`Think: x ${encodeLightMark(20)}`, {
			measure: widthOf,
			timing: {},
			elapsedMs: 0,
			paint: null,
			onLightPass: () => {
				calls++;
				return "Think: y";
			},
		});
		assert.equal(calls, 1, "关灯时摘要回调仍必须被调用");
	});
});

describe("createLightPaint", () => {
	it("returns null when the colour helpers are missing", () => {
		assert.equal(createLightPaint(theme, null), null);
	});

	it("returns null when the theme has no concrete text colour", () => {
		// pi 主题里 `text` 槽可能是空串（= 用终端默认前景），此时**没有色值可混** ⇒ 不猜、不上色
		const blank: LightTheme = { colors: { text: "" }, getColorMode: () => "truecolor", fg: (_c, t) => t };
		assert.equal(createLightPaint(blank, fakeColorOps), null);
	});

	it("returns null instead of throwing when the colour helpers reject the value", () => {
		// 主题里 `text` 万一是个 pi-tui 颜色函数不认的形状（实测：`rgbToOklab` 收到 undefined
		// 会抛 `Cannot destructure property 'r'`），**不能**让异常穿过渲染路径把整帧带崩。
		const exploding = {
			parseColor: (value: string | number) => value,
			mixColors: () => {
				throw new TypeError("Cannot destructure property 'r' of 'undefined'");
			},
			foregroundAnsi: () => "",
			rgbColor: (r: number, g: number, b: number) => ({ r, g, b }),
		};
		assert.equal(createLightPaint(theme, exploding), null);
	});

	it("parses the theme's hex string before mixing", () => {
		// 实测：pi-tui 的 `mixColors` 第一个参数必须是**已 parse 的颜色对象**，
		// 直接喂 `"#e5e5e7"` 会抛 `Cannot destructure property 'r' of 'undefined'`。
		const seen: unknown[] = [];
		const recording = {
			parseColor: (value: string | number) => {
				seen.push(value);
				return { kind: "rgb", r: 229, g: 229, b: 231 };
			},
			mixColors: (first: unknown, _second: unknown, _amount: number) => {
				// 第一参数不是颜色对象就照 pi-tui 的真实行为抛
				if (typeof first === "string") throw new TypeError("Cannot destructure property 'r' of 'undefined'");
				return { kind: "rgb", r: 1, g: 2, b: 3 };
			},
			foregroundAnsi: () => "\u001b[38;2;1;2;3m",
			rgbColor: (r: number, g: number, b: number) => ({ kind: "rgb", r, g, b }),
		};
		const paint = createLightPaint(theme, recording);
		assert.ok(paint !== null, "parse 之后必须能正常组出上色器");
		assert.equal(seen.includes(theme.colors.text), true, `必须先 parse 主题色：${JSON.stringify(seen)}`);
	});

	it("accepts an already-parsed colour object from a real pi theme", () => {
		// ⚠️ 真机回归（2026-12-08）：pi 主题的 `theme.colors.text` 是**颜色对象**
		// `{kind:"rgb",r,g,b}`，**不是** hex 字符串 —— 曾经按「必须是字符串」判定就 return null，
		// 于是真机上永远不上色（测试全绿却看不到灯）。两种形状都必须收。
		const objectTheme: LightTheme = {
			colors: { text: { kind: "rgb", r: 222, g: 224, b: 225 } },
			getColorMode: () => "truecolor",
			fg: (_c, t) => t,
		};
		const seen: unknown[] = [];
		const recording = {
			parseColor: (value: string | number) => {
				seen.push(value);
				return value;
			},
			mixColors: (first: unknown) => {
				if (typeof first === "string") throw new TypeError("Cannot destructure property 'r' of 'undefined'");
				return { kind: "rgb", r: 1, g: 2, b: 3 };
			},
			foregroundAnsi: () => "\u001b[38;2;1;2;3m",
			rgbColor: (r: number, g: number, b: number) => ({ kind: "rgb", r, g, b }),
		};
		const paint = createLightPaint(objectTheme, recording);
		assert.ok(paint !== null, "颜色对象形状也必须能组出上色器");
		assert.equal(seen.length, 0, `已经是颜色对象时不该再 parse：${JSON.stringify(seen)}`);
		assert.equal(paint.dimOpen(), "\u001b[38;2;1;2;3m");
	});

	it("can take its base colour from a selected theme token", () => {
		const theme: LightTheme = {
			colors: { text: "#ffffff", thinkingText: "#9094a0" },
			getColorMode: () => "truecolor",
			fg: (_c, t) => t,
		};
		const seen: Array<string | number> = [];
		const mixAmounts: number[] = [];
		const ops = {
			parseColor: (value: string | number) => {
				seen.push(value);
				return { kind: "rgb", r: 144, g: 148, b: 160 };
			},
			mixColors: (_first: unknown, _second: unknown, amount: number) => {
				mixAmounts.push(amount);
				return { kind: "rgb", r: 1, g: 2, b: 3 };
			},
			foregroundAnsi: () => "\u001b[38;2;1;2;3m",
			rgbColor: (r: number, g: number, b: number) => ({ kind: "rgb", r, g, b }),
		};
		const paint = createLightPaint(theme, ops, "thinkingText", 0);
		assert.ok(paint !== null);
		assert.deepEqual(seen, ["#9094a0"]);
		assert.equal(mixAmounts[0], 0, "dimAmount=0 时常态必须直接使用该主题色槽的原色");
	});

	it("returns null instead of throwing when the theme blows up", () => {
		const broken = {
			get colors(): Record<string, unknown> {
				throw new Error("stale ctx");
			},
			getColorMode: () => "truecolor",
			fg: (_c: string, t: string) => t,
		} as LightTheme;
		assert.equal(createLightPaint(broken, fakeColorOps), null);
	});
});

describe("installLightSweep", () => {
	it("paints only the marked line and leaves every other line byte-for-byte", () => {
		const plain = " \u001b[23mThink: \u001b[3mordinary";
		const marked = ` \u001b[23mThink: \u001b[3mabc ${encodeLightMark(60)}`;
		const { Markdown, instance } = fakeMarkdown(() => [plain, marked]);
		assert.equal(
			installLightSweep({ Markdown, measure: widthOf, colorOps: fakeColorOps, timing: {}, resolveTheme: () => theme }),
			true,
		);

		const lines = instance.render(60);
		assert.equal(lines[0], plain, "不带标记的行必须逐字节不变");
		assert.equal(lines[1].includes("\u001b_pi:thinklight="), false, "标记必须被剥掉");
		assert.equal(visible(lines[1]), visible(marked), "可见文字不变");
	});

	it("paints nothing when no theme can be resolved (mark still stripped)", () => {
		const marked = ` \u001b[23mThink: \u001b[3mabc ${encodeLightMark(60)}`;
		const { Markdown, instance } = fakeMarkdown(() => [marked]);
		installLightSweep({ Markdown, measure: widthOf, colorOps: fakeColorOps, timing: {} });
		const line = String(instance.render(60)[0]);
		assert.equal(line.includes("\u001b_pi:thinklight="), false, "标记必须被剥掉");
		assert.equal(line.includes("\u001b[38;2;"), false, "拿不到主题就不许猜颜色");
	});

	it("never takes colours from the Markdown instance's own theme field", () => {
		// `this.theme` 是 markdownTheme（heading / link / code 函数），没有 `colors`。
		// 补丁若从那里取色会静默不上色 —— 用一个 colors 齐全的实例 theme 钉住「不从它取」。
		const marked = ` \u001b[23mThink: \u001b[3mabc ${encodeLightMark(60)}`;
		const { Markdown, instance } = fakeMarkdown(() => [marked]);
		(instance as { theme?: unknown }).theme = { colors: { text: "#ff0000" }, getColorMode: () => "truecolor", fg: (_c: string, t: string) => t };
		installLightSweep({ Markdown, measure: widthOf, colorOps: fakeColorOps, timing: {} });
		const line = String(instance.render(60)[0]);
		assert.equal(line.includes("\u001b[38;2;"), false, "不该从 this.theme 取色（它不是 pi 的 Theme）");
	});

	it("survives a theme getter that throws", () => {
		const marked = ` \u001b[23mThink: \u001b[3mabc ${encodeLightMark(60)}`;
		const { Markdown, instance } = fakeMarkdown(() => [marked]);
		installLightSweep({
			Markdown,
			measure: widthOf,
			colorOps: fakeColorOps,
			timing: {},
			resolveTheme: () => {
				throw new Error("stale ctx");
			},
		});
		const line = String(instance.render(60)[0]);
		assert.equal(line.includes("\u001b_pi:thinklight="), false, "剥标记这一步永不失败");
	});

	it("leaves a Markdown whose output has no mark completely untouched", () => {
		const lines = [" \u001b[1mhello\u001b[22m", ""];
		const { Markdown, instance } = fakeMarkdown(() => lines);
		installLightSweep({ Markdown, measure: widthOf, colorOps: fakeColorOps, timing: {}, resolveTheme: () => theme });
		assert.deepEqual([...instance.render(60)], lines);
	});

	it("is idempotent across reloads (the second install is a no-op)", () => {
		const { Markdown } = fakeMarkdown(() => []);
		const first = installLightSweep({ Markdown, measure: widthOf, colorOps: fakeColorOps, timing: {} });
		const second = installLightSweep({ Markdown, measure: widthOf, colorOps: fakeColorOps, timing: {} });
		assert.equal(first, true);
		assert.equal(second, false, "补丁已在，不该再包一层");
	});

	it("does nothing when the prototype has no render", () => {
		const Markdown = { prototype: {} as Record<string | symbol, unknown> };
		assert.equal(installLightSweep({ Markdown, measure: widthOf, colorOps: fakeColorOps, timing: {} }), false);
	});

	it("uses the injected clock so the band moves frame by frame", () => {
		let elapsedMs = 0;
		const { Markdown, instance } = fakeMarkdown(() => [` \u001b[23mThink: \u001b[3m${"a".repeat(40)} ${encodeLightMark(47)}`]);
		installLightSweep({
			Markdown,
			measure: widthOf,
			colorOps: fakeColorOps,
			timing: {},
			clock: () => elapsedMs,
			resolveTheme: () => theme,
		});
		const columnOf = (out: string): number => {
			let best = -1;
			let bestAmount = -1;
			for (const match of out.matchAll(/\u001b\[38;2;(\d+);\d+;\d+m/g)) {
				const amount = Number(match[1]);
				const column = visible(out.slice(0, match.index)).length;
				if (amount > bestAmount) {
					bestAmount = amount;
					best = column;
				}
			}
			return best;
		};
		const first = columnOf(String(instance.render(60)[0]));
		elapsedMs = 200;
		const second = columnOf(String(instance.render(60)[0]));
		assert.ok(second > first, `时钟推进后光斑应该右移：${first} → ${second}`);
	});
});
