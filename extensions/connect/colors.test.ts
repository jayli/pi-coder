/**
 * connect/colors.ts 的纯逻辑单测：主色池、去重、排除 dim/muted、随机选空闲槽、
 * 登记表读写/原子写、残留清理、占用/释放。
 *
 *   node --test clients/pi/extensions/connect/colors.test.ts
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	PRIMARY_COLOR_SLOTS,
	addAllocation,
	allocationsPath,
	buildColorPool,
	colorKey,
	pairKey,
	pickUnusedSlot,
	pruneStaleAllocations,
	readAllocations,
	releaseColor,
	removeAllocation,
	reserveColor,
	writeAllocations,
	type ColorAllocation,
	type ColorPoolEntry,
} from "./colors.ts";
import { socketPathFor } from "./protocol.ts";

function withDir<T>(fn: (dir: string) => T): T {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-connect-colors-"));
	try {
		return fn(dir);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

const POOL: ColorPoolEntry[] = [
	{ slot: "accent", color: "#111111" },
	{ slot: "success", color: "#222222" },
	{ slot: "error", color: "#333333" },
];

test("主色槽位是 21 个前景槽（22 主色去掉背景的 selectedBg），不含 dim/muted", () => {
	assert.equal(PRIMARY_COLOR_SLOTS.length, 21);
	assert.equal(PRIMARY_COLOR_SLOTS.includes("selectedBg" as never), false);
	assert.equal(PRIMARY_COLOR_SLOTS.includes("dim" as never), false);
	assert.equal(PRIMARY_COLOR_SLOTS.includes("muted" as never), false);
});

test("colorKey：rgb 对象、indexed、字符串都能归一成可比较的键", () => {
	assert.equal(colorKey({ kind: "rgb", r: 72, g: 160, b: 199 }), "rgb:72,160,199");
	assert.equal(colorKey({ kind: "indexed", index: 3 }), "indexed:3");
	assert.equal(colorKey("#8cdaff"), "#8cdaff");
	assert.equal(colorKey("  #fff  "), "#fff");
	assert.equal(colorKey(undefined), undefined);
	assert.equal(colorKey(""), undefined);
	assert.equal(colorKey(42), undefined);
});

test("buildColorPool：按当前主题角色表解析主色、按色值去重、排除与 dim/muted 同值的槽", () => {
	const colors: Record<string, unknown> = {
		dim: { kind: "rgb", r: 1, g: 1, b: 1 },
		muted: { kind: "rgb", r: 2, g: 2, b: 2 },
		accent: { kind: "rgb", r: 10, g: 10, b: 10 },
		borderAccent: { kind: "rgb", r: 10, g: 10, b: 10 }, // 同值去重
		border: { kind: "rgb", r: 20, g: 20, b: 20 },
		success: { kind: "rgb", r: 1, g: 1, b: 1 }, // 与 dim 同值 → 排除
		error: { kind: "rgb", r: 2, g: 2, b: 2 }, // 与 muted 同值 → 排除
		warning: { kind: "rgb", r: 30, g: 30, b: 30 },
		selectedBg: { kind: "rgb", r: 99, g: 99, b: 99 }, // 不是主色槽
	};
	const pool = buildColorPool(colors);
	assert.deepEqual(
		pool.map((entry) => entry.slot),
		["accent", "border", "warning"],
	);
	assert.equal(buildColorPool(undefined).length, 0);
	assert.equal(buildColorPool({}).length, 0);
});

test("pickUnusedSlot：只在没被占用的槽里随机挑；占满返回 undefined", () => {
	const allocations: ColorAllocation[] = [
		{ slot: "accent", color: "#111111", pair: ["a", "b"] },
		{ slot: "success", color: "#222222", pair: ["c", "d"] },
	];
	// random 恒 0 → 唯一空闲的 error
	assert.equal(pickUnusedSlot(POOL, allocations, () => 0)?.slot, "error");
	// 按色值也算占用（换肤后同色不同槽不再分配）
	const byColor: ColorAllocation[] = [{ slot: "syntaxKeyword", color: "#222222", pair: ["a", "b"] }];
	assert.equal(pickUnusedSlot(POOL, byColor, () => 0)?.slot, "accent");
	// 全部占用 → undefined
	const all = POOL.map((e) => ({ slot: e.slot, color: e.color, pair: ["x", "y"] as [string, string] }));
	assert.equal(pickUnusedSlot(POOL, all, () => 0), undefined);
	// random 越界也被夹回有效范围
	assert.equal(pickUnusedSlot(POOL, [], () => 0.999)?.slot, "error");
	assert.equal(pickUnusedSlot([], [], () => 0), undefined);
});

test("pairKey / addAllocation / removeAllocation：pair 无序、按 pair 去重、删除幂等", () => {
	assert.equal(pairKey("a", "b"), pairKey("b", "a"));
	let list: ColorAllocation[] = [];
	list = addAllocation(list, { slot: "accent", color: "#111111", pair: ["b", "a"] });
	assert.equal(list.length, 1);
	assert.deepEqual(list[0]!.pair, ["a", "b"], "pair 归一成有序");
	list = addAllocation(list, { slot: "success", color: "#222222", pair: ["a", "b"] });
	assert.equal(list.length, 1, "同一 pair 不重复占两个颜色");
	list = addAllocation(list, { slot: "success", color: "#222222", pair: ["a", "c"] });
	assert.equal(list.length, 2);
	assert.equal(removeAllocation(list, ["c", "a"]).length, 1);
	assert.equal(removeAllocation(list, ["x", "y"]).length, 2, "不存在时原样返回");
});

test("readAllocations / writeAllocations：原子写往返，损坏或缺失容忍为空数组", () => {
	withDir((dir) => {
		assert.deepEqual(readAllocations(dir), []);
		const list: ColorAllocation[] = [{ slot: "accent", color: "#111111", pair: ["a", "b"] }];
		writeAllocations(dir, list);
		assert.deepEqual(readAllocations(dir), list);
		assert.equal(fs.readdirSync(dir).some((f) => f.endsWith(".tmp")), false, "临时文件已 rename 掉");
		fs.writeFileSync(allocationsPath(dir), "{not json", "utf8");
		assert.deepEqual(readAllocations(dir), []);
		fs.writeFileSync(allocationsPath(dir), JSON.stringify({ allocations: [{ slot: 1 }, "junk", { slot: "accent", color: "#1", pair: ["a", "b"] }] }));
		assert.deepEqual(readAllocations(dir), [{ slot: "accent", color: "#1", pair: ["a", "b"] }]);
	});
});

test("pruneStaleAllocations：任一端 socket 不存在即释放；带 pid 时按进程存活判定", () => {
	const list: ColorAllocation[] = [
		{ slot: "accent", color: "#111111", pair: ["a1", "b1"] },
		{ slot: "success", color: "#222222", pair: ["a2", "b2"] },
	];
	const pruned = pruneStaleAllocations(list, (id) => id !== "b1");
	assert.deepEqual(pruned.map((e) => e.pair), [["a2", "b2"]]);

	// 带 pid 的条目：pid 还活着就保留（即使 socket 文件已经不在了），pid 死了就释放
	const withPid: ColorAllocation[] = [
		{ slot: "accent", color: "#111111", pair: ["a1", "b1"], pid: 111 },
		{ slot: "success", color: "#222222", pair: ["a2", "b2"], pid: 222 },
	];
	const prunedByPid = pruneStaleAllocations(withPid, () => false, (pid) => pid === 111);
	assert.deepEqual(prunedByPid.map((e) => e.pair), [["a1", "b1"]]);
});

test("reserveColor / releaseColor：锁内清理残留、选未占用、同一 pair 复用、释放后可再分配", () => {
	withDir((dir) => {
		// 预置一条残留（socket 不存在）
		writeAllocations(dir, [{ slot: "accent", color: "#111111", pair: ["ghost", "ghost2"] }]);
		const socketAlive = (id: string): boolean => !id.startsWith("ghost");
		const a = reserveColor(dir, POOL, ["s1", "s2"], { socketExists: socketAlive, random: () => 0 });
		assert.equal(a?.slot, "accent", "残留已被清理，accent 可用");
		assert.deepEqual(a?.pair, ["s1", "s2"]);
		// 同一 pair 再次申请复用原槽，不再占别的
		const again = reserveColor(dir, POOL, ["s2", "s1"], { socketExists: socketAlive, random: () => 0.99 });
		assert.equal(again?.slot, "accent");
		// 另一对拿到下一个空闲槽
		const b = reserveColor(dir, POOL, ["s3", "s4"], { socketExists: socketAlive, random: () => 0 });
		assert.equal(b?.slot, "success");
		assert.equal(readAllocations(dir).length, 2);
		// 释放（无序）后颜色可复用
		releaseColor(dir, ["s2", "s1"], { socketExists: socketAlive });
		releaseColor(dir, ["s2", "s1"], { socketExists: socketAlive }); // 幂等
		assert.equal(readAllocations(dir).length, 1);
		const c = reserveColor(dir, POOL, ["s5", "s6"], { socketExists: socketAlive, random: () => 0 });
		assert.equal(c?.slot, "accent");
		// 锁目录不残留
		assert.equal(fs.existsSync(path.join(dir, "colors.lock")), false);
		// 池用尽 → undefined，不写新条目
		const d = reserveColor(dir, POOL, ["s7", "s8"], { socketExists: socketAlive, random: () => 0 });
		assert.equal(d?.slot, "error");
		const e = reserveColor(dir, POOL, ["s9", "s10"], { socketExists: socketAlive, random: () => 0 });
		assert.equal(e, undefined);
		assert.equal(readAllocations(dir).length, 3);
	});
});

test("reserveColor 默认按 pid（没 pid 时按 socket 文件）清理残留", () => {
	withDir((dir) => {
		fs.writeFileSync(socketPathFor(dir, "alive-1"), "");
		fs.writeFileSync(socketPathFor(dir, "alive-2"), "");
		writeAllocations(dir, [
			{ slot: "accent", color: "#111111", pair: ["alive-1", "alive-2"] },
			{ slot: "success", color: "#222222", pair: ["dead-1", "dead-2"] },
		]);
		const got = reserveColor(dir, POOL, ["n1", "n2"], { random: () => 0 });
		assert.equal(got?.slot, "success", "dead 条目已清，success 可用；alive 仍占用 accent");

		// 带 pid 的条目：pid 活着就保留，即使两端 socket 文件都不在
		writeAllocations(dir, [
			{ slot: "accent", color: "#111111", pair: ["x1", "x2"], pid: 4242 },
			{ slot: "success", color: "#222222", pair: ["y1", "y2"], pid: 9999 },
		]);
		const gotPid = reserveColor(dir, POOL, ["m1", "m2"], {
			random: () => 0,
			pidAlive: (pid) => pid === 4242,
			socketExists: () => false,
		});
		assert.equal(gotPid?.slot, "success", "死 pid 条目被清；活 pid 条目保留占 accent");
		assert.equal(gotPid?.pid, process.pid, "新条目记录当前进程 pid");
	});
});
