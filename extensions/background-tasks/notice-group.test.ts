/**
 * Tests for notice-group.ts — 终态通知的分组单例（纯逻辑，不 import pi / pi-tui）。
 *
 * Run with:  node --test clients/pi/extensions/background-tasks/notice-group.test.ts
 */

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import {
	NOTICE_ENTRY_TYPE,
	arm,
	currentGroupId,
	groupMembers,
	hydrateFromHistory,
	isArmed,
	noteUserMessage,
	registerNotice,
	resetForTesting,
	unregisterNotice,
	resetNotices,
} from "./notice-group.ts";

const notice = (id: string) => ({
	task: { id, status: "exited", exitCode: 0 },
	statusLine: `Background task ${id} finished successfully (exit 0), ran 1s.`,
	body: `<background-task-notification>\n…\n</background-task-notification>`,
});
const entry = (group: string, head: boolean, id: string) => ({
	type: "custom",
	customType: NOTICE_ENTRY_TYPE,
	data: { group, head, notice: notice(id) },
});

beforeEach(() => {
	resetForTesting();
	arm();
});

test("未 armed 时不登记", () => {
	resetForTesting();
	registerNotice({ group: "g", head: true, notice: notice("bg_1") });
	assert.equal(groupMembers("g").length, 0);
	assert.equal(isArmed(), false);
});

test("同组按登记顺序返回", () => {
	registerNotice({ group: "g", head: true, notice: notice("bg_1") });
	registerNotice({ group: "g", head: false, notice: notice("bg_2") });
	assert.deepEqual(
		groupMembers("g").map((m) => m.notice.task.id),
		["bg_1", "bg_2"],
	);
});

test("registerNotice 幂等（同一 group+task.id 只登记一次）", () => {
	const d = { group: "g", head: true, notice: notice("bg_1") };
	registerNotice(d);
	registerNotice(d);
	assert.equal(groupMembers("g").length, 1);
});

test("unregisterNotice 撤销登记（appendEntry 失败回滚用）", () => {
	const d = { group: "g", head: true, notice: notice("bg_1") };
	registerNotice(d);
	unregisterNotice(d);
	assert.equal(groupMembers("g").length, 0);
	registerNotice(d);
	assert.equal(groupMembers("g").length, 1, "seen 也清掉，可以重新登记");
});

test("user 消息封口：currentGroupId 换新", () => {
	const first = currentGroupId();
	noteUserMessage();
	assert.notEqual(currentGroupId(), first);
});

test("工具调用 / thinking 不断组（本模块不提供封口入口）", () => {
	const first = currentGroupId();
	assert.equal(currentGroupId(), first);
});

test("hydrateFromHistory：按顺序重建，user 消息封口", () => {
	const g1 = "g1";
	hydrateFromHistory([
		entry(g1, true, "bg_1"),
		entry(g1, false, "bg_2"),
		{ type: "message", message: { role: "user", content: "下一轮" } },
		entry("g2", true, "bg_3"),
	]);
	assert.deepEqual(
		groupMembers(g1).map((m) => m.notice.task.id),
		["bg_1", "bg_2"],
	);
	assert.deepEqual(
		groupMembers("g2").map((m) => m.notice.task.id),
		["bg_3"],
	);
});

test("resetNotices 清分组但保留 armed", () => {
	registerNotice({ group: "g", head: true, notice: notice("bg_1") });
	resetNotices();
	assert.equal(groupMembers("g").length, 0);
	assert.equal(isArmed(), true);
});
