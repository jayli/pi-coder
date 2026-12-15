/**
 * Tests for group.ts —— 连续 `memory_read` 合并组的纯逻辑（状态 / 断组 / 历史重放）。
 *
 * Run with:  node --test clients/pi/extensions/memory/group.test.ts
 */

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import {
	arm,
	groupDotSlot,
	groupOfMember,
	hydrateFromHistory,
	isArmed,
	isGroupLeader,
	membersOf,
	noteToolCall,
	noteToolResult,
	noteUserMessage,
	registerMember,
	replayMessage,
	resetForTesting,
	resetGroups,
	setMemberInvalidate,
	setMemberResult,
} from "./group.ts";

function call(id: string, name?: string) {
	return {
		type: "toolCall",
		id,
		name: "memory_read",
		arguments: name === undefined ? {} : { name },
	};
}

function writeCall(id: string, name?: string, description?: string, type?: string) {
	return {
		type: "toolCall",
		id,
		name: "memory_write",
		arguments: name === undefined ? {} : { name, description, type, content: "body" },
	};
}

function assistant(...content: unknown[]) {
	return { role: "assistant", content };
}

beforeEach(() => {
	resetForTesting();
});

describe("连续 memory_read 分组", () => {
	it("连续两条带 name 的 memory_read 并入同一组，第一条当组长", () => {
		arm();
		replayMessage(assistant(call("m1", "a"), call("m2", "b")));
		const group = groupOfMember("m1");
		assert.ok(group);
		assert.equal(groupOfMember("m2"), group, "连续调用必须在同一组");
		assert.equal(group.leaderId, "m1");
		assert.equal(isGroupLeader("m1"), true);
		assert.equal(isGroupLeader("m2"), false);
		assert.deepEqual(membersOf(group).map((m) => m.id), ["m1", "m2"]);
	});

	it("中间隔着其它工具调用就断组（严格连续）", () => {
		arm();
		replayMessage(
			assistant(call("m1", "a"), { type: "toolCall", id: "r1", name: "read", arguments: { path: "x" } }, call("m2", "b")),
		);
		const first = groupOfMember("m1");
		const second = groupOfMember("m2");
		assert.ok(first && second);
		assert.notEqual(first, second, "read 夹在中间必须断组");
		assert.equal(first.leaderId, "m1");
		assert.equal(second.leaderId, "m2");
	});

	it("旁白（非空 text）断组，空 text 不断", () => {
		arm();
		replayMessage(assistant(call("m1", "a"), { type: "text", text: "先说一下" }, call("m2", "b")));
		assert.notEqual(groupOfMember("m1"), groupOfMember("m2"), "非空旁白必须断组");

		resetForTesting();
		arm();
		replayMessage(assistant(call("m3", "a"), { type: "text", text: "   " }, call("m4", "b")));
		assert.equal(groupOfMember("m3"), groupOfMember("m4"), "空旁白不该断组");
	});

	it("非空 thinking 断组，空 thinking 不断", () => {
		arm();
		replayMessage(assistant(call("m1", "a"), { type: "thinking", thinking: "想一下" }, call("m2", "b")));
		assert.notEqual(groupOfMember("m1"), groupOfMember("m2"));

		resetForTesting();
		arm();
		replayMessage(assistant(call("m3", "a"), { type: "thinking", thinking: "" }, call("m4", "b")));
		assert.equal(groupOfMember("m3"), groupOfMember("m4"), "空 thinking 块不该断组");
	});

	it("user 消息断组", () => {
		arm();
		replayMessage(assistant(call("m1", "a")));
		noteUserMessage();
		replayMessage(assistant(call("m2", "b")));
		assert.notEqual(groupOfMember("m1"), groupOfMember("m2"));
	});

	it("不带 name 的 memory_read（列全部）不登记且断组", () => {
		arm();
		replayMessage(assistant(call("m1", "a"), call("list", undefined), call("m2", "b")));
		assert.equal(groupOfMember("list"), undefined, "列表调用不参与分组");
		const first = groupOfMember("m1");
		const second = groupOfMember("m2");
		assert.ok(first && second);
		assert.notEqual(first, second, "列表调用必须断组");
	});

	it("跨 assistant 消息仍可连续合并（中间没有断点）", () => {
		arm();
		replayMessage(assistant(call("m1", "a")));
		replayMessage(assistant(call("m2", "b")));
		assert.equal(groupOfMember("m1"), groupOfMember("m2"));
	});

	it("登记幂等：同一 id 反复重放不会重复加成员", () => {
		arm();
		const message = assistant(call("m1", "a"), call("m2", "b"));
		replayMessage(message);
		replayMessage(message);
		registerMember("m1", { name: "a" });
		const group = groupOfMember("m1");
		assert.ok(group);
		assert.deepEqual(membersOf(group).map((m) => m.id), ["m1", "m2"]);
	});

	it("流式参数未到齐时停下等下一帧，argsIncomplete=false 才登记", () => {
		arm();
		const partial = assistant(call("m1", undefined));
		replayMessage(partial, true);
		assert.equal(groupOfMember("m1"), undefined, "参数未到齐不入组");
		const full = assistant(call("m1", "a"));
		replayMessage(full, true);
		assert.equal(groupOfMember("m1"), undefined, "流式最后一帧仍等终态");
		replayMessage(full, false);
		assert.ok(groupOfMember("m1"), "message_end 终态应登记");
	});

	it("tool_call 兜底：其它工具断组；seenIds 里的迟到事件不补断", () => {
		arm();
		registerMember("m1", { name: "a" });
		noteToolCall("x1", "read", { path: "x" });
		registerMember("m2", { name: "b" });
		assert.notEqual(groupOfMember("m1"), groupOfMember("m2"), "其它工具调用断组");

		resetForTesting();
		arm();
		replayMessage(assistant(call("m3", "a"), call("list", undefined), call("m4", "b")));
		const before = groupOfMember("m4");
		noteToolCall("list", "memory_read", {});
		replayMessage(assistant(call("m5", "c")));
		assert.ok(before);
		assert.equal(groupOfMember("m5"), before, "迟到且已由内容重放处理过的 id 不该再断组");
	});
});

describe("memory_write 合并组（与 read 同规则）", () => {
	it("连续两条 memory_write 并入同一组，参数里的 description/type 进成员", () => {
		arm();
		replayMessage(
			assistant(
				writeCall("w1", "a", "第一条", "project"),
				writeCall("w2", "b", "第二条", "feedback"),
			),
		);
		const group = groupOfMember("w1");
		assert.ok(group);
		assert.equal(group.kind, "write");
		assert.equal(groupOfMember("w2"), group);
		assert.deepEqual(membersOf(group).map((m) => m.id), ["w1", "w2"]);
		assert.equal(membersOf(group)[0]?.description, "第一条");
		assert.equal(membersOf(group)[0]?.type, "project");
	});

	it("read 与 write 互插时严格断组（各自另开一组）", () => {
		arm();
		replayMessage(assistant(call("r1", "a"), writeCall("w1", "b", "d", "project"), call("r2", "c")));
		const r1 = groupOfMember("r1");
		const w1 = groupOfMember("w1");
		const r2 = groupOfMember("r2");
		assert.ok(r1 && w1 && r2);
		assert.notEqual(r1, w1);
		assert.notEqual(w1, r2);
		assert.notEqual(r1, r2);
		assert.equal(r1.kind, "read");
		assert.equal(w1.kind, "write");
	});

	it("memory_write 的 lints 存进成员（折叠态可见的依据）", () => {
		arm();
		registerMember("w1", { name: "a", description: "d", type: "project" }, "write");
		const group = setMemberResult("w1", { outcome: "success", lints: ["Error: over 4.0KB."] });
		assert.ok(group);
		assert.deepEqual(membersOf(group)[0]?.lints, ["Error: over 4.0KB."]);
		assert.equal(membersOf(group)[0]?.description, "d");
	});

	it("历史重放：memory_write 的 toolResult 恢复结局与 lints，description 保留参数里的", () => {
		hydrateFromHistory([
			assistant(writeCall("w1", "a", "参数描述", "project")),
			{
				role: "toolResult",
				toolCallId: "w1",
				content: [
					{
						type: "text",
						text: 'Updated memory "a" (project). Index: 2 memories.\n\nError: Memory file is over 4.0KB.',
					},
				],
				details: {
					action: "updated",
					name: "a",
					type: "project",
					modified: "2026-12-15T15:26:39.000Z",
					lints: [{ kind: "file-size", text: "Error: Memory file is over 4.0KB." }],
				},
				isError: false,
			},
		]);
		const group = groupOfMember("w1")!;
		assert.equal(group.kind, "write");
		const member = membersOf(group)[0]!;
		assert.equal(member.ready, true);
		assert.equal(member.name, "a");
		assert.equal(member.description, "参数描述");
		assert.equal(member.type, "project");
		assert.equal(member.modified, "2026-12-15T15:26:39.000Z");
		assert.equal(member.outcome, "success");
		assert.deepEqual(member.lints, ["Error: Memory file is over 4.0KB."]);
		assert.equal(groupDotSlot(group), "success");
	});
});

describe("成员结果与组头状态", () => {
	it("setMemberResult 写入 name/description/outcome/ready，重复调用只刷新", () => {
		arm();
		registerMember("m1", { name: "a" });
		const group = setMemberResult("m1", {
			description: "描述",
			outcome: "success",
			fallbackText: "fallback",
		});
		assert.ok(group);
		const member = membersOf(group)[0]!;
		assert.equal(member.name, "a");
		assert.equal(member.description, "描述");
		assert.equal(member.outcome, "success");
		assert.equal(member.fallbackText, "fallback");
		assert.equal(member.ready, true);
		assert.equal(membersOf(group).length, 1);
	});

	it("组长自身结果不反向 invalidate，非组长结果叫醒组长重渲", () => {
		arm();
		registerMember("m1", { name: "a" });
		registerMember("m2", { name: "b" });
		let invalidated = 0;
		setMemberInvalidate("m1", () => {
			invalidated += 1;
		});
		setMemberResult("m1", { outcome: "success" });
		assert.equal(invalidated, 0, "组长自身结果到达不能 invalidate 自己（重入 updateDisplay 会爆栈）");
		setMemberResult("m2", { outcome: "success" });
		assert.equal(invalidated, 1, "非组长结果到达要叫醒组长画新行");
	});

	it("组头圆点：全部成功绿；有 pending/declined 灰；任一 error 红", () => {
		arm();
		registerMember("m1", { name: "a" });
		registerMember("m2", { name: "b" });
		const group = groupOfMember("m1")!;
		assert.equal(groupDotSlot(group), "dim", "都没结果时灰");
		setMemberResult("m1", { outcome: "success" });
		assert.equal(groupDotSlot(group), "dim", "还有一个没结果仍灰");
		setMemberResult("m2", { outcome: "success" });
		assert.equal(groupDotSlot(group), "success");
		setMemberResult("m2", { outcome: "declined" });
		assert.equal(groupDotSlot(group), "dim");
		setMemberResult("m1", { outcome: "error" });
		assert.equal(groupDotSlot(group), "error", "任一错误优先红");
	});
});

describe("历史重放", () => {
	it("replay + toolResult 恢复分组、成员信息与结局", () => {
		hydrateFromHistory([
			{ role: "user", content: "hi" },
			assistant(call("m1", "a"), call("m2", "b")),
			{
				role: "toolResult",
				toolCallId: "m1",
				content: [
					{
						type: "text",
						text: "name: a\ntype: feedback\nmodified: 2026-12-15T00:00:00.000Z\ndescription: 第一条\n\nbody",
					},
				],
				details: { action: "read", name: "a" },
				isError: false,
			},
			{
				role: "toolResult",
				toolCallId: "m2",
				content: [{ type: "text", text: "name: b\ntype: project\ndescription: 第二条\n\nbody" }],
				details: { action: "read", name: "b" },
				isError: false,
			},
		]);
		const group = groupOfMember("m1");
		assert.ok(group);
		assert.equal(groupOfMember("m2"), group);
		assert.equal(isArmed(), true);
		const members = membersOf(group);
		assert.equal(members[0]?.ready, true);
		assert.equal(members[0]?.name, "a");
		assert.equal(members[0]?.description, "第一条");
		assert.equal(members[1]?.name, "b");
		assert.equal(members[1]?.description, "第二条");
		assert.equal(groupDotSlot(group), "success");
	});

	it("历史里没有 toolResult 的成员保留未就绪状态，不炸", () => {
		hydrateFromHistory([assistant(call("m1", "a"))]);
		const group = groupOfMember("m1")!;
		assert.equal(membersOf(group)[0]?.ready, false);
	});

	it("非目标 toolResult 忽略；缺 name 的列表调用不登记", () => {
		arm();
		noteToolResult({ role: "toolResult", toolCallId: "missing", content: [] });
		hydrateFromHistory([assistant(call("list", undefined))]);
		assert.equal(groupOfMember("list"), undefined);
	});

	it("resetGroups 清空分组但保留 armed", () => {
		arm();
		replayMessage(assistant(call("m1", "a")));
		assert.ok(groupOfMember("m1"));
		resetGroups();
		assert.equal(groupOfMember("m1"), undefined);
		assert.equal(isArmed(), true);
	});
});
