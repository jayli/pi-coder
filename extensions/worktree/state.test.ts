/**
 * worktree/state.ts 的单测：单例语义 + 「挂在 globalThis 上，跨模块重新求值仍然读得到」。
 *
 *   node --test clients/pi/extensions/worktree/state.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";

import { clearPending, getPending, setPending } from "./state.ts";

const P = { kind: "enter" as const, path: "/r/.worktrees/x", branch: "x", repoRoot: "/r", requestedAt: 1 };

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

test("退出待办：kind 与 repoRoot 真的被带下去（出口与入口共用同一张待办单）", () => {
	clearPending();
	setPending({ kind: "exit", path: "/r", branch: "main", repoRoot: "/r", requestedAt: 2 });
	const pending = getPending();
	assert.equal(pending?.kind, "exit", "agent_settled 靠它分派 __exit");
	assert.equal(pending?.path, "/r", "exit 的目的地是主仓根");
	assert.equal(pending?.repoRoot, "/r");
	// 后来的 enter 会顶掉它 —— 单例语义对两个方向一致
	setPending(P);
	assert.equal(getPending()?.kind, "enter");
	clearPending();
});
