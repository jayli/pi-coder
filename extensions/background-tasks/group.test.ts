/**
 * group.ts 的纯逻辑用例 —— 连续 `run_in_background` 折叠成一整块的共享状态。
 *
 * Run with:  node --test clients/pi/extensions/background-tasks/group.test.ts
 *
 * 本模块是 `globalThis` 单例（渲染层与事件接线可能不在同一个模块实例里，见文件头），
 * 所以每个用例开头都 `resetForTesting()`。
 */

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import {
	arm,
	beginBreak,
	groupMemberCount,
	hydrateFromHistory,
	markResultArrived,
	isArmed,
	noteToolCall,
	noteUserMessage,
	register,
	registerWithInvalidate,
	replayMessage,
	resetForTesting,
	resetGroups,
	shouldCollapseGroupedBlock,
} from "./group.ts";
import { batchSummaryLine, groupSummaryLine, killCountSuffix, noticeCountSuffix, outputCountSuffix, taskCountSuffix } from "./render.ts";

/** 造一条 assistant 消息（content 块按调用顺序）。 */
function assistant(...content: unknown[]) {
	return { role: "assistant", content };
}

const call = (id: string, name = "run_in_background") => ({ type: "toolCall", id, name, arguments: {} });
const text = (value: string) => ({ type: "text", text: value });
const think = (value: string) => ({ type: "thinking", thinking: value });

beforeEach(() => {
	resetForTesting();
});

describe("armed 闸：没见过会话事件就不参与折叠", () => {
	it("未 arm 时 register 不入表、不折叠", () => {
		assert.equal(isArmed(), false);
		assert.equal(register("a"), null);
		assert.equal(groupMemberCount("a"), 0);
		assert.equal(shouldCollapseGroupedBlock("a", false), false);
	});

	it("arm 之后才登记", () => {
		arm();
		assert.notEqual(register("a"), null);
		assert.equal(groupMemberCount("a"), 1);
	});

	it("registerWithInvalidate 未 arm 时只记 invalidate、不入表（不会静默变 0 行）", () => {
		let calls = 0;
		registerWithInvalidate("a", () => calls++);
		assert.equal(groupMemberCount("a"), 0);
		arm();
		registerWithInvalidate("a", () => calls++);
		register("b");
		assert.equal(groupMemberCount("a"), 2);
		assert.equal(calls, 1, "b 加入时 a 被叫醒一次");
	});

	it("id 不合法（空串 / undefined）一律不入表", () => {
		arm();
		assert.equal(register(""), null);
		assert.equal(registerWithInvalidate(undefined, () => {}), undefined);
		assert.equal(groupMemberCount(undefined), 0);
	});
});

describe("折叠判定：只留一块（最新已有结果的那块）", () => {
	it("单成员不折叠（与改这条之前逐字节相同）", () => {
		arm();
		register("a");
		assert.equal(shouldCollapseGroupedBlock("a", false), false);
		assert.equal(taskCountSuffix(groupMemberCount("a")), "", "单块标题没有数量后缀");
	});

	it("多成员里只有最后一个不折叠", () => {
		arm();
		for (const id of ["a", "b", "c"]) register(id);
		assert.equal(shouldCollapseGroupedBlock("a", false), true);
		assert.equal(shouldCollapseGroupedBlock("b", false), true);
		assert.equal(shouldCollapseGroupedBlock("c", false), false);
		assert.equal(taskCountSuffix(groupMemberCount("c")), " (3 tasks)");
	});

	it("展开态（ctrl+o）一律不折叠 —— 那是「看全部」的出口", () => {
		arm();
		for (const id of ["a", "b"]) register(id);
		assert.equal(shouldCollapseGroupedBlock("a", true), false);
		assert.equal(shouldCollapseGroupedBlock("b", true), false);
	});

	it("登记幂等：同一 id 反复登记不会重复计数（message_update 会反复重放）", () => {
		arm();
		register("a");
		register("a");
		register("a");
		assert.equal(groupMemberCount("a"), 1);
	});

	it("新成员加入时叫醒**同组老成员**，且只叫一次每个", () => {
		arm();
		const woke: string[] = [];
		registerWithInvalidate("a", () => woke.push("a"));
		registerWithInvalidate("b", () => woke.push("b"));
		assert.deepEqual(woke, ["a"], "b 加入时 a 被叫醒；b 自己不需要（它还渲染过）");
		register("c");
		assert.deepEqual(woke.sort(), ["a", "a", "b"], "c 加入时同组的 a / b 都叫醒");
	});
});

describe("画区归属：最新**已有结果**的那一块（用户 2026-12-13 实测报的观感问题）", () => {
	it("一个结果都没到 → 最新成员画标题（不是整块空白）", () => {
		arm();
		for (const id of ["a", "b", "c"]) register(id);
		assert.equal(shouldCollapseGroupedBlock("a", false), true);
		assert.equal(shouldCollapseGroupedBlock("b", false), true);
		assert.equal(shouldCollapseGroupedBlock("c", false), false, "没有结果时由最新那块画标题");
	});

	it("只有第 1 块有结果时，第 1 块画正文、不让位给还没结果的最新块", () => {
		arm();
		for (const id of ["a", "b", "c"]) register(id);
		markResultArrived("a");
		assert.equal(shouldCollapseGroupedBlock("a", false), false, "有结果的那块画正文");
		assert.equal(shouldCollapseGroupedBlock("b", false), true);
		assert.equal(shouldCollapseGroupedBlock("c", false), true, "没结果的最新块不画（否则又是空白）");
	});

	it("结果按顺序回来：画区始终移交给最新那个已出结果的块（不出现空白帧）", () => {
		arm();
		for (const id of ["a", "b", "c"]) register(id);
		markResultArrived("a");
		const painters = (): string[] => ["a", "b", "c"].filter((id) => !shouldCollapseGroupedBlock(id, false));
		assert.deepEqual(painters(), ["a"]);
		markResultArrived("b");
		assert.deepEqual(painters(), ["b"], "b 的结果一到就接管，不会同时留两个");
		markResultArrived("c");
		assert.deepEqual(painters(), ["c"]);
	});

	it("markResultArrived 叫醒被顶替的那一块（否则它会停在旧状态）", () => {
		arm();
		const woke: string[] = [];
		registerWithInvalidate("a", () => woke.push("a"));
		registerWithInvalidate("b", () => woke.push("b"));
		woke.length = 0; // 登记阶段的叫醒不算这次断言
		markResultArrived("a");
		assert.deepEqual(woke, ["b"], "a 抢到画区时叫醒同组其它块（b）—— 就是这一次叫醒让位");
		woke.length = 0;
		markResultArrived("b");
		assert.deepEqual(woke, ["a"], "b 接管时叫醒 a，让 a 折叠");
	});

	it("markResultArrived 幂等：同一块重复报告不重复叫醒", () => {
		arm();
		let woke = 0;
		registerWithInvalidate("a", () => {});
		registerWithInvalidate("b", () => woke++);
		markResultArrived("a");
		woke = 0;
		markResultArrived("a");
		assert.equal(woke, 0);
	});

	it("未登记 / 未 armed 的 id 报告结果不抛、也不建组", () => {
		markResultArrived("ghost");
		assert.equal(groupMemberCount("ghost"), 0);
		assert.equal(markResultArrived(undefined), undefined);
	});
});

describe("断组：只有非空 thinking / user / 其它工具断（旁白不断）", () => {
	it("同一条消息里连起 3 个 → 一个组", () => {
		replayMessage(assistant(call("a"), call("b"), call("c")));
		assert.equal(groupMemberCount("a"), 3);
		assert.equal(shouldCollapseGroupedBlock("a", false), true);
		assert.equal(shouldCollapseGroupedBlock("c", false), false);
	});

	it("跨 assistant 消息也不断（模型常分两条消息起任务）", () => {
		replayMessage(assistant(call("a")));
		replayMessage(assistant(call("b")));
		assert.equal(groupMemberCount("a"), 2, "换消息不断组");
	});

	it("非空 text（旁白）不断组（用户 2026-12-13 定）", () => {
		// 实测形状：模型几乎每条后台任务前面都会说一句「现在跑全量回归」——
		// 那句话属于任务本身，不该把自己那一组和上一组切开，否则零碎建立的任务永远折叠不起来。
		replayMessage(assistant(call("a")));
		replayMessage(assistant(text("先起一个，看看能不能跑"), call("b")));
		assert.equal(groupMemberCount("a"), 2, "旁白不再封口");
		assert.equal(groupMemberCount("b"), 2);
		assert.equal(shouldCollapseGroupedBlock("a", false), true);
	});

	it("旁白夹在同一组的两个成员之间也不断", () => {
		replayMessage(assistant(call("a"), text("中间插一句"), call("b")));
		assert.equal(groupMemberCount("a"), 2);
	});

	it("空 text 不断组（只有空白的旁白不该把组拆开）", () => {
		replayMessage(assistant(call("a"), text("   "), call("b")));
		assert.equal(groupMemberCount("a"), 2);
	});

	it("非空 thinking 断组；空 thinking 不断", () => {
		replayMessage(assistant(call("a"), think("   "), call("b")));
		assert.equal(groupMemberCount("a"), 2, "空 thinking 不断组");

		resetForTesting();
		replayMessage(assistant(call("a"), think("先看看有没有跑着的任务"), call("b")));
		assert.equal(groupMemberCount("a"), 1);
		assert.equal(groupMemberCount("b"), 1);
	});

	it("其它工具调用断组（bash / bg_wait …）", () => {
		replayMessage(assistant(call("a"), call("b", "bash"), call("c", "bg_wait"), call("d")));
		assert.equal(groupMemberCount("a"), 1);
		assert.equal(groupMemberCount("d"), 1);
	});

	it("连续 background_kill 自成一个组（用户 2026-12-15 定）", () => {
		replayMessage(assistant(call("k1", "background_kill"), call("k2", "background_kill"), call("k3", "background_kill")));
		assert.equal(groupMemberCount("k1"), 3);
		assert.equal(shouldCollapseGroupedBlock("k1", false), true);
		assert.equal(shouldCollapseGroupedBlock("k3", false), false);
	});

	it("三种可折叠工具各自成组、不混在一起", () => {
		replayMessage(assistant(
			call("r1"), call("r2"),
			call("o1", "background_output"), call("o2", "background_output"),
			call("k1", "background_kill"), call("k2", "background_kill"),
		));
		assert.equal(groupMemberCount("r1"), 2);
		assert.equal(groupMemberCount("o1"), 2);
		assert.equal(groupMemberCount("k1"), 2);
	});

	it("连续 background_output 自成一个组（用户 2026-12-15 定）", () => {
		replayMessage(assistant(call("o1", "background_output"), call("o2", "background_output"), call("o3", "background_output")));
		assert.equal(groupMemberCount("o1"), 3);
		assert.equal(shouldCollapseGroupedBlock("o1", false), true);
		assert.equal(shouldCollapseGroupedBlock("o3", false), false);
	});

	it("run_in_background 与 background_output 各自成组、不混在一起", () => {
		replayMessage(assistant(call("r1"), call("r2"), call("o1", "background_output"), call("o2", "background_output")));
		assert.equal(groupMemberCount("r1"), 2);
		assert.equal(groupMemberCount("o1"), 2);
		// 反向也成立：断组后先读输出、再起任务 → 各成一组
		replayMessage(assistant(think("换个话题"), call("o3", "background_output"), call("r3")));
		assert.equal(groupMemberCount("o3"), 1, "工具切换封口旧组");
		assert.equal(groupMemberCount("r3"), 1);
	});

	it("tool_call 兜底：background_output 也登记（同工具有归属）", () => {
		noteToolCall("background_output", "x1");
		noteToolCall("background_output", "x2");
		assert.equal(groupMemberCount("x1"), 2);
		noteToolCall("background_output", "x3");
		assert.equal(groupMemberCount("x3"), 3);
	});

	it("user 消息断组", () => {
		replayMessage(assistant(call("a")));
		noteUserMessage();
		replayMessage(assistant(call("b")));
		assert.equal(groupMemberCount("a"), 1);
		assert.equal(groupMemberCount("b"), 1);
	});

	it("tool_call 兜底：run_in_background 登记、其它工具断组", () => {
		noteToolCall("run_in_background", "a");
		noteToolCall("run_in_background", "b");
		assert.equal(groupMemberCount("a"), 2);
		noteToolCall("bash", "x");
		noteToolCall("run_in_background", "c");
		assert.equal(groupMemberCount("c"), 1);
	});

	it("beginBreak 之后的下一个调用开新组", () => {
		replayMessage(assistant(call("a")));
		beginBreak();
		replayMessage(assistant(call("b")));
		assert.equal(groupMemberCount("a"), 1);
		assert.equal(groupMemberCount("b"), 1);
	});
});

describe("流式重放：内容指纹去重（pi 每次都发新对象）", () => {
	it("同一条消息的多次更新只登记一次，追加的块继续入组", () => {
		replayMessage(assistant(call("a")));
		// 模拟 message_update：新对象、content 追加了第二个块
		replayMessage({ role: "assistant", content: [call("a"), call("b")] });
		assert.equal(groupMemberCount("a"), 2);
		// 指纹相同时（同样的内容再来一遍）不重复处理
		assert.equal(replayMessage(assistant(call("a"), call("b"))), 0);
	});

	it("最后一块是空 thinking 时停在游标上，等正文到达再判（真 Think 到要断组）", () => {
		replayMessage(assistant(call("a"), think("")));
		assert.equal(groupMemberCount("a"), 1);
		// 空 thinking 后面又追加了任务：中间那个空块没断组
		replayMessage({ role: "assistant", content: [call("a"), think(""), call("b")] });
		assert.equal(groupMemberCount("a"), 2, "空 thinking 被跳过");
	});

	it("新消息比上一条长时不会被误当成追加", () => {
		replayMessage(assistant(call("a")));
		// 新消息：第 0 块是别的 id，指纹里最后一个块也不同（旁白不再断组，所以这里靠 thinking 判）
		replayMessage(assistant(think("换个话题"), call("b")));
		assert.equal(groupMemberCount("a"), 1);
		assert.equal(groupMemberCount("b"), 1);
	});

	it("非 assistant 消息不推进游标", () => {
		assert.equal(replayMessage({ role: "user", content: [] }), 0);
		assert.equal(replayMessage({ role: "toolResult", content: [] }), 0);
		assert.equal(replayMessage(undefined), 0);
	});
});

describe("历史重放与新会话", () => {
	it("hydrateFromHistory 按顺序重放：跨消息的连续任务仍然并成一组", () => {
		hydrateFromHistory([
			{ role: "user", content: [{ type: "text", text: "起三个任务" }] },
			{ message: assistant(call("a"), call("b")) },
			{ message: assistant(call("c")) },
		]);
		assert.equal(groupMemberCount("a"), 3);
	});

	it("hydrateFromHistory 认 user 条目断组", () => {
		hydrateFromHistory([
			{ message: assistant(call("a")) },
			{ role: "user", content: [] },
			{ message: assistant(call("b")) },
		]);
		assert.equal(groupMemberCount("a"), 1);
		assert.equal(groupMemberCount("b"), 1);
	});

	it("hydrateFromHistory 拿到 undefined / 非数组时只 arm，不抛", () => {
		hydrateFromHistory(undefined);
		assert.equal(isArmed(), true);
		hydrateFromHistory("nope");
		assert.equal(isArmed(), true);
	});

	it("resetGroups 清空成员表但保留 armed，历史可以重新登记", () => {
		arm();
		register("a");
		resetGroups();
		assert.equal(isArmed(), true);
		assert.equal(groupMemberCount("a"), 0);
		hydrateFromHistory([{ message: assistant(call("a"), call("b")) }]);
		assert.equal(groupMemberCount("a"), 2, "重放后历史分组回来了");
	});
});

describe("正文的一行汇总（用户 2026-12-13 定，第二轮）", () => {
	it("多任务：`All N tasks in the background.`", () => {
		assert.equal(groupSummaryLine(2), "All 2 tasks in the background.");
		assert.equal(groupSummaryLine(5), "All 5 tasks in the background.");
		assert.equal(batchSummaryLine(3), "3 background tasks finished.");
	});

	it("单任务也用合并汇总（用户 2026-12-15 定）", () => {
		assert.equal(groupSummaryLine(1), "All 1 tasks in the background.");
	});

	it("0 个 → undefined；终态通知的单任务仍保留完整正文", () => {
		assert.equal(groupSummaryLine(0), undefined);
		assert.equal(batchSummaryLine(1), undefined);
		assert.equal(batchSummaryLine(0), undefined);
	});

	it("异常输入不产汇总（NaN / Infinity / 负数）", () => {
		assert.equal(groupSummaryLine(Number.NaN), undefined);
		assert.equal(groupSummaryLine(Number.POSITIVE_INFINITY), undefined);
		assert.equal(groupSummaryLine(-3), undefined);
		assert.equal(batchSummaryLine(Number.NaN), undefined);
	});
});

describe("标题的数量后缀", () => {
	it("0 / 1 个 → 空串（单块标题逐字节不变）", () => {
		assert.equal(taskCountSuffix(0), "");
		assert.equal(taskCountSuffix(1), "");
	});

	it("minCount=1 时单任务也带数量（单任务合并形态用）", () => {
		assert.equal(taskCountSuffix(1, "tasks", 1), " (1 tasks)");
		assert.equal(taskCountSuffix(0, "tasks", 1), "");
	});

	it("2 个以上 → ` (N tasks)`", () => {
		assert.equal(taskCountSuffix(2), " (2 tasks)");
		assert.equal(taskCountSuffix(5), " (5 tasks)");
		assert.equal(taskCountSuffix(12), " (12 tasks)");
	});

	it("异常输入不产后缀（NaN / Infinity / 负数）", () => {
		assert.equal(taskCountSuffix(Number.NaN), "");
		assert.equal(taskCountSuffix(Number.POSITIVE_INFINITY), "");
		assert.equal(taskCountSuffix(-3), "");
	});
});

describe("background_output 分组的数量后缀（用户 2026-12-15 定）", () => {
	it("0 / 1 个 → 空串；2 个以上 → ` (N outputs)`", () => {
		assert.equal(outputCountSuffix(0), "");
		assert.equal(outputCountSuffix(1), "");
		assert.equal(outputCountSuffix(2), " (2 outputs)");
		assert.equal(outputCountSuffix(5), " (5 outputs)");
	});
});

describe("background_kill 分组的数量后缀（用户 2026-12-15 定）", () => {
	it("0 / 1 个 → 空串；2 个以上 → ` (N kills)`", () => {
		assert.equal(killCountSuffix(0), "");
		assert.equal(killCountSuffix(1), "");
		assert.equal(killCountSuffix(2), " (2 kills)");
		assert.equal(killCountSuffix(10), " (10 kills)");
	});
});

describe("终态通知折叠组的标题后缀（用户 2026-12-15 定）", () => {
	it("0 / 1 个 → 空串；2 个以上 → ` (N tasks finished)`", () => {
		assert.equal(noticeCountSuffix(0), "");
		assert.equal(noticeCountSuffix(1), "");
		assert.equal(noticeCountSuffix(2), " (2 tasks finished)");
		assert.equal(noticeCountSuffix(10), " (10 tasks finished)");
	});
});
