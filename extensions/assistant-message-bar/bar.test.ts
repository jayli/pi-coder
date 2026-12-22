/**
 * Tests for bar.ts — 纯逻辑：正文块首行 `•`、续行缩进两格，**每行可见宽度一格不变**。
 *
 * Run with:  node --test clients/pi/extensions/assistant-message-bar/bar.test.ts
 *
 * 断言口径（比"看起来对不对"硬）：每一行的可见宽度在改之前与改之后相同 —— 这是会不会撞上
 * pi-tui 超宽抛错的判据；标记只有一个、落在正文块第一条有正文的行上；行尾补白被等量吃掉。
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
	BODY_INDENT,
	BULLET_GLYPH,
	addBodyIndentToLine,
	addBulletToLine,
	buildBullet,
	decorateMessageLines,
	decorateTextBlock,
	hasVisibleContent,
	isImageLine,
	resolveBulletAnsi,
	textBlockRanges,
	trailingSpaceRun,
} from "./bar.ts";

const ESC = "\u001b";
const BULLET = buildBullet(`${ESC}[38;2;129;133;150m`);
/** 剥掉 ANSI（含 OSC 133 zone 标记）后的可见文本。 */
const plain = (line: string): string =>
	line.replace(/\u001b\][^\u0007]*\u0007/g, "").replace(/\u001b\[[0-9;:?]*[a-zA-Z]/g, "");

/** 可见列数（fixture 里只有 ASCII 与汉字；汉字 2 列）。 */
const width = (line: string): number => {
	let total = 0;
	for (const char of plain(line)) {
		const code = char.codePointAt(0) ?? 0;
		total += code >= 0x2e80 && code <= 0xa4cf ? 2 : 1;
	}
	return total;
};

test("trailingSpaceRun 只认「行尾纯空格 + 零宽尾巴」", () => {
	assert.deepEqual(trailingSpaceRun("ab    "), { start: 2, end: 6 });
	assert.deepEqual(trailingSpaceRun("ab    \u001b[39m"), { start: 2, end: 6 });
	// 空格后面还有真字符 ⇒ 那是正文里的空格，不是补白
	assert.equal(trailingSpaceRun("a b"), undefined);
	assert.equal(trailingSpaceRun("abc"), undefined);
});

test("hasVisibleContent / isImageLine", () => {
	assert.equal(hasVisibleContent("   "), false);
	assert.equal(hasVisibleContent(`${ESC}[39m   `), false);
	assert.equal(hasVisibleContent(" 正文 "), true);
	assert.equal(isImageLine(`${ESC}_Gf=100;AAAA`), true);
	assert.equal(isImageLine(`${ESC}]1337;File=inline=1:AAAA`), true);
	assert.equal(isImageLine(" 正文"), false);
});

test("首行加标记：`•` + 一格，正文从第 2 列开始，整行宽度不变", () => {
	const before = " 正文正文            "; // Markdown 的 1 格内边距 + 行尾补白
	const after = addBulletToLine(before, BULLET);
	assert.ok(after);
	assert.equal(plain(after).startsWith(`${BULLET_GLYPH} 正文正文`), true);
	assert.equal(width(after), width(before), "宽度一格不变（多占的一格从行尾补白里吃）");
	assert.equal(trailingSpaceRun(after)!.end - trailingSpaceRun(after)!.start, 11, "行尾补白少两格");
});

test("首行加标记：行首零宽序列原样留在最前面（OSC 133 zone 标记）", () => {
	const zone = `${ESC}]133;A\u0007`;
	const after = addBulletToLine(`${zone} 正文      `, BULLET);
	assert.ok(after);
	assert.equal(after.startsWith(zone), true, "zone 标记仍在最前");
	assert.equal(plain(after), `${BULLET_GLYPH} 正文     `, "标记 + 一格 + 正文，宽度不变");
});

test("首行加标记：行尾只剩一格补白时依然能空出那一格（吃掉的正是行尾补白）", () => {
	const before = " 正文 ";
	const after = addBulletToLine(before, BULLET);
	assert.ok(after);
	assert.equal(plain(after), `${BULLET_GLYPH} 正文`);
	assert.equal(width(after), width(before), "正文没被截断，宽度不变");
});

test("首行加标记：正文正好铺满、行尾一格都没有时不画标记（宁可少画也不撑宽）", () => {
	assert.equal(addBulletToLine("正文", BULLET), undefined);
});

test("首行加标记：outputPad = 0（行首没有内边距）时两格都向行尾借", () => {
	const after = addBulletToLine("正文正文      ", BULLET);
	assert.ok(after);
	assert.equal(plain(after).startsWith(`${BULLET_GLYPH} 正文正文`), true);
	assert.equal(width(after), width("正文正文      "));
});

test("首行加标记：图片行一律跳过（位置由协议自己定）", () => {
	assert.equal(addBulletToLine(`${ESC}_Gf=100;AAA`, BULLET), undefined);
});

test("续行补缩进：一格补白不够时原样返回，绝不撑宽", () => {
	const line = " 续行    ";
	const after = addBodyIndentToLine(line);
	assert.equal(plain(after).startsWith("  续行"), true);
	assert.equal(width(after), width(line));
	// 补白不够一格 ⇒ 保持原样（少一格缩进可以，超宽不行）
	assert.equal(addBodyIndentToLine(" 续行", BODY_INDENT), " 续行");
});

test("续行补缩进：已经两格的行不动", () => {
	const line = "  已经是两格";
	assert.equal(addBodyIndentToLine(line), line);
});

test("decorateTextBlock：只标第一条有正文的行，其余有正文的行缩进两格", () => {
	const lines = ["", " 正文一          ", "", " 正文二          ", "                "];
	const after = decorateTextBlock(lines, [0, lines.length], BULLET);
	assert.equal(plain(after[0]!), "", "空行不被标上");
	assert.equal(plain(after[1]!).startsWith(`${BULLET_GLYPH} 正文一`), true, "首行：标记 + 一格");
	assert.equal(plain(after[2]!), "", "块内空行不动");
	assert.equal(plain(after[3]!).startsWith("  正文二"), true, "续行：两格缩进");
	assert.equal(plain(after[4]!), "                ", "整行补白行逐字节不变");
	assert.equal(after.filter((line) => line.includes(BULLET_GLYPH)).length, 1, "整块只有一个标记");
	for (const [i, line] of after.entries()) assert.equal(width(line), width(lines[i]!), `第 ${i} 行宽度不变`);
	// 多占的格子全部来自行尾补白：正文一字未动
	assert.equal(plain(after[1]!).trimEnd(), `${BULLET_GLYPH} 正文一`.trimEnd());
	assert.equal(plain(after[3]!).trimEnd(), "  正文二".trimEnd());
});

test("decorateTextBlock：正文只剩一格余量时退化成「•正文」，续行照样缩进（整块仍对齐）", () => {
	const lines = [" 正文", " 续行    "];
	const after = decorateTextBlock(lines, [0, 2], BULLET);
	assert.equal(plain(after[0]!), `${BULLET_GLYPH}正文`, "没有余量时空不出那一格");
	assert.equal(plain(after[1]!).startsWith("  续行"), true, "续行仍补到两格");
	for (const [i, line] of after.entries()) assert.equal(width(line), width(lines[i]!), `第 ${i} 行宽度不变`);
});

test("decorateTextBlock：没有可标的行时返回同一个数组（调用方据此跳过替换）", () => {
	const lines = ["", "   "];
	assert.equal(decorateTextBlock(lines, [0, lines.length], BULLET), lines);
});

test("decorateTextBlock：indentContinuation = false 时只加标记", () => {
	const lines = [" 正文一    ", " 正文二    "];
	const after = decorateTextBlock(lines, [0, 2], BULLET, { indentContinuation: false });
	assert.equal(plain(after[1]!), " 正文二    ", "续行不动");
});

test("textBlockRanges：按 contentContainer 的子布局算行区间，只挑 kind === text", () => {
	const thinkingMarkdown = { name: "thinking" };
	const textMarkdown = { name: "text" };
	const component = {
		markdownSlots: [
			{ kind: "thinking", markdown: thinkingMarkdown },
			{ kind: "text", markdown: textMarkdown },
		],
		contentContainer: {
			children: [{ name: "spacer" }, thinkingMarkdown, { name: "spacer" }, textMarkdown],
			childLines: {
				width: 40,
				children: [{ name: "spacer" }, thinkingMarkdown, { name: "spacer" }, textMarkdown],
				parts: [[""], [" think"], [""], [" a", "", " b"]],
			},
		},
	};
	assert.deepEqual(textBlockRanges(component), [[3, 6]]);
});

/**
 * pi-tui 1.11.0 起 `Container.childLines` 从 `{width, children, parts, lines}` 换成 `ChildLines`
 * 类（`{width, children, entries, height, joined}`）：`parts[i]` 变成 `entries[i]`，且每项是
 * `{kind:"lines", lines}` 或 `{kind:"nested", childLines}`（纯 Container 子组件不再拍平）。
 * 只认 `parts` 的旧实现读 `layout.parts[index]` 直接 TypeError ⇒ 整条消息一个标记都不画
 * （2026-12-22 实测：同一份扩展在 1.10.0 有 `•`、1.11.0 没有）。
 */
test("textBlockRanges：pi-tui 1.11.0 的 entries 布局（kind=lines）与 parts 等价", () => {
	const thinkingMarkdown = { name: "thinking" };
	const textMarkdown = { name: "text" };
	const children = [{ name: "spacer" }, thinkingMarkdown, { name: "spacer" }, textMarkdown];
	const component = {
		markdownSlots: [
			{ kind: "thinking", markdown: thinkingMarkdown },
			{ kind: "text", markdown: textMarkdown },
		],
		contentContainer: {
			children,
			childLines: {
				width: 40,
				children,
				entries: [
					{ kind: "lines", lines: [""] },
					{ kind: "lines", lines: [" think"] },
					{ kind: "lines", lines: [""] },
					{ kind: "lines", lines: [" a", "", " b"] },
				],
			},
		},
	};
	assert.deepEqual(textBlockRanges(component), [[3, 6]]);
});

/** 嵌套项按它自己的高度计入偏移，否则它后面的正文块区间会整体错位。 */
test("textBlockRanges：entries 里的 nested 项按子布局高度累计偏移", () => {
	const textMarkdown = { name: "text" };
	const nestedChildLines = {
		width: 40,
		children: [{ name: "inner" }],
		entries: [{ kind: "lines", lines: [" x", " y"] }],
		height: 2,
	};
	const children = [{ name: "container" }, textMarkdown];
	const component = {
		markdownSlots: [{ kind: "text", markdown: textMarkdown }],
		contentContainer: {
			children,
			childLines: {
				width: 40,
				children,
				entries: [
					{ kind: "nested", childLines: nestedChildLines },
					{ kind: "lines", lines: [" a", " b"] },
				],
			},
		},
	};
	assert.deepEqual(textBlockRanges(component), [[2, 4]]);
});

/** 正文块自己就是纯 Container（nested）时也要认出来：区间按子布局高度算。 */
test("textBlockRanges：正文块本身是 nested 项时也划出区间", () => {
	const textMarkdown = { name: "text" };
	const nestedChildLines = {
		width: 40,
		children: [textMarkdown],
		entries: [{ kind: "lines", lines: [" a", "", " b"] }],
		height: 3,
	};
	const children = [{ name: "spacer" }, { name: "container" }];
	const component = {
		markdownSlots: [{ kind: "text", markdown: textMarkdown }],
		contentContainer: {
			children,
			childLines: {
				width: 40,
				children,
				entries: [{ kind: "lines", lines: [""] }, { kind: "nested", childLines: nestedChildLines }],
			},
		},
	};
	assert.deepEqual(textBlockRanges(component), [[1, 4]]);
});

test("textBlockRanges：形状不认识时退化成空（不抛）", () => {
	assert.deepEqual(textBlockRanges({}), []);
	assert.deepEqual(textBlockRanges({ markdownSlots: [{ kind: "text", markdown: {} }] }), []);
	assert.deepEqual(textBlockRanges({ contentContainer: { childLines: { width: 1, children: [], parts: [] } } }), []);
	assert.deepEqual(textBlockRanges({ contentContainer: { childLines: { width: 1, children: [], entries: [] } } }), []);
});

test("decorateMessageLines：多个正文块各标一个，thinking 区间一格不碰", () => {
	const thinking = { name: "thinking" };
	const first = { name: "first" };
	const second = { name: "second" };
	const lines = ["", " think", "", " 答案一      ", "", " 答案二      "];
	const component = {
		markdownSlots: [
			{ kind: "thinking", markdown: thinking },
			{ kind: "text", markdown: first },
			{ kind: "text", markdown: second },
		],
		contentContainer: {
			children: [thinking, first, second],
			childLines: {
				width: 14,
				children: [thinking, first, second],
				parts: [["", " think", ""], [" 答案一      ", ""], [" 答案二      "]],
			},
		},
	};
	const after = decorateMessageLines(lines, textBlockRanges(component), BULLET);
	assert.equal(plain(after[1]!), " think", "thinking 行原样（仍是一格内边距）");
	assert.equal(plain(after[3]!).startsWith(`${BULLET_GLYPH} 答案一`), true, "第一个正文块的首行带标记");
	assert.equal(plain(after[5]!).startsWith(`${BULLET_GLYPH} 答案二`), true, "第二个正文块（首行）也带标记");
	assert.equal(after.filter((line) => line.includes(BULLET_GLYPH)).length, 2, "每块各一个标记");
	for (const [i, line] of after.entries()) assert.equal(width(line), width(lines[i]!), `第 ${i} 行宽度不变`);
});

test("decorateMessageLines：没有变化时返回同一个数组", () => {
	const lines = [" 只一行"];
	assert.equal(decorateMessageLines(lines, [], BULLET), lines);
	assert.equal(decorateMessageLines(lines, [[5, 9]], BULLET), lines, "区间越界也不抛");
});

test("resolveBulletAnsi / buildBullet：默认取 accent，取不到时不上色，背景槽做 38 转换", () => {
	const theme = {
		getFgAnsi: (name: string) => {
			if (name === "accent") return `${ESC}[38;2;149;196;206m`;
			if (name === "muted") return `${ESC}[38;2;129;133;150m`;
			throw new Error("Unknown theme color");
		},
		getBgAnsi: (name: string) => {
			if (name === "selectedBg") return `${ESC}[48;2;45;44;93m`;
			throw new Error("Unknown theme color");
		},
	};
	assert.equal(resolveBulletAnsi(theme), `${ESC}[38;2;149;196;206m`);
	assert.equal(resolveBulletAnsi(theme, "muted"), `${ESC}[38;2;129;133;150m`, "显式指定 muted 可用");
	assert.equal(resolveBulletAnsi(theme, "selectedBg"), `${ESC}[38;2;45;44;93m`, "背景槽转前景");

	const none = { getFgAnsi: () => "", getBgAnsi: () => "" };
	assert.equal(resolveBulletAnsi(none), undefined);
	assert.equal(buildBullet(undefined), BULLET_GLYPH, "无色就是裸字形");

	const built = buildBullet(`${ESC}[38;2;129;133;150m`);
	assert.equal(built, `${ESC}[38;2;129;133;150m${ESC}[1m${BULLET_GLYPH}${ESC}[22m${ESC}[39m`, "字形前后是独立的粗体与前景复位");
});
