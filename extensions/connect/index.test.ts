/**
 * connect 接线层测试：用假 pi / 假 ctx 驱动两个扩展实例（真实 Unix socket 在 tmp 目录里），
 * 验证连接、输入转发、对端注入与 settled 回传、对端退出断开、错误提示、斜杠命令放行。
 *
 * 纯协议逻辑在 protocol.test.ts；这里只测 index.ts 的接线。
 *
 *   node --test clients/pi/extensions/connect/index.test.ts
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import connectExtension from "./index.ts";

const EXTENSION_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.ts");

type Handler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

type SentMessage = {
	message: { customType: string; content: string; display: boolean; details?: unknown };
	options?: { triggerTurn?: boolean; deliverAs?: string };
};

interface FakeExtension {
	handlers: Map<string, Handler[]>;
	commands: Map<string, (args: string, ctx: unknown) => Promise<void> | void>;
	sent: SentMessage[];
	sendMessage: (message: SentMessage["message"], options?: SentMessage["options"]) => void;
}

function createFakePi(): FakeExtension {
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, (args: string, ctx: unknown) => Promise<void> | void>();
	const sent: SentMessage[] = [];
	return {
		handlers,
		commands,
		sent,
		sendMessage(message, options) {
			sent.push({ message, options });
		},
		on(event: string, handler: Handler) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		registerCommand(name: string, options: { handler: (args: string, ctx: unknown) => Promise<void> | void }) {
			commands.set(name, options.handler);
		},
	} as unknown as FakeExtension;
}

type FakeTheme = {
	fg: (slot: string, text: string) => string;
	colors: Record<string, unknown>;
};

type FakeEditor = {
	borderColor?: (text: string) => string;
};

interface FakeCtx {
	ctx: Record<string, unknown>;
	notifies: Array<{ message: string; level?: string }>;
	statuses: Map<string, string | undefined>;
	/** 每次 `setStatus` 的记录（校验清空 / 恢复）。 */
	statusLog: Array<{ key: string; text: string | undefined }>;
	/** 当前活着的假编辑器（连接后 borderColor 会被 connect 接管）。 */
	editor: FakeEditor | undefined;
	/** `tui.requestRender` 被调次数。 */
	getRenders: () => number;
	setSelect: (result: string | undefined, onCall?: (title: string, options: string[]) => void) => void;
}

/** 造一份假皮肤：`fg` 输出 `<slot:text>`，`colors` 是角色表（值用字符串即可被 colorKey 识别）。 */
function makeFakeTheme(colors: Record<string, unknown>): FakeTheme {
	return {
		fg: (slot: string, text: string) => `<${slot}:${text}>`,
		colors,
	};
}

/** 默认假编辑器工厂：边框原始色 `orig(text)`。 */
function makeEditorFactory(): (tui: unknown, theme: unknown, kb: unknown) => FakeEditor {
	return () => ({ borderColor: (text: string) => `orig(${text})` });
}

function createFakeCtx(
	sessionId: string,
	options: {
		idle?: boolean;
		branch?: unknown[];
		theme?: FakeTheme;
		editorFactory?: (tui: unknown, theme: unknown, kb: unknown) => FakeEditor;
		cwd?: string;
	} = {},
): FakeCtx {
	const notifies: Array<{ message: string; level?: string }> = [];
	const statuses = new Map<string, string | undefined>();
	const statusLog: Array<{ key: string; text: string | undefined }> = [];
	let editorFactory: ((tui: unknown, theme: unknown, kb: unknown) => FakeEditor) | undefined = options.editorFactory ?? makeEditorFactory();
	let editor: FakeEditor | undefined;
	let renders = 0;
	let selectResult: string | undefined;
	let selectHandler: ((title: string, options: string[]) => void) | undefined;
	const uiState = {
		get theme() {
			if (options.theme) return options.theme;
			// 没给 theme 的既有用例：返回 undefined（connect 不分配颜色）
			return undefined;
		},
		async select(title: string, options: string[]) {
			selectHandler?.(title, options);
			return selectResult;
		},
		notify(message: string, level?: string) {
			notifies.push({ message, level });
		},
		setStatus(key: string, text: string | undefined) {
			statuses.set(key, text);
			statusLog.push({ key, text });
		},
		getEditorComponent() {
			return editorFactory;
		},
		setEditorComponent(factory: ((tui: unknown, theme: unknown, kb: unknown) => FakeEditor) | undefined) {
			editorFactory = factory;
			if (!factory) {
				editor = undefined;
				return;
			}
			// 模拟 pi 的 setCustomEditorComponent：立刻用工厂造一个编辑器实例
			const tui = { requestRender: () => void renders++ };
			editor = factory(tui, { borderColor: (text: string) => `default(${text})` }, { matches: () => false });
		},
	};
	const ctx = {
		mode: "tui",
		hasUI: true,
		cwd: options.cwd ?? "/tmp/connect-test",
		isIdle: () => options.idle ?? true,
		ui: uiState,
		sessionManager: {
			getSessionId: () => sessionId,
			getCwd: () => options.cwd ?? "/tmp/connect-test",
			getSessionDir: () => undefined,
			getSessionName: () => undefined,
			getBranch: () => options.branch ?? [],
		},
	};
	return {
		ctx,
		notifies,
		statuses,
		statusLog,
		get editor() {
			return editor;
		},
		getRenders: () => renders,
		setSelect(result, onCall) {
			selectResult = result;
			selectHandler = onCall;
		},
	};
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 轮询直到条件成立（最多 timeoutMs）；只在测试里等异步网络事件，不用于轮询外部进程。 */
async function waitFor<T>(check: () => T | undefined | false, timeoutMs = 2000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = check();
		if (value) return value;
		if (Date.now() > deadline) throw new Error("waitFor timed out");
		await sleep(10);
	}
}

function makeWorkspace(): { dir: string; cleanup: () => void } {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-connect-"));
	return {
		dir,
		cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
	};
}

async function emit(extension: FakeExtension, event: string, payload: unknown, ctx: unknown): Promise<unknown[]> {
	const list = extension.handlers.get(event) ?? [];
	const results: unknown[] = [];
	for (const handler of list) results.push(await handler(payload, ctx));
	return results;
}

interface Instance {
	extension: FakeExtension;
	ctx: FakeCtx;
	sessionId: string;
	messages: () => SentMessage[];
	start: () => Promise<void>;
	shutdown: () => Promise<void>;
}

/**
 * 裸 socket 客户端：完全不走 /link 与 /send，直接连对端 socket 手写帧
 *（复刻 2026-12-23 事故里 agent 自己写的 /tmp/send-review.mjs）。
 */
interface RawClient {
	frames: Array<Record<string, unknown>>;
	send: (message: Record<string, unknown>) => void;
	close: () => void;
}

async function rawClient(socketFile: string): Promise<RawClient> {
	const frames: Array<Record<string, unknown>> = [];
	const socket = net.createConnection({ path: socketFile });
	let buffer = "";
	socket.on("data", (chunk) => {
		buffer += chunk.toString("utf8");
		let index = buffer.indexOf("\n");
		while (index >= 0) {
			const line = buffer.slice(0, index);
			buffer = buffer.slice(index + 1);
			if (line.trim()) {
				try {
					frames.push(JSON.parse(line) as Record<string, unknown>);
				} catch {
					// 非 JSON 行忽略
				}
			}
			index = buffer.indexOf("\n");
		}
	});
	socket.on("error", () => {
		// 对端断开：不当错误
	});
	await new Promise<void>((resolve, reject) => {
		socket.once("connect", () => resolve());
		socket.once("error", reject);
	});
	return {
		frames,
		send: (message) => {
			socket.write(`${JSON.stringify(message)}\n`);
		},
		close: () => {
			socket.destroy();
		},
	};
}

function makeInstance(
	sessionId: string,
	options: {
		idle?: boolean;
		branch?: unknown[];
		theme?: FakeTheme;
		editorFactory?: (tui: unknown, theme: unknown, kb: unknown) => FakeEditor;
		cwd?: string;
	} = {},
): Instance {
	const extension = createFakePi();
	connectExtension(extension as never);
	const ctx = createFakeCtx(sessionId, options);
	return {
		extension,
		ctx,
		sessionId,
		messages: () => extension.sent,
		start: async () => {
			await emit(extension, "session_start", { type: "session_start", reason: "startup" }, ctx.ctx);
		},
		shutdown: async () => {
			await emit(extension, "session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx.ctx);
		},
	};
}

async function setupPair(): Promise<{
	workspace: ReturnType<typeof makeWorkspace>;
	caller: Instance;
	peer: Instance;
	socketDir: string;
	cleanup: () => Promise<void>;
}> {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	const caller = makeInstance("caller-1");
	const peer = makeInstance("peer-2");
	await caller.start();
	await peer.start();
	// 等对端的 socket 文件出现（listen 回调是异步的）
	const peerSocket = path.join(workspace.dir, "peer-2.sock");
	await waitFor(() => fs.existsSync(peerSocket));
	return {
		workspace,
		caller,
		peer,
		socketDir: workspace.dir,
		cleanup: async () => {
			await caller.shutdown();
			await peer.shutdown();
			delete process.env.PI_CONNECT_DIR;
			workspace.cleanup();
		},
	};
}

test("session_start 监听自己的 socket 文件；同一会话重入不会留下两个 server", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	try {
		const instance = makeInstance("solo-1");
		await instance.start();
		const socketPath = path.join(workspace.dir, "solo-1.sock");
		await waitFor(() => fs.existsSync(socketPath));
		assert.equal(fs.lstatSync(socketPath).isSocket(), true);
		await instance.start(); // 再跑一次 session_start（/reload 语义）
		assert.equal(fs.existsSync(socketPath), true);
		await instance.shutdown();
		assert.equal(fs.existsSync(socketPath), false, "shutdown 应清掉自己的 socket 文件");
	} finally {
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

test("/link 不合法 / 连接自己 / 目标不在线：都给出明确提示，不进已连接态", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	try {
		const instance = makeInstance("solo-2");
		await instance.start();
		const connect = instance.extension.commands.get("link")!;
		await connect("bad id", instance.ctx.ctx);
		assert.ok(instance.ctx.notifies.some((n) => n.message.includes("不合法") && n.level === "error"));
		await connect("solo-2", instance.ctx.ctx);
		assert.ok(instance.ctx.notifies.some((n) => n.message.includes("不能连接到自己")));
		await connect("nobody-9", instance.ctx.ctx);
		await waitFor(() => instance.ctx.notifies.some((n) => n.message.includes("不在线") && n.level === "error"));
		assert.equal(instance.ctx.statuses.get("connect"), undefined);
		await instance.shutdown();
	} finally {
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

test("已连接后：/send 把消息发给对端并触发对端 sendMessage；对端 settled 回传最终 assistant 文本；本端再注入并触发继续", async () => {
	const { caller, peer, cleanup } = await setupPair();
	try {
		await caller.extension.commands.get("link")!("peer-2", caller.ctx.ctx);
		await waitFor(() => caller.ctx.statuses.get("connect") === "→ peer-2");
		assert.ok(caller.ctx.notifies.some((n) => n.message.includes("已连接到 peer-2")));

		// 用 /send 显式发给对端
		await caller.extension.commands.get("send")!("帮我查一下 auth.ts", caller.ctx.ctx);
		assert.equal(caller.ctx.statuses.get("connect"), "→ peer-2 (waiting)");

		// 对端收到消息：注入 custom message，带发送者与正文，并触发一轮
		const injected = await waitFor(() => peer.messages().find((m) => m.message.customType === "connect"));
		assert.equal(injected.message.display, true);
		assert.ok(injected.message.content.includes("From session caller-1"));
		assert.ok(injected.message.content.includes("帮我查一下 auth.ts"));
		assert.equal(injected.options?.triggerTurn, true);
		assert.equal(injected.options?.deliverAs, undefined, "对端空闲时直接起一轮");

		// 对端本轮结束：branch 里最后一条带文本的 assistant 就是要回传的回复
		const branch = [
			{ type: "message", message: { role: "user", content: "帮我查一下 auth.ts" } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "已定位到 src/auth.ts:42" }], stopReason: "stop" } },
		];
		const peerCtxLive = createFakeCtx("peer-2", { branch });
		await emit(peer.extension, "agent_settled", { type: "agent_settled", aborted: false }, peerCtxLive.ctx);

		// 本端收到 reply：注入并触发本地会话继续动作；状态栏回到已连接（不再 waiting）
		const reply = await waitFor(() => caller.messages().find((m) => m.message.customType === "connect"));
		assert.ok(reply.message.content.includes("Reply from session peer-2"));
		assert.ok(reply.message.content.includes("已定位到 src/auth.ts:42"));
		assert.equal(reply.options?.triggerTurn, true);
		assert.equal(caller.ctx.statuses.get("connect"), "→ peer-2");
	} finally {
		await cleanup();
	}
});

test("对端在忙时：入站消息以 followUp 排队，不打断当前回合", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	const caller = makeInstance("caller-3");
	const busyPeer = makeInstance("peer-4", { idle: false });
	try {
		await caller.start();
		await busyPeer.start();
		await waitFor(() => fs.existsSync(path.join(workspace.dir, "peer-4.sock")));
		await caller.extension.commands.get("link")!("peer-4", caller.ctx.ctx);
		await waitFor(() => caller.ctx.statuses.get("connect") === "→ peer-4");
		await caller.extension.commands.get("send")!("排队", caller.ctx.ctx);
		const injected = await waitFor(() => busyPeer.messages().find((m) => m.message.customType === "connect"));
		assert.equal(injected.options?.triggerTurn, true);
		assert.equal(injected.options?.deliverAs, "followUp", "忙态应排队到本轮之后");
	} finally {
		await caller.shutdown();
		await busyPeer.shutdown();
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

test("已连接时普通文本仍留给本会话；斜杠命令、extension 来源、空串与未知 @目标都放行", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	try {
		const instance = makeInstance("solo-3");
		await instance.start();
		const pass = await emit(instance.extension, "input", { type: "input", text: "普通文本", source: "interactive" }, instance.ctx.ctx);
		assert.deepEqual(pass, [{ action: "continue" }]);
		const peer = makeInstance("peer-x");
		await peer.start();
		await waitFor(() => fs.existsSync(path.join(workspace.dir, "peer-x.sock")));
		await instance.extension.commands.get("link")!("peer-x", instance.ctx.ctx);
		await waitFor(() => instance.ctx.statuses.get("connect") === "→ peer-x");
		// 连上之后，普通文本照样留在本会话（方案 B）
		const plain = await emit(instance.extension, "input", { type: "input", text: "普通文本", source: "interactive" }, instance.ctx.ctx);
		assert.deepEqual(plain, [{ action: "continue" }]);
		assert.equal(peer.messages().some((m) => m.message.customType === "connect"), false, "普通文本不应发到对端");
		const slash = await emit(instance.extension, "input", { type: "input", text: "/model", source: "interactive" }, instance.ctx.ctx);
		assert.deepEqual(slash, [{ action: "continue" }]);
		const ext = await emit(instance.extension, "input", { type: "input", text: "@peer-x hi", source: "extension" }, instance.ctx.ctx);
		assert.deepEqual(ext, [{ action: "continue" }]);
		const blank = await emit(instance.extension, "input", { type: "input", text: "   ", source: "interactive" }, instance.ctx.ctx);
		assert.deepEqual(blank, [{ action: "continue" }]);
		const unknownAt = await emit(instance.extension, "input", { type: "input", text: "@nobody-9 hello", source: "interactive" }, instance.ctx.ctx);
		assert.deepEqual(unknownAt, [{ action: "continue" }]);
		await instance.shutdown();
		await peer.shutdown();
	} finally {
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

test("@sessionid 前缀：未预先连接也能按需连上并发送；收到回复回传本端", async () => {
	const { caller, peer, cleanup } = await setupPair();
	try {
		const result = await emit(
			caller.extension,
			"input",
			{ type: "input", text: "@peer-2 帮我看下 src/a.ts", source: "interactive" },
			caller.ctx.ctx,
		);
		assert.deepEqual(result, [{ action: "handled" }]);

		const injected = await waitFor(() => peer.messages().find((m) => m.message.customType === "connect"));
		assert.ok(injected.message.content.includes("From session caller-1"));
		assert.ok(injected.message.content.includes("帮我看下 src/a.ts"));

		const branch = [
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "看完了" }], stopReason: "stop" } },
		];
		await emit(peer.extension, "agent_settled", { type: "agent_settled", aborted: false }, createFakeCtx("peer-2", { branch }).ctx);
		const reply = await waitFor(() => caller.messages().find((m) => m.message.customType === "connect"));
		assert.ok(reply.message.content.includes("Reply from session peer-2"));
		assert.ok(reply.message.content.includes("看完了"));
	} finally {
		await cleanup();
	}
});

test("/send 未连接或空参数：给提示且不发送", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	try {
		const instance = makeInstance("solo-4");
		await instance.start();
		const send = instance.extension.commands.get("send")!;
		await send("", instance.ctx.ctx);
		assert.ok(instance.ctx.notifies.some((n) => n.message.includes("用法：/send")));
		await send("hello", instance.ctx.ctx);
		assert.ok(instance.ctx.notifies.some((n) => n.message.includes("当前未连接")));
		await instance.shutdown();
	} finally {
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

test("对端退出（shutdown）→ 本端立即断开、清状态栏，未回的请求以错误回复收尾", async () => {
	const { caller, peer, cleanup } = await setupPair();
	try {
		await caller.extension.commands.get("link")!("peer-2", caller.ctx.ctx);
		await waitFor(() => caller.ctx.statuses.get("connect") === "→ peer-2");
		await caller.extension.commands.get("send")!("等你的回复", caller.ctx.ctx);
		await waitFor(() => caller.ctx.statuses.get("connect") === "→ peer-2 (waiting)");

		await peer.shutdown(); // 对端退出 → socket 关闭

		await waitFor(() => caller.ctx.notifies.some((n) => n.message.includes("连接已断开")));
		assert.equal(caller.ctx.statuses.get("connect"), undefined);
		const errorMessage = await waitFor(() => caller.messages().find((m) => m.message.customType === "connect"));
		assert.ok(errorMessage.message.content.includes("failed"));
		assert.ok(errorMessage.message.content.includes("对端已退出"));
	} finally {
		await cleanup();
	}
});

test("/unlink 主动断开并通知；无参 /link 列出当前目录运行中的会话并可选中建联", async () => {
	const { caller, workspace, cleanup } = await setupPair();
	try {
		await waitFor(() => fs.existsSync(path.join(workspace.dir, "peer-2.meta.json")));
		await caller.extension.commands.get("link")!("peer-2", caller.ctx.ctx);
		await waitFor(() => caller.ctx.statuses.get("connect") === "→ peer-2");

		// 无参 /link：列出当前目录正在运行的会话（排除自己），选中 peer-2 后建联
		await caller.extension.commands.get("unlink")!("", caller.ctx.ctx);
		assert.equal(caller.ctx.statuses.get("connect"), undefined);
		assert.ok(caller.ctx.notifies.some((n) => n.message.includes("已断开与 peer-2")));
		let seenOptions: string[] | undefined;
		caller.ctx.setSelect("peer-2", (_title, options) => {
			seenOptions = options;
		});
		await caller.extension.commands.get("link")!("", caller.ctx.ctx);
		assert.deepEqual(seenOptions, ["peer-2"], "列表只含当前目录运行中的其他会话");
		await waitFor(() => caller.ctx.statuses.get("connect") === "→ peer-2");

		await caller.extension.commands.get("unlink")!("", caller.ctx.ctx);
		assert.equal(caller.ctx.statuses.get("connect"), undefined);
		// 断开后输入框文本恢复放行
		const pass = await emit(caller.extension, "input", { type: "input", text: "本地继续", source: "interactive" }, caller.ctx.ctx);
		assert.deepEqual(pass, [{ action: "continue" }]);
	} finally {
		await cleanup();
	}
});

test("无参 /link 的选单只含真能连上的会话：被杀掉的会话残留 socket 不进列表", async () => {
	const { caller, peer, workspace, cleanup } = await setupPair();
	try {
		await waitFor(() => fs.existsSync(path.join(workspace.dir, "peer-2.meta.json")));
		// 模拟对端进程被 SIGKILL / 终端被关：session_shutdown 没跑，socket inode 与元数据都留着
		const peerSocket = path.join(workspace.dir, "peer-2.sock");
		const orphanDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-connect-orphan-e2e-"));
		const orphanSocket = path.join(orphanDir, "orphan-peer.sock");
		const child = spawn(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				`import net from "node:net";const s=net.createServer();s.listen(${JSON.stringify(orphanSocket)},()=>console.log("up"));setInterval(()=>{},1000);`,
			],
			{ stdio: ["ignore", "pipe", "ignore"] },
		);
		await new Promise<void>((resolve, reject) => {
			child.stdout.once("data", () => resolve());
			child.once("exit", () => reject(new Error("orphan child exited early")));
		});
		child.kill("SIGKILL");
		await new Promise<void>((resolve) => child.once("exit", () => resolve()));
		// 把这份真残留搬进 socket 目录（保持 inode 类型：用 link 而不是复制内容）
		const planted = path.join(workspace.dir, "orphan-peer.sock");
		fs.linkSync(orphanSocket, planted);
		fs.writeFileSync(
			path.join(workspace.dir, "orphan-peer.meta.json"),
			JSON.stringify({ sessionId: "orphan-peer", cwd: "/tmp/connect-test", pid: process.pid, startedAt: 1 }),
			"utf8",
		);
		fs.rmSync(orphanDir, { recursive: true, force: true });
		assert.equal(fs.lstatSync(planted).isSocket(), true);

		let seenOptions: string[] | undefined;
		caller.ctx.setSelect(undefined, (_title, options) => {
			seenOptions = options;
		});
		await caller.extension.commands.get("link")!("", caller.ctx.ctx);
		assert.deepEqual(seenOptions, ["peer-2"], "残留 socket 不得进选单，活着的对端要在");
		assert.equal(fs.existsSync(planted), false, "确证死亡的残留应被回收");
		assert.equal(fs.existsSync(peerSocket), true, "活对端的 socket 不能被删");
	} finally {
		await cleanup();
	}
});

test("无参 /link 的探活不打扰对端：不注入消息、不改对端状态栏、不弹断开通知", async () => {
	const { caller, peer, workspace, cleanup } = await setupPair();
	try {
		await waitFor(() => fs.existsSync(path.join(workspace.dir, "peer-2.meta.json")));
		const beforeMessages = peer.messages().length;
		const beforeNotifies = peer.ctx.notifies.length;
		caller.ctx.setSelect(undefined);
		await caller.extension.commands.get("link")!("", caller.ctx.ctx);
		await sleep(50);
		assert.equal(peer.messages().length, beforeMessages, "探活不得给对端注入任何消息");
		assert.equal(peer.ctx.statuses.get("connect"), undefined, "探活不得把对端置为已连接");
		assert.equal(
			peer.ctx.notifies.slice(beforeNotifies).some((n) => n.message.includes("已断开")),
			false,
			"探活的瞬时连接不得让对端弹断开通知",
		);
	} finally {
		await cleanup();
	}
});

test("对端 aborted / error 时回传 error，不把半截文本当回复", async () => {
	const { caller, peer, cleanup } = await setupPair();
	try {
		await caller.extension.commands.get("link")!("peer-2", caller.ctx.ctx);
		await waitFor(() => caller.ctx.statuses.get("connect") === "→ peer-2");
		await caller.extension.commands.get("send")!("干活", caller.ctx.ctx);
		await waitFor(() => peer.messages().find((m) => m.message.customType === "connect"));

		const branch = [
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "半截" }], stopReason: "aborted" } },
		];
		await emit(peer.extension, "agent_settled", { type: "agent_settled", aborted: true }, createFakeCtx("peer-2", { branch }).ctx);

		const reply = await waitFor(() => caller.messages().find((m) => m.message.customType === "connect"));
		assert.ok(reply.message.content.includes("failed"));
		assert.ok(reply.message.content.includes("peer aborted the turn"));
		assert.equal(reply.message.content.includes("半截"), false);
	} finally {
		await cleanup();
	}
});

test("未建链的裸 socket 客户端（复刻事故脚本：hello 报真 id + from 一致）：接收方零注入、回 reject、有警告", async () => {
	const { peer, workspace, cleanup } = await setupPair();
	const raw = await rawClient(path.join(workspace.dir, "peer-2.sock"));
	try {
		// 事故脚本发的就是这两帧：hello 报自己的真 session id，message 的 from 与它一致。
		// 发送方（caller）从未 /link peer，所以反连核实时它必须答「没有」。
		raw.send({ type: "hello", sessionId: "caller-1" });
		raw.send({ type: "message", id: "rogue-1", from: "caller-1", text: "未经链接的注入" });
		const rejected = await waitFor(() => raw.frames.find((frame) => frame.type === "reject"));
		assert.equal(rejected.id, "rogue-1");
		assert.equal(typeof rejected.reason, "string");
		assert.equal(peer.messages().length, 0, "未建链的消息绝不能注入接收方");
		assert.ok(peer.ctx.notifies.some((item) => item.level === "warning"), "拒收要给接收方一条警告");
	} finally {
		raw.close();
		await cleanup();
	}
});

test("裸客户端不发 hello 直接发 message：同样拒收（未握手）", async () => {
	const { peer, workspace, cleanup } = await setupPair();
	const raw = await rawClient(path.join(workspace.dir, "peer-2.sock"));
	try {
		raw.send({ type: "message", id: "rogue-2", from: "caller-1", text: "无 hello" });
		const rejected = await waitFor(() => raw.frames.find((frame) => frame.type === "reject"));
		assert.equal(rejected.id, "rogue-2");
		assert.equal(peer.messages().length, 0);
	} finally {
		raw.close();
		await cleanup();
	}
});

test("hello 报 A 但 message 的 from 写成 B：拒收，reason 点名身份不符", async () => {
	const { caller, peer, workspace, cleanup } = await setupPair();
	try {
		// caller 真的 /link 了 peer（这条连接合法），但另开一条裸连接冒充第三方
		await caller.extension.commands.get("link")("peer-2", caller.ctx.ctx);
		await waitFor(() => caller.ctx.statuses.get("connect") === "→ peer-2");
		const raw = await rawClient(path.join(workspace.dir, "peer-2.sock"));
		try {
			raw.send({ type: "hello", sessionId: "caller-1" });
			raw.send({ type: "message", id: "rogue-3", from: "forged-id", text: "伪造发送者" });
			const rejected = await waitFor(() => raw.frames.find((frame) => frame.type === "reject" && frame.id === "rogue-3"));
			assert.ok(String(rejected.reason).includes("mismatch"), `reason 应点名身份不符，实际：${rejected.reason}`);
			assert.equal(peer.messages().length, 0);
		} finally {
			raw.close();
		}
	} finally {
		await cleanup();
	}
});

test("裸客户端只发 hello 不能占位：不登记连接、不弹通知，真对端随后 /link 仍能正常互发", async () => {
	const { peer, workspace, cleanup } = await setupPair();
	const raw = await rawClient(path.join(workspace.dir, "peer-2.sock"));
	try {
		raw.send({ type: "hello", sessionId: "caller-1" });
		await sleep(150);
		assert.equal(peer.ctx.statuses.get("connect"), undefined, "未核实的 hello 不得把接收方置为已连接");
		assert.equal(peer.ctx.notifies.length, 0, "未核实的 hello 不得弹建链通知");
		assert.equal(peer.messages().length, 0);
	} finally {
		raw.close();
		await cleanup();
	}
});

test("对端主动 /link 我之后：我这边算已连接，能用 /send 主动发回去", async () => {
	const { caller, peer, cleanup } = await setupPair();
	try {
		await caller.extension.commands.get("link")("peer-2", caller.ctx.ctx);
		// 入站握手完成后，接收方状态栏应显示已连接，并有一条入站建链通知
		await waitFor(() => peer.ctx.statuses.get("connect") === "→ caller-1");
		assert.ok(peer.ctx.notifies.some((item) => item.message.includes("caller-1") && item.message.includes("已连接到本会话")));
		await peer.extension.commands.get("send")("我主动发回给你", peer.ctx.ctx);
		const received = await waitFor(() =>
			caller.messages().find((item) => item.message.customType === "connect" && item.message.content.includes("我主动发回给你")),
		);
		assert.ok(received.message.content.includes("From session peer-2"));
	} finally {
		await cleanup();
	}
});

test("@其他 id 顶掉旧 link：旧对端收到断开通知，且不再收到后续消息", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	const a = makeInstance("swap-a");
	const b = makeInstance("swap-b");
	const c = makeInstance("swap-c");
	try {
		for (const inst of [a, b, c]) await inst.start();
		for (const id of ["swap-b", "swap-c"]) {
			await waitFor(() => fs.existsSync(path.join(workspace.dir, `${id}.sock`)));
		}
		await a.extension.commands.get("link")("swap-b", a.ctx.ctx);
		await waitFor(() => a.ctx.statuses.get("connect") === "→ swap-b");
		// 旧对端的入站登记走异步反连核实，等它真的知道自己被 link 了再切换
		await waitFor(() => b.ctx.statuses.get("connect") === "→ swap-a");
		await emit(a.extension, "input", { type: "input", text: "@swap-c 发给 c", source: "interactive" }, a.ctx.ctx);
		await waitFor(() => a.ctx.statuses.get("connect") === "→ swap-c (waiting)");
		assert.ok(
			a.ctx.notifies.some((item) => item.message.includes("swap-b") && item.message.includes("已断开")),
			"顶掉旧 link 必须给断开通知",
		);
		// 旧对端的断开通知走异步 socket close 事件，等它到达
		await waitFor(() => b.ctx.notifies.some((item) => item.message.includes("已断开")));
		await waitFor(() => c.messages().some((item) => item.message.content.includes("发给 c")));
		assert.equal(b.messages().length, 0, "旧对端不该收到任何消息");
	} finally {
		for (const inst of [a, b, c]) await inst.shutdown();
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

test("两个会话可分别互相连接；同一时间只有一条 activeConnection（重连会关掉旧连接）", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	const a = makeInstance("node-a");
	const b = makeInstance("node-b");
	const c = makeInstance("node-c");
	try {
		await a.start();
		await b.start();
		await c.start();
		for (const id of ["node-a", "node-b", "node-c"]) {
			await waitFor(() => fs.existsSync(path.join(workspace.dir, `${id}.sock`)));
		}
		await a.extension.commands.get("link")!("node-b", a.ctx.ctx);
		await waitFor(() => a.ctx.statuses.get("connect") === "→ node-b");
		await a.extension.commands.get("link")!("node-c", a.ctx.ctx);
		await waitFor(() => a.ctx.statuses.get("connect") === "→ node-c");
		await a.extension.commands.get("send")!("发给 c", a.ctx.ctx);
		const toC = await waitFor(() => c.messages().find((m) => m.message.customType === "connect"));
		assert.ok(toC.message.content.includes("发给 c"));
		assert.equal(b.messages().some((m) => m.message.customType === "connect" && m.message.content.includes("发给 c")), false);
	} finally {
		await a.shutdown();
		await b.shutdown();
		await c.shutdown();
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

/** 测试用皮肤：四个固定优先级候选槽（warning → syntaxString → thinkingHigh → accent）+ dim/muted。 */
const TEST_THEME_COLORS: Record<string, unknown> = {
	dim: "#000001",
	muted: "#000002",
	warning: "#aaaaaa",
	syntaxString: "#bbbbbb",
	thinkingHigh: "#cccccc",
	accent: "#dddddd",
};

/** 读取编辑器当前的边框着色函数。 */
function borderOf(instance: Instance): (text: string) => string {
	const editor = instance.ctx.editor;
	assert.ok(editor, "假编辑器应当已创建");
	const color = editor.borderColor;
	assert.equal(typeof color, "function", "borderColor 应为函数");
	return color as (text: string) => string;
}

test("连接后两端输入框边框用同一个主题主色；断开后恢复 pi 原始边框色", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	const theme = makeFakeTheme(TEST_THEME_COLORS);
	const caller = makeInstance("color-caller", { theme });
	const peer = makeInstance("color-peer", { theme });
	try {
		await caller.start();
		await peer.start();
		await waitFor(() => fs.existsSync(path.join(workspace.dir, "color-peer.sock")));
		// 连接前：各自的原始边框色
		assert.equal(borderOf(caller)("─"), "orig(─)");
		assert.equal(borderOf(peer)("─"), "orig(─)");

		await caller.extension.commands.get("link")!("color-peer", caller.ctx.ctx);
		await waitFor(() => caller.ctx.statuses.get("connect") === "→ color-peer");
		// 两端用同一个槽位、同一种着色
		const callerBorder = await waitFor(() => {
			const painted = borderOf(caller)("─");
			return painted.startsWith("<") ? painted : undefined;
		});
		const peerBorder = await waitFor(() => {
			const painted = borderOf(peer)("─");
			return painted.startsWith("<") ? painted : undefined;
		});
		assert.equal(callerBorder, peerBorder, "配对两端边框色必须一致");
		assert.equal(callerBorder, "<warning:─>", "首对建联用 warning");
		// 断开后两端恢复原始边框色
		await caller.extension.commands.get("unlink")!("", caller.ctx.ctx);
		await waitFor(() => borderOf(caller)("─") === "orig(─)");
		await waitFor(() => borderOf(peer)("─") === "orig(─)");
	} finally {
		await caller.shutdown();
		await peer.shutdown();
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

test("pi 重新赋 borderColor（thinking 档位 / bash 模式）时仍保持连接色；断开恢复为 pi 最新赋的值", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	const theme = makeFakeTheme(TEST_THEME_COLORS);
	const caller = makeInstance("think-caller", { theme });
	const peer = makeInstance("think-peer", { theme });
	try {
		await caller.start();
		await peer.start();
		await waitFor(() => fs.existsSync(path.join(workspace.dir, "think-peer.sock")));
		await caller.extension.commands.get("link")!("think-peer", caller.ctx.ctx);
		await waitFor(() => caller.ctx.statuses.get("connect") === "→ think-peer");
		await waitFor(() => borderOf(caller)("─").startsWith("<"));

		// 模拟 pi 在连接期间重新赋值（如切 thinking 档）：getter 仍返回连接色
		const editor = caller.ctx.editor as unknown as { borderColor: unknown };
		editor.borderColor = (text: string) => `pi-later(${text})`;
		assert.equal(borderOf(caller)("─"), "<warning:─>");

		// 断开：恢复为 pi 最新赋的值，而不是安装时的 orig
		await caller.extension.commands.get("unlink")!("", caller.ctx.ctx);
		await waitFor(() => borderOf(caller)("─") === "pi-later(─)");
	} finally {
		await caller.shutdown();
		await peer.shutdown();
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

test("固定优先级：依次用 warning / syntaxString / thinkingHigh / accent；占满后复用占用最少的颜色；释放的颜色优先复用", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	const theme = makeFakeTheme(TEST_THEME_COLORS);
	const a = makeInstance("pool-a", { theme });
	const b = makeInstance("pool-b", { theme });
	const c = makeInstance("pool-c", { theme });
	const d = makeInstance("pool-d", { theme });
	const e = makeInstance("pool-e", { theme });
	const f = makeInstance("pool-f", { theme });
	const g = makeInstance("pool-g", { theme });
	const h = makeInstance("pool-h", { theme });
	try {
		for (const inst of [a, b, c, d, e, f, g, h]) await inst.start();
		for (const inst of [a, b, c, d, e, f, g, h]) {
			await waitFor(() => fs.existsSync(path.join(workspace.dir, `${inst.sessionId}.sock`)));
		}
		await a.extension.commands.get("link")!("pool-b", a.ctx.ctx);
		await c.extension.commands.get("link")!("pool-d", c.ctx.ctx);
		await waitFor(() => borderOf(a)("─").startsWith("<"));
		await waitFor(() => borderOf(c)("─").startsWith("<"));
		assert.equal(borderOf(a)("─"), "<warning:─>", "第一对用 warning");
		assert.equal(borderOf(c)("─"), "<syntaxString:─>", "第二对用 syntaxString");

		// 第三对：thinkingHigh
		await e.extension.commands.get("link")!("pool-f", e.ctx.ctx);
		await waitFor(() => borderOf(e)("─").startsWith("<"));
		assert.equal(borderOf(e)("─"), "<thinkingHigh:─>");

		// 第四对：accent（最后一个空闲候选）
		await g.extension.commands.get("link")!("pool-h", g.ctx.ctx);
		await waitFor(() => g.ctx.statuses.get("connect") === "→ pool-h");
		await waitFor(() => borderOf(g)("─").startsWith("<"));
		assert.equal(borderOf(g)("─"), "<accent:─>");

		// 第五对（再来一对）时候选全被占用：复用占用最少的 warning
		const i = makeInstance("pool-i", { theme });
		const j = makeInstance("pool-j", { theme });
		try {
			await i.start();
			await j.start();
			await waitFor(() => fs.existsSync(path.join(workspace.dir, "pool-j.sock")));
			await i.extension.commands.get("link")!("pool-j", i.ctx.ctx);
			await waitFor(() => i.ctx.statuses.get("connect") === "→ pool-j");
			await waitFor(() => borderOf(i)("─").startsWith("<"));
			assert.equal(borderOf(i)("─"), "<warning:─>", "全部占用后复用 warning");
			await waitFor(() => borderOf(j)("─") === "<warning:─>");
			assert.equal(borderOf(j)("─"), "<warning:─>", "两端仍然同色");
		} finally {
			await i.shutdown();
			await j.shutdown();
		}

		// 释放第一对（warning）→ 新连接优先复用 warning
		await a.extension.commands.get("unlink")!("", a.ctx.ctx);
		await b.extension.commands.get("unlink")!("", b.ctx.ctx);
		await waitFor(() => borderOf(a)("─") === "orig(─)");
		await waitFor(() => borderOf(b)("─") === "orig(─)");
		const k = makeInstance("pool-k", { theme });
		const l = makeInstance("pool-l", { theme });
		try {
			await k.start();
			await l.start();
			await waitFor(() => fs.existsSync(path.join(workspace.dir, "pool-l.sock")));
			await k.extension.commands.get("link")!("pool-l", k.ctx.ctx);
			await waitFor(() => k.ctx.statuses.get("connect") === "→ pool-l");
			await waitFor(() => borderOf(k)("─").startsWith("<"));
			assert.equal(borderOf(k)("─"), "<warning:─>", "释放的 warning 重新成为空闲候选");
		} finally {
			await k.shutdown();
			await l.shutdown();
		}
	} finally {
		for (const inst of [a, b, c, d, e, f, g, h]) await inst.shutdown();
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

test("同一会话多条连接：边框用最近建立那条的颜色；它断开后回退到剩下的；全断恢复原色", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	const theme = makeFakeTheme(TEST_THEME_COLORS);
	const hub = makeInstance("multi-hub", { theme });
	const one = makeInstance("multi-one", { theme });
	const two = makeInstance("multi-two", { theme });
	try {
		await hub.start();
		await one.start();
		await two.start();
		for (const id of ["multi-one", "multi-two"]) {
			await waitFor(() => fs.existsSync(path.join(workspace.dir, `${id}.sock`)));
		}
		// one 连 hub
		await one.extension.commands.get("link")!("multi-hub", one.ctx.ctx);
		await waitFor(() => borderOf(hub)("─").startsWith("<"));
		const colorOne = borderOf(hub)("─");
		// two 连 hub（后建立）→ hub 切到 two 的颜色
		await two.extension.commands.get("link")!("multi-hub", two.ctx.ctx);
		await waitFor(() => borderOf(hub)("─") !== colorOne);
		const colorTwo = borderOf(hub)("─");
		assert.notEqual(colorTwo, colorOne, "两条连接颜色不同");
		assert.equal(borderOf(two)("─"), colorTwo);
		assert.equal(borderOf(one)("─"), colorOne);

		// two 断开 → hub 回退到 one 的颜色
		await two.extension.commands.get("unlink")!("", two.ctx.ctx);
		await waitFor(() => borderOf(hub)("─") === colorOne);
		// one 也断开 → hub 恢复原始色
		await one.extension.commands.get("unlink")!("", one.ctx.ctx);
		await waitFor(() => borderOf(hub)("─") === "orig(─)");
	} finally {
		await hub.shutdown();
		await one.shutdown();
		await two.shutdown();
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

test("未配置主题（ctx.ui.theme 不可用）：连接不报错也不改色", async () => {
	const workspace = makeWorkspace();
	process.env.PI_CONNECT_DIR = workspace.dir;
	const caller = makeInstance("notheme-caller");
	const peer = makeInstance("notheme-peer");
	try {
		await caller.start();
		await peer.start();
		await waitFor(() => fs.existsSync(path.join(workspace.dir, "notheme-peer.sock")));
		await caller.extension.commands.get("link")!("notheme-peer", caller.ctx.ctx);
		await waitFor(() => caller.ctx.statuses.get("connect") === "→ notheme-peer");
		assert.equal(borderOf(caller)("─"), "orig(─)");
		assert.equal(borderOf(peer)("─"), "orig(─)");
	} finally {
		await caller.shutdown();
		await peer.shutdown();
		delete process.env.PI_CONNECT_DIR;
		workspace.cleanup();
	}
});

async function findPiLibraryEntry(): Promise<string | undefined> {
	const candidates: string[] = [];
	if (process.env.PI_TEST_PI_ENTRY) candidates.push(process.env.PI_TEST_PI_ENTRY);
	for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
		if (!dir) continue;
		const shimPath = path.join(dir, "pi");
		try {
			const real = fs.realpathSync(shimPath);
			if (real !== shimPath) candidates.push(path.join(path.dirname(real), "index.js"));
		} catch {
			// 不是符号链接 / 不存在
		}
		try {
			const match = /^# cmd-shim-target=(.+)$/m.exec(fs.readFileSync(shimPath, "utf8"));
			if (match?.[1]) candidates.push(path.join(path.dirname(match[1].trim()), "index.js"));
		} catch {
			// 读不到这个 shim
		}
	}
	const packageDir = path.join(os.homedir(), ".pi/agent/npm/node_modules/@earendil-works/pi-coding-agent");
	candidates.push(path.join(packageDir, "dist/bundle/index.js"), path.join(packageDir, "dist/index.js"));
	for (const candidate of candidates) {
		if (!fs.existsSync(candidate)) continue;
		try {
			await import(pathToFileURL(candidate).href);
			return candidate;
		} catch {
			// 空壳副本：换下一个候选
		}
	}
	return undefined;
}

const piEntry = await findPiLibraryEntry();
const piSkip = piEntry === undefined ? "找不到本机 pi 的库入口（装过 pi 才有）" : false;

test("真 pi 扩展加载器能加载本扩展（注册面：commands/link/send/unlink + 事件）", { skip: piSkip, timeout: 30_000 }, async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-connect-loader-"));
	const socketDir = path.join(root, "sockets");
	process.env.PI_CONNECT_DIR = socketDir;
	try {
		const pi = (await import(pathToFileURL(piEntry as string).href)) as {
			discoverAndLoadExtensions: (
				configuredPaths: string[],
				cwd: string,
				agentDir?: string,
				eventBus?: unknown,
			) => Promise<{
				extensions: Array<{ commands: Map<string, unknown>; handlers: Map<string, unknown[]> }>;
				errors: Array<{ path: string; error: string }>;
			}>;
		};
		const loaded = await pi.discoverAndLoadExtensions([EXTENSION_PATH], root, root, {
			on: () => () => {},
			emit: () => {},
		});
		assert.deepEqual(loaded.errors, [], "pi 的扩展加载器不应该报错");
		assert.equal(loaded.extensions.length, 1);
		const ext = loaded.extensions[0]!;
		for (const command of ["link", "send", "unlink"]) {
			assert.ok(ext.commands.has(command), `应该注册了 /${command}`);
		}
		for (const event of ["session_start", "session_shutdown", "input", "agent_settled", "session_info_changed"]) {
			assert.ok(ext.handlers.get(event)?.length, `应该注册了 ${event}`);
		}

		// 真加载器下跑 session_start：没有其他扩展的编辑器工厂时靠动态 import CustomEditor 包装
		const theme = makeFakeTheme(TEST_THEME_COLORS);
		let factory: ((tui: unknown, t: unknown, kb: unknown) => { borderColor?: (text: string) => string }) | undefined;
		let created: { borderColor?: (text: string) => string } | undefined;
		let renders = 0;
		const fakeCtx = {
			mode: "tui",
			hasUI: true,
			cwd: root,
			isIdle: () => true,
			ui: {
				theme,
				notify() {},
				setStatus() {},
				getEditorComponent: () => factory,
				setEditorComponent(next: typeof factory) {
					factory = next;
					if (next) created = next({ requestRender: () => void renders++ }, { borderColor: (text: string) => `default(${text})` }, { matches: () => false });
				},
			},
			sessionManager: { getSessionId: () => "real-loader-session", getBranch: () => [] },
		};
		const startHandlers = ext.handlers.get("session_start") ?? [];
		for (const handler of startHandlers) {
			await (handler as (event: unknown, ctx: unknown) => Promise<unknown>)({ type: "session_start", reason: "startup" }, fakeCtx);
		}
		assert.equal(typeof factory, "function", "session_start 后应装上编辑器工厂");
		assert.ok(created, "工厂应造出编辑器实例");
		assert.equal(typeof created.borderColor, "function", "编辑器应被接管 borderColor accessor");
		const access = created as unknown as { borderColor: (text: string) => string };
		assert.equal(access.borderColor("─"), "default(─)", "无连接时返回默认编辑器原色");
		// 模拟 pi 重新赋值 borderColor → setter 接住
		created.borderColor = (text: string) => `pi-thinking(${text})`;
		assert.equal(access.borderColor("─"), "pi-thinking(─)");
		// 清理：触发 session_shutdown 删除监听 socket
		for (const handler of ext.handlers.get("session_shutdown") ?? []) {
			await (handler as (event: unknown, ctx: unknown) => Promise<unknown>)({ type: "session_shutdown", reason: "quit" }, fakeCtx);
		}
	} finally {
		delete process.env.PI_CONNECT_DIR;
		fs.rmSync(root, { recursive: true, force: true });
	}
});
