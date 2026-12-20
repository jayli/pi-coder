/**
 * edit-guard 接线层（index.ts）的单测：用极简假 `pi` 收集它注册的处理器，再直接调用。
 * 真 pi 加载器验证在文件末尾（找不到本机 pi 库入口时那一段 skip）。
 *
 *   node --test clients/pi/extensions/edit-guard/index.test.ts
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import editGuard from "./index.ts";

type Fn = (...args: any[]) => any;

function load(env: Record<string, string | undefined> = {}) {
	const saved: Record<string, string | undefined> = {};
	for (const k of Object.keys(env)) {
		saved[k] = process.env[k];
		if (env[k] === undefined) delete process.env[k];
		else process.env[k] = env[k];
	}
	const handlers = new Map<string, Fn[]>();
	const pi = {
		on: (event: string, handler: Fn) => {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
	};
	try {
		editGuard(pi as never);
	} finally {
		for (const k of Object.keys(saved)) {
			if (saved[k] === undefined) delete process.env[k];
			else process.env[k] = saved[k];
		}
	}
	const fire = async (event: string, payload: unknown, ctx?: unknown) => {
		let out: unknown;
		for (const h of handlers.get(event) ?? []) {
			const r = await h(payload, ctx ?? { cwd: "/cwd" });
			if (r !== undefined) out = r;
		}
		return out as any;
	};
	return { handlers, fire };
}

const toc = (id: string, name: string, args: unknown) => ({
	role: "assistant",
	content: [{ type: "toolCall", id, name, arguments: args }],
});
const result = (toolCallId: string, toolName: string, content: unknown, isError = false) => ({
	role: "toolResult",
	toolCallId,
	toolName,
	content,
	isError,
});
const entry = (message: unknown) => ({ type: "message", message });
const ctxOf = (entries: unknown[], cwd = "/cwd") => ({
	cwd,
	sessionManager: { buildContextEntries: () => entries },
});

// =============================================================================
// 守卫：tool_call
// =============================================================================

test("注册 tool_call / tool_result / session_start / session_tree", () => {
	const { handlers } = load();
	assert.deepEqual([...handlers.keys()].sort(), ["session_start", "session_tree", "tool_call", "tool_result"]);
});

test("PI_EDIT_GUARD=off → 什么都不注册", () => {
	for (const v of ["off", "OFF", " Off "]) {
		const { handlers } = load({ PI_EDIT_GUARD: v });
		assert.equal(handlers.size, 0, v);
	}
});

test("tool_call：未见过的文件 + 有锚点 → block，提示含路径与 read", async () => {
	const { fire } = load({ PI_EDIT_GUARD: undefined });
	await fire("session_start", { type: "session_start", reason: "startup" }, ctxOf([]));
	const r = await fire("tool_call", {
		type: "tool_call",
		toolName: "edit",
		input: { path: "src/a.ts", edits: [{ oldText: "const neverSeenIdentifier = 1;", newText: "x" }] },
	});
	assert.equal(r?.block, true);
	assert.match(r.reason, /read/);
	assert.match(r.reason, /src\/a\.ts/);
});

test("tool_call：read 成功过的文件 → 放行", async () => {
	const { fire } = load({ PI_EDIT_GUARD: undefined });
	const ctx = ctxOf([entry(toc("c1", "read", { path: "/cwd/src/a.ts" })), entry(result("c1", "read", [{ type: "text", text: "..." }]))]);
	await fire("session_start", { type: "session_start", reason: "startup" }, ctx);
	const r = await fire(
		"tool_call",
		{ type: "tool_call", toolName: "edit", input: { path: "src/a.ts", edits: [{ oldText: "const neverSeenIdentifier = 1;", newText: "x" }] } },
		ctx,
	);
	assert.equal(r, undefined);
});

test("tool_call：bash 输出里出现过锚点 → 放行", async () => {
	const { fire } = load({ PI_EDIT_GUARD: undefined });
	const ctx = ctxOf([
		entry(toc("b1", "bash", { command: "cat src/a.ts" })),
		entry(result("b1", "bash", [{ type: "text", text: "  const seenInBashOutput = 1;\n" }])),
	]);
	await fire("session_start", { type: "session_start", reason: "startup" }, ctx);
	const r = await fire(
		"tool_call",
		{ type: "tool_call", toolName: "edit", input: { path: "src/a.ts", edits: [{ oldText: "const seenInBashOutput = 1;", newText: "x" }] } },
		ctx,
	);
	assert.equal(r, undefined);
});

test("tool_call：非 edit 工具不拦", async () => {
	const { fire } = load({ PI_EDIT_GUARD: undefined });
	const r = await fire("tool_call", { type: "tool_call", toolName: "read", input: { path: "x.ts" } });
	assert.equal(r, undefined);
});

test("tool_call：小改动（无 ≥10 字符的锚点）→ 放行", async () => {
	const { fire } = load({ PI_EDIT_GUARD: undefined });
	const r = await fire("tool_call", {
		type: "tool_call",
		toolName: "edit",
		input: { path: "src/a.ts", edits: [{ oldText: "  } else {", newText: "  } else if (x) {" }] },
	});
	assert.equal(r, undefined);
});

// =============================================================================
// 证据收集 + 失败提示：tool_result
// =============================================================================

test("tool_result：read 成功后同一文件再 edit 不再被拦", async () => {
	const { fire } = load({ PI_EDIT_GUARD: undefined });
	await fire("session_start", { type: "session_start", reason: "startup" }, ctxOf([]));
	// 实时路径：tool_result 记下 read 过的路径
	await fire(
		"tool_result",
		{ type: "tool_result", toolName: "read", isError: false, input: { path: "src/b.ts" }, content: [{ type: "text", text: "..." }] },
	);
	const r = await fire("tool_call", {
		type: "tool_call",
		toolName: "edit",
		input: { path: "src/b.ts", edits: [{ oldText: "const someLongIdentifier = 2;", newText: "x" }] },
	});
	assert.equal(r, undefined);
});

test("tool_result：edit 失败 → 附最近匹配行（真实文件）", async () => {
	const { fire } = load({ PI_EDIT_GUARD: undefined });
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-edit-guard-"));
	const file = path.join(dir, "a.ts");
	fs.writeFileSync(file, "line1\n  const target = activeTarget;\nline3\n");
	try {
		await fire("session_start", { type: "session_start", reason: "startup" }, ctxOf([]));
		// 先让 seenPaths 含它（read 成功），否则会被守卫拦
		await fire("tool_result", { type: "tool_result", toolName: "read", isError: false, input: { path: file }, content: [] });
		const out = await fire(
			"tool_result",
			{
				type: "tool_result",
				toolName: "edit",
				isError: true,
				input: { path: file, edits: [{ oldText: "const target = activeTargetRow;", newText: "x" }] },
				content: [{ type: "text", text: `Could not find the exact text in ${file}. The old text must match exactly.` }],
			},
		);
		assert.ok(out, "应返回改写后的 content");
		const text = out.content[0].text as string;
		assert.match(text, /edit-guard/);
		assert.match(text, /2:/);
		assert.match(text, /const target = activeTarget;/);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("tool_result：edit 成功 → 不改写；PI_EDIT_GUARD_NO_HINT=1 → 失败也不加提示", async () => {
	const { fire } = load({ PI_EDIT_GUARD_NO_HINT: "1" });
	await fire("session_start", { type: "session_start", reason: "startup" }, ctxOf([]));
	const out = await fire(
		"tool_result",
		{
			type: "tool_result",
			toolName: "edit",
			isError: true,
			input: { path: "/nonexistent/a.ts", edits: [{ oldText: "const xLongEnough = 1;", newText: "y" }] },
			content: [{ type: "text", text: "Could not find the exact text in /nonexistent/a.ts." }],
		},
	);
	assert.equal(out, undefined);
});

test("tool_result：非 edit 工具 / 非错误 → undefined", async () => {
	const { fire } = load({ PI_EDIT_GUARD: undefined });
	assert.equal(await fire("tool_result", { type: "tool_result", toolName: "bash", isError: true, content: [] }), undefined);
	assert.equal(await fire("tool_result", { type: "tool_result", toolName: "edit", isError: false, content: [] }), undefined);
});

// =============================================================================
// session_tree：分支导航后证据重建（不复活已丢弃分支）
// =============================================================================

test("session_tree：重建证据后，只认当前分支上的 read", async () => {
	const { fire } = load({ PI_EDIT_GUARD: undefined });
	const kept = [entry(toc("c1", "read", { path: "/cwd/a.ts" })), entry(result("c1", "read", []))];
	await fire("session_start", { type: "session_start", reason: "startup" }, ctxOf(kept));
	// 旧分支读过 b.ts；导航后分支上只剩 a.ts
	const branch = [entry(toc("c2", "read", { path: "/cwd/b.ts" })), entry(result("c2", "read", []))];
	await fire("session_tree", { type: "session_tree" }, ctxOf(branch));
	// b.ts 在新分支上仍被 read 过 → 放行
	assert.equal(
		await fire("tool_call", { type: "tool_call", toolName: "edit", input: { path: "b.ts", edits: [{ oldText: "const someLongIdentifier = 3;", newText: "x" }] } }),
		undefined,
	);
	// a.ts 在新分支上没读过 → 拦
	const r = await fire("tool_call", {
		type: "tool_call",
		toolName: "edit",
		input: { path: "a.ts", edits: [{ oldText: "const someOtherLongIdentifier = 4;", newText: "x" }] },
	});
	assert.equal(r?.block, true);
});

// =============================================================================
// 真 pi 加载器：扩展能被加载且不报错
// =============================================================================

const EXTENSION_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.ts");

async function findPiLibraryEntry(): Promise<string | undefined> {
	const candidates: string[] = [];
	if (process.env.PI_TEST_PI_ENTRY) candidates.push(process.env.PI_TEST_PI_ENTRY);
	for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
		if (!dir) continue;
		const shimPath = path.join(dir, "pi");
		try {
			const real = fs.realpathSync(shimPath);
			if (real !== shimPath) candidates.push(path.join(path.dirname(real), "index.js"));
		} catch {}
		try {
			const match = /^# cmd-shim-target=(.+)$/m.exec(fs.readFileSync(shimPath, "utf8"));
			if (match?.[1]) candidates.push(path.join(path.dirname(match[1].trim()), "index.js"));
		} catch {}
	}
	const packageDir = path.join(os.homedir(), ".pi/agent/npm/node_modules/@earendil-works/pi-coding-agent");
	candidates.push(path.join(packageDir, "dist/bundle/index.js"), path.join(packageDir, "dist/index.js"));
	for (const candidate of candidates) {
		if (!fs.existsSync(candidate)) continue;
		try {
			await import(pathToFileURL(candidate).href);
			return candidate;
		} catch {}
	}
	return undefined;
}

const piEntry = await findPiLibraryEntry();
const skip = piEntry === undefined ? "找不到本机 pi 的库入口（装过 pi 才有）" : false;

test("pi 真加载器能加载本扩展，注册 4 个事件、无错误", { skip }, async () => {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as {
		discoverAndLoadExtensions: (paths: string[], cwd: string, agentDir?: string) => Promise<{ extensions: Array<{ handlers: Map<string, unknown[]> }>; errors: unknown[] }>;
	};
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-edit-guard-load-"));
	try {
		const loaded = await pi.discoverAndLoadExtensions([EXTENSION_PATH], root, path.join(root, "agent"));
		assert.deepEqual(loaded.errors, []);
		assert.equal(loaded.extensions.length, 1);
		const handlers = loaded.extensions[0]!.handlers;
		for (const name of ["session_start", "session_tree", "tool_call", "tool_result"]) {
			assert.ok((handlers.get(name)?.length ?? 0) > 0, `应注册 ${name}`);
		}
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
