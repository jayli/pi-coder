/**
 * memory 扩展的装配验证：纯逻辑在 store/context 各自的测试里；
 * 这里**不 mock pi**，用 pi 自己的扩展加载器（`discoverAndLoadExtensions`）真加载
 * `index.ts`，然后驱动它注册的工具与 `before_agent_start` handler。
 *
 *   node --test clients/pi/extensions/memory/index.test.ts
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { INDEX_MAX_LINES } from "./store.ts";
import { arm, resetForTesting, resetGroups } from "./group.ts";

const EXTENSION_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.ts");

// =============================================================================
// 找到本机 pi 的库入口（verify-loop/index.test.ts 同源）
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

/**
 * pi 自带的 chalk 在模块求值时就定好「要不要输出样式」（非 TTY 下默认关掉）。
 * 底色断言看的是 SGR 序列，必须在 import pi 之前设 FORCE_COLOR（同 simple-task/render.test.ts）。
 */
if (process.env.FORCE_COLOR === undefined && process.env.NO_COLOR === undefined) process.env.FORCE_COLOR = "3";

const piEntry = await findPiLibraryEntry();
const skip = piEntry === undefined ? "找不到本机 pi 的库入口（装过 pi 才有）" : false;

// =============================================================================
// 加载与驱动
// =============================================================================

interface ToolDefinitionLike {
	name: string;
	description: string;
	promptSnippet?: string;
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
}

interface Harness {
	extension: LoadedExtension;
	root: string;
	projectDir: string;
	memoryDir: string;
	notifies: string[];
	widgets: Array<{ key: string; content: string[] | undefined }>;
	selects: Array<{ title: string; options: string[] }>;
	/** 下一次 ctx.ui.select 返回的选项（测试注入）。 */
	selectReply: string | undefined;
	/** 带 model/modelRegistry 的 ctx：任何模型调用都会触发 onCall（验证钩子内零网络调用）。 */
	ctxWithModel(onCall: () => void): unknown;
	tool(name: string, params: unknown): Promise<{ text: string; details: unknown }>;
	beforeAgentStart(options?: { prompt?: string; messageType?: string }): Promise<{
		sections: Record<string, string>;
	}>;
	command(args: string): Promise<void>;
}

async function loadHarness(): Promise<Harness> {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as {
		discoverAndLoadExtensions: (
			configuredPaths: string[],
			cwd: string,
			agentDir?: string,
			eventBus?: unknown,
		) => Promise<{ extensions: LoadedExtension[]; errors: Array<{ path: string; error: string }> }>;
		createEventBus: () => unknown;
	};

	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-memory-"));
	const agentDir = path.join(root, "agent");
	const projectDir = path.join(root, "project");
	const memoryRoot = path.join(root, "memory-root");
	fs.mkdirSync(agentDir, { recursive: true });
	fs.mkdirSync(projectDir, { recursive: true });

	// env 隔离：PI_MEMORY_DIR 覆盖记忆根（slug 仍生效，所以记忆目录是 memoryRoot/<slug>）。
	// 布局固定为 pi（本扩展自己的旧位置）：CC 布局会多一层 `memory` 子目录，
	// 本文件按底下的 `memoryDir` 直接读写，选 pi 布局能让断言保持最简。
	// 注意：扩展是**每次工具调用 / 每次注入时**才读 env（不是工厂里读一次），
	// 所以 env 必须活到 harness 用完为止 —— 在 test.after 里还原。
	const savedDir = process.env.PI_MEMORY_DIR;
	const savedOff = process.env.PI_MEMORY;
	const savedLayout = process.env.PI_MEMORY_LAYOUT;
	process.env.PI_MEMORY_DIR = memoryRoot;
	process.env.PI_MEMORY_LAYOUT = "pi";
	delete process.env.PI_MEMORY;
	cleanup.push(() => {
		if (savedDir === undefined) delete process.env.PI_MEMORY_DIR;
		else process.env.PI_MEMORY_DIR = savedDir;
		if (savedOff === undefined) delete process.env.PI_MEMORY;
		else process.env.PI_MEMORY = savedOff;
		if (savedLayout === undefined) delete process.env.PI_MEMORY_LAYOUT;
		else process.env.PI_MEMORY_LAYOUT = savedLayout;
	});

	const loaded = await pi.discoverAndLoadExtensions([EXTENSION_PATH], projectDir, agentDir, pi.createEventBus());

	assert.deepEqual(loaded.errors, [], "pi 的扩展加载器不应该报错");
	const extension = loaded.extensions[0];
	assert.ok(extension, "应该加载到 memory 扩展");

	const harness: Harness = {
		extension,
		root,
		projectDir,
		// slug 用**真实路径**算（findProjectRoot 归一化符号链接，与 CC 一致）；
		// macOS 的 `os.tmpdir()` 是 `/var/folders/...`，realpath 后是 `/private/var/folders/...`。
		memoryDir: path.join(memoryRoot, fs.realpathSync(projectDir).replace(/[/.]/g, "-")),
		notifies: [],
		widgets: [],
		selects: [],
		selectReply: undefined,
		tool: async () => ({ text: "", details: undefined }),
		beforeAgentStart: async () => ({ sections: {} }),
		command: async () => {},
		ctxWithModel: () => ({}),
	};

	const ctx = {
		mode: "tui",
		hasUI: true,
		cwd: projectDir,
		isIdle: () => true,
		signal: undefined,
		ui: {
			notify: (text: string) => harness.notifies.push(text),
			setWidget: (key: string, content: string[] | undefined) => harness.widgets.push({ key, content }),
			select: async (title: string, options: string[]) => {
				harness.selects.push({ title, options });
				return harness.selectReply;
			},
		},
	};

	harness.tool = async (name: string, params: unknown) => {
		const definition = extension.tools.get(name)?.definition;
		assert.ok(definition, `本扩展必须注册 ${name} 工具`);
		const result = await definition.execute("call-1", params, undefined, undefined, ctx);
		const text = (result.content ?? []).map((c) => c.text ?? "").join("\n");
		return { text, details: result.details };
	};

	harness.beforeAgentStart = async (options) => {
		const handlers = extension.handlers.get("before_agent_start") ?? [];
		const sections: Record<string, string> = {};
		const event = {
			type: "before_agent_start",
			messageType: options?.messageType ?? "user",
			prompt: options?.prompt ?? "hi",
			systemPromptOptions: { sections },
		};
		for (const handler of handlers) await handler(event, ctx);
		return { sections };
	};

	harness.command = async (args: string) => {
		const command = extension.commands.get("memory");
		assert.ok(command, "本扩展必须注册 /memory 命令");
		await command.handler(args, ctx);
	};

	harness.ctxWithModel = (onCall: () => void) => ({
		...ctx,
		model: { provider: "test", id: "selector" },
		modelRegistry: {
			streamSimple: () => {
				onCall();
				return { result: async () => ({ content: [{ type: "text", text: '{"selected_memories":[]}' }] }) };
			},
		},
	});

	return harness;
}

const cleanup: Array<() => void> = [];
test.after(() => {
	for (const fn of cleanup) fn();
});

// =============================================================================
// 用例
// =============================================================================

test("注册 4 个工具 + /memory 命令，工具带 promptSnippet", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	for (const name of ["memory_write", "memory_read", "memory_forget", "memory_search"]) {
		const definition = h.extension.tools.get(name)?.definition;
		assert.ok(definition, `必须注册 ${name} 工具`);
		// issue #13 那个 bug 的回归点：包装器会静默剥掉 promptSnippet，
		// 丢了它工具就从 system prompt 的 <tools> 段整体消失。
		assert.ok(definition.promptSnippet, `${name} 必须带 promptSnippet，否则不进 <tools> 段`);
		const result = await h.tool(name, { name: "probe", query: "probe", description: "d", type: "user", content: "c" });
		assert.ok(typeof result.text === "string");
	}
	assert.ok(h.extension.commands.has("memory"), "必须注册 /memory 命令");
	await h.command("");
	assert.equal(h.selects[0]?.title, "Memory");
});

test("memory_write 落盘 + 机械重建索引", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));

	const result = await h.tool("memory_write", {
		name: "gitlab-push-rule",
		description: "GitLab 拒绝非白名单邮箱提交",
		type: "project",
		content: "推送被 pre-receive hook 拒绝。\n\n**Why:** push rule 要求白名单邮箱。\n**How to apply:** 用 dev@example.com。",
	});
	assert.match(result.text, /Saved memory "gitlab-push-rule"/);

	const memoryFile = path.join(h.memoryDir, "gitlab-push-rule.md");
	assert.ok(fs.existsSync(memoryFile), "正文文件必须落盘");
	const text = fs.readFileSync(memoryFile, "utf-8");
	assert.match(text, /^---\nname: "gitlab-push-rule"/, "name 写双引号（合法 YAML，CC 也能读）");
	// 标题括号的时间来自 details.modified（与落盘 frontmatter 同一值）
	assert.match(text, new RegExp(`modified: ${(result.details as any).modified}`));
	assert.match(text, /^description: "GitLab 拒绝非白名单邮箱提交"$/m);
	assert.match(text, /type: project/);
	assert.match(text, /modified: \d{4}-\d{2}-\d{2}T/);
	assert.match(text, /\*\*Why:\*\*/);

	const index = fs.readFileSync(path.join(h.memoryDir, "MEMORY.md"), "utf-8");
	assert.match(index, /^# Memory Index/);
	assert.match(index, /- \[gitlab-push-rule\]\(gitlab-push-rule\.md\) — GitLab 拒绝非白名单邮箱提交/);
});

test("memory_write 同名更新而非重复", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));

	const base = { name: "pref", description: "d", type: "feedback", content: "v1" };
	await h.tool("memory_write", base);
	const second = await h.tool("memory_write", { ...base, content: "v2" });
	assert.match(second.text, /Updated memory "pref"/);
	assert.match(fs.readFileSync(path.join(h.memoryDir, "pref.md"), "utf-8"), /v2/);
	const index = fs.readFileSync(path.join(h.memoryDir, "MEMORY.md"), "utf-8");
	assert.equal(index.split("- [pref]").length - 1, 1, "索引里只能有一条");
});

test("memory_write 拒绝非法 name / type / 空内容", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));

	const bad = await h.tool("memory_write", { name: "../evil", description: "d", type: "user", content: "x" });
	assert.match(bad.text, /Invalid memory name/);
	const badType = await h.tool("memory_write", { name: "ok", description: "d", type: "nope", content: "x" });
	assert.match(badType.text, /Invalid type/);
	const empty = await h.tool("memory_write", { name: "ok", description: "", type: "user", content: "" });
	assert.match(empty.text, /required/);
	assert.ok(!fs.existsSync(path.join(h.memoryDir, "evil.md")), "非法名不得落盘");
});

test("before_agent_start 注入 sections.memory（纪律 + 索引）", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));

	// 空库不注入
	const empty = await h.beforeAgentStart();
	assert.equal(empty.sections.memory, undefined);

	await h.tool("memory_write", { name: "nuc-terminfo", description: "nuc 缺 xterm-ghostty terminfo", type: "reference", content: "退格不重绘。" });
	const injected = await h.beforeAgentStart();
	assert.ok(injected.sections.memory, "有记忆时必须注入");
	assert.match(injected.sections.memory, /# auto memory/);
	assert.match(injected.sections.memory, /past-tense observations/);
	assert.match(injected.sections.memory, /- \[nuc-terminfo\]/);
});

test("手改正文文件后索引自动跟上（幂等）", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));

	await h.tool("memory_write", { name: "a", description: "d", type: "user", content: "c" });
	// 用户手工新增一个记忆文件（不经工具）
	fs.writeFileSync(
		path.join(h.memoryDir, "b.md"),
		"---\nname: b\ndescription: hand written\nmetadata:\n  type: feedback\n  modified: 2026-09-26T00:00:00.000Z\n---\n\nbody\n",
		"utf-8",
	);
	const before = fs.readFileSync(path.join(h.memoryDir, "MEMORY.md"), "utf-8");
	assert.ok(!before.includes("hand written"), "注入前索引还没有手改的那条");

	await h.beforeAgentStart();
	const after = fs.readFileSync(path.join(h.memoryDir, "MEMORY.md"), "utf-8");
	assert.match(after, /hand written/, "before_agent_start 应把手改的文件纳入索引");

	// 再跑一次：内容一致则 mtime 不变（幂等）
	const mtime = fs.statSync(path.join(h.memoryDir, "MEMORY.md")).mtimeMs;
	await h.beforeAgentStart();
	assert.equal(fs.statSync(path.join(h.memoryDir, "MEMORY.md")).mtimeMs, mtime);
});

test("before_agent_start 不碰 model/modelRegistry（索引溢出也不发请求）", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	// 造溢出：条目数超过索引行上限
	for (let i = 0; i < INDEX_MAX_LINES + 20; i++) {
		await h.tool("memory_write", {
			name: `m-${String(i).padStart(3, "0")}`,
			description: "d", type: "project", content: "b",
		});
	}
	let called = 0;
	const ctx = h.ctxWithModel(() => { called++; });
	const sections: Record<string, string> = {};
	for (const handler of h.extension.handlers.get("before_agent_start") ?? []) {
		await handler({ type: "before_agent_start", messageType: "user", prompt: "hi",
			systemPromptOptions: { sections } }, ctx);
	}
	assert.equal(called, 0, "召回层已删除：钩子内不得调用任何模型");
	assert.ok(sections.memory!.includes("## Memory index"), "索引仍要注入");
	assert.match(sections.memory!, /were NOT loaded/, "溢出清单仍在");
});

test("memory_write 超单文件上限：结果含 Error 与一事实一文件建议，但写入成功", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const r = await h.tool("memory_write", {
		name: "big", description: "d", type: "project", content: "x".repeat(5000),
	});
	assert.match(r.text, /Saved memory "big"/, "写入照样成功");
	assert.match(r.text, /^Error:/m, "回压文案以 Error 开头");
	assert.match(r.text, /one fact per file/);
	assert.ok((r.details as any).lints.some((l: any) => l.kind === "file-size" && l.over));
	assert.ok(fs.existsSync(path.join(h.memoryDir, "big.md")), "文件确实落盘");
});

test("memory_write 体积闸量整文件（含 frontmatter），不只量正文", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	// 正文刻意卡在 4096 之下，但加上 frontmatter 后整文件超限 —— CC 的 d4t 量的是整文件。
	const body = "x".repeat(4000);
	const r = await h.tool("memory_write", { name: "edge", description: "d", type: "project", content: body });
	const onDisk = fs.statSync(path.join(h.memoryDir, "edge.md")).size;
	assert.ok(onDisk > 4096, `整文件应超限：实际 ${onDisk}`);
	assert.ok(
		(r.details as any).lints.some((l: any) => l.kind === "file-size" && l.over),
		`整文件 ${onDisk}B 已超 4096，必须报 file-size over`,
	);
});

test("memory_write 续接命名 + 前序存在 → continuation 回压", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	await h.tool("memory_write", { name: "foo", description: "d", type: "project", content: "b" });
	const r = await h.tool("memory_write", { name: "foo-2", description: "d", type: "project", content: "b" });
	assert.match(r.text, /continuation of/);
	assert.ok((r.details as any).lints.some((l: any) => l.kind === "continuation"));
});

test("memory_write description 超 300 字符 → long-description 回压", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const r = await h.tool("memory_write", {
		name: "ld", description: "x".repeat(301), type: "project", content: "b",
	});
	assert.match(r.text, /shorten it to one specific line/);
});

test("memory_write 正常小记忆：无任何回压文案", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const r = await h.tool("memory_write", { name: "ok", description: "d", type: "project", content: "b" });
	assert.deepEqual((r.details as any).lints, []);
	assert.ok(!/^Error:/m.test(r.text));
});

test("memory_forget 删到空库不炸、不报接近上限", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	await h.tool("memory_write", { name: "only", description: "d", type: "project", content: "b" });
	const r = await h.tool("memory_forget", { name: "only" });
	assert.deepEqual((r.details as any).lints, []);
});

test("memory_read 读正文 / 列全部 / 未命中", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));

	await h.tool("memory_write", { name: "one", description: "first", type: "user", content: "body one" });
	const read = await h.tool("memory_read", { name: "one" });
	assert.match(read.text, /body one/);
	assert.match(read.text, /type: user/);

	const list = await h.tool("memory_read", {});
	assert.match(list.text, /- one \(user/);

	const miss = await h.tool("memory_read", { name: "nope" });
	assert.match(miss.text, /No memory named "nope"/);
});

test("memory_forget 删文件并更新索引", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));

	await h.tool("memory_write", { name: "gone", description: "d", type: "project", content: "c" });
	const result = await h.tool("memory_forget", { name: "gone" });
	assert.match(result.text, /Deleted memory "gone"/);
	assert.ok(!fs.existsSync(path.join(h.memoryDir, "gone.md")));
	assert.ok(!fs.readFileSync(path.join(h.memoryDir, "MEMORY.md"), "utf-8").includes("gone"));

	const miss = await h.tool("memory_forget", { name: "gone" });
	assert.match(miss.text, /nothing deleted/);
});

test("memory_search 命中正文与描述", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));

	await h.tool("memory_write", { name: "ghostty", description: "terminfo 缺失", type: "reference", content: "nuc 上退格不重绘" });
	await h.tool("memory_write", { name: "unrelated", description: "别的", type: "user", content: "无关内容" });

	const hit = await h.tool("memory_search", { query: "terminfo" });
	assert.match(hit.text, /## ghostty/);
	assert.ok(!hit.text.includes("## unrelated"));

	const miss = await h.tool("memory_search", { query: "zzz-nothing" });
	assert.match(miss.text, /No memories match/);
});

test("/memory 菜单：状态行 + 三项操作", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));

	await h.tool("memory_write", { name: "x", description: "d", type: "user", content: "c" });

	h.selectReply = "Show memory index";
	await h.command("");
	const menu = h.selects[0];
	assert.equal(menu.title, "Memory");
	assert.match(menu.options[0], /Auto-memory: on · 1 memories/);
	assert.deepEqual(menu.options.slice(1), ["Open memory folder", "Show memory index", "Disable auto-memory"]);
	assert.equal(h.widgets[0]?.key, "memory-index");
	assert.ok(h.widgets[0]?.content?.some((line) => line.includes("[x](x.md)")));
});

test("/memory 切换 off 后：不注入、工具拒写、菜单变 Enable", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));

	await h.tool("memory_write", { name: "x", description: "d", type: "user", content: "c" });
	h.selectReply = "Disable auto-memory";
	await h.command("");
	assert.match(h.notifies.at(-1) ?? "", /disabled/);
	assert.ok(fs.existsSync(path.join(h.memoryDir, ".disabled")));

	const injected = await h.beforeAgentStart();
	assert.equal(injected.sections.memory, undefined, "关闭后不得注入");

	const blocked = await h.tool("memory_write", { name: "y", description: "d", type: "user", content: "c" });
	assert.match(blocked.text, /Memory is disabled/);
	assert.ok(!fs.existsSync(path.join(h.memoryDir, "y.md")));

	h.selectReply = undefined;
	await h.command("");
	assert.ok(h.selects.at(-1)?.options.includes("Enable auto-memory"));

	h.selectReply = "Enable auto-memory";
	await h.command("");
	assert.ok(!fs.existsSync(path.join(h.memoryDir, ".disabled")));
	const back = await h.beforeAgentStart();
	assert.ok(back.sections.memory, "重新开启后恢复注入");
});

test("PI_MEMORY=off 时扩展整体不注册", { skip }, async () => {
	const savedDir = process.env.PI_MEMORY_DIR;
	const savedOff = process.env.PI_MEMORY;
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-memory-off-"));
	cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
	process.env.PI_MEMORY = "off";
	process.env.PI_MEMORY_DIR = path.join(root, "mem");
	try {
		const pi = (await import(pathToFileURL(piEntry as string).href)) as {
			discoverAndLoadExtensions: (
				paths: string[],
				cwd: string,
				agentDir?: string,
				eventBus?: unknown,
			) => Promise<{ extensions: LoadedExtension[]; errors: unknown[] }>;
			createEventBus: () => unknown;
		};
		const projectDir = path.join(root, "project");
		fs.mkdirSync(projectDir, { recursive: true });
		const loaded = await pi.discoverAndLoadExtensions([EXTENSION_PATH], projectDir, path.join(root, "agent"), pi.createEventBus());
		assert.deepEqual(loaded.errors, []);
		const extension = loaded.extensions[0];
		// 工厂提前 return：没有工具、没有命令、没有 handler
		assert.equal(extension?.tools.size ?? 0, 0);
		assert.equal(extension?.commands.size ?? 0, 0);
	} finally {
		if (savedDir === undefined) delete process.env.PI_MEMORY_DIR;
		else process.env.PI_MEMORY_DIR = savedDir;
		if (savedOff === undefined) delete process.env.PI_MEMORY;
		else process.env.PI_MEMORY = savedOff;
	}
});

// =============================================================================
// 工具块的渲染形态（用户 2026-09-30 定：与 bash / plan / 后台任务块同族的树形 self 壳）
//
// 这一节断言的是「用户屏幕上长什么样」：屏幕上的行是 `ToolExecutionComponent` →
// `renderCall` / `renderResult` → 壳（contentBox / selfRenderContainer）一层层叠出来的，
// 只断言 `renderShell === "self"` 会漏掉「self 模式下底色真的没画上去」这一半。
// =============================================================================

/** 假主题：丢掉颜色以便断言可见文本；bold 也原样返回。 */
const plainTheme = {
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
};

/** 着色主题：把每段包成 `slot(text)` 以便断言用的是哪个语义色槽（与 background-tasks/index.test.ts 同形）。 */
const paintedTheme = {
	fg: (color: string, text: string) => `${color}(${text})`,
	bold: (text: string) => text,
};

/** 剥掉所有 ANSI / OSC 转义，只留可见文本。 */
const plain = (line: string): string =>
	line.replace(/\u001b\][^\u0007]*\u0007/g, "").replace(/\u001b\[[0-9;:?]*[a-zA-Z]/g, "");

/** 底色判定：行里带背景 SGR 序列（`48;2;…` / `40-47` / `100-107`）就算有底色。 */
const hasBg = (line: string): boolean => /\u001b\[(?:4[0-7]|10[0-7]|48[;:])/.test(line);

/** 造一个渲染 context：state 是跨 renderCall/renderResult 共享的同一个对象（与 pi 一致）。 */
function renderContext(
	overrides: { isPartial?: boolean; isError?: boolean; args?: unknown } = {},
) {
	return {
		state: {} as { outcome?: string; titleMeta?: string },
		isPartial: overrides.isPartial ?? false,
		isError: overrides.isError ?? false,
		args: overrides.args,
	};
}

/** memory_write 成功时的调用参数（渲染层从 args 取 description / content）。 */
const WRITE_ARGS = {
	name: "checkmark-means-task-finished-not-call-succeeded",
	description: "对号断言任务跑完了，不是一次调用成功了",
	type: "feedback",
	content: "line one\nline two\nline three",
};

/** memory_write 成功那条的真实形状（单行结果句 + details 带 modified）。 */
const WRITE_RESULT = {
	content: [
		{
			type: "text",
			text: 'Updated memory "checkmark-means-task-finished-not-call-succeeded" (feedback). Index: 4 memories.',
		},
	],
	details: {
		action: "updated",
		name: "checkmark-means-task-finished-not-call-succeeded",
		type: "feedback",
		modified: "2026-10-28T13:40:21.741Z",
		totalCount: 4,
		lints: [],
	},
};

const MEMORY_TOOLS = ["memory_write", "memory_read", "memory_forget", "memory_search"];

test("四个工具都用 self 壳（去底色 + 去上下空行的唯一途径）", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	for (const name of MEMORY_TOOLS) {
		const definition = h.extension.tools.get(name)?.definition as any;
		assert.ok(definition, `必须注册 ${name} 工具`);
		assert.equal(definition.renderShell, "self", `${name} 应设 renderShell: "self"`);
		assert.equal(typeof definition.renderCall, "function", `${name} 应有 renderCall`);
		assert.equal(typeof definition.renderResult, "function", `${name} 应有 renderResult`);
	}
});

test("标题行：成功是绿 • 工具名，顶格、无任何标记（state 传递）", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_write")!.definition as any;

	// 成功：先跑 renderResult 写 state.outcome，再 renderCall 读它（pi 的真实顺序是
	// callRenderer 先于 resultRenderer，但屏幕绘制在两者之后，所以懒组件读到的是写好的值）。
	const okCtx = renderContext({ args: WRITE_ARGS });
	definition.renderResult(WRITE_RESULT, { expanded: false }, plainTheme, okCtx);
	const okTitle = plain(definition.renderCall({}, plainTheme, okCtx).render(80)[0]!);
	assert.equal(
		okTitle,
		"• memory_write (feedback · 2026-10-28 13:40:21)",
		`成功标题（顶格、无标记、type/时间在右侧括号）：${JSON.stringify(okTitle)}`,
	);
	assert.ok(!okTitle.includes("✔") && !okTitle.includes("✘"), "工具块不该出现任何标记");
	// 成功与 pending / declined 的可见文本相同，区分只在圆点颜色：成功走 success（绿）。
	const okPainted = definition.renderCall({}, paintedTheme, okCtx).render(80)[0]!;
	assert.match(okPainted, /success\(\u2022\)/, "成功圆点走 success 槽（绿）");
	assert.match(okPainted, /muted\( \(feedback · 2026-10-28 13:40:21\)\)/, "括号元信息走 muted 槽");
});

test("标题行：没办成（rejected / not_found）是灰点、真错误是红点，都无标记", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_read")!.definition as any;

	const declinedCtx = renderContext();
	definition.renderResult(
		{ content: [{ type: "text", text: 'No memory named "nope".' }], details: { action: "not_found", name: "nope" } },
		{ expanded: false },
		plainTheme,
		declinedCtx,
	);
	assert.equal(
		plain(definition.renderCall({}, plainTheme, declinedCtx).render(80)[0]!),
		"• memory_read",
		"declined 标题同样无标记",
	);
	assert.match(definition.renderCall({}, paintedTheme, declinedCtx).render(80)[0]!, /dim\(\u2022\)/, "declined 圆点走 dim 槽（灰）");

	// isError 只在 context 上（pi 传给 resultRenderer 的对象没有这个字段）
	const errCtx = renderContext({ isError: true });
	definition.renderResult({ content: [{ type: "text", text: "boom" }], details: {} }, { expanded: false }, plainTheme, errCtx);
	assert.match(definition.renderCall({}, paintedTheme, errCtx).render(80)[0]!, /error\(\u2022\)/, "真错误圆点走 error 槽（红）");
	assert.ok(!definition.renderCall({}, paintedTheme, errCtx).render(80)[0]!.includes("success("), "错误时不该出现 success 槽");
});

test("标题行：执行中（结果未到）是灰 • 工具名", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_search")!.definition as any;
	const ctx = renderContext({ isPartial: true });
	assert.equal(plain(definition.renderCall({}, plainTheme, ctx).render(80)[0]!), "• memory_search");
	assert.match(definition.renderCall({}, paintedTheme, ctx).render(80)[0]!, /dim\(\u2022\)/, "执行中圆点走 dim 槽（灰）");
});

test("正文：结果全文折行挂树，除末行外 │、末行 └，正文对齐第 5 列（工具名首字母 m 正下方）", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	const result = {
		content: [{ type: "text", text: "- one (user) — first\n- two (user) — second" }],
		details: { action: "list", count: 2 },
	};
	const lines = definition.renderResult(result, { expanded: false }, plainTheme, renderContext()).render(80).map(plain);

	assert.equal(lines.length, 2, `两行正文（宽 80 不折行）：${JSON.stringify(lines)}`);
	assert.ok(lines[0]!.startsWith("  │ "), `首行挂 │（2 列缩进）：${JSON.stringify(lines[0])}`);
	assert.ok(lines[1]!.startsWith("  └ "), `末行挂 └：${JSON.stringify(lines[1])}`);
	assert.equal(lines.filter((line: string) => line.includes("└")).length, 1, "└ 只能出现一次");
	// 树符在列 2（`memory_read` 首字母 m 正下方），正文从列 4 起
	assert.equal(lines[0]!.indexOf("│"), 2, `│ 在列 2：${JSON.stringify(lines[0])}`);
	assert.equal(lines[0]!.indexOf("- one"), 4, `正文列：${JSON.stringify(lines[0])}`);
	assert.equal(lines[1]!.indexOf("- two"), 4, `末行正文列：${JSON.stringify(lines[1])}`);

	// 结构符走 dim 槽（用户 2026-10-25 从 muted 改的）、字段分段走 syntaxKeyword / muted / text
	// 且各自成一段 SGR（不让字段色透到结构符或描述上）
	const painted = definition.renderResult(result, { expanded: false }, paintedTheme, renderContext()).render(80);
	assert.equal(
		painted[0],
		"  dim(│ )syntaxKeyword(- one)muted( (user))text( — first)",
		`结构符 dim + 名字 syntaxKeyword + 括号 muted + 描述 text：${JSON.stringify(painted[0])}`,
	);
	assert.equal(
		painted[1],
		"  dim(└ )syntaxKeyword(- two)muted( (user))text( — second)",
		`末行同理：${JSON.stringify(painted[1])}`,
	);
});

test("正文：memory_read 列表行的名字与括号元信息着色、描述仍 text", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	const result = {
		content: [
			{ type: "text", text: "- alilang-interception-detectable-by-tls-issuer (project, 2026-10-21) — desc\n- one (feedback) — second" },
		],
		details: { action: "list", count: 2 },
	};
	const plainLines = definition.renderResult(result, { expanded: false }, plainTheme, renderContext()).render(200).map(plain);
	assert.deepEqual(plainLines, [
		"  │ - alilang-interception-detectable-by-tls-issuer (project, 2026-10-21) — desc",
		"  └ - one (feedback) — second",
	], "上色不改变可见文本");
	const painted = definition.renderResult(result, { expanded: false }, paintedTheme, renderContext()).render(200);
	assert.equal(
		painted[0],
		"  dim(│ )syntaxKeyword(- alilang-interception-detectable-by-tls-issuer)muted( (project, 2026-10-21))text( — desc)",
		`名字 syntaxKeyword、括号元信息 muted：${JSON.stringify(painted[0])}`,
	);
	assert.equal(
		painted[1],
		"  dim(└ )syntaxKeyword(- one)muted( (feedback))text( — second)",
		`第二行同理：${JSON.stringify(painted[1])}`,
	);
});

test("正文：memory_search 命中标题行的 `## 名字 (类型)` 着色、描述与摘要仍 text", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_search")!.definition as any;
	const result = {
		content: [{ type: "text", text: "## hit-1 (user)\ndescription 1\nsnippet 1" }],
		details: { action: "search", count: 1 },
	};
	const painted = definition.renderResult(result, { expanded: false }, paintedTheme, renderContext()).render(200);
	assert.equal(
		painted[0],
		"  dim(│ )syntaxKeyword(## hit-1)muted( (user))",
		`命中标题行：${JSON.stringify(painted[0])}`,
	);
	assert.equal(painted[1], "  dim(│ )text(description 1)", `描述仍 text：${JSON.stringify(painted[1])}`);
	assert.equal(painted[2], "  dim(└ )text(snippet 1)", `摘要仍 text：${JSON.stringify(painted[2])}`);
});

test("正文：长行折行后 └ 仍只在最后一个视觉行（碎片也算独立行）", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	const long = "这是一段很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长的记忆正文";
	const lines = definition
		.renderResult({ content: [{ type: "text", text: long }], details: { action: "read" } }, { expanded: false }, plainTheme, renderContext())
		.render(30)
		.map(plain);
	assert.ok(lines.length > 1, `窄宽度下应折成多行：${JSON.stringify(lines)}`);
	assert.equal(lines.filter((line: string) => line.includes("└")).length, 1, `└ 只能出现一次：${JSON.stringify(lines)}`);
	assert.ok(lines[lines.length - 1]!.includes("└"), `└ 必须在最后一行：${JSON.stringify(lines)}`);
	assert.ok(lines.slice(0, -1).every((line: string) => line.includes("│")), `其余行都挂 │：${JSON.stringify(lines)}`);
});

test("预览截断：超过 10 行只画 10 行 + 提示行，展开态（ctrl+o）不裁", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	// memory_read 不带 name 时一条记忆一行，库大了就会超屏
	const many = Array.from({ length: 14 }, (_unused, index) => `- memory-${index + 1} (user) — d`).join("\n");
	const result = { content: [{ type: "text", text: many }], details: { action: "list", count: 14 } };

	const collapsed = definition.renderResult(result, { expanded: false }, plainTheme, renderContext()).render(80).map(plain);
	assert.equal(collapsed.length, 11, `10 行正文 + 1 行提示：${JSON.stringify(collapsed)}`);
	assert.match(collapsed[10]!, /4 more lines, ctrl\+o to expand/, `提示行：${JSON.stringify(collapsed[10])}`);
	assert.ok(collapsed[10]!.includes("└"), "提示行是树的末行，挂 └");
	assert.ok(!collapsed.join("\n").includes("memory-11"), "被裁的行不该出现");

	const expandedLines = definition.renderResult(result, { expanded: true }, plainTheme, renderContext()).render(80).map(plain);
	assert.equal(expandedLines.length, 14, `展开态全画：${JSON.stringify(expandedLines)}`);
	assert.ok(expandedLines.join("\n").includes("memory-14"), "展开态含最后一行");
	assert.ok(!expandedLines.some((line: string) => line.includes("to expand")), "展开态不出提示行");
});

test("预览截断：读一条记忆时折叠态 name + 单行 description、正文整段收起，展开态（ctrl+o）全画", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	// memory_read 读一条的真实结果文本：四行元信息 + 空行 + 正文
	const body = Array.from({ length: 6 }, (_unused, index) => `body line ${index + 1}`).join("\n");
	const result = {
		content: [
			{
				type: "text",
				text: `name: one\ntype: project\nmodified: 2026-10-17T06:37:32.756Z\ndescription: 一句话说明\n\n${body}`,
			},
		],
		details: { action: "read", name: "one", type: "project" },
	};

	const collapsedCtx = renderContext();
	const collapsed = definition
		.renderResult(result, { expanded: false }, plainTheme, collapsedCtx)
		.render(80)
		.map(plain);
	// type / modified 挪到标题括号；正文只留 name + description，空行 + 6 行正文共 7 行收起
	assert.equal(collapsed.length, 3, `2 行头 + 1 行提示：${JSON.stringify(collapsed)}`);
	assert.ok(collapsed[0]!.includes("name: one"), `首行是 name：${JSON.stringify(collapsed[0])}`);
	assert.ok(collapsed[1]!.includes("description: 一句话说明"), `第 2 行是 description：${JSON.stringify(collapsed[1])}`);
	assert.ok(!collapsed.join("\n").includes("type:"), "type 不再占正文行");
	assert.ok(!collapsed.join("\n").includes("modified:"), "modified 不再占正文行");
	assert.ok(!collapsed.join("\n").includes("body line"), "折叠态不该画任何正文");
	assert.match(collapsed[2]!, /7 more lines, ctrl\+o to expand/, `提示行：${JSON.stringify(collapsed[2])}`);
	assert.ok(collapsed[2]!.includes("└"), "提示行是树的末行，挂 └");
	assert.ok(collapsed.slice(0, 2).every((line: string) => line.includes("│")), `提示行之前都挂 │：${JSON.stringify(collapsed)}`);
	assert.equal(
		plain(definition.renderCall({}, plainTheme, collapsedCtx).render(80)[0]!),
		"• memory_read (project · 2026-10-17 06:37:32)",
		"标题右侧括号带 type · 时间",
	);

	const expanded = definition.renderResult(result, { expanded: true }, plainTheme, renderContext()).render(80).map(plain);
	// 展开态：name + description + 空行 + 6 行正文（type / modified 只在标题里）
	assert.equal(expanded.length, 9, `展开态 2 行头 + 空行 + 6 行正文：${JSON.stringify(expanded)}`);
	assert.ok(expanded.join("\n").includes("body line 6"), "展开态含正文最后一行");
	assert.ok(!expanded.some((line: string) => line.includes("to expand")), "展开态不出提示行");
});

test("折叠态 description 单行截断：超宽补 …，不折成多行；展开态显示完整", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	const longDescription = "用户两次纠正「同步到 pi」的方向与范围：repo→install，但只清 rewind 丢弃的实验残留；覆盖前必须用 git 核对";
	const result = {
		content: [
			{
				type: "text",
				text: `name: one\ntype: feedback\nmodified: 2026-10-28T13:40:21.741Z\ndescription: ${longDescription}\n\nbody`,
			},
		],
		details: { action: "read", name: "one", type: "feedback" },
	};

	const collapsed = definition.renderResult(result, { expanded: false }, plainTheme, renderContext()).render(50).map(plain);
	// 宽 50：正文宽 46；description 行必须正好一行，行尾 …
	assert.equal(collapsed.length, 3, `2 行头 + 提示：${JSON.stringify(collapsed)}`);
	assert.ok(collapsed[1]!.includes("description:"), `第二行是 description：${JSON.stringify(collapsed[1])}`);
	assert.ok(collapsed[1]!.endsWith("…"), `超宽以 … 收尾：${JSON.stringify(collapsed[1])}`);
	assert.ok(!collapsed[1]!.includes("git 核对"), "截断掉的部分不该出现");

	const expanded = definition.renderResult(result, { expanded: true }, plainTheme, renderContext()).render(50).map(plain);
	assert.ok(expanded.join("\n").includes("git 核对"), `展开态含完整 description：${JSON.stringify(expanded)}`);
	assert.ok(!expanded.some((line: string) => line.includes("to expand")), "展开态不出提示行");
});

test("memory_write 单条折叠态：一条记录占两行，lints 仍可见；展开态仍是原详细块", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	resetForTesting();
	const definition = h.extension.tools.get("memory_write")!.definition as any;
	const lintText = "Error: Memory file is over 4.0KB.";
	const result = {
		content: [
			{
				type: "text",
				text: `Updated memory "${WRITE_ARGS.name}" (feedback). Index: 4 memories.\n\n${lintText}`,
			},
		],
		details: { ...WRITE_RESULT.details, lints: [{ kind: "file-size", over: true, text: lintText }] },
	};

	const ctx = { ...renderContext({ args: WRITE_ARGS }), toolCallId: "write-simplified-1" };
	const callComponent = definition.renderCall(WRITE_ARGS, plainTheme, ctx);
	const resultComponent = definition.renderResult(result, { expanded: false }, plainTheme, ctx);
	assert.deepEqual(resultComponent.render(80), [], "折叠态正文由组长画行");
	const collapsed = callComponent.render(80).map(plain);
	assert.equal(collapsed[0], "• Memory Write (1 memory)");
	assert.ok(
		collapsed[1]!.startsWith(`  │ 1. ${WRITE_ARGS.name}: `),
		`组行带 name + description：${JSON.stringify(collapsed)}`,
	);
	assert.ok(collapsed[2]!.startsWith("  │ "), `续行挂树前缀：${JSON.stringify(collapsed)}`);
	const rowText = [collapsed[1]!, collapsed[2]!].map((line) => line.replace(/^ {2}[│└] /, "")).join("");
	assert.ok(!rowText.includes("…"), `两行合起来放得下就不截断：${JSON.stringify(collapsed)}`);
	assert.ok(rowText.includes(WRITE_ARGS.description), "两行合起来是完整描述");
	assert.equal(collapsed[3], `  └ ${lintText}`, `lint 折叠态仍可见：${JSON.stringify(collapsed)}`);
	assert.ok(!collapsed.join("\n").includes("line one"), "折叠态不画 content");

	const expanded = definition.renderResult(result, { expanded: true }, plainTheme, renderContext({ args: WRITE_ARGS })).render(80).map(plain);
	assert.ok(expanded[0]!.includes(`name: ${WRITE_ARGS.name}`), `展开态回到原详细块：${JSON.stringify(expanded)}`);
	assert.ok(expanded.some((line: string) => line.includes("description:")), `展开态含 description：${JSON.stringify(expanded)}`);
	const joined = expanded.join("\n");
	assert.ok(joined.includes(WRITE_ARGS.description), "展开态含完整 description");
	assert.ok(joined.includes("Index: 4 memories."), "展开态含结果状态句");
	assert.ok(joined.includes(lintText), "展开态含 lint");
	assert.ok(joined.includes("line three"), "展开态含 content 全文");
	assert.ok(!expanded.some((line: string) => line.includes("to expand")), "展开态不出提示行");
});

test("预览截断：memory_search 折叠态只留 3 行，其余折叠（展开态全画）", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_search")!.definition as any;
	// 命中块 = `## name (type)` / description / snippet，块之间空行
	const hits = Array.from({ length: 4 }, (_unused, index) => `## hit-${index + 1} (user)\ndescription ${index + 1}\nsnippet ${index + 1}`).join("\n\n");
	const result = { content: [{ type: "text", text: hits }], details: { action: "search", count: 4 } };
	const collapsed = definition.renderResult(result, { expanded: false }, plainTheme, renderContext()).render(80).map(plain);
	// 15 个源行 → 只留前 3 行 + 1 行提示
	assert.equal(collapsed.length, 4, `3 行命中内容 + 提示行：${JSON.stringify(collapsed)}`);
	assert.ok(collapsed.join("\n").includes("hit-1"), `第一个命中块应出现：${JSON.stringify(collapsed)}`);
	assert.ok(!collapsed.join("\n").includes("hit-2"), `其余命中块收起：${JSON.stringify(collapsed)}`);
	assert.match(collapsed[3]!, /12 more lines, ctrl\+o to expand/, `提示行：${JSON.stringify(collapsed[3])}`);

	const expanded = definition.renderResult(result, { expanded: true }, plainTheme, renderContext()).render(80).map(plain);
	assert.equal(expanded.length, 15, `展开态全画：${JSON.stringify(expanded)}`);
	assert.ok(expanded.join("\n").includes("hit-4"), "展开态含最后一个命中块");
	assert.ok(!expanded.some((line: string) => line.includes("to expand")), "展开态不出提示行");
});

test("memory_write 经 pi 真组件渲染：args 的 description 进正文、content 折叠", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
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
			setArgsComplete?: () => void;
			markExecutionStarted: () => void;
			updateResult: (result: unknown, isPartial?: boolean) => void;
			render: (width: number) => string[];
		};
	};
	pi.initTheme("dark");
	resetForTesting();
	const definition = h.extension.tools.get("memory_write")!.definition;
	const component = new pi.ToolExecutionComponent(
		"memory_write",
		"call-1",
		WRITE_ARGS,
		{},
		definition,
		{ requestRender() {} },
		h.projectDir,
	);
	component.setArgsComplete?.();
	component.markExecutionStarted();
	component.updateResult(WRITE_RESULT, false);
	const visible = component.render(80).map(plain).filter((line) => line.trim() !== "");
	assert.equal(visible.length, 3, `折叠态=组头 + 两行记录：${JSON.stringify(visible)}`);
	assert.equal(visible[0], "• Memory Write (1 memory)");
	assert.ok(
		visible[1]!.startsWith(`  │ 1. ${WRITE_ARGS.name}: `),
		`折叠态应画 Memory Write 组行：${JSON.stringify(visible)}`,
	);
	assert.ok(visible[2]!.startsWith("  └ "), `续行挂 └：${JSON.stringify(visible)}`);
	const rowText = [visible[1]!, visible[2]!].map((line) => line.replace(/^ {2}[│└] /, "")).join("");
	assert.ok(rowText.includes(WRITE_ARGS.description), `两行合起来是完整 description：${JSON.stringify(visible)}`);
	assert.ok(!visible.join("\n").includes("line one"), `折叠态不画 content：${JSON.stringify(visible)}`);
});

test("正文：读一条记忆时 name/description 字段名走 syntaxKeyword、值与正文仍走 text", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	const result = {
		content: [
			{
				type: "text",
				text: "name: one\ntype: project\nmodified: 2026-10-17T06:37:32.756Z\ndescription: 一句话说明\n\nbody text",
			},
		],
		details: { action: "read", name: "one", type: "project" },
	};
	const ctx = renderContext();
	const painted = definition.renderResult(result, { expanded: true }, paintedTheme, ctx).render(80);

	// 字段名一段 syntaxKeyword、值一段 text（两段各自成 SGR，不让值色透到字段名上）
	assert.ok(
		painted[0]!.includes("syntaxKeyword(name:)text( one)"),
		`name 字段名走 syntaxKeyword：${JSON.stringify(painted[0])}`,
	);
	assert.ok(
		painted[1]!.includes("syntaxKeyword(description:)text( 一句话说明)"),
		`description：${JSON.stringify(painted[1])}`,
	);
	assert.ok(!painted.join("\n").includes("syntaxKeyword(type:)"), "type 不再在正文头着色");
	assert.ok(!painted.join("\n").includes("syntaxKeyword(modified:)"), "modified 不再在正文头着色");
	// 标题右侧括号走 muted 槽
	const title = definition.renderCall({}, paintedTheme, ctx).render(80)[0]!;
	assert.ok(title.includes("muted( (project · 2026-10-17 06:37:32))"), `标题元信息：${JSON.stringify(title)}`);

	// 正文不受影响：仍是纯 text（无 syntaxKeyword 段）
	const bodyLine = painted.find((line: string) => line.includes("body text"))!;
	assert.ok(!bodyLine.includes("syntaxKeyword("), `正文不该被着色：${JSON.stringify(bodyLine)}`);
	// 结构符仍是 dim，且颜色段顺序仍是 dim → syntaxKeyword → text
	assert.match(painted[0]!, /^ {2}dim\(│ \)syntaxKeyword\(/, `结构符 dim、字段名 syntaxKeyword：${JSON.stringify(painted[0])}`);
});

test("整块无底色、无上下边界空行：经 pi 真实组件渲染后不含背景 SGR", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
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
			setArgsComplete?: () => void;
			markExecutionStarted: () => void;
			updateResult: (result: unknown, isPartial?: boolean) => void;
			render: (width: number) => string[];
		};
	};
	pi.initTheme("dark");

	for (const [name, result] of [
		["memory_write", WRITE_RESULT],
		["memory_read", { content: [{ type: "text", text: "name: one\ntype: user\n\nbody one" }], details: { action: "read", name: "one" } }],
		["memory_forget", { content: [{ type: "text", text: 'Deleted memory "gone".' }], details: { action: "deleted", name: "gone" } }],
		["memory_search", { content: [{ type: "text", text: "## one (user)\nd\nsnippet" }], details: { action: "search", count: 1 } }],
	] as Array<[string, { content: unknown[]; details: unknown }]>) {
		const definition = h.extension.tools.get(name)!.definition;
		for (const [label, res] of [
			["成功", result],
			["失败", { content: [{ type: "text", text: "boom" }], details: {}, isError: true }],
		] as Array<[string, unknown]>) {
			const component = new pi.ToolExecutionComponent(name, "call-1", {}, {}, definition, { requestRender() {} }, h.projectDir);
			component.setArgsComplete?.();
			component.markExecutionStarted();
			component.updateResult(res, false);
			const raw = component.render(80);
			assert.deepEqual(raw.filter(hasBg), [], `${name} ${label}：记忆块不该有任何底色行`);
			assert.equal(raw[0], "", `${name} ${label}：第 0 行是 pi self 模式固定的留白`);
			assert.notEqual(raw[raw.length - 1]!.trim(), "", `${name} ${label}：最后一行不是空行（无下边界空行）`);

			const visible = raw.map(plain).filter((line) => line.trim() !== "");
			assert.ok(
				visible[0]!.startsWith(`• ${name}`),
				`${name} ${label}：标题行顶格（圆点前无空格、无标记）：${JSON.stringify(visible[0])}`,
			);
			assert.ok(!visible[0]!.includes("✔") && !visible[0]!.includes("✘"), `${name} ${label}：无标记`);
			assert.equal(visible[0]!.indexOf(name), 2, `${name} ${label}：工具名首字母在列 2：${JSON.stringify(visible[0])}`);
			// 树符与标题对齐：`│` / `└` 在列 2，正好是工具名首字母的正下方
			for (const line of visible.slice(1)) {
				assert.equal(line.search(/[│└]/), 2, `${name} ${label}：树符应在列 2：${JSON.stringify(line)}`);
			}
		}
	}

	// 对照：其他工具（不给 toolDefinition，走 pi 的通用渲染路径）底色照旧 ——
	// 钉住「只去记忆块的」那半边。
	const other = new pi.ToolExecutionComponent("read", "call-other", { path: "/tmp/x" }, {}, undefined, { requestRender() {} }, h.projectDir);
	other.updateResult({ content: [{ type: "text", text: "file content" }], details: {} }, false);
	assert.equal(other.render(80).some(hasBg), true, "其他工具的底色必须还在");
});

test("执行中的块：只有标题行、无正文、无底色", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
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
		) => { setArgsComplete?: () => void; markExecutionStarted: () => void; render: (width: number) => string[] };
	};
	pi.initTheme("dark");
	const definition = h.extension.tools.get("memory_write")!.definition;
	const component = new pi.ToolExecutionComponent("memory_write", "call-1", { name: "x" }, {}, definition, { requestRender() {} }, h.projectDir);
	component.setArgsComplete?.();
	component.markExecutionStarted();
	const raw = component.render(80);
	assert.deepEqual(raw.filter(hasBg), [], "执行中也不该有底色（toolPendingBg 同样不画）");
	const visible = raw.map(plain).filter((line) => line.trim() !== "");
	assert.deepEqual(visible, ["• Memory Write (1 memory)"], `执行中只有组头、无成员行：${JSON.stringify(visible)}`);
});

// =============================================================================
// 连续 memory_read 合并成 Memory Read 组（用户 2026-12-15 定）
// =============================================================================

/** 带 toolCallId / invalidate 的渲染上下文（模拟 pi 真实渲染器上下文）。 */
function readContext(
	args: unknown,
	toolCallId: string,
	invalidate: () => void = () => {},
	expanded = false,
	overrides: { isPartial?: boolean; argsComplete?: boolean; executionStarted?: boolean; isError?: boolean } = {},
) {
	return {
		state: {} as Record<string, unknown>,
		isPartial: overrides.isPartial ?? false,
		isError: overrides.isError ?? false,
		args,
		toolCallId,
		invalidate,
		expanded,
		argsComplete: overrides.argsComplete,
		executionStarted: overrides.executionStarted,
	};
}

function readResult(name: string, description: string, body = "body", type = "project") {
	return {
		content: [
			{
				type: "text",
				text: `name: ${name}\ntype: ${type}\nmodified: 2026-12-15T00:00:00.000Z\ndescription: ${description}\n\n${body}`,
			},
		],
		details: { action: "read", name, type },
	};
}

function readCall(name: string) {
	return { type: "toolCall", name: "memory_read", arguments: { name } };
}

test("memory_read 单条折叠态也是 Memory Read 组形态（一号一行，标题带计数）", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	resetForTesting();
	arm();
	resetGroups();
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	let invalidated = 0;
	const ctx = readContext({ name: "one" }, "read-1", () => {
		invalidated += 1;
	});
	const callComponent = definition.renderCall({ name: "one" }, plainTheme, ctx);
	const result = readResult("one", "一句话说明", "body", "feedback");
	const resultComponent = definition.renderResult(result, { expanded: false }, plainTheme, ctx);
	assert.deepEqual(resultComponent.render(80), [], "折叠态结果正文不再单独画（由组长画行）");
	assert.equal(
		invalidated,
		0,
		"组长自身的结果到达不反向 invalidate（pi 的 invalidate 会重入 updateDisplay）",
	);
	const lines = callComponent.render(80).map(plain);
	assert.deepEqual(lines, ["• Memory Read (1 memory)", "  └ 1. one: 一句话说明"]);
	// 圆点走结局槽（成功后绿）、计数 muted、行分段着色
	const painted = definition.renderCall({ name: "one" }, paintedTheme, ctx).render(80);
	assert.match(painted[0]!, /success\(\u2022\).*muted\( \(1 memory\)\)/);
	assert.ok(painted[1]!.includes("dim(└ )muted(1. )syntaxKeyword(one)muted(: )text(一句话说明)"));
	resetForTesting();
});

test("连续四条 memory_read 合并成一组：编号逐行、不折行、超宽截断补 …", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	resetForTesting();
	arm();
	resetGroups();
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	const specs = [
		["m1", "alpha", "第一条说明"],
		["m2", "beta", "第二条说明"],
		["m3", "gamma", "第三条说明"],
		["m4", "delta", "第四条说明"],
	] as const;
	const contexts = new Map<string, ReturnType<typeof readContext>>();
	let leaderComponent: { render(width: number): string[] } | undefined;
	for (const [id, name, description] of specs) {
		const ctx = readContext({ name }, id);
		contexts.set(id, ctx);
		const callComponent = definition.renderCall({ name }, plainTheme, ctx);
		if (id === "m1") leaderComponent = callComponent;
		else assert.deepEqual(callComponent.render(80), [], `${id} 非组长折叠态必须不画`);
		const resultComponent = definition.renderResult(readResult(name, description), { expanded: false }, plainTheme, ctx);
		assert.deepEqual(resultComponent.render(80), []);
	}
	assert.ok(leaderComponent);
	const lines = leaderComponent!.render(80).map(plain);
	assert.deepEqual(lines, [
		"• Memory Read (4 memories)",
		"  │ 1. alpha: 第一条说明",
		"  │ 2. beta: 第二条说明",
		"  │ 3. gamma: 第三条说明",
		"  └ 4. delta: 第四条说明",
	]);

	// 超窄宽度：长描述截断补 …，行数不变（不折行）
	resetForTesting();
	arm();
	resetGroups();
	const longTexts = ["很长很长很长很长的描述一", "很长很长很长很长的描述二", "很长很长很长很长的描述三", "很长很长很长很长的描述四"];
	let narrowLeader: { render(width: number): string[] } | undefined;
	for (let i = 0; i < 4; i += 1) {
		const id = `n${i + 1}`;
		const name = `memory-${i + 1}`;
		const ctx = readContext({ name }, id);
		const callComponent = definition.renderCall({ name }, plainTheme, ctx);
		if (i === 0) narrowLeader = callComponent;
		definition.renderResult(readResult(name, longTexts[i]!), { expanded: false }, plainTheme, ctx);
	}
	const narrow = narrowLeader!.render(34).map(plain);
	assert.equal(narrow.length, 5, `标题 1 行 + 4 条正文，不得折行：${JSON.stringify(narrow)}`);
	for (const line of narrow.slice(1)) {
		assert.ok(visibleWidthOf(line) <= 34, `行宽不得超 34：${JSON.stringify(line)}`);
		assert.ok(line.endsWith("…"), `超宽必须补 …：${JSON.stringify(line)}`);
	}
	resetForTesting();
});

test("memory_read 展开态（ctrl+o）沿用单条详细块：看完整 description 与正文", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	resetForTesting();
	arm();
	resetGroups();
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	const ctx = readContext({ name: "one" }, "expand-1", () => {}, true);
	const result = readResult("one", "一句话说明", "body line");
	const callComponent = definition.renderCall({ name: "one" }, plainTheme, ctx);
	const expandedComponent = definition.renderResult(result, { expanded: true }, plainTheme, ctx);
	const title = plain(callComponent.render(80)[0]!);
	assert.equal(title, "• memory_read (project · 2026-12-15 00:00:00)", "展开态用原有标题，不显示组头");
	const expanded = expandedComponent.render(80).map(plain);
	const joined = expanded.join("\n");
	assert.ok(joined.includes("name: one"), `展开态含 name：${joined}`);
	assert.ok(joined.includes("description: 一句话说明"), `展开态含 description：${joined}`);
	assert.ok(joined.includes("body line"), `展开态含正文：${joined}`);
	resetForTesting();
});

test("参数还在流的帧不画孤立的 `• memory_read` / `• memory_write` 标题（用户 2026-12-22 报）", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	resetForTesting();
	arm();
	resetGroups();
	for (const toolName of ["memory_read", "memory_write"] as const) {
		const definition = h.extension.tools.get(toolName)!.definition as any;
		// 每个子用例都从空分组开始（否则同类的几条会并进同一组，后面的变成非组长）。
		// pi 的流式帧：args 还是半截（多半是 `{}`）、argsComplete 未置、结果未回。
		resetGroups();
		const streaming = readContext({}, `stream-${toolName}`, () => {}, false, {
			isPartial: true,
			argsComplete: false,
			executionStarted: false,
		});
		assert.deepEqual(
			definition.renderCall({}, plainTheme, streaming).render(80),
			[],
			`${toolName}：参数还在流时不得画孤立标题（旧实现退回 base 渲染器画 \`• ${toolName}\`）`,
		);
		// 参数已吐完（message_end → setArgsComplete）但结果未回：照旧只画组头。
		resetGroups();
		const complete = readContext({ name: "one" }, `complete-${toolName}`, () => {}, false, {
			isPartial: true,
			argsComplete: true,
		});
		const lines = definition.renderCall({ name: "one" }, plainTheme, complete).render(80).map(plain);
		assert.ok(
			lines[0]!.startsWith(toolName === "memory_read" ? "• Memory Read" : "• Memory Write"),
			`${toolName}：参数齐了就该画合并组头：${JSON.stringify(lines)}`,
		);
		// 工具已开始执行（executionStarted）但没置 argsComplete：同样按已齐处理，不能永久隐身。
		resetGroups();
		const executing = readContext({ name: "one" }, `exec-${toolName}`, () => {}, false, {
			isPartial: true,
			argsComplete: false,
			executionStarted: true,
		});
		assert.ok(
			definition.renderCall({ name: "one" }, plainTheme, executing).render(80).length > 0,
			`${toolName}：已开始执行的块不能因为 argsComplete 恒 false 而隐身`,
		);
		// 被 Esc 中断的块：pi 只调 updateResult（isPartial 置 false）、不置 argsComplete 也不补 args
		// —— 必须回到可见态，否则那个块的报错永远看不到。
		resetGroups();
		const aborted = readContext({}, `abort-${toolName}`, () => {}, false, {
			isPartial: false,
			argsComplete: false,
		});
		assert.ok(
			definition.renderCall({}, plainTheme, aborted).render(80).length > 0,
			`${toolName}：被中断的块不得永久隐身`,
		);
	}
	resetForTesting();
});

test("历史重建（/resume、/reload）不调 setArgsComplete：isPartial=false 的块照旧画组", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	resetForTesting();
	arm();
	resetGroups();
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	// pi 重建历史时只 new 组件 → updateResult，argsComplete 恒 false。
	const ctx = readContext({ name: "one" }, "history-1", () => {}, false, {
		isPartial: false,
		argsComplete: false,
	});
	const callComponent = definition.renderCall({ name: "one" }, plainTheme, ctx);
	definition.renderResult(readResult("one", "说明"), { expanded: false }, plainTheme, ctx);
	assert.deepEqual(
		callComponent.render(80).map(plain),
		["• Memory Read (1 memory)", "  └ 1. one: 说明"],
		"历史块的终态信号是 isPartial=false，不能当流式帧遮掉",
	);
	resetForTesting();
});

test("未 armed 的单条 memory_read 也走组形态（本地单成员回退）", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	resetForTesting();
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	const ctx = readContext({ name: "one" }, "standalone-1");
	const callComponent = definition.renderCall({ name: "one" }, plainTheme, ctx);
	definition.renderResult(readResult("one", "说明"), { expanded: false }, plainTheme, ctx);
	assert.deepEqual(callComponent.render(80).map(plain), ["• Memory Read (1 memory)", "  └ 1. one: 说明"]);
	resetForTesting();
});

test("message_end 重放接线：旁白会拆组，紧邻的 memory_read 仍合并", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	const handlers = h.extension.handlers.get("message_end") ?? [];
	assert.ok(handlers.length > 0, "memory 扩展必须注册 message_end 处理");
	const emit = async (content: unknown[]) => {
		for (const handler of handlers) await handler({ type: "message_end", message: { role: "assistant", content } }, {});
	};

	resetForTesting();
	const m1 = readCall("a");
	const m2 = readCall("b");
	Object.assign(m1, { id: "msg-1" });
	Object.assign(m2, { id: "msg-2" });
	await emit([m1, { type: "text", text: "旁白" }, m2]);
	const c1 = readContext({ name: "a" }, "msg-1");
	const c2 = readContext({ name: "b" }, "msg-2");
	const l1 = definition.renderCall({ name: "a" }, plainTheme, c1).render(80).map(plain);
	const l2 = definition.renderCall({ name: "b" }, plainTheme, c2).render(80).map(plain);
	assert.equal(l1[0], "• Memory Read (1 memory)");
	assert.equal(l2[0], "• Memory Read (1 memory)", "旁白隔开的第二条必须另起一组");

	resetForTesting();
	const m3 = Object.assign(readCall("c"), { id: "msg-3" });
	const m4 = Object.assign(readCall("d"), { id: "msg-4" });
	await emit([m3, m4]);
	const c3 = readContext({ name: "c" }, "msg-3");
	const c4 = readContext({ name: "d" }, "msg-4");
	const leader3 = definition.renderCall({ name: "c" }, plainTheme, c3).render(80).map(plain);
	const follower4 = definition.renderCall({ name: "d" }, plainTheme, c4).render(80);
	assert.equal(leader3[0], "• Memory Read (2 memories)");
	assert.deepEqual(follower4, [], "同组非组长不另画块");
	resetForTesting();
});

test("不带 name 的 memory_read 列表保持原有渲染，不参与分组", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	resetForTesting();
	arm();
	resetGroups();
	const definition = h.extension.tools.get("memory_read")!.definition as any;
	const ctx = readContext({}, "list-1");
	const result = {
		content: [{ type: "text", text: "- one (user) — first\n- two (user) — second" }],
		details: { action: "list", count: 2 },
	};
	const title = plain(definition.renderCall({}, plainTheme, ctx).render(80)[0]!);
	assert.equal(title, "• memory_read", "列表调用不走 Memory Read 组头");
	const lines = definition.renderResult(result, { expanded: false }, plainTheme, ctx).render(80).map(plain);
	assert.deepEqual(lines, ["  │ - one (user) — first", "  └ - two (user) — second"]);
	resetForTesting();
});

test("连续 memory_read 经 pi 真组件渲染合并：组长画出全部行、非组长不画", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	resetForTesting();
	arm();
	resetGroups();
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
			setArgsComplete?: () => void;
			markExecutionStarted: () => void;
			updateResult: (result: unknown, isPartial?: boolean) => void;
			render: (width: number) => string[];
		};
	};
	pi.initTheme("dark");
	const definition = h.extension.tools.get("memory_read")!.definition;
	const make = (id: string, name: string, description: string) => {
		const component = new pi.ToolExecutionComponent(
			"memory_read",
			id,
			{ name },
			{},
			definition,
			{ requestRender() {} },
			h.projectDir,
		);
		component.setArgsComplete?.();
		component.markExecutionStarted();
		component.updateResult(readResult(name, description), false);
		return component;
	};
	const first = make("real-1", "one", "第一条");
	const second = make("real-2", "two", "第二条");
	// 非组长自己的块一行不画；组长块包含整组两行。
	assert.deepEqual(
		second.render(80).map(plain).filter((line) => line.trim() !== ""),
		[],
		"同组非组长组件必须空",
	);
	const visible = first.render(80).map(plain).filter((line) => line.trim() !== "");
	assert.deepEqual(
		visible,
		["• Memory Read (2 memories)", "  │ 1. one: 第一条", "  └ 2. two: 第二条"],
		`经 pi 真组件渲染只能是组头 + 两行，不得回退成结果全文：${JSON.stringify(visible)}`,
	);
	resetForTesting();
});

test("连续 memory_write 合并成 Memory Write 组：逐行编号，展开态仍是原详细块", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	resetForTesting();
	arm();
	resetGroups();
	const definition = h.extension.tools.get("memory_write")!.definition as any;
	const specs = [
		["write-1", "w-one", "说明一", "project"],
		["write-2", "w-two", "说明二", "feedback"],
		["write-3", "w-three", "说明三", "reference"],
	] as const;
	let leaderComponent: { render(width: number): string[] } | undefined;
	for (const [id, name, description, type] of specs) {
		const args = { name, description, type, content: "body" };
		const ctx = readContext(args, id);
		const callComponent = definition.renderCall(args, plainTheme, ctx);
		if (id === "write-1") leaderComponent = callComponent;
		else assert.deepEqual(callComponent.render(80), [], `${id} 非组长折叠态不画`);
		const result = {
			content: [{ type: "text", text: `Updated memory "${name}" (${type}). Index: 4 memories.` }],
			details: { action: "updated", name, type, modified: "2026-12-15T15:26:39.000Z", lints: [] },
		};
		assert.deepEqual(definition.renderResult(result, { expanded: false }, plainTheme, ctx).render(80), []);
	}
	assert.deepEqual(leaderComponent!.render(80).map(plain), [
		"• Memory Write (3 memories)",
		"  │ 1. w-one: 说明一",
		"  │ 2. w-two: 说明二",
		"  └ 3. w-three: 说明三",
	]);

	// 展开态（ctrl+o）：仍走原有单条详细块，不显示组头
	const expandedArgs = { name: "w-one", description: "说明一", type: "project", content: "body line" };
	const expandedCtx = readContext(expandedArgs, "write-expanded", () => {}, true);
	const expandedCall = definition.renderCall(expandedArgs, plainTheme, expandedCtx);
	const expandedResult = definition.renderResult(
		{
			content: [{ type: "text", text: 'Updated memory "w-one" (project). Index: 4 memories.' }],
			details: { action: "updated", name: "w-one", type: "project", modified: "2026-12-15T15:26:39.000Z", lints: [] },
		},
		{ expanded: true },
		plainTheme,
		expandedCtx,
	);
	assert.equal(
		plain(expandedCall.render(80)[0]!),
		"• memory_write (project · 2026-12-15 15:26:39)",
		"展开态用原标题，不显示组头",
	);
	const expandedText = expandedResult.render(80).map(plain).join("\n");
	assert.ok(expandedText.includes("name: w-one"), `展开态含 name：${expandedText}`);
	assert.ok(expandedText.includes("body line"), `展开态含 content：${expandedText}`);
	resetForTesting();
});

test("read 与 write 混排严格断组；失败的 write 行尾显示错误原因", { skip }, async () => {
	const h = await loadHarness();
	cleanup.push(() => fs.rmSync(h.root, { recursive: true, force: true }));
	const handlers = h.extension.handlers.get("message_end") ?? [];
	const emit = async (content: unknown[]) => {
		for (const handler of handlers) await handler({ type: "message_end", message: { role: "assistant", content } }, {});
	};
	resetForTesting();
	const readDef = h.extension.tools.get("memory_read")!.definition as any;
	const writeDef = h.extension.tools.get("memory_write")!.definition as any;
	const r1 = Object.assign(readCall("a"), { id: "mix-r1" });
	const w1 = Object.assign({ type: "toolCall", name: "memory_write", arguments: { name: "b", description: "desc-b", type: "project", content: "c" } }, { id: "mix-w1" });
	const w2 = Object.assign({ type: "toolCall", name: "memory_write", arguments: { name: "bad", description: "desc-bad", type: "project", content: "c" } }, { id: "mix-w2" });
	await emit([r1, w1, w2]);
	const readCtx = readContext({ name: "a" }, "mix-r1");
	const w1Ctx = readContext({ name: "b", description: "desc-b", type: "project", content: "c" }, "mix-w1");
	const w2Ctx = readContext({ name: "bad", description: "desc-bad", type: "project", content: "c" }, "mix-w2");
	const readLines = readDef.renderCall({ name: "a" }, plainTheme, readCtx).render(80).map(plain);
	const w1Call = writeDef.renderCall({ name: "b", description: "desc-b", type: "project", content: "c" }, plainTheme, w1Ctx);
	const w2Call = writeDef.renderCall({ name: "bad", description: "desc-bad", type: "project", content: "c" }, plainTheme, w2Ctx);
	assert.equal(readLines[0], "• Memory Read (1 memory)", "read 与 write 互插必须拆开");
	writeDef.renderResult(
		{
			content: [{ type: "text", text: 'Saved memory "b" (project). Index: 3 memories.' }],
			details: { action: "created", name: "b", type: "project", modified: "2026-12-15T15:26:39.000Z", lints: [] },
		},
		{ expanded: false },
		plainTheme,
		w1Ctx,
	);
	writeDef.renderResult(
		{
			content: [{ type: "text", text: 'Invalid memory name "bad": use short-kebab-case.' }],
			details: { action: "rejected", name: "bad" },
		},
		{ expanded: false },
		plainTheme,
		w2Ctx,
	);
	assert.deepEqual(w1Call.render(80).map(plain), [
		"• Memory Write (2 memories)",
		"  │ 1. b: desc-b",
		"  └ 2. bad: Invalid memory name \"bad\": use short-kebab-case.",
	], "连续两条 write 合并，失败行用错误原因做行尾");
	assert.deepEqual(w2Call.render(80), [], "同组非组长不画");
	resetForTesting();
});

function visibleWidthOf(text: string): number {
	let width = 0;
	for (const ch of Array.from(text)) {
		const code = ch.codePointAt(0) ?? 0;
		const wide =
			code >= 0x1100 &&
			(code <= 0x115f ||
				code === 0x2329 ||
				code === 0x232a ||
				(code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
				(code >= 0xac00 && code <= 0xd7a3) ||
				(code >= 0xf900 && code <= 0xfaff) ||
				(code >= 0xfe30 && code <= 0xfe6f) ||
				(code >= 0xff00 && code <= 0xff60) ||
				(code >= 0xffe0 && code <= 0xffe6) ||
				(code >= 0x20000 && code <= 0x3fffd));
		width += wide ? 2 : 1;
	}
	return width;
}
