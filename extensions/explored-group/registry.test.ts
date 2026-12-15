/**
 * explored-group / registry —— 组头计数、失败收口与历史 toolResult 的纯逻辑用例。
 *
 * Run with:  node --test clients/pi/extensions/explored-group/registry.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
	arm,
	countResultLines,
	countsFor,
	failRunningMembers,
	groupOf,
	isMemberReady,
	noteToolCall,
	noteToolResult,
	register,
	replayMessage,
	resetForTesting,
	resultLinesFor,
	setMemberResultLines,
	setMemberStatus,
} from "./registry.ts";

const GREP = (n: string) => ({ command: `grep -n ${n} f.ts` });

function freshGroup(ids: string[]) {
	resetForTesting();
	arm();
	for (const id of ids) register(id, "bash", GREP(id));
	return groupOf(ids[0]!)!;
}

test("countsFor 汇总 total / ok / error / running", () => {
	const group = freshGroup(["a", "b", "c"]);
	setMemberStatus("a", "ok");
	setMemberStatus("b", "error");
	assert.deepEqual(countsFor(group), { total: 3, ok: 1, error: 1, running: 1 });
});

test("failRunningMembers 把 open 组里还在跑的成员结算成 error", () => {
	const group = freshGroup(["a", "b", "c"]);
	setMemberStatus("a", "ok");
	setMemberStatus("b", "error");
	failRunningMembers();
	assert.deepEqual(countsFor(group), { total: 3, ok: 1, error: 2, running: 0 });
});

test("noteToolResult 设置成败并开就绪闸（历史重建用）", () => {
	const group = freshGroup(["a", "b"]);
	noteToolResult({ role: "toolResult", toolCallId: "a", isError: false });
	noteToolResult({ role: "toolResult", toolCallId: "b", isError: true });
	assert.deepEqual(countsFor(group), { total: 2, ok: 1, error: 1, running: 0 });
	assert.equal(isMemberReady("a"), true);
	assert.equal(isMemberReady("b"), true);
});

test("noteToolResult 忽略未知 id 与非 toolResult 消息", () => {
	const group = freshGroup(["a"]);
	noteToolResult({ role: "toolResult", toolCallId: "nope", isError: false });
	noteToolResult({ role: "assistant", content: [] });
	assert.deepEqual(countsFor(group), { total: 1, ok: 0, error: 0, running: 1 });
});

test("交替：非只读 bash 不打断 Explored，后到的只读动作并进同一组", () => {
	resetForTesting();
	arm();
	replayMessage({
		role: "assistant",
		content: [
			{ type: "toolCall", id: "r1", name: "read", arguments: { path: "a.ts" } },
			{ type: "toolCall", id: "b1", name: "bash", arguments: { command: "npm test" } },
		],
	});
	replayMessage({ role: "assistant", content: [{ type: "toolCall", id: "r2", name: "read", arguments: { path: "b.ts" } }] });
	assert.equal(groupOf("r2")?.leaderId, "r1", "隔着非只读 bash 也要并进前面的 Explored 组");
	assert.deepEqual(groupOf("r1")?.members.map((m) => m.id), ["r1", "r2"]);
	assert.equal(groupOf("b1"), undefined, "非只读 bash 不归 Explored");
});

test("交替：noteToolCall 里非只读 bash 不打断 Explored", () => {
	resetForTesting();
	arm();
	replayMessage({ role: "assistant", content: [{ type: "toolCall", id: "r1", name: "read", arguments: { path: "a.ts" } }] });
	assert.equal(noteToolCall("b1", "bash", { command: "npm test" }), false);
	replayMessage({ role: "assistant", content: [{ type: "toolCall", id: "r2", name: "read", arguments: { path: "b.ts" } }] });
	assert.equal(groupOf("r2")?.leaderId, "r1");
});

test("交替：非 bash 不可折叠工具仍打断 Explored 组", () => {
	resetForTesting();
	arm();
	replayMessage({
		role: "assistant",
		content: [
			{ type: "toolCall", id: "r1", name: "read", arguments: { path: "a.ts" } },
			{ type: "toolCall", id: "e1", name: "edit", arguments: { path: "a.ts" } },
			{ type: "toolCall", id: "r2", name: "read", arguments: { path: "b.ts" } },
		],
	});
	assert.equal(groupOf("r2")?.leaderId, "r2", "edit 仍应打断 Explored");
});

test("countResultLines 按非空行计数、多块求和、忽略非 text 与空行", () => {
	assert.equal(countResultLines([{ type: "text", text: "line1\n\nline2\n" }]), 2);
	assert.equal(countResultLines([{ type: "text", text: "a\nb" }, { type: "text", text: "c" }]), 3);
	assert.equal(countResultLines([{ type: "image", data: "x" }, { type: "text", text: "   \n\t" }]), 0);
	assert.equal(countResultLines(undefined), 0);
	assert.equal(countResultLines([]), 0);
});

test("resultLinesFor：无结果 undefined，有结果后求和（含 0）", () => {
	const group = freshGroup(["a", "b"]);
	assert.equal(resultLinesFor(group), undefined);
	setMemberResultLines("a", 10);
	assert.equal(resultLinesFor(group), 10);
	setMemberResultLines("b", 13);
	assert.equal(resultLinesFor(group), 23);
	const zeroGroup = freshGroup(["z"]);
	setMemberResultLines("z", 0);
	assert.equal(resultLinesFor(zeroGroup), 0);
});

test("setMemberResultLines 归一非法值、忽略未知 id", () => {
	const group = freshGroup(["a"]);
	setMemberResultLines("a", -5);
	assert.equal(group.members[0]!.resultLines, 0);
	setMemberResultLines("a", Number.NaN);
	assert.equal(group.members[0]!.resultLines, 0);
	setMemberResultLines("a", 2.9);
	assert.equal(group.members[0]!.resultLines, 2);
	setMemberResultLines("missing", 99);
	assert.equal(group.members[0]!.resultLines, 2);
});

test("noteToolResult 从历史 content 算行数；isError 记 0", () => {
	const group = freshGroup(["ok", "err"]);
	noteToolResult({
		role: "toolResult",
		toolCallId: "ok",
		isError: false,
		content: [{ type: "text", text: "l1\n\nl2\nl3\n" }],
	});
	noteToolResult({
		role: "toolResult",
		toolCallId: "err",
		isError: true,
		content: [{ type: "text", text: "error line" }],
	});
	assert.equal(resultLinesFor(group), 3);
	assert.equal(group.members.find((m) => m.id === "err")!.resultLines, 0);
});
