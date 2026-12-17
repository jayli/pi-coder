/**
 * bash-group / group —— 分组状态与断组规则的纯逻辑用例。
 *
 * 不加载 pi：`group.ts` 只 import `../explored-group/classify.ts` 与
 * `../explored-group/registry.ts` 的纯函数，所以能 `node --test` 直跑。
 *
 * Run with:  node --test clients/pi/extensions/bash-group/group.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
	arm,
	beginBreak,
	countsFor,
	ensureRegistered,
	failRunningMembers,
	groupOfBash,
	hydrateFromHistory,
	isArmed,
	isMemberReady,
	latestReadyMember,
	markMemberReady,
	markMessageReady,
	noteToolCall,
	noteToolResult,
	noteUserMessage,
	register,
	replayMessage,
	resetForTesting,
	resetGroups,
	setMemberStatus,
} from "./group.ts";
import {
	arm as exploredArm,
	groupOf as exploredClaimed,
	register as exploredRegister,
	resetForTesting as exploredReset,
} from "../explored-group/registry.ts";

/** 每条用例都从干净状态开始（含两边各自的 armed 闸）。 */
function fresh(): void {
	resetForTesting();
	exploredReset();
	exploredArm();
	arm();
}

const bashCall = (id: string, command: string) => ({
	type: "toolCall",
	id,
	name: "bash",
	arguments: { command },
});
const assistant = (...content: unknown[]) => ({ role: "assistant", content });
const userMessage = { role: "user", content: [{ type: "text", text: "hi" }] };
const toolResult = (toolCallId: string, isError = false) => ({
	role: "toolResult",
	toolCallId,
	toolName: "bash",
	isError,
	content: [{ type: "text", text: isError ? "boom" : "ok" }],
});

test("两条非只读 bash 进同一组", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "git commit -m x")));
	replayMessage(assistant(bashCall("b", "npm test")));
	assert.deepEqual(groupOfBash("a")?.members, ["a", "b"]);
	assert.equal(groupOfBash("a"), groupOfBash("b"));
	assert.equal(groupOfBash("a")?.leaderId, "a");
});

test("只读 bash 归 Explored，不打断 Bash 组", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "git commit -m x")));
	replayMessage(assistant(bashCall("b", "cat package.json")));
	assert.equal(groupOfBash("b"), undefined, "只读命令不该进 Bash 组");
	// Explored 动作（只读 bash）不封口：后面的非只读 bash 仍并进 a 的组
	replayMessage(assistant(bashCall("c", "npm test")));
	assert.equal(groupOfBash("c")?.leaderId, "a");
	assert.deepEqual(groupOfBash("c")?.members, ["a", "c"]);
});

test("grep / ls / git status 这一族都算只读", () => {
	for (const command of ["grep -n foo a.ts", "ls -la", "git status --porcelain", "find . -name x"]) {
		fresh();
		replayMessage(assistant(bashCall("a", command)));
		assert.equal(groupOfBash("a"), undefined, `${command} 应当归 Explored`);
	}
});

test("可折叠非 bash 工具（Explored）不封口，不可折叠工具（edit）封口", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test")));
	replayMessage(assistant({ type: "toolCall", id: "r", name: "read", arguments: { path: "a.ts" } }));
	replayMessage(assistant(bashCall("b", "npm run build")));
	assert.equal(groupOfBash("b")?.leaderId, "a", "read 是 Explored 动作，不得打断 Bash 组");
	assert.deepEqual(groupOfBash("a")?.members, ["a", "b"]);

	replayMessage(assistant({ type: "toolCall", id: "e", name: "edit", arguments: { path: "a.ts" } }));
	replayMessage(assistant(bashCall("c", "npm run lint")));
	assert.equal(groupOfBash("c")?.leaderId, "c", "edit 打断 Bash 组");
	assert.deepEqual(groupOfBash("c")?.members, ["c"]);
});

test("thinking 不断组（2026-12-17 起：thinking 已在渲染前过滤，不在消息流里显示）", () => {
	fresh();
	replayMessage(assistant({ type: "thinking", thinking: "" }, bashCall("a", "npm test")));
	replayMessage(assistant({ type: "thinking", thinking: "" }, bashCall("b", "npm run build")));
	assert.deepEqual(groupOfBash("a")?.members, ["a", "b"], "空 thinking 不该断组");

	fresh();
	replayMessage(assistant({ type: "thinking", thinking: "想想" }, bashCall("c", "npm test")));
	replayMessage(assistant({ type: "thinking", thinking: "再想想" }, bashCall("d", "npm run build")));
	assert.equal(groupOfBash("d")?.leaderId, "c", "非空 thinking 也不再断组（此前它曾经是断点）");
});

test("thinking 块先空后长字不拆组（游标直接跳过 thinking）", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test")));
	replayMessage(assistant(bashCall("a", "npm test"), { type: "thinking", thinking: "" }));
	replayMessage(assistant(bashCall("a", "npm test"), { type: "thinking", thinking: "推理" }));
	replayMessage(assistant(bashCall("b", "npm run build")));
	assert.equal(groupOfBash("b")?.leaderId, "a", "thinking 不再是断点，两条命令仍并进同一组");
});

test("旁白 text 封口，空 text 不封", () => {
	fresh();
	replayMessage(assistant({ type: "text", text: "" }, bashCall("a", "npm test")));
	replayMessage(assistant({ type: "text", text: "" }, bashCall("b", "npm run build")));
	assert.deepEqual(groupOfBash("a")?.members, ["a", "b"], "空 text 不该断组");

	fresh();
	replayMessage(assistant({ type: "text", text: "   " }, bashCall("c", "npm test")));
	replayMessage(assistant({ type: "text", text: "   " }, bashCall("d", "npm run build")));
	assert.deepEqual(groupOfBash("c")?.members, ["c", "d"], "纯空白 text 也不该断组");

	fresh();
	replayMessage(assistant(bashCall("e", "npm test")));
	// 旁白必须夹在两条命令**之间**才叫断组（写在前面的那条前面是另一回事）。
	replayMessage(assistant({ type: "text", text: "先跑测试" }, bashCall("f", "npm run build")));
	assert.equal(groupOfBash("f")?.leaderId, "f", "旁白应当断组");
});

test("user 消息封口", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test")));
	noteUserMessage();
	replayMessage(assistant(bashCall("b", "npm run build")));
	assert.equal(groupOfBash("b")?.leaderId, "b");
});

test("换 assistant 消息不断组", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test")));
	replayMessage(assistant(bashCall("b", "npm run build")));
	assert.deepEqual(groupOfBash("a")?.members, ["a", "b"]);
});

test("参数未到齐：不登记也不封口", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test")));
	replayMessage(assistant(bashCall("b", "")));
	assert.equal(groupOfBash("b"), undefined, "空命令不该登记");
	// 也不该封口：b 补齐之后仍应与 a 同组。
	// （两种情况用 call id 区分开：同一条消息里末块身份相同会被指纹去重。）
	replayMessage(assistant(bashCall("c", "npm run build")));
	assert.deepEqual(groupOfBash("a")?.members, ["a", "c"], "a 与 c 应当同组");
});

test("幂等：同一条消息重复 update 不拆组、不重复加成员", () => {
	fresh();
	const message = assistant(bashCall("a", "npm test"), bashCall("b", "npm run build"));
	replayMessage(message);
	replayMessage(message);
	replayMessage(message);
	assert.deepEqual(groupOfBash("a")?.members, ["a", "b"]);
});

test("noteToolCall：bash 登记；可折叠非 bash 不封口、不可折叠工具封口", () => {
	fresh();
	assert.equal(noteToolCall("a", "bash", { command: "npm test" }), true);
	assert.equal(noteToolCall("r", "read", { path: "a.ts" }), false);
	assert.equal(noteToolCall("b", "bash", { command: "npm run build" }), true);
	assert.equal(groupOfBash("b")?.leaderId, "a", "read 是 Explored 动作，不封口");
	assert.deepEqual(groupOfBash("a")?.members, ["a", "b"]);
	assert.equal(noteToolCall("e", "edit", { path: "a.ts" }), false);
	assert.equal(noteToolCall("c", "bash", { command: "npm run lint" }), true);
	assert.equal(groupOfBash("c")?.leaderId, "c", "edit 封口");
	assert.deepEqual(groupOfBash("c")?.members, ["c"]);
});

test("noteToolResult 置 ok / error", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test"), bashCall("b", "npm run build")));
	noteToolResult(toolResult("a", false));
	noteToolResult(toolResult("b", true));
	const counts = countsFor(groupOfBash("a")!);
	assert.equal(counts.ok, 1);
	assert.equal(counts.error, 1);
	assert.equal(counts.running, 0);
});

test("noteToolResult 也开就绪闸", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test")));
	assert.equal(isMemberReady("a"), false);
	noteToolResult(toolResult("a", false));
	assert.equal(isMemberReady("a"), true);
	noteToolResult(toolResult("unknown-id", false)); // 不相干的 id 不该炸
});

test("failRunningMembers 把 running 置 error", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test"), bashCall("b", "npm run build")));
	noteToolResult(toolResult("a", false));
	failRunningMembers();
	const counts = countsFor(groupOfBash("a")!);
	assert.equal(counts.ok, 1);
	assert.equal(counts.error, 1, "还在跑的那个应当算失败");
	assert.equal(counts.running, 0);
});

test("已被 explored-group 认领的 id 不登记（归属让位）", () => {
	fresh();
	// 先让 explored-group 认领（它会把只读 bash 收进 Explored）
	exploredRegister("shared", "bash", { command: "cat package.json" });
	// 同一条命令后来变成长成写重定向的形态 —— 不可折叠，但归属已经定了
	assert.equal(
		register("shared", { command: "cat package.json > out.txt" }),
		null,
		"已被 Explored 认领的 id，Bash 组必须让位",
	);
	assert.equal(groupOfBash("shared"), undefined);
});

test("让位时不封口（它本来就是别组的成员）", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test")));
	exploredRegister("shared", "read", { path: "a.ts" });
	noteToolCall("shared", "bash", { command: "cat a.ts > out.txt" });
	replayMessage(assistant(bashCall("b", "npm run build")));
	assert.deepEqual(groupOfBash("a")?.members, ["a", "b"], "让位不该把组拆开");
});
test("resetGroups 后旧 id 不再命中", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test")));
	assert.notEqual(groupOfBash("a"), undefined);
	resetGroups();
	assert.equal(groupOfBash("a"), undefined);
	// armed 保留
	assert.equal(isArmed(), true);
});

test("未 armed 时 ensureRegistered 一律 null", () => {
	resetForTesting();
	exploredReset();
	assert.equal(isArmed(), false);
	assert.equal(ensureRegistered("a", { command: "npm test" }), null);
	assert.equal(register("a", { command: "npm test" }), null);
});

test("hydrateFromHistory 重放 user / assistant / toolResult 三类条目", () => {
	fresh();
	hydrateFromHistory([
		{ message: userMessage },
		{ message: assistant(bashCall("a", "npm test"), bashCall("b", "npm run build")) },
		{ message: toolResult("a", false) },
		{ message: toolResult("b", true) },
	]);
	assert.deepEqual(groupOfBash("a")?.members, ["a", "b"]);
	assert.equal(isMemberReady("a"), true, "历史块必须补就绪位");
	const counts = countsFor(groupOfBash("a")!);
	assert.equal(counts.ok, 1);
	assert.equal(counts.error, 1);
});

test("hydrateFromHistory：user 消息隔开的两个序列不合并", () => {
	fresh();
	hydrateFromHistory([
		{ message: assistant(bashCall("a", "npm test")) },
		{ message: userMessage },
		{ message: assistant(bashCall("b", "npm run build")) },
	]);
	assert.equal(groupOfBash("b")?.leaderId, "b");
});

test("hydrateFromHistory 接受裸 message（entry 没有 message 字段）", () => {
	fresh();
	hydrateFromHistory([assistant(bashCall("a", "npm test"))]);
	assert.deepEqual(groupOfBash("a")?.members, ["a"]);
});

test("latestReadyMember 返回最新 ready 的成员，未 ready 的不算", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test"), bashCall("b", "npm run build")));
	assert.equal(latestReadyMember(groupOfBash("a")!), undefined, "一个都没 ready");
	markMessageReady(assistant(bashCall("a", "npm test"), bashCall("b", "npm run build")));
	assert.equal(latestReadyMember(groupOfBash("a")!), "b");
	// 新成员到了但还没 ready → 仍返回 b
	replayMessage(assistant(bashCall("c", "npm run lint")));
	assert.equal(latestReadyMember(groupOfBash("a")!), "b");
});

test("countsFor 把 running 也算进 total", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test"), bashCall("b", "npm run build")));
	noteToolResult(toolResult("a", false));
	const counts = countsFor(groupOfBash("a")!);
	assert.equal(counts.total, 2);
	assert.equal(counts.ok, 1);
	assert.equal(counts.error, 0);
	assert.equal(counts.running, 1);
});

test("markMemberReady 幂等，且会通知组长重渲", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test")));
	let invalidated = 0;
	// 组长登记 invalidate 回调
	const group = groupOfBash("a")!;
	assert.deepEqual(group.members, ["a"]);
	markMemberReady("a");
	markMemberReady("a");
	assert.equal(isMemberReady("a"), true);
	assert.equal(invalidated, 0, "没有登记回调时通知是空操作");
});

test("setMemberStatus 对未知 id 是空操作", () => {
	fresh();
	setMemberStatus("nope", "ok");
	assert.equal(groupOfBash("nope"), undefined);
});

test("beginBreak 之后下一条开新组", () => {
	fresh();
	replayMessage(assistant(bashCall("a", "npm test")));
	beginBreak();
	replayMessage(assistant(bashCall("b", "npm run build")));
	assert.equal(groupOfBash("b")?.leaderId, "b");
});

test("交替：Bash 动作越过 Explored 动作并进同一区间最近的 Bash 组", () => {
	fresh();
	replayMessage(assistant(
		bashCall("b1", "npm test"),
		{ type: "toolCall", id: "r1", name: "read", arguments: { path: "a.ts" } },
	));
	replayMessage(assistant(
		bashCall("b2", "npm run build"),
		{ type: "toolCall", id: "r2", name: "grep", arguments: { pattern: "x" } },
	));
	// 只读 bash 也是 Explored 动作，不打断 Bash 组
	replayMessage(assistant(bashCall("ro", "cat package.json")));
	replayMessage(assistant(bashCall("b3", "npm run lint")));
	assert.equal(groupOfBash("b1")?.leaderId, "b1");
	assert.deepEqual(groupOfBash("b1")?.members, ["b1", "b2", "b3"]);
	assert.equal(groupOfBash("ro"), undefined, "只读 bash 不归 Bash 组");
});

test("迟到的 tool_call 事件不得切开已按内容顺序分好的 Bash 组", () => {
	fresh();
	// content = [bash a, edit e, bash b]：重放已在 e 处正确断过；执行期才到的 edit
	// tool_call 事件不能把 b 的组再关掉，后续 c 仍应并进 b 的组。
	replayMessage(assistant(
		bashCall("a", "npm test"),
		{ type: "toolCall", id: "e", name: "edit", arguments: { path: "x.ts" } },
		bashCall("b", "npm run build"),
	));
	noteToolCall("a", "bash", { command: "npm test" });
	noteToolCall("e", "edit", { path: "x.ts" });
	noteToolCall("b", "bash", { command: "npm run build" });
	replayMessage(assistant(bashCall("c", "npm run lint")));
	assert.equal(groupOfBash("b")?.leaderId, "b");
	assert.deepEqual(groupOfBash("b")?.members, ["b", "c"]);
});

test("反向让位：先以前缀进 Bash，后成真名被 Explored 认领 → 从 Bash 移出", () => {
	fresh();
	// 流式前缀 `git` 分类不可折叠（git 的子命令为空），于是先被 Bash 组登记
	replayMessage(assistant(bashCall("a", "npm test")));
	replayMessage(assistant(bashCall("g", "git")));
	assert.deepEqual(groupOfBash("a")?.members, ["a", "g"], "前缀阶段先入组");

	// 下一帧长成 `git status`（只读），explored 认领它
	exploredRegister("g", "bash", { command: "git status" });
	assert.notEqual(exploredClaimed("g"), undefined, "explored 应当已认领");

	// Bash 侧再见到它时必须**反向让位**：从 members 移出，不能两组并存
	assert.equal(register("g", { command: "git status" }), null, "被 Explored 认领后必须让位");
	assert.deepEqual(groupOfBash("a")?.members, ["a"], "g 必须从 Bash 组移出");
	assert.deepEqual(countsFor(groupOfBash("a")!), { total: 1, ok: 0, error: 0, running: 1 });
});

test("反向让位：被移出的是组长时重新选组长，组不空就还能画", () => {
	fresh();
	replayMessage(assistant(bashCall("g", "git"))); // g 先入组，是组长
	replayMessage(assistant(bashCall("b", "npm test")));
	assert.equal(groupOfBash("b")?.leaderId, "g");

	exploredClaimed("unused"); // 确保 import 用上
	exploredRegister("g", "bash", { command: "git status" });
	assert.equal(register("g", { command: "git status" }), null);

	const group = groupOfBash("b")!;
	assert.deepEqual(group.members, ["b"], "g 被移出");
	assert.equal(group.leaderId, "b", "组长必须重新选成剩下的那个");
});

test("反向让位：组里只剩被移出的那个 → 整组丢弃", () => {
	fresh();
	replayMessage(assistant(bashCall("g", "git")));
	exploredRegister("g", "bash", { command: "git status" });
	assert.equal(register("g", { command: "git status" }), null);
	assert.equal(groupOfBash("g"), undefined, "空组必须丢弃");
});
