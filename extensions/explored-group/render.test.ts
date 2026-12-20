/**
 * explored-group / render —— 端到端渲染测试。
 *
 * 手法与 `bash-command-collapse/render.test.ts` 一致：pi 自己的加载器真加载三个扩展，
 * 再用 pi 自己的 `ToolExecutionComponent` 渲染真实块，对**渲染出来的行**做断言 ——
 * 这个特性的全部价值就是「屏幕上长什么样」，只测内部函数会漏掉分层叠出来的问题。
 *
 * Run with:  node --test clients/pi/extensions/explored-group/render.test.ts
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT_DIR = path.join(HERE, "..");
const CWD = "/Users/bachi/jaylli/litellm-any";
const SKIP = "找不到本机 pi 的库入口（装过 pi 才有）";

async function findPiLibraryEntry(): Promise<string | undefined> {
	const candidates: string[] = [];
	if (process.env.PI_TEST_PI_ENTRY) candidates.push(process.env.PI_TEST_PI_ENTRY);

	// 本机的 pi 是 pnpm 全局安装，`~/.pi/agent/npm/node_modules/@earendil-works/` 不存在
	// （那里只有依赖）—— 只写下面那两条会让整份测试静默全 skip。与
	// `ask-user-question/render.test.ts` 同一套查找：先用 PATH 里的 `pi` shim 反查真实安装位置。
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
			// 空壳副本：换下一个
		}
	}
	return undefined;
}

if (process.env.FORCE_COLOR === undefined && process.env.NO_COLOR === undefined) process.env.FORCE_COLOR = "3";

const piEntry = await findPiLibraryEntry();
const skip = piEntry === undefined ? SKIP : false;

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
	// 渲染要读主题（`theme.getFgAnsi` / `theme.fg`），不初始化会直接抛
	// 「Theme not initialized」。默认皮肤在别处被改过，这里固定用 1337。
	pi.initTheme("pi-coder-1337", false);
}

/** 三个扩展一起加载：分组状态是跨扩展的 `globalThis` 单例，必须真加载才建得起来。 */
const loaded = pi
	? await pi.discoverAndLoadExtensions(
			[
				path.join(EXT_DIR, "explored-group/index.ts"),
				path.join(EXT_DIR, "bash-command-collapse.ts"),
				path.join(EXT_DIR, "read-path-collapse.ts"),
				path.join(EXT_DIR, "glob-tool/index.ts"),
			],
			CWD,
			path.join(os.tmpdir(), "explored-group-test-agent"),
			pi.createEventBus(),
		)
	: undefined;

const definitionOf = (name: string): any =>
	loaded?.extensions.flatMap((e) => [...e.tools.entries()]).find(([n]) => n === name)?.[1].definition;

const registry = piEntry ? await import(pathToFileURL(path.join(HERE, "registry.ts")).href) : undefined;

/** 剥掉 ANSI / OSC，只留可见文本。 */
const plain = (line: string): string =>
	line.replace(/\u001b\][^\u0007]*\u0007/g, "").replace(/\u001b\[[0-9;:?]*[a-zA-Z]/g, "").replace(/\s+$/, "");
/** 整块渲染 + 去 ANSI + 去掉 ToolExecutionComponent 自己加的那个前导空行。 */
function renderBlock(name: string, id: string, args: unknown, expanded = false, width = 100): string[] {
	const component = new pi!.ToolExecutionComponent(name, id, args, {}, definitionOf(name), { requestRender() {} }, CWD);
	component.markExecutionStarted();
	component.setArgsComplete?.(); // 不置位的话 bash 块会一直按「命令还在流」隐藏（原有行为）
	component.setExpanded(expanded);
	const lines = component.render(width).map(plain);
	if (lines[0] === "") lines.shift();
	return lines;
}

/** 整块渲染，**保留 ANSI**（加粗断言用；`plain` 会把粗体一起剥掉）。 */
function renderBlockRaw(name: string, id: string, args: unknown, width = 100, expanded = false): string[] {
	const component = new pi!.ToolExecutionComponent(name, id, args, {}, definitionOf(name), { requestRender() {} }, CWD);
	component.markExecutionStarted();
	component.setArgsComplete?.();
	component.setExpanded(expanded);
	const lines = component.render(width);
	if (lines[0] === "") lines.shift();
	return lines;
}

/** 该行里 `verb` 这个词是不是粗体（只看动词，不看后续路径 / 模式）。 */
function verbIsBold(line: string, verb: string): boolean {
	// 字形周围的粗体开关：pi 用 `\u001b[1m` … `\u001b[22m`（`theme.bold()` = chalk.bold）
	const at = line.indexOf(verb);
	if (at < 0) return false;
	const before = line.slice(0, at);
	const lastOn = before.lastIndexOf("\u001b[1m");
	const lastOff = before.lastIndexOf("\u001b[22m");
	return lastOn > lastOff;
}

/** 该行里 `Read` 这个词是不是粗体（只加粗动词，路径不加粗）。 */
function readVerbIsBold(line: string): boolean {
	return verbIsBold(line, "Read");
}

/** 1337 主题下行首动词两个着色槽的真实 ANSI 字节。 */
const STRING_ANSI = "\u001b[38;2;251;227;191m"; // theme.fg("syntaxString", …) = vars.string = #fbe3bf
const MDCODE_ANSI = "\u001b[38;2;99;168;248m"; // theme.fg("mdCode", …) = vars.mdCodeBlue = #63a8f8

/** 该行里 `verb` 这个词是否被指定的前景色 SGR 紧包着（前一个字节就是那个颜色序列）。 */
function verbHasColor(line: string, verb: string, ansi: string): boolean {
	const at = line.indexOf(verb);
	if (at < 0) return false;
	return line.slice(0, at).endsWith(ansi);
}

/** 该行里 `verb` 这个词用的是哪个着色槽：`syntaxString` / `mdCode` / 无。 */
function verbColorSlot(line: string, verb: string): "syntaxString" | "mdCode" | null {
	if (verbHasColor(line, verb, STRING_ANSI)) return "syntaxString";
	if (verbHasColor(line, verb, MDCODE_ANSI)) return "mdCode";
	return null;
}

/**
 * 建一条 assistant 消息并重放（断组与登记的权威入口）。
 *
 * 走的是与 `index.ts` 的 `message_end` 处理器**相同的两步**：先 `replayMessage`（断组 + 登记），
 * 再 `markMessageReady`（开闸让成员进树）。少第二步的话，测试会把「历史里的消息」
 * 当成「正在流的消息」，所有行都停在未就绪态而渲染成空 —— 那是测试没模拟对，不是实现错。
 *
 * 需要「只登记、不开闸」（测流式期隐身）时用 `replayStreaming()`。
 */
function replay(content: unknown[]): void {
	registry!.replayMessage({ role: "assistant", content });
	registry!.markMessageReady({ role: "assistant", content });
}

/** 只重放消息（模拟 `message_update` 那一刻：参数还在流，尚未到齐）。 */
function replayStreaming(content: unknown[]): void {
	registry!.replayMessage({ role: "assistant", content }, true);
}

function reset(): void {
	registry!.resetForTesting();
	// `resetForTesting` 会把「已接手」闸门一起清掉，而真实会话里 `session_start` 会开它；
	// 不开的话渲染层不会遮任何东西 —— 测试就测不到流式那一帧了。
	registry!.arm();
}

const BASH = (command: string) => ({ command });
const READ = (p: string) => ({ path: p });
/** 组头：N 个成员且都还在跑（测试里没调 setMemberStatus 时的默认态）。 */
const header = (n: number) => `• Explored (${n} action${n === 1 ? "" : "s"} • ${n} running)`;

/**
 * 流式帧渲染：模拟 pi 在参数**还没到齐**时的真实调用序列。
 *
 * `renderBlock` 一上来就 `markExecutionStarted` + `setArgsComplete`，那是**参数已齐**的终态；
 * 而实时会话里 pi 先构造组件（args 为 `{}` 或半截），之后每收一个 `input_json_delta`
 * 调一次 `updateArgs()` —— 用户 2026-10-06 报的「先流出一段灰文本再折叠」就在这段里。
 * 返回每一步渲染出的行（已去 ANSI），供断言「中途一帧都不许出」。
 */
function renderStreamingFrames(name: string, id: string, argsSteps: unknown[], width = 100): string[][] {
	const frames: string[][] = [];
	const push = (c: any) => {
		const lines = c.render(width).map(plain);
		if (lines[0] === "") lines.shift();
		frames.push(lines);
	};
	const component = new pi!.ToolExecutionComponent(name, id, {}, {}, definitionOf(name), { requestRender() {} }, CWD);
	push(component);
	for (const args of argsSteps) {
		component.updateArgs(args);
		push(component);
	}
	return frames;
}

test("流式：参数未吐完不进树，吐完那一刻直接出折叠行（用户 2026-10-07 报「先流灰文本再折叠」）", { skip }, () => {
	// 用户原话：「不要先输出原始流式文本，bash 指令被吐完后…直接输出为折叠后的 Search」。
	// 两段都要拦：
	//   1. **不能冒原生帧** —— `ensureRegistered` 在 pending 时返回 null，渲染器假设
	//      「null = 不可折叠」而退回内置渲染，屏幕上先闪一帧 `grep // in .`。
	//   2. **也不能在树里逐字长** —— 行内文字跟着 token 变（`└ bash` → `Search "auth"` → …）
	//      仍然是「先看到流式文本」，只是换了个地方。
	reset();
	const frames = renderStreamingFrames("grep", "s1", [{ pattern: "" }, { pattern: "a" }, { pattern: "authorization", path: "proxy/proxy-core" }]);
	// 全程（命令还在流）一行都不出 —— 既不是原生帧，也不是半截的 Explored 行
	for (const [i, lines] of frames.entries()) {
		assert.deepEqual(lines, [], `第 ${i} 帧（命令还没吐完）不该出任何行，实际：${JSON.stringify(lines)}`);
	}
	// 「吐完」那一刻（真实 pi 里是 message_end）→ 直接就是完整的一行
	registry!.markMessageReady({ role: "assistant", content: [{ type: "toolCall", id: "s1", name: "grep", arguments: { pattern: "authorization", path: "proxy/proxy-core" } }] });
	const after = new pi!.ToolExecutionComponent("grep", "s1", { pattern: "authorization", path: "proxy/proxy-core" }, {}, definitionOf("grep"), { requestRender() {} }, CWD);
	after.markExecutionStarted();
	after.setArgsComplete?.();
	const lines = after.render(100).map(plain);
	if (lines[0] === "") lines.shift();
	assert.deepEqual(lines, [header(1), '  └ Search "authorization" in proxy/proxy-core']);
});

test("流式：被中断（args 永远不齐）的块不得永久隐身 —— 仍要能看到报错", { skip }, () => {
	// pi 在 message_end(aborted / error) 时对每个未完成的块调 `updateResult({...}, false)`，
	// **既不置 argsComplete 也不补 args**。只看 «参数未到齐» 就遮的话，这个块会永久隐身，
	// 用户连那条 `Operation aborted` 都看不到 —— 所以遮的条件必须同时要求 `isPartial`
	//（与 bash 侧同一条口径，见 `shouldHideWhilePending`）。
	reset();
	const component = new pi!.ToolExecutionComponent("grep", "abort-1", {}, {}, definitionOf("grep"), { requestRender() {} }, CWD);
	// 中断前：args 未到齐 + 还在跑（构造时 isPartial 默认 true）→ 隐身（不画原生帧）
	assert.deepEqual(component.render(100).map(plain).filter((l: string) => l !== ""), [], "中断前应隐身，不得画原生帧");
	// 模拟 pi：带错误结果、isPartial=false，args 仍是空的
	component.updateResult({ content: [{ type: "text", text: "Operation aborted" }], isError: true }, false);
	const lines = component.render(100).map(plain).filter((l: string) => l !== "");
	assert.ok(lines.length > 0, `中断后必须画出内容（否则永久隐身），实际：${JSON.stringify(lines)}`);
	assert.ok(lines.join("\n").includes("Operation aborted"), `中断后应能看到报错，实际：${JSON.stringify(lines)}`);
	// 同时把「快退化成永久隐身」的失效形态钉住：带 `isPartial=false` 时**不能**再遮。
	// `shouldHideWhilePending` 的三个条件缺一不可；去掉 `isPartial` 这一项时，
	// 这个块会只剩报错行、`grep` 标题消失（实测过）。
	assert.ok(lines.some((l: string) => l.includes("grep")), `中断后标题也应恢复（不能只剩报错），实际：${JSON.stringify(lines)}`);
});

test("流式：原生 find / ls / read 同样不先出原生帧", { skip }, () => {
	// find：`{}` / `pattern:""` 隐藏，pattern 一到就 Explored（曾冒出 `find  in .`）
	reset();
	const findFrames = renderStreamingFrames("find", "st-find", [{ pattern: "" }, { pattern: "*.ts", path: "clients" }]);
	for (const [i, lines] of findFrames.entries()) assert.deepEqual(lines, [], `find 第 ${i} 帧（命令还在流）不该出，实际：${JSON.stringify(lines)}`);

	// read：同样（曾冒出 `• Read ...`）
	reset();
	const readFrames = renderStreamingFrames("read", "st-read", [
		{ path: "" },
		{ path: "/Users/bachi/jaylli/litellm-any/README.md" },
	]);
	for (const [i, lines] of readFrames.entries()) assert.deepEqual(lines, [], `read 第 ${i} 帧（参数还在流）不该出，实际：${JSON.stringify(lines)}`);

	// ls：同样要等（曾冒出一帧原生 `ls`）
	reset();
	const lsFrames = renderStreamingFrames("ls", "st-ls", [{ path: "clients/pi" }]);
	for (const [i, lines] of lsFrames.entries()) assert.deepEqual(lines, [], `ls 第 ${i} 帧不该出，实际：${JSON.stringify(lines)}`);

	// 「吐完」之后三者都直接出折叠行
	for (const [name, id, args, expected] of [
		["find", "st-find", { pattern: "*.ts", path: "clients" }, ['  └ Find *.ts in clients']],
		["read", "st-read", { path: "/Users/bachi/jaylli/litellm-any/README.md" }, ["  └ Read README.md"]],
		["ls", "st-ls", { path: "clients/pi" }, ["  └ List clients/pi"]],
	] as Array<[string, string, unknown, string[]]>) {
		reset();
		registry!.markMessageReady({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] });
		const c = new pi!.ToolExecutionComponent(name, id, args, {}, definitionOf(name), { requestRender() {} }, CWD);
		c.markExecutionStarted();
		c.setArgsComplete?.();
		const lines = c.render(100).map(plain);
		if (lines[0] === "") lines.shift();
		assert.deepEqual(lines, [header(1), ...expected], `${name} 吐完后应直接出折叠行`);
	}
});

test("流式：异常路径不许让块永久隐身（漏了 message_end / 中断 / 只有 execution_end）", { skip }, () => {
	// 「命令未吐完就不进树」天然带一个风险：开闸信号没跟上时那个块会**永久隐身**。
	// 主信号是 `message_end`，但实测有三条路径拿不到它（或拿到时 args 已不能读），
	// 所以 `index.ts` 还挂了 `tool_execution_end`、渲染器里还有 `markReadyIfSettled` 兜底。
	// 这三条都是实测发现的真缺陷形态，删掉任何一层兜底都会把它们放回来。
	const CMD = "grep -n authorization f.ts";
	const content = [{ type: "toolCall", id: "ab1", name: "bash", arguments: { command: CMD } }];
	const renderOne = (): string[] => {
		const c = new pi!.ToolExecutionComponent("bash", "ab1", { command: CMD }, {}, definitionOf("bash"), { requestRender() {} }, CWD);
		c.markExecutionStarted();
		c.setArgsComplete?.();
		const lines = c.render(100).map(plain).filter((l: string) => l !== "");
		return lines;
	};

	// ① 结果回了但 message_end 从未到（只有 tool_execution_end）
	reset();
	registry!.replayMessage({ role: "assistant", content });
	registry!.markMemberReady("ab1"); // 等价于 index.ts 里 tool_execution_end 的那一下
	assert.ok(renderOne().length > 0, "① 只有 execution_end 时也不能隐身");

	// ② 中断：args 完整但从未 ready（message_end 到了，但那时已不再补开闸）
	reset();
	registry!.replayMessage({ role: "assistant", content });
	const c2 = new pi!.ToolExecutionComponent("bash", "ab1", { command: CMD }, {}, definitionOf("bash"), { requestRender() {} }, CWD);
	c2.updateResult({ content: [{ type: "text", text: "Operation aborted" }], isError: true }, false);
	const lines2 = c2.render(100).map(plain).filter((l: string) => l !== "");
	assert.ok(lines2.length > 0, `② 中断后也不能隐身，实际：${JSON.stringify(lines2)}`);

	// ③ 只有 message_end、工具还没执行完（既无结果也无 execution_end）
	reset();
	registry!.replayMessage({ role: "assistant", content });
	registry!.markMessageReady({ role: "assistant", content });
	assert.ok(renderOne().length > 0, "③ 吐完后即执行中，应当已可见");
});

test("历史重建（/reload）：没调 setArgsComplete、只 updateResult 的块也要折叠", { skip }, () => {
	// pi 的 `renderSessionItems` 重建历史（/reload、/resume、/fork、压缩后重建）时走的是
	// `new ToolExecutionComponent(...)` → `updateResult(message)`，**从不调 `setArgsComplete()`**
	// —— 历史块的 argsComplete 恒为 false，唯一的终态信号是 updateResult 把 isPartial 置 false。
	// 2026-12-14 前只按 argsComplete 判「参数还在流」（isArgsStreaming 之前是
	// `context.argsComplete !== true`），于是 /reload 之后整个历史的只读块都被当成半截参数
	// （ambiguous）→ 不入组，全部散成原生 `• Read …` / `• Run …`（用户报的「reload 后…展开」）。
	reset();
	const content = [
		{ type: "toolCall", id: "h1", name: "read", arguments: READ("clients/pi/extensions/memory/lint.ts") },
		{ type: "toolCall", id: "h2", name: "bash", arguments: BASH('grep -rn "details" a.ts | head -20') },
	];
	registry!.replayMessage({ role: "assistant", content });
	const r1 = new pi!.ToolExecutionComponent("read", "h1", content[0]!.arguments, {}, definitionOf("read"), { requestRender() {} }, CWD);
	// 构造帧（isPartial=true & argsComplete=false）：当流式帧遮住，不冒原生帧
	assert.deepEqual(r1.render(100).map(plain).filter((l: string) => l !== ""), [], "构造帧应隐身");
	// 历史重建：不调 setArgsComplete，直接 updateResult(message)（isPartial 默认 false）
	r1.updateResult({ content: [{ type: "text", text: "file content" }], isError: false });
	const r2 = new pi!.ToolExecutionComponent("bash", "h2", content[1]!.arguments, {}, definitionOf("bash"), { requestRender() {} }, CWD);
	r2.updateResult({ content: [{ type: "text", text: "a.ts:1:details" }], isError: false });
	const l1 = r1.render(100).map(plain).filter((l: string) => l !== "");
	assert.deepEqual(l1, [header(2), "  └ Read …/extensions/memory/lint.ts", '    Search "details" in a.ts']);
});

test("形态：Search 与原生 Read 合在同一块（用户 2026-10-06 第二轮定）", { skip }, () => {
	reset();
	const content = [
		{ type: "thinking", text: "let me look" },
		{ type: "toolCall", id: "g1", name: "bash", arguments: BASH("cd /Users/bachi/jaylli/litellm-any && grep -rn 'bashOutput' clients/pi --include=*.ts | head -30") },
		{ type: "toolCall", id: "g2", name: "read", arguments: READ("/Users/bachi/jaylli/ttt/CLAUDE.md") },
		{ type: "toolCall", id: "g3", name: "read", arguments: READ("/Users/bachi/jaylli/ttt/package.json") },
	];
	replay(content);

	// 三条合为一棵：Search 一行，两个连续原生 read 合并成下一行（不再分两块）
	assert.deepEqual(renderBlock("bash", "g1", content[1]!.arguments), [
		header(3),
		'  └ Search "bashOutput" in clients/pi',
		"    Read …/jaylli/ttt/CLAUDE.md, …/jaylli/ttt/package.json",
	]);
	// 同组成员隐身：原生 read 也不再另起块
	assert.equal(renderBlock("read", "g2", content[2]!.arguments).length, 0);
	assert.equal(renderBlock("read", "g3", content[3]!.arguments).length, 0);
});

test("形态：Search/List/Git 同族各占一行，连续 read 合并成一行", { skip }, () => {
	reset();
	const content = [
		{ type: "toolCall", id: "m1", name: "bash", arguments: BASH("grep -rn x . --include=*.ts | head") },
		{ type: "toolCall", id: "m4", name: "ls", arguments: { path: "clients/pi/extensions" } },
		{ type: "toolCall", id: "m5", name: "grep", arguments: { pattern: "Explored", path: "clients/pi" } },
	];
	replay(content);
	// 非 read 三件（bash search / 原生 ls / 原生 grep）同族，共一棵树、各占一行
	assert.deepEqual(renderBlock("bash", "m1", content[0]!.arguments), [
		header(3),
		'  └ Search "x" in .',
		"    List clients/pi/extensions",
		'    Search "Explored" in clients/pi',
	]);
});

test("thinking 不断组（2026-12-17 起：thinking 已在渲染前过滤，不在消息流里显示）", { skip }, () => {
	reset();
	replay([
		{ type: "toolCall", id: "k1", name: "bash", arguments: BASH("grep -n a f1.ts") },
		{ type: "thinking", text: "hmm" },
		{ type: "toolCall", id: "k2", name: "bash", arguments: BASH("grep -n b f2.ts") },
	]);
	// thinking 不再是断点：k2 并进 k1 的同一棵树
	assert.deepEqual(renderBlock("bash", "k1", BASH("grep -n a f1.ts")), [
		header(2),
		'  └ Search "a" in f1.ts',
		'    Search "b" in f2.ts',
	]);
	assert.equal(renderBlock("bash", "k2", BASH("grep -n b f2.ts")).length, 0, "k2 是同组成员，应隐身");
});

test("断组：空 thinking 块不算 Think（deepseek-flash 每轮都带一个空 thinking 块）", { skip }, () => {
	// 实测（2026-10-18）：`deepseek-flash` 走 DeepSeek 官方 anthropic 端点，开 thinking 后
	// **每一轮**都开一个 thinking 块，没有推理时就是一个空块；而 pi 对「整段 thinking 全为空」
	// 一个组件都不画（`assistant-message.js`），于是这个看不见的块把本该合并的连续探查拆成了
	// 两个 Explored —— 用户看到的是「中间明明没有 Think 却没合并」。口径与空 text 一致：不断组。
	reset();
	replay([
		{ type: "toolCall", id: "e1", name: "bash", arguments: BASH("grep -n a f1.ts") },
		{ type: "thinking", text: "" },
		{ type: "toolCall", id: "e2", name: "bash", arguments: BASH("grep -n b f2.ts") },
	]);
	assert.equal(registry!.groupOf("e2")?.leaderId, "e1", "空 thinking 不得断组");
	assert.deepEqual(renderBlock("bash", "e1", BASH("grep -n a f1.ts")), [
		header(2),
		'  └ Search "a" in f1.ts',
		'    Search "b" in f2.ts',
	]);
	// 真实消息里的字段是 `thinking`（夹具用的是 `text`），两种都要按「空」处理
	reset();
	replay([
		{ type: "toolCall", id: "e3", name: "bash", arguments: BASH("grep -n a f1.ts") },
		{ type: "thinking", thinking: "" },
		{ type: "toolCall", id: "e4", name: "bash", arguments: BASH("grep -n b f2.ts") },
	]);
	assert.equal(registry!.groupOf("e4")?.leaderId, "e3", "真实 thinking 字段为空时同样不断组");
});

test("断组：thinking 块先空后来字也不再拆组（不再停游标等正文）", { skip }, () => {
	// 2026-12-17 起 thinking 不断组：游标直接跳过 thinking 块，不存在「空→有字要把游标退回去」这回事。
	reset();
	replay([{ type: "toolCall", id: "v1", name: "bash", arguments: BASH("grep -n a f1.ts") }]);
	replayStreaming([{ type: "thinking", thinking: "" }]);
	replayStreaming([{ type: "thinking", thinking: "hmm" }]);
	replay([
		{ type: "thinking", thinking: "hmm" },
		{ type: "toolCall", id: "v2", name: "bash", arguments: BASH("grep -n b f2.ts") },
	]);
	assert.equal(registry!.groupOf("v2")?.leaderId, "v1", "thinking 不再是断点，v2 并进 v1 的组");
});

test("断组：旁白（非空 text）插在中间同样拆开", { skip }, () => {
	reset();
	replay([
		{ type: "toolCall", id: "n1", name: "bash", arguments: BASH("grep -n a f1.ts") },
		{ type: "text", text: "先看一下 A，再去看 B。" },
		{ type: "toolCall", id: "n2", name: "bash", arguments: BASH("grep -n b f2.ts") },
	]);
	assert.equal(renderBlock("bash", "n1", BASH("grep -n a f1.ts"))[0], header(1));
	assert.equal(renderBlock("bash", "n2", BASH("grep -n b f2.ts"))[0], header(1));
	// 空 text 不断组（流式里会先来一个空 text 块）
	reset();
	replay([
		{ type: "toolCall", id: "p1", name: "bash", arguments: BASH("grep -n a f1.ts") },
		{ type: "text", text: "   \n " },
		{ type: "toolCall", id: "p2", name: "bash", arguments: BASH("grep -n b f2.ts") },
	]);
	assert.deepEqual(renderBlock("bash", "p1", BASH("grep -n a f1.ts")), [
		header(2),
		'  └ Search "a" in f1.ts',
		'    Search "b" in f2.ts',
	]);
	assert.equal(renderBlock("bash", "p2", BASH("grep -n b f2.ts")).length, 0, "p2 是同组成员，应隐身");
});

test("交替：不可折叠的 bash 不打断 Explored，两侧只读动作并进同一组", { skip }, () => {
	reset();
	const testCmd = "node --test index.test.ts 2>&1 | grep -E '^ℹ (tests|pass|fail)' | head -70";
	replay([
		{ type: "toolCall", id: "q1", name: "bash", arguments: BASH("grep -n a f1.ts") },
		{ type: "toolCall", id: "q2", name: "bash", arguments: BASH(testCmd) },
		{ type: "toolCall", id: "q3", name: "bash", arguments: BASH("grep -n c f3.ts") },
	]);
	// q1 与 q3 都是只读动作 → 同一 Explored 组（中间隔着非只读 bash 不打断）
	assert.deepEqual(renderBlock("bash", "q1", BASH("grep -n a f1.ts")), [
		header(2),
		'  └ Search "a" in f1.ts',
		'    Search "c" in f3.ts',
	]);
	// q2 不折叠 —— 它自己渲染成原来的 bash 块（有 `Run ` 前缀，不是 Explored）
	const q2 = renderBlock("bash", "q2", BASH(testCmd));
	assert.ok(q2.length > 0, "跑测试的块必须可见");
	assert.ok(q2.some((l) => l.includes("Run ")), "应走原有 bash 渲染");
	assert.ok(!q2.some((l) => l.includes("Explored")), "不该被折进 Explored");
	// q3 已并进 q1 的组 → 成员块投 0 行
	assert.equal(renderBlock("bash", "q3", BASH("grep -n c f3.ts")).length, 0, "q3 应并进 q1 的 Explored 组");
});

test("断组：用户消息断组", { skip }, () => {
	reset();
	replay([{ type: "toolCall", id: "u1", name: "bash", arguments: BASH("grep -n a f1.ts") }]);
	registry!.noteUserMessage();
	replay([{ type: "toolCall", id: "u2", name: "bash", arguments: BASH("grep -n b f2.ts") }]);
	assert.deepEqual(renderBlock("bash", "u1", BASH("grep -n a f1.ts")), [header(1), '  └ Search "a" in f1.ts']);
	assert.deepEqual(renderBlock("bash", "u2", BASH("grep -n b f2.ts")), [header(1), '  └ Search "b" in f2.ts']);
});

test("增长：成员依次到达，组长的树跟着长（不需要重新登记）", { skip }, () => {
	reset();
	// 用**同族**的两个 bash（原生 read 会另开一组，见 `familyOf`）
	const content: any[] = [{ type: "toolCall", id: "r1", name: "bash", arguments: BASH("grep -n a f1.ts") }];
	replay(content);
	assert.deepEqual(renderBlock("bash", "r1", content[0].arguments), [header(1), '  └ Search "a" in f1.ts']);
	// 流式追加第二个成员（`message_update` 反复触发，registry 按内容指纹去重）
	content.push({ type: "toolCall", id: "r2", name: "bash", arguments: BASH("ls -la /tmp") });
	replay(content);
	assert.deepEqual(renderBlock("bash", "r1", content[0].arguments), [
		header(2),
		'  └ Search "a" in f1.ts',
		"    List /tmp",
	]);
	// 原生 read 也并进这棵树（2026-10-06 第二轮：家族不再断组），行内按来源切段
	content.push({ type: "toolCall", id: "r3", name: "read", arguments: READ("/tmp/a/b/c.ts") });
	replay(content);
	assert.deepEqual(renderBlock("bash", "r1", content[0].arguments), [
		header(3),
		'  └ Search "a" in f1.ts',
		"    List /tmp",
		"    Read …/a/b/c.ts",
	]);
	assert.equal(renderBlock("read", "r3", READ("/tmp/a/b/c.ts")).length, 0, "成员应隐身");
});

test("回归：流式反复更新不得拆组（pi 每次 message_update 都发新对象）", { skip }, () => {
	// 用户 2026-10-06 报的「两个相邻 Explored」：每个 assistant 消息都以 thinking 开头，
	// 而 `replayMessage` 曾用**消息对象**做去重键 —— pi 发的是 `{...partialMessage}`（新对象），
	// 于是每次 token 更新都重跑一遍 content[0] 的 thinking、再断一次组，工具块全部各自成组。
	reset();
	const th = { type: "thinking", text: "x" };
	const a = { type: "toolCall", id: "A", name: "bash", arguments: BASH("grep -n a f1.ts") };
	const b = { type: "toolCall", id: "B", name: "bash", arguments: BASH("grep -n b f2.ts") };
	// 注意 `replay()` 收的是 **content 数组**（它自己包 role），别传 {role, content} 进去
	replay([th]);
	// 模拟 pi 的流式：每次一个新对象，content 逐步追加；工具块一被创建就 renderCall 登记
	registry!.ensureRegistered("A", "bash", a.arguments);
	replay([th, a]);
	registry!.ensureRegistered("B", "bash", b.arguments);
	replay([th, a, b]);
	assert.equal(registry!.groupOf("A")?.leaderId, "A");
	assert.equal(registry!.groupOf("B")?.leaderId, "A", "同一条消息里的第二个可折叠块必须并进同一组");
	// 但**下一条** assistant 消息里的 thinking 也不再断组（2026-12-17 起 thinking 不断组）
	replay([{ type: "thinking", text: "y" }, { type: "toolCall", id: "C", name: "bash", arguments: BASH("grep -n c f3.ts") }]);
	assert.equal(registry!.groupOf("C")?.leaderId, "A", "新消息的 thinking 不再断组");
	// 而新消息里的**旁白**仍然断组
	replay([{ type: "text", text: "接下来找 d。" }, { type: "toolCall", id: "D", name: "bash", arguments: BASH("grep -n d f4.ts") }]);
	assert.equal(registry!.groupOf("D")?.leaderId, "D", "旁白仍然断组");
});

test("回归：组长块折叠态也不画自己的输出（整组都不看内容）", { skip }, () => {
	// 用户 2026-10-06 报的第一个问题：短语树下面跟了一大片 grep 命中行。
	// 根因是 renderResult 只隐了**成员**、没隐**组长**。
	reset();
	replay([
		{ type: "toolCall", id: "L1", name: "bash", arguments: BASH("grep -n needle f1.ts") },
		{ type: "toolCall", id: "L2", name: "bash", arguments: BASH("grep -n other f2.ts") },
	]);
	const result = {
		content: [{ type: "text", text: "4:from http.server import ThreadingHTTPServer\n57:    server = ThreadingHTTPServer((\"0.0.0.0\", PORT), StaticHandler)" }],
		details: {},
	};
	const renderLeader = (expanded: boolean): string[] => {
		const c = new pi!.ToolExecutionComponent("bash", "L1", BASH("grep -n needle f1.ts"), {}, definitionOf("bash"), { requestRender() {} }, CWD);
		c.markExecutionStarted();
		c.setArgsComplete?.();
		c.setExpanded(expanded);
		c.updateResult(result, false);
		return c.render(120).map(plain);
	};
	const collapsed = renderLeader(false);
	assert.ok(
		!collapsed.some((l) => l.includes("ThreadingHTTPServer")),
		`折叠态不得出现输出内容：${JSON.stringify(collapsed)}`,
	);
	// 展开态（ctrl+o）仍然给出内容 —— 那是唯一看得到内容的地方
	const expanded = renderLeader(true);
	assert.ok(expanded.some((l) => l.includes("ThreadingHTTPServer")), "展开态必须能看到内容");
});

test("回归：流式早期拿到空 args，后续真实 args 必须刷新（曾出现 `└ Read read`）", { skip }, () => {
	// `renderCall` 在参数还在流式到达时就会跑，第一次登记常常拿到空 args。
	// `register` 幂等他不能「定了就不改」，否则 path 永远不进来了。
	reset();
	registry!.ensureRegistered("R1", "read", {});
	registry!.ensureRegistered("R1", "read", READ("/Users/bachi/jaylli/ttt/a/b/c/CLAUDE.md"));
	replay([
		{ type: "toolCall", id: "R1", name: "read", arguments: READ("/Users/bachi/jaylli/ttt/a/b/c/CLAUDE.md") },
		{ type: "toolCall", id: "R2", name: "read", arguments: READ("/Users/bachi/jaylli/ttt/a/b/c/package.json") },
	]);
	const lines = renderBlock("read", "R1", READ("/Users/bachi/jaylli/ttt/a/b/c/CLAUDE.md"));
	assert.ok(!lines.some((l) => /└ Read read\b/.test(l)), `不得出现 Read read：${JSON.stringify(lines)}`);
	assert.ok(
		lines.some((l) => l.includes("CLAUDE.md") && l.includes("package.json")),
		`应显示两个真实路径且缩略到两层目录：${JSON.stringify(lines)}`,
	);
});

test("回归：参数未到齐时不得断组（曾拆出三个相邻 Explored）", { skip }, () => {
	// 用户 2026-10-06 第二轮报的：同一条消息里三个连续只读 bash，却渲染成三个独立
	// `Explored`。根因在 pi 的流累加 —— 一个工具块刚出现时 `arguments` 是 `{}`
	//（`content_block_start` 里 `event.content_block.input ?? {}` 的种子），之后靠
	// `input_json_delta` 逐片填。旧代码拿空 args 去分类，`classifyBash("")` 回 `null`，
	// 于是每个块出现的那一刻都触发一次 `beginBreak()`，把上一块刚开的组关掉。
	reset();
	const th = { type: "thinking", text: "x" };
	const mk = (id: string, cmd: string) => ({ type: "toolCall", id, name: "bash", arguments: { command: cmd } });
	const b1 = mk("B1", "cd /tmp; git status 2>&1 | head -3");
	const b2 = mk("B2", "cd /tmp; ls -t sessions/ | head -5");
	// 三条都取非 read 族（`sed -n` 归 read，会合法地另开一组）
	const b3 = mk("B3", "cd /tmp; grep -n version CHANGELOG.md");
	// 逐块流式：每块出现时 args 还是 {}，紧接着 args 到齐（renderCall 会跑两次）
	for (const [n, block] of [[1, b1], [2, b2], [3, b3]] as const) {
		const filled = [b1, b2, b3].slice(0, n - 1);
		replay([th, ...filled, { ...block, arguments: {} }]);
		registry!.ensureRegistered(block.id, "bash", {});
		registry!.ensureRegistered(block.id, "bash", block.arguments);
		replay([th, ...filled, block]);
	}
	assert.equal(registry!.groupOf("B1")?.leaderId, "B1");
	assert.equal(registry!.groupOf("B2")?.leaderId, "B1", "参数未到齐不得把 B1 的组关掉");
	assert.equal(registry!.groupOf("B3")?.leaderId, "B1", "第三个也必须并进同一组");
	// 渲染出来应该只有一棵树、三行成员（首行 `└ ` + 两行四格缩进）
	const lines = renderBlock("bash", "B1", b1.arguments);
	assert.equal(lines.filter((l) => l.startsWith("• Explored")).length, 1);
	assert.deepEqual(lines, [
		header(3),
		"  └ Git status",
		"    List sessions/",
		'    Search "version" in CHANGELOG.md',
	]);
	// `└ ` 整块只出现一次（用户 2026-10-06 第三轮定），后续成员行四格缩进
	assert.equal(lines.filter((l) => l.includes("└ ")).length, 1, `应只有一个 └：${JSON.stringify(lines)}`);
});
test("pending：read / grep 缺必填参数也算未到齐，ls 则不算", { skip }, () => {
	// `ls` 的 `path` 是可选的（缺省 = 当前目录），所以不能把它当「还没到」而漏掉分组
	reset();
	registry!.replayMessage({ role: "assistant", content: [{ type: "thinking", text: "x" }] });
	assert.equal(registry!.ensureRegistered("P1", "read", {}), null, "read 缺 path → 这一帧不接管");
	assert.equal(registry!.ensureRegistered("P2", "grep", {}), null, "grep 缺 pattern → 不接管");
	assert.ok(registry!.ensureRegistered("P3", "ls", {}) !== null, "ls 缺 path 是合法取值，应正常入组");
});

test("回归：读 SKILL.md 不被折进 Explored，恢复 pi 的 `[skill] <名字>` 紧凑形态", { skip }, () => {
	// 用户 2026-10-06 报：读 skill 文件变成了 `└ Read …/skills/commit/SKILL.md`，
	// 而他预期的是 pi 原来的 `• [skill] commit (ctrl+o to expand)`。
	// 只豁免 SKILL.md（用户定的范围）—— `read docs` / `read resource` 仍照常折叠。
	reset();
	replay([
		{ type: "toolCall", id: "S1", name: "read", arguments: READ("/Users/bachi/.pi/agent/git/github.com/jayli/superpowers/skills/commit/SKILL.md") },
	]);
	const lines = renderBlock("read", "S1", READ("/Users/bachi/.pi/agent/git/github.com/jayli/superpowers/skills/commit/SKILL.md"));
	const joined = lines.join("\n");
	assert.ok(!joined.includes("Explored"), `SKILL.md 不得折成 Explored：${JSON.stringify(lines)}`);
	assert.ok(joined.includes("[skill]"), `应走 pi 的 [skill] 形态：${JSON.stringify(lines)}`);
	assert.ok(joined.includes("commit"), `标签应是所在目录名：${JSON.stringify(lines)}`);
});

test("回归：读 SKILL.md 既不断组也不入组，但要打断前后两个只读组", { skip }, () => {
	// SKILL.md 是「确定的不可折叠」（不是 pending），所以它像「跑测试」那个块一样：
	// 自己原样渲染 + 把上一组封口。读 skill 前后的探查不该被并成一组。
	reset();
	replay([
		{ type: "toolCall", id: "Z1", name: "bash", arguments: BASH("grep -n a f1.ts") },
		{ type: "toolCall", id: "Z2", name: "read", arguments: READ("/a/b/skills/x/SKILL.md") },
		{ type: "toolCall", id: "Z3", name: "bash", arguments: BASH("grep -n c f3.ts") },
	]);
	assert.equal(registry!.groupOf("Z2"), undefined, "SKILL.md 不得入组");
	assert.deepEqual(renderBlock("bash", "Z1", BASH("grep -n a f1.ts")), [header(1), '  └ Search "a" in f1.ts']);
	// Z3 在 SKILL.md **之后** → 必须另开一组（说明 Z2 真的断组了，而不是被跳过）
	assert.deepEqual(renderBlock("bash", "Z3", BASH("grep -n c f3.ts")), [header(1), '  └ Search "c" in f3.ts']);
});

test("标记：原生 read 的 `Read` 用字符串色且不加粗，bash 转义的 Read 用 mdCode 且不加粗", { skip }, () => {
	// 用户 2026-12-17 定：原生动词（Read/Search/Find/List/Glob）改成字符串所用颜色 `syntaxString`、
	// 不再加粗；bash 折叠出来的行首词用 markdown 行内代码色 `mdCode`、也不加粗。
	reset();
	replay([
		{ type: "toolCall", id: "b1", name: "read", arguments: READ("/tmp/native.ts") },
		{ type: "toolCall", id: "b2", name: "read", arguments: READ("/tmp/native2.ts") },
	]);
	const nativeLines = renderBlockRaw("read", "b1", READ("/tmp/native.ts"));
	const nativeRow = nativeLines.find((l) => l.includes("native.ts"))!;
	assert.equal(verbColorSlot(nativeRow, "Read"), "syntaxString", `原生 read 的 Read 应为字符串色：${JSON.stringify(nativeRow)}`);
	assert.equal(readVerbIsBold(nativeRow), false, `原生 read 不再加粗：${JSON.stringify(nativeRow)}`);
	// **只给行首词上色**：`Read` 词后紧跟着色关闭序列（否则路径也被染进去了）
	const afterVerb = nativeRow.slice(nativeRow.indexOf("Read") + "Read".length);
	assert.ok(afterVerb.startsWith("\u001b[39m"), `颜色必须在 \`Read\` 之后立即关掉（路径不上色）：${JSON.stringify(nativeRow)}`);

	// 同一个文件用 bash 的 `cat` 读 —— 形态一模一样，但行首词走 mdCode
	reset();
	replay([{ type: "toolCall", id: "b1", name: "read", arguments: READ("/tmp/native.ts") }]);
	const singleNativeRow = renderBlockRaw("read", "b1", READ("/tmp/native.ts")).find((l) => l.includes("native.ts"))!;
	reset();
	replay([{ type: "toolCall", id: "c1", name: "bash", arguments: BASH("cat /tmp/native.ts") }]);
	const bashLines = renderBlockRaw("bash", "c1", BASH("cat /tmp/native.ts"));
	const bashRow = bashLines.find((l) => l.includes("native.ts"))!;
	assert.equal(verbColorSlot(bashRow, "Read"), "mdCode", `bash 转义的 Read 应为 mdCode：${JSON.stringify(bashRow)}`);
	assert.equal(readVerbIsBold(bashRow), false, `bash 转义的 Read 不得加粗：${JSON.stringify(bashRow)}`);
	// 两者去掉颜色后必须完全一致 —— 差别只在行首词的着色槽上
	assert.equal(plain(singleNativeRow).trim(), plain(bashRow).trim());
});

test("标记：原生 grep / find / ls 的动词用字符串色且不加粗，bash 转义的 Search / Find / List 用 mdCode", { skip }, () => {
	// 用户 2026-12-17 定：原生动词（Read/Search/Find/List/Glob）改成字符串所用颜色 `syntaxString`、
	// 不再加粗；bash 折叠出来的行首词用 markdown 行内代码色 `mdCode`、也不加粗。
	const NATIVE = [
		{ type: "toolCall", id: "g1", name: "grep", arguments: { pattern: "a", path: "f1.ts" } },
		{ type: "toolCall", id: "F1", name: "find", arguments: { pattern: "*.ts", path: "src" } },
		{ type: "toolCall", id: "L1", name: "ls", arguments: { path: "src" } },
	];
	reset();
	replay(NATIVE);
	const nativeLines = renderBlockRaw("grep", "g1", NATIVE[0]!.arguments);
	assert.deepEqual(nativeLines.map(plain), [
		header(3),
		'  └ Search "a" in f1.ts',
		"    Find *.ts in src",
		"    List src",
	]);
	for (const [row, verb] of [[nativeLines[1]!, "Search"], [nativeLines[2]!, "Find"], [nativeLines[3]!, "List"]] as const) {
		assert.equal(verbColorSlot(row, verb), "syntaxString", `原生的 ${verb} 应为字符串色：${JSON.stringify(row)}`);
		assert.equal(verbIsBold(row, verb), false, `原生的 ${verb} 不得加粗：${JSON.stringify(row)}`);
	}

	// 同样三件事用 bash 做 —— 去掉颜色后逐字相同，只是行首词走 mdCode
	const BASHED = [
		{ type: "toolCall", id: "c1", name: "bash", arguments: BASH("grep -n a f1.ts") },
		{ type: "toolCall", id: "c2", name: "bash", arguments: BASH("find src -name '*.ts'") },
		{ type: "toolCall", id: "c3", name: "bash", arguments: BASH("ls -la src") },
	];
	reset();
	replay(BASHED);
	const bashLines = renderBlockRaw("bash", "c1", BASHED[0]!.arguments);
	for (const [row, verb] of [[bashLines[1]!, "Search"], [bashLines[2]!, "Find"], [bashLines[3]!, "List"]] as const) {
		assert.equal(verbColorSlot(row, verb), "mdCode", `bash 的 ${verb} 应为 mdCode：${JSON.stringify(row)}`);
		assert.equal(verbIsBold(row, verb), false, `bash 的 ${verb} 不得加粗：${JSON.stringify(row)}`);
	}
	assert.deepEqual(bashLines.map(plain), nativeLines.map(plain));
});

test("颜色：bash 折叠行的行首动词用 mdCode 槽（用户 2026-12-17 定）", { skip }, () => {
	// 用户说的「markdown 正文中的关键字的颜色」= markdown 渲染器给行内代码上色的 `mdCode` 槽
	//（pi 没有 `mdKeyword`）：非加粗（bash 折叠）那几行的行首词 —— Search / Find / List / Size / Read / Git … ——
	// 用这个蓝色，其余路径 / 模式仍是正文色。原生那一行仍只加粗。
	pi!.initTheme("pi-coder-1337", false);
	const KEYWORD = "\u001b[38;2;99;168;248m"; // pi-coder-1337 的 mdCode = vars.mdCodeBlue = #63a8f8
	const OFF = "\u001b[39m";

	// ① bash 折叠的 Search / Find / List / Size / Read 都只给行首词上色
	reset();
	const cmds = ["grep -n a f1.ts", "find src -name '*.ts'", "ls -la src", "du -sh src", "cat f1.ts"];
	const expected = ["Search", "Find", "List", "Size", "Read"];
	const calls = cmds.map((command, i) => ({ type: "toolCall", id: `k${i}`, name: "bash", arguments: BASH(command) }));
	replay(calls);
	const bashLines = renderBlockRaw("bash", "k0", BASH(cmds[0]));
	bashLines.forEach((line, i) => {
		const word = expected[i - 1];
		if (!word) return; // 组头
		assert.ok(plain(line).trimStart().replace(/^└ /, "").startsWith(word), `行首应是 ${word}：${JSON.stringify(plain(line))}`);
		assert.ok(line.includes(`${KEYWORD}${word}${OFF}`), `bash 的 ${word} 应为 mdCode：${JSON.stringify(line)}`);
		assert.equal(line.split(KEYWORD).length - 1, 1, `只有行首词上色：${JSON.stringify(line)}`);
		assert.equal(verbIsBold(line, word), false, `bash 的 ${word} 仍不加粗：${JSON.stringify(line)}`);
	});

	// ② 原生那一行走字符串色、不加粗，且不上 mdCode 色（两个槽互斥）
	reset();
	const args = { pattern: "a", path: "f1.ts" };
	replay([{ type: "toolCall", id: "n1", name: "grep", arguments: args }]);
	const nativeLine = renderBlockRaw("grep", "n1", args)[1]!;
	assert.equal(verbColorSlot(nativeLine, "Search"), "syntaxString", `原生 Search 应为字符串色：${JSON.stringify(nativeLine)}`);
	assert.equal(verbIsBold(nativeLine, "Search"), false, `原生 Search 不得加粗：${JSON.stringify(nativeLine)}`);
	assert.ok(!nativeLine.includes(KEYWORD), `原生行不该再上 mdCode 色：${JSON.stringify(nativeLine)}`);

	// ③ 折行续行不重画动词 → 也不上色（只有首行带行首词）
	reset();
	const longArgs = { pattern: "x".repeat(48), path: "/Users/bachi/jaylli/litellm-any/clients/pi/extensions/explored-group/a-very-long-file-name.ts" };
	replay([{ type: "toolCall", id: "w1", name: "bash", arguments: BASH(`grep -n ${longArgs.pattern} ${longArgs.path}`) }]);
	const wrapped = renderBlockRaw("bash", "w1", BASH(`grep -n ${longArgs.pattern} ${longArgs.path}`), 30).slice(1);
	assert.ok(wrapped.length >= 2, `应折成多行：${JSON.stringify(wrapped.map(plain))}`);
	assert.equal(wrapped.filter((l) => l.includes(KEYWORD)).length, 1, `mdCode 色只落在首行：${JSON.stringify(wrapped.map(plain))}`);
});

test("颜色：Search 行里的 `in` 用 dim（原生与 bash 折叠的 Search 都一样）", { skip }, () => {
	// 用户 2026-10-07 定：`Search "pattern" in scope` 里只有 `in` 是虚词 —— 压暗它，
	// 模式与范围两个实词就跳出来了。这是**句子层面**的排版，与来源无关（bash 版只是动词不加粗）。
	pi!.initTheme("pi-coder-1337", false);
	const DIM = "\u001b[38;2;109;109;109m"; // 1337 主题的 `dim` = vars.comment = #6d6d6d
	const OFF = "\u001b[39m";

	reset();
	const args = { pattern: "auth", path: "proxy/" };
	replay([{ type: "toolCall", id: "d1", name: "grep", arguments: args }]);
	const line = renderBlockRaw("grep", "d1", args)[1]!;
	assert.equal(plain(line), '  └ Search "auth" in proxy/');
	// 结构符 `└ ` 自己也走 dim（用户 2026-10-25 从 muted 改的），所以 dim 段有两处：
	// 前缀一次、`in` 一次 —— 把前缀剥掉再断言 `in` 恰好一处，否则数不出「多余压暗」。
	const bare = line.replace(`  ${DIM}└ ${OFF}`, "  └ ");
	assert.ok(bare.includes(`${DIM}in${OFF}`), `原生 Search 的 in 应为 dim：${JSON.stringify(line)}`);
	assert.equal(bare.split(DIM).length - 1, 1, `除结构符外 dim 只该落在 \`in\` 一处：${JSON.stringify(line)}`);
	assert.equal(verbColorSlot(line, "Search"), "syntaxString", `原生动词应为字符串色：${JSON.stringify(line)}`);
	assert.equal(verbIsBold(line, "Search"), false, `原生动词不得加粗：${JSON.stringify(line)}`);

	// bash 折叠出来的同一句话：`in` 一样是 dim，但动词不加粗
	reset();
	const cmd = BASH("grep -n auth proxy/");
	replay([{ type: "toolCall", id: "d2", name: "bash", arguments: cmd }]);
	const bashLine = renderBlockRaw("bash", "d2", cmd)[1]!;
	assert.equal(plain(bashLine), '  └ Search "auth" in proxy/');
	const bashBare = bashLine.replace(`  ${DIM}└ ${OFF}`, "  └ ");
	assert.ok(bashBare.includes(`${DIM}in${OFF}`), `bash 的 Search 同样该压暗 in：${JSON.stringify(bashLine)}`);
	assert.equal(verbColorSlot(bashLine, "Search"), "mdCode", `bash 动词应为 mdCode：${JSON.stringify(bashLine)}`);
	assert.equal(verbIsBold(bashLine, "Search"), false, `bash 的动词仍不加粗：${JSON.stringify(bashLine)}`);

	// 模式里自带 ` in ` 时不认错分隔符（贪婪匹配最后一个 `" in `）
	reset();
	const tricky = { pattern: "foo in bar", path: "src" };
	replay([{ type: "toolCall", id: "d3", name: "grep", arguments: tricky }]);
	const trickyLine = renderBlockRaw("grep", "d3", tricky)[1]!;
	assert.equal(plain(trickyLine), '  └ Search "foo in bar" in src');
	const trickyBare = trickyLine.replace(`  ${DIM}└ ${OFF}`, "  └ ");
	assert.equal(trickyBare.split(DIM).length - 1, 1, `模式里的 in 不得被压暗：${JSON.stringify(trickyLine)}`);
});

test("缩略：原生 Search 超宽时砍头保尾缩成一行，不再折行（用户 2026-10-27 定）", { skip }, () => {
	// 用户报的形态：`Search "glass_block\|purple_stained_glass" in tools/cloudland-kit-fingerpri` /
	// `nt.mjs` —— 折行后看着像两条调用。现在改成把**路径**缩到一行装下（砍头保尾，保住文件名）。
	reset();
	const args = {
		pattern: "bashOutput",
		path: "/Users/bachi/jaylli/litellm-any/clients/pi/extensions/explored-group/a-very-long-file-name-for-wrapping.ts",
	};
	replay([{ type: "toolCall", id: "w1", name: "grep", arguments: args }]);
	const lines = renderBlockRaw("grep", "w1", args, 60);
	const body = lines.slice(1);
	assert.equal(body.length, 1, `60 列下应缩成一行、不折行：${JSON.stringify(lines.map(plain))}`);
	assert.equal(plain(body[0]!), '  └ Search "bashOutput" in …y-long-file-name-for-wrapping.ts');
	assert.equal(verbColorSlot(body[0]!, "Search"), "syntaxString", `动词仍走字符串色：${JSON.stringify(body[0])}`);
	assert.equal(verbIsBold(body[0]!, "Search"), false, `动词不加粗：${JSON.stringify(body[0])}`);
	// 模式段绝不动：缩它是改语义，不是排版
	assert.ok(plain(body[0]!).includes('"bashOutput"'), "模式不得被缩");
});

test("缩略：缩到地板仍装不下才折行，续行不重画动词", { skip }, () => {
	// 地板 = 路径 `…` + 8 列 / 模式串 12 列。极窄终端 / 超长模式还可能撞到它，那时只能折行
	// —— 但折行链路必须还在。
	reset();
	const args = { pattern: "x".repeat(48), path: "/Users/bachi/jaylli/litellm-any/clients/pi/extensions/explored-group/a-very-long-file-name.ts" };
	replay([{ type: "toolCall", id: "w2", name: "grep", arguments: args }]);
	const body = renderBlockRaw("grep", "w2", args, 30).slice(1);
	assert.ok(body.length >= 2, `超长模式 + 30 列应折成多行：${JSON.stringify(body.map(plain))}`);
	// search / list 条目**不重画动词**（与 read 的续行相反），所以整块只该有一行带着色动词
	assert.equal(body.filter((l) => verbColorSlot(l, "Search") === "syntaxString").length, 1, `只有第一行该带着色动词：${JSON.stringify(body.map(plain))}`);
	for (const row of body.slice(1)) {
		assert.ok(!plain(row).includes("Search"), `续行不得重画动词：${JSON.stringify(plain(row))}`);
	}
});

test("缩略：长文件名不再折行，砍头保尾成一行（用户 2026-10-27 定）", { skip }, () => {
	// 用户 2026-10-07 报过这里的折行版（续行多冒一个 `Read`）—— 那一版靠「折行时保留块归属」修。
	// 2026-10-27 用户改口径：这种情况**不折行**，改成把路径缩到一行装下。
	const NAME = "pi-session-2026-10-06T13-48-58-965Z_01a11179-84d5-77fd-bf01-c7ec6846287d.html";
	reset();
	const args = BASH(`cat ${NAME}`);
	replay([{ type: "toolCall", id: "n1", name: "bash", arguments: args }]);
	const lines = renderBlock("bash", "n1", args, false, 79);

	assert.equal(lines.length, 2, `应缩成「组头 + 1 行成员」：${JSON.stringify(lines)}`);
	assert.ok(lines[1]!.startsWith("  └ Read "), `首行带 └ 与 Read：${JSON.stringify(lines[1])}`);
	const bodyLine = lines[1]!;
	assert.equal(bodyLine.split("Read").length - 1, 1, `整块只能有一个 Read：${JSON.stringify(bodyLine)}`);
	// 砍头保尾 ⇒ 前缀 `…`、尾巴是原文件名的后缀（且该行不超过终端宽）
	const shown = bodyLine.replace("  └ Read ", "");
	assert.ok(shown.startsWith("…"), `缩略前缀应为 …：${JSON.stringify(shown)}`);
	assert.ok(NAME.endsWith(shown.slice(1)), `保住的必须是原路径的真尾巴：${JSON.stringify(shown)}`);
	assert.ok(shown.length >= 4, `尾巴不能缩得只剩 …：${JSON.stringify(shown)}`);
});

test("缩略：单文件与后一个文件同行时，各自独立缩略、不得把碎片缝成 `z, b.ts`", { skip }, () => {
	// 旧形态的第二个症状（更难发现、也更错）：条目 A 的**尾部碎块**在下一轮循环里
	// 被当成「另一个条目」，于是与真实的 b.ts 用 `, ` 拼成 `Read z, b.ts` ——
	// 屏幕上看起来像「读了两个文件」，实际上 A 的名字被切断、多出一个不存在的 `z`。
	// 现在 A 会被缩成 `…` 开头的一整段，与 b.ts 用 `, ` 分隔 —— 语义清楚，不是缝合。
	reset();
	const A = `${"a".repeat(70)}z`;
	const content = [
		{ type: "toolCall", id: "t1", name: "read", arguments: READ(A) },
		{ type: "toolCall", id: "t2", name: "read", arguments: READ("b.ts") },
	];
	replay(content);
	const lines = renderBlock("read", "t1", READ(A), false, 79);
	const body = lines.slice(1);
	assert.equal(body.length, 1, `两个短名合起来装得下 → 应该只有一行：${JSON.stringify(body)}`);
	// 两个文件都在，且 A 是 `…` 开头的缩略形态（不是被切断后剩下的裸碎片）
	const [first, second] = body[0]!.replace("  └ Read ", "").split(", ");
	assert.ok(first!.startsWith("…"), `A 应为缩略形态：${JSON.stringify(first)}`);
	assert.equal(second, "b.ts", `第二个文件必须完整：${JSON.stringify(second)}`);
	assert.ok(A.endsWith(first!.slice(1)), `A 的尾巴必须来自原名：${JSON.stringify(first)}`);

	// 窄到必须分行时，各自带 `Read`、不得把 A 的碎片与 b.ts 拼在一起
	const narrow = renderBlock("read", "t1", READ(A), false, 18).slice(1);
	assert.ok(!narrow.some((l) => /z, b\.ts/.test(l)), `不得出现 z, b.ts 缝合：${JSON.stringify(narrow)}`);
});

test("缩略：read 合并行里的多条路径相对平均地缩，续行的 Read 仍走字符串色", { skip }, () => {
	// 用户 2026-10-27 定：一行里多个文件时**相对平均**地缩这多条路径，直到不折行。
	reset();
	const long = (n: string): string => `/Users/bachi/jaylli/litellm-any/clients/pi/extensions/explored-group/a-very-long-file-name-${n}.ts`;
	replay([
		{ type: "toolCall", id: "l1", name: "read", arguments: READ(long("a")) },
		{ type: "toolCall", id: "l2", name: "read", arguments: READ(long("b")) },
		{ type: "toolCall", id: "l3", name: "read", arguments: READ(long("c")) },
	]);
	const lines = renderBlockRaw("read", "l1", READ(long("a")), 80);
	const readRows = lines.filter((l) => plain(l).includes("Read "));
	assert.equal(readRows.length, 1, `80 列下三个长名应缩成一行：${JSON.stringify(lines.map(plain))}`);
	assert.equal(verbColorSlot(readRows[0]!, "Read"), "syntaxString", `Read 要带字符串色：${JSON.stringify(plain(readRows[0]!))}`);
	assert.equal(readVerbIsBold(readRows[0]!), false, `Read 不再加粗：${JSON.stringify(plain(readRows[0]!))}`);
	const paths = plain(readRows[0]!).replace("  └ Read ", "").split(", ");
	assert.equal(paths.length, 3, `三个文件都要在：${JSON.stringify(paths)}`);
	for (const p of paths) assert.ok(p.startsWith("…"), `每条都该缩略：${JSON.stringify(p)}`);
	// 相对平均：三条长度之差不超过 2 列（砍的是「当前最宽的那条」）
	const widths = paths.map((p) => p.length);
	assert.ok(Math.max(...widths) - Math.min(...widths) <= 2, `三条应被压到相近长度：${JSON.stringify(widths)}`);

	// 窄到必须分行时：每个文件一行，每行的 Read 都走字符串色
	const narrow = renderBlockRaw("read", "l1", READ(long("a")), 20);
	const narrowRows = narrow.filter((l) => plain(l).includes("Read "));
	assert.equal(narrowRows.length, 3, `20 列下应一行一个文件：${JSON.stringify(narrow.map(plain))}`);
	for (const row of narrowRows) {
		assert.equal(verbColorSlot(row, "Read"), "syntaxString", `每一行的 Read 都要带字符串色：${JSON.stringify(plain(row))}`);
		assert.equal(readVerbIsBold(row), false, `每一行的 Read 都不加粗：${JSON.stringify(plain(row))}`);
	}
});

test("合并：跨 assistant 消息的连续探查合为一块（用户 2026-10-06 第二轮定）", { skip }, () => {
	// 用户实测的观感问题：每条 assistant 消息开头都断一次，于是满屏都是一行的 Explored。
	// 现在只由旁白 / Thinking / 不可折叠工具 / 用户消息断开，**消息边界不断**。
	reset();
	replay([{ type: "toolCall", id: "m1", name: "bash", arguments: BASH("grep -n a f1.ts") }]);
	// 第二条 assistant 消息（中间没有旁白 / thinking）
	replay([
		{ type: "toolCall", id: "m2", name: "read", arguments: READ("/a/x.ts") },
		{ type: "toolCall", id: "m3", name: "bash", arguments: BASH("grep -n b f2.ts") },
	]);
	assert.equal(registry!.groupOf("m2")?.leaderId, "m1", "跨消息不得断组");
	assert.equal(registry!.groupOf("m3")?.leaderId, "m1", "跨消息不得断组");
	assert.deepEqual(renderBlock("bash", "m1", BASH("grep -n a f1.ts")), [
		header(3),
		'  └ Search "a" in f1.ts',
		"    Read /a/x.ts",
		'    Search "b" in f2.ts',
	]);

	// 但消息里出现旁白就断（这条规则不变）
	reset();
	replay([{ type: "toolCall", id: "n1", name: "bash", arguments: BASH("grep -n a f1.ts") }]);
	replay([
		{ type: "text", text: "先看到这里。" },
		{ type: "toolCall", id: "n2", name: "bash", arguments: BASH("grep -n b f2.ts") },
	]);
	assert.equal(registry!.groupOf("n2")?.leaderId, "n2", "旁白仍要断组");
});

test("回归：回放历史（resume / fork）也要断组，不得整段并成一块", { skip }, () => {
	// pi 重建历史时不发 `message_*`（`renderInitialMessages` 只构造组件就渲染），
	// 所以历史里的断组事件由 `index.ts` 的 `hydrateFromHistory` 重放 `buildContextEntries()` 补上。
	// 不补的话：因为消息边界不再断组，整个会话会并成一块 —— 实测最大 326 个成员、
	// 屏幕只显示 5 行，历史等于全丢（本轮实测 367 个会话里 319 个中招）。
	reset();
	// 直接重放「历史条目」的形态（与 hydrateFromHistory 同源：按序 replayMessage / noteUserMessage）
	const history = [
		{ type: "thinking", text: "a" },
		{ type: "toolCall", id: "H1", name: "bash", arguments: BASH("grep -n a f1.ts") },
		{ type: "toolCall", id: "H2", name: "read", arguments: READ("/a/one.ts") },
		// 下一条 assistant 消息：旁白断组（thinking 2026-12-17 起不再断组）
		{ type: "text", text: "换个方向查 b。" },
		{ type: "thinking", text: "b" },
		{ type: "toolCall", id: "H3", name: "bash", arguments: BASH("grep -n b f2.ts") },
	];
	// 分成两条消息重放（历史的形态就是多条）
	replay(history.slice(0, 3));
	replay(history.slice(3));
	assert.equal(registry!.groupOf("H2")?.leaderId, "H1", "同一条消息里的 Search 与 Read 合一块");
	assert.equal(registry!.groupOf("H3")?.leaderId, "H3", "历史里的旁白必须断组（不得整段并一块）");
});

test("混来源：同一块里原生 Read 与 bash 转义 Read 分行，加粗只落在原生那行", { skip }, () => {
	// 2026-10-06 第二轮：分组不再按家族拆，所以「同组内 read 只可能同来源」不再成立 ——
	// 改由**行内按来源切段**来保住「加粗 = 原生工具」。
	reset();
	const content = [
		{ type: "toolCall", id: "c1", name: "bash", arguments: BASH("cat /a/first.ts") },
		{ type: "toolCall", id: "N1", name: "read", arguments: READ("/a/second.ts") },
		{ type: "toolCall", id: "N2", name: "read", arguments: READ("/a/third.ts") },
		{ type: "toolCall", id: "c2", name: "bash", arguments: BASH("cat /a/fourth.ts") },
	];
	replay(content);
	// 四条同组（不再被家族切开）
	for (const id of ["N1", "N2", "c2"]) {
		assert.equal(registry!.groupOf(id)?.leaderId, "c1", `${id} 应与 c1 同组`);
	}
	assert.deepEqual(renderBlock("bash", "c1", content[0]!.arguments), [
		header(4),
		"  └ Read /a/first.ts", // bash 转义：不加粗
		"    Read /a/second.ts, /a/third.ts", // 两个原生 read 合并
		"    Read /a/fourth.ts", // 又回到 bash：换行重新写动词
	]);
	// 着色只落在原生那一行（第二行）：syntaxString；bash 的两行走 mdCode
	const lines = renderBlockRaw("bash", "c1", content[0]!.arguments);
	assert.equal(verbColorSlot(lines[1]!, "Read"), "mdCode", "第一行是 bash 转义，应为 mdCode");
	assert.equal(verbColorSlot(lines[2]!, "Read"), "syntaxString", "第二行是原生 read，应为字符串色");
	assert.equal(verbColorSlot(lines[3]!, "Read"), "mdCode", "第三行又是 bash 转义，应为 mdCode");
	for (const row of lines.slice(1)) assert.equal(readVerbIsBold(row), false, `列内都不再靠加粗区分：${JSON.stringify(plain(row))}`);
});

test("家族已取消：原生 read 与 bash 转义 Read 现在同组（旧规则的反向断言）", { skip }, () => {
	// 旧实现里 familyOf 把两者拆成两组（2026-10-06 第四轮）；第二轮用户要求合并，
	// 所以这条改成反向断言 —— 若哪天有人再把家族规则加回来，这里会立刻变红。
	const B = (id: string, cmd: string) => ({ type: "toolCall", id, name: "bash", arguments: BASH(cmd) });
	reset();
	replay([
		{ type: "thinking", text: "x" },
		B("g1", "cd /tmp; git status"),
		B("l1", "cd /tmp; ls -t sessions/ | head -5"),
		B("r1", "cd /tmp; sed -n '1,60p' CHANGELOG.md"),
		{ type: "toolCall", id: "R1", name: "read", arguments: READ("/a/x.ts") },
		B("s2", "cd /tmp; grep -n c f2.ts"),
	]);
	for (const id of ["l1", "r1", "R1", "s2"]) {
		assert.equal(registry!.groupOf(id)?.leaderId, "g1", `${id} 应与 g1 同组（家族与类别都不再断组）`);
	}
});

test("组头信息：`• Explored (N actions • 状态计数)` 与 Bash 组同一套逻辑，文案用 actions", { skip }, () => {
	reset();
	const content = [
		{ type: "toolCall", id: "k1", name: "bash", arguments: BASH("grep -n a f1.ts") },
		{ type: "toolCall", id: "k2", name: "bash", arguments: BASH("grep -n b f2.ts") },
		{ type: "toolCall", id: "k3", name: "bash", arguments: BASH("grep -n c f3.ts") },
	];
	replay(content);
	const headerLine = (): string => plain(renderBlockRaw("bash", "k1", content[0]!.arguments)[0]!);
	assert.equal(headerLine(), "• Explored (3 actions • 3 running)");
	registry!.setMemberStatus("k1", "ok");
	assert.equal(headerLine(), "• Explored (3 actions • 1 success • 2 running)");
	registry!.setMemberStatus("k2", "error");
	assert.equal(headerLine(), "• Explored (3 actions • 1 success 1 failure • 1 running)");
	registry!.setMemberStatus("k3", "ok");
	assert.equal(headerLine(), "• Explored (3 actions • 2 success 1 failure)");
	// 颜色槽与 Bash 组一致：成功绿、失败黄
	pi!.initTheme("pi-coder-1337", false);
	const GREEN = "\u001b[38;2;139;195;145m";
	const WARN = "\u001b[38;2;253;176;130m";
	const raw = renderBlockRaw("bash", "k1", content[0]!.arguments)[0]!;
	assert.ok(raw.includes(GREEN) && raw.includes("2 success"), `成功段应为绿槽：${JSON.stringify(raw)}`);
	assert.ok(raw.includes(WARN) && raw.includes("1 failure"), `失败段应为黄槽：${JSON.stringify(raw)}`);
});

test("状态：组头圆点按全组状态变色（跑=白，全 ok=绿，有错=红）", { skip }, () => {
	reset();
	replay([
		{ type: "toolCall", id: "s1", name: "bash", arguments: BASH("grep -n a f1.ts") },
		{ type: "toolCall", id: "s2", name: "bash", arguments: BASH("grep -n b f2.ts") },
	]);
	// 用 pi-coder-1337：text=`#f8f8f2` 白、toolDiffAdded=`#8bc391` 绿、toolDiffRemoved=`#e27878` 红
	pi!.initTheme("pi-coder-1337", false);
	const WHITE = "\u001b[38;2;248;248;242m";
	const GREEN = "\u001b[38;2;139;195;145m";
	const RED = "\u001b[38;2;226;120;120m";
	const dotOf = (): string => {
		const component = new pi!.ToolExecutionComponent("bash", "s1", BASH("grep -n a f1.ts"), {}, definitionOf("bash"), { requestRender() {} }, CWD);
		component.markExecutionStarted();
		component.setArgsComplete?.();
		const line = component.render(100).find((l) => l.includes("\u2022")) ?? "";
		return line.slice(0, 22);
	};
	assert.ok(dotOf().startsWith(WHITE), `还有成员在跑 → 白，实际 ${JSON.stringify(dotOf())}`);
	registry!.setMemberStatus("s1", "ok");
	assert.ok(dotOf().startsWith(WHITE), `仍有一个在跑 → 还是白，实际 ${JSON.stringify(dotOf())}`);
	registry!.setMemberStatus("s2", "ok");
	assert.ok(dotOf().startsWith(GREEN), `全部成功 → 绿，实际 ${JSON.stringify(dotOf())}`);
	registry!.setMemberStatus("s2", "error");
	assert.ok(dotOf().startsWith(RED), `有错 → 红，实际 ${JSON.stringify(dotOf())}`);
});

test("行上限：新行在最下面、`… +N` 在最上面（与 Bash 组同向），展开态全出", { skip }, () => {
	// 用户 2026-12-14 定的形态：新加入组的行显示在最下面，上面的依次向上滚动 ——
	//
	//     • Explored (7 actions • 7 running)
	//       └ … +2
	//         Search "needle2" in file2.ts
	//         …
	//         Search "needle6" in file6.ts
	reset();
	const content = Array.from({ length: 7 }, (_, i) => ({
		type: "toolCall",
		id: `c${i}`,
		name: "bash",
		// 每行一个独立 search，避免被 read 合并
		arguments: BASH(`grep -n needle${i} file${i}.ts`),
	}));
	replay(content);
	const collapsed = renderBlock("bash", "c0", content[0]!.arguments);
	assert.deepEqual(collapsed, [
		header(7),
		"  └ … +2",
		'    Search "needle2" in file2.ts',
		'    Search "needle3" in file3.ts',
		'    Search "needle4" in file4.ts',
		'    Search "needle5" in file5.ts',
		'    Search "needle6" in file6.ts',
	]);
	// `└ ` 仍在整块第一行（现在它属于 `… +N` 那一行），正文全部四格缩进
	assert.equal(collapsed.filter((l) => l.includes("└ ")).length, 1);
	const expanded = renderBlock("bash", "c0", content[0]!.arguments, true);
	assert.ok(!expanded.some((l) => /… \+\d+$/.test(l)), "展开态不该折");
	assert.deepEqual(expanded.slice(1), content.map((m) => `  ${m === content[0] ? "└ " : "  "}${m.arguments.command.replace(/^grep -n (\S+) (\S+)$/, 'Search "$1" in $2')}`));
});

test("缩略：用户 2026-10-27 报的形态 —— 超宽时缩到一行、不折行", { skip }, () => {
	// 用户贴的两个例子，分别覆盖缩略的两个阶段：
	//
	//   ① └ Search "glass_block\|purple_stained_glass" in tools/cloudland-kit-fingerpri
	//        nt.mjs                       ← 只缩路径就够（阶段 A）
	//   ② └ Search "export function blockInd…columnKey|COLUMN_HEIGHT" in src/voxel/cons
	//        tants.js                     ← 模式串太长，得先缩模式串、文件名保持全称（阶段 B）
	//
	// 两个例子的目标相同：一行装下，模式串与文件名**都不被缩没**。
	reset();
	const args = { pattern: "glass_block\\|purple_stained_glass", path: "tools/cloudland-kit-fingerprint.mjs" };
	replay([{ type: "toolCall", id: "u1", name: "grep", arguments: args }]);
	const lines = renderBlock("grep", "u1", args, false, 90);
	assert.equal(lines.length, 2, `应只有「组头 + 1 行」：${JSON.stringify(lines)}`);
	assert.equal(lines[1]!, '  └ Search "glass_block\\|purple_stained_glass" in tools/cloudland-kit-fingerprint.mjs');

	// ① 只丢目录：模式串与文件名全称都还在
	const stageA = renderBlock("grep", "u1", args, false, 80);
	assert.equal(stageA.length, 2, `80 列下也不得折行：${JSON.stringify(stageA)}`);
	assert.ok(stageA[1]!.includes('"glass_block\\|purple_stained_glass"'), `模式必须原样：${JSON.stringify(stageA[1])}`);
	assert.ok(stageA[1]!.endsWith("cloudland-kit-fingerprint.mjs"), `文件名必须全称：${JSON.stringify(stageA[1])}`);
	assert.ok(!stageA[1]!.includes("tools/"), `目录应被丢掉：${JSON.stringify(stageA[1])}`);

	// ② 模式串太长 → 先缩模式串（省略中间、两头都保），文件名仍全称
	reset();
	const args2 = { pattern: "export function blockIndex|columnKey|COLUMN_HEIGHT", path: "src/voxel/constants.js" };
	replay([{ type: "toolCall", id: "u2", name: "grep", arguments: args2 }]);
	const stageB = renderBlock("grep", "u2", args2, false, 76);
	assert.equal(stageB.length, 2, `应缩成一行：${JSON.stringify(stageB)}`);
	const bodyB = stageB[1]!;
	assert.ok([...bodyB].length <= 76, `不得超宽：${[...bodyB].length} > 76`);
	assert.ok(bodyB.includes("…"), `模式串应被缩：${JSON.stringify(bodyB)}`);
	assert.ok(bodyB.includes('"export function '), `模式串开头要保住：${JSON.stringify(bodyB)}`);
	assert.ok(bodyB.includes("COLUMN_HEIGHT\""), `模式串结尾要保住：${JSON.stringify(bodyB)}`);
	assert.ok(bodyB.endsWith(" in constants.js"), `文件名必须全称：${JSON.stringify(bodyB)}`);

	// 同一断言在 read 侧：`Read <超长名> 100-169` 缩成一行，行号区间整体保留
	reset();
	const readArgs = { path: "/Users/bachi/jaylli/litellm-any/clients/pi/extensions/explored-group/a-very-long-file-name-for-wrapping.ts", offset: 100, limit: 70 };
	replay([{ type: "toolCall", id: "u3", name: "read", arguments: readArgs }]);
	const readLines = renderBlock("read", "u3", readArgs, false, 60);
	assert.equal(readLines.length, 2, `read 也应缩成一行：${JSON.stringify(readLines)}`);
	assert.ok(readLines[1]!.endsWith("for-wrapping.ts 100-169"), `行号区间必须完整保留：${JSON.stringify(readLines[1])}`);
});

test("宽度：每行可见宽度不超过终端宽", { skip }, () => {
	reset();
	replay([
		{ type: "toolCall", id: "w1", name: "bash", arguments: BASH("grep -rn 'a-very-long-pattern-indeed-with-many-chars' some/deeply/nested/directory/path | head") },
		{ type: "toolCall", id: "w2", name: "read", arguments: READ("/Users/bachi/jaylli/litellm-any/clients/pi/extensions/explored-group/registry.ts") },
		{ type: "toolCall", id: "w3", name: "read", arguments: READ("/Users/bachi/jaylli/litellm-any/clients/pi/extensions/explored-group/render.ts") },
	]);
	for (const width of [40, 60, 80, 120]) {
		for (const line of renderBlock("bash", "w1", BASH("grep -rn x f | head"), false, width)) {
			const visible = [...line].length; // fixture 全 ASCII
			assert.ok(visible <= width, `width=${width} 超宽 ${visible}: ${JSON.stringify(line)}`);
		}
	}
});

test("宽度：组头不超过终端宽（尾巴放不下先丢尾巴，仍放不下才截断）", { skip }, () => {
	// 2026-12-20 实际崩溃：50 列终端上恢复会话，组头
	// `• Explored (2 actions • 1 success • 1 running) ▸ 101 lines`（58 列）被 pi-tui 的
	// `Rendered line … exceeds terminal width` 直接抛错杀进程（进程退出，不是渲染错位）。
	reset();
	const content = [
		{ type: "toolCall", id: "e1", name: "read", arguments: READ("/tmp/a.ts") },
		{ type: "toolCall", id: "e2", name: "read", arguments: READ("/tmp/b.ts") },
	];
	replay(content);
	registry!.setMemberStatus("e1", "ok"); // e2 仍在跑
	registry!.setMemberResultLines("e1", 101);
	const visibleOf = (line: string): number => [...line].length; // fixture 全单列字符

	// 58 列刚够：计数 + 尾巴都在
	const wide = renderBlock("read", "e1", READ("/tmp/a.ts"), false, 58);
	assert.equal(
		wide[0],
		"• Explored (2 actions • 1 success • 1 running) ▸ 101 lines",
		`58 列应完整：${JSON.stringify(wide[0])}`,
	);

	// 50 列：尾巴放不下 → 丢尾巴，计数完整保留
	const narrow = renderBlock("read", "e1", READ("/tmp/a.ts"), false, 50);
	assert.equal(narrow[0], "• Explored (2 actions • 1 success • 1 running)", `50 列应丢尾巴：${JSON.stringify(narrow[0])}`);
	assert.ok(visibleOf(narrow[0]!) <= 50, `不得超宽：${visibleOf(narrow[0]!)} > 50`);

	// 更窄（连计数都放不下）：整行截断，仍不超过终端宽
	for (const width of [30, 20]) {
		for (const line of renderBlock("read", "e1", READ("/tmp/a.ts"), false, width)) {
			assert.ok(visibleOf(line) <= width, `width=${width} 超宽 ${visibleOf(line)}：${JSON.stringify(line)}`);
		}
	}
});

test("展开态：成员各自显示内容（折叠态则隐身）", { skip }, () => {
	reset();
	// 原生 read 自成一组（家族规则），所以两个原生 read 才能同组
	replay([
		{ type: "toolCall", id: "x1", name: "read", arguments: READ("/tmp/leader.ts") },
		{ type: "toolCall", id: "x2", name: "read", arguments: READ("/tmp/a.ts") },
	]);
	// 结果必须真给：展开态放的正是「成员自己的内容」，没结果时它本来就是 0 行
	const result = { content: [{ type: "text", text: "line1\nline2\nline3" }], details: {} };
	const renderWith = (expanded: boolean): string[] => {
		const c = new pi!.ToolExecutionComponent("read", "x2", READ("/tmp/a.ts"), {}, definitionOf("read"), { requestRender() {} }, CWD);
		c.markExecutionStarted();
		c.setArgsComplete?.();
		c.setExpanded(expanded);
		c.updateResult(result, false);
		const lines = c.render(100).map(plain);
		if (lines[0] === "") lines.shift();
		return lines;
	};
	assert.equal(renderWith(false).length, 0, "折叠态成员必须隐身");
	const expanded = renderWith(true);
	assert.ok(expanded.some((l) => l.includes("line1")), `展开态必须能看到内容：${JSON.stringify(expanded)}`);
});

test("形态：└ 整块只出现一次，后续成员行四格缩进", { skip }, () => {
	// 用户 2026-10-06 第三轮定：树拐角只在第一行。后续成员行（以及 read 合并行的折行续行）
	// 一律四格缩进 —— 与 bash / codemode / web-search 结果树同一条语言。
	reset();
	replay([
		{ type: "thinking", text: "x" },
		{ type: "toolCall", id: "z1", name: "grep", arguments: { pattern: "alpha", path: "clients/pi" } },
		{ type: "toolCall", id: "z2", name: "ls", arguments: { path: "clients/pi/extensions" } },
	]);
	const lines = renderBlock("grep", "z1", { pattern: "alpha", path: "clients/pi" });
	assert.deepEqual(lines, [
		header(2),
		'  └ Search "alpha" in clients/pi',
		"    List clients/pi/extensions",
	]);
	// 首行 `└ ` 在列 2；续行是四格空格，正文（`List` 的 L）与首行正文同列（列 4）
	assert.equal(lines[1]!.indexOf("Search"), 4);
	assert.equal(lines[2]!.indexOf("List"), 4);
});

test("回归：read 合并行折行时续行不重画 └（但保留 Read 与行号）", { skip }, () => {
	// 折行的续行重画 `Read `（动词，不重画就成了光秃秃一串路径），但不重画 `└ `。
	// fixture 用长路径强制在窄宽度下折行（行号区间必须跟着各自那一段走）。
	reset();
	const a = "/Users/bachi/jaylli/litellm-any/clients/pi/extensions/explored-group/very-long-name-a.ts";
	const b = "/Users/bachi/jaylli/litellm-any/clients/pi/extensions/explored-group/very-long-name-b.ts";
	replay([
		{ type: "toolCall", id: "f1", name: "read", arguments: { path: a, offset: 100, limit: 70 } },
		{ type: "toolCall", id: "f2", name: "read", arguments: { path: b } },
	]);
	const lines = renderBlock("read", "f1", { path: a, offset: 100, limit: 70 }, false, 80);
	assert.equal(lines.filter((l) => l.includes("└ ")).length, 1, `└ 只该出现一次：${JSON.stringify(lines)}`);
	for (const line of lines.slice(2)) assert.ok(line.startsWith("    Read "), `续行应四格缩进且重画 Read：${JSON.stringify(line)}`);
	assert.ok(lines[1]!.includes("100-169"), `行号区间必须保留：${JSON.stringify(lines)}`);
});

test("颜色：Read 携带行号区间时，数字用 warning、中间的横线用前景色（用户 2026-10-07 定）", { skip }, () => {
	// 钉 pi-coder-1337 的真实字节。这条测试**故意**断言具体颜色值：判据本身就是「哪个槽位」，
	// 用宽松正则去「提取颜色」等于没测（memory「渲染测试别断言颜色值」的例外在这里是刻意的 ——
	// 那条约会的前提是「槽位不重要」，而这里槽位就是需求）。
	pi!.initTheme("pi-coder-1337", false);
	const WARN = "\u001b[38;2;253;176;130m"; // theme.fg("warning", …)
	const FG = "\u001b[38;2;248;248;242m"; // theme.fg("text", …) —— 主题的 `fg` 变量就是这个槽
	const OFF = "\u001b[39m";
	const p = "/Users/bachi/jaylli/litellm-any/a.ts";
	const span = (args: any): string => {
		reset();
		replay([{ type: "toolCall", id: "s1", name: "read", arguments: args }]);
		return renderBlockRaw("read", "s1", args).find((l) => l.includes("a.ts")) ?? "";
	};

	// ① offset+limit：`100`(warning) `-`(前景色) `169`(warning)
	assert.ok(
		span({ path: p, offset: 100, limit: 70 }).includes(` ${WARN}100${OFF}${FG}-${OFF}${WARN}169${OFF}`),
		`①② 应为 100(warning)-（前景）169(warning)：${JSON.stringify(span({ path: p, offset: 100, limit: 70 }))}`,
	);
	// ② 只给 offset：只有数字上色，不该凭空出现一条横线（也就不会有横线那份前景色）
	const onlyOffset = span({ path: p, offset: 100 });
	assert.ok(onlyOffset.includes(` ${WARN}100${OFF}`), `只给 offset 时应上色：${JSON.stringify(onlyOffset)}`);
	assert.ok(!onlyOffset.includes(FG), `只给 offset 时不该有横线：${JSON.stringify(onlyOffset)}`);
	// ③ 不带区间：整行不得出现 warning
	assert.ok(!span({ path: p }).includes(WARN), `无区间时不该上色：${JSON.stringify(span({ path: p }))}`);

	// ④ bash 转义出来的 Read（`sed -n '100,169p' f`）同样上色，但 `Read` 本身不加粗
	reset();
	const cmd = { command: `sed -n '100,169p' ${p}` };
	replay([{ type: "toolCall", id: "s2", name: "bash", arguments: cmd }]);
	const bashLine = renderBlockRaw("bash", "s2", cmd).find((l) => l.includes("a.ts")) ?? "";
	assert.ok(bashLine.includes(`${WARN}100${OFF}${FG}-${OFF}${WARN}169${OFF}`), `bash 的区间也要上色：${JSON.stringify(bashLine)}`);
	assert.ok(!readVerbIsBold(bashLine), `bash 的 Read 不加粗：${JSON.stringify(bashLine)}`);
});

test("颜色：折行不许把行号区间劈成两半（劈了就只剩半边颜色）", { skip }, () => {
	// 上色是靠在行尾认「空格 + 数字（-数字）」，而更早的 break-all 折行会在**字符级**断开 ——
	// 实测宽度 60 时 `…a.ts 100-169` 正好劈在数字中间，第二行成了 `Read -169`：
	// 区间没了（`-169` 单独毫无意义）颜色也只剩半边。区间是这一行唯一的结构化信息，
	// 折行时按整体处理：贴不上就整块另起一行。
	pi!.initTheme("pi-coder-1337", false);
	const WARN = "\u001b[38;2;253;176;130m";
	const FG = "\u001b[38;2;248;248;242m";
	const OFF = "\u001b[39m";
	reset();
	const args = {
		path: "/Users/bachi/jaylli/litellm-any/clients/pi/extensions/explored-group/very-long-name-a.ts",
		offset: 100,
		limit: 70,
	};
	replay([{ type: "toolCall", id: "w1", name: "read", arguments: args }]);
	for (const width of [60, 50, 45]) {
		const lines = renderBlockRaw("read", "w1", args, width);
		const intact = lines.filter((l) => l.includes(`${WARN}100${OFF}${FG}-${OFF}${WARN}169${OFF}`));
		assert.equal(intact.length, 1, `width=${width} 时区间应完整出现在某一行且带色：${JSON.stringify(lines)}`);
		for (const line of lines) {
			const visible = [...plain(line)].length;
			assert.ok(visible <= width, `width=${width} 超宽 ${visible}：${JSON.stringify(plain(line))}`);
		}
	}
});

test("回归：只给 offset / 只给 limit 时行号也得看得见（对齐 pi 原生）", { skip }, () => {
	// 旧实现的条件是 `offset && limit`，于是只给一个参数时整段区间静默消失（用户 2026-10-06 报
	// 「行号信息似乎丢失了」）。真实语料里这两种形态都存在：全库 440 个会话统计
	// `offset+limit` 1176 次 / 只给 `offset` 40 次 / 只给 `limit` 90 次。
	const p = "/Users/bachi/jaylli/litellm-any/a.ts";
	const cases: Array<[any, string]> = [
		[{ path: p, offset: 100, limit: 70 }, " 100-169"],
		[{ path: p, offset: 100 }, " 100"],
		[{ path: p, limit: 45 }, " 1-45"],
		[{ path: p }, ""],
		[{ path: p, offset: 1, limit: 1 }, " 1-1"],
	];
	for (const [args, span] of cases) {
		reset();
		replay([{ type: "toolCall", id: "s", name: "read", arguments: args }]);
		const line = renderBlock("read", "s", args)[1]!;
		assert.equal(line, `  └ Read a.ts${span}`, JSON.stringify(args));
	}
});

test("render：glob 的行首动词是字符串色的 Glob（原生工具）", { skip }, () => {
	// 不直接 import `render.ts` 的 `nativeVerbFor`：它 import 了 pi-tui，从 `node --test`
	// 里解析不到（loader alias 只在 pi 的加载器里生效）。改为走真实渲染路径断言结果。
	reset();
	replay([{ type: "toolCall", id: "b", name: "glob", arguments: { pattern: "**/*.ts", path: "clients/pi" } }]);
	const raw = renderBlockRaw("glob", "b", { pattern: "**/*.ts", path: "clients/pi" });
	const row = raw.find((line) => plain(line).includes("Glob"))!;
	assert.ok(row, `没找到 Glob 行：${JSON.stringify(raw.map(plain))}`);
	assert.equal(verbColorSlot(row, "Glob"), "syntaxString", `Glob 应为字符串色：${JSON.stringify(plain(row))}`);
	assert.equal(verbIsBold(row, "Glob"), false, `Glob 不再加粗：${JSON.stringify(plain(row))}`);
});

test("render：连续 glob + grep 并进同一个 Explored，且 glob 不切断分组", { skip }, () => {
	reset();
	replay([
		{ type: "toolCall", id: "g1", name: "glob", arguments: { pattern: "**/*.ts", path: "clients/pi" } },
		{ type: "toolCall", id: "g2", name: "grep", arguments: { pattern: "registerTool", path: "clients/pi" } },
	]);
	const lines = renderBlock("glob", "g1", { pattern: "**/*.ts", path: "clients/pi" });
	const flat = lines.join("\n");
	assert.match(flat, /Explored/, `期望一个 Explored 组，实得 ${JSON.stringify(lines)}`);
	assert.match(flat, /Glob \*\*\/\*\.ts in clients\/pi/);
	// 第二个成员在同组里（同一个组的组长是 g1，所以 g2 自己的块渲染 0 行）
	assert.deepEqual(renderBlock("grep", "g2", { pattern: "registerTool", path: "clients/pi" }), []);
});

test("重复：连续两次一样的 `Git show` 收成一行并带 `× 2`（用户 2026-10-29 定）", { skip }, () => {
	// 用户原话：「如果有两个连续的操作展示的结果是完全一样的，就不要再追加显示了，而显示一个 ×N」。
	// 判据是**渲染出来的那一行**（不是 args）：`git show` 与 `git show --stat` 短语一样，
	// 屏幕上看不出差别，对读者就不是两个事实。
	reset();
	const cmd = BASH("git show");
	replay([
		{ type: "toolCall", id: "r1", name: "bash", arguments: cmd },
		{ type: "toolCall", id: "r2", name: "bash", arguments: cmd },
		{ type: "toolCall", id: "r3", name: "bash", arguments: cmd },
		{ type: "toolCall", id: "r4", name: "bash", arguments: cmd },
	]);
	assert.deepEqual(renderBlock("bash", "r1", cmd), [header(4), "  └ Git show × 4"]);
	// 成员块照样隐身（次数只出现在组长那一行里）
	assert.deepEqual(renderBlock("bash", "r2", cmd), []);
});

test("重复：`× N` 用 muted 槽（用户 2026-10-29 定）", { skip }, () => {
	pi!.initTheme("pi-coder-1337", false);
	// 1337 主题的 `muted` = vars.gutterIgnored = #999999（`dim` 是更暗的 comment #6d6d6d，别混）
	const MUTED = "\u001b[38;2;153;153;153m";
	const OFF = "\u001b[39m";
	reset();
	const cmd = BASH("git show");
	replay([
		{ type: "toolCall", id: "m1", name: "bash", arguments: cmd },
		{ type: "toolCall", id: "m2", name: "bash", arguments: cmd },
	]);
	const line = renderBlockRaw("bash", "m1", cmd)[1]!;
	assert.ok(line.includes(`${MUTED} × 2${OFF}`), `× 2 应为 muted：${JSON.stringify(line)}`);
});

test("重复：只合并**连续**的同一行，隔开之后各算各的次数", { skip }, () => {
	// 用户的约束是「两个**连续**的操作」—— `Git show` → `Git log` → `Git show` 是两个事实
	// （中间看一眼 log 再回来），不能算 ×2。
	reset();
	replay([
		{ type: "toolCall", id: "x1", name: "bash", arguments: BASH("git show") },
		{ type: "toolCall", id: "x2", name: "bash", arguments: BASH("git log") },
		{ type: "toolCall", id: "x3", name: "bash", arguments: BASH("git show") },
	]);
	assert.deepEqual(renderBlock("bash", "x1", BASH("git show")), [
		header(3),
		"  └ Git show",
		"    Git log",
		"    Git show",
	]);
});

test("重复：`× N` 占的列不把行撑宽（窄终端下重复行仍装得下）", { skip }, () => {
	// 标记是行尾追加的，所以缩略预算必须先**预扣**标记宽度 —— 否则 80 列的终端上
	// 已经刚好装满的那一行加上 ` × 12` 就多出 5 列，又被推回折行。
	reset();
	const cmd = BASH("grep -rn 'a-fairly-long-pattern-string-here-ok' some/rather/long/nested/directory/path");
	replay(Array.from({ length: 12 }, (_, i) => ({ type: "toolCall", id: `n${i}`, name: "bash", arguments: cmd })));
	for (const width of [60, 70, 80]) {
		const lines = renderBlock("bash", "n0", cmd, false, width);
		assert.equal(lines.length, 2, `width=${width} 应只有组头 + 1 行：${JSON.stringify(lines)}`);
		assert.ok(lines[1]!.endsWith("× 12"), `应有 × 12：${JSON.stringify(lines[1])}`);
		for (const line of lines) {
			const visible = [...line].length; // fixture 全 ASCII
			assert.ok(visible <= width, `width=${width} 超宽 ${visible}：${JSON.stringify(line)}`);
		}
	}
});

test("重复：判据是渲染结果而不是 args（`git show` 与 `git show --stat` 收成一行）", { skip }, () => {
	// 用户的口径是「**展示的结果**完全一样」：两条命令在树上长得一模一样，读者看不出区别，
	// 重复显示就没多给任何信息。这一条钉住判据用哪一层：拿 args 比就收不起来。
	reset();
	const a = BASH("git show");
	const b = BASH("git show --stat");
	replay([
		{ type: "toolCall", id: "y1", name: "bash", arguments: a },
		{ type: "toolCall", id: "y2", name: "bash", arguments: b },
	]);
	assert.deepEqual(renderBlock("bash", "y1", a), [header(2), "  └ Git show × 2"]);
});

test("重复：read 合并行里的重复文件名也收成一处（`Read a.ts, b.ts` 不再出现两次 b.ts）", { skip }, () => {
	// 合并行里同一个文件出现两次，读者也只需要知道「读过它」一次。多次读不同区间是**不同**的行
	// （`Read a.ts 100` / `Read a.ts 200` 是两条事实），所以这里只合并完全相同的段。
	reset();
	replay([
		{ type: "toolCall", id: "d1", name: "read", arguments: READ("/tmp/a.ts") },
		{ type: "toolCall", id: "d2", name: "read", arguments: READ("/tmp/b.ts") },
		{ type: "toolCall", id: "d3", name: "read", arguments: READ("/tmp/b.ts") },
		{ type: "toolCall", id: "d4", name: "read", arguments: READ("/tmp/a.ts") },
	]);
	assert.deepEqual(renderBlock("read", "d1", READ("/tmp/a.ts")), [
		header(4),
		"  └ Read /tmp/a.ts, /tmp/b.ts",
	]);
	// 重复的**整行** read（写成 `× N` 那种）不可达：连续的 read 总是先被合成同一个合并行，
	// 而那个合并行里的重复段由上面的 dedupeReadPieces 静默收掉（用户只需要知道「读过它」一次）。
});

test("重复：次数算的是被收掉的那些行，`… +N` 折的是收完之后的剩余行", { skip }, () => {
	// 两笔账必须分开：`× N` 是「重复了几次」，`… +N` 是「还有几行没显示」。
	reset();
	const content = [];
	for (let i = 0; i < 4; i++) content.push({ type: "toolCall", id: `a${i}`, name: "bash", arguments: BASH("git show") });
	for (let i = 0; i < 6; i++) content.push({ type: "toolCall", id: `b${i}`, name: "bash", arguments: BASH(`grep -n needle${i} file${i}.ts`) });
	replay(content);
	const lines = renderBlock("bash", "a0", BASH("git show"));
	// 4 次重复只占 1 行，加上 6 条 search 共 7 行 > GROUP_MAX_ROWS(5) ⇒ 藏最早的 2 行
	//（`Git show × 4` 与 needle0），`… +2` 顶上、最新 5 条留在底部。
	assert.deepEqual(lines, [
		header(10),
		"  └ … +2",
		'    Search "needle1" in file1.ts',
		'    Search "needle2" in file2.ts',
		'    Search "needle3" in file3.ts',
		'    Search "needle4" in file4.ts',
		'    Search "needle5" in file5.ts',
	]);
});

// ───────────────────────── 2026-12-14：断点必须落在内容顺序上 ─────────────────────────
//
// 用户报的症状：「屏幕上紧挨着的三个 Explored，中间什么也没隔」。根因是断点落错了位置：
//   ① `tool_call` 事件**迟到**断组 —— 它在整条消息流完之后才逐个发，于是内容顺序里靠前
//      的那个不可折叠工具的断点，落在后面已登记的块之后；
//   ② 流式期拿**半截参数**当终态 —— 半截命令的判定两个方向都会翻，误判成「确定不可折叠」
//      而提前封口，而分组从不反注册。
// 口径（用户 2026-12-14 确认，2026-12-15 补充）：旁白、Thought、非 bash 且不可折叠的
// tool call（含 edit / write）**都会打断归类**；非只读 bash 归 Bash 组，与 Explored 交替
// 出现时互不打断。只有中间什么都没隔（或只隔着 Bash 组）时才并进上一个 Explored。

test("回归：迟到的 tool_call 事件不得切开 content 里已判过的块", { skip }, () => {
	// 真实顺序：msg = [旁白, task_set, grep]。流式期 grep 先登记；执行期 task_set 的
	// `tool_call` 事件才到 —— 旧代码在这里 `beginBreak()`，把 grep 那个组关掉，
	// 于是紧接着的 read 另开一组（屏幕上就是三个相邻的 Explored）。
	reset();
	replay([
		{ type: "text", text: "先做两件事。" },
		{ type: "toolCall", id: "T1", name: "task_set", arguments: { tasks: ["a"] } },
		{ type: "toolCall", id: "G1", name: "grep", arguments: { pattern: "message_end" } },
	]);
	const before = registry!.groupOf("G1")?.leaderId;
	assert.equal(before, "G1", "grep 自成一组（前面有旁白与不可折叠的 task_set）");
	registry!.noteToolCall("T1", "task_set", { tasks: ["a"] });
	assert.equal(registry!.groupOf("G1")?.leaderId, before, "迟到的 tool_call 不得改写已定的分组");
	replay([{ type: "toolCall", id: "R1", name: "read", arguments: READ("/a/agent-session.js") }]);
	assert.equal(registry!.groupOf("R1")?.leaderId, "G1", "中间无间隔 → 并进上一个 Explored");
});

test("回归：tool_call 事件仍为 content 里没有的调用断组（codemode 嵌套）", { skip }, () => {
	// 只有事件可看、content 里没有的 id（codemode 脚本发起的嵌套调用）仍要断组。
	reset();
	replay([{ type: "toolCall", id: "G1", name: "grep", arguments: { pattern: "x" } }]);
	assert.equal(registry!.noteToolCall("NESTED", "write", { path: "/tmp/x" }), false);
	replay([{ type: "toolCall", id: "G2", name: "grep", arguments: { pattern: "y" } }]);
	assert.equal(registry!.groupOf("G2")?.leaderId, "G2", "嵌套的 write 事件仍要断组");
});

test("回归：流式期半截命令不得当终态（不可折叠 → 只读会翻）", { skip }, () => {
	// `cd X && echo "…"` 的每一帧都是 `no significant verb`，而完整命令是 `search`。
	// 旧代码在流式期就 `beginBreak()`，断点永久生效。
	reset();
	replay([{ type: "toolCall", id: "A", name: "read", arguments: READ("/a.ts") }]);
	replayStreaming([
		{ type: "toolCall", id: "A", name: "read", arguments: READ("/a.ts") },
		{ type: "toolCall", id: "B", name: "bash", arguments: BASH('cd /x && echo "=== 标题 ==="') },
	]);
	assert.equal(registry!.groupOf("B"), undefined, "半截命令不得登记");
	replay([
		{ type: "toolCall", id: "A", name: "read", arguments: READ("/a.ts") },
		{ type: "toolCall", id: "B", name: "bash", arguments: BASH('cd /x && echo "=== 标题 ===" && grep -n "markdownBlock" a.js') },
	]);
	assert.equal(registry!.groupOf("B")?.leaderId, "A", "参数到齐后是只读 → 并进 A");
});

test("回归：流式期只读结论可能被推翻时不得先登记（cat → cat > f）", { skip }, () => {
	// 只读 → 不可折叠：`cd X && cat` 判只读，下一片字符变成 `cat > /tmp/f` 就是写。
	// 一旦先登记，这个块永远归 Explored（分组从不反注册）。
	reset();
	replayStreaming([
		{ type: "toolCall", id: "A", name: "read", arguments: READ("/a.ts") },
		{ type: "toolCall", id: "W", name: "bash", arguments: BASH("cd /x && cat") },
	]);
	assert.equal(registry!.groupOf("W"), undefined, "可能被推翻的只读结论不得先登记");
	replay([
		{ type: "toolCall", id: "A", name: "read", arguments: READ("/a.ts") },
		{ type: "toolCall", id: "W", name: "bash", arguments: BASH("cd /x && cat > /tmp/f") },
		{ type: "toolCall", id: "C", name: "grep", arguments: { pattern: "z" } },
	]);
	assert.equal(registry!.groupOf("W"), undefined, "终态是写 → 不可折叠");
	assert.equal(registry!.groupOf("C")?.leaderId, "A", "写操作走 Bash 组，不打断 Explored");
});

test("回归：同一条消息里 [只读, edit, 只读] 仍要断开（流式只对最后一块停）", { skip }, () => {
	// pi-ai 逐块 append：非最后一块的参数已收齐，可以直接判 —— 不能因为「流式期间一律
	// 不判」而漏掉夹在中间的 edit。
	reset();
	const content = [
		{ type: "toolCall", id: "R1", name: "read", arguments: READ("/a.ts") },
		{ type: "toolCall", id: "E1", name: "edit", arguments: { path: "/b.ts" } },
		{ type: "toolCall", id: "R2", name: "read", arguments: READ("/c.ts") },
	];
	replayStreaming(content);
	replay(content);
	assert.equal(registry!.groupOf("R1")?.leaderId, "R1");
	assert.equal(registry!.groupOf("R2")?.leaderId, "R2", "edit 夹在中间 → 断开");
});

test("回归：两条都以 thinking 开头的消息不得被误认成同一条", { skip }, () => {
	// `sameMessage` 靠「第 done-1 个块还是不是同一个」认「同一条消息的追加」。
	// 旧 `blockKey` 对 text 只取类型 ⇒ 上条停在 text 之后、下一条也以同类型 text 开头时会被误认成
	// 同一条，新消息里那个断组的块就被跳过了。2026-12-17 起 thinking 不再断组，所以用**旁白 text**
	// 来守同一条闸（blockKey 带正文长度，长度不同才能区分开）。
	reset();
	replay([
		{ type: "thinking", thinking: "第一段思考" },
		{ type: "text", text: "第一句" },
	]);
	replay([
		{ type: "text", text: "第二句更长一些的话" },
		{ type: "toolCall", id: "H2", name: "read", arguments: READ("/b.ts") },
	]);
	assert.equal(registry!.groupOf("H2")?.leaderId, "H2", "新消息里第一条就是旁白，必须被重放到并断组");
});

test("回归：重放再次经过已登记的块时，open 组必须跟着它走", { skip }, () => {
	// 实测（2026-12-14，全库 582 个会话扫出来的最后一处）：
	// `[thinking, memory_read, ls, bash]` —— 渲染层的 `renderCall` 先到，ls 已被登记；
	// 重放从 content[0] 再走一遍时，memory_read 的封口把 open 置空，而 ls 的 `register()`
	// 走「已登记 → 提前返回」那条路、**不会把 open 恢复回来**，于是后面的 bash 另开一组。
	// 屏幕上就是两个紧挨着、中间什么也没隔的 Explored。
	reset();
	registry!.ensureRegistered("L", "ls", { path: "/a/ppt" }, true);
	const content = [
		{ type: "thinking", thinking: "x" },
		{ type: "toolCall", id: "M", name: "memory_read", arguments: { name: "x" } },
		{ type: "toolCall", id: "L", name: "ls", arguments: { path: "/a/ppt" } },
		{ type: "toolCall", id: "B", name: "bash", arguments: BASH("cd /d && git status --porcelain") },
	];
	registry!.replayMessage({ role: "assistant", content }, false);
	assert.equal(registry!.groupOf("L")?.leaderId, "L");
	assert.equal(registry!.groupOf("B")?.leaderId, "L", "ls 与 bash 之间没有会封口的块 → 必须同组");
});

test("组头尾巴：结果回来后显示 ▸ N lines，实时累加，错误不计数", { skip }, () => {
	reset();
	replay([
		{ type: "toolCall", id: "res1", name: "read", arguments: READ("/tmp/a.ts") },
		{ type: "toolCall", id: "res2", name: "read", arguments: READ("/tmp/b.ts") },
	]);
	const before = renderBlock("read", "res1", READ("/tmp/a.ts"));
	assert.equal(before.some((l) => l.includes("Results")), false, "还没有结果时不显示尾巴");

	registry!.setMemberResultLines("res1", 10);
	const afterFirst = renderBlock("read", "res1", READ("/tmp/a.ts"));
	assert.ok(
		afterFirst[0]!.includes("• Explored (2 actions • 2 running) ▸ 10 lines"),
		`第一个结果回来就应累加：${JSON.stringify(afterFirst[0])}`,
	);

	registry!.setMemberResultLines("res2", 13);
	const afterSecond = renderBlock("read", "res1", READ("/tmp/a.ts"));
	assert.ok(
		afterSecond[0]!.includes("▸ 23 lines"),
		`第二个结果回来应累加到 23：${JSON.stringify(afterSecond[0])}`,
	);
});

test("组头尾巴：历史 toolResult 也恢复行数，isError 报错不计", { skip }, () => {
	reset();
	replay([
		{ type: "toolCall", id: "hist1", name: "read", arguments: READ("/tmp/a.ts") },
		{ type: "toolCall", id: "hist2", name: "bash", arguments: BASH("grep -n x a.ts") },
	]);
	registry!.noteToolResult({
		role: "toolResult",
		toolCallId: "hist1",
		isError: false,
		content: [{ type: "text", text: "l1\nl2\nl3" }],
	});
	registry!.noteToolResult({
		role: "toolResult",
		toolCallId: "hist2",
		isError: true,
		content: [{ type: "text", text: "boom\nboom2" }],
	});
	const lines = renderBlock("read", "hist1", READ("/tmp/a.ts"));
	assert.ok(
		lines[0]!.includes("▸ 3 lines"),
		`历史 toolResult 恢复 3 行、错误不计：${JSON.stringify(lines[0])}`,
	);
});
