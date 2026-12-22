/**
 * clear-command 的接线测试：/clear 只清空上下文、不更换 session（session id / socket / link 保持）。
 *
 *   node --test clients/pi/extensions/clear-command.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import clearCommand, { hasConversationMessages, pickClearTarget } from "./clear-command.ts";

type Handler = (args: string, ctx: unknown) => Promise<void> | void;

function createFakePi(): {
	handlers: Map<string, Handler>;
	entries: Array<{ customType: string; data?: unknown }>;
	on: (event: string, handler: Handler) => void;
	registerCommand: (name: string, options: { handler: Handler }) => void;
	appendEntry: (customType: string, data?: unknown) => void;
} {
	const handlers = new Map<string, Handler>();
	const entries: Array<{ customType: string; data?: unknown }> = [];
	return {
		handlers,
		entries,
		on(event, handler) {
			handlers.set(event, handler);
		},
		registerCommand(name, options) {
			handlers.set(`command:${name}`, options.handler);
		},
		appendEntry(customType, data) {
			entries.push({ customType, data });
		},
	};
}

type FakeCtxOptions = {
	branch?: unknown[];
	messages?: unknown[];
	sessionId?: string;
	editorText?: string;
	cancelled?: boolean;
};

function createFakeCtx(options: FakeCtxOptions = {}) {
	const sessionId = options.sessionId ?? "session-keep-1";
	const notifies: Array<{ message: string; level?: string }> = [];
	const navigations: Array<{ targetId: string; options: unknown }> = [];
	let editorText = options.editorText ?? "";
	let idleWaited = false;
	const ctx = {
		isIdle: () => true,
		waitForIdle: async () => {
			idleWaited = true;
		},
		navigateTree: async (targetId: string, navOptions: unknown) => {
			navigations.push({ targetId, options: navOptions });
			return { cancelled: options.cancelled ?? false };
		},
		ui: {
			notify(message: string, level?: string) {
				notifies.push({ message, level });
			},
			getEditorText: () => editorText,
			setEditorText(text: string) {
				editorText = text;
			},
		},
		sessionManager: {
			getSessionId: () => sessionId,
			getBranch: () => options.branch ?? [],
			buildSessionProjection: () => ({ messages: options.messages ?? [] }),
		},
	};
	return {
		ctx,
		notifies,
		navigations,
		idleWaited: () => idleWaited,
		editorText: () => editorText,
		sessionId: () => sessionId,
	};
}

test("pickClearTarget：取分支第一个条目的 id；根条目是 user 消息时标记为需要重置根", () => {
	assert.equal(pickClearTarget([]), undefined);
	assert.equal(pickClearTarget([{ type: "model_change" }]), undefined, "缺 id 不选");
	assert.deepEqual(pickClearTarget([{ id: "a", type: "model_change" }, { id: "b", type: "message" }]), {
		targetId: "a",
		resetsToRoot: false,
	});
	assert.deepEqual(pickClearTarget([{ id: "u", type: "message", message: { role: "user" } }]), {
		targetId: "u",
		resetsToRoot: true,
	});
});

test("hasConversationMessages：忽略 system 消息，其它带 role 的消息都算有对话", () => {
	assert.equal(hasConversationMessages([]), false);
	assert.equal(hasConversationMessages([{ role: "system", content: "prompt" }]), false);
	assert.equal(hasConversationMessages([{ role: "system" }, { role: "user" }]), true);
	assert.equal(hasConversationMessages([{ role: "assistant" }]), true);
});

test("/clear：navigateTree 回到第一个条目、追加标记条目、提示已清空；session id 不变", async () => {
	const pi = createFakePi();
	clearCommand(pi as never);
	const handler = pi.handlers.get("command:clear");
	assert.ok(handler, "应注册 /clear 命令");

	const branch = [
		{ id: "root", type: "model_change" },
		{ id: "m1", type: "message", message: { role: "user", content: "hi" } },
		{ id: "m2", type: "message", message: { role: "assistant", content: [] } },
	];
	const messages = [{ role: "system", content: "sys" }, { role: "user", content: "hi" }];
	const fake = createFakeCtx({ branch, messages, sessionId: "same-session" });

	await handler!("", fake.ctx as never);

	assert.equal(fake.idleWaited(), true, "先等 agent 空闲");
	assert.equal(fake.navigations.length, 1);
	assert.equal(fake.navigations[0]!.targetId, "root", "回到分支第一个条目");
	assert.deepEqual(fake.navigations[0]!.options, { summarize: false });
	assert.equal(fake.sessionId(), "same-session", "session id 不变（不调用 newSession）");
	assert.equal(pi.entries.length, 1, "追加一条清空标记让 leaf 落盘");
	assert.equal(pi.entries[0]!.customType, "clear-context");
	assert.ok(fake.notifies.some((n) => n.message.includes("Context cleared") && n.level === "info"));
});

test("/clear：上下文已空时不导航、不追加条目，只提示", async () => {
	const pi = createFakePi();
	clearCommand(pi as never);
	const handler = pi.handlers.get("command:clear")!;
	const fake = createFakeCtx({
		branch: [{ id: "root", type: "model_change" }],
		messages: [{ role: "system", content: "sys" }],
	});
	await handler("", fake.ctx as never);
	assert.equal(fake.navigations.length, 0);
	assert.equal(pi.entries.length, 0);
	assert.ok(fake.notifies.some((n) => n.message.includes("already empty")));
});

test("/clear：根条目是 user 消息时，导航器回填的旧提示会被清掉（原本有草稿则保留）", async () => {
	const pi = createFakePi();
	clearCommand(pi as never);
	const handler = pi.handlers.get("command:clear")!;
	const branch = [{ id: "u1", type: "message", message: { role: "user", content: "old prompt" } }];
	const messages = [{ role: "user", content: "old prompt" }];

	const emptyEditor = createFakeCtx({ branch, messages, editorText: "" });
	// 模拟 navigateTree 把旧提示放回编辑器
	(emptyEditor.ctx as { navigateTree: (id: string, o: unknown) => Promise<{ cancelled: boolean }> }).navigateTree = async (id) => {
		emptyEditor.navigations.push({ targetId: id, options: undefined });
		emptyEditor.ctx.ui.setEditorText("old prompt");
		return { cancelled: false };
	};
	await handler("", emptyEditor.ctx as never);
	assert.equal(emptyEditor.editorText(), "", "原本空编辑器 → 回填的旧提示被清掉");

	const draft = createFakeCtx({ branch, messages, editorText: "my draft" });
	(draft.ctx as { navigateTree: (id: string, o: unknown) => Promise<{ cancelled: boolean }> }).navigateTree = async (id) => {
		draft.navigations.push({ targetId: id, options: undefined });
		draft.ctx.ui.setEditorText("old prompt");
		return { cancelled: false };
	};
	await handler("", draft.ctx as never);
	assert.equal(draft.editorText(), "old prompt", "原本有草稿时不动编辑器（导航器覆盖属 pi 行为，不追加清理）");
});

test("/clear：导航被扩展取消时提示且不追加标记", async () => {
	const pi = createFakePi();
	clearCommand(pi as never);
	const handler = pi.handlers.get("command:clear")!;
	const fake = createFakeCtx({
		branch: [{ id: "root", type: "model_change" }],
		messages: [{ role: "user", content: "hi" }],
		cancelled: true,
	});
	await handler("", fake.ctx as never);
	assert.equal(pi.entries.length, 0);
	assert.ok(fake.notifies.some((n) => n.message.includes("cancelled") && n.level === "warning"));
});
