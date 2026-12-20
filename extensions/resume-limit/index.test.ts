/**
 * Tests for index.ts — 端到端：用 pi 自己的扩展加载器真的加载本扩展，再调 pi 自己的
 * `SessionManager.list` / `listAll` 验证包装行为。
 *
 * Run with:  node --test clients/pi/extensions/resume-limit/index.test.ts
 *
 * 为什么非得绕这一圈：这个特性的风险是「包装打在另一个 SessionManager 类上」——
 * `pi` 命令跑的是 `dist/bundle/cli.js`，pi 的类内联在 chunk 里，而扩展 import 到的是扩展
 * 加载器 virtualModules 给的那一份。只有真过一遍 pi 的加载器，才能证明这两者是同一个类。
 * `limit.test.ts` 覆盖纯逻辑。
 *
 * 找不到本机 pi 的库入口就整体 skip（不假装通过）。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const EXTENSION_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.ts");
const SKIP = "找不到本机 pi 的库入口（装过 pi 才有）";

/** 见 session-list-bg/index.test.ts 的说明：从 pi shim 反查真安装位置，最后退 ~/.pi/agent/npm。 */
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
			// 不是符号链接 / 不存在：看下面的 shim 脚本
		}
		try {
			const match = /^# cmd-shim-target=(.+)$/m.exec(fs.readFileSync(shimPath, "utf8"));
			if (match?.[1]) candidates.push(path.join(path.dirname(match[1].trim()), "index.js"));
		} catch {
			// 读不到这个 shim：跳过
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
const skip = piEntry === undefined ? SKIP : false;

interface SessionInfo {
	path: string;
	id: string;
	cwd: string;
	name?: string;
	parentSessionPath?: string;
	created: Date;
	modified: Date;
	messageCount: number;
	firstMessage: string;
	allMessagesText: string;
}

interface SessionManagerLike {
	list(cwd: string, sessionDir?: string, onProgress?: (loaded: number, total: number, partial?: SessionInfo[]) => void, signal?: AbortSignal): Promise<SessionInfo[]>;
	listAll(onProgress?: (loaded: number, total: number, partial?: SessionInfo[]) => void, signal?: AbortSignal): Promise<SessionInfo[]>;
	listAll(sessionDir?: string, onProgress?: (loaded: number, total: number, partial?: SessionInfo[]) => void, signal?: AbortSignal): Promise<SessionInfo[]>;
}

interface LoadedExtension {
	handlers: Map<string, Array<(event: unknown, ctx: unknown) => unknown>>;
	commands: Map<string, unknown>;
}

interface PiApi {
	discoverAndLoadExtensions: (
		configuredPaths: string[],
		cwd: string,
		agentDir?: string,
		eventBus?: unknown,
	) => Promise<{ extensions: LoadedExtension[]; errors: Array<{ path: string; error: string }> }>;
	createEventBus: () => unknown;
	SessionManager: SessionManagerLike & { create(cwd: string): { getSessionDir(): string } };
	getAgentDir: () => string;
}

let pi: PiApi | undefined;
if (piEntry !== undefined) {
	pi = (await import(pathToFileURL(piEntry).href)) as PiApi;
}

function makeWorkspace(): { root: string; agentDir: string; projectDir: string; cleanup: () => void } {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-rl-ws-"));
	const agentDir = path.join(root, "agent");
	const projectDir = path.join(root, "project");
	fs.mkdirSync(agentDir);
	fs.mkdirSync(projectDir);
	return { root, agentDir, projectDir, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** 写一个最小可被 `buildSessionInfo` 认出的小会话文件（header + 一条 user 消息，可带命名）。 */
function writeSession(dir: string, id: string, cwd: string, timestamp: string, name?: string): string {
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, `${timestamp.replace(/[:.]/g, "-")}_${id}.jsonl`);
	const lines = [
		JSON.stringify({ type: "session", version: 3, id, timestamp, cwd }),
		...(name === undefined
			? []
			: [JSON.stringify({ type: "session_info", id: `s-${id}`, parentId: null, timestamp, name })]),
		JSON.stringify({
			type: "message",
			id: `m-${id}`,
			parentId: null,
			timestamp,
			message: { role: "user", content: `hello ${id}` },
		}),
	];
	fs.writeFileSync(file, `${lines.join("\n")}\n`);
	return file;
}

/** 用 pi 自己的加载器加载本扩展（`./limit.ts` 的 import 也一起验证）。 */
async function loadExtension(workspace: { agentDir: string; projectDir: string }): Promise<void> {
	assert.ok(pi);
	const loaded = await pi.discoverAndLoadExtensions(
		[EXTENSION_PATH],
		workspace.projectDir,
		workspace.agentDir,
		pi.createEventBus(),
	);
	assert.deepEqual(loaded.errors, [], "pi 的扩展加载器不应该报错");
	assert.equal(loaded.extensions.length, 1);
}

/** 在改动 env 的测试里把 pi 的 SessionManager 恢复原样（模块求值时已包了一层）。 */
function restoreSessionManager(original: PiApi["SessionManager"]): void {
	assert.ok(pi);
	pi.SessionManager.list = original.list;
	pi.SessionManager.listAll = original.listAll;
}

test("扩展能被 pi 的加载器加载（补丁在模块求值时装好，不需要事件）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const original = pi!.SessionManager.list;
		const loaded = await pi!.discoverAndLoadExtensions(
			[EXTENSION_PATH],
			workspace.projectDir,
			workspace.agentDir,
			pi!.createEventBus(),
		);
		assert.deepEqual(loaded.errors, [], "pi 的扩展加载器不应该报错");
		assert.equal(loaded.extensions.length, 1);
		assert.equal(loaded.extensions[0]?.handlers.size, 0, "本扩展不注册事件");
		assert.notEqual(pi!.SessionManager.list, original, "list 已被包");
	} finally {
		workspace.cleanup();
		// 恢复原始静态方法，避免影响别的用例（它们各自再包）
		restoreSessionManager(piOriginal);
	}
});

// 在第一个 test 之前抓一份原函数，供 finally 恢复
const piOriginal = pi ? { list: pi.SessionManager.list, listAll: pi.SessionManager.listAll } : (undefined as unknown as PiApi["SessionManager"]);

test("自定义 sessionDir：150 个文件只返回 100 条、路径都指回原文件", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		process.env.PI_CODING_AGENT_DIR = workspace.agentDir;
		process.env.PI_RESUME_LIMIT = "100";
		const sessionDir = path.join(workspace.agentDir, "custom-sessions");
		const cwd = workspace.projectDir;
		const files: string[] = [];
		for (let i = 0; i < 150; i++) {
			const timestamp = new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString().replace(/\.\d{3}Z$/, "000Z");
			files.push(writeSession(sessionDir, `id-${String(i).padStart(3, "0")}`, cwd, timestamp, i === 149 ? "Named" : undefined));
		}
		const newest = files[files.length - 1]!;

		await loadExtension(workspace);
		const sessions = await pi!.SessionManager.list(cwd, sessionDir);

		assert.equal(sessions.length, 100);
		assert.equal(sessions[0]?.path, newest, "第一条是最新的");
		for (const session of sessions) {
			assert.ok(session.path.startsWith(sessionDir), `路径应指回原文件：${session.path}`);
			assert.equal(fs.existsSync(session.path), true);
			assert.ok(session.id.startsWith("id-"));
			assert.equal(session.cwd, cwd);
			assert.ok(session.modified instanceof Date);
			assert.equal(typeof session.messageCount, "number");
			assert.equal(typeof session.firstMessage, "string");
			assert.equal(typeof session.allMessagesText, "string");
		}
		assert.equal(sessions[0]?.name, "Named", "session_info 的名字带回来了");
	} finally {
		workspace.cleanup();
		restoreSessionManager(piOriginal);
	}
});

test("PI_RESUME_LIMIT=5 时只返回 5 条；off 时返回全部 150", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	const sessionDir = path.join(workspace.agentDir, "custom-sessions");
	const cwd = workspace.projectDir;
	try {
		for (let i = 0; i < 150; i++) {
			const timestamp = new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString().replace(/\.\d{3}Z$/, "000Z");
			writeSession(sessionDir, `id-${String(i).padStart(3, "0")}`, cwd, timestamp);
		}

		process.env.PI_CODING_AGENT_DIR = workspace.agentDir;
		process.env.PI_RESUME_LIMIT = "5";
		await loadExtension(workspace);
		const five = await pi!.SessionManager.list(cwd, sessionDir);
		assert.equal(five.length, 5);

		// off：重新求值模块时槽位存在 → 恢复原版
		restoreSessionManager(piOriginal);
		process.env.PI_RESUME_LIMIT = "off";
		await loadExtension(workspace);
		const all = await pi!.SessionManager.list(cwd, sessionDir);
		assert.equal(all.length, 150);
	} finally {
		delete process.env.PI_RESUME_LIMIT;
		workspace.cleanup();
		restoreSessionManager(piOriginal);
	}
});

test("默认目录视图：不过滤 cwd（cwd 不匹配 / 空 cwd 的会话也返回）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		process.env.PI_CODING_AGENT_DIR = workspace.agentDir;
		process.env.PI_RESUME_LIMIT = "100";
		const cwd = workspace.projectDir;
		const defaultDir = pi!.SessionManager.create(cwd).getSessionDir();
		writeSession(defaultDir, "match", cwd, "2026-12-20T01-00-00-000Z");
		writeSession(defaultDir, "other", "/other/project", "2026-12-20T02-00-00-000Z");
		writeSession(defaultDir, "empty", "", "2026-12-20T03-00-00-000Z");

		await loadExtension(workspace);
		const sessions = await pi!.SessionManager.list(cwd, undefined);

		assert.deepEqual(sessions.map((session) => session.id).sort(), ["empty", "match", "other"]);
		for (const session of sessions) {
			assert.ok(session.path.startsWith(defaultDir), `路径应指回默认目录：${session.path}`);
		}
	} finally {
		workspace.cleanup();
		restoreSessionManager(piOriginal);
	}
});

test("onProgress 的 partial 里路径是原路径（不是 <tmp>/…）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		process.env.PI_CODING_AGENT_DIR = workspace.agentDir;
		process.env.PI_RESUME_LIMIT = "5";
		const cwd = workspace.projectDir;
		const sessionDir = path.join(workspace.agentDir, "custom-sessions");
		for (let i = 0; i < 10; i++) {
			const timestamp = new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString().replace(/\.\d{3}Z$/, "000Z");
			writeSession(sessionDir, `id-${i}`, cwd, timestamp);
		}

		const created = new Set(fs.readdirSync(sessionDir).map((name) => path.join(sessionDir, name)));
		await loadExtension(workspace);
		const partials: string[] = [];
		await pi!.SessionManager.list(cwd, sessionDir, (loaded, total, partial) => {
			assert.equal(total, 5, "total 是截取后的 N");
			if (partial) partials.push(...partial.map((session) => session.path));
		});
		assert.ok(partials.length > 0, "应该收到至少一次 partial");
		for (const value of partials) {
			assert.ok(value.startsWith(sessionDir), `partial 路径应是原路径：${value}`);
			assert.ok(created.has(value), `partial 路径应是原文件：${value}`);
		}
	} finally {
		workspace.cleanup();
		restoreSessionManager(piOriginal);
	}
});

test("listAll：默认视图跨目录按 mtime 取前 N，两个重载形状都认", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		process.env.PI_CODING_AGENT_DIR = workspace.agentDir;
		process.env.PI_RESUME_LIMIT = "5";
		const sessionsRoot = path.join(workspace.agentDir, "sessions");
		const cwdA = path.join(workspace.projectDir, "a");
		const cwdB = path.join(workspace.projectDir, "b");
		// 两个项目目录各有文件，mtime 显式设成不同值（写入顺序不代表 mtime 大小）
		const dirA = path.join(sessionsRoot, "--a--");
		const dirB = path.join(sessionsRoot, "--b--");
		const newest = writeSession(dirA, "newest", cwdA, "2026-12-20T09-00-00-000Z");
		for (let i = 0; i < 6; i++) {
			const file = writeSession(dirB, `old-${i}`, cwdB, `2026-12-01T0${i}-00-00-000Z`);
			fs.utimesSync(file, 1_700_000_000 + i, 1_700_000_000 + i);
		}
		const mid = writeSession(dirA, "mid", cwdA, "2026-12-10T00-00-00-000Z");
		fs.utimesSync(mid, 1_700_010_000, 1_700_010_000);
		fs.utimesSync(newest, 1_700_020_000, 1_700_020_000);

		await loadExtension(workspace);
		const byDefault = await pi!.SessionManager.listAll();
		assert.equal(byDefault.length, 5);
		assert.equal(byDefault[0]?.id, "newest");
		assert.ok(byDefault.some((session) => session.path === newest));

		// 第二个重载：显式目录
		const custom = path.join(workspace.agentDir, "custom-sessions");
		writeSession(custom, "c1", cwdA, "2026-12-20T10-00-00-000Z");
		writeSession(custom, "c2", cwdA, "2026-12-20T11-00-00-000Z");
		const explicit = await pi!.SessionManager.listAll(custom);
		assert.deepEqual(explicit.map((session) => session.id).sort(), ["c1", "c2"]);
		for (const session of explicit) assert.ok(session.path.startsWith(custom));
	} finally {
		workspace.cleanup();
		restoreSessionManager(piOriginal);
	}
});

test("幂等：同一进程求值两次内层原版只被调一次，不叠 wrapper；off 恢复原版", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		process.env.PI_CODING_AGENT_DIR = workspace.agentDir;
		process.env.PI_RESUME_LIMIT = "50";
		const cwd = workspace.projectDir;
		const sessionDir = path.join(workspace.agentDir, "custom-sessions");
		writeSession(sessionDir, "a", cwd, "2026-12-20T01-00-00-000Z");

		// 清掉前面用例留下的槽位，从干净状态起算
		delete (pi!.SessionManager as unknown as Record<symbol, unknown>)[
			Symbol.for("litellm-any.pi-resume-limit.state")
		];
		let calls = 0;
		const original = pi!.SessionManager.list;
		const counted: typeof original = (...args) => {
			calls++;
			return original(...args);
		};
		pi!.SessionManager.list = counted;

		await loadExtension(workspace);
		await loadExtension(workspace);
		const wrapped = pi!.SessionManager.list;

		await wrapped(cwd, sessionDir);
		assert.equal(calls, 1, "内层原版只被调一次（没有叠 wrapper）");

		process.env.PI_RESUME_LIMIT = "off";
		await loadExtension(workspace);
		assert.equal(pi!.SessionManager.list, counted, "off 时恢复原版（槽位里的原始函数）");
		restoreSessionManager(piOriginal);
	} finally {
		workspace.cleanup();
	}
});

test("并发：同时调 list 与 listAll 各用各的临时目录、结束后都清掉", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		process.env.PI_CODING_AGENT_DIR = workspace.agentDir;
		process.env.PI_RESUME_LIMIT = "10";
		const cwd = workspace.projectDir;
		const sessionDir = path.join(workspace.agentDir, "custom-sessions");
		for (let i = 0; i < 20; i++) {
			const timestamp = new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString().replace(/\.\d{3}Z$/, "000Z");
			writeSession(sessionDir, `id-${i}`, cwd, timestamp);
		}
		await loadExtension(workspace);

		const before = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(`pi-resume-limit-${process.pid}-`));
		const [listResult, allResult] = await Promise.all([
			pi!.SessionManager.list(cwd, sessionDir),
			pi!.SessionManager.listAll(sessionDir),
		]);
		assert.equal(listResult.length, 10);
		assert.equal(allResult.length, 10);
		const after = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(`pi-resume-limit-${process.pid}-`));
		assert.deepEqual(after, before, "临时目录都已清理");
	} finally {
		workspace.cleanup();
		restoreSessionManager(piOriginal);
	}
});

test("目录不存在 / 读不到：退回原版（返回 []而不抛）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		process.env.PI_CODING_AGENT_DIR = workspace.agentDir;
		process.env.PI_RESUME_LIMIT = "10";
		await loadExtension(workspace);
		const missing = path.join(workspace.agentDir, "does-not-exist");
		assert.deepEqual(await pi!.SessionManager.list(workspace.projectDir, missing), []);
		assert.deepEqual(
			await pi!.SessionManager.list(workspace.projectDir, undefined),
			[],
			"默认目录不存在时也不抛（原版会 mkdir 后返回 []）",
		);
	} finally {
		workspace.cleanup();
		restoreSessionManager(piOriginal);
	}
});

test("listAll(onProgress) 重载形状：onProgress 真被调到，total 是 N", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		process.env.PI_CODING_AGENT_DIR = workspace.agentDir;
		process.env.PI_RESUME_LIMIT = "2";
		const sessionsRoot = path.join(workspace.agentDir, "sessions", "--a--");
		for (let i = 0; i < 4; i++) {
			writeSession(sessionsRoot, `id-${i}`, workspace.projectDir, `2026-12-20T0${i}-00-00-000Z`);
		}
		const calls: Array<{ total: number; paths: string[] }> = [];
		await loadExtension(workspace);
		const result = await pi!.SessionManager.listAll((_loaded, total, partial) => {
			calls.push({ total, paths: (partial ?? []).map((session) => session.path) });
		});
		assert.equal(result.length, 2);
		assert.ok(calls.length > 0, "onProgress 应该被调到（只有 onProgress 的重载）");
		assert.equal(calls[0]?.total, 2, "total 是截取后的 N");
		for (const call of calls) {
			for (const value of call.paths) assert.ok(value.startsWith(sessionsRoot), `partial 路径应是原路径：${value}`);
		}
	} finally {
		workspace.cleanup();
		restoreSessionManager(piOriginal);
	}
});

test("碰撞：跨目录同名 .jsonl 仍截断到 N，且路径指回各自原文件", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		process.env.PI_CODING_AGENT_DIR = workspace.agentDir;
		process.env.PI_RESUME_LIMIT = "2";
		const sessionsRoot = path.join(workspace.agentDir, "sessions");
		const same = "2026-12-20T01-00-00-000Z_same.jsonl";
		const originals: string[] = [];
		const sessionTs = (id: string): string => `2026-12-20T0${id.charCodeAt(0) - 94}-00-00.000Z`;
		for (const [dir, id, mtime] of [
			[path.join(sessionsRoot, "--a--"), "a", 1000],
			[path.join(sessionsRoot, "--b--"), "b", 2000],
			[path.join(sessionsRoot, "--c--"), "c", 3000],
		] as const) {
			fs.mkdirSync(dir, { recursive: true });
			const file = path.join(dir, same);
			originals.push(file);
			const ts = sessionTs(id);
			fs.writeFileSync(
				file,
				`${JSON.stringify({ type: "session", version: 3, id, timestamp: ts, cwd: "/x" })}\n` +
					`${JSON.stringify({ type: "message", id: `m-${id}`, parentId: null, timestamp: ts, message: { role: "user", content: "hi" } })}\n`,
			);
			fs.utimesSync(file, mtime, mtime);
		}
		const newest = originals[2]!;
		const second = originals[1]!;
		await loadExtension(workspace);
		const result = await pi!.SessionManager.listAll();
		assert.equal(result.length, 2, "跨目录同名也必须截断到 2（不能靠退回全量）");
		assert.deepEqual(result.map((session) => session.path), [newest, second], "按 mtime 最新优先、路径指回原文件");
		assert.deepEqual(result.map((session) => session.id), ["c", "b"]);
	} finally {
		workspace.cleanup();
		restoreSessionManager(piOriginal);
	}
});
