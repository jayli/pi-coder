/**
 * Tests for render.ts — memory 四个工具块的展示形态纯逻辑。
 *
 * Run with:  node --test clients/pi/extensions/memory/render.test.ts
 *
 * render.ts 不 import pi / pi-tui，所以这里直接断言结局分类、标题装饰、树前缀、预览截断
 * 这些**决定**（上色与折行在 index.ts 那侧，由 index.test.ts 走真加载器覆盖）。与
 * background-tasks/render.test.ts 同形。
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	BODY_INDENT,
	GUTTER_WIDTH,
	MEMORY_META_KEYS,
	MEMORY_READ_GROUP_TITLE,
	MEMORY_WRITE_GROUP_TITLE,
	PREVIEW_MAX_LINES,
	SEARCH_PREVIEW_MAX_LINES,
	TREE_LAST,
	TREE_PIPE,
	classifyMemoryToolOutcome,
	formatMemoryTime,
	memoryListEntrySegments,
	memoryMetaKeyLength,
	memoryReadGroupCountText,
	memoryReadGroupRowSegments,
	memoryReadGroupRowSegmentLines,
	memoryPreviewRows,
	memoryReadBodyLines,
	memoryReadHeaderLineCount,
	memoryResultTreePrefixes,
	memorySearchHeadingSegments,
	memoryTitleMetaText,
	memoryToolTitleParts,
	parseMemoryReadHeader,
	previewMoreLinesHint,
	truncateSingleLine,
	visibleWidth,
} from "./render.ts";

describe("结局分类（读 details.action）", () => {
	it("isError 优先于 details 里的任何字段", () => {
		assert.equal(classifyMemoryToolOutcome(true, { action: "created" }), "error");
		assert.equal(classifyMemoryToolOutcome(true, undefined), "error");
	});

	it("rejected / blocked / not_found 算 declined（没办成但不是错）", () => {
		assert.equal(classifyMemoryToolOutcome(false, { action: "rejected" }), "declined");
		assert.equal(classifyMemoryToolOutcome(false, { action: "blocked" }), "declined");
		assert.equal(classifyMemoryToolOutcome(false, { action: "not_found" }), "declined");
	});

	it("成功 action 都算 success", () => {
		for (const action of ["created", "updated", "list", "read", "deleted", "search"]) {
			assert.equal(classifyMemoryToolOutcome(false, { action }), "success", `action=${action}`);
		}
	});

	it("details 缺失 / 非对象 / action 非字符串 → success（旧形状按成功画，见 render.ts）", () => {
		assert.equal(classifyMemoryToolOutcome(false, undefined), "success");
		assert.equal(classifyMemoryToolOutcome(false, null), "success");
		assert.equal(classifyMemoryToolOutcome(false, "not-an-object"), "success");
		assert.equal(classifyMemoryToolOutcome(false, { action: 42 }), "success");
		assert.equal(classifyMemoryToolOutcome(false, {}), "success");
	});
});

describe("标题装饰（工具块只有圆点、无任何标记）", () => {
	it("success → 绿点；declined / pending → 灰点；error → 红点", () => {
		assert.deepEqual(memoryToolTitleParts("success"), { dotSlot: "success" });
		assert.deepEqual(memoryToolTitleParts("declined"), { dotSlot: "dim" });
		assert.deepEqual(memoryToolTitleParts("pending"), { dotSlot: "dim" });
		assert.deepEqual(memoryToolTitleParts("error"), { dotSlot: "error" });
	});

	it("标题 parts 里没有标记字段（✔ / ✘ 都不属于工具块）", () => {
		for (const outcome of ["success", "declined", "pending", "error"] as const) {
			const parts = memoryToolTitleParts(outcome) as Record<string, unknown>;
			assert.deepEqual(Object.keys(parts), ["dotSlot"], `${outcome}：只有 dotSlot 一个字段`);
		}
	});
});

describe("树前缀", () => {
	it("0 行 → 空数组；1 行 → 只有 └；多行 → 除末行外 │", () => {
		assert.deepEqual(memoryResultTreePrefixes(0), []);
		assert.deepEqual(memoryResultTreePrefixes(1), [TREE_LAST]);
		assert.deepEqual(memoryResultTreePrefixes(3), [TREE_PIPE, TREE_PIPE, TREE_LAST]);
	});

	it("└ 只在末行出现一次", () => {
		const prefixes = memoryResultTreePrefixes(5);
		assert.equal(prefixes.filter((p) => p === TREE_LAST).length, 1);
		assert.equal(prefixes[4], TREE_LAST);
	});
});

describe("几何常量（与 plan / 后台任务块同一张表）", () => {
	it("• 列 0、│/└ 列 2、正文列 4（正文对齐工具名首字母 m）", () => {
		assert.equal(BODY_INDENT, "  ", "正文树前导缩进 2 列");
		assert.equal(BODY_INDENT.length, 2);
		assert.equal(GUTTER_WIDTH, 2, "树形 gutter 2 列（box-drawing 字符 + 空格）");
		assert.equal(TREE_PIPE, "│ ");
		assert.equal(TREE_LAST, "└ ");
	});
});

describe("元信息字段名着色段（syntaxKeyword）", () => {
	it("白名单就是结果头的那四个字段（顺序即渲染顺序）", () => {
		assert.deepEqual([...MEMORY_META_KEYS], ["name", "type", "modified", "description"]);
	});

	it("四个字段名返回 key + 冒号的长度", () => {
		assert.equal(memoryMetaKeyLength("name: one"), 5);
		assert.equal(memoryMetaKeyLength("type: project"), 5);
		assert.equal(memoryMetaKeyLength("modified: 2026-10-17T14:57:46.888Z"), 9);
		assert.equal(memoryMetaKeyLength("description: 一句话说明"), 12);
	});

	it("非字段行返回 0（正文 / 单句结果 / 缩进过的同形行）", () => {
		assert.equal(memoryMetaKeyLength("body line 1"), 0);
		assert.equal(memoryMetaKeyLength('No memory named "x".'), 0);
		assert.equal(memoryMetaKeyLength(""), 0);
		assert.equal(memoryMetaKeyLength("  name: indented"), 0, "行首必须是字段名");
		assert.equal(memoryMetaKeyLength("name = one"), 0, "必须是冒号");
		assert.equal(memoryMetaKeyLength("names: one"), 0, "白名单整词匹配，不是前缀");
		assert.equal(memoryMetaKeyLength("**Why:** 原因"), 0, "正文里别的同形行不入选");
	});
});

describe("列表 / 检索行的字段着色分段（名字 syntaxKeyword、括号元信息 muted）", () => {
	it("memory_read 列表行：`- name`、` (type, date)`、` — description` 三段", () => {
		assert.deepEqual(
			memoryListEntrySegments("- alilang-interception-detectable-by-tls-issuer (project, 2026-10-21) — 判断某个站点"),
			[
				{ slot: "syntaxKeyword", text: "- alilang-interception-detectable-by-tls-issuer" },
				{ slot: "muted", text: " (project, 2026-10-21)" },
				{ slot: "text", text: " — 判断某个站点" },
			],
		);
	});

	it("列表行没有日期时括号同样着色；没描述时不多出空段", () => {
		assert.deepEqual(memoryListEntrySegments("- one (user) — first"), [
			{ slot: "syntaxKeyword", text: "- one" },
			{ slot: "muted", text: " (user)" },
			{ slot: "text", text: " — first" },
		]);
		assert.deepEqual(memoryListEntrySegments("- one (reference)"), [
			{ slot: "syntaxKeyword", text: "- one" },
			{ slot: "muted", text: " (reference)" },
		]);
	});

	it("非列表行原样单段 text（不匹配就不着色）", () => {
		for (const line of ['No memory named "x".', "## one (user)", "", "body line"]) {
			assert.deepEqual(memoryListEntrySegments(line), [{ slot: "text", text: line }], line);
		}
	});

	it("memory_search 命中标题行 `## name (type)` 两段；其他行原样 text", () => {
		assert.deepEqual(memorySearchHeadingSegments("## hit-1 (user)"), [
			{ slot: "syntaxKeyword", text: "## hit-1" },
			{ slot: "muted", text: " (user)" },
		]);
		for (const line of ["description 1", "snippet 1", "## title without type", ""]) {
			assert.deepEqual(memorySearchHeadingSegments(line), [{ slot: "text", text: line }], line);
		}
	});
});

describe("折叠态预览预算（读一条只到 description）", () => {
	it("头行数 = 第一个空行之前的源行数", () => {
		assert.equal(memoryReadHeaderLineCount(["name: x", "type: user", "modified: t", "description: d", "", "body"]), 4);
		assert.equal(memoryReadHeaderLineCount(["name: x", "", "body"]), 1);
	});

	it("解析元信息头：四个字段去首尾空白，未知键忽略", () => {
		const header = parseMemoryReadHeader([
			"name: one",
			"type: feedback",
			"modified: 2026-10-28T13:40:21.741Z",
			"description: 一句话说明 ",
			"",
			"body",
		]);
		assert.deepEqual(header, {
			name: "one",
			type: "feedback",
			modified: "2026-10-28T13:40:21.741Z",
			description: "一句话说明",
		});
		assert.deepEqual(parseMemoryReadHeader(["No memory named \"x\"."]), {}, "没有空行 / 头 → 空对象");
		assert.deepEqual(parseMemoryReadHeader(["name: x", "unknown: y", "", "body"]), { name: "x" });
	});

	it("正文行 = 第一个空行之后的所有源行（无空行 → 空）", () => {
		assert.deepEqual(memoryReadBodyLines(["name: x", "type: user", "", "line1", "line2"]), ["line1", "line2"]);
		assert.deepEqual(memoryReadBodyLines(["name: x", "type: user"]), []);
		assert.deepEqual(memoryReadBodyLines(["", "name: x"]), []);
	});

	it("时间格式化成 YYYY-MM-DD HH:MM:SS（不转时区，按 ISO 前 19 字符）", () => {
		assert.equal(formatMemoryTime("2026-10-28T13:40:21.741Z"), "2026-10-28 13:40:21");
		assert.equal(formatMemoryTime(" 2026-10-28T13:40:21Z "), "2026-10-28 13:40:21");
		assert.equal(formatMemoryTime("unknown"), "unknown", "非 ISO 原样返回");
		assert.equal(formatMemoryTime("  "), "");
	});

	it("标题括号元信息：type · 时间，缺一项就只留另一项", () => {
		assert.equal(
			memoryTitleMetaText({ type: "feedback", modified: "2026-10-28T13:40:21.741Z" }),
			"feedback · 2026-10-28 13:40:21",
		);
		assert.equal(memoryTitleMetaText({ type: "project" }), "project");
		assert.equal(memoryTitleMetaText({ modified: "2026-10-28T13:40:21Z" }), "2026-10-28 13:40:21");
		assert.equal(memoryTitleMetaText({}), "");
		assert.equal(memoryTitleMetaText({ type: "  ", modified: " " }), "");
	});

	it("单行截断：空白压成单行、按可见宽度截断并补 …（… 算在预算内）", () => {
		assert.equal(truncateSingleLine("abc\ndef", 20), "abc def", "换行压成空格");
		assert.equal(truncateSingleLine("abcdef", 10), "abcdef", "放得下原样返回");
		assert.equal(truncateSingleLine("abcdef", 4), "abc…");
		assert.equal(truncateSingleLine("这是一段中文", 6), "这是…", "CJK 按 2 列算");
		assert.equal(truncateSingleLine("abcdef", 0), "", "预算 0 什么都不留");
		assert.ok(visibleWidth(truncateSingleLine("这是一段中文很长很长", 10)) <= 10, "截断结果不超宽");
	});

	it("没有可分离的头 → 0（无空行 / 头前就是空行）", () => {
		assert.equal(memoryReadHeaderLineCount(['No memory named "x".']), 0, "单句结果没有空行");
		assert.equal(memoryReadHeaderLineCount(["", "name: x"]), 0, "第一个空行就在开头");
		assert.equal(memoryReadHeaderLineCount(["name: x", "type: user", ""]), 2, "只有头没正文时仍返回头行数，由 preview 判断不裁");
		assert.equal(memoryReadHeaderLineCount([]), 0);
	});

	it("头分离成立：预算 = 头行数，正文全算被裁", () => {
		assert.deepEqual(memoryPreviewRows(12, 4), { visibleRows: 4, hiddenRows: 8 });
		assert.deepEqual(memoryPreviewRows(12, 11), { visibleRows: 10, hiddenRows: 2 }, "头自己超上限时按上限裁头");
	});

	it("头分离不成立（headRows 为 0 / 等于总行数）：退回平铺口径", () => {
		assert.deepEqual(memoryPreviewRows(12, 0), { visibleRows: 10, hiddenRows: 2 });
		assert.deepEqual(memoryPreviewRows(3, 3), { visibleRows: 3, hiddenRows: 0 }, "只有头没正文：不裁、不出提示行");
		assert.deepEqual(memoryPreviewRows(3, 0), { visibleRows: 3, hiddenRows: 0 });
		assert.deepEqual(memoryPreviewRows(0, 0), { visibleRows: 0, hiddenRows: 0 });
	});
});

describe("Memory Read / Memory Write 合并组行（1. name: description）", () => {
	it("标题常量与单复数计数", () => {
		assert.equal(MEMORY_READ_GROUP_TITLE, "Memory Read");
		assert.equal(MEMORY_WRITE_GROUP_TITLE, "Memory Write");
		assert.equal(memoryReadGroupCountText(1), " (1 memory)");
		assert.equal(memoryReadGroupCountText(4), " (4 memories)");
		assert.equal(memoryReadGroupCountText(0), " (0 memories)");
		assert.equal(memoryReadGroupCountText(-3), " (0 memories)");
	});

	it("完整一行分四段：序号 muted、名字 syntaxKeyword、冒号 muted、描述 text", () => {
		assert.deepEqual(memoryReadGroupRowSegments({ index: 2, name: "foo", description: "bar" }, 80), [
			{ slot: "muted", text: "2. " },
			{ slot: "syntaxKeyword", text: "foo" },
			{ slot: "muted", text: ": " },
			{ slot: "text", text: "bar" },
		]);
	});

	it("描述超宽时保留完整名字、截描述并补 …，总宽不超预算", () => {
		const segments = memoryReadGroupRowSegments(
			{ index: 1, name: "alpha", description: "a very long description here" },
			20,
		);
		assert.deepEqual(segments.slice(0, 3), [
			{ slot: "muted", text: "1. " },
			{ slot: "syntaxKeyword", text: "alpha" },
			{ slot: "muted", text: ": " },
		]);
		const desc = segments[3]!;
		assert.equal(desc.slot, "text");
		assert.ok(desc.text.endsWith("…"), `截断以 … 收尾：${JSON.stringify(desc.text)}`);
		const width = segments.reduce((sum, segment) => sum + visibleWidth(segment.text), 0);
		assert.equal(width, 20, "正好用满预算不超宽");
	});

	it("名字本身都放不下时截整行并退回纯 text 段", () => {
		const segments = memoryReadGroupRowSegments(
			{ index: 1, name: "very-long-memory-name", description: "desc" },
			10,
		);
		assert.equal(segments.length, 1);
		assert.equal(segments[0]!.slot, "text");
		assert.equal(visibleWidth(segments[0]!.text), 10);
		assert.ok(segments[0]!.text.endsWith("…"));
	});

	it("description 为空时（失败 / 旧记录）行尾退到 fallback 首行", () => {
		assert.deepEqual(
			memoryReadGroupRowSegments(
				{ index: 2, name: "bad", description: "", fallbackText: "Invalid memory name \"bad\"." },
				80,
			),
			[
				{ slot: "muted", text: "2. " },
				{ slot: "syntaxKeyword", text: "bad" },
				{ slot: "muted", text: ": " },
				{ slot: "text", text: "Invalid memory name \"bad\"." },
			],
		);
	});

	it("没有 name 时用 fallback 首行兜底，同样截断", () => {
		const segments = memoryReadGroupRowSegments({ index: 3, fallbackText: 'No memory named "x" at all.' }, 16);
		assert.deepEqual(segments[0], { slot: "muted", text: "3. " });
		assert.equal(segments[1]!.slot, "text");
		const width = segments.reduce((sum, segment) => sum + visibleWidth(segment.text), 0);
		assert.ok(width <= 16);
		assert.ok(segments[1]!.text.endsWith("…"));
	});

	it("CJK 按可见宽度截断（中文记 2 列）", () => {
		const segments = memoryReadGroupRowSegments(
			{ index: 1, name: "cn", description: "这是一段很长很长很长的描述" },
			18,
		);
		const width = segments.reduce((sum, segment) => sum + visibleWidth(segment.text), 0);
		assert.ok(width <= 18, `宽度 ${width} 不得超预算`);
		assert.ok(segments.at(-1)!.text.endsWith("…"));
	});
});

describe("单成员组允许一条记录占两行（用户 2026-12-15 定）", () => {
	const joinLines = (lines: ReturnType<typeof memoryReadGroupRowSegmentLines>): string[] =>
		lines.map((segments) => segments.map((segment) => segment.text).join(""));

	it("maxLines=1 时与 memoryReadGroupRowSegments 逐字节相同", () => {
		const entry = { index: 1, name: "alpha", description: "a very long description here" };
		assert.deepEqual(memoryReadGroupRowSegmentLines(entry, 20, 1), [memoryReadGroupRowSegments(entry, 20)]);
		assert.deepEqual(memoryReadGroupRowSegmentLines(entry, 20), [memoryReadGroupRowSegments(entry, 20)]);
	});

	it("单行放得下时不为了凑两行而折行", () => {
		const entry = { index: 1, name: "one", description: "短描述" };
		assert.equal(memoryReadGroupRowSegmentLines(entry, 80, 2).length, 1);
	});

	it("放不下时折成两行：第一行 序号+名字+描述前半，第二行描述续行", () => {
		const entry = { index: 1, name: "alpha", description: "01234567890123456789" };
		const lines = memoryReadGroupRowSegmentLines(entry, 20, 2);
		assert.equal(lines.length, 2);
		assert.deepEqual(lines[0]!.slice(0, 3), [
			{ slot: "muted", text: "1. " },
			{ slot: "syntaxKeyword", text: "alpha" },
			{ slot: "muted", text: ": " },
		]);
		assert.deepEqual(lines[0]![3], { slot: "text", text: "0123456789" });
		assert.deepEqual(lines[1], [{ slot: "text", text: "0123456789" }]);
		for (const line of lines) {
			const width = line.reduce((sum, segment) => sum + visibleWidth(segment.text), 0);
			assert.ok(width <= 20, `行宽 ${width} 不得超预算`);
		}
		assert.equal(joinLines(lines).join(""), "1. alpha: 01234567890123456789");
	});

	it("超过两行才截断补 …（第二行末尾）", () => {
		const entry = {
			index: 1,
			name: "alpha",
			description: "0123456789".repeat(10),
		};
		const lines = memoryReadGroupRowSegmentLines(entry, 20, 2);
		assert.equal(lines.length, 2);
		assert.ok(joinLines([lines[1]!])[0]!.endsWith("…"));
		const second = lines[1]!.reduce((sum, segment) => sum + visibleWidth(segment.text), 0);
		assert.ok(second <= 20);
	});

	it("名字自己就放不下 → 沿用单行截断回退", () => {
		const entry = { index: 1, name: "very-long-memory-name", description: "desc" };
		assert.deepEqual(memoryReadGroupRowSegmentLines(entry, 10, 2), [memoryReadGroupRowSegments(entry, 10)]);
	});
});

describe("预览截断提示", () => {
	it("与 pi 默认壳同族：… (N more lines, ctrl+o to expand)", () => {
		assert.equal(previewMoreLinesHint(1), "… (1 more line, ctrl+o to expand)");
		assert.equal(previewMoreLinesHint(4), "… (4 more lines, ctrl+o to expand)");
	});

	it("预览上限与 pi 默认壳的 FALLBACK_PREVIEW_LINES 同值", () => {
		assert.equal(PREVIEW_MAX_LINES, 10);
	});

	it("memory_search 折叠态只留 3 行", () => {
		assert.equal(SEARCH_PREVIEW_MAX_LINES, 3);
		assert.deepEqual(memoryPreviewRows(10, 0, SEARCH_PREVIEW_MAX_LINES), { visibleRows: 3, hiddenRows: 7 });
	});
});
