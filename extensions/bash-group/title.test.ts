/**
 * title.ts 的纯逻辑用例 —— 组头那行括号里的计数文字。
 *
 * Run with:  node --test clients/pi/extensions/bash-group/title.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import { groupHeaderSegments, groupHeaderText, type GroupCounts } from "./title.ts";

const counts = (total: number, ok: number, error: number, running: number): GroupCounts => ({
	total,
	ok,
	error,
	running,
});

test("全成功的多成员组", () => {
	assert.equal(groupHeaderText(counts(3, 3, 0, 0)), "Bash (3 tool calls • 3 success)");
});

test("成功 + 失败（用户样例）", () => {
	assert.equal(groupHeaderText(counts(4, 3, 1, 0)), "Bash (4 tool calls • 3 success 1 failure)");
});

test("单数：1 tool call", () => {
	assert.equal(groupHeaderText(counts(1, 1, 0, 0)), "Bash (1 tool call • 1 success)");
});

test("0 的分段整段不写", () => {
	assert.equal(groupHeaderText(counts(2, 2, 0, 0)).includes("failure"), false);
	assert.equal(groupHeaderText(counts(2, 2, 0, 0)).includes("running"), false);
	assert.equal(groupHeaderText(counts(2, 0, 2, 0)).includes("success"), false);
});

test("只有失败时也不写 0 success", () => {
	assert.equal(groupHeaderText(counts(1, 0, 1, 0)), "Bash (1 tool call • 1 failure)");
});

test("多失败用复数 failures", () => {
	assert.equal(groupHeaderText(counts(2, 0, 2, 0)), "Bash (2 tool calls • 2 failures)");
});

test("失败段前面没有成功段时用 • 分隔（分组而不是空格）", () => {
	assert.equal(groupHeaderText(counts(3, 0, 3, 0)), "Bash (3 tool calls • 3 failures)");
});

test("还有在跑的成员时补 running 段，排在最后", () => {
	assert.equal(groupHeaderText(counts(2, 1, 0, 1)), "Bash (2 tool calls • 1 success • 1 running)");
	assert.equal(
		groupHeaderText(counts(4, 2, 1, 1)),
		"Bash (4 tool calls • 2 success 1 failure • 1 running)",
	);
});

test("success 恒为单数形式（3 success 不是 3 successes）", () => {
	assert.equal(groupHeaderText(counts(3, 3, 0, 0)).includes("successes"), false);
});

test("分段带正确的主题槽：成功绿、失败黄、其余 muted", () => {
	const segments = groupHeaderSegments(counts(4, 3, 1, 0));
	assert.deepEqual(
		segments.map((segment) => segment.slot),
		["muted", "toolDiffAdded", "warning", "muted"],
	);
	assert.equal(segments[1]!.text.includes("3 success"), true);
	assert.equal(segments[2]!.text.includes("1 failure"), true);
	// 收尾的 `)` 单独一段 muted，不跟着 failure 变黄
	assert.equal(segments[3]!.text, ")");
});

test("running 段只有 muted，且整串里不出现绿色", () => {
	const segments = groupHeaderSegments(counts(1, 0, 0, 1));
	assert.equal(segments.some((segment) => segment.slot === "toolDiffAdded"), false);
	assert.equal(segments.at(-2)!.text.includes("1 running"), true);
});

test("分段拼接等于完整文字（分段自带分隔符）", () => {
	const value = counts(4, 3, 1, 0);
	const joined = groupHeaderSegments(value)
		.map((segment) => segment.text)
		.join("");
	assert.equal(`Bash${joined}`, groupHeaderText(value));
});

test("括号收尾且只收一次", () => {
	const text = groupHeaderText(counts(3, 2, 1, 0));
	assert.equal(text.endsWith(")"), true);
	assert.equal(text.split(")").length - 1, 1);
	assert.equal(text.startsWith("Bash ("), true);
});

test("非法计数（负数 / 小数 / NaN）不产出畸形文字", () => {
	assert.equal(groupHeaderText(counts(-3, -1, 0, 0)), "Bash (0 tool calls)");
	assert.equal(groupHeaderText(counts(2.9, 2.1, 0, 0)), "Bash (2 tool calls • 2 success)");
	assert.equal(groupHeaderText(counts(Number.NaN, 0, 0, 0)), "Bash (0 tool calls)");
});
