/**
 * background-tasks 扩展的装配验证：纯逻辑在 registry.test.ts 里；
 * 这里**不 mock pi**，用 pi 自己的扩展加载器（`discoverAndLoadExtensions`）真加载
 * `index.ts`，然后驱动它注册的工具 / 命令 / 生命周期钩子。
 *
 * 工具执行用**真 spawn**（`echo` / `sleep`），所以完成通知、增量读、kill 都是端到端的。
 *
 *   node --test clients/pi/extensions/background-tasks/index.test.ts
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const EXTENSION_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.ts");

// =============================================================================
// 找到本机 pi 的库入口（memory/index.test.ts 同源）
// =============================================================================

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
			// 空壳副本：换下一个
		}
	}
	return undefined;
}

const piEntry = await findPiLibraryEntry();
const skip = piEntry === undefined ? "找不到本机 pi 的库入口（装过 pi 才有）" : false;

// =============================================================================
// 加载与驱动
// =============================================================================

interface ToolDefinitionLike {
	name: string;
	description: string;
	promptSnippet?: string;
	promptGuidelines?: string[];
	execute: (
		toolCallId: string,
		params: unknown,
		signal: unknown,
		onUpdate: unknown,
		ctx: unknown,
	) => Promise<{ content: Array<{ type: string; text?: string }>; details?: unknown }>;
}

interface LoadedExtension {
	handlers: Map<string, Array<(event: unknown, ctx: unknown) => Promise<unknown> | unknown>>;
	tools: Map<string, { definition: ToolDefinitionLike }>;
	commands: Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>;
	messageRenderers: Map<string, unknown>;
	/** `pi.registerEntryRenderer` 注册的渲染器（按 customType）。 */
	entryRenderers?: Map<string, unknown>;
	/** `pi.registerToolRenderer` 注册的解析器（按加载顺序串联）。 */
	toolRenderers?: Array<(toolName: string, next: () => unknown) => unknown>;
}

interface SentMessage {
	message: { customType: string; content: string; display: boolean; details?: unknown };
	options?: { triggerTurn?: boolean; deliverAs?: string };
}

interface TestBusLike {
	on(channel: string, handler: (data: unknown) => void): () => void;
	emit(channel: string, data: unknown): void;
}

interface Harness {
	root: string;
	projectDir: string;
	logRoot: string;
	extension: LoadedExtension;
	bus: TestBusLike;
	notifies: Array<{ text: string; level?: string }>;
	statuses: Map<string, string | undefined>;
	/** 每一次 setStatus 调用的完整记录（dock 测试要数次数 / 看时序）。 */
	statusSets: Array<{ key: string; text: string | undefined }>;
	sent: SentMessage[];
	/** `pi.appendEntry` 的记录（通知上屏走它）。 */
	entries: Array<{ customType: string; data: any }>;
	/** `appendEntry` 当时同步调用 entry 渲染器的结果（复刻 pi 的 `addCustomEntryToChat`）。 */
	entryRenders: Array<{ customType: string; data: any; status: "component" | "undefined" | "threw"; error?: string; lines?: string[] }>;
	/** `ctx.hasUI`：无 UI 模式（`pi -p` / rpc）不该写只给屏幕看的 entry。 */
	hasUI: boolean;
	idle: boolean;
	tool(name: string, params: unknown): Promise<{ text: string; details: any }>;
	command(args: string): Promise<void>;
	shutdown(): Promise<void>;
	/** 把隔离相关的环境变量拨到指定的样子（每个用例用完自己还原）。 */
	setIsolationEnv(values: { worktree?: string; tmpdir?: string }): void;
}

const cleanup: Array<() => void> = [];
/**
 * 隔离环境（`PI_BACKGROUND_TASKS_WORKTREE` / `TMPDIR`）的待还原项。
 *
 * 单独一个列表而不是混在 `cleanup` 里：`cleanup` 要到整个文件跑完才执行，而这两个环境变量
 * **必须每个用例间就还原** —— 否则前一个用例设的 `TMPDIR` 会把后一个用例的 worktree 落到前一个
 * 用例的临时目录里（实测：路径会一层层嵌套），`WORKTREE=off` 也会漏到下一个用例、把它的隔离
 * 偷偷关掉。所以每次 `loadHarness()` 开头先把上一轮的还回去。
 */
let pendingEnvRestores: Array<() => void> = [];

function restoreIsolationEnv(): void {
	for (const restore of pendingEnvRestores.splice(0).reverse()) restore();
}

test.after(() => {
	restoreIsolationEnv();
	for (const fn of cleanup) fn();
});

async function loadHarness(): Promise<Harness> {
	// 上一个用例留下的隔离环境先还回去（见 pendingEnvRestores 的注释）
	restoreIsolationEnv();
	const pi = (await import(pathToFileURL(piEntry as string).href)) as {
		discoverAndLoadExtensions: (
			configuredPaths: string[],
			cwd: string,
			agentDir?: string,
			eventBus?: unknown,
		) => Promise<{ extensions: LoadedExtension[]; errors: Array<{ path: string; error: string }>; runtime: Record<string, unknown> }>;
		createEventBus: () => unknown;
	};

	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-bg-ext-"));
	const agentDir = path.join(root, "agent");
	const projectDir = path.join(root, "project");
	const logRoot = path.join(root, "bg-logs");
	fs.mkdirSync(agentDir, { recursive: true });
	fs.mkdirSync(projectDir, { recursive: true });

	// env 隔离：日志根指到临时目录。扩展在**每次工具调用时**才读 env（不是工厂里读一次），
	// 所以 env 必须活到 harness 用完为止 —— 在 test.after 里还原。
	// dock 的两个旋钮（PI_BACKGROUND_TASKS_DOCK / _LINGER_MS）是工厂期读的，
	// 用例在调 loadHarness 之前自己设，这里统一还原。
	const savedDir = process.env.PI_BACKGROUND_TASKS_DIR;
	const savedOff = process.env.PI_BACKGROUND_TASKS;
	const savedDock = process.env.PI_BACKGROUND_TASKS_DOCK;
	const savedLinger = process.env.PI_BACKGROUND_TASKS_DOCK_LINGER_MS;
	process.env.PI_BACKGROUND_TASKS_DIR = logRoot;
	delete process.env.PI_BACKGROUND_TASKS;
	cleanup.push(() => {
		if (savedDir === undefined) delete process.env.PI_BACKGROUND_TASKS_DIR;
		else process.env.PI_BACKGROUND_TASKS_DIR = savedDir;
		if (savedOff === undefined) delete process.env.PI_BACKGROUND_TASKS;
		else process.env.PI_BACKGROUND_TASKS = savedOff;
		if (savedDock === undefined) delete process.env.PI_BACKGROUND_TASKS_DOCK;
		else process.env.PI_BACKGROUND_TASKS_DOCK = savedDock;
		if (savedLinger === undefined) delete process.env.PI_BACKGROUND_TASKS_DOCK_LINGER_MS;
		else process.env.PI_BACKGROUND_TASKS_DOCK_LINGER_MS = savedLinger;
	});

	const bus = pi.createEventBus() as TestBusLike;
	const loaded = await pi.discoverAndLoadExtensions([EXTENSION_PATH], projectDir, agentDir, bus);
	assert.deepEqual(loaded.errors, [], "pi 的扩展加载器不应该报错");
	const extension = loaded.extensions[0];
	assert.ok(extension, "应该加载到 background-tasks 扩展");

	const harness: Harness = {
		root,
		projectDir,
		logRoot,
		extension,
		bus,
		notifies: [],
		statuses: new Map(),
		statusSets: [],
		sent: [],
		entries: [],
		entryRenders: [],
		hasUI: true,
		idle: true,
		tool: async () => ({ text: "", details: undefined }),
		command: async () => {},
		shutdown: async () => {},
		setIsolationEnv: () => {},
	};

	// loader.js 的 runtime 上 sendMessage 是抛错桩（notInitialized），
	// 但包装函数在**调用时**才读 runtime 属性，所以这里换成记录器就行。
	loaded.runtime.sendMessage = (message: SentMessage["message"], options?: SentMessage["options"]) => {
		harness.sent.push({ message, options });
	};
	// 同理：`appendEntry` 在加载期是抛错桩，通知上屏靠它，接上录制器。
	// 还要复刻 pi interactive-mode 的 `entry_appended`：`appendEntry` **当场同步**构造
	// `CustomEntryComponent` 并调 entry 渲染器；渲染器返回 `undefined` 的块直接被丢弃，
	// 之后不会重建。不调这一步就抓不到「先 appendEntry 后 registerNotice」这类顺序坑（2026-12-15 实测）。
	loaded.runtime.appendEntry = (customType: string, data: unknown) => {
		harness.entries.push({ customType, data });
		const renderer = extension.entryRenderers?.get(customType) as
			| ((entry: unknown, options: { expanded: boolean }, theme: unknown) => { render(width: number): string[] } | undefined)
			| undefined;
		if (!renderer) return;
		try {
			const component = renderer({ customType, data }, { expanded: false }, plainTheme);
			if (component === undefined) {
				harness.entryRenders.push({ customType, data, status: "undefined" });
			} else {
				harness.entryRenders.push({ customType, data, status: "component", lines: component.render(80).map(plain) });
			}
		} catch (error) {
			harness.entryRenders.push({ customType, data, status: "threw", error: String(error) });
		}
	};

	const ctx = {
		mode: "tui",
		get hasUI() {
			return harness.hasUI;
		},
		cwd: projectDir,
		isIdle: () => harness.idle,
		signal: undefined,
		ui: {
			notify: (text: string, level?: string) => harness.notifies.push({ text, level }),
			setStatus: (key: string, text: string | undefined) => {
				harness.statusSets.push({ key, text });
				if (text === undefined) harness.statuses.delete(key);
				else harness.statuses.set(key, text);
			},
			// 与 user-message-bar 测试同口径：自造皮肤，色值可控。
			theme: { fg: (color: string, text: string) => `${color}(${text})` },
		},
		sessionManager: {
			getSessionId: () => "test-session",
			getBranch: () => [],
			buildContextEntries: () => [],
		},
	};

	harness.tool = async (name: string, params: unknown) => {
		const definition = extension.tools.get(name)?.definition;
		assert.ok(definition, `本扩展必须注册 ${name} 工具`);
		const result = await definition.execute("call-1", params, undefined, undefined, ctx);
		const text = (result.content ?? []).map((part) => part.text ?? "").join("\n");
		return { text, details: result.details as any };
	};

	harness.command = async (args: string) => {
		const command = extension.commands.get("background");
		assert.ok(command, "本扩展必须注册 /background 命令");
		await command.handler(args, ctx);
	};

	harness.shutdown = async () => {
		for (const handler of extension.handlers.get("session_shutdown") ?? []) await handler({}, ctx);
	};

	/**
	 * 隔离相关环境的拨弄（下一个 `loadHarness()` 开头会自动还原，所以用例不必自己收拾）。
	 * 两个旋钮的差别：`PI_BACKGROUND_TASKS_WORKTREE` 在**每次工具调用时**读；`TMPDIR` 决定
	 * worktree 落在哪里（Node 的 `os.tmpdir()` 每次都重新读 `process.env.TMPDIR`）。
	 */
	harness.setIsolationEnv = (values) => {
		for (const [key, value] of Object.entries(values)) {
			const envKey = key === "worktree" ? "PI_BACKGROUND_TASKS_WORKTREE" : "TMPDIR";
			const previous = process.env[envKey];
			pendingEnvRestores.push(() => {
				if (previous === undefined) delete process.env[envKey];
				else process.env[envKey] = previous;
			});
			if (value === undefined) delete process.env[envKey];
			else process.env[envKey] = value;
		}
	};

	cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
	return harness;
}

/** 轮询等待条件成立（真进程有调度延迟，不能靠固定 sleep）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 5000, label = "条件"): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error(`等待超时：${label}`);
}

// =============================================================================
// 注册面
// =============================================================================

test("注册 3 个工具 + /background 命令 + 通知渲染器，工具带 promptSnippet", { skip }, async () => {
	const h = await loadHarness();
	for (const name of ["run_in_background", "background_output", "background_kill"]) {
		const definition = h.extension.tools.get(name)?.definition;
		assert.ok(definition, `必须注册 ${name} 工具`);
		// 没有 promptSnippet 的工具会从 system prompt 的 <tools> 段整体消失
		// （tool-diff 那个 bug 的教训），所以这里是硬断言。
		assert.ok(definition.promptSnippet, `${name} 必须带 promptSnippet，否则不进 <tools> 段`);
		assert.ok(definition.description.length > 40, `${name} 的 description 应当足够模型判断何时用`);
	}
	assert.ok(h.extension.commands.get("background"), "必须注册 /background 命令");
	assert.ok(h.extension.messageRenderers.get("background-task"), "必须注册终态通知的渲染器");
	assert.ok(h.extension.handlers.get("session_shutdown")?.length, "必须注册 session_shutdown 收尾");
	// run_in_background 的描述里要写明「不要轮询」与「不经过删除边界」
	const run = h.extension.tools.get("run_in_background")!.definition;
	assert.match(run.description, /do NOT sleep|never poll|不要/i);
	assert.match(run.description, /seatbelt|delete boundary/i);
	await h.shutdown();
});

test("PI_BACKGROUND_TASKS=off 时整个扩展不注册任何东西", { skip }, async () => {
	const saved = process.env.PI_BACKGROUND_TASKS;
	process.env.PI_BACKGROUND_TASKS = "off";
	try {
		const pi = (await import(pathToFileURL(piEntry as string).href)) as any;
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-bg-off-"));
		cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
		const loaded = await pi.discoverAndLoadExtensions(
			[EXTENSION_PATH],
			path.join(root, "p"),
			path.join(root, "a"),
			pi.createEventBus(),
		);
		assert.deepEqual(loaded.errors, []);
		const extension = loaded.extensions[0];
		// off 时工厂直接 return：工具表里没有本扩展的三个工具
		assert.equal(extension?.tools?.get("run_in_background"), undefined);
		assert.equal(extension?.commands?.get("background"), undefined);
	} finally {
		if (saved === undefined) delete process.env.PI_BACKGROUND_TASKS;
		else process.env.PI_BACKGROUND_TASKS = saved;
	}
});

// =============================================================================
// 端到端：真 spawn
// =============================================================================

test("run_in_background 立即返回 id / pid / 日志路径，命令真在跑", { skip }, async () => {
	const h = await loadHarness();
	const started = Date.now();
	const result = await h.tool("run_in_background", { command: "sleep 5" });
	const elapsed = Date.now() - started;
	assert.ok(elapsed < 2000, `应当立即返回，实际花了 ${elapsed}ms`);
	assert.match(result.text, /bg_1/);
	assert.match(result.text, /pid \d+/);
	assert.equal(result.details.ok, true);
	assert.equal(result.details.task.status, "running");
	// 日志文件当场存在（工具结果把路径交给了模型，路径必须可用）
	assert.ok(fs.existsSync(result.details.task.logPath), "日志文件应当已创建");
	assert.match(result.details.task.logPath, new RegExp(h.logRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	// 别把 sleep 5 留在那儿
	await h.tool("background_kill", { id: "bg_1" });
	await h.shutdown();
});

test("空 command 与不存在的工作目录都被拒绝", { skip }, async () => {
	const h = await loadHarness();
	const empty = await h.tool("run_in_background", { command: "   " });
	assert.equal(empty.details.ok, false);
	assert.match(empty.text, /must not be empty/);

	const badCwd = await h.tool("run_in_background", { command: "echo hi", cwd: "definitely-not-here" });
	assert.equal(badCwd.details.ok, false);
	assert.match(badCwd.text, /Working directory does not exist/);
	await h.shutdown();
});

test("background_output 增量读到真输出，第二次不重复", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "printf 'line1\\n'; sleep 0.3; printf 'line2\\n'; sleep 3" });
	await waitFor(() => {
		const content = fs.readFileSync(path.join(h.logRoot, "test-session", "bg_1.log"), "utf-8");
		return content.includes("line1");
	}, 5000, "line1 出现在日志里");

	const first = await h.tool("background_output", { id: "bg_1" });
	assert.match(first.text, /line1/);
	assert.equal(first.details.read.from, 0);

	// 立刻再读一次：line1 不该重复出现
	const second = await h.tool("background_output", { id: "bg_1" });
	assert.doesNotMatch(second.text, /line1/);
	assert.match(second.text, /no new output|line2/);

	await waitFor(() => {
		const content = fs.readFileSync(path.join(h.logRoot, "test-session", "bg_1.log"), "utf-8");
		return content.includes("line2");
	}, 5000, "line2 出现在日志里");
	const third = await h.tool("background_output", { id: "bg_1" });
	assert.match(third.text, /line2/);

	await h.tool("background_kill", { id: "bg_1" });
	await h.shutdown();
});

test("stderr 也进同一条流（等价 2>&1）", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "echo to-stdout; echo to-stderr >&2; sleep 3" });
	await waitFor(() => {
		const content = fs.readFileSync(path.join(h.logRoot, "test-session", "bg_1.log"), "utf-8");
		return content.includes("to-stdout") && content.includes("to-stderr");
	}, 5000, "stdout 与 stderr 都进日志");
	const result = await h.tool("background_output", { id: "bg_1" });
	assert.match(result.text, /to-stdout/);
	assert.match(result.text, /to-stderr/);
	await h.tool("background_kill", { id: "bg_1" });
	await h.shutdown();
});

test("任务结束：注入 <background-task-notification> 并 triggerTurn 唤醒模型", { skip }, async () => {
	const h = await loadHarness();
	h.idle = true;
	await h.tool("run_in_background", { command: "echo done-and-exit" });
	await waitFor(() => h.sent.length > 0, 8000, "终态通知被注入");

	const sent = h.sent[0];
	assert.equal(sent.message.customType, "background-task");
	// 模型侧消息**不上屏**（用户 2026-12-13 定）：屏幕交给 custom entry（`finishTask` 里
	// `appendEntry`），这条只负责把文本交给模型。
	assert.equal(sent.message.display, false, "模型侧消息不上屏，屏幕由 custom entry 负责");
	assert.equal(h.entries.length, 1, "屏幕侧恰好一个 entry");
	assert.equal(h.entries[0]!.customType, "background-task-notice");
	assert.equal(h.entries[0]!.data.head, true, "本组第一个通知是 head");
	assert.match(sent.message.content, /<background-task-notification>/);
	assert.match(sent.message.content, /bg_1/);
	assert.match(sent.message.content, /finished successfully \(exit 0\)/);
	assert.equal(sent.options?.triggerTurn, true, "必须触发一轮模型跟进");
	// 通知正文不再重复「这是终态事实，不需要再调 background_output 确认状态」（用户 2026-10-18 定：
	// 同一句话已在 run_in_background 的 description / promptGuidelines 里）。
	assert.doesNotMatch(sent.message.content, /do not call background_output just to check status/, "通知里不该再重复「别轮询」那句");
	// 终态报告末尾的总览表：快照跟着通知一起落地（与 run_in_background 同一份形状）。
	const details = sent.message.details as any;
	assert.ok(Array.isArray(details.tasks), "通知的 details 要带任务快照（渲染器靠它画表）");
	assert.deepEqual(
		details.tasks.map((task: any) => [task.id, task.status, task.exitCode]),
		[["bg_1", "exited", 0]],
		"快照应当是任务终态后的样子",
	);
	assert.equal(typeof details.tableNow, "number", "快照要带算时长的时刻");
	assert.equal(sent.options?.deliverAs, undefined, "空闲时直接起新一轮");
	await h.shutdown();
});

test("流式中结束：deliverAs=followUp，不打断当前推理", { skip }, async () => {
	const h = await loadHarness();
	h.idle = false; // 模拟模型正在流式输出
	await h.tool("run_in_background", { command: "echo quick" });
	await waitFor(() => h.sent.length > 0, 8000, "终态通知被注入");
	assert.equal(h.sent[0].options?.triggerTurn, true);
	assert.equal(h.sent[0].options?.deliverAs, "followUp");
	await h.shutdown();
});

test("非零退出与失败措辞", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "exit 3" });
	await waitFor(() => h.sent.length > 0, 8000, "终态通知被注入");
	assert.match(h.sent[0].message.content, /failed \(exit=/);
	assert.match(h.sent[0].message.content, /exit=3/);
	await h.shutdown();
});

// =============================================================================
// 退出码的两道防线（2026-11-25 mc-heavy 阴影会话：12 次「测试红了却报 exit=0」）
// =============================================================================

test("pipefail：`false | tail -1` 不再报 exit 0（本次 12 次假绿的回归）", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "false | tail -1" });
	await waitFor(() => h.sent.length > 0, 8000, "终态通知被注入");
	const sent = h.sent[0];
	assert.match(sent.message.content, /failed \(exit=1\)/, `管道首段非零必须传出来：${sent.message.content}`);
	assert.equal((sent.message.details as any).task.exitCode, 1);
	await h.shutdown();
});

test("失败信号兜底：exit 0 但输出写着 1 failed → 通知并列矛盾且点色红", { skip }, async () => {
	const h = await loadHarness();
	// 脚本自己吞掉退出码（`|| true`）—— pipefail 接不住，只能靠日志扫描。
	await h.tool("run_in_background", { command: "printf '  1 failed\\n  12 passed\\n' || true" });
	await waitFor(() => h.sent.length > 0, 8000, "终态通知被注入");
	const sent = h.sent[0];
	assert.match(sent.message.content, /exit 0, but the output reports failures/);
	assert.match(sent.message.content, /1 failed/);
	assert.equal((sent.message.details as any).task.exitCode, 0, "退出码是事实，不改写");
	assert.deepEqual((sent.message.details as any).task.failureSignals, ["1 failed"]);
	// 渲染器的结局灯读同一份快照 → 红点
	const renderer = h.extension.messageRenderers.get("background-task") as any;
	const lines = renderer(sent.message, { expanded: false, outputPad: 1 }, paintedTheme).render(80).map(plain);
	assert.ok(lines[0]!.includes("error("), `失败信号非空时圆点必须红：${JSON.stringify(lines[0])}`);
	await h.shutdown();
});

test("全绿任务不带矛盾行（不误报）", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "printf '  13 passed\\n'" });
	await waitFor(() => h.sent.length > 0, 8000, "终态通知被注入");
	assert.match(h.sent[0].message.content, /finished successfully \(exit 0\)/);
	assert.doesNotMatch(h.sent[0].message.content, /reports failures/);
	await h.shutdown();
});

test("background_output 的 header 也带矛盾行（轮询路径同样看得到）", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "printf '  2 failing\\n' || true" });
	await waitFor(() => h.sent.length > 0, 8000, "终态");
	const out = await h.tool("background_output", { id: "bg_1", offset: 0 });
	assert.match(out.text, /exit=0/);
	assert.match(out.text, /output reports failures/);
	assert.match(out.text, /2 failing/);
	await h.shutdown();
});

// =============================================================================
// 终态通知：去重 / 合并 / 尾部摘要
// （2026-11-25：实测一次性注入 32 条已读过的通知；144 次 background_output 占 21% 响应）
// =============================================================================

test("去重：已经 background_output 读到终态的任务不再注入通知", { skip }, async () => {
	const h = await loadHarness();
	h.idle = false; // 流式中：终态排到本轮结束
	// 任务要跑得比一次轮询久，否则 exit 事件在首次 poll 之前就到了 —— 那是真实竞态，
	// 不是本用例要验的形态（要验的是「模型先拿到结果，通知才落地」）。
	await h.tool("run_in_background", { command: "sleep 0.4; echo consumed-by-tool" });
	let seen = "";
	for (let i = 0; i < 80; i++) {
		const out = await h.tool("background_output", { id: "bg_1" });
		seen = out.text;
		if (/exited/.test(seen)) break;
		await new Promise((r) => setTimeout(r, 30));
	}
	assert.match(seen, /exited/, "任务应已结束");
	// 再给微批窗口足够时间 flush
	await new Promise((r) => setTimeout(r, 120));
	assert.equal(h.sent.length, 0, `结果已由工具交付，不应再注入通知：${JSON.stringify(h.sent.map((s) => s.message.content))}`);
	await h.shutdown();
});

test("合并：同一 tick 结束的多个任务只注入一条通知", { skip }, async () => {
	const h = await loadHarness();
	h.idle = false;
	// 两个瞬时命令：exit 事件落在同一个宏任务队列里
	await h.tool("run_in_background", { command: "echo one" });
	await h.tool("run_in_background", { command: "echo two" });
	await waitFor(() => h.sent.length > 0, 8000, "合并通知");
	await new Promise((r) => setTimeout(r, 120));
	assert.equal(h.sent.length, 1, `两个任务应合成一条：${JSON.stringify(h.sent.map((s) => s.message.content))}`);
	const details = h.sent[0].message.details as any;
	assert.deepEqual(details.batch, ["bg_1", "bg_2"]);
	assert.match(h.sent[0].message.content, /bg_1/);
	assert.match(h.sent[0].message.content, /bg_2/);
	await h.shutdown();
});

test("尾部摘要：通知带 Output tail 三行，模型不必再读一次日志", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "printf 'l1\\nl2\\nl3\\nl4\\nl5\\n'" });
	await waitFor(() => h.sent.length > 0, 8000, "终态通知");
	const body = h.sent[0].message.content;
	assert.match(body, /Output tail:/);
	// 只看摘要段：`Command:` 行里本来就带着整条 printf 命令（含 l1）。
	const tail = body.slice(body.indexOf("Output tail:"));
	assert.match(tail, /l5/, "最后一行必须在");
	assert.match(tail, /l3/, "倒数第三行在");
	assert.ok(!/\bl1\b/.test(tail), `只带尾三行，不该把 l1 也带上：${tail}`);
	await h.shutdown();
});

test("PI_BACKGROUND_NOTIFY_TAIL=off 时不带摘要（旧形态）", { skip }, async () => {
	const saved = process.env.PI_BACKGROUND_NOTIFY_TAIL;
	process.env.PI_BACKGROUND_NOTIFY_TAIL = "off";
	cleanup.push(() => {
		if (saved === undefined) delete process.env.PI_BACKGROUND_NOTIFY_TAIL;
		else process.env.PI_BACKGROUND_NOTIFY_TAIL = saved;
	});
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "printf 'tail-me\\n'" });
	await waitFor(() => h.sent.length > 0, 8000, "终态通知");
	assert.doesNotMatch(h.sent[0].message.content, /Output tail:/);
	await h.shutdown();
});

test("background_kill 真把进程停掉，终态是 killed", { skip }, async () => {
	const h = await loadHarness();
	const started = await h.tool("run_in_background", { command: "sleep 30" });
	const pid = started.details.task.pid as number;
	assert.ok(pid > 0);

	const killed = await h.tool("background_kill", { id: "bg_1" });
	assert.equal(killed.details.ok, true);
	assert.match(killed.text, /SIGTERM/);

	await waitFor(() => h.sent.length > 0, 8000, "killed 的终态通知");
	assert.match(h.sent[0].message.content, /was killed/);

	// 进程真的没了（不是只返回成功）
	await waitFor(() => {
		try {
			process.kill(pid, 0);
			return false;
		} catch {
			return true;
		}
	}, 8000, "进程已消失");
	await h.shutdown();
});

test("kill 整个进程组：子进程派生的孙进程也一起走", { skip }, async () => {
	const h = await loadHarness();
	// bash -c 里再派生一个 sleep，并把它 pid 写进文件：
	// 只杀组长的话这个孙进程会活下来（detached + kill(-pid) 的意义就在这里）
	const pidFile = path.join(h.projectDir, "grandchild.pid");
	await h.tool("run_in_background", { command: `sleep 30 & echo $! > ${JSON.stringify(pidFile)}; wait` });
	await waitFor(() => fs.existsSync(pidFile), 8000, "孙进程 pid 文件写出");
	const grandchild = Number(fs.readFileSync(pidFile, "utf-8").trim());
	assert.ok(grandchild > 0);

	await h.tool("background_kill", { id: "bg_1" });
	await waitFor(() => {
		try {
			process.kill(grandchild, 0);
			return false;
		} catch {
			return true;
		}
	}, 10000, "孙进程也被组杀带走");
	await h.shutdown();
});

test("未知 id / 已终态任务的 kill 都给出可读原因", { skip }, async () => {
	const h = await loadHarness();
	const unknown = await h.tool("background_kill", { id: "bg_404" });
	assert.equal(unknown.details.ok, false);
	assert.match(unknown.text, /No such task/);

	const unknownRead = await h.tool("background_output", { id: "bg_404" });
	assert.equal(unknownRead.details.ok, false);
	assert.match(unknownRead.text, /no background task has been started in this session/);

	await h.tool("run_in_background", { command: "echo x" });
	await waitFor(() => h.sent.length > 0, 8000, "任务结束");
	const again = await h.tool("background_kill", { id: "bg_1" });
	assert.equal(again.details.ok, false);
	assert.match(again.text, /is already/);
	await h.shutdown();
});

test("cwd 参数生效（相对路径按会话 cwd 解析）", { skip }, async () => {
	const h = await loadHarness();
	// 关闭隔离，本用例验证的是 cwd 解析本身（默认隔离下命令跑在 worktree 里）
	h.setIsolationEnv({ worktree: "off" });
	const sub = path.join(h.projectDir, "sub");
	fs.mkdirSync(sub, { recursive: true });
	await h.tool("run_in_background", { command: "pwd > where.txt", cwd: "sub" });
	await waitFor(() => fs.existsSync(path.join(sub, "where.txt")), 8000, "命令在 sub 目录里跑完");
	assert.equal(fs.readFileSync(path.join(sub, "where.txt"), "utf-8").trim(), fs.realpathSync(sub));
	await h.shutdown();
});

// =============================================================================
// worktree 隔离（真 git 仓库 + 真 spawn）
// =============================================================================

/** 把 harness 的 projectDir 变成一个真 git 仓库（已提交一个文件）。 */
function makeProjectRepo(dir: string): void {
	const git = (args: string[]) => {
		const result = spawnSync("git", args, { cwd: dir, encoding: "utf-8" });
		assert.equal(result.status, 0, `git ${args.join(" ")} 失败：${result.stderr}`);
	};
	git(["init", "-q"]);
	git(["config", "user.email", "test@example.com"]);
	git(["config", "user.name", "test"]);
	fs.writeFileSync(path.join(dir, "tracked.txt"), "committed\n");
	git(["add", "."]);
	git(["commit", "-q", "-m", "init"]);
}

test("默认隔离：命令在 $TMPDIR 下的 worktree 里跑，不是会话 cwd", { skip }, async () => {
	const h = await loadHarness();
	makeProjectRepo(h.projectDir);
	const tmpRoot = path.join(h.root, "wt-tmp");
	fs.mkdirSync(tmpRoot, { recursive: true });
	h.setIsolationEnv({ tmpdir: tmpRoot });

	const result = await h.tool("run_in_background", { command: "pwd > where.txt; sleep 0.2" });
	assert.equal(result.details.ok, true, result.text);
	const wtPath = result.details.task.worktree?.path;
	assert.ok(wtPath, "工具结果里应当带上 worktree 路径");
	assert.equal(fs.realpathSync(path.dirname(wtPath!)), fs.realpathSync(tmpRoot), "worktree 应当落在 $TMPDIR 下");
	assert.match(result.text, /Isolated worktree: /);

	// 命令真的跑在 worktree 里：pwd 的落地路径在 worktree 内，不在会话目录里
	await waitFor(() => fs.existsSync(path.join(wtPath!, "where.txt")), 8000, "命令在 worktree 里写出文件");
	assert.equal(fs.existsSync(path.join(h.projectDir, "where.txt")), false, "会话目录不该出现这个文件");
	assert.equal(
		fs.realpathSync(fs.readFileSync(path.join(wtPath!, "where.txt"), "utf-8").trim()),
		fs.realpathSync(wtPath!),
	);
	// 未提交改动不在 worktree 里：HEAD 的内容在，先前工区新写的文件不在
	assert.equal(fs.readFileSync(path.join(wtPath!, "tracked.txt"), "utf-8"), "committed\n");
	fs.writeFileSync(path.join(h.projectDir, "uncommitted.txt"), "dirty\n");
	assert.equal(fs.existsSync(path.join(wtPath!, "uncommitted.txt")), false);
});

test("无改动的任务终态后 worktree 自动消失（完全无痕）", { skip }, async () => {
	const h = await loadHarness();
	makeProjectRepo(h.projectDir);
	const tmpRoot = path.join(h.root, "wt-tmp");
	fs.mkdirSync(tmpRoot, { recursive: true });
	h.setIsolationEnv({ tmpdir: tmpRoot });

	const result = await h.tool("run_in_background", { command: "echo just-reading" });
	const wtPath = result.details.task.worktree?.path;
	assert.ok(wtPath);

	await waitFor(() => h.sent.some((m) => m.message.customType === "background-task"), 10000, "终态通知");
	const notice = h.sent.find((m) => m.message.customType === "background-task")!.message.content;
	assert.match(notice, /no changes, cleaned up automatically/);
	await waitFor(() => !fs.existsSync(wtPath!), 5000, "worktree 目录被删掉");
	assert.deepEqual(fs.readdirSync(fs.realpathSync(tmpRoot)), [], "$TMPDIR 下不能留残留目录");
	// worktree 元数据也清干净：`git worktree list` 只剩主仓库
	const list = spawnSync("git", ["worktree", "list"], { cwd: h.projectDir, encoding: "utf-8" }).stdout;
	assert.equal(list.trim().split("\n").length, 1, list);
	await h.shutdown();
});

test("改了文件的任务终态后 worktree 保留，通知里给出路径与改动数", { skip }, async () => {
	const h = await loadHarness();
	makeProjectRepo(h.projectDir);
	const tmpRoot = path.join(h.root, "wt-tmp");
	fs.mkdirSync(tmpRoot, { recursive: true });
	h.setIsolationEnv({ tmpdir: tmpRoot });

	const result = await h.tool("run_in_background", { command: "echo produced > artifact.txt" });
	const wtPath = result.details.task.worktree?.path;
	assert.ok(wtPath);

	await waitFor(() => h.sent.some((m) => m.message.customType === "background-task"), 10000, "终态通知");
	const notice = h.sent.find((m) => m.message.customType === "background-task")!.message.content;
	assert.match(notice, /1 files changed/);
	assert.ok(notice.includes(wtPath!), `通知里应当带上路径，实际：${notice}`);
	assert.equal(fs.readFileSync(path.join(wtPath!, "artifact.txt"), "utf-8"), "produced\n", "产出必须留着");
	assert.equal(fs.existsSync(path.join(h.projectDir, "artifact.txt")), false, "不能落到会话目录");
	// 留着的目录不能被后续清理误删：再读一次状态仍是有改动
	assert.equal(fs.existsSync(wtPath!), true);
	await h.shutdown();
});

test("worktree:false 关闭隔离：命令在原 cwd 里跑，看得到未提交改动", { skip }, async () => {
	const h = await loadHarness();
	makeProjectRepo(h.projectDir);
	fs.writeFileSync(path.join(h.projectDir, "uncommitted.txt"), "dirty\n");

	const result = await h.tool("run_in_background", { command: "cat uncommitted.txt > seen.txt", worktree: false });
	assert.equal(result.details.task.worktree, undefined, "关闭隔离时不应有 worktree");
	assert.doesNotMatch(result.text, /Isolated worktree: /);
	const seenPath = path.join(h.projectDir, "seen.txt");
	// 等**内容**而不是等文件存在：shell 的重定向先建空文件，cat 才写进去，
	// 只等存在会在写入前就断言到空串（实测踩到过）
	await waitFor(() => {
		try {
			return fs.readFileSync(seenPath, "utf-8") === "dirty\n";
		} catch {
			return false;
		}
	}, 8000, "命令在原 cwd 里跑完");
	assert.equal(fs.readFileSync(seenPath, "utf-8"), "dirty\n");
	await h.shutdown();
});

test("非 git 目录：静默降级为不隔离，任务照跑并告知原因", { skip }, async () => {
	const h = await loadHarness();
	// projectDir 默认就不是 git 仓库（其余 41 个用例都跑在这条降级路径上）
	const result = await h.tool("run_in_background", { command: "echo hi" });
	assert.equal(result.details.ok, true);
	assert.equal(result.details.task.worktree, undefined);
	assert.match(result.text, /Not isolated \(not in a git repository\)/);
	await h.shutdown();
});

// =============================================================================
// /background 命令
// =============================================================================

test("/background 列表、详情、kill 三个形态", { skip }, async () => {
	const h = await loadHarness();
	await h.command("");
	assert.match(h.notifies.at(-1)!.text, /No background tasks/);
	assert.match(h.notifies.at(-1)!.text, /not subject to the foreground bash seatbelt delete boundary/, "列表里要印沙箱提示");

	await h.tool("run_in_background", { command: "echo hello-from-bg; sleep 3" });
	h.notifies.length = 0;
	await h.command("");
	const list = h.notifies.at(-1)!.text;
	assert.match(list, /Background tasks: 1 \(1 running\)/);
	assert.match(list, /bg_1\s+running/);
	assert.match(list, /echo hello-from-bg/);

	h.notifies.length = 0;
	await h.command("bg_1");
	const detail = h.notifies.at(-1)!.text;
	assert.match(detail, /^bg_1\s+running/m);
	assert.match(detail, /cwd: /);
	assert.match(detail, /Log: /);

	h.notifies.length = 0;
	await h.command("bg_404");
	assert.match(h.notifies.at(-1)!.text, /No such task/);
	assert.equal(h.notifies.at(-1)!.level, "warning");

	h.notifies.length = 0;
	await h.command("kill");
	assert.match(h.notifies.at(-1)!.text, /Usage: \/background kill <id>/);

	h.notifies.length = 0;
	await h.command("kill bg_1");
	assert.match(h.notifies.at(-1)!.text, /Sent SIGTERM to bg_1/);
	await waitFor(() => h.sent.length > 0, 8000, "kill 后的终态通知");
	await h.shutdown();
});

test("/background 详情读日志尾部，不推进模型的增量 offset", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "echo first-line; sleep 3" });
	await waitFor(() => {
		const content = fs.readFileSync(path.join(h.logRoot, "test-session", "bg_1.log"), "utf-8");
		return content.includes("first-line");
	}, 8000, "输出落盘");

	h.notifies.length = 0;
	await h.command("bg_1");
	assert.match(h.notifies.at(-1)!.text, /first-line/, "详情里应当看到输出");

	// 关键：/background 不该吃掉模型的增量读 —— 之后 background_output 仍要能读到 first-line
	const result = await h.tool("background_output", { id: "bg_1" });
	assert.match(result.text, /first-line/);
	assert.equal(result.details.read.from, 0);

	await h.tool("background_kill", { id: "bg_1" });
	await h.shutdown();
});

// =============================================================================
// 生命周期
// =============================================================================

test("session_shutdown 杀掉在跑的任务（不留孤儿进程）", { skip }, async () => {
	const h = await loadHarness();
	const started = await h.tool("run_in_background", { command: "sleep 30" });
	const pid = started.details.task.pid as number;
	await h.shutdown();
	await waitFor(() => {
		try {
			process.kill(pid, 0);
			return false;
		} catch {
			return true;
		}
	}, 10000, "shutdown 之后进程应当消失");
});

test("session_shutdown 幂等：连跑两次不抛", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "sleep 30" });
	await h.shutdown();
	await h.shutdown();
	// shutdown 之后终态通知不再注入（否则会在会话结束后凭空起一轮）
	const before = h.sent.length;
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal(h.sent.length, before, "shutdown 后不该再有新通知");
});

test("shutdown 后结束的任务不再注入通知", { skip }, async () => {
	const h = await loadHarness();
	// 用一个自己会很快结束的命令，但在它结束前先 shutdown
	await h.tool("run_in_background", { command: "sleep 0.4; echo late" });
	await h.shutdown(); // 会 SIGTERM 掉它 → 终态在 shutdown 之后到达
	await new Promise((resolve) => setTimeout(resolve, 1500));
	assert.equal(h.sent.length, 0, "disposed 之后不该注入任何通知");
});

test("会话替换（shutdown → session_start）后新任务仍能唤醒：disposed 被复位", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "echo old-session" });
	await waitFor(() => h.sent.length > 0, 8000, "第一个任务结束");

	// 模拟 /clear：shutdown 后新会话的 session_start
	await h.shutdown();
	for (const handler of h.extension.handlers.get("session_start") ?? []) await handler({}, {});

	// 新会话里的任务：完成时仍要能注入通知（disposed 被复位了）
	await h.tool("run_in_background", { command: "echo new-session" });
	await waitFor(() => h.sent.length > 1, 8000, "新会话的任务也注入了通知");
	assert.match(h.sent[1].message.content, /new-session/);
	await h.shutdown();
});

test("旧 registry 的迟到终态不注入新会话（registry 身份闸）", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "sleep 30" });
	// shutdown 会 killAll（SIGTERM 旧任务）并销毁 registry；紧接着新会话 session_start 复位 disposed
	await h.shutdown();
	for (const handler of h.extension.handlers.get("session_start") ?? []) await handler({}, {});
	// 新会话起一个**不会在测试窗口内结束**的任务（新 registry）：
	// 若旧任务的迟到 exit 被错误注入，sent 会多出一条；用长任务排除新任务自身完成的干扰
	await h.tool("run_in_background", { command: "sleep 30" });
	const before = h.sent.length;
	await new Promise((resolve) => setTimeout(resolve, 400));
	assert.equal(h.sent.length, before, "旧 registry 的迟到终态不该注入新会话");
	await h.tool("background_kill", { id: "bg_1" });
	await h.shutdown();
});

// =============================================================================
// 工具块与终态通知的渲染形态（用户 2026-09-30 定：参照 plan 块的 self 壳 + 树形）
// =============================================================================

/** 假主题：丢掉颜色以便断言可见文本；bold 也原样返回。 */
const plainTheme = {
	fg: (_color: string, text: string) => text,
	bg: (_color: string, text: string) => text,
	bold: (text: string) => text,
};

/** 着色主题：把每段包成 `slot(text)` 以便断言用的是哪个语义色槽（与 plan-mode/render.test.ts 同形）。 */
const paintedTheme = {
	fg: (color: string, text: string) => `${color}(${text})`,
	bg: (color: string, text: string) => `bg:${color}(${text})`,
	bold: (text: string) => `bold(${text})`,
};

/**
 * 带颜色槽定义的**真主题形状**：`bashOutput` 自 pi 1.2.0 起从皮肤文件的 `vars` 里读（不是主题的
 * fg 表），所以这里用一份**临时皮肤文件**喂 `sourcePath`/`getColorMode`；官方槽位仍走假 `fg`。
 * 这样测的是真实读取路径（读文件 → pi-tui 转义），而不只是换个假对象。
 */
function skinTheme(vars: Record<string, string> = {}): Theme & { cleanup: () => void } {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-bg-skin-"));
	const file = path.join(dir, "skin.json");
	fs.writeFileSync(file, JSON.stringify({ name: "bg-test-skin", vars, colors: {} }));
	const fgColors: Record<string, string> = {
		text: "#111111",
		toolOutput: "#222222",
		muted: "#444444",
		success: "#55aa55",
		error: "#cc5555",
		warning: "#ccaa55",
		accent: "#7777cc",
		toolTitle: "#888888",
		dim: "#999999",
		mdCode: "#00aaaa",
	};
	return {
		sourcePath: file,
		getColorMode: () => "truecolor",
		fg: (color: string, text: string) => {
			const value = fgColors[color];
			if (value === undefined) throw new Error(`Unknown theme color: ${color}`);
			return `${value}(${text})`;
		},
		bg: (color: string, text: string) => `bg-${color}(${text})`,
		bold: (text: string) => text,
		cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
	} as unknown as Theme & { cleanup: () => void };
}

/** `vars.bashOutput` 的期望转义（`#333333` 在 truecolor 下）。 */
const BASH_OUTPUT_ANSI = "\u001b[38;2;51;51;51m";

/**
 * 带颜色槽定义的**真主题实例**：`bashOutput` 有定义时正文走它，没定义时回退 `toolOutput`。
 * 用真 `Theme` 类而不是假对象，才能覆盖「未知槽位抛异常 → 回退」这条分支。
 */
function realTheme(slots: { bashOutput?: string } = {}) {
	const fgColors: Record<string, string> = { text: "#111111", toolOutput: "#222222", muted: "#444444" };
	if (slots.bashOutput !== undefined) fgColors.bashOutput = slots.bashOutput;
	return { fg: (color: string, text: string) => {
		const value = fgColors[color as keyof typeof fgColors];
		if (value === undefined) throw new Error(`Unknown theme color: ${color}`);
		return `${value}(${text})`;
	}, bold: (text: string) => text };
}

/** 剥掉所有 ANSI / OSC 转义，只留可见文本。 */
const plain = (line: string): string =>
	line.replace(/\u001b\][^\u0007]*\u0007/g, "").replace(/\u001b\[[0-9;:?]*[a-zA-Z]/g, "");

/** 造一个渲染 context：state 是跨 renderCall/renderResult 共享的同一个对象（与 pi 一致）。 */
function renderContext(overrides: { isPartial?: boolean; isError?: boolean } = {}) {
	return {
		state: {} as { outcome?: string },
		isPartial: overrides.isPartial ?? false,
		isError: overrides.isError ?? false,
	};
}

/** run_in_background 成功那条的真实形状（三行，宽 80 下不折行；无任务快照 → 不画表）。 */
const RUN_RESULT = {
	content: [
		{
			type: "text",
			text: "已在后台启动 bg_1（pid 12345）。\n命令：npm test\n日志：/tmp/bg_1.log",
		},
	],
	details: { ok: true, task: { id: "bg_1", status: "running" } },
};

test("三个工具都用 self 壳（去底色 + 去上下空行的唯一途径）", { skip }, async () => {
	const h = await loadHarness();
	for (const name of ["run_in_background", "background_output", "background_kill"]) {
		const definition = h.extension.tools.get(name)?.definition as any;
		assert.equal(definition.renderShell, "self", `${name} 应设 renderShell: "self"`);
		assert.equal(typeof definition.renderCall, "function", `${name} 应有 renderCall`);
		assert.equal(typeof definition.renderResult, "function", `${name} 应有 renderResult`);
	}
	await h.shutdown();
});

test("bg_wait 走 registerToolRenderer 接管：self 壳 + 同一套树，别的工具交给 next()", { skip }, async () => {
	const h = await loadHarness();
	const resolvers = h.extension.toolRenderers ?? [];
	assert.ok(resolvers.length >= 1, "应注册 toolRenderer 解析器（bg_wait 不在本扩展的工具表里）");
	const ours = resolvers[0]!("bg_wait", () => undefined) as any;
	assert.ok(ours, "bg_wait 应命中本扩展的渲染器");
	// 底色与上下空行都来自 pi 的默认壳（Box(1,1,bgFn)），只有 self 壳能同时去掉
	assert.equal(ours.renderShell, "self", "bg_wait 必须 self 壳");
	assert.equal(typeof ours.renderCall, "function", "应有 renderCall");
	assert.equal(typeof ours.renderResult, "function", "应有 renderResult");
	// 别的工具原样交给下一个解析器 / 已注册的工具定义（不抢别人的渲染）
	const sentinel = { renderShell: "default" };
	assert.equal(resolvers[0]!("read", () => sentinel), sentinel, "非 bg_wait 不接管");
	await h.shutdown();
});

/** `bg_wait id="bg_1"` 而 bg_1 不存在时的真实返回（用户屏幕上看到的那一条）。 */
const BG_WAIT_NO_RUN = {
	content: [{ type: "text", text: 'No active run matched "bg_1". Nothing to wait for.' }],
	details: { mode: "management", results: [] },
};

test("bg_wait 的展示：标题只有 • Background wait、正文挂树、无标记、不画任务表", { skip }, async () => {
	const h = await loadHarness();
	const renderers = (h.extension.toolRenderers ?? [])[0]!("bg_wait", () => undefined) as any;
	assert.ok(renderers);
	const ctx = renderContext();
	const lines = renderers.renderResult(BG_WAIT_NO_RUN, { expanded: false, isPartial: false }, plainTheme, ctx).render(80).map(plain);
	assert.deepEqual(lines, ['  └ No active run matched "bg_1". Nothing to wait for.'], `单行正文直接挂 └：${JSON.stringify(lines)}`);

	const title = plain(renderers.renderCall({ id: "bg_1", timeoutMs: 240_000 }, plainTheme, ctx).render(80)[0]!);
	assert.equal(title, "• Background wait", `标题只留工具名（新形态与另三个块一致）：${JSON.stringify(title)}`);
	assert.ok(!title.includes("✔") && !title.includes("✘"), "工具块不打任何标记");
	assert.ok(!lines.join("\n").includes("┌"), "bg_wait 不带任务总览表");
	await h.shutdown();
});

test("bg_wait 的点色：等到结果绿、没等到灰、出错红（details 无 ok，按 completions 判）", { skip }, async () => {
	const h = await loadHarness();
	const renderers = (h.extension.toolRenderers ?? [])[0]!("bg_wait", () => undefined) as any;
	assert.ok(renderers);

	const dotOf = (result: unknown, isError = false): string => {
		const ctx = renderContext({ isError });
		renderers.renderResult(result, { expanded: false, isPartial: false }, paintedTheme, ctx);
		return renderers.renderCall({}, paintedTheme, ctx).render(80)[0]!;
	};

	// 没等到（No active run matched）：灰点 —— 与 background_output 的「没有这个任务」同一档
	assert.match(dotOf(BG_WAIT_NO_RUN), /dim\(\u2022\)/, "没等到 → 灰点");
	// 真等到结果：绿点
	assert.match(
		dotOf({ content: [{ type: "text", text: "waited" }], details: { mode: "management", results: [], completions: [{ runId: "bg_1" }] } }),
		/success\(\u2022\)/,
		"等到 completions → 绿点",
	);
	// 出错：红点（isError 优先于 details）
	assert.match(dotOf({ content: [{ type: "text", text: "boom" }], details: { completions: [{ runId: "bg_1" }] } }, true), /error\(\u2022\)/, "出错 → 红点");
	await h.shutdown();
});

test("bg_wait 整块无底色：真组件渲染后不含背景 SGR，且尾部不留空行", { skip }, async () => {
	const h = await loadHarness();
	const pi = (await import(pathToFileURL(piEntry as string).href)) as {
		initTheme: (name?: string) => void;
		ToolExecutionComponent: new (
			toolName: string,
			toolCallId: string,
			args: unknown,
			options: unknown,
			toolDefinition: unknown,
			ui: { requestRender(): void },
			cwd: string,
		) => {
			markExecutionStarted: () => void;
			updateResult: (result: unknown, isPartial?: boolean) => void;
			render: (width: number) => string[];
		};
	};
	const renderers = (h.extension.toolRenderers ?? [])[0]!("bg_wait", () => undefined) as any;
	assert.ok(renderers);
	const definition = { name: "bg_wait", label: "Background Wait", description: "", parameters: {}, ...renderers };
	pi.initTheme("dark");
	const component = new pi.ToolExecutionComponent(
		"bg_wait",
		"call-1",
		{ id: "bg_1", timeoutMs: 240_000 },
		{},
		definition,
		{ requestRender() {} },
		h.projectDir,
	);
	component.markExecutionStarted();
	component.updateResult(BG_WAIT_NO_RUN, false);
	const raw = component.render(80);
	assert.equal(raw[0], "", "第 0 行是 pi self 模式固定的留白（新形态也只留这一行）");
	assert.notEqual(raw[raw.length - 1]!.trim(), "", "最后一行不是空行（无下边界空行）");
	for (const line of raw) assert.ok(!line.includes("\x1b[48"), `不该有背景 SGR：${JSON.stringify(line)}`);
	const visible = raw.map(plain).filter((line) => line.trim() !== "");
	assert.equal(visible[0], "• Background wait", `标题行顶格：${JSON.stringify(visible[0])}`);
	assert.equal(visible[1], '  └ No active run matched "bg_1". Nothing to wait for.', `正文挂树：${JSON.stringify(visible[1])}`);
	assert.equal(visible.length, 2, `除 pi 固定的上方一行留白外，上下都不多空行：${JSON.stringify(visible)}`);
	await h.shutdown();
});

test("标题行：成功 / ok:false 都只有 • 工具名（工具块无任何标记，区分只在点色）（state 传递）", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;

	// 成功：先跑 renderResult 写 state.outcome，再 renderCall 读它（pi 的真实顺序是
	// callRenderer 先于 resultRenderer，但屏幕绘制在两者之后，所以懒组件读到的是写好的值）。
	const okCtx = renderContext();
	definition.renderResult(RUN_RESULT, { expanded: false, isPartial: false }, plainTheme, okCtx);
	const okTitle = plain(definition.renderCall({}, plainTheme, okCtx).render(80)[0]!);
	// 工具块不打任何标记：✔ 只属于终态通知，✘ 对工具块也是多余的（圆点已表达结局）。
	assert.equal(okTitle, "• Run in background", `成功标题（顶格、无标记）：${JSON.stringify(okTitle)}`);
	assert.ok(!okTitle.includes("✔") && !okTitle.includes("✘"), "工具块不该出现任何标记");
	// 成功与 pending / declined 的可见文本相同，区分只在圆点颜色：成功走 success（绿）。
	const okPainted = definition.renderCall({}, paintedTheme, okCtx).render(80)[0]!;
	assert.match(okPainted, /success\(\u2022\)/, "成功圆点走 success 槽（绿）");

	// 没成但不是错（declined）：details.ok === false —— 同样无标记，只靠灰点。
	const noCtx = renderContext();
	definition.renderResult(
		{ content: [{ type: "text", text: "command 不能为空。" }], details: { ok: false } },
		{ expanded: false, isPartial: false },
		plainTheme,
		noCtx,
	);
	const noTitle = plain(definition.renderCall({}, plainTheme, noCtx).render(80)[0]!);
	assert.equal(noTitle, "• Run in background", `declined 标题（无 ✘）：${JSON.stringify(noTitle)}`);
	assert.ok(!noTitle.includes("✔") && !noTitle.includes("✘"), "declined 也不该出现任何标记");
	const noPainted = definition.renderCall({}, paintedTheme, noCtx).render(80)[0]!;
	assert.match(noPainted, /dim\(\u2022\)/, "declined 圆点走 dim 槽（灰）");
	await h.shutdown();
});

test("标题行：执行中（结果未到）是灰 • 工具名、无标记", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("background_output")!.definition as any;
	const ctx = renderContext({ isPartial: true });
	const title = plain(definition.renderCall({}, plainTheme, ctx).render(80)[0]!);
	assert.equal(title, "• background_output", `执行中标题（顶格）：${JSON.stringify(title)}`);
	await h.shutdown();
});

test("正文：结果全文折行挂树，除末行外 │、末行 └，正文对齐第 5 列", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const lines = definition
		.renderResult(RUN_RESULT, { expanded: false, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);
	assert.equal(lines.length, 3, `三行正文（宽 80 不折行、不超预览上限）：${JSON.stringify(lines)}`);
	assert.ok(lines[0]!.startsWith("  │ "), `首行挂 │（2 列缩进）：${JSON.stringify(lines[0])}`);
	assert.ok(lines[2]!.startsWith("  └ "), `末行挂 └：${JSON.stringify(lines[2])}`);
	assert.equal(lines.filter((line: string) => line.includes("└")).length, 1, "└ 只能出现一次");
	// 树符在列 2（`run_in_background` 首字母 r 正下方），正文从列 4 起
	assert.equal(lines[0]!.indexOf("│"), 2, `│ 在列 2：${JSON.stringify(lines[0])}`);
	assert.equal(lines[0]!.indexOf("已在后台启动"), 4, `正文列：${JSON.stringify(lines[0])}`);
	assert.equal(lines[2]!.indexOf("日志："), 4, `末行正文列：${JSON.stringify(lines[2])}`);
	await h.shutdown();
});

test("正文：长行折行后 └ 仍只在最后一个视觉行（碎片也算独立行）", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const long = "这是一段很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长的日志路径";
	const lines = definition
		.renderResult(
			{ content: [{ type: "text", text: long }], details: { ok: true } },
			{ expanded: false, isPartial: false },
			plainTheme,
			renderContext(),
		)
		.render(30)
		.map(plain);
	assert.ok(lines.length > 1, `窄宽度下应折成多行：${JSON.stringify(lines)}`);
	const corners = lines.filter((line: string) => line.includes("└"));
	assert.equal(corners.length, 1, `└ 只能出现一次：${JSON.stringify(lines)}`);
	assert.ok(lines[lines.length - 1]!.includes("└"), `└ 必须在最后一行：${JSON.stringify(lines)}`);
	assert.ok(lines.slice(0, -1).every((line: string) => line.includes("│")), `其余行都挂 │：${JSON.stringify(lines)}`);
	await h.shutdown();
});

test("总览表：run_in_background 结果块末尾挂当前任务表（首行 └、正文不闭合）", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const now = 1_000_000;
	const result = {
		content: [{ type: "text", text: "已在后台启动 bg_2。\n命令：sleep 2" }],
		details: {
			ok: true,
			tableNow: now,
			tasks: [
				{ id: "bg_1", command: "npm test", status: "exited", startedAt: now - 12_000, endedAt: now - 2_000, exitCode: 0 },
				{ id: "bg_2", command: "sleep 2; echo helloworld", status: "running", startedAt: now - 1_000, endedAt: undefined },
			],
		},
	};
	const lines = definition
		.renderResult(result, { expanded: false, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);

	// 正文两行都不闭合（全 `│ `），`└ ` 让给表格首行
	assert.ok(lines[0]!.startsWith("  │ 已在后台启动"), `正文首行挂 │：${JSON.stringify(lines[0])}`);
	assert.ok(lines[1]!.startsWith("  │ 命令："), `正文末行也是 │（不闭合）：${JSON.stringify(lines[1])}`);
	// 表格首行挂 └
	assert.ok(lines[2]!.startsWith("  └ ┌"), `表格顶边框挂 └：${JSON.stringify(lines[2])}`);
	assert.match(lines[3]!, /^ {4}│ id +│ command +│ status +│ time +│$/, `表头对齐列 4：${JSON.stringify(lines[3])}`);
	const joined = lines.join("\n");
	assert.match(joined, /bg_1 +│ npm test +│ exit 0 +│ +10s/);
	assert.match(joined, /bg_2 +│ sleep 2; echo helloworld +│ running +│ +1s/);
	assert.ok(lines[lines.length - 1]!.startsWith("    └"), `底边框在列 4：${JSON.stringify(lines[lines.length - 1])}`);
	// 宽度封顶 55（用户 2026-10-22 定）：80 列终端下表格不再撑满，右边缘停在列 4+55 = 59
	for (const line of lines.slice(2)) {
		assert.equal(line.length, 4 + 55, `表格行宽度应封顶 55（到列 ${4 + 55}）：${JSON.stringify(line)}`);
	}
	// 表格左边界在列 4（与正文同列）：首行的表格部分是 `┌`，其余行是 `│` / `└`
	assert.equal(lines[2]!.indexOf("┌"), 4, `表格左竖线应在列 4：${JSON.stringify(lines[2])}`);
	for (const line of lines.slice(3)) {
		assert.equal(line.slice(0, 4), "    ", `表格行左边界应缩进到列 4：${JSON.stringify(line)}`);
	}
	await h.shutdown();
});

test("总览表：只有 run_in_background 带，output / kill 不带", { skip }, async () => {
	const h = await loadHarness();
	const snapshot = { tableNow: 1_000_000, tasks: [{ id: "bg_1", command: "npm test", status: "running", startedAt: 999_000, endedAt: undefined }] };
	for (const name of ["background_output", "background_kill"]) {
		const definition = h.extension.tools.get(name)!.definition as any;
		const lines = definition
			.renderResult(
				{ content: [{ type: "text", text: "line-1\nline-2" }], details: { ok: true, ...snapshot } },
				{ expanded: false, isPartial: false },
				plainTheme,
				renderContext(),
			)
			.render(80)
			.map(plain);
		assert.ok(!lines.join("\n").includes("┌"), `${name} 不该画总览表：${JSON.stringify(lines)}`);
		assert.ok(lines[lines.length - 1]!.includes("└"), `${name} 的正文树仍然闭合`);
	}
	await h.shutdown();
});

test("总览表：宽度封顶 55，窄窗口按可用宽度收（右侧仍留 4 列）", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const result = {
		content: [{ type: "text", text: "已在后台启动 bg_1。" }],
		details: { ok: true, tableNow: 1_000_000, tasks: [{ id: "bg_1", command: "npm test", status: "running", startedAt: 999_000, endedAt: undefined }] },
	};
	// 几何：正文 2 列缩进 + 2 列树符 = 列 4 起画；可用宽 = width - 4（右留白），表格再用这个值。
	// 宽终端（80）下表格封顶 55 ⇒ 整行 4 + 55 = 59，右侧留白从 4 变 21 列。
	const wide = definition
		.renderResult(result, { expanded: false, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);
	// 头部一行正文，之后全是表格行（顶框 / 表头 / 分隔 / 任务行 / 底框）。
	// 不能用 `│` 过滤：正文行自己也挂 `│`，会把正文算进来。
	const tableRows = wide.slice(1);
	assert.equal(tableRows.length, 5, `顶框 / 表头 / 分隔 / 任务行 / 底框：${JSON.stringify(wide)}`);
	assert.ok(tableRows[0]!.startsWith("  └ ┌"), `表格顶边框挂 └：${JSON.stringify(tableRows[0])}`);
	for (const line of tableRows) {
		assert.equal(line.length, 4 + 55, `宽终端下表格宽度封顶 55：${JSON.stringify(line)}`);
	}
	// 左边界：首行的树符位是 `└ `，其余行是等宽空白（两者都占 2 列）
	for (const line of tableRows.slice(1)) {
		assert.equal(line.slice(0, 4), "    ", `表格行左边界应在列 4：${JSON.stringify(line)}`);
	}
	// 每行等宽（右边框对齐）
	const widths = new Set(tableRows.map((line: string) => line.length));
	assert.equal(widths.size, 1, `表格各行等宽：${JSON.stringify([...widths])}`);

	// 不同窗口宽度 ⇒ 表格宽 = min(可用宽 - 8, 55)。可用宽 = 窗口 - 正文 4 列（缩进 + 树符）
	// - 4 列右留白；所以 80 列终端里表格只有 72 列可拿，封顶后停在 55。
	for (const [width, expected] of [[120, 55], [80, 55], [70, 55], [63, 55], [59, 51], [50, 42]] as const) {
		const rows = definition
			.renderResult(result, { expanded: false, isPartial: false }, plainTheme, renderContext())
			.render(width)
			.map(plain)
			.slice(1);
		for (const line of rows) {
			assert.equal(
				line.length,
				4 + expected,
				`width=${width} 时表格宽应为 ${expected}（min(可用宽 ${width - 8}, 55)）：${JSON.stringify(line)}`,
			);
		}
	}
	// 正文不扣留白：它按字符折行，行尾自然参差
	assert.ok(wide[0]!.startsWith("  │ 已在后台启动"), `正文照旧挂树：${JSON.stringify(wide[0])}`);
	await h.shutdown();
});

test("总览表：展开态（ctrl+o）不重复贴表，且超过 5 个任务时折叠", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const now = 1_000_000;
	const tasks = Array.from({ length: 8 }, (_unused, index) => ({
		id: `bg_${index + 1}`,
		command: `cmd-${index + 1}`,
		status: "exited",
		startedAt: now - (8 - index) * 1_000,
		endedAt: now - (8 - index) * 1_000 + 500,
		exitCode: 0,
	}));
	const result = { content: [{ type: "text", text: "已在后台启动 bg_8。" }], details: { ok: true, tasks, tableNow: now } };
	for (const expanded of [false, true]) {
		const lines = definition
			.renderResult(result, { expanded, isPartial: false }, plainTheme, renderContext())
			.render(80)
			.map(plain);
		const body = lines.filter((line: string) => /│ bg_\d/.test(line));
		assert.equal(body.length, 5, `表恒为 5 行任务（expanded=${expanded}）：${JSON.stringify(lines)}`);
		assert.match(lines.join("\n"), /…3 bg tasks earlier/, `折叠提示（expanded=${expanded}）`);
	}
	await h.shutdown();
});

test("总览表：快照渲染到 details 里，且不含 worktree / 日志路径这类大字段", { skip }, async () => {
	const h = await loadHarness();
	const started = await h.tool("run_in_background", { command: "sleep 5" });
	assert.ok(Array.isArray(started.details.tasks), "execute 要把任务快照写进 details.tasks");
	assert.equal(started.details.tasks.length, 1);
	const [entry] = started.details.tasks;
	assert.equal(entry.id, "bg_1");
	assert.equal(entry.status, "running");
	assert.equal(typeof entry.startedAt, "number");
	assert.equal(typeof started.details.tableNow, "number", "快照要带算时长的时刻");
	// 表格用不到的字段不进 details（它们是给模型读的，不是给渲染器读的）
	assert.equal(entry.logPath, undefined);
	assert.equal(entry.worktree, undefined);

	// 第二次启动后快照里有两行，且旧行仍在（快照是完整的当前列表）
	const second = await h.tool("run_in_background", { command: "sleep 5" });
	assert.deepEqual(second.details.tasks.map((task: any) => task.id), ["bg_1", "bg_2"]);
	await h.shutdown();
});

test("总览表：窄终端整张表不画，正文树恢复闭合", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const result = {
		content: [{ type: "text", text: "已在后台启动 bg_1。" }],
		details: { ok: true, tableNow: 1_000_000, tasks: [{ id: "bg_1", command: "npm test", status: "running", startedAt: 999_000, endedAt: undefined }] },
	};
	const lines = definition
		.renderResult(result, { expanded: false, isPartial: false }, plainTheme, renderContext())
		.render(30)
		.map(plain);
	assert.ok(!lines.join("\n").includes("┌"), `太窄时不该画表：${JSON.stringify(lines)}`);
	assert.ok(lines[lines.length - 1]!.startsWith("  └"), `正文树仍要闭合：${JSON.stringify(lines)}`);
	await h.shutdown();
});

test("总览表：边框走 bash 输出色，其余：id accent / 状态按结局 / 表头时长命令走 text", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const now = 1_000_000;
	const result = {
		content: [{ type: "text", text: "已在后台启动 bg_2。" }],
		details: {
			ok: true,
			tableNow: now,
			tasks: [
				{ id: "bg_1", command: "npm test", status: "exited", startedAt: now - 5_000, endedAt: now - 1_000, exitCode: 0 },
				{ id: "bg_2", command: "sleep 2", status: "running", startedAt: now - 2_000, endedAt: undefined },
				{ id: "bg_3", command: "exit 3", status: "exited", startedAt: now - 9_000, endedAt: now - 1_000, exitCode: 3 },
			],
		},
	};
	const painted = definition
		.renderResult(result, { expanded: false, isPartial: false }, paintedTheme, renderContext())
		.render(80);
	const row1 = painted.find((line: string) => line.includes("accent(bg_1)"))!;
	const row2 = painted.find((line: string) => line.includes("accent(bg_2)"))!;
	const row3 = painted.find((line: string) => line.includes("accent(bg_3)"))!;
	assert.ok(row1 && row2 && row3);
	// 行序：最旧在上（bg_3 先启动 → 排第一行）
	assert.ok(
		painted.findIndex((line: string) => line.includes("accent(bg_3)")) <
			painted.findIndex((line: string) => line.includes("accent(bg_2)")),
		"最旧的任务在上、最新的在下",
	);
	assert.match(row1, /accent\(bg_1\)/, "id 走 accent");
	assert.match(row1, /success\(exit 0\s*\)/, "exit 0 走 success");
	assert.match(row2, /warning\(running\)/, "running 走 warning");
	assert.match(row3, /error\(exit=3\s*\)/, "非 0 退出走 error");
	assert.match(row1, /text\(\s*4s\)/, "时长走 text 前景色");
	assert.match(row1, /text\(npm test/, "命令走 text 前景色");
	assert.match(painted.find((line: string) => line.includes("┌"))!, /toolOutput\(┌/, "边框走 bash 输出色（皮肤没定义 bashOutput 时回退 toolOutput）");
	assert.match(painted.find((line: string) => line.includes("text( id"))!, /text\( id\s+\)/, "表头走 text 前景色（左空格已进同一格）");
	assert.ok(!painted.some((line: string) => line.includes("mdCode(")), "表头不再走 mdCode");
	// 表格格子里不再出现 muted（首行的 `└ ` 属于正文树连接符，不算表格格子）
	const tableLines = painted.slice(painted.findIndex((line: string) => line.includes("┌")));
	assert.ok(tableLines.length > 0);
	const cellsOnly = tableLines.map((line: string, index: number) => (index === 0 ? line.slice(line.indexOf("┌")) : line));
	assert.ok(!cellsOnly.join("\n").includes("muted("), `表格格子不该再用 muted：${JSON.stringify(cellsOnly)}`);
	await h.shutdown();
});

test("总览表：边框走皮肤 vars.bashOutput 的真转义，与正文同色", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const now = 1_000_000;
	const result = {
		content: [{ type: "text", text: "已在后台启动 bg_1。" }],
		details: {
			ok: true,
			tableNow: now,
			tasks: [
				{ id: "bg_1", command: "npm test", status: "exited", startedAt: now - 5_000, endedAt: now - 1_000, exitCode: 0 },
			],
		},
	};
	const theme = skinTheme({ bashOutput: "#333333" });
	try {
		const lines = definition.renderResult(result, { expanded: false, isPartial: false }, theme, renderContext()).render(80);
		const border = lines.find((line: string) => line.includes("┌"))!;
		// 边框与上面那些正文行同一个色：皮肤 vars.bashOutput 的真转义
		assert.ok(
			border.includes(`${BASH_OUTPUT_ANSI}┌`),
			`边框走 vars.bashOutput 的转义：${JSON.stringify(border)}`,
		);
		// 其余格子不受影响：id 仍是 accent、表头仍是 text
		assert.ok(!border.includes("text(┌"), "边框不该走 text 槽");
		assert.match(lines.find((line: string) => line.includes("npm test"))!, /#7777cc\(bg_1\)/, "id 仍走 accent");
		// 表头：先在 text 前景色上色，再叠表头底色的形态标记（本假主题只认 `bg-<slot>` 前缀）
		assert.match(lines.find((line: string) => line.includes(" id"))!, /bg-userMessageBg\(#111111\( id/, "表头走 text 前景色 + surface 底色");
	} finally {
		theme.cleanup();
	}
	await h.shutdown();
});

test("总览表：表头四个格子加粗 + 刷 surface 底色，竖线与其余格子不受影响", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const now = 1_000_000;
	const result = {
		content: [{ type: "text", text: "已在后台启动 bg_1。" }],
		details: {
			ok: true,
			tableNow: now,
			tasks: [{ id: "bg_1", command: "npm test", status: "exited", startedAt: now - 5_000, endedAt: now - 1_000, exitCode: 0 }],
		},
	};
	const lines = definition
		.renderResult(result, { expanded: false, isPartial: false }, paintedTheme, renderContext())
		.render(80) as string[];
	// 表头行（第二个表格行，第一个是顶边框）：四个格子各自 `bg:userMessageBg(bold(text(词)))`
	const header = lines.find((line: string) => line.includes("bg:userMessageBg("))!;
	assert.ok(header, `应找到表头行：${JSON.stringify(lines)}`);
	for (const word of ["id", "command", "status", "time"]) {
		assert.ok(
			header.includes(`bg:userMessageBg(bold(text( ${word} `),
			`表头「${word}」应加粗 + 刷底色 + text 前景色（含左右各 1 空格）：${JSON.stringify(header)}`,
		);
	}
	// 只染四个格子：表头行里 `bg:` 只包住格内文字与两侧空格，竖线仍是 border 片段
	assert.equal(header.split("bg:userMessageBg(").length - 1, 4, `表头只该有 4 个底色块：${JSON.stringify(header)}`);
	assert.equal(header.split("toolOutput(│)").length - 1, 5, `五根竖线仍是 border 片段：${JSON.stringify(header)}`);
	// 其余行不受影响：任务行的 id 无底色、无加粗
	const taskRow = lines.find((line: string) => line.includes("accent(bg_1)"))!;
	assert.ok(!taskRow.includes("bg:"), `任务行不该有底色：${JSON.stringify(taskRow)}`);
	assert.ok(!taskRow.includes("bold("), `任务行不该加粗：${JSON.stringify(taskRow)}`);
	// 边框行（顶/底/分隔线）也不带底色
	for (const line of lines.filter((l: string) => /[┌└├]/.test(l))) {
		assert.ok(!line.includes("bg:"), `边框行不该有底色：${JSON.stringify(line)}`);
	}
	await h.shutdown();
});

// =============================================================================
// 总览表的焦点行：只列在跑的 + 当前这一个，并用 → 标出来（用户 2026-11-01 定）
// =============================================================================

test("总览表焦点：新建任务时只列在跑的，只有新建的那个带 →", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const now = 1_000_000;
	const result = {
		content: [{ type: "text", text: "已在后台启动 bg_3。" }],
		details: {
			ok: true,
			tableNow: now,
			focusId: "bg_3",
			tasks: [
				{ id: "bg_1", command: "old-and-done", status: "exited", startedAt: now - 90_000, endedAt: now - 80_000, exitCode: 0 },
				{ id: "bg_2", command: "npm run build", status: "running", startedAt: now - 9_000, endedAt: undefined },
				{ id: "bg_3", command: "sleep 3 && echo hello", status: "running", startedAt: now - 1_000, endedAt: undefined },
			],
		},
	};
	const lines = definition
		.renderResult(result, { expanded: false, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);
	const joined = lines.join("\n");
	assert.ok(!joined.includes("old-and-done"), `已结束的任务不再进表：${JSON.stringify(lines)}`);
	assert.match(joined, /│\s+bg_2 │ npm run build\s+│ running │ +9s │/, `在跑的那行不带标记：${JSON.stringify(lines)}`);
	assert.match(joined, /│ → bg_3 │ sleep 3 && echo hello\s+│ running │ +1s │/, `新建的那个带 →：${JSON.stringify(lines)}`);
	// 草图里的形态：在跑的几行 + 分隔线 + 焦点行
	assert.equal(lines.filter((line: string) => line.startsWith("    ├")).length, 2, `表头分隔线 + 焦点分隔线：${JSON.stringify(lines)}`);
	// 表格仍挂在正文树尾，几何不变（缩进在列 4、宽度封顶 55）
	assert.ok(lines[1]!.startsWith("  └ ┌"), `正文末行让给表格首行：${JSON.stringify(lines[1])}`);
	for (const line of lines.slice(1)) assert.equal(line.length, 4 + 55, `表格行宽度：${JSON.stringify(line)}`);
	await h.shutdown();
});

test("总览表焦点：终态通知里刚结束的那个带 →，其它已结束的不显示", { skip }, async () => {
	const h = await loadHarness();
	const renderer = h.extension.messageRenderers.get("background-task") as any;
	const now = 1_000_000;
	const message = {
		customType: "background-task",
		content: "<background-task-notification>\nBackground task bg_3 finished successfully (exit 0), ran 4s.\nFull log: /tmp/bg_3.log\n</background-task-notification>",
		display: true,
		details: {
			kind: "terminal",
			task: { id: "bg_3", status: "exited", exitCode: 0 },
			tableNow: now,
			focusId: "bg_3",
			tasks: [
				{ id: "bg_1", command: "old-and-done", status: "exited", startedAt: now - 90_000, endedAt: now - 80_000, exitCode: 0 },
				{ id: "bg_2", command: "npm run build", status: "running", startedAt: now - 9_000, endedAt: undefined },
				{ id: "bg_3", command: "echo done", status: "exited", startedAt: now - 5_000, endedAt: now - 1_000, exitCode: 0 },
			],
		},
	};
	const lines = renderer(message, { expanded: false, outputPad: 1 }, plainTheme).render(80).map(plain);
	const joined = lines.join("\n");
	assert.ok(!joined.includes("old-and-done"), `历史终态任务不进表：${JSON.stringify(lines)}`);
	assert.match(joined, /│\s+bg_2 │ npm run build\s+│ running │ +9s │/, `在跑的那行：${JSON.stringify(lines)}`);
	assert.match(joined, /│ → bg_3 │ echo done\s+│ exit 0\s+│ +4s │/, `刚结束的那个带 →：${JSON.stringify(lines)}`);
	await h.shutdown();
});

test("总览表焦点：旧快照（没 focusId）照旧全列 —— 历史消息重放不变形", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const now = 1_000_000;
	const result = {
		content: [{ type: "text", text: "已在后台启动 bg_2。" }],
		details: {
			ok: true,
			tableNow: now,
			tasks: [
				{ id: "bg_1", command: "npm test", status: "exited", startedAt: now - 12_000, endedAt: now - 2_000, exitCode: 0 },
				{ id: "bg_2", command: "sleep 2", status: "running", startedAt: now - 1_000, endedAt: undefined },
			],
		},
	};
	const lines = definition
		.renderResult(result, { expanded: false, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);
	const joined = lines.join("\n");
	// 不过滤：已结束的 bg_1 仍在
	assert.match(joined, /bg_1 +│ npm test +│ exit 0 +│ +10s/, `旧快照仍全列：${JSON.stringify(lines)}`);
	// 不标记：没有箭头，也没有因 gutter 多出的空白
	assert.ok(!joined.includes("→"), `旧快照不该出现 →：${JSON.stringify(lines)}`);
	assert.match(joined, /│ bg_1 +│/, `id 不带 gutter：${JSON.stringify(lines)}`);
	await h.shutdown();
});

test("总览表焦点：run_in_background 的 execute 把 focusId 写进快照", { skip }, async () => {
	const h = await loadHarness();
	const started = await h.tool("run_in_background", { command: "sleep 5" });
	assert.equal(started.details.focusId, "bg_1", "新建任务时焦点就是它自己");
	const second = await h.tool("run_in_background", { command: "sleep 5" });
	assert.equal(second.details.focusId, "bg_2", "焦点跟着变成新建的那个");
	assert.deepEqual(
		second.details.tasks.map((task: any) => task.id),
		["bg_1", "bg_2"],
		"快照仍是完整列表（过滤在渲染层做，模型看到的 details 不丢任务）",
	);
	await h.shutdown();
});

test("预览截断：超过 10 行只画 10 行 + 提示行，展开态（ctrl+o）不裁", { skip }, async () => {	const h = await loadHarness();
	const definition = h.extension.tools.get("background_output")!.definition as any;
	// 14 行真输出（background_output 一次可返回 30000 字符，不裁就平铺满屏）
	const many = Array.from({ length: 14 }, (_unused, index) => `line-${index + 1}`).join("\n");
	const result = { content: [{ type: "text", text: many }], details: { ok: true } };

	const collapsed = definition
		.renderResult(result, { expanded: false, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);
	assert.equal(collapsed.length, 11, `10 行正文 + 1 行提示：${JSON.stringify(collapsed)}`);
	assert.match(collapsed[10]!, /4 more lines, ctrl\+o to expand/, `提示行：${JSON.stringify(collapsed[10])}`);
	assert.ok(collapsed[10]!.includes("└"), "提示行是树的末行，挂 └");
	assert.ok(!collapsed.join("\n").includes("line-11"), "被裁的行不该出现");

	const expandedLines = definition
		.renderResult(result, { expanded: true, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);
	assert.equal(expandedLines.length, 14, `展开态全画：${JSON.stringify(expandedLines)}`);
	assert.ok(expandedLines.join("\n").includes("line-14"), "展开态含最后一行");
	assert.ok(!expandedLines.some((line: string) => line.includes("to expand")), "展开态不出提示行");
	await h.shutdown();
});

test("日志行永不折行：太长就把前面换成 …，树仍然只多一行", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("background_output")!.definition as any;
	// 真会话的日志路径（比窄窗口的正文预算长得多），背景输出本身很短
	const logPath = "/Users/bachi/.pi/agent/bg-tasks/01a18021-01d6-7772-a70f-50049cc64d61/bg_2.log";
	const result = {
		content: [{ type: "text", text: `bg_2  exited  exit=0\noffset 0 → 6\nLog: ${logPath}\n\nhello` }],
		details: { ok: true },
	};

	const lines = definition
		.renderResult(result, { expanded: false, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);

	// 折叠态（用户 2026-12-13 定）：status / Log / 空行 / 摘要行 —— offset 行不画、正文压成摘要。
	// Log 那一行**不得**折成两行（那才是这条用例的回归点）。
	assert.equal(lines.length, 4, `Log 行折行了：${JSON.stringify(lines)}`);
	assert.match(lines[1]!, /^ {2}│ Log:\u2026/, `Log 行应缩略成 Log:…：${JSON.stringify(lines[1])}`);
	assert.ok(lines[1]!.includes("bg_2.log"), `尾部路径要留着：${JSON.stringify(lines[1])}`);
	assert.ok(plain(lines[1]!).length <= 80, `缩略后不超宽：${JSON.stringify(lines[1])}`);
	assert.equal(lines[3], "  └ … (1 line, ctrl+o to expand)", `摘要行是末行：${JSON.stringify(lines[3])}`);
	// 展开态：Log 行同样不折行，且正文全画
	const expandedLines = definition
		.renderResult(result, { expanded: true, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);
	const logRow = expandedLines.find((line: string) => line.includes("Log:"))!;
	assert.match(logRow, /^ {2}[│└] Log:\u2026/, `展开态 Log 行也不折行：${JSON.stringify(logRow)}`);
	assert.ok(expandedLines.join("\n").includes("hello"), "展开态正文全画");
	await h.shutdown();
});

test("整块无底色：self 壳经 pi 真实组件渲染后不含背景 SGR（\\x1b[48）", { skip }, async () => {
	const h = await loadHarness();
	const pi = (await import(pathToFileURL(piEntry as string).href)) as {
		initTheme: (name?: string) => void;
		ToolExecutionComponent: new (
			toolName: string,
			toolCallId: string,
			args: unknown,
			options: unknown,
			toolDefinition: unknown,
			ui: { requestRender(): void },
			cwd: string,
		) => {
			markExecutionStarted: () => void;
			updateResult: (result: unknown, isPartial?: boolean) => void;
			render: (width: number) => string[];
		};
	};
	const definition = h.extension.tools.get("run_in_background")!.definition;
	pi.initTheme("dark");
	const component = new pi.ToolExecutionComponent(
		"run_in_background",
		"call-1",
		{ command: "npm test" },
		{},
		definition,
		{ requestRender() {} },
		h.projectDir,
	);
	component.markExecutionStarted();
	component.updateResult(RUN_RESULT, false);
	const raw = component.render(80);
	assert.equal(raw[0], "", "第 0 行是 pi self 模式固定的留白");
	assert.notEqual(raw[raw.length - 1]!.trim(), "", "最后一行不是空行（无下边界空行）");
	for (const line of raw) {
		assert.ok(!line.includes("\x1b[48"), `不该有背景 SGR：${JSON.stringify(line)}`);
	}
	const visible = raw.map(plain).filter((line) => line.trim() !== "");
	assert.ok(visible[0]!.startsWith("• Run in background"), `标题行顶格（圆点前无空格）：${JSON.stringify(visible[0])}`);
	assert.ok(!visible[0]!.includes("✔"), "工具块成功不打 ✔（对号只属于终态通知）");
	assert.equal(visible[0]![2], "R", `标题里 R 在列 2：${JSON.stringify(visible[0])}`);
	// 树符与标题对齐：`│` / `└` 在列 2，正好是 `Run in background` 首字母 R 的正下方
	for (const line of visible.slice(1)) {
		assert.equal(line.search(/[│└]/), 2, `树符应在列 2（与 r 对齐）：${JSON.stringify(line)}`);
	}
	await h.shutdown();
});

test("终态通知：圆点顶格 + 对号在行末 + 树形正文，无底色无下空行", { skip }, async () => {
	const h = await loadHarness();
	const renderer = h.extension.messageRenderers.get("background-task") as any;
	assert.ok(renderer, "必须注册终态通知的渲染器");

	const message = {
		customType: "background-task",
		content: "<background-task-notification>\n后台任务 bg_1 已成功结束（exit 0），运行 5s。\n完整日志：/tmp/bg_1.log\n</background-task-notification>",
		display: true,
		details: { kind: "terminal", task: { id: "bg_1", status: "exited", exitCode: 0 } },
	};
	const lines = renderer(message, { expanded: false, outputPad: 1 }, plainTheme).render(80).map(plain);

	assert.equal(lines[0], "• Background task bg_1 finished ✔", `标题行（圆点顶格、对号行末）：${JSON.stringify(lines[0])}`);
	assert.ok(!lines[0]!.includes("✓"), "旧的 ✓ 前缀已移走");
	assert.ok(!lines[0]!.includes(":"), "旧的冒号已去掉");
	// 正文挂树：包裹标签不显示，两行正文 → 一行 │ + 一行 └（无快照 → 表不画，仍闭合）
	assert.equal(lines.length, 3, `标题 + 两行正文：${JSON.stringify(lines)}`);
	assert.ok(lines[1]!.startsWith("  │ 后台任务 bg_1 已成功结束"), `首行挂 │：${JSON.stringify(lines[1])}`);
	assert.ok(lines[2]!.startsWith("  └ 完整日志"), `末行挂 └：${JSON.stringify(lines[2])}`);
	assert.ok(!lines.join("\n").includes("background-task-notification>"), "包裹标签不该显示");
	await h.shutdown();
});

test("终态通知：Full log 长路径也缩略成一行", { skip }, async () => {
	const h = await loadHarness();
	const renderer = h.extension.messageRenderers.get("background-task") as any;
	const logPath = "/Users/bachi/.pi/agent/bg-tasks/01a18021-01d6-7772-a70f-50049cc64d61/bg_2.log";
	const message = {
		customType: "background-task",
		content: `<background-task-notification>\nBackground task bg_2 finished successfully (exit 0), ran 3s.\nFull log: ${logPath}\n</background-task-notification>`,
		display: true,
		details: { kind: "terminal", task: { id: "bg_2", status: "exited", exitCode: 0 } },
	};
	const lines = renderer(message, { expanded: false, outputPad: 1 }, plainTheme).render(80).map(plain);

	// 标题 + 两行正文（末行挂 └）：Full log 行不折行，树仍然只两行
	assert.equal(lines.length, 3, `Full log 行折行了：${JSON.stringify(lines)}`);
	assert.match(lines[2]!, /^ {2}└ Full log:\u2026/, `缩略形态：${JSON.stringify(lines[2])}`);
	assert.ok(lines[2]!.endsWith("bg_2.log"), `尾部留文件名：${JSON.stringify(lines[2])}`);
	assert.ok(lines[2]!.length <= 80, `不超宽：${JSON.stringify(lines[2])}`);
	await h.shutdown();
});

test("终态通知：末尾贴任务总览表（与 run_in_background 同一张表），正文不闭合", { skip }, async () => {
	const h = await loadHarness();
	const renderer = h.extension.messageRenderers.get("background-task") as any;
	const now = 1_000_000;
	const message = {
		customType: "background-task",
		content:
			"<background-task-notification>\n后台任务 bg_3 已成功结束（exit 0），运行 8s。\n命令：echo hi\n完整日志：/tmp/bg_3.log\n</background-task-notification>",
		display: true,
		details: {
			kind: "terminal",
			task: { id: "bg_3", status: "exited", exitCode: 0 },
			tableNow: now,
			tasks: [
				{ id: "bg_1", command: "npm test", status: "exited", startedAt: now - 12_000, endedAt: now - 2_000, exitCode: 0 },
				{ id: "bg_3", command: "echo hi", status: "exited", startedAt: now - 9_000, endedAt: now - 1_000, exitCode: 0 },
			],
		},
	};
	const lines = renderer(message, { expanded: false, outputPad: 1 }, plainTheme).render(80).map(plain);

	assert.equal(lines[0], "• Background task bg_3 finished ✔", `标题行：${JSON.stringify(lines[0])}`);
	// 正文三行都不闭合（全 `│ `），`└ ` 让给表格首行
	for (let index = 1; index <= 3; index += 1) {
		assert.ok(lines[index]!.startsWith("  │ "), `第 ${index} 行正文不闭合：${JSON.stringify(lines[index])}`);
	}
	assert.ok(lines[4]!.startsWith("  └ ┌"), `表格顶边框挂 └：${JSON.stringify(lines[4])}`);
	const joined = lines.join("\n");
	assert.match(joined, /bg_1 +│ npm test +│ exit 0 +│ +10s/);
	assert.match(joined, /bg_3 +│ echo hi +│ exit 0 +│ +8s/);
	assert.ok(lines[lines.length - 1]!.startsWith("    └"), `底边框在列 4：${JSON.stringify(lines[lines.length - 1])}`);
	// 同一套几何：宽度封顶 55、左边界在列 4
	for (const line of lines.slice(4)) {
		assert.equal(line.length, 4 + 55, `表格行宽度应封顶 55：${JSON.stringify(line)}`);
	}
	await h.shutdown();
});

test("终态通知：失败 / 被 kill 也是行末 ✔（只要结束就是 ✔），但圆点与 ✔ 都变红", { skip }, async () => {
	const h = await loadHarness();
	const renderer = h.extension.messageRenderers.get("background-task") as any;
	const body = "后台任务 bg_1 已结束。";
	const failedMsg = { customType: "background-task", content: body, display: true, details: { task: { id: "bg_1", status: "exited", exitCode: 1 } } };
	const killedMsg = { customType: "background-task", content: body, display: true, details: { task: { id: "bg_2", status: "killed", signal: "SIGTERM" } } };
	const okMsg = { customType: "background-task", content: body, display: true, details: { task: { id: "bg_3", status: "exited", exitCode: 0 } } };

	// 可见文本（plainTheme）：三种结局的行末都是 ✔ —— ✔ 断言的是「结束」而非「成功」。
	assert.equal(
		plain(renderer(failedMsg, { expanded: false, outputPad: 1 }, plainTheme).render(80)[0]!),
		"• Background task bg_1 finished ✔",
		"非 0 退出也是 ✔",
	);
	assert.equal(
		plain(renderer(killedMsg, { expanded: false, outputPad: 1 }, plainTheme).render(80)[0]!),
		"• Background task bg_2 finished ✔",
		"被 kill 也是 ✔",
	);
	for (const msg of [failedMsg, killedMsg, okMsg]) {
		const line = plain(renderer(msg, { expanded: false, outputPad: 1 }, plainTheme).render(80)[0]!);
		assert.ok(!line.includes("✘"), `通知里不该出现 ✘：${JSON.stringify(line)}`);
	}

	// 色槽（paintedTheme）：失败时圆点与 ✔ **都走 error（红）** —— 成败靠颜色与正文区分。
	const failed = renderer(failedMsg, { expanded: false, outputPad: 1 }, paintedTheme).render(80);
	assert.match(failed[0]!, /error\(\u2022\)/, "失败圆点走 error 槽（红）");
	assert.match(failed[0]!, /error\(\u2714\)/, "失败时 ✔ 也走 error 槽（与点同色）");
	assert.ok(!failed[0]!.includes("success("), "失败时不该出现任何 success 槽");

	// 成功时圆点与 ✔ 都走 success（绿），标题文字走 toolTitle（与工具名同一个 Title 色）
	const ok = renderer(okMsg, { expanded: false, outputPad: 1 }, paintedTheme).render(80);
	assert.match(ok[0]!, /success\(\u2022\)/, "成功圆点走 success 槽");
	assert.match(ok[0]!, /success\(\u2714\)/, "✔ 走 success 槽");
	assert.match(ok[0]!, /toolTitle\(/, "标题文字走 toolTitle 槽");
	await h.shutdown();
});

test("正文颜色：工具块正文走 bash 输出色（皮肤 vars.bashOutput），不是 text 槽", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("background_output")!.definition as any;
	const result = { content: [{ type: "text", text: "line-1\nline-2" }], details: { ok: true } };
	const theme = skinTheme({ bashOutput: "#333333" });
	try {
		const lines = definition.renderResult(result, { expanded: false, isPartial: false }, theme, renderContext()).render(80);
		// 正文与 bash 工具调用后的输出同色：皮肤 vars.bashOutput（读文件 + pi-tui 转义）
		assert.ok(
			lines[0]!.includes(`${BASH_OUTPUT_ANSI}line-1\u001b[39m`),
			`首行正文走 vars.bashOutput 的转义：${JSON.stringify(lines[0])}`,
		);
		assert.ok(
			lines[1]!.includes(`${BASH_OUTPUT_ANSI}line-2\u001b[39m`),
			`末行正文走 vars.bashOutput 的转义：${JSON.stringify(lines[1])}`,
		);
		// 不再走 text 槽（那是改成 bash 输出色前的旧行为，也是本条的回归点）
		assert.ok(!lines.join("\n").includes("text(line-1)"), "正文不该再走 text 槽");
		// 结构符仍是 dim（用户 2026-10-25：树符从 muted 改 dim），不受正文色影响
		assert.match(lines[0]!, /#999999\(\u2502 \)/, "│ 仍单独取 dim 槽");
		assert.match(lines[1]!, /#999999\(\u2514 \)/, "└ 仍单独取 dim 槽");
	} finally {
		theme.cleanup();
	}
	await h.shutdown();
});

test("正文颜色：皮肤没定义 vars.bashOutput 时回退 toolOutput（不抛异常、不留无色的裸文本）", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("background_output")!.definition as any;
	const result = { content: [{ type: "text", text: "line-1" }], details: { ok: true } };
	const withVar = skinTheme({ bashOutput: "#333333" });
	const withoutVar = skinTheme({});
	try {
		// 有定义：vars.bashOutput 赢
		const withSlot = definition
			.renderResult(result, { expanded: false, isPartial: false }, withVar, renderContext())
			.render(80);
		assert.ok(withSlot[0]!.includes(`${BASH_OUTPUT_ANSI}line-1`), `有 vars.bashOutput 时用它：${JSON.stringify(withSlot[0])}`);

		// 无定义（内置 dark / light 与 pi-coder-catppuccin 都没这个色）：回退 toolOutput
		const withoutSlot = definition
			.renderResult(result, { expanded: false, isPartial: false }, withoutVar, renderContext())
			.render(80);
		assert.match(withoutSlot[0]!, /#222222\(line-1\)/, `无 vars.bashOutput 时回退 toolOutput：${JSON.stringify(withoutSlot[0])}`);
	} finally {
		withVar.cleanup();
		withoutVar.cleanup();
	}
	await h.shutdown();
});

test("终态通知：无底色，正文走 bash 输出色、结构符走 dim 槽", { skip }, async () => {
	const h = await loadHarness();
	const renderer = h.extension.messageRenderers.get("background-task") as any;
	const theme = skinTheme({ bashOutput: "#333333" });
	try {
		const lines = renderer(
			{
				customType: "background-task",
				content: "后台任务 bg_1 已成功结束（exit 0）。",
				display: true,
				details: { task: { id: "bg_1", status: "exited", exitCode: 0 } },
			},
			{ expanded: false, outputPad: 1 },
			theme,
		).render(80);
		// 不再套 customMessageBg：整块不该出现任何背景槽
		assert.ok(!lines.join("\n").includes("customMessageBg"), "不该再套 customMessageBg 底色");
		assert.match(lines[1]!, /#999999\(\u2514 \)/, "└ 单独取 dim 槽（树前缀含尾空格，与 plan 块同形）");
		assert.ok(
			lines[1]!.includes(`${BASH_OUTPUT_ANSI}后台任务 bg_1`),
			`正文走 vars.bashOutput（与 bash 输出正文同色）：${JSON.stringify(lines[1])}`,
		);
	} finally {
		theme.cleanup();
	}
	await h.shutdown();
});

// =============================================================================
// statusline 任务 dock（真 spawn + 真定时器）
// =============================================================================

const DOCK_KEY = "background-tasks";

/** 触发一个生命周期钩子（ctx 用 harness 里那只，dock 要靠它拿 theme / setStatus）。 */
async function fire(h: Harness, event: string): Promise<void> {
	for (const handler of h.extension.handlers.get(event) ?? []) await handler({}, {});
}

test("dock：任务启动即发布一行，含 id / 状态 / 时长 / 命令", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "sleep 30" });
	const line = h.statuses.get(DOCK_KEY);
	assert.ok(line, "启动后应当发布 dock 行");
	assert.match(line!, /bg_1/);
	assert.match(line!, /warning\(running\)/, "running 用 warning 槽");
	assert.match(line!, /accent\(bg_1\)/, "id 用 accent 槽");
	assert.match(line!, /sleep 30/);
	assert.match(line!, /^\u2699 |dim\(\u2699\)/, "行首是 ⚙ 图标");
	await h.shutdown();
});

test("dock：秒级 tick 推进运行时长", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "sleep 30" });
	const first = h.statuses.get(DOCK_KEY)!;
	assert.match(first, /0s/);
	// 真定时器：等过两个 tick，时长应当已经跳到 2s 上下
	await waitFor(() => /muted\((1|2|3)s\)/.test(h.statuses.get(DOCK_KEY) ?? ""), 6000, "时长每秒跳动");
	assert.ok(h.statusSets.length >= 2, "tick 应当重复发布过");
	await h.shutdown();
});

test("dock：终态换成 exit 文案，驻留窗口过后自动清掉", { skip }, async () => {
	// 工厂期读 env，所以必须在 loadHarness 之前设；loadHarness 负责还原。
	process.env.PI_BACKGROUND_TASKS_DOCK_LINGER_MS = "300";
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "echo dock-done" });
	await waitFor(() => h.sent.length > 0, 8000, "任务结束");
	assert.match(h.statuses.get(DOCK_KEY) ?? "", /success\(exit 0\)/, "exit 0 用 success 槽");
	// 驻留 300ms + 一个 1s tick 之内应当清键并停表
	await waitFor(() => h.statuses.get(DOCK_KEY) === undefined, 6000, "驻留窗口过后清掉 dock 行");
	const after = h.statusSets.length;
	await new Promise((resolve) => setTimeout(resolve, 1500));
	assert.equal(h.statusSets.length, after, "清掉之后不该再有秒级重绘（表已停）");
	await h.shutdown();
});

test("dock：弹窗期间停表，弹窗结束后恢复", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "sleep 30" });
	assert.ok(h.statuses.get(DOCK_KEY), "先确认 dock 在跑");

	await fire(h, "ui_prompt_start");
	const frozen = h.statusSets.length;
	await new Promise((resolve) => setTimeout(resolve, 1500));
	assert.equal(h.statusSets.length, frozen, "弹窗期间不该有任何重绘（否则会把用户的 scrollback 拽回底部）");

	await fire(h, "ui_prompt_end");
	assert.ok(h.statuses.get(DOCK_KEY), "弹窗结束后 dock 行应当立刻回来");
	await waitFor(() => h.statusSets.length > frozen + 1, 6000, "恢复后 tick 继续跑");
	await h.shutdown();
});

test("dock：session_shutdown 清键并停表", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "sleep 30" });
	assert.ok(h.statuses.get(DOCK_KEY));
	await h.shutdown();
	assert.equal(h.statuses.get(DOCK_KEY), undefined, "shutdown 应当清掉 dock 行");
	const after = h.statusSets.length;
	await new Promise((resolve) => setTimeout(resolve, 1300));
	assert.equal(h.statusSets.length, after, "shutdown 后不该再发布");
});

test("dock：PI_BACKGROUND_TASKS_DOCK=off 时一行都不发布，工具照旧", { skip }, async () => {
	process.env.PI_BACKGROUND_TASKS_DOCK = "off";
	const h = await loadHarness();
	const result = await h.tool("run_in_background", { command: "sleep 30" });
	assert.match(result.text, /Started bg_1 in the background/, "关掉 dock 不影响工具本身");
	await new Promise((resolve) => setTimeout(resolve, 1300));
	assert.equal(h.statuses.get(DOCK_KEY), undefined, "dock 关掉后不该发布任何状态");
	assert.equal(h.statusSets.length, 0, "一次 setStatus 都不该调");
	await h.shutdown();
});

test("dock：注册了 ui_prompt_start / ui_prompt_end 两个冻结钩子", { skip }, async () => {
	const h = await loadHarness();
	assert.ok(h.extension.handlers.get("ui_prompt_start")?.length, "必须注册 ui_prompt_start");
	assert.ok(h.extension.handlers.get("ui_prompt_end")?.length, "必须注册 ui_prompt_end");
	await h.shutdown();
});

test("dock：弹窗期间连事件驱动的那一下也不发布（终态通知不触发重绘）", { skip }, async () => {
	// env 还原在全局 test.after 里，前面的用例设过的值会漏到这里 —— 自己先清干净。
	delete process.env.PI_BACKGROUND_TASKS_DOCK;
	process.env.PI_BACKGROUND_TASKS_DOCK_LINGER_MS = "8000";
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "echo frozen-dock" });
	assert.ok(h.statuses.get(DOCK_KEY), "先确认 dock 在跑");

	await fire(h, "ui_prompt_start");
	const frozen = h.statusSets.length;
	// 任务在弹窗期间结束：终态回调会注入通知（那是给模型的，不是重绘），
	// 但 dock 一次都不该发布 —— 一次重绘同样会把用户的 scrollback 拽回底部。
	await waitFor(() => h.sent.length > 0, 8000, "任务在弹窗期间结束");
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.equal(h.statusSets.length, frozen, "弹窗期间一次 setStatus 都不该有");

	await fire(h, "ui_prompt_end");
	const line = h.statuses.get(DOCK_KEY);
	assert.ok(line, "弹窗一关按当前真实状态重算");
	assert.match(line!, /success\(exit 0\)/, "重算后看到的是终态，不是停在旧值");
	await h.shutdown();
});

// ── 单行 dock（第二行的结轮提示 2026-12-13 已去掉）─────────────────────────

test("dock：长跑任务在结轮前后都只有一行，不再补 `└ Task is still running`", { skip }, async () => {
	const h = await loadHarness();
	await h.tool("run_in_background", { command: "sleep 30" });
	assert.equal(h.statuses.get(DOCK_KEY)!.includes("\n"), false, "本轮进行中也只有一行");

	// 真轮次事件照前发一遍：扩展不再订阅它们，dock 不能因此多出行。
	await fire(h, "agent_start");
	await fire(h, "agent_settled");
	await waitFor(() => h.statuses.get(DOCK_KEY)?.includes("running") === true, 6000, "dock 仍在报 running");
	const value = h.statuses.get(DOCK_KEY)!;
	assert.equal(value.includes("\n"), false, "结轮后仍然只有一行");
	assert.equal(value.includes("Task is still running"), false);
	assert.equal(value.includes("\u2514"), false, "`└` 不再出现");
	await h.shutdown();
});

test("dock：不再订阅 agent_start / agent_settled（文案与轮次无关）", { skip }, async () => {
	const h = await loadHarness();
	assert.equal(h.extension.handlers.get("agent_start"), undefined, "不注册 agent_start");
	assert.equal(h.extension.handlers.get("agent_settled"), undefined, "不注册 agent_settled");
	await h.shutdown();
});

// =============================================================================
// 连续 run_in_background 折叠成一整块（用户 2026-12-13 定）
// =============================================================================

/** 触发一个带 payload 的扩展事件（ctx 用 harness 里那只）。 */
async function fireEvent(h: Harness, event: string, payload: unknown): Promise<void> {
	for (const handler of h.extension.handlers.get(event) ?? []) await handler(payload, {});
}

/**
 * 一次「会话开新的一轮」：真 pi 在任何消息之前一定先发 session_start。
 *
 * 折叠分组挂在 `globalThis` 单例上（跨会话／跨测试存活），所以每个用例都必须先走这一步
 * 把上一用例的成员表清掉，否则 id 会串到前一个用例的组里（真会话里 id 唯一，测试里不是）。
 */
async function startFreshSession(h: Harness, entries: unknown[] = []): Promise<void> {
	for (const handler of h.extension.handlers.get("session_start") ?? []) {
		await handler({ reason: "new" }, { sessionManager: { getSessionId: () => "test-session", buildContextEntries: () => entries } });
	}
}

/** 造一条 assistant 消息（content 块按顺序）。 */
function assistantMessage(...content: unknown[]) {
	return { role: "assistant", content };
}

/**
 * run_in_background 的一条结果 —— 与 `execute` 写出的形状一致：正文三行 **+ 完整表格快照**。
 *
 * `taskCount` 决定快照里有几个任务（真实执行时是当时的整张注册表），所以测「多任务折叠」
 * 时正文会被压成汇总行、表照画；传 0 可以造「没有快照」的旧形状。
 */
function runResult(id: string, taskCount = 0) {
	const startedAt = 1_000_000;
	const tasks = Array.from({ length: taskCount }, (_unused, index) => ({
		id: `bg_${index + 1}`,
		command: "sleep 2",
		status: "running" as const,
		startedAt,
		endedAt: undefined,
	}));
	return {
		content: [{ type: "text", text: `Started ${id} in the background (pid 1).\nCommand: sleep 2\nLog: /tmp/${id}.log` }],
		details: {
			ok: true,
			task: { id, status: "running" },
			...(taskCount > 0 ? { tasks, tableNow: startedAt, focusId: `bg_${taskCount}` } : {}),
		},
	};
}

test("折叠：连续起 3 个任务只剩最后一块画，标题带 (3 tasks)", { skip }, async () => {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as any;
	const h = await loadHarness();
	await startFreshSession(h);
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	pi.initTheme("dark");

	// 一条消息里连起 3 个 → 一个分组
	await fireEvent(h, "message_start", { message: assistantMessage(
		{ type: "toolCall", id: "c1", name: "run_in_background", arguments: {} },
		{ type: "toolCall", id: "c2", name: "run_in_background", arguments: {} },
		{ type: "toolCall", id: "c3", name: "run_in_background", arguments: {} },
	) });

	const mount = (id: string) => {
		const component = new pi.ToolExecutionComponent("run_in_background", id, { command: "sleep 2" }, {}, definition, { requestRender() {} }, h.projectDir);
		component.setExpanded(false);
		component.markExecutionStarted();
		component.updateResult(runResult(id, 3), false);
		return component;
	};
	// 先挂第一个（那时组里只有它），再挂后两个 —— 后两个登记时要把它挤成 0 行
	const first = mount("c1");
	const second = mount("c2");
	const third = mount("c3");

	assert.deepEqual(first.render(80), [], "第一块被折叠成 0 行（连标题也不留）");
	assert.deepEqual(second.render(80), [], "第二块也被折叠");
	const thirdLines = third.render(80).map(plain);
	assert.equal(thirdLines[0], "", "self 壳固定的首行留白");
	assert.equal(thirdLines[1], "• Run in background (3 tasks)", `标题带数量：${JSON.stringify(thirdLines[1])}`);
	// 多任务分组只留一行汇总（用户 2026-12-13 定，第二轮）：三行「已启动 / 命令 / 日志」都被表替代。
	// 有表时正文树不闭合（`└ ` 交给表格首行），所以这一行是 `│ `
	assert.equal(thirdLines[2], "  │ All 3 tasks in the background.", `正文压成一行汇总：${JSON.stringify(thirdLines[2])}`);
	assert.ok(thirdLines[3]!.includes("└ ┌"), `表格首行接过 └：${JSON.stringify(thirdLines[3])}`);
	assert.ok(!thirdLines.join("\n").includes("Started c3"), "不再显示启动三行");
	assert.ok(!thirdLines.join("\n").includes("Started c1"), "被折叠块的正文也不出现");

	// 展开态（ctrl+o）：每块各画自己的 —— 这是「看全部」的出口
	first.setExpanded(true);
	const expanded = first.render(80).map(plain);
	assert.match(expanded.join("\n"), /Started c1 in the background/, "展开态第一块画自己的正文");
	assert.match(expanded[1]!, /Run in background/, "展开态仍有标题");
	await h.shutdown();
});

test("折叠：结果陆续回来时区里逐块接力，绝不出现「只有标题、下方空白」的帧", { skip }, async () => {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as any;
	const h = await loadHarness();
	await startFreshSession(h);
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	pi.initTheme("dark");

	// 模型一口气吐完 3 个 toolCall（pi 此时已经把 3 个组件都建好了，但都还没有结果）
	await fireEvent(h, "message_start", { message: assistantMessage(
		{ type: "toolCall", id: "r1", name: "run_in_background", arguments: {} },
		{ type: "toolCall", id: "r2", name: "run_in_background", arguments: {} },
		{ type: "toolCall", id: "r3", name: "run_in_background", arguments: {} },
	) });
	const mount = (id: string) => {
		const component = new pi.ToolExecutionComponent("run_in_background", id, { command: "sleep 2" }, {}, definition, { requestRender() {} }, h.projectDir);
		component.setExpanded(false);
		component.markExecutionStarted();
		return component;
	};
	const components = ["r1", "r2", "r3"].map(mount);
	/** 区里此刻真的画出来的东西（所有块的非空行）。 */
	const visible = () =>
		components
			.flatMap((component: any) => component.render(80))
			.map(plain)
			.filter((line: string) => line.trim() !== "");

	// 结果还没到：只画一行标题（有数量），正文与表都没有 —— 但不该是整块空白。
	const before = visible();
	assert.equal(before.length, 1, `没有结果时只剩一行标题：${JSON.stringify(before)}`);
	assert.equal(before[0], "• Run in background (3 tasks)");

	// 每回来一个结果，区里就必须出现那个任务的正文 —— 这是用户报的那处观感问题的核心断言。
	for (const [index, id] of ["r1", "r2", "r3"].entries()) {
		components[index].updateResult(runResult(id, 3), false);
		const lines = visible();
		// 多任务时正文只有那一行汇总（不再搬启动三行），表随结果陆续回来逐行长起来。
		assert.ok(
			lines.some((line: string) => line === "  └ All 3 tasks in the background." || line.includes("All 3 tasks in the background.")),
			`${id} 的结果一到就要有汇总行（第 ${index + 1} 帧）：${JSON.stringify(lines)}`,
		);
		assert.ok(
			lines.some((line: string) => line.includes("(3 tasks)")),
			`数量始终在：${JSON.stringify(lines)}`,
		);
		// 同时只有一个块在画（接力，不是叠加）：任一时刻只有一份标题行。
		const titles = lines.filter((line: string) => line.includes("Run in background"));
		assert.equal(titles.length, 1, `同时只留一块在画：${JSON.stringify(titles)}`);
	}
	await h.shutdown();
});

test("折叠：单个任务也用合并格式（标题带 (1 tasks)、一行汇总、表一行）", { skip }, async () => {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as any;
	const h = await loadHarness();
	await startFreshSession(h);
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	pi.initTheme("dark");
	await fireEvent(h, "message_start", { message: assistantMessage({ type: "toolCall", id: "solo", name: "run_in_background", arguments: {} }) });

	const component = new pi.ToolExecutionComponent("run_in_background", "solo", { command: "npm test" }, {}, definition, { requestRender() {} }, h.projectDir);
	component.setExpanded(false);
	component.markExecutionStarted();
	component.updateResult(runResult("solo", 1), false);
	const lines = component.render(80).map(plain);
	assert.equal(lines[1], "• Run in background (1 tasks)", `单任务标题也带数量：${JSON.stringify(lines[1])}`);
	assert.equal(lines[2], "  │ All 1 tasks in the background.", `单任务正文压成汇总行：${JSON.stringify(lines[2])}`);
	assert.ok(lines[3]!.includes("└ ┌"), `表首行接过 └：${JSON.stringify(lines[3])}`);
	assert.match(lines.join("\n"), /→ bg_1/, "表里带焦点标记的那一行");
	assert.ok(!lines.join("\n").includes("Started solo"), "不再显示启动三行");
	assert.ok(!lines.join("\n").includes("Command:"), "不再显示 Command 行");

	// 展开态（ctrl+o）仍画完整三行
	component.setExpanded(true);
	const expanded = component.render(80).map(plain);
	assert.match(expanded.join("\n"), /Started solo in the background/, "展开态画完整正文");
	await h.shutdown();
});

test("折叠：无快照的旧单块退回旧形态，标题与正文都不变", { skip }, async () => {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as any;
	const h = await loadHarness();
	await startFreshSession(h);
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	pi.initTheme("dark");
	await fireEvent(h, "message_start", { message: assistantMessage({ type: "toolCall", id: "solo", name: "run_in_background", arguments: {} }) });

	const component = new pi.ToolExecutionComponent("run_in_background", "solo", { command: "npm test" }, {}, definition, { requestRender() {} }, h.projectDir);
	component.setExpanded(false);
	component.markExecutionStarted();
	component.updateResult(runResult("solo"), false);
	const lines = component.render(80).map(plain);
	assert.equal(lines[1], "• Run in background", `单块标题不带数量：${JSON.stringify(lines[1])}`);
	assert.ok(!lines.join("\n").includes("tasks)"), "单块没有 (N tasks)");
	await h.shutdown();
});

test("折叠：Thinking / 别的工具调用断组，但旁白不断（用户 2026-12-13 第二轮定）", { skip }, async () => {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as any;
	const h = await loadHarness();
	await startFreshSession(h);
	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	pi.initTheme("dark");

	// ① 中间隔着一段旁白 → **同一个组**（实测形状：模型每条任务前都说一句话）
	await fireEvent(h, "message_start", { message: assistantMessage(
		{ type: "toolCall", id: "n1", name: "run_in_background", arguments: {} },
		{ type: "text", text: "先起一个看看" },
		{ type: "toolCall", id: "n2", name: "run_in_background", arguments: {} },
	) });

	const mount = (id: string, mode = 2) => {
		const component = new pi.ToolExecutionComponent("run_in_background", id, { command: "sleep 2" }, {}, definition, { requestRender() {} }, h.projectDir);
		component.setExpanded(false);
		component.markExecutionStarted();
		component.updateResult(runResult(id, mode), false);
		return component;
	};
	// 两块都建好、结果都到了之后才取帧：谁画正文靠「最新已有结果」定，早取的帧是过期快照。
	const oneC = mount("n1");
	const twoC = mount("n2");
	const one = oneC.render(80).map(plain);
	const two = twoC.render(80).map(plain);
	assert.equal(one.length, 0, "旁白不断组：第一块被顶替成 0 行");
	assert.ok(two.join("\n").includes("All 2 tasks in the background."), "第二块画汇总正文");
	assert.ok(two[1].includes("(2 tasks)"), "组里两块 ⇒ 标题带数量");

	// ② 换成非空 thinking → 真的断组（断点必须在成员**之前**，因为断组按内容顺序生效）
	await fireEvent(h, "message_start", { message: assistantMessage(
		{ type: "thinking", thinking: "这两件事无关" },
		{ type: "toolCall", id: "t1", name: "run_in_background", arguments: {} },
		{ type: "toolCall", id: "t2", name: "run_in_background", arguments: {} },
	) });
	const t1a = mount("t1", 1);
	const t2a = mount("t2", 1);
	const t1 = t1a.render(80).map(plain);
	const t2 = t2a.render(80).map(plain);
	assert.equal(t1.length, 0, "Thinking 断开了上一组 ⇒ t1/t2 自成一个新组，t1 被顶替成 0 行");
	assert.ok(t2.join("\n").includes("All 2 tasks in the background."), "新组里两块，t2 画汇总正文");
	assert.ok(t2[1].includes("(2 tasks)"), "新组只有两块（不把上一组算进来）");

	// ③ 隔着别的工具调用 → 也断组
	await fireEvent(h, "message_start", { message: assistantMessage(
		{ type: "toolCall", id: "xb", name: "bash", arguments: { command: "true" } },
		{ type: "toolCall", id: "x1", name: "run_in_background", arguments: {} },
		{ type: "toolCall", id: "x2", name: "run_in_background", arguments: {} },
	) });
	const x1a = mount("x1", 1);
	const x2a = mount("x2", 1);
	const x1 = x1a.render(80).map(plain);
	const x2 = x2a.render(80).map(plain);
	assert.equal(x1.length, 0, "别的工具断组 ⇒ x1/x2 自成一个新组");
	assert.ok(x2[1].includes("(2 tasks)"), "新组只有两块");
	await h.shutdown();
});

test("折叠：连续 background_output 折成一组（标题带 (N outputs)）", { skip }, async () => {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as any;
	const h = await loadHarness();
	await startFreshSession(h);
	pi.initTheme("dark");
	// 一条消息里连着读 3 个任务的输出 → 一个 background_output 分组（用户 2026-12-15 定）
	await fireEvent(h, "message_start", { message: assistantMessage(
		{ type: "toolCall", id: "o1", name: "background_output", arguments: {} },
		{ type: "toolCall", id: "o2", name: "background_output", arguments: {} },
		{ type: "toolCall", id: "o3", name: "background_output", arguments: {} },
	) });
	const definition = h.extension.tools.get("background_output")!.definition as any;
	const mount = (id: string) => {
		const component = new pi.ToolExecutionComponent("background_output", id, { id: "bg_1" }, {}, definition, { requestRender() {} }, h.projectDir);
		component.setExpanded(false);
		component.markExecutionStarted();
		component.updateResult({ content: [{ type: "text", text: `output of ${id}` }], details: { ok: true } }, false);
		return component;
	};
	const blocks = ["o1", "o2", "o3"].map(mount);
	const renders = blocks.map((component) => component.render(80).map(plain));
	assert.deepEqual(renders[0], [], "第一个被顶替成 0 行");
	assert.deepEqual(renders[1], [], "第二个被顶替成 0 行");
	assert.ok(renders[2].join("\n").includes("output of o3"), "只留最新那块画正文");
	assert.ok(renders[2][1]!.includes("(3 outputs)"), `标题带数量：${JSON.stringify(renders[2][1])}`);
	await h.shutdown();
});

test("折叠：连续 background_kill 折成一组（标题带 (N kills)）", { skip }, async () => {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as any;
	const h = await loadHarness();
	await startFreshSession(h);
	pi.initTheme("dark");
	// 一条消息里连着杀 3 个任务 → 一个 background_kill 分组（用户 2026-12-15 定）
	await fireEvent(h, "message_start", { message: assistantMessage(
		{ type: "toolCall", id: "k1", name: "background_kill", arguments: {} },
		{ type: "toolCall", id: "k2", name: "background_kill", arguments: {} },
		{ type: "toolCall", id: "k3", name: "background_kill", arguments: {} },
	) });
	const killDef = h.extension.tools.get("background_kill")!.definition as any;
	const mountKill = (id: string) => {
		const component = new pi.ToolExecutionComponent("background_kill", id, { id: "bg_1" }, {}, killDef, { requestRender() {} }, h.projectDir);
		component.setExpanded(false);
		component.markExecutionStarted();
		component.updateResult({ content: [{ type: "text", text: `killed ${id}` }], details: { ok: true } }, false);
		return component;
	};
	const blocks = ["k1", "k2", "k3"].map(mountKill);
	const renders = blocks.map((component) => component.render(80).map(plain));
	assert.deepEqual(renders[0], [], "第一个被顶替成 0 行");
	assert.deepEqual(renders[1], [], "第二个被顶替成 0 行");
	assert.ok(renders[2].join("\n").includes("killed k3"), "只留最新那块画正文");
	assert.ok(renders[2][1]!.includes("(3 kills)"), `标题带数量：${JSON.stringify(renders[2][1])}`);
	await h.shutdown();
});

test("折叠：run_in_background 与 background_output 各自成组，不混在一起", { skip }, async () => {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as any;
	const h = await loadHarness();
	await startFreshSession(h);
	pi.initTheme("dark");
	await fireEvent(h, "message_start", { message: assistantMessage(
		{ type: "toolCall", id: "r1", name: "run_in_background", arguments: {} },
		{ type: "toolCall", id: "r2", name: "run_in_background", arguments: {} },
		{ type: "toolCall", id: "p1", name: "background_output", arguments: {} },
		{ type: "toolCall", id: "p2", name: "background_output", arguments: {} },
	) });
	const runDef = h.extension.tools.get("run_in_background")!.definition as any;
	const outDef = h.extension.tools.get("background_output")!.definition as any;
	const mountRun = (id: string) => {
		const c = new pi.ToolExecutionComponent("run_in_background", id, { command: "sleep 2" }, {}, runDef, { requestRender() {} }, h.projectDir);
		c.setExpanded(false);
		c.markExecutionStarted();
		c.updateResult(runResult(id, 2), false);
		return c;
	};
	const mountOut = (id: string) => {
		const c = new pi.ToolExecutionComponent("background_output", id, { id: "bg_1" }, {}, outDef, { requestRender() {} }, h.projectDir);
		c.setExpanded(false);
		c.markExecutionStarted();
		c.updateResult({ content: [{ type: "text", text: `output of ${id}` }], details: { ok: true } }, false);
		return c;
	};
	const r1 = mountRun("r1");
	const r2 = mountRun("r2");
	const p1 = mountOut("p1");
	const p2 = mountOut("p2");
	assert.deepEqual(r1.render(80), [], "r1 折叠到它自己那组");
	assert.ok(r2.render(80).map(plain)[1]!.includes("(2 tasks)"), "r 组只有 2 个");
	assert.deepEqual(p1.render(80), [], "p1 折叠到它自己那组");
	const p2Lines = p2.render(80).map(plain);
	assert.ok(p2Lines.join("\n").includes("output of p2"));
	assert.ok(p2Lines[1]!.includes("(2 outputs)"), `output 组只有 2 个、不混进 run 组：${JSON.stringify(p2Lines[1])}`);
	await h.shutdown();
});

test("折叠：会话开始（/resume）从会话记录重建分组", { skip }, async () => {
	const h = await loadHarness();
	await startFreshSession(h);
	// 历史里连续三个任务（跨两条消息）→ 重放后是一个 3 成员分组
	const entries = [
		{ message: { role: "user", content: [{ type: "text", text: "起三个" }] } },
		{ message: assistantMessage(
			{ type: "toolCall", id: "h1", name: "run_in_background", arguments: {} },
			{ type: "toolCall", id: "h2", name: "run_in_background", arguments: {} },
		) },
		{ message: assistantMessage({ type: "toolCall", id: "h3", name: "run_in_background", arguments: {} }) },
	];
	await startFreshSession(h, entries);

	const definition = h.extension.tools.get("run_in_background")!.definition as any;
	const ctxOf = (id: string) => ({ state: {}, isPartial: false, isError: false, toolCallId: id, invalidate: () => {} });
	const title = (id: string) => plain(definition.renderCall({}, plainTheme, ctxOf(id)).render(80)[0]!);
	// 一个结果都还没到（历史块的 renderResult 还没跑）→ 由**最新**那一块画标题，
	// 前两块折叠成 0 行。这就是「区里永远不是空的」。
	assert.deepEqual(definition.renderCall({}, plainTheme, ctxOf("h1")).render(80), [], "h1 被折叠");
	assert.deepEqual(definition.renderCall({}, plainTheme, ctxOf("h2")).render(80), [], "h2 被折叠");
	assert.equal(title("h3"), "• Run in background (3 tasks)", `历史重建后标题带数量：${JSON.stringify(title("h3"))}`);

	// 结果陆续回来（历史重建时 pi 逐块调 renderResult）→ 画区移交给**最新已有结果**的那块，
	// 被顶替的立刻折叠成 0 行。
	for (const id of ["h1", "h2", "h3"]) {
		definition.renderResult(runResult(id, 3), { expanded: false, isPartial: false }, plainTheme, ctxOf(id));
	}
	assert.deepEqual(
		definition.renderResult(runResult("h1", 3), { expanded: false, isPartial: false }, plainTheme, ctxOf("h1")).render(80),
		[],
		"全部结果都到了之后，被顶替的块是 0 行",
	);
	// 多任务分组：正文只剩一行汇总（三行「已启动 / 命令 / 日志」被表替代）
	assert.match(
		definition.renderResult(runResult("h3", 3), { expanded: false, isPartial: false }, plainTheme, ctxOf("h3")).render(80).map(plain).join("\n"),
		/All 3 tasks in the background\./,
		"最新那一块画汇总行",
	);
	await h.shutdown();
});

// =============================================================================
// 终态通知折叠成一个块（用户 2026-12-13 定）
//
// 通知到达即上屏（`pi.appendEntry`），组内非 head 的 member 渲染器返回 `undefined`（0 行），
// 只有 head 画整块。模型侧文本仍走 `sendMessage`（`display: false`）。
// =============================================================================

import {
	NOTICE_ENTRY_TYPE,
	arm as armNoticeGrouping,
	currentGroupId,
	groupMembers,
	registerNotice,
	resetForTesting as resetNoticeGroups,
	type NoticeEntryData,
} from "./notice-group.ts";

/** 造一条通知 entry data（任务快照的形状与 `taskDetails` 一致）。 */
function noticeData(group: string, head: boolean, id: string, overrides: Record<string, unknown> = {}): NoticeEntryData {
	return {
		group,
		head,
		notice: {
			task: {
				id,
				command: `cmd ${id}`,
				status: "exited",
				startedAt: 0,
				endedAt: 1000,
				exitCode: 0,
				signal: undefined,
				...overrides,
			},
			statusLine: `Background task ${id} finished successfully (exit 0), ran 1s.`,
			body: `<background-task-notification>\nBackground task ${id} finished successfully (exit 0), ran 1s.\nCommand: cmd ${id}\nFull log: /tmp/${id}.log\n</background-task-notification>`,
		},
	};
}

test("通知到达即 appendEntry（head + member），sendMessage 改 display:false", { skip }, async () => {
	const h = await loadHarness();
	resetNoticeGroups();
	armNoticeGrouping();
	h.idle = false;
	for (let i = 1; i <= 7; i++) await h.tool("run_in_background", { command: `echo t${i}` });
	await waitFor(() => h.entries.length >= 7, 8000, "7 个 entry");
	assert.equal(h.entries.length, 7, "每条通知一个 entry");
	assert.equal(h.entries.filter((e) => e.data.head).length, 1, "只有一个 head");
	assert.ok(
		h.entries.every((e) => e.customType === "background-task-notice"),
		`customType：${JSON.stringify(h.entries.map((e) => e.customType))}`,
	);
	assert.equal(new Set(h.entries.map((e) => e.data.group)).size, 1, "同一个组");
	await waitFor(() => h.sent.length > 0, 8000, "模型侧消息");
	assert.ok(
		h.sent.every((s) => s.message.display === false),
		`模型侧消息不再上屏：${JSON.stringify(h.sent.map((s) => s.message.display))}`,
	);
	await h.shutdown();
});

test("head entry 在 appendEntry 当时就能渲染（先登记、后 appendEntry）", { skip }, async () => {
	const h = await loadHarness();
	resetNoticeGroups();
	armNoticeGrouping();
	await h.tool("run_in_background", { command: "echo one", worktree: false });
	await waitFor(() => h.entries.length >= 1, 8000, "1 个 entry");
	const first = h.entryRenders[0]!;
	assert.equal(first.status, "component", "head 在 appendEntry 当场必须返回组件（返回 undefined 会被 pi 整块丢弃）");
	assert.match((first.lines ?? []).join("\n"), /Background task bg_\d+ finished/, "当场渲染出标题");

	await h.tool("run_in_background", { command: "echo two", worktree: false });
	await waitFor(() => h.entries.length >= 2, 8000, "2 个 entry");
	assert.equal(h.entryRenders[1]!.status, "undefined", "member 渲染器按设计返回 undefined");
	const renderer = h.extension.entryRenderers!.get(NOTICE_ENTRY_TYPE) as any;
	const lines = renderer({ customType: NOTICE_ENTRY_TYPE, data: h.entries[0]!.data }, { expanded: false }, plainTheme).render(80).map(plain);
	assert.match(lines.join("\n"), /bg_2/, "head 重画时包含新成员");
	await h.shutdown();
});

test("head 渲染：标题=最新 id，正文一行 status，表列本组成员且末行带 →", { skip }, async () => {
	const h = await loadHarness();
	resetNoticeGroups();
	armNoticeGrouping();
	const renderer = h.extension.entryRenderers!.get(NOTICE_ENTRY_TYPE) as any;
	assert.ok(renderer, "必须注册通知 entry 的渲染器");
	const members = ["bg_1", "bg_2", "bg_3"].map((id, index) => noticeData("g", index === 0, id));
	for (const m of members) registerNotice(m);

	const lines = renderer({ customType: NOTICE_ENTRY_TYPE, data: members[0] }, { expanded: false }, plainTheme).render(80).map(plain);
	assert.equal(lines[0], "• Background task bg_3 finished (3 tasks finished) ✔", `标题用最新 id + 数量摘要：${JSON.stringify(lines[0])}`);
	assert.match(lines[1]!, /bg_3 finished successfully/, `正文只有一行 status：${JSON.stringify(lines[1])}`);
	assert.ok(!lines.join("\n").includes("Command: cmd bg_3"), "不画 Command 行");
	assert.ok(!lines.join("\n").includes("Full log:"), "不画 Full log 行");
	assert.match(lines.join("\n"), /→ bg_3/, "最新那条带 →");
	assert.ok(!lines.join("\n").includes("├─┼"), "不画焦点分隔线");
	for (const id of ["bg_1", "bg_2", "bg_3"]) assert.ok(lines.join("\n").includes(id), `${id} 在表里`);

	// member ⇒ undefined（不是 0 行数组 —— 那是 1 个空行）
	assert.equal(renderer({ customType: NOTICE_ENTRY_TYPE, data: members[1] }, { expanded: false }, plainTheme), undefined);
	// 未登记的组 ⇒ undefined
	assert.equal(renderer({ customType: NOTICE_ENTRY_TYPE, data: noticeData("other", true, "bg_9") }, { expanded: false }, plainTheme), undefined);
	await h.shutdown();
});

test("head 同一组件实例随后续成员长行（每帧现读组状态，不缓存注册时快照）", { skip }, async () => {
	const h = await loadHarness();
	resetNoticeGroups();
	armNoticeGrouping();
	const renderer = h.extension.entryRenderers!.get(NOTICE_ENTRY_TYPE) as any;
	const head = noticeData("grow", true, "bg_1");
	registerNotice(head);
	// pi 的真实时序：head 先建组件；后续成员只 registerNotice + 追加 member entry，
	// 只会 `requestRender` 重画这个已有组件（不重建）。
	const component = renderer({ customType: NOTICE_ENTRY_TYPE, data: head }, { expanded: false }, plainTheme);
	assert.equal(component.render(80).map(plain)[0], "• Background task bg_1 finished ✔", "单成员标题逐字节不变");
	for (let i = 2; i <= 7; i++) registerNotice(noticeData("grow", false, `bg_${i}`));
	const joined = component.render(80).map(plain).join("\n");
	assert.match(joined, /Background task bg_7 finished/, "标题跟着最新成员走");
	assert.match(joined, /\(7 tasks finished\)/, `标题带数量摘要：${joined}`);
	assert.match(joined, /bg_7 finished successfully/, "正文用最新那行 status");
	for (let i = 1; i <= 7; i++) assert.ok(joined.includes(`bg_${i}`), `bg_${i} 在组表里`);
	assert.match(joined, /→ bg_7/, "最新成员带 →");

	// 第 8 条：组表上限 7、最旧一条被折叠成 `…+N tasks` 行
	registerNotice(noticeData("grow", false, "bg_8"));
	const eight = component.render(80).map(plain).join("\n");
	assert.match(eight, /→ bg_8/, "最新成员换成 bg_8");
	assert.match(eight, /…\+1 tasks/, `超 7 条折叠行：${eight}`);
	assert.ok(!/\bbg_1\b/.test(eight.replace(/…\+1 tasks/, "")), "最早那条不再占一行");
	await h.shutdown();
});

test("head 展开态：画出本组每个成员的完整正文", { skip }, async () => {
	const h = await loadHarness();
	resetNoticeGroups();
	armNoticeGrouping();
	const renderer = h.extension.entryRenderers!.get(NOTICE_ENTRY_TYPE) as any;
	const members = ["bg_1", "bg_2"].map((id, index) => noticeData("g2", index === 0, id));
	for (const m of members) registerNotice(m);
	const lines = renderer({ customType: NOTICE_ENTRY_TYPE, data: members[0] }, { expanded: true }, plainTheme).render(80).map(plain);
	const joined = lines.join("\n");
	assert.match(joined, /Command: cmd bg_1/, "展开态画 bg_1 的完整正文");
	assert.match(joined, /Command: cmd bg_2/, "展开态画 bg_2 的完整正文");
	assert.ok(!joined.includes("background-task-notification>"), "包裹标签不显示");
	await h.shutdown();
});

test("断组：user 消息封口；工具调用 / thinking 不断", { skip }, async () => {
	const h = await loadHarness();
	resetNoticeGroups();
	armNoticeGrouping();
	const first = currentGroupId();
	// 工具调用与 thinking 都不该换组
	await fireEvent(h, "tool_call", { toolName: "bash", toolCallId: "t1" });
	await fireEvent(h, "message_end", { message: { role: "assistant", content: [{ type: "thinking", thinking: "想一想" }] } });
	assert.equal(currentGroupId(), first, "工具调用 / thinking 不断组");
	// user 消息封口
	await fireEvent(h, "message_end", { message: { role: "user", content: [{ type: "text", text: "下一轮" }] } });
	assert.notEqual(currentGroupId(), first, "user 消息断组");
	await h.shutdown();
});

test("旧 display:true 的 custom_message 仍由 message renderer 画（历史重放不变）", { skip }, async () => {
	const h = await loadHarness();
	const renderer = h.extension.messageRenderers.get("background-task") as any;
	assert.ok(renderer, "message renderer 必须保留");
	const message = {
		customType: "background-task",
		content: "<background-task-notification>\nBackground task bg_1 finished successfully (exit 0), ran 5s.\nFull log: /tmp/bg_1.log\n</background-task-notification>",
		display: true,
		details: { kind: "terminal", task: { id: "bg_1", status: "exited", exitCode: 0 } },
	};
	const lines = renderer(message, { expanded: false, outputPad: 1 }, plainTheme).render(80).map(plain);
	assert.equal(lines[0], "• Background task bg_1 finished ✔", `历史标题不变：${JSON.stringify(lines[0])}`);
	assert.ok(lines[1]!.startsWith("  │ Background task bg_1"), `历史正文不变：${JSON.stringify(lines[1])}`);
	await h.shutdown();
});

// =============================================================================
// background_output 折叠态摘要化（用户 2026-12-13 定）
//
// 折叠态只留 status + WARNING + `Log:` 三行 header，正文压成一行
// `… (N lines, ctrl+o to expand)` 或 `(no new output)`。展开态全正文。
// =============================================================================

test("background_output 折叠态：status + Log + 空行 + 摘要行；展开态全正文", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("background_output")!.definition as any;
	const body = Array.from({ length: 12 }, (_u, i) => `line-${i + 1}`).join("\n");
	const result = {
		content: [{ type: "text", text: `bg_7  exited  exit=0\noffset 0 → 325\nLog: /tmp/bg_7.log\n\n${body}` }],
		details: { ok: true },
	};
	const lines = definition
		.renderResult(result, { expanded: false, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);
	assert.equal(lines.length, 4, `status / Log / 空行 / 摘要：${JSON.stringify(lines)}`);
	assert.ok(!lines.join("\n").includes("offset"), "offset 行不画");
	assert.match(lines[3]!, /^ {2}└ … \(12 lines, ctrl\+o to expand\)$/, `摘要行是末行：${JSON.stringify(lines[3])}`);
	assert.ok(!lines.join("\n").includes("line-1"), "折叠态不画正文");

	const expandedLines = definition
		.renderResult(result, { expanded: true, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);
	assert.ok(expandedLines.join("\n").includes("line-12"), "展开态全正文");
	await h.shutdown();
});

test("background_output 无新输出 → (no new output)", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("background_output")!.definition as any;
	for (const text of ["bg_7  exited  exit=0\noffset 0 → 0\nLog: /tmp/bg_7.log\n\n(no new output)", "bg_7  exited  exit=0\nLog: /tmp/bg_7.log\n\n"]) {
		const lines = definition
			.renderResult({ content: [{ type: "text", text }], details: { ok: true } }, { expanded: false, isPartial: false }, plainTheme, renderContext())
			.render(80)
			.map(plain);
		assert.equal(lines[lines.length - 1], "  └ (no new output)", `末行：${JSON.stringify(lines)}`);
	}
	await h.shutdown();
});

test("background_output 带 WARNING 行保留在折叠态", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("background_output")!.definition as any;
	const result = {
		content: [
			{
				type: "text",
				text: "bg_1  exited  exit=0\noffset 0 → 20\nLog: /tmp/bg_1.log\nWARNING: exit 0, but the output reports failures:\n  1 failed\n\n1 failed\n12 passed",
			},
		],
		details: { ok: true },
	};
	const lines = definition
		.renderResult(result, { expanded: false, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);
	const joined = lines.join("\n");
	assert.match(joined, /WARNING: exit 0, but the output reports failures:/, `WARNING 行要留着：${joined}`);
	assert.match(joined, /1 failed/, "矛盾行要留着");
	assert.match(lines[lines.length - 1]!, /└ … \(2 lines, ctrl\+o to expand\)/, `正文仍压成摘要：${JSON.stringify(lines)}`);
	await h.shutdown();
});

test("background_output 没有空行分隔 → 退回 10 行预览", { skip }, async () => {
	const h = await loadHarness();
	const definition = h.extension.tools.get("background_output")!.definition as any;
	const many = Array.from({ length: 14 }, (_u, i) => `line-${i + 1}`).join("\n");
	const lines = definition
		.renderResult({ content: [{ type: "text", text: many }], details: { ok: true } }, { expanded: false, isPartial: false }, plainTheme, renderContext())
		.render(80)
		.map(plain);
	assert.equal(lines.length, 11, `10 行正文 + 1 行提示：${JSON.stringify(lines)}`);
	assert.match(lines[10]!, /4 more lines, ctrl\+o to expand/, "退回旧提示");
	await h.shutdown();
});

test("无 UI 模式（pi -p / rpc）不写只给屏幕看的 entry，但模型侧通知照发", { skip }, async () => {
	const h = await loadHarness();
	resetNoticeGroups();
	armNoticeGrouping();
	h.hasUI = false;
	await h.tool("run_in_background", { command: "echo headless" });
	await waitFor(() => h.sent.length > 0, 8000, "模型侧通知");
	assert.equal(h.entries.length, 0, "没有屏幕就不该写 entry");
	assert.match(h.sent[0].message.content, /headless/, "模型侧通知照发");
	await h.shutdown();
});

// =============================================================================
// 后台工作探测（working-indicator 的回合结束符用它判断「这轮真做完了吗」）
// =============================================================================

/** 走 background-tasks 的进程内 RPC 问一次「还有会触发后续回合的后台工作吗」。 */
async function probeBackgroundPending(
	bus: TestBusLike,
	timeoutMs = 1000,
): Promise<{ replied: boolean; pending?: boolean }> {
	const requestId = `probe-test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
	return new Promise((resolve) => {
		let settled = false;
		let off: (() => void) | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (value: { replied: boolean; pending?: boolean }) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			try {
				off?.();
			} catch {
				// 退订失败无所谓
			}
			resolve(value);
		};
		timer = setTimeout(() => finish({ replied: false }), timeoutMs);
		off = bus.on(`background-tasks:rpc:v1:reply:${requestId}`, (data) => {
			const reply = data as { success?: unknown; data?: { pending?: unknown } } | undefined;
			finish({ replied: true, pending: reply?.success === true && reply?.data?.pending === true });
		});
		bus.emit("background-tasks:rpc:v1:request", { version: 1, requestId, method: "status", params: {} });
	});
}

test("后台工作探测：没有任务时应答 pending=false", { skip }, async () => {
	const h = await loadHarness();
	const result = await probeBackgroundPending(h.bus);
	assert.equal(result.replied, true, "扩展应答应答 status 探测（不是超时）");
	assert.equal(result.pending, false, "空闲时不应阻塞回合结束符");
	await h.shutdown();
});

test("后台工作探测：运行中的任务 pending=true，通知投递后恢复 false", { skip }, async () => {
	const h = await loadHarness();
	h.idle = true;
	await h.tool("run_in_background", { command: "sleep 0.4", worktree: false });
	const running = await probeBackgroundPending(h.bus);
	assert.equal(running.replied, true, "运行中也应该立即应答");
	assert.equal(running.pending, true, "任务还在跑 → 还有后台工作");

	await waitFor(() => h.sent.length > 0, 8000, "终态通知被注入");
	const after = await probeBackgroundPending(h.bus);
	assert.equal(after.replied, true);
	assert.equal(after.pending, false, "终态通知投递完后 pending 应恢复 false");
	await h.shutdown();
});
