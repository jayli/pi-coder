/**
 * Tests for window.ts — thinking 单行连续滚动窗口的纯逻辑（全行拼接、头部截断、反引号配对、兜底截断）。
 *
 * Run with:  node --test clients/pi/extensions/thinking-collapse/window.test.ts
 *
 * 被测模块不 import pi / pi-tui（宽度函数 `widthOf` 是注入的），所以这里喂假实现：
 * ASCII = 1 列、CJK 全角 = 2 列、`…` 也是 1 列 —— 与 pi-tui 的 `visibleWidth`
 * 已核对一致。断言直接比对纯文本。
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	ELLIPSIS,
	FAINT_OFF,
	FAINT_ON,
	HEADER_LABEL,
	ITALIC_OFF,
	RIGHT_INSET,
	buildThinkingRowView,
	buildThinkingWindow,
	clipToTail,
	countMarkdownHooks,
	escapeMarkdownHooks,
	findCodeSpanEnd,
	hookAwareWidth,
	joinAllLines,
	normalizeTabs,
	advanceFlow,
	flowRowIndex,
	rowBudget,
	splitThinkingRows,
	stripUnpairedBackticks,
	truncateTail,
} from "./window.ts";

/** 一条真的 truecolor CSI：转义必须整条跳过它，不能往里面插反斜杠。 */
const CSI = "\u001b[38;2;149;174;43m";

/** 假宽度函数：CJK 常见全角区间按 2 列，其余按 1 列。 */
function widthOf(text: string): number {
	let width = 0;
	for (const ch of text) {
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
	}
	return width;
}

/** 生产调用：不开 ANSI（断言直接看纯文本）。 */
function render(markdown: string, availableWidth: number): string {
	return buildThinkingWindow(markdown, availableWidth, widthOf, false);
}

const FIRST_PREFIX = HEADER_LABEL;

/** 断言某条出口行的反引号**自身配对**（marked 不会拿它跟别的行配成跨行 code span）。 */
function assertBalancedBackticks(line: string): void {
	let i = 0;
	while (i < line.length) {
		if (line[i] !== "`") {
			i++;
			continue;
		}
		const end = findCodeSpanEnd(line, i);
		assert.notEqual(end, -1, `落单的反引号：${JSON.stringify(line)}`);
		i = end;
	}
}

describe("normalizeTabs", () => {
	it("tabs become three spaces like pi's markdown renderer", () => {
		assert.equal(normalizeTabs("a\tb"), "a   b");
	});
});

describe("joinAllLines", () => {
	it("joins ascii lines with exactly one space", () => {
		assert.equal(joinAllLines(["hello", "world"]), "hello world");
	});

	it("keeps a single spaces inside a line but collapses runs", () => {
		assert.equal(joinAllLines(["a b", "c   d"]), "a b c d");
	});

	it("drops indentation and blank-ish lines", () => {
		assert.equal(joinAllLines(["    indented", "   ", "next"]), "indented next");
	});

	it("does not add a space between two wide characters", () => {
		assert.equal(joinAllLines(["用户在问", "这个操作的流程"]), "用户在问这个操作的流程");
	});

	it("does not add a space around CJK punctuation", () => {
		assert.equal(joinAllLines(["显示逻辑，", "现在是四行"]), "显示逻辑，现在是四行");
		assert.equal(joinAllLines(["看这里：", "下一行"]), "看这里：下一行");
	});

	it("does not add a space after an opening bracket or before a closing one", () => {
		assert.equal(joinAllLines(["call(", ")"]), "call()");
		assert.equal(joinAllLines(["summary", ".ts"]), "summary.ts");
	});

	it("does add a space after an ascii comma or in mixed text", () => {
		assert.equal(joinAllLines(["hello,", "world"]), "hello, world");
		assert.equal(joinAllLines(["看这个 file", "下一行"]), "看这个 file 下一行");
	});

	it("skips blank lines so paragraphs run together with no break", () => {
		// 空行是段落分隔：跳过后上一段的结尾直接接续下一段的开头（ASCII 之间仍是空格）
		assert.equal(joinAllLines(["first para", "", "second para"]), "first para second para");
	});

	it("inserts a comma at a CJK paragraph break", () => {
		// 段落接缝处中文 ↔ 中文补逗号，把两段在视觉上分开
		assert.equal(joinAllLines(["第一段", "", "第二段"]), "第一段，第二段");
		assert.equal(joinAllLines(["第一段", "", "", "第二段"]), "第一段，第二段");
	});

	it("does not double up punctuation at a paragraph break", () => {
		// 上一段末尾已有标点（CJK 或 ASCII 收尾标点）就不重复补
		assert.equal(joinAllLines(["第一段。", "", "第二段"]), "第一段。第二段");
		assert.equal(joinAllLines(["ends.", "", "Next"]), "ends. Next");
	});

	it("keeps the space rule for ascii and mixed paragraph breaks", () => {
		assert.equal(joinAllLines(["English ends", "", "Next starts"]), "English ends Next starts");
		assert.equal(joinAllLines(["中文结尾", "", "English starts"]), "中文结尾 English starts");
	});

	it("does not insert a comma at an intra-paragraph line break", () => {
		// 段内折行（没有空行）不补逗号：中文之间仍直接接续
		assert.equal(joinAllLines(["用户在问", "这个操作的流程"]), "用户在问这个操作的流程");
	});
});

describe("stripUnpairedBackticks", () => {
	it("keeps a balanced code span", () => {
		assert.equal(stripUnpairedBackticks("a `code` b"), "a `code` b");
	});

	it("drops a dangling closer left behind by a head clip", () => {
		assert.equal(stripUnpairedBackticks("xt here` and more"), "xt here and more");
	});

	it("drops a dangling opener", () => {
		assert.equal(stripUnpairedBackticks("a `code and more"), "a code and more");
	});

	it("keeps balanced runs next to a dropped run", () => {
		assert.equal(stripUnpairedBackticks("`a` `b"), "`a` b");
	});

	it("handles multi-backtick runs with the same rule as marked", () => {
		assert.equal(stripUnpairedBackticks("``a`` `b"), "``a`` b");
		assert.equal(stripUnpairedBackticks("`a`` b`"), "`a`` b`");
	});
});

describe("escapeMarkdownHooks", () => {
	it("escapes an email-looking token so marked cannot eat the preceding escape tail", () => {
		// 根因：marked 的 email 自动链接把 CSI 尾巴的 `43m` 当成邮箱用户名的一部分吞掉
		assert.equal(escapeMarkdownHooks("pi-web-access@0.39.0"), "pi-web-access\\@0.39.0");
		assert.equal(escapeMarkdownHooks(`${CSI}pi-web-access@0.39.0`), `${CSI}pi-web-access\\@0.39.0`);
	});

	it("escapes an unmatched closing bracket but keeps a real link intact", () => {
		// 未配对的 `](` 会让 CSI 的 `[` 变成链接左括号
		assert.equal(escapeMarkdownHooks("see foo](bar) here"), "see foo\\](bar) here");
		// 配对的 `[a](b)` 是真链接：转义它会把可见文字从 `a` 改成 `[a](b)`（失真）
		assert.equal(escapeMarkdownHooks("a [label](http://x.dev) b"), "a [label](http://x.dev) b");
	});

	it("counts brackets over ANSI escapes, so a colored link is still a link", () => {
		assert.equal(escapeMarkdownHooks(`a ${CSI}[label${CSI}](http://x.dev) b`), `a ${CSI}[label${CSI}](http://x.dev) b`);
	});

	it("treats an unmatched bracket as unmatched once the opener is clipped away", () => {
		// 头部截断可能把 `[` 挤掉，窗口里只剩 `](` —— 此时它确实未配对
		assert.equal(escapeMarkdownHooks("label](http://x.dev) b"), "label\\](http://x.dev) b");
	});

	it("does not escape an at-sign inside a bare URL", () => {
		// URL 里插的反斜杠 marked 不会吃掉，渲染出来就成了带反斜杠的假 URL
		assert.equal(escapeMarkdownHooks("curl https://user:pass@localhost:8002/x"), "curl https://user:pass@localhost:8002/x");
		assert.equal(escapeMarkdownHooks("see www.example.com/a@b"), "see www.example.com/a@b");
		assert.equal(escapeMarkdownHooks("ftp://u:p@h/f"), "ftp://u:p@h/f");
	});

	it("still recognises a URL when a colour escape sits inside or before it", () => {
		// 彩虹着色给**每个单位**都前置一条颜色转义：按原始下标切片会把转义也算进词里，
		// `https://` 就永远匹配不上 —— URL 判词必须走**可见**字符（实测过的 bug）。
		assert.equal(
			escapeMarkdownHooks(`curl ${CSI}https://user:pass@localhost:8002/x`),
			`curl ${CSI}https://user:pass@localhost:8002/x`,
		);
		assert.equal(
			escapeMarkdownHooks(`curl https://${CSI}user:pass@localhost:8002/x`),
			`curl https://${CSI}user:pass@localhost:8002/x`,
		);
		assert.equal(escapeMarkdownHooks(`see ${CSI}www.example.com/a@b`), `see ${CSI}www.example.com/a@b`);
		// 对照组：转义开头的**普通** email 仍然要转义（不能因为前面有转义就误当成 URL）
		assert.equal(escapeMarkdownHooks(`${CSI}pi-web-access@0.39.0`), `${CSI}pi-web-access\\@0.39.0`);
	});

	it("escapes an at-sign when the URL's scheme was clipped away", () => {
		// 头部截断把 `https://` 挤掉、只剩 `pass@x.com/path` 时，email 规则照样会吃掉颜色转义的
		// 尾巴（实测），所以这种 `@` 仍要转义 —— “URL 开头完整”是必要条件。
		assert.equal(escapeMarkdownHooks(`${CSI}pass@x.com/path`), `${CSI}pass\\@x.com/path`);
		assert.equal(escapeMarkdownHooks("://user:pass@x.com/p"), "://user:pass\\@x.com/p");
	});

	it("leaves code span content alone", () => {
		// marked 对 code span 不做 escape 处理，那里的 `\@` 会原样显示成反斜杠加 at
		assert.equal(escapeMarkdownHooks("`a@b.com` and x@y.com"), "`a@b.com` and x\\@y.com");
	});

	it("is idempotent", () => {
		// 重复转义会把 `\@` 变成 `\\@`，渲染出来就成了反斜杠加 at
		const once = escapeMarkdownHooks("mail foo@bar.com and x](y");
		assert.equal(escapeMarkdownHooks(once), once);
	});

	it("counts the source's own escaped hooks as already escaped", () => {
		// 原文里本来就有 `\@` 时不该再插一个
		assert.equal(escapeMarkdownHooks("a\\@b.com"), "a\\@b.com");
		assert.equal(escapeMarkdownHooks("a\\\\@b.com"), "a\\\\\\@b.com", "偶数个反斜杠 = 未转义");
	});

	it("returns the input unchanged when there is nothing to escape", () => {
		assert.equal(escapeMarkdownHooks("plain text 中文 123"), "plain text 中文 123");
	});

	it("counts exactly the backslashes it inserts", () => {
		assert.equal(countMarkdownHooks("no hooks here"), 0);
		assert.equal(countMarkdownHooks("a@b.com"), 1);
		assert.equal(countMarkdownHooks("foo](bar"), 1);
		assert.equal(countMarkdownHooks("[a](b) c@d.com"), 1, "配对的 `]` 不计数");
		assert.equal(countMarkdownHooks("`a@b.com`"), 0, "code span 内不计数");
		assert.equal(countMarkdownHooks("https://u:p@h/x"), 0, "URL 内不计数");
		assert.equal(countMarkdownHooks(`curl ${CSI}https://u:p@h/x`), 0, "转义夹在 URL 里也不计数");
		assert.equal(countMarkdownHooks(`${CSI}pass@x.com/p`), 1, "scheme 被截掉就要计数");
		// 计数与转义结果必须同源：差值正好是插入的反斜杠数
		const text = "mixed a@b.com [x](y) z](w `c@d` https://u:p@h";
		assert.equal(escapeMarkdownHooks(text).length - text.length, countMarkdownHooks(text));
	});

	it("reserves the same width the escape pass will actually add", () => {
		const text = "mail foo@bar.com then see](bar";
		assert.equal(hookAwareWidth(text, widthOf), widthOf(text) + 2);
		assert.equal(hookAwareWidth(text, widthOf), widthOf(escapeMarkdownHooks(text)), "预留口径 = 转义后的实际宽度");
		assert.equal(hookAwareWidth("plain", widthOf), widthOf("plain"), "无钩子字符时与 widthOf 等价");
	});
});

describe("clipToTail / truncateTail", () => {
	it("returns the text unchanged when it fits", () => {
		assert.equal(clipToTail("abc", 3, widthOf), "abc");
		assert.equal(truncateTail("abc", 3, widthOf), "abc");
	});

	it("keeps the tail behind an ellipsis", () => {
		assert.equal(clipToTail("abcdef", 4, widthOf), "…def");
	});

	it("keeps the head before an ellipsis", () => {
		assert.equal(truncateTail("abcdef", 4, widthOf), "abc…");
	});

	it("drops a boundary space instead of leaving it floating before the ellipsis", () => {
		// 贪心取到 "ab " 后把尾巴上的空格去掉（这一行会短 1 列，但不会出现 `the …` 这种悬空空格）
		assert.equal(truncateTail("ab cdef", 4, widthOf), "ab" + ELLIPSIS);
	});

	it("never exceeds the budget when a wide char straddles the boundary", () => {
		assert.equal(clipToTail("ab中文", 4, widthOf), "…文");
		assert.ok(widthOf(clipToTail("ab中文", 4, widthOf)) <= 4);
		assert.ok(widthOf(clipToTail("ab中", 3, widthOf)) <= 3);
	});

	it("returns nothing when there is no room for the ellipsis", () => {
		assert.equal(clipToTail("abcdef", 1, widthOf), "");
		assert.equal(clipToTail("abcdef", 0, widthOf), "");
	});
});

describe("buildThinkingWindow", () => {
	it("renders one paragraph as a labelled single line", () => {
		assert.equal(render("hello world", 40), `${FIRST_PREFIX}hello world`);
	});

	it("trims the body and normalizes tabs", () => {
		assert.equal(render("\n  a\tb  \n", 40), `${FIRST_PREFIX}a b`);
	});

	it("returns the original markdown when there is nothing to show", () => {
		assert.equal(render("   \n\n  ", 40), "   \n\n  ");
		assert.equal(render("", 40), "");
	});

	it("always outputs exactly one line, no matter how many paragraphs the thinking has", () => {
		for (const md of ["a\n\nb\n\nc\n\nd\n\ne", "a\nb\nc", "一段\n\n二段\n\n三段", "x".repeat(500)]) {
			const out = render(md, 40);
			assert.equal(out.split("\n").length, 1, `出现了换行：${JSON.stringify(out)}`);
		}
	});

	it("joins paragraphs with no break so the next one continues the previous line", () => {
		// 空行分段被跳过：上一段结尾直接接续下一段开头；ASCII 之间补空格，中文段落接缝补逗号
		assert.equal(render("first para\n\nsecond para\n\nthird", 60), `${FIRST_PREFIX}first para second para third`);
		assert.equal(render("第一段\n\n第二段", 60), `${FIRST_PREFIX}第一段，第二段`);
	});

	it("keeps a paragraph on one line by joining its own newlines", () => {
		assert.equal(render("line one\nline two", 40), `${FIRST_PREFIX}line one line two`);
	});

	it("keeps the whole thinking when it fits, without an ellipsis", () => {
		assert.equal(render("short thinking", 40), `${FIRST_PREFIX}short thinking`);
	});

	it("pushes the front out and marks it with an ellipsis when the thinking is too wide", () => {
		const text = "one two three four five six seven";
		const line = render(text, 20);
		assert.ok(line.startsWith(FIRST_PREFIX + ELLIPSIS));
		assert.ok(widthOf(line) <= 20);
		// 行尾永远是原文的结尾（最新写下的 token）
		const tail = line.slice(FIRST_PREFIX.length + 1);
		assert.ok(text.endsWith(tail), `tail ${JSON.stringify(tail)} 不是原文后缀`);
	});

	it("does not pad a short last paragraph up to a full line", () => {
		// 短 thinking 不回填：行尾就是最新内容本身，不会把被顶出去的开头拉回来拼满
		// 全 CJK：宽度 40 扣掉右侧留白 5 列 = 35，正文预算 28 列
		//   = `…`(1) + 11 个「中」(22) + 段落逗号 `，`(2) + `短`(2) = 27（第 12 个「中」要 2 列，只剩 1 列放不下）
		const line = render("中".repeat(60) + "\n\n短", 40);
		assert.equal(line, `${FIRST_PREFIX}${ELLIPSIS}${"中".repeat(11)}，短`);
		assert.ok(line.endsWith("短"), `行尾必须是最新内容：${JSON.stringify(line)}`);
	});

	it("leaves the tail blank when a short final paragraph does not fill the line", () => {
		// 定型后也不补行：整行宽度就是内容本身，明显不满就留白
		const line = render("开头写了一些内容\n\n尾", 60);
		assert.equal(line, `${FIRST_PREFIX}开头写了一些内容，尾`);
		assert.ok(widthOf(line) < 60, `不该被补满整行：${widthOf(line)}`);
	});

	it("renders the same scrolling line while streaming and after it settles", () => {
		// 没有 isStreaming 分支了：流式与定型是同一套逻辑，形态只随内容长度变化
		const md = "第一段的内容\n\n第二段的内容\n\n尾";
		assert.equal(render(md, 60), render(md, 60));
		assert.equal(render(md, 60), `${FIRST_PREFIX}第一段的内容，第二段的内容，尾`);
	});

	it("grows the tail token by token without ever restarting the line", () => {
		// 逐 token 追加：行尾始终是最新内容，前缀单调延长（或被 `…` 顶掉头部），不另起一行
		const head = "第一段的内容在这里写了不少字\n\n第二段也写了一些内容\n\n";
		let previous = "";
		for (const tail of ["尾", "尾巴", "尾巴收", "尾巴收尾了"]) {
			const line = render(head + tail, 60);
			assert.equal(line.split("\n").length, 1);
			assert.ok(line.endsWith(tail), `行尾不是最新 token：${JSON.stringify(line)}`);
			if (previous !== "") assert.ok(widthOf(line) >= widthOf(previous), "行宽不该回退");
			previous = line;
		}
	});

	it("keeps the rendered line within the available width", () => {
		const cases = [
			"a".repeat(200),
			"中文".repeat(80),
			"first `code span` tail",
			"first para\n\n" + "中文English mixed 混排 ".repeat(20),
			"x".repeat(30) + "\n\n" + "y".repeat(30) + "\n\n" + "z".repeat(30),
			"中文".repeat(60) + "\n\n尾",
			"`cut code span`\n\n尾\n\n再一段",
			"head `span` tail\n\n" + "x".repeat(3),
		];
		for (const text of cases) {
			for (const width of [8, 12, 20, 40, 80]) {
				const line = render(text, width);
				assert.equal(line.split("\n").length, 1, `出现了换行：${JSON.stringify(line)}`);
				assert.ok(widthOf(line) <= width, `宽度 ${widthOf(line)} > ${width}：${JSON.stringify(line)}`);
			}
		}
	});

	it("keeps the rendered line inside the right inset once the terminal is wide enough", () => {
		// 宽终端上右侧留白生效：出口行不许碰到右边界（顶格减去 RIGHT_INSET 列）
		const cases = ["a".repeat(200), "中文".repeat(80), "first para\n\n" + "中文English mixed 混排 ".repeat(20)];
		for (const text of cases) {
			for (const width of [20, 40, 80]) {
				const line = render(text, width);
				assert.ok(
					widthOf(line) <= width - RIGHT_INSET,
					`宽度 ${widthOf(line)} 顶到了右边界（应 ≤ ${width - RIGHT_INSET}）：${JSON.stringify(line)}`,
				);
			}
		}
	});

	it("keeps backticks balanced inside the line so marked cannot merge lines", () => {
		// 头部截断会切在 code span 中间：落单的闭合反引号必须被删掉
		const text = "aaaa `inline code` bbbb\n\ncccc `another one` dddd";
		const line = render(text, 24);
		assert.equal(line.split("\n").length, 1);
		assertBalancedBackticks(line);
	});

	it("does not leak an empty line when the content ends with a paragraph break", () => {
		assert.equal(render("done thinking\n\n", 40), `${FIRST_PREFIX}done thinking`);
	});

	it("wraps the label in italic-off/on codes when ansi is enabled", () => {
		const line = buildThinkingWindow("x", 40, widthOf, true);
		assert.equal(line, `${ITALIC_OFF}${FIRST_PREFIX}${"\u001b[3m"}x`);
	});

	it("keeps the content budget narrower by the label width", () => {
		const text = "abcdefghij";
		// 标签 `Think: ` = 7 列；宽度 14 扣留白 5 列 → 9 列（刚好放得下标签 + `…` + 1 列）
		// → 正文预算 2 → `…` + 1 个字符
		assert.equal(render(text, 14), `${FIRST_PREFIX}…j`);
	});

	it("drops the label instead of overflowing when the terminal is too narrow for it", () => {
		// 宽度 8 < 标签 7 列 + `…` + 1 列正文：丢掉标签，正文独占整行
		const line = render("abcdefghij", 8);
		assert.equal(line, `${ELLIPSIS}defghij`);
		assert.ok(widthOf(line) <= 8);
	});

	it("renders no bar gutter", () => {
		const line = render("x".repeat(60) + "\n\nshort", 40);
		assert.ok(line.startsWith(HEADER_LABEL), `标签必须顶格：${JSON.stringify(line)}`);
		assert.ok(!line.includes("│"), `不该有竖线：${JSON.stringify(line)}`);
	});
});

/**
 * 右侧留白（用户 2026-10-27 定为 3 列，2026-12-08 改为 5 列）：滚动行**不顶格**到右边界，
 * 可见长度收窄到「顶格 − RIGHT_INSET 列」；屏幕上再加上 Markdown 组件自身的右内边距。
 *
 * 留白只在放得下的时候扣：扣完 5 列还必须留得下「`Think: ` 标签 + `…` + 至少 1 列正文」，
 * 否则宁可顶格 —— 窄终端上为了留白把标签挤掉是本末倒置。
 */
describe("buildThinkingWindow right inset", () => {
	it("saturates RIGHT_INSET columns short of the right edge while scrolling", () => {
		const width = 60;
		const line = render("x".repeat(200), width);
		assert.equal(widthOf(line), width - RIGHT_INSET, `应正好停在留白前：${JSON.stringify(line)}`);
	});

	it("clips the head RIGHT_INSET columns earlier than it used to", () => {
		// 34 列正文：不扣留白时预算 35 列 ⇒ 全显示无 `…`；扣了留白预算 30 列 ⇒ 必须头部截断。
		// 这条用例正是「留白真的生效了」的判别器（宽度断言在两种实现下都成立）。
		const line = render("a".repeat(34), 40);
		assert.ok(line.startsWith(FIRST_PREFIX + ELLIPSIS), `应提前头部截断：${JSON.stringify(line)}`);
		assert.equal(widthOf(line), 40 - RIGHT_INSET);
		assert.ok(line.endsWith("a"), `行尾仍是最新 token：${JSON.stringify(line)}`);
	});

	it("leaves a line alone that already fits inside the inset", () => {
		// 短 thinking 本来就没到右边界，留白不该改变它一个字符
		assert.equal(render("hello world", 40), `${FIRST_PREFIX}hello world`);
		assert.equal(render("第一段\n\n第二段", 60), `${FIRST_PREFIX}第一段，第二段`);
	});

	it("gives the inset up rather than dropping the Think: label", () => {
		// 宽度 11：扣 5 列只剩 6，装不下「标签 7 + `…` 1 + 正文 1」⇒ 不扣留白，标签保住。
		// 宽度 8 连标签都放不下 ⇒ 整条正文占满（这两格宽度下留白前的行为逐字不变）。
		assert.equal(render("abcdefghij", 11), `${FIRST_PREFIX}${ELLIPSIS}hij`);
		assert.equal(render("abcdefghij", 8), `${ELLIPSIS}defghij`);
	});

	it("applies the inset from the first width that can still hold the label", () => {
		// 宽度 14：扣 5 列剩 9 = 标签 7 + `…` 1 + 正文 1，刚好够 ⇒ 留白生效、标签仍在
		const line = render("abcdefghij", 14);
		assert.ok(line.startsWith(FIRST_PREFIX), `标签应保住：${JSON.stringify(line)}`);
		assert.ok(widthOf(line) <= 14 - RIGHT_INSET, `留白应生效：${JSON.stringify(line)}`);
	});
});

/**
 * `/thinkflow off` 的行行模式：整行宽度就是切行单位。
 *
 * 与滚动模式共用同一套预算（`rowBudget` 就是 `buildThinkingWindow` 里那三行的搬运），
 * 所以右侧 `RIGHT_INSET` 列留白、`Think: ` 标签、宽终端顶格退让的规则在两种模式下**逐格相同**。
 */
describe("rowBudget", () => {
	it("mirrors the rolling-line budget: right inset, label, content width", () => {
		const budget = rowBudget(80, widthOf);
		assert.equal(budget.width, 80 - RIGHT_INSET);
		assert.equal(budget.label, HEADER_LABEL);
		assert.equal(budget.labelWidth, widthOf(HEADER_LABEL));
		assert.equal(budget.contentWidth, budget.width - budget.labelWidth);
	});

	it("drops the right inset before it drops the label", () => {
		// 14 - 5 = 9 ≥ 「标签 7 + `…` 1 + 正文 1」⇒ 留白生效、标签保住
		const roomy = rowBudget(14, widthOf);
		assert.equal(roomy.width, 14 - RIGHT_INSET);
		assert.equal(roomy.label, HEADER_LABEL);
		// 11 - 5 = 6 < 9 ⇒ 不扣留白，宁可顶格也要保住标签
		const tight = rowBudget(11, widthOf);
		assert.equal(tight.width, 11);
		assert.equal(tight.label, HEADER_LABEL);
		// 8 连「标签 + `…` + 1 列」都放不下 ⇒ 丢掉标签，正文独占整行
		const tiny = rowBudget(8, widthOf);
		assert.equal(tiny.label, "");
		assert.equal(tiny.labelWidth, 0);
		assert.equal(tiny.contentWidth, tiny.width);
	});

	it("falls back to 80 columns for missing or silly widths", () => {
		assert.equal(rowBudget(0, widthOf).width, 80 - RIGHT_INSET);
		assert.equal(rowBudget(Number.NaN, widthOf).width, 80 - RIGHT_INSET);
	});
});

/** 把若干行的可见宽度加总（切行不变量：每行都不超过它自己的预算）。 */
function totalWidth(rows: readonly string[]): number {
	return rows.reduce((sum, row) => sum + widthOf(row), 0);
}

describe("splitThinkingRows", () => {
	it("takes the label out of the first row only, then uses the full width", () => {
		// 80 列 ⇒ width 75、首行正文 68、后续行 75
		const budget = rowBudget(80, widthOf);
		const rows = splitThinkingRows("a".repeat(68 + 75 + 3), budget, widthOf);
		assert.deepEqual(
			rows.map((row) => row.length),
			[68, 75, 3],
			`首行吃满 contentWidth，后续每行吃满 width：${JSON.stringify(rows.map((row) => row.length))}`,
		);
	});

	it("keeps a wide character whole at the row boundary", () => {
		const budget = rowBudget(20, widthOf);
		// contentWidth 8 列 = 4 个汉字；第 5 个必须整字进第二行
		const rows = splitThinkingRows("一二三四五六七", budget, widthOf);
		assert.deepEqual(rows, ["一二三四", "五六七"]);
		for (const row of rows) assert.ok(widthOf(row) <= budget.width, `超宽：${row}`);
	});

	it("never exceeds the first-row budget with the label, nor the later-row budget", () => {
		const budget = rowBudget(20, widthOf);
		const rows = splitThinkingRows("中".repeat(40), budget, widthOf);
		assert.ok(widthOf(rows[0]) <= budget.contentWidth, `首行超预算：${widthOf(rows[0])}`);
		for (const row of rows.slice(1)) assert.ok(widthOf(row) <= budget.width, `后续行超预算：${widthOf(row)}`);
	});

	it("returns one row when everything fits, and none for empty text", () => {
		assert.deepEqual(splitThinkingRows("短", rowBudget(80, widthOf), widthOf), ["短"]);
		assert.deepEqual(splitThinkingRows("", rowBudget(80, widthOf), widthOf), []);
	});

	it("never splits a surrogate pair", () => {
		// 假 widthOf 把每个码点算 1 列（含代理对），所以边界一定落在某个 emoji 中间
		const budget = rowBudget(20, widthOf);
		const rows = splitThinkingRows("😀".repeat(30), budget, widthOf);
		for (const row of rows) {
			assert.equal(row.startsWith("\udc00") || row.startsWith("\udfff"), false, `切出半个代理对：${JSON.stringify(row)}`);
			assert.equal(/[\ud800-\udbff]$/.test(row), false, `行尾留下半个代理对：${JSON.stringify(row)}`);
		}
		assert.equal(totalWidth(rows), 30, "切行不许丢字符也不会造字符");
	});

	it("does not lose characters when a row has no room at all", () => {
		// 极窄：contentWidth 可能小于一个宽字符 —— 也必须每行至少前进一个码点，不许死循环、不许吞字符
		const budget = rowBudget(9, widthOf);
		const rows = splitThinkingRows("中".repeat(6), budget, widthOf);
		assert.equal(totalWidth(rows), 12, "每行至少放一个宽字符");
	});
});

/**
 * `/thinkflow off` 的出口：取当前那一行、清落单反引号、转义 markdown 钩子、兜底截断，再按需夹 faint。
 */
describe("buildThinkingRowView", () => {
	it("renders only the current row, with the label on the first one", () => {
		assert.deepEqual(buildThinkingRowView("abc", 80, widthOf, false), { line: HEADER_LABEL + "abc", rows: 1 });

		// 20 列 ⇒ width 15、首行正文 8、后续每行 15 ⇒ 100 个 a：8 + 15×6 = 98，剩 2 个在最后一行
		const many = buildThinkingRowView("a".repeat(100), 20, widthOf, false);
		assert.equal(many.rows, 8);
		assert.equal(many.line, "a".repeat(2), `应只剩最后一行：${many.line}`);
	});

	it("can render an earlier row (the fade-out beat)", () => {
		const text = "a".repeat(100);
		assert.equal(buildThinkingRowView(text, 20, widthOf, false, { index: 0 }).line, HEADER_LABEL + "a".repeat(8));
		assert.equal(buildThinkingRowView(text, 20, widthOf, false, { index: 1 }).line, "a".repeat(15));
	});

	it("clamps an out-of-range index instead of returning an empty line", () => {
		const text = "abcdef";
		assert.equal(buildThinkingRowView(text, 80, widthOf, false, { index: 99 }).line, HEADER_LABEL + "abcdef");
		assert.equal(buildThinkingRowView(text, 80, widthOf, false, { index: -3 }).line, HEADER_LABEL + "abcdef");
	});

	it("wraps the line in faint escapes only when asked, and keeps the text identical", () => {
		const plainLine = buildThinkingRowView("abc", 80, widthOf, true).line;
		const faint = buildThinkingRowView("abc", 80, widthOf, true, { faint: true }).line;
		assert.equal(faint, FAINT_ON + plainLine + FAINT_OFF);
		assert.equal(plainLine.includes(FAINT_ON), false);
	});

	it("emits no escapes at all when ansi is off", () => {
		const out = buildThinkingRowView("abc", 80, widthOf, false, { faint: true });
		assert.equal(out.line.includes("\u001b"), false);
	});

	it("keeps every row within budget, balanced, and escaped at a markdown-hook boundary", () => {
		// `@` 与未配对的 `]` 都可能落在某一行内部的边界上；落单反引号由切行切出来
		const text = "a".repeat(8) + " foo@bar.com ](x) `tick";
		const view = buildThinkingRowView(text, 20, widthOf, false);
		assert.ok(view.rows > 1, "这条用例必须真的跨行");
		for (let index = 0; index < view.rows; index++) {
			const row = buildThinkingRowView(text, 20, widthOf, false, { index }).line;
			const budget = rowBudget(20, widthOf);
			assert.ok(hookAwareWidth(row, widthOf) <= budget.width, `超宽：${JSON.stringify(row)}`);
			assertBalancedBackticks(row);
			assert.equal(row.includes("](x)"), false, `未配对的 ] 必须被转义：${JSON.stringify(row)}`);
		}
	});

	it("truncates a single unbreakable token instead of letting pi wrap it", () => {
		const view = buildThinkingRowView("x".repeat(300), 12, widthOf, false);
		// 12 列扣不下 5 列留白（装不下「标签 + `…` + 1 列」）⇒ width 12、首行正文 5
		// ⇒ (300 - 5) / 12 = 24 行余 7 ⇒ 共 26 行
		assert.equal(view.rows, 26, `切行数不对：${view.rows}`);
		assert.ok(widthOf(view.line) <= rowBudget(12, widthOf).width, `超宽：${widthOf(view.line)}`);
	});

	it("survives a width too narrow to hold even one wide character", () => {
		const view = buildThinkingRowView("中文", 6, widthOf, false);
		assert.equal(view.line.includes("\n"), false);
		assert.ok(widthOf(view.line) <= 6, `超宽：${widthOf(view.line)}`);
	});

	it("returns the raw markdown for empty input", () => {
		assert.deepEqual(buildThinkingRowView("", 80, widthOf, false), { line: "", rows: 0 });
		assert.deepEqual(buildThinkingRowView("   \n\n ", 80, widthOf, false), { line: "   \n\n ", rows: 0 });
	});
});

/**
 * 换行的相位状态机（`/thinkflow off` 的两拍过渡）。
 *
 * 终端格子做不了真叠加，所以在时间上错开成两拍：老行淡出 → 新行淡入 → 常态。
 * 每行只花两个 delta 的时间，delta 间隔 20–80ms ⇒ 约 60–100ms 收敛。
 *
 * **正在填的那一行不显示**（`flowRowIndex`）：屏幕上那一行的内容只在换行那一刻变一次，
 * 填入过程完全不可见 —— 用户 2026-12-08 定的口径（“行满一行就切换一次”，而不是新行从左
 * 到右流式长出来）。唯一的例外是还没有完整行的时候（`rows <= 1`）。
 *
 * 状态机是纯函数、不碰全局：调用方存 `FlowState`。`width` 参与判断是为了让
 * resize / 宽度变化**不重放**动画（否则用户 resize 一次，所有旧行都会重演一遍淡入淡出）。
 */
describe("advanceFlow", () => {
	it("settles on the current row for the first frame and after a width change", () => {
		assert.deepEqual(advanceFlow(undefined, 1, 80), {
			state: { rows: 1, width: 80, phase: "settle" },
			index: 0,
			faint: false,
		});
		// 宽度变了（终端 resize）：不重放动画，直接落在当前行
		assert.deepEqual(advanceFlow({ rows: 5, width: 80, phase: "out" }, 5, 60), {
			state: { rows: 5, width: 60, phase: "settle" },
			index: 3,
			faint: false,
		});
	});

	it("shows the last filled row, never the one still being filled", () => {
		// 5 行 ⇒ 显示第 3 行（index 3）：第 4 行还在被 token 填，必须看不见
		assert.deepEqual(advanceFlow(undefined, 5, 80), {
			state: { rows: 5, width: 80, phase: "settle" },
			index: 3,
			faint: false,
		});
		// 首行还没填满时没有可显示的另一行，例外地显示它自己
		assert.equal(advanceFlow(undefined, 1, 80).index, 0);
	});

	it("keeps the shown row frozen while the last row keeps growing", () => {
		// 正在填的那一行每来一个 token 都会重写自己，但屏幕上是**上一行**，一点不动
		assert.deepEqual(advanceFlow({ rows: 2, width: 80, phase: "settle" }, 2, 80), {
			state: { rows: 2, width: 80, phase: "settle" },
			index: 0,
			faint: false,
		});
	});

	it("does not animate the first row filling up", () => {
		// 1 → 2 行：第一行刚填满，而屏幕上本来就一直在显示它（可见行没变）
		// ⇒ 不淡出（否则淡出与淡入是同一行，只会闪一下）
		assert.deepEqual(advanceFlow({ rows: 1, width: 80, phase: "settle" }, 2, 80), {
			state: { rows: 2, width: 80, phase: "settle" },
			index: 0,
			faint: false,
		});
	});

	it("fades the previous row out on the frame a new one is filled", () => {
		// 2 → 3 行：第 2 行填满 ⇒ 淡出换行前屏幕上的第 0 行（不是刚填满的第 1 行）
		assert.deepEqual(advanceFlow({ rows: 2, width: 80, phase: "settle" }, 3, 80), {
			state: { rows: 3, width: 80, phase: "out" },
			index: 0,
			faint: true,
		});
	});

	it("fades the newly filled row in on the next frame, then settles it", () => {
		assert.deepEqual(advanceFlow({ rows: 3, width: 80, phase: "out" }, 3, 80), {
			state: { rows: 3, width: 80, phase: "in" },
			index: 1,
			faint: true,
		});
		assert.deepEqual(advanceFlow({ rows: 3, width: 80, phase: "in" }, 3, 80), {
			state: { rows: 3, width: 80, phase: "settle" },
			index: 1,
			faint: false,
		});
	});

	it("restarts the fade when another row fills during a transition", () => {
		// 淡出途中又满了一行：接着淡出**当前可见**那一行（第 0 行），不跳过它
		assert.deepEqual(advanceFlow({ rows: 3, width: 80, phase: "out" }, 4, 80), {
			state: { rows: 4, width: 80, phase: "out" },
			index: 1,
			faint: true,
		});
	});

	it("never asks for a negative row index", () => {
		assert.equal(advanceFlow(undefined, 0, 80).index, 0);
		assert.equal(advanceFlow({ rows: 0, width: 80, phase: "settle" }, 0, 80).index, 0);
	});
});

describe("flowRowIndex", () => {
	it("points at the last filled row, and at row 0 while it is still growing", () => {
		assert.equal(flowRowIndex(0), 0);
		assert.equal(flowRowIndex(1), 0);
		assert.equal(flowRowIndex(2), 0);
		assert.equal(flowRowIndex(3), 1);
		assert.equal(flowRowIndex(7), 5);
	});
});

/**
 * 第 0 行的出口预算必须**先扣标签**：标签 7 列是随后才拼上去的，而 `@` 的转义会让原文变长。
 * 不扣的话，`hookAwareWidth(出口行)` 会是 `labelWidth + budget.width`，既破坏「原文宽度 ≤ 预算」
 * 这条不变量，也让 `truncateTail` 可能切在刚插入的 `\@` 中间 —— 屏幕上留下一个裸反斜杠。
 */
describe("buildThinkingRowView row-0 budget", () => {
	it("never leaves a bare backslash when a later row has to be truncated", () => {
		// 回归（2026-12-08，行行模式成为默认后暴露）：`@` 密集的正文里每一行都要重新截一次，
		// 假如先转义再截，截断点会落在 `\` 与 `@` 之间，屏幕上就多一个裸反斜杠。
		const text = "The packages entry needs full dependency graph of pi-web-access@0.39.0 — same as 0.38.0 " + "a@b.com ".repeat(40);
		for (const index of [0, 1, 2, 3]) {
			const line = buildThinkingRowView(text, 78, widthOf, false, { index }).line;
			assert.equal(/\\(?!@|\\)/.test(line), false, `第 ${index} 行有裸反斜杠：${JSON.stringify(line)}`);
			assert.equal(/(^|[^\\])\\$/.test(line), false, `第 ${index} 行以单个反斜杠收尾：${JSON.stringify(line)}`);
			assert.ok(hookAwareWidth(line, widthOf) <= rowBudget(78, widthOf).width, `第 ${index} 行超宽`);
		}
	});

	it("keeps the first row's escaped raw width inside contentWidth, not the full line width", () => {
		// 20 列 ⇒ width 17、contentWidth 10。一整行 `@` 每个都会插一个反斜杠 ⇒ 原文宽度要 +10。
		const budget = rowBudget(20, widthOf);
		const view = buildThinkingRowView("@".repeat(10), 20, widthOf, false, { index: 0 });
		assert.ok(
			hookAwareWidth(view.line, widthOf) <= budget.width,
			`第 0 行原文宽度 ${hookAwareWidth(view.line, widthOf)} 超出整行预算 ${budget.width}：${JSON.stringify(view.line)}`,
		);
		assert.equal(view.line.endsWith("\\"), false, `不该留下裸反斜杠残尾：${JSON.stringify(view.line)}`);
	});

	it("does not cut an inserted escape pair in half at the first row's edge", () => {
		// 一行 `a@` 重复：转义插在 `@` 前。切在 `\` 与 `@` 之间就会漏一个裸反斜杠。
		const text = "a@".repeat(20);
		for (let index = 0; index < 3; index++) {
			const line = buildThinkingRowView(text, 20, widthOf, false, { index }).line;
			assert.equal(/(^|[^\\])\\$/.test(line), false, `第 ${index} 行以单个反斜杠收尾（切断了转义对）：${JSON.stringify(line)}`);
			assert.equal(/\\[^@\\]/.test(line), false, `第 ${index} 行有孤立反斜杠：${JSON.stringify(line)}`);
		}
	});
});
