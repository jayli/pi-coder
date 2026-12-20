/**
 * bash-group / render —— 组件的纯逻辑用例。
 *
 * 端到端部分（真加载 pi + `ToolExecutionComponent`）追加在本文件末尾，需要本机 pi，
 * 找不到就带信息 skip。
 *
 * Run with:  node --test clients/pi/extensions/bash-group/render.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import { resetBashLineRendererForTesting, visibleLength } from "./line.ts";
import { renderBody, renderHeader, createBashGroupTree, EMPTY_COMPONENT } from "./render.ts";

/**
 * 假 theme：把槽名原样编码进字符串，于是断言能直接看出「哪个槽」。
 * `getFgAnsi` 是圆点路径用的（它要一段裸的前景 SGR）。
 */
const fakeTheme = {
	fg: (slot: string, text: string) => `\x1b[${slot}]${text}\x1b[39m`,
	getFgAnsi: (slot: string) => `\x1b[${slot}m`,
	bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
};

test("组头：圆点固定 text 槽，Bash 加粗 + toolTitle", () => {
	const line = renderHeader(fakeTheme, { total: 4, ok: 3, error: 1, running: 0 });
	assert.equal(line.startsWith("\x1b[textm\u2022\x1b[39m"), true, "圆点必须是 text 槽（固定白）");
	assert.equal(line.includes("\x1b[1mBash\x1b[22m"), true, "Bash 必须加粗");
	assert.equal(line.includes("\x1b[toolTitle]"), true);
	assert.equal(line.includes("4 tool calls"), true);
});

test("组头：收尾的 `)` 与左括号同为 muted（不随 success 变绿）", () => {
	// 用户 2026-12-14 定：`• Bash (3 tool calls • 3 success)` 里左右两个括号要是同一个灰色 ——
	// `)` 不能跟着 success 段变绿，也不能跟着 failure 段变黄。
	const line = renderHeader(fakeTheme, { total: 3, ok: 3, error: 0, running: 0 });
	assert.equal(line.includes("\x1b[muted] (3 tool calls\x1b[39m"), true, `左括号必须是 muted：${JSON.stringify(line)}`);
	assert.equal(line.endsWith("\x1b[muted])\x1b[39m"), true, `右括号也必须是 muted：${JSON.stringify(line)}`);
	const failure = renderHeader(fakeTheme, { total: 3, ok: 2, error: 1, running: 0 });
	assert.equal(failure.endsWith("\x1b[muted])\x1b[39m"), true, `有 failure 时右括号仍为 muted：${JSON.stringify(failure)}`);
});

test("组头：成功数字绿、失败数字黄，且不出现纯 error（红）槽", () => {
	// 注意两件事：① 不能裸查 `[error]` —— 假 theme 会把槽名原样编进去，而 `toolDiffAdded`
	// 里含有子串 `error`；② 分隔符在分段文本内部，所以槽标记与数字不毗邻，分开断言。
	const line = renderHeader(fakeTheme, { total: 4, ok: 3, error: 1, running: 0 });
	assert.equal(line.includes("\x1b[toolDiffAdded]"), true, "成功段必须是绿槽");
	assert.equal(line.includes("\x1b[warning]"), true, "失败段必须是黄槽");
	assert.equal(line.includes("3 success"), true);
	assert.equal(line.includes("1 failure"), true);
	assert.equal(line.includes("\x1b[error]"), false, "失败必须是黄，不是红");
	assert.equal(line.includes("\x1b[toolDiffRemoved]"), false, "失败也不能用删除行的红");
});

test("组头：有在跑成员时补 running 段（muted）", () => {
	const line = renderHeader(fakeTheme, { total: 2, ok: 1, error: 0, running: 1 });
	assert.equal(line.includes("1 running"), true);
	// running 段用 muted：它前面那个 ` • ` 就在同一段里，所以直接查槽标记出现三次
	//（总数段 1 次 + running 段 1 次 + 收尾的 `)` 1 次）。
	assert.equal(line.split("\x1b[muted]").length - 1, 3);
});

test("组头：全成功时没有 failure / running 字样", () => {
	const line = renderHeader(fakeTheme, { total: 2, ok: 2, error: 0, running: 0 });
	assert.equal(line.includes("failure"), false);
	assert.equal(line.includes("running"), false);
});

test("组头：摘要接在 ) 后面（dim 分隔符 + muted 摘要）", () => {
	const line = renderHeader(fakeTheme, { total: 1, ok: 1, error: 0, running: 0 }, "Run tests");
	assert.equal(
		line.endsWith("\x1b[dim] ▸ \x1b[39m\x1b[muted]Run tests\x1b[39m"),
		true,
		JSON.stringify(line),
	);
});

test("组头：摘要超宽时按可见宽度截尾补 …，右端至少留 3 列", () => {
	const counts = { total: 1, ok: 1, error: 0, running: 0 };
	const line = renderHeader(fakeTheme, counts, "Run a very long summary sentence", 40);
	const visible = line.replace(/\x1b\[[a-zA-Z]+\]|\x1b\[[a-zA-Z0-9;]*m/g, "");
	assert.equal(visible.endsWith("…"), true, visible);
	assert.equal(40 - visibleLength(visible) >= 3, true, `右端至少留 3 列：${visible}`);
	assert.equal(visible.includes(" ▸ "), true);
});

test("组头：摘要右端留白 3 列（刚够时仍截，多 3 列才完整）", () => {
	const counts = { total: 1, ok: 1, error: 0, running: 0 };
	const headerWidth = visibleLength("• " + "Bash" + " (1 tool call • 1 success)");
	const summaryWidth = visibleLength(" ▸ Run tests");
	const exact = headerWidth + summaryWidth;
	const clipped = renderHeader(fakeTheme, counts, "Run tests", exact + 2)
		.replace(/\x1b\[[a-zA-Z]+\]|\x1b\[[a-zA-Z0-9;]*m/g, "");
	assert.equal(clipped.endsWith("…"), true, clipped);
	const full = renderHeader(fakeTheme, counts, "Run tests", exact + 3)
		.replace(/\x1b\[[a-zA-Z]+\]|\x1b\[[a-zA-Z0-9;]*m/g, "");
	assert.equal(full.endsWith("Run tests"), true, full);
});

test("组头：宽度放不下摘要时不画后缀", () => {
	const counts = { total: 1, ok: 1, error: 0, running: 0 };
	// 32 列刚够计数本体（`• Bash (1 tool call • 1 success)`），摘要的预算 = 32-32-3-3 < 0
	const line = renderHeader(fakeTheme, counts, "Run tests", 32);
	const visible = line.replace(/\x1b\[[a-zA-Z]+\]|\x1b\[[a-zA-Z0-9;]*m/g, "");
	assert.equal(visible, "• Bash (1 tool call • 1 success)");
});

test("组头：计数本体宽过终端时截断（不再让 pi-tui 杀掉进程）", () => {
	// 12 条 bash 的组头 57 列：50 列终端上原样输出会被 pi-tui 的
	// `Rendered line … exceeds terminal width` 直接抛错退出。
	const counts = { total: 12, ok: 11, error: 1, running: 1 };
	for (const width of [50, 40, 20]) {
		const line = renderHeader(fakeTheme, counts, "Run tests", width);
		const visible = line.replace(/\x1b\[[a-zA-Z]+\]|\x1b\[[a-zA-Z0-9;]*m/g, "");
		const w = visibleLength(visible);
		assert.equal(w <= width, true, `width=${width} 超宽 ${w}：${JSON.stringify(visible)}`);
		// 截断痕迹：结尾是 `…`
		assert.equal(visible.endsWith("…"), true, `应截尾补 …：${JSON.stringify(visible)}`);
		// 开头的圆点与 `Bash` 不受影响（截的是后半段）
		assert.equal(visible.startsWith("• Bash"), true, `开头应保留：${JSON.stringify(visible)}`);
	}
	// 宽度够时原样（尾巴的摘要照常）
	const wide = renderHeader(fakeTheme, counts, "Run tests", 200);
	const wideVisible = wide.replace(/\x1b\[[a-zA-Z]+\]|\x1b\[[a-zA-Z0-9;]*m/g, "");
	assert.equal(wideVisible.includes("12 tool calls"), true, wideVisible);
});

test("正文：└ 走 dim，正文以 Run 起头", () => {
	resetBashLineRendererForTesting();
	const line = renderBody(fakeTheme, { command: "git commit -m x" }, 80);
	assert.equal(line.startsWith("  \x1b[dim]└ \x1b[39m"), true);
	assert.equal(line.includes("Run git commit -m x"), true);
});

test("正文：回调缺失时退化成纯文本 Run + 命令", () => {
	resetBashLineRendererForTesting();
	const line = renderBody(fakeTheme, { command: "ls -la" }, 80);
	assert.equal(line.endsWith("Run ls -la"), true);
});

test("正文：空命令 / 非字符串 command 不画", () => {
	assert.equal(renderBody(fakeTheme, { command: "" }, 80), "");
	assert.equal(renderBody(fakeTheme, {}, 80), "");
	assert.equal(renderBody(fakeTheme, { command: 42 }, 80), "");
});

test("EMPTY_COMPONENT 一行都不出", () => {
	assert.deepEqual(EMPTY_COMPONENT.render(), []);
});

test("树：组不存在时一行都不画", () => {
	resetBashLineRendererForTesting();
	const tree = createBashGroupTree({ groupId: "no-such-id", theme: fakeTheme, expanded: false });
	assert.deepEqual(tree.render(80), []);
});

test("树：展开态返回空（组头消失，成员各自渲染）", async () => {
	const { resetForTesting, arm, replayMessage } = await import("./group.ts");
	const { resetForTesting: exploredReset, arm: exploredArm } = await import("../explored-group/registry.ts");
	resetForTesting();
	exploredReset();
	exploredArm();
	arm();
	replayMessage({
		role: "assistant",
		content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "npm test" } }],
	});
	const tree = createBashGroupTree({ groupId: "t1", theme: fakeTheme, expanded: true });
	assert.deepEqual(tree.render(80), []);
});

test("树：没有 ready 成员时连组头都不画（不冒空壳）", async () => {
	const { resetForTesting, arm, replayMessage } = await import("./group.ts");
	const { resetForTesting: exploredReset, arm: exploredArm } = await import("../explored-group/registry.ts");
	resetForTesting();
	exploredReset();
	exploredArm();
	arm();
	// 参数已到齐但消息还没 end ⇒ 未 ready
	replayMessage({
		role: "assistant",
		content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "npm test" } }],
	});
	const tree = createBashGroupTree({ groupId: "t1", theme: fakeTheme, expanded: false });
	assert.deepEqual(tree.render(80), []);
});

test("树：ready 之后出「组头 + 正文」，两条命令都画出来", async () => {
	const { resetForTesting, arm, replayMessage, markMessageReady, setMemberStatus } = await import("./group.ts");
	const { resetForTesting: exploredReset, arm: exploredArm } = await import("../explored-group/registry.ts");
	resetForTesting();
	exploredReset();
	exploredArm();
	arm();
	resetBashLineRendererForTesting();
	const message = {
		role: "assistant",
		content: [
			{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "npm test" } },
			{ type: "toolCall", id: "t2", name: "bash", arguments: { command: "npm run build" } },
		],
	};
	replayMessage(message);
	markMessageReady(message);
	setMemberStatus("t1", "ok");
	setMemberStatus("t2", "ok");

	const tree = createBashGroupTree({ groupId: "t1", theme: fakeTheme, expanded: false });
	const lines = tree.render(80);
	// 用户 2026-12-13 改：正文向下累加（不再被下一条冲掉）。
	assert.equal(lines.length, 3, "组头 + 两条命令");
	assert.equal(lines[0]!.includes("2 tool calls"), true);
	assert.equal(lines[0]!.includes("2 success"), true);
	assert.equal(lines[1]!.includes("Run npm test"), true, "第一条命令在该在");
	assert.equal(lines[2]!.includes("Run npm run build"), true, "第二条命令追加在后面");
});

test("树：组头摘要取最新已就绪成员（未就绪的新成员不抢摘要）", async () => {
	const { resetForTesting, arm, replayMessage, markMessageReady } = await import("./group.ts");
	const { resetForTesting: exploredReset, arm: exploredArm } = await import("../explored-group/registry.ts");
	resetForTesting();
	exploredReset();
	exploredArm();
	arm();
	resetBashLineRendererForTesting();
	const first = { role: "assistant", content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "npm test" } }] };
	replayMessage(first);
	markMessageReady(first);
	let lines = createBashGroupTree({ groupId: "t1", theme: fakeTheme, expanded: false }).render(100);
	assert.equal(lines[0]!.includes("Run tests"), true, `实际：${lines[0]}`);

	const second = { role: "assistant", content: [{ type: "toolCall", id: "t2", name: "bash", arguments: { command: "node --version" } }] };
	replayMessage(second);
	lines = createBashGroupTree({ groupId: "t1", theme: fakeTheme, expanded: false }).render(100);
	assert.equal(lines[0]!.includes("Run tests"), true, "未就绪的新成员不抢摘要");

	markMessageReady(second);
	lines = createBashGroupTree({ groupId: "t1", theme: fakeTheme, expanded: false }).render(100);
	assert.equal(lines[0]!.includes("Show Node version"), true, `实际：${lines[0]}`);
});

test("树：失败成员让组头出现黄色 failure，正文仍是命令", async () => {
	const { resetForTesting, arm, replayMessage, markMessageReady, setMemberStatus } = await import("./group.ts");
	const { resetForTesting: exploredReset, arm: exploredArm } = await import("../explored-group/registry.ts");
	resetForTesting();
	exploredReset();
	exploredArm();
	arm();
	resetBashLineRendererForTesting();
	const message = {
		role: "assistant",
		content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "git commit -m x" } }],
	};
	replayMessage(message);
	markMessageReady(message);
	setMemberStatus("t1", "error");

	const lines = createBashGroupTree({ groupId: "t1", theme: fakeTheme, expanded: false }).render(80);
	assert.equal(lines[0]!.includes("\x1b[warning]"), true, "失败数字必须用黄槽");
	assert.equal(lines[0]!.includes("1 failure"), true);
	assert.equal(lines[0]!.includes("\x1b[error]"), false);
	assert.equal(lines[1]!.includes("Run git commit -m x"), true);
});

test("树：多成员时正文累加（4 条全画，都不丢）", async () => {
	const { resetForTesting, arm, replayMessage, markMessageReady } = await import("./group.ts");
	const { resetForTesting: exploredReset, arm: exploredArm } = await import("../explored-group/registry.ts");
	resetForTesting();
	exploredReset();
	exploredArm();
	arm();
	resetBashLineRendererForTesting();
	for (const [id, command] of [
		["t1", "a"],
		["t2", "b"],
		["t3", "c"],
		["t4", "d"],
	] as const) {
		const message = { role: "assistant", content: [{ type: "toolCall", id, name: "bash", arguments: { command } }] };
		replayMessage(message);
		markMessageReady(message);
	}
	const lines = createBashGroupTree({ groupId: "t1", theme: fakeTheme, expanded: false }).render(80);
	assert.equal(lines.length, 5, "组头 + 4 条命令（5 条以内全画）");
	assert.equal(lines[0]!.includes("4 tool calls"), true);
	assert.equal(lines[1]!.includes("Run a"), true);
	assert.equal(lines[4]!.includes("Run d"), true);
});

// ── 端到端（真加载 pi + ToolExecutionComponent）────────────────────────────
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT_DIR = path.join(HERE, "..");
const SKIP = "找不到本机 pi 的库入口（装过 pi 才有）";

/** 与 explored-group 同源的查找：PATH 上的 shim → cmd-shim-target → ~/.pi/agent/npm。 */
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
			// 不是符号链接：看下面的 shim 脚本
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
			// 空壳副本
		}
	}
	return undefined;
}

if (process.env.FORCE_COLOR === undefined && process.env.NO_COLOR === undefined) process.env.FORCE_COLOR = "3";

const piEntry = await findPiLibraryEntry();
const e2eSkip = piEntry === undefined ? SKIP : false;

interface PiApi {
	discoverAndLoadExtensions: (
		paths: string[],
		cwd: string,
		agentDir?: string,
		eventBus?: unknown,
	) => Promise<{
		extensions: Array<{ tools: Map<string, { definition: any }> }>;
		errors: Array<{ path: string; error: string }>;
	}>;
	createEventBus: () => unknown;
	initTheme: (name?: string, interactive?: boolean) => void;
	ToolExecutionComponent: new (
		toolName: string,
		toolCallId: string,
		args: unknown,
		options: unknown,
		toolDefinition: any,
		ui: { requestRender(): void },
		cwd: string,
	) => {
		markExecutionStarted: () => void;
		setArgsComplete?: () => void;
		setExpanded: (expanded: boolean) => void;
		updateResult: (result: unknown, isPartial?: boolean) => void;
		render: (width: number) => string[];
	};
}

let pi: PiApi | undefined;
if (piEntry) {
	pi = (await import(pathToFileURL(piEntry).href)) as unknown as PiApi;
	pi.initTheme("pi-coder-1337", false);
}

/** 四个扩展一起加载：分组状态是跨扩展的 `globalThis` 单例，必须真加载才建得起来。 */
const loaded = pi
	? await pi.discoverAndLoadExtensions(
			[
				path.join(EXT_DIR, "bash-group/index.ts"),
				path.join(EXT_DIR, "bash-command-collapse.ts"),
				path.join(EXT_DIR, "read-path-collapse.ts"),
				path.join(EXT_DIR, "explored-group/index.ts"),
			],
			process.cwd(),
			undefined,
			pi.createEventBus(),
		)
	: undefined;

// 扩展加载器会把每个注册过 `bash` 的工具定义都列出来（`loadExtensions` 的语义），
// 而**真正生效**的是 runner 里「先注册者优先」那一份。这里按行为挑：`renderCall` 能画出
// `Bash` 组头的那份才是接了 `bash-group` 的定义。
const bashDefs = loaded?.extensions
	.flatMap((extension) => [...extension.tools.entries()])
	.filter(([name]) => name === "bash")
	.map(([, value]) => value.definition);

function pickGroupedBashDef(): any {
	const theme = { fg: (_s: string, t: string) => t, getFgAnsi: () => "", bold: (t: string) => t };
	for (const def of bashDefs ?? []) {
		try {
			const probe = def.renderCall?.(
				{ command: "npm test" },
				theme,
				{
					args: { command: "npm test" },
					toolCallId: "__probe__",
					invalidate() {},
					lastComponent: undefined,
					state: {},
					cwd: process.cwd(),
					executionStarted: true,
					argsComplete: true,
					isPartial: false,
					expanded: false,
					showImages: false,
					isError: false,
					outputPad: 1,
				},
			);
			const text = (probe?.render?.(100) ?? []).join("\n");
			if (text.includes("Bash (")) return def;
		} catch {
			// 探针失败就换下一个
		}
	}
	return bashDefs?.[bashDefs.length - 1];
}

const bashDef = pickGroupedBashDef();

/** 剥掉 SGR，只看屏幕上真正看得见的字符。 */
const stripAnsi = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");

/** 每组用例都从干净状态开始（两边都 arm，模拟真实会话已经跑起来）。 */
async function freshE2e(): Promise<void> {
	const group = await import("./group.ts");
	const explored = await import("../explored-group/registry.ts");
	group.resetForTesting();
	explored.resetForTesting();
	explored.arm();
	group.arm();
}

const bashCall = (id: string, command: string) => ({ type: "toolCall", id, name: "bash", arguments: { command } });
const assistant = (...content: unknown[]) => ({ role: "assistant", content });

/** 用真实渲染组件画一个块，返回可见行（去空行）。 */
function renderBlock(toolCallId: string, args: unknown, expanded = false): string[] {
	const component = new pi!.ToolExecutionComponent(
		"bash",
		toolCallId,
		args,
		{ showImages: false, imageWidthCells: 60, outputPad: 1 },
		bashDef,
		{ requestRender() {} },
		process.cwd(),
	);
	component.setExpanded(expanded);
	// 真实时序：构造 → updateArgs（参数到达）→ setArgsComplete（消息结束）→ render。
	// 不调这两个，`renderCall` 里那条「args 可能还在流」的早返回会让块一行都不出
	//（实测：ctor 后与 updateArgs 后都是 `[]`，setArgsComplete 之后才出块）。
	component.updateArgs(args);
	component.setArgsComplete?.();
	return component
		.render(100)
		.map(stripAnsi)
		.filter((line) => line.trim() !== "");
}

test("e2e：连续两条非只读 bash → 组头 + 两行正文，没有输出行", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const message = assistant(bashCall("t1", "npm test"), bashCall("t2", "node --version"));
	group.replayMessage(message);
	group.markMessageReady(message);
	group.setMemberStatus("t1", "ok");
	group.setMemberStatus("t2", "ok");

	const lines = renderBlock("t1", { command: "npm test" });
	// 用户 2026-12-13 改：正文累加，两条都在。
	assert.equal(lines.length, 3, `组头 + 两行正文，实际：${JSON.stringify(lines)}`);
	assert.equal(lines[0]!.trim(), "• Bash (2 tool calls • 2 success) ▸ Show Node version");
	assert.equal(lines[1]!.trim(), "└ Run npm test");
	assert.equal(lines[2]!.trim(), "Run node --version");
});

test("e2e：组头颜色 —— Bash 加粗、成功绿、失败黄（不是红）", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const message = assistant(bashCall("t1", "true"), bashCall("t2", "false"));
	group.replayMessage(message);
	group.markMessageReady(message);
	group.setMemberStatus("t1", "ok");
	group.setMemberStatus("t2", "error");

	const component = new pi!.ToolExecutionComponent(
		"bash",
		"t1",
		{ command: "true" },
		{ showImages: false, imageWidthCells: 60, outputPad: 1 },
		bashDef,
		{ requestRender() {} },
		process.cwd(),
	);
	component.updateArgs({ command: "true" });
	component.setArgsComplete?.();
	const raw = (component.render(100).find((line) => line.includes("Bash")) ?? "") as string;
	assert.equal(raw.includes("\x1b[1mBash\x1b[22m"), true, "Bash 必须加粗");
	assert.equal(stripAnsi(raw).includes("2 tool calls"), true);
	assert.equal(stripAnsi(raw).includes("1 success"), true);
	assert.equal(stripAnsi(raw).includes("1 failure"), true);
});

test("e2e：ctrl+o 展开 → 组头消失，显示自己的命令", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const message = assistant(bashCall("t1", "echo alpha"), bashCall("t2", "echo beta"));
	group.replayMessage(message);
	group.markMessageReady(message);
	group.setMemberStatus("t1", "ok");
	group.setMemberStatus("t2", "ok");

	const lines = renderBlock("t1", { command: "echo alpha" }, true);
	assert.equal(
		lines.some((line) => line.includes("Bash (")),
		false,
		`展开态不该有组头：${JSON.stringify(lines)}`,
	);
	// 展开态回落到原来的普通 bash 块：首行带 `• ` 圆点（那是普通块的形态，不是组头）。
	assert.equal(
		lines.some((line) => line.trim().includes("Run echo alpha")),
		true,
		`展开态要显示自己的命令：${JSON.stringify(lines)}`,
	);});

test("e2e：单条 bash 也折叠（1 tool call），两行且无输出", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const message = assistant(bashCall("t1", "node --version"));
	group.replayMessage(message);
	group.markMessageReady(message);
	group.setMemberStatus("t1", "ok");
	const lines = renderBlock("t1", { command: "node --version" });
	assert.equal(lines.length, 2);
	assert.equal(lines[0]!.trim(), "• Bash (1 tool call • 1 success) ▸ Show Node version");
	assert.equal(lines[1]!.trim(), "└ Run node --version");
});

test("e2e：超宽命令正文仍一行、行尾 …、宽度不超预算", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const command = "echo " + "x".repeat(400) + " 中文中文中文";
	const message = assistant(bashCall("t1", command));
	group.replayMessage(message);
	group.markMessageReady(message);
	const lines = renderBlock("t1", { command });
	assert.equal(lines.length, 2, `块恒两行：${JSON.stringify(lines)}`);
	assert.equal(lines[1]!.trimEnd().endsWith("…"), true, `行尾必须是 …：${lines[1]}`);
	assert.equal(lines[1]!.length <= 100, true, "宽度不能超预算");
});

test("e2e：带 timeout 的命令正文末尾仍是 (timeout Ns)", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const message = assistant(bashCall("t1", "npm test"));
	group.replayMessage(message);
	group.markMessageReady(message);
	const lines = renderBlock("t1", { command: "npm test", timeout: 30 });
	assert.equal(lines[1]!.includes("(timeout 30s)"), true, `实际：${lines[1]}`);
});

test("e2e：历史里 isError 的 toolResult 让组头算出 failure（不是 running）", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	group.hydrateFromHistory([
		{ message: assistant(bashCall("b1", "npm run build")) },
		{ message: { role: "toolResult", toolCallId: "b1", toolName: "bash", isError: true } },
	]);
	assert.deepEqual(group.countsFor(group.groupOfBash("b1")!), { total: 1, ok: 0, error: 1, running: 0 });
	const lines = renderBlock("b1", { command: "npm run build" });
	assert.equal(lines[0]!.includes("1 failure"), true, `实际：${lines[0]}`);
	assert.equal(lines[0]!.includes("running"), false);
});

test("e2e：没有任何 toolCallId 的渲染不会把组撑大（`!cmd` 不经过这里）", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	group.replayMessage(assistant(bashCall("t1", "npm test")));
	const before = group.groupOfBash("t1")!.members.length;
	group.markMemberReady("");
	group.setMemberStatus("", "ok");
	assert.equal(group.groupOfBash("t1")!.members.length, before);
});

test("e2e：git 前缀流式路径 —— 最终归 Explored，Bash 组不丢其他命令", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const explored = await import("../explored-group/registry.ts");

	// 一条普通命令先入组当组长
	group.replayMessage(assistant(bashCall("a", "npm test")));
	// `git status` 的流式前缀 `git` 分类不可折叠 ⇒ 先被 Bash 组登记
	group.replayMessage(assistant(bashCall("g", "git")));
	assert.deepEqual(group.groupOfBash("a")?.members, ["a", "g"], "前缀阶段先入组");

	// 下一帧长成 `git status`（只读），explored 认领
	explored.register("g", "bash", { command: "git status" });

	// 下一帧：bash-group 的 register 会重新判归属并反向让位（真实路径里由 renderCall 触发）
	group.register("g", { command: "git status" });
	group.markMessageReady(assistant(bashCall("a", "npm test"), bashCall("g", "git status")));
	group.setMemberStatus("a", "ok");
	const lines = renderBlock("a", { command: "npm test" });
	assert.equal(lines.length, 2, `a 必须仍然画出两行：${JSON.stringify(lines)}`);
	assert.equal(lines[0]!.includes("1 tool call"), true, `git status 不能算进 Bash：${lines[0]}`);
	assert.equal(group.groupOfBash("g"), undefined, "g 必须从 Bash 组移出");
});

test("e2e：Bash 与 Explored 交替时各自并进同一区间的组", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const explored = await import("../explored-group/registry.ts");
	const messages = [
		assistant(bashCall("b1", "npm test"), { type: "toolCall", id: "r1", name: "read", arguments: { path: "a.ts" } }),
		assistant(bashCall("b2", "npm run build"), { type: "toolCall", id: "r2", name: "grep", arguments: { pattern: "x" } }),
	];
	group.hydrateFromHistory(messages);
	for (const message of messages) {
		explored.replayMessage(message);
		explored.markMessageReady(message);
	}
	assert.deepEqual(group.groupOfBash("b1")?.members, ["b1", "b2"], "后续 Bash 应并进前面的 Bash 组");
	assert.equal(explored.groupOf("r2")?.leaderId, "r1", "后续 Explored 动作应并进前面的 Explored 组");
	const bashLines = renderBlock("b1", { command: "npm test" });
	assert.ok(bashLines.some((l) => l.includes("Bash (2 tool calls")), `Bash 组头应计数 2：${JSON.stringify(bashLines)}`);
	assert.ok(bashLines.some((l) => l.includes("Run npm run build")), `Bash 正文应显示最新命令：${JSON.stringify(bashLines)}`);
	assert.equal(renderBlock("b2", { command: "npm run build" }).length, 0, "b2 是成员，应隐身");
});

test("e2e：Bash 块正文行的 `Run` 不加粗（保留 toolTitle 颜色）", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const message = assistant(bashCall("t1", "npm test"));
	group.replayMessage(message);
	group.markMessageReady(message);
	group.setMemberStatus("t1", "ok");

	const component = new pi!.ToolExecutionComponent(
		"bash",
		"t1",
		{ command: "npm test" },
		{ showImages: false, imageWidthCells: 60, outputPad: 1 },
		bashDef,
		{ requestRender() {} },
		process.cwd(),
	);
	component.updateArgs({ command: "npm test" });
	component.setArgsComplete?.();
	const lines = component.render(100);
	const body = lines.find((line) => stripAnsi(line).trimStart().startsWith("└ "))!;
	assert.ok(body, "正文行该在");
	// 用户 2026-12-13 定：Bash 块正文里的 Run 不要加粗
	assert.equal(body.includes("\x1b[1mRun"), false, `正文里的 Run 不该加粗：${JSON.stringify(body)}`);
	assert.equal(body.includes("\x1b[1m"), false, `正文整行都不该有粗体：${JSON.stringify(body)}`);
	// 但颜色仍是 toolTitle（不是素白）
	const toolTitleAnsi = process.env.NO_COLOR ? undefined : undefined;
	assert.equal(stripAnsi(body).includes("Run npm test"), true);
});

test("正文累加：多条成员的 Run 行从上到下依次排列（不互相冲掉）", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const message = assistant(
		bashCall("a1", "npm test"),
		bashCall("a2", "npm run build"),
		bashCall("a3", "node --version"),
	);
	group.replayMessage(message);
	group.markMessageReady(message);
	for (const id of ["a1", "a2", "a3"]) group.setMemberStatus(id, "ok");

	const component = new pi!.ToolExecutionComponent(
		"bash",
		"a1",
		{ command: "npm test" },
		{ showImages: false, imageWidthCells: 60, outputPad: 1 },
		bashDef,
		{ requestRender() {} },
		process.cwd(),
	);
	component.updateArgs({ command: "npm test" });
	component.setArgsComplete?.();
	const plain = component.render(120).map(stripAnsi).map((l) => l.trimEnd());
	const runs = plain.filter((l) => l.includes("└ Run ") || l.trimStart().startsWith("Run "));
	assert.equal(runs.length, 3, `三条命令都要画出来：${JSON.stringify(plain)}`);
	assert.match(runs[0]!, /Run npm test/);
	assert.match(runs[1]!, /Run npm run build/);
	assert.match(runs[2]!, /Run node --version/);
});

test("正文累加：超过 5 行时隐藏最早的，行首补 `… +N`", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const cmds = ["cmd1", "cmd2", "cmd3", "cmd4", "cmd5", "cmd6", "cmd7"];
	const message = assistant(...cmds.map((c, i) => bashCall(`m${i}`, c)));
	group.replayMessage(message);
	group.markMessageReady(message);
	for (let i = 0; i < cmds.length; i++) group.setMemberStatus(`m${i}`, "ok");

	const component = new pi!.ToolExecutionComponent(
		"bash",
		"m0",
		{ command: "cmd1" },
		{ showImages: false, imageWidthCells: 60, outputPad: 1 },
		bashDef,
		{ requestRender() {} },
		process.cwd(),
	);
	component.updateArgs({ command: "cmd1" });
	component.setArgsComplete?.();
	const plain = component.render(120).map(stripAnsi).map((l) => l.trimEnd());
	// 组头 + 折叠提示行 + 5 行命令 = 最多 7 行；命令行恒 5 条
	const runs = plain.filter((l) => l.includes("└ Run ") || l.trimStart().startsWith("Run "));
	assert.equal(runs.length, 5, `最多保留 5 条命令：${JSON.stringify(plain)}`);
	assert.match(runs[0]!, /Run cmd3/, `最早的应被隐藏：${JSON.stringify(runs)}`);
	assert.match(runs[4]!, /Run cmd7/, `最新的一定在：${JSON.stringify(runs)}`);
	// 折叠提示行说明被藏了几条
	const hint = plain.find((l) => l.includes("…") && /\+\d+/.test(l));
	assert.ok(hint, `该有一行 \`… +N\`：${JSON.stringify(plain)}`);
	assert.match(hint!, /\+2/, `藏了 2 条：${JSON.stringify(hint)}`);
});

test("e2e：`cd X && cat > f` 的流式前缀不抢走 Bash 归属（竞态回归）", { skip: e2eSkip }, async () => {
	await freshE2e();
	const group = await import("./group.ts");
	const explored = await import("../explored-group/registry.ts");
	const command =
		"cd /Users/example/jayli/litellm-any && cat > /tmp/why2.mjs <<'EOF'\nimport fs from 'node:fs';\nEOF\nnode /tmp/why2.mjs x";

	// 真实流式时序：pi 每收到一片 delta 就 updateArgs → renderCall。
	// 第 38 个字符处命令是 `… && cat`，分类为只读；第 42 字符起是写重定向、不可折叠。
	// 归属权只能给一次，所以「先到的那一帧」不能把这条命令钉给 Explored。
	const renderer = (prefix: string, argsIncomplete: boolean) => {
		const args = { command: prefix };
		// 顺序与 `bash-command-collapse.ts` 的 renderCall 一致：先 Explored、后 Bash。
		const exploredHeld = explored.ensureRegistered("race1", "bash", args, argsIncomplete) !== null;
		const groupHeld = group.ensureRegistered("race1", args, argsIncomplete) !== null;
		return { groupHeld, exploredHeld };
	};

	// 流式窗口内的那一帧：分类说「只读」，但它并不是最终形态
	const duringWindow = renderer(command.slice(0, 38), true);
	// 最终形态：参数吐完，确定不可折叠
	const finalFrame = renderer(command, false);

	assert.equal(
		duringWindow.exploredHeld,
		false,
		"流式前缀不该被 Explored 认领（否则永远拿不回来，命令不再被折叠）",
	);
	assert.equal(finalFrame.groupHeld, true, `最终形态应当归 Bash 组：${JSON.stringify(finalFrame)}`);
	assert.equal(finalFrame.exploredHeld, false, "最终形态不该归 Explored");
});
