/**
 * explored-group / title —— 组头括号里的计数文字（用户 2026-12-14 定）。
 *
 * 与 `bash-group/title.ts` 同一套逻辑，只是名词换成 `action(s)`：
 *
 *     • Explored (6 actions • 6 success)
 *     • Explored (1 action • 1 success)
 *     • Explored (4 actions • 3 success 1 failure)
 *
 * Run with:  node --test clients/pi/extensions/explored-group/title.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import { exploredHeaderSegments, exploredHeaderText, exploredResultsSegment, exploredResultsSegmentIfFits, type GroupCounts } from "./title.ts";

const counts = (total: number, ok: number, error: number, running: number): GroupCounts => ({
	total,
	ok,
	error,
	running,
});

test("全成功的多成员组：actions 复数", () => {
	assert.equal(exploredHeaderText(counts(6, 6, 0, 0)), "Explored (6 actions • 6 success)");
});

test("单数：1 action", () => {
	assert.equal(exploredHeaderText(counts(1, 1, 0, 0)), "Explored (1 action • 1 success)");
});

test("成功 + 失败（与 Bash 同样的分隔规则）", () => {
	assert.equal(exploredHeaderText(counts(4, 3, 1, 0)), "Explored (4 actions • 3 success 1 failure)");
});

test("还有在跑的成员时补 running 段，排在最后", () => {
	assert.equal(exploredHeaderText(counts(2, 1, 0, 1)), "Explored (2 actions • 1 success • 1 running)");
	assert.equal(
		exploredHeaderText(counts(4, 2, 1, 1)),
		"Explored (4 actions • 2 success 1 failure • 1 running)",
	);
});

test("0 的分段整段不写；只有失败时也不写 0 success", () => {
	assert.equal(exploredHeaderText(counts(3, 3, 0, 0)).includes("failure"), false);
	assert.equal(exploredHeaderText(counts(3, 3, 0, 0)).includes("running"), false);
	assert.equal(exploredHeaderText(counts(1, 0, 1, 0)), "Explored (1 action • 1 failure)");
	assert.equal(exploredHeaderText(counts(2, 0, 2, 0)), "Explored (2 actions • 2 failures)");
});

test("分段带正确的主题槽：成功绿、失败黄、其余 muted", () => {
	const segments = exploredHeaderSegments(counts(4, 3, 1, 0));
	assert.deepEqual(
		segments.map((segment) => segment.slot),
		["muted", "toolDiffAdded", "warning", "muted"],
	);
	assert.equal(segments[0]!.text, " (4 actions");
	assert.equal(segments[1]!.text, " • 3 success");
	assert.equal(segments[2]!.text, " 1 failure");
	assert.equal(segments[3]!.text, ")");
});

test("收尾的 `)` 单独一段、与开头左括号同为 muted（不随最后一段变色）", () => {
	// 全成功：`)` 不能跟着 success 变绿
	const okOnly = exploredHeaderSegments(counts(2, 2, 0, 0));
	assert.deepEqual(okOnly.map((s) => s.slot), ["muted", "toolDiffAdded", "muted"]);
	assert.equal(okOnly.at(-1)!.text, ")");
	// 有失败：`)` 不能跟着 failure 变黄
	const withFailure = exploredHeaderSegments(counts(2, 1, 1, 0));
	assert.deepEqual(withFailure.map((s) => s.slot), ["muted", "toolDiffAdded", "warning", "muted"]);
	assert.equal(withFailure.at(-1)!.text, ")");
	// 只有总数（0 成员）：`)` 仍是自己一段
	const totalOnly = exploredHeaderSegments(counts(0, 0, 0, 0));
	assert.deepEqual(totalOnly.map((s) => s.slot), ["muted", "muted"]);
	assert.equal(totalOnly.at(-1)!.text, ")");
});

test("非法计数不产出畸形文字（与 Bash 同一道归一）", () => {
	assert.equal(exploredHeaderText(counts(-1, -1, 0, 0)), "Explored (0 actions)");
	assert.equal(exploredHeaderText(counts(Number.NaN, 0, 0, 0)), "Explored (0 actions)");
});

test("结果行数尾巴：跟在 ) 后、整段 muted、单复数与非法值归一", () => {
	assert.deepEqual(exploredResultsSegment(23), { text: " ▸ 23 lines", slot: "muted" });
	assert.deepEqual(exploredResultsSegment(1), { text: " ▸ 1 line", slot: "muted" });
	assert.deepEqual(exploredResultsSegment(0), { text: " ▸ 0 lines", slot: "muted" });
	assert.deepEqual(exploredResultsSegment(-3), { text: " ▸ 0 lines", slot: "muted" });
	assert.deepEqual(exploredResultsSegment(Number.NaN), { text: " ▸ 0 lines", slot: "muted" });
	assert.deepEqual(exploredResultsSegment(2.9), { text: " ▸ 2 lines", slot: "muted" });
});

test("exploredHeaderText 带 resultLines 时拼在 ) 后；缺省保持旧形态", () => {
	assert.equal(
		exploredHeaderText(counts(3, 3, 0, 0), 23),
		"Explored (3 actions • 3 success) ▸ 23 lines",
	);
	assert.equal(exploredHeaderText(counts(3, 3, 0, 0)), "Explored (3 actions • 3 success)");
});

test("尾巴宽度：放得下才返回，放不下返回 null（计数优先于尾巴）", () => {
	// 崩溃日志里的那一行：`• Explored (2 actions • 1 success • 1 running) ▸ 101 lines` = 58 列
	// 在 50 列终端上尾巴必须放弃；58 列时刚够。
	const c = counts(2, 1, 0, 1);
	const widthOf = (text: string): number => [...text].length; // 纯 ASCII + 单列符号，够用
	assert.equal(exploredResultsSegmentIfFits(c, undefined, 50, widthOf), null, "没有结果行数就不画尾巴");
	assert.equal(exploredResultsSegmentIfFits(c, 101, 50, widthOf), null, "58 > 50：尾巴放不下");
	assert.deepEqual(exploredResultsSegmentIfFits(c, 101, 58, widthOf), { text: " ▸ 101 lines", slot: "muted" });
	assert.equal(exploredResultsSegmentIfFits(c, 101, 57, widthOf), null, "差一列也不行");
	// 连计数本体都宽过终端时尾巴同样放弃（整行截断是渲染层的兜底）
	assert.equal(exploredResultsSegmentIfFits(c, 1, 20, widthOf), null);
	assert.equal(exploredResultsSegmentIfFits(counts(1, 1, 0, 0), 1, 41, widthOf), null, "42 列刚够，41 不行");
	assert.deepEqual(exploredResultsSegmentIfFits(counts(1, 1, 0, 0), 1, 42, widthOf), { text: " ▸ 1 line", slot: "muted" });
});
