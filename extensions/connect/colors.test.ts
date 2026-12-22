/**
 * connect/colors.ts 的纯逻辑单测：固定优先级候选池（warning → syntaxString → thinkingHigh → accent）、
 * 去重、排除 dim/muted、按顺序选空闲槽与占满后复用、登记表读写/原子写、残留清理、占用/释放。
 *
 *   node --test clients/pi/extensions/connect/colors.test.ts
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	BORDER_COLOR_SLOTS,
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

const TEST_THEME_COLORS: Record<string, unknown> = {
	dim: "#000001",
	muted: "#000002",
	warning: "#aaaaaa",
	syntaxString: "#bbbbbb",
	thinkingHigh: "#cccccc",
	accent: "#dddddd",
};

const POOL: ColorPoolEntry[] = buildColorPool(TEST_THEME_COLORS);

test("候选槽位固定为 warning → syntaxString → thinkingHigh → accent 四个，不含 dim/muted", () => {
	assert.deepEqual([...BORDER_COLOR_SLOTS], ["warning", "syntaxString", "thinkingHigh", "accent"]);
	assert.equal(BORDER_COLOR_SLOTS.includes("dim" as never), false);
	assert.equal(BORDER_COLOR_SLOTS.includes("muted" as never), false);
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

test("buildColorPool：按固定优先级排列、按色值去重（保留高优先级槽）、排除与 dim/muted 同值的槽", () => {
	const colors: Record<string, unknown> = {
		dim: { kind: "rgb", r: 1, g: 1, b: 1 },
		muted: { kind: "rgb", r: 2, g: 2, b: 2 },
		warning: { kind: "rgb", r: 30, g: 30, b: 30 },
		syntaxString: { kind: "rgb", r: 40, g: 40, b: 40 },
		thinkingHigh: { kind: "rgb", r: 50, g: 50, b: 50 },
		accent: { kind: "rgb", r: 40, g: 40, b: 40 }, // 与 syntaxString 同值 → 去重
		success: { kind: "rgb", r: 60, g: 60, b: 60 },
	};
	const pool = buildColorPool(colors);
	assert.deepEqual(
		pool.map((entry) => entry.slot),
		["warning", "syntaxString", "thinkingHigh"],
	);
	// 与 dim 同值的槽被排除
	assert.deepEqual(
		buildColorPool({ dim: "#000001", warning: "#000001", accent: "#111111" }).map((entry) => entry.slot),
		["accent"],
	);
	assert.equal(buildColorPool(undefined).length, 0);
	assert.equal(buildColorPool({}).length, 0);
});

test("pickUnusedSlot：按列表顺序取第一个空闲槽；全被占用后复用占用最少的槽；池为空返回 undefined", () => {
	// 空表 → 第一个候选 warning
	assert.equal(pickUnusedSlot(POOL, [])?.slot, "warning");
	// warning 被占 → 第二个 syntaxString
	const one: ColorAllocation[] = [{ slot: "warning", color: "#aaaaaa", pair: ["a", "b"] }];
	assert.equal(pickUnusedSlot(POOL, one)?.slot, "syntaxString");
	// 按色值也算占用（换肤后同色不同槽不再分配）
	const byColor: ColorAllocation[] = [{ slot: "syntaxKeyword", color: "#bbbbbb", pair: ["a", "b"] }];
	assert.equal(pickUnusedSlot(POOL, byColor)?.slot, "warning");
	// 前三个占用 → accent
	const three: ColorAllocation[] = [
		{ slot: "warning", color: "#aaaaaa", pair: ["a", "b"] },
		{ slot: "syntaxString", color: "#bbbbbb", pair: ["c", "d"] },
		{ slot: "thinkingHigh", color: "#cccccc", pair: ["e", "f"] },
	];
	assert.equal(pickUnusedSlot(POOL, three)?.slot, "accent");
	// 全部各占 1 条 → 允许复用，取列表最靠前的 warning
	const all: ColorAllocation[] = POOL.map((entry, index) => ({
		slot: entry.slot,
		color: entry.color,
		pair: [`x${index}`, `y${index}`],
	}));
	assert.equal(pickUnusedSlot(POOL, all)?.slot, "warning");
	// 占用不均：accent 两条、其它各一条 → 取占用最少的第一个（warning）
	const skewed: ColorAllocation[] = [
		...all,
		{ slot: "accent", color: "#dddddd", pair: ["p", "q"] },
	];
	assert.equal(pickUnusedSlot(POOL, skewed)?.slot, "warning");
	// 只有 thinkingHigh 占用较少时选它
	const fewerHigh: ColorAllocation[] = [
		{ slot: "warning", color: "#aaaaaa", pair: ["a", "b"] },
		{ slot: "warning", color: "#aaaaaa", pair: ["a2", "b2"] },
		{ slot: "syntaxString", color: "#bbbbbb", pair: ["c", "d"] },
		{ slot: "syntaxString", color: "#bbbbbb", pair: ["c2", "d2"] },
		{ slot: "thinkingHigh", color: "#cccccc", pair: ["e", "f"] },
		{ slot: "accent", color: "#dddddd", pair: ["g", "h"] },
		{ slot: "accent", color: "#dddddd", pair: ["g2", "h2"] },
	];
	assert.equal(pickUnusedSlot(POOL, fewerHigh)?.slot, "thinkingHigh");
	assert.equal(pickUnusedSlot([], []), undefined);
});

test("pairKey / addAllocation / removeAllocation：pair 无序、按 pair 去重、删除幂等", () => {
	assert.equal(pairKey("a", "b"), pairKey("b", "a"));
	let list: ColorAllocation[] = [];
	list = addAllocation(list, { slot: "warning", color: "#aaaaaa", pair: ["b", "a"] });
	assert.equal(list.length, 1);
	assert.deepEqual(list[0]!.pair, ["a", "b"], "pair 归一成有序");
	list = addAllocation(list, { slot: "syntaxString", color: "#bbbbbb", pair: ["a", "b"] });
	assert.equal(list.length, 1, "同一 pair 不重复占两个颜色");
	list = addAllocation(list, { slot: "syntaxString", color: "#bbbbbb", pair: ["a", "c"] });
	assert.equal(list.length, 2);
	assert.equal(removeAllocation(list, ["c", "a"]).length, 1);
	assert.equal(removeAllocation(list, ["x", "y"]).length, 2, "不存在时原样返回");
});

test("readAllocations / writeAllocations：原子写往返，损坏或缺失容忍为空数组", () => {
	withDir((dir) => {
		assert.deepEqual(readAllocations(dir), []);
		const list: ColorAllocation[] = [{ slot: "warning", color: "#aaaaaa", pair: ["a", "b"] }];
		writeAllocations(dir, list);
		assert.deepEqual(readAllocations(dir), list);
		assert.equal(fs.readdirSync(dir).some((f) => f.endsWith(".tmp")), false, "临时文件已 rename 掉");
		fs.writeFileSync(allocationsPath(dir), "{not json", "utf8");
		assert.deepEqual(readAllocations(dir), []);
		fs.writeFileSync(allocationsPath(dir), JSON.stringify({ allocations: [{ slot: 1 }, "junk", { slot: "warning", color: "#1", pair: ["a", "b"] }] }));
		assert.deepEqual(readAllocations(dir), [{ slot: "warning", color: "#1", pair: ["a", "b"] }]);
	});
});

test("pruneStaleAllocations：任一端 socket 不存在即释放；带 pid 时按进程存活判定", () => {
	const list: ColorAllocation[] = [
		{ slot: "warning", color: "#aaaaaa", pair: ["a1", "b1"] },
		{ slot: "syntaxString", color: "#bbbbbb", pair: ["a2", "b2"] },
	];
	const pruned = pruneStaleAllocations(list, (id) => id !== "b1");
	assert.deepEqual(pruned.map((e) => e.pair), [["a2", "b2"]]);

	// 带 pid 的条目：pid 还活着就保留（即使 socket 文件已经不在了），pid 死了就释放
	const withPid: ColorAllocation[] = [
		{ slot: "warning", color: "#aaaaaa", pair: ["a1", "b1"], pid: 111 },
		{ slot: "syntaxString", color: "#bbbbbb", pair: ["a2", "b2"], pid: 222 },
	];
	const prunedByPid = pruneStaleAllocations(withPid, () => false, (pid) => pid === 111);
	assert.deepEqual(prunedByPid.map((e) => e.pair), [["a1", "b1"]]);
});

test("reserveColor / releaseColor：按固定优先级分配、同一 pair 复用、释放后可再分配、占满后复用占用最少的颜色", () => {
	withDir((dir) => {
		// 预置一条残留（socket 不存在）
		writeAllocations(dir, [{ slot: "warning", color: "#aaaaaa", pair: ["ghost", "ghost2"] }]);
		const socketAlive = (id: string): boolean => !id.startsWith("ghost");
		const a = reserveColor(dir, POOL, ["s1", "s2"], { socketExists: socketAlive });
		assert.equal(a?.slot, "warning", "残留已被清理，warning 可用");
		assert.deepEqual(a?.pair, ["s1", "s2"]);
		// 同一 pair 再次申请复用原槽，不再占别的
		const again = reserveColor(dir, POOL, ["s2", "s1"], { socketExists: socketAlive });
		assert.equal(again?.slot, "warning");
		// 另一对按顺序拿到下一个候选
		const b = reserveColor(dir, POOL, ["s3", "s4"], { socketExists: socketAlive });
		assert.equal(b?.slot, "syntaxString");
		const c = reserveColor(dir, POOL, ["s5", "s6"], { socketExists: socketAlive });
		assert.equal(c?.slot, "thinkingHigh");
		const d = reserveColor(dir, POOL, ["s7", "s8"], { socketExists: socketAlive });
		assert.equal(d?.slot, "accent");
		assert.equal(readAllocations(dir).length, 4);
		// 第五对：全被占用，复用占用最少的 warning（各占用 1 条，取列表靠前）
		const e = reserveColor(dir, POOL, ["s9", "s10"], { socketExists: socketAlive });
		assert.equal(e?.slot, "warning");
		assert.equal(readAllocations(dir).length, 5);
		// 第六对：syntaxString 与 thinkingHigh、accent 各 1 条，warning 2 条 → 取 syntaxString
		const f = reserveColor(dir, POOL, ["s11", "s12"], { socketExists: socketAlive });
		assert.equal(f?.slot, "syntaxString");
		// 释放后颜色回到空闲序列前面
		releaseColor(dir, ["s2", "s1"], { socketExists: socketAlive });
		releaseColor(dir, ["s2", "s1"], { socketExists: socketAlive }); // 幂等
		const g = reserveColor(dir, POOL, ["s13", "s14"], { socketExists: socketAlive });
		assert.equal(g?.slot, "warning", "释放的 warning 重新成为第一个空闲候选");
		// 锁目录不残留
		assert.equal(fs.existsSync(path.join(dir, "colors.lock")), false);
		// 空池不分配
		assert.equal(reserveColor(dir, [], ["z1", "z2"], { socketExists: socketAlive }), undefined);
	});
});

test("reserveColor 默认按 pid（没 pid 时按 socket 文件）清理残留；同 pair 复用会同步新皮肤色值", () => {
	withDir((dir) => {
		fs.writeFileSync(socketPathFor(dir, "alive-1"), "");
		fs.writeFileSync(socketPathFor(dir, "alive-2"), "");
		writeAllocations(dir, [
			{ slot: "warning", color: "#aaaaaa", pair: ["alive-1", "alive-2"] },
			{ slot: "syntaxString", color: "#bbbbbb", pair: ["dead-1", "dead-2"] },
		]);
		const got = reserveColor(dir, POOL, ["n1", "n2"]);
		assert.equal(got?.slot, "syntaxString", "dead 条目已清，syntaxString 可用；alive 仍占用 warning");

		// 带 pid 的条目：pid 活着就保留，即使两端 socket 文件都不在
		writeAllocations(dir, [
			{ slot: "warning", color: "#aaaaaa", pair: ["x1", "x2"], pid: 4242 },
			{ slot: "syntaxString", color: "#bbbbbb", pair: ["y1", "y2"], pid: 9999 },
		]);
		const gotPid = reserveColor(dir, POOL, ["m1", "m2"], {
			pidAlive: (pid) => pid === 4242,
			socketExists: () => false,
		});
		assert.equal(gotPid?.slot, "syntaxString", "死 pid 条目被清；活 pid 条目保留占 warning");
		assert.equal(gotPid?.pid, process.pid, "新条目记录当前进程 pid");

		// 同一 pair 已登记旧颜值的槽 → 复用并同步色值
		writeAllocations(dir, [{ slot: "warning", color: "#old", pair: ["k1", "k2"], pid: process.pid }]);
		const refreshed = reserveColor(dir, POOL, ["k1", "k2"], { pidAlive: () => true });
		assert.equal(refreshed?.slot, "warning");
		assert.equal(refreshed?.color, "#aaaaaa");
		assert.equal(readAllocations(dir)[0]?.color, "#aaaaaa");
	});
});
