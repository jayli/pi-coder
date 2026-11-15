/**
 * worktree/state.ts 的单测：单例语义 + 「挂在 globalThis 上，跨模块重新求值仍然读得到」。
 *
 *   node --test clients/pi/extensions/worktree/state.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";

import { clearPending, getPending, setPending } from "./state.ts";

const P = { path: "/r/.worktrees/x", branch: "x", repoRoot: "/r", requestedAt: 1 };

test("set/get/clear 往返", () => {
	clearPending();
	assert.equal(getPending(), undefined);
	setPending(P);
	assert.deepEqual(getPending(), P);
	clearPending();
	assert.equal(getPending(), undefined);
});

test("状态挂在 globalThis 上：换一份模块实例仍读得到", async () => {
	clearPending();
	setPending(P);
	// 用查询串强制 tsx 之外的新实例语义：node 的 ESM 缓存按 URL，加 ?v= 就是不同模块
	const fresh = await import(`./state.ts?fresh=${Date.now()}`);
	assert.deepEqual(fresh.getPending(), P, "同一 globalThis，另一个模块实例也要读到");
	fresh.clearPending();
	assert.equal(getPending(), undefined, "清掉之后原实例也要看到");
});

test("覆盖写只保留最后一条（同一时刻只有一个下一站）", () => {
	clearPending();
	setPending(P);
	setPending({ ...P, path: "/r/.worktrees/y", branch: "y" });
	assert.equal(getPending()?.path, "/r/.worktrees/y");
	clearPending();
});
