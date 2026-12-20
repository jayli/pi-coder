/**
 * edit-guard / core 的单元测试：盲改守卫的证据判定、最近匹配提示的相似度与边界。
 *
 * 纯逻辑、零 pi 依赖，`node --test` 直跑。
 *
 *   node --test clients/pi/extensions/edit-guard/core.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
	anchorsOf,
	classifyEditFailure,
	contentText,
	createEvidence,
	diceCoefficient,
	addEvidence,
	enhanceEditFailure,
	findNearestMatch,
	guardEdit,
	noteSeenPath,
	resetEvidence,
	resolveLoosePath,
} from "./core.ts";

const editInput = (path: string, oldText: string, newText = "NEW") => ({ path, edits: [{ oldText, newText }] });

// =============================================================================
// resolveLoosePath
// =============================================================================

test("resolveLoosePath：~ 展开、相对路径拼 cwd、去 `./` 与 `//`、折叠 `..`", () => {
	assert.equal(resolveLoosePath("~/x/y.ts", "/cwd", "/Users/me"), "/Users/me/x/y.ts");
	assert.equal(resolveLoosePath("src/a.ts", "/cwd/proj", "/Users/me"), "/cwd/proj/src/a.ts");
	assert.equal(resolveLoosePath("./src/../src/a.ts", "/cwd", "/Users/me"), "/cwd/src/a.ts");
	assert.equal(resolveLoosePath("/abs//a/./b.ts", "/cwd", "/Users/me"), "/abs/a/b.ts");
	assert.equal(resolveLoosePath("", "/cwd", "/Users/me"), undefined);
	assert.equal(resolveLoosePath(42, "/cwd", "/Users/me"), undefined);
	assert.equal(resolveLoosePath(undefined, "/cwd", "/Users/me"), undefined);
});

// =============================================================================
// anchorsOf
// =============================================================================

test("anchorsOf：每个 edit 取最长的一行（≥ 10 字符、strip、截 80）；短行不产生锚点", () => {
	const anchors = anchorsOf([
		{ oldText: "  const alpha = computeAlpha(input);  \n  short\n", newText: "" },
		{ oldText: "x", newText: "" },
	]);
	assert.deepEqual(anchors, ["const alpha = computeAlpha(input);"]);
	// 全是短行 → 没锚点
	assert.deepEqual(anchorsOf([{ oldText: "a\nb\nc", newText: "" }]), []);
	// 非数组 / 缺 oldText 不抛
	assert.deepEqual(anchorsOf(undefined), []);
	assert.deepEqual(anchorsOf([null, { newText: "x" }]), []);
});

// =============================================================================
// guardEdit
// =============================================================================

test("guardEdit：seenPaths 命中 → 放行", () => {
	const store = createEvidence();
	noteSeenPath(store, "/p/a.ts");
	assert.equal(guardEdit(editInput("a.ts", "const aVeryLongIdentifierName = 1;"), store, "/p/a.ts"), null);
});

test("guardEdit：oldText 锚点在证据文本里出现过 → 放行（bash cat/grep 见过也算）", () => {
	const store = createEvidence();
	addEvidence(store, "output:\n  const target = activeTarget;\n more");
	assert.equal(guardEdit(editInput("a.ts", "const target = activeTarget;"), store, "/p/a.ts"), null);
});

test("guardEdit：没路径或没有像样的锚点（小改动）→ 放行（宁可不拦）", () => {
	const store = createEvidence();
	assert.equal(guardEdit(editInput("a.ts", "x = 1"), store, "/p/a.ts"), null);
	assert.equal(guardEdit(editInput("a.ts", "const longEnoughIdentifier = 1;"), store, undefined), null);
});

test("guardEdit：从未见过（无证据、锚点未出现）→ 拦，提示带路径与 read 指引", () => {
	const store = createEvidence();
	const reason = guardEdit(editInput("src/a.ts", "const neverSeenLineHere = compute();"), store, "/p/src/a.ts");
	assert.ok(reason, "应拦");
	assert.match(reason!, /edit-guard/);
	assert.match(reason!, /src\/a\.ts/);
	assert.match(reason!, /read/);
});

test("guardEdit：锚点只认 ≥10 字符的行；短锚点（如 `  } else {`）不构成证据也不触发拦", () => {
	const store = createEvidence();
	// 只有短行 → 不拦
	assert.equal(guardEdit({ path: "a.ts", edits: [{ oldText: "  } else {", newText: "" }] }, store, "/p/a.ts"), null);
});

test("resetEvidence 清空路径与文本", () => {
	const store = createEvidence();
	noteSeenPath(store, "/p/a.ts");
	addEvidence(store, "const helloWorldLong = 1;");
	resetEvidence(store);
	assert.equal(guardEdit(editInput("a.ts", "const helloWorldLong = 1;"), store, "/p/a.ts")?.includes("edit-guard"), true);
});

// =============================================================================
// classifyEditFailure
// =============================================================================

test("classifyEditFailure：单块 notFound / 多块 notFound / duplicate / other", () => {
	assert.deepEqual(classifyEditFailure("Could not find the exact text in /x. The old text must match exactly."), { kind: "notFound", index: 0 });
	assert.deepEqual(classifyEditFailure("Could not find edits[3] in /x. The oldText must match exactly."), { kind: "notFound", index: 3 });
	assert.deepEqual(classifyEditFailure("Found 2 occurrences of edits[2] in /x. Each oldText must be unique."), { kind: "duplicate", index: 2 });
	assert.deepEqual(classifyEditFailure("Found 2 occurrences of the text in /x."), { kind: "duplicate", index: 0 });
	assert.deepEqual(classifyEditFailure("oldText must not be empty in /x."), { kind: "other" });
	assert.deepEqual(classifyEditFailure("edits[0] and edits[1] overlap in /x."), { kind: "other" });
	assert.deepEqual(classifyEditFailure("Could not edit file: /x. Error code: ENOENT."), { kind: "other" });
});

// =============================================================================
// diceCoefficient / findNearestMatch
// =============================================================================

test("diceCoefficient：相同为 1，差得远为低分，空串为 0", () => {
	assert.equal(diceCoefficient("abcdef", "abcdef"), 1);
	assert.equal(diceCoefficient("a", "b"), 0);
	assert.ok(diceCoefficient("const target = activeTarget;", "const target = activeTarget;") === 1);
	assert.ok(diceCoefficient("const target = activeTarget;", "const target = otherTarget2;") < 0.8);
	assert.ok(diceCoefficient("const target = activeTarget;", "complete unrelated sentence") < 0.3);
});

test("findNearestMatch：给出正确行号与原文（1-based），忽略首尾空白差异", () => {
	const content = "line one\n   const target = activeTarget;\nline three\n";
	const m = findNearestMatch(content, "const target = activeTarget");
	assert.ok(m);
	assert.equal(m!.line, 2);
	assert.equal(m!.text, "const target = activeTarget;");
	assert.ok(m!.score >= 0.6);
});

test("findNearestMatch：空 oldText / 短行 / 完全不相似 → undefined", () => {
	assert.equal(findNearestMatch("a\nb", "x"), undefined);
	assert.equal(findNearestMatch("a\nb", "zzzzzzzzzzzzzzzzzz"), undefined);
	assert.equal(findNearestMatch("", "const target = activeTarget;"), undefined);
});

test("findNearestMatch：多行 oldText 用最长的一行当探针", () => {
	const content = "alpha\nbeta=1\nconst theLongestIdentifierLine = computeThing();\n";
	const m = findNearestMatch(content, "short\nconst theLongestIdentifierLine = computeThing();\n  more");
	assert.ok(m);
	assert.equal(m!.line, 3);
});

// =============================================================================
// enhanceEditFailure
// =============================================================================

test("enhanceEditFailure：notFound 时在消息后补最近匹配行（含 edits[N] 与行号）", () => {
	const input = editInput("a.ts", "const target = activeTarget;");
	const content = "x\n  const target = activeTarget;\ny\n";
	const out = enhanceEditFailure("Could not find the exact text in a.ts. The old text must match exactly.", input, () => content, "/p/a.ts");
	assert.ok(out.includes("edit-guard"));
	assert.ok(out.includes("edits[0]"));
	assert.ok(out.includes("2:"));
	assert.ok(out.includes("const target = activeTarget;"));
});

test("enhanceEditFailure：多块失败定位到 edits[N] 的 oldText", () => {
	const input = {
		path: "a.ts",
		edits: [
			{ oldText: "firstEverythingExactlyHere = 1", newText: "a" },
			{ oldText: "const theMissingBlockLine = gone();", newText: "b" },
		],
	};
	const content = "line1\nconst theMissingBlockLine = gone();\nline3\n";
	const out = enhanceEditFailure("Could not find edits[1] in a.ts.", input, () => content, "/p/a.ts");
	assert.ok(out.includes("edits[1]"));
	assert.ok(out.includes("2:"));
});

test("enhanceEditFailure：other 类错误 / 读不到文件 / 无可比行 → 原样返回", () => {
	const input = editInput("a.ts", "const target = activeTarget;");
	assert.equal(enhanceEditFailure("edits[0] and edits[1] overlap in a.ts.", input, () => "const target = activeTarget;", "/p/a.ts"), "edits[0] and edits[1] overlap in a.ts.");
	assert.equal(enhanceEditFailure("Could not find the exact text in a.ts.", input, () => undefined, "/p/a.ts"), "Could not find the exact text in a.ts.");
	assert.equal(enhanceEditFailure("Could not find the exact text in a.ts.", input, () => "nothing similar here", "/p/a.ts"), "Could not find the exact text in a.ts.");
});

test("contentText：字符串与 text 块数组都取文本", () => {
	assert.equal(contentText("abc"), "abc");
	assert.equal(contentText([{ type: "text", text: "a" }, { type: "image", data: "x" }, { type: "text", text: "b" }]), "ab");
	assert.equal(contentText(undefined), "");
});
