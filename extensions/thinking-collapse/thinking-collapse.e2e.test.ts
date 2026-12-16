/**
 * thinking 两种加载动效（`/thinkflow on` 水流滚动 / `off` 行行切换）+ 收尾摘要的**端到端**验证：用 pi 自己的扩展加载器真加载
 * `thinking-collapse.ts`，拿到它注册的 markdown transformer，再拿**真的 pi-tui `Markdown`
 * 组件**渲染出口文本。
 *
 * 为什么必须走到这一步：本特性的全部价值是「屏幕上长什么样」，而最容易出问题的地方
 * 恰恰在接线处 —— 夹进去的转义会不会被 pi 二次处理、`visibleWidth` 量得对不对、
 * 渲染后会不会超过预算被 pi 折成两行（本扩展的核心约束是出口恰好一行）。
 * 只测纯函数会漏掉这些。
 *
 *   node --test clients/pi/extensions/thinking-collapse/thinking-collapse.e2e.test.ts
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXTENSION_PATH = path.join(HERE, "..", "thinking-collapse.ts");

/**
 * 找本机 pi 的库入口。
 *
 * **顺序很重要**：先看 `PATH` 上的 `pi` shim —— 那才是用户真正在跑的副本（本机是
 * 1.1.0 的 bundle）。`~/.pi/agent/npm/` 下的那份是旧版本残留（0.87.1），它的 pi-tui
 * 没有 `okhslColor` / `foregroundAnsi`（本特性要用），拿它测会“颜色静默消失”而误判成 bug。
 * 这跟 background-tasks 的 findPiLibraryEntry 同一套做法。
 */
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

const cleanups: Array<() => void> = [];
test.after(() => {
	for (const fn of cleanups) fn();
});

interface TransformerLike {
	(markdown: string, context: { messageType: string; isStreaming: boolean; availableWidth: number }): string;
}

interface LoadedExtension {
	/** pi 存的是 `{ transformer, messageTypes }`，不是裸函数。 */
	markdownTransformer?: { transformer: TransformerLike; messageTypes: Set<string> };
	commands: Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>;
	handlers: Map<string, Array<(event: unknown, ctx: unknown) => Promise<unknown> | unknown>>;
}

interface Harness {
	transform: TransformerLike;
	/** 跑一个命令（`/thinkflow`）。 */
	command(args: string, name?: string): Promise<void>;
	startSession(): Promise<void>;
	/** 派发一个扩展事件（流式事件用这个驱动 `thinkingStreaming` 状态机）。 */
	emit(event: string, payload?: Record<string, unknown>): Promise<void>;
	notifies: Array<{ text: string; level?: string }>;
	/** `/thinkflow` 的配置文件。 */
	thinkflowFile: string;
	/** 扩展注册了哪些命令（用来断言 `/think-tail` 已注销）。 */
	commands: string[];
	/** 灯光推帧计数（假 tui 的 `requestRender` 次数）。 */
	lightFrames(): number;
}

async function loadHarness(
	options: {
		/** `/thinkflow` 的初始状态（不传 = 不写配置文件 ⇒ 走出厂默认，即行行切换）。 */
		thinkflow?: boolean;
		/** 预置的历史会话条目（恢复会话场景用）。 */
		history?: Array<Record<string, unknown>>;
		/** 覆盖 `PI_THINKFLOW` 总闸（默认清掉）。 */
		thinkflowEnv?: string;
	} = {},
): Promise<Harness> {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as {
		discoverAndLoadExtensions: (
			configuredPaths: string[],
			cwd: string,
			agentDir?: string,
			eventBus?: unknown,
		) => Promise<{ extensions: LoadedExtension[]; errors: Array<{ path: string; error: string }>; runtime: Record<string, unknown> }>;
		createEventBus: () => unknown;
	};

	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-thinking-e2e-"));
	const agentDir = path.join(root, "agent");
	const projectDir = path.join(root, "project");
	fs.mkdirSync(agentDir, { recursive: true });
	fs.mkdirSync(projectDir, { recursive: true });
	cleanups.push(() => {
		try {
			fs.rmSync(root, { recursive: true, force: true });
		} catch {
			// 清理失败不影响测试结论
		}
	});

	// 让扩展把**它自己 import 的那份 pi-tui** 挂到 globalThis 上（见 `loadTui` 的文件头）。
	// 必须在加载扩展**之前**设好 —— 扩展工厂在模块求值期就跑。
	const savedExpose = process.env.PI_TEST_EXPOSE_TUI;
	process.env.PI_TEST_EXPOSE_TUI = "1";
	cleanups.push(() => {
		if (savedExpose === undefined) delete process.env.PI_TEST_EXPOSE_TUI;
		else process.env.PI_TEST_EXPOSE_TUI = savedExpose;
	});

	// 配置隔离：扩展在 session_start 时按 env 解析路径，所以 env 必须在加载前设好。
	const thinkflowFile = path.join(root, "thinkflow.json");
	if (options.thinkflow !== undefined)
		fs.writeFileSync(thinkflowFile, JSON.stringify({ scroll: options.thinkflow }));
	const savedThinkflowConfig = process.env.PI_THINKFLOW_CONFIG;
	const savedThinkflowState = process.env.PI_THINKFLOW;
	process.env.PI_THINKFLOW_CONFIG = thinkflowFile;
	if (options.thinkflowEnv === undefined) delete process.env.PI_THINKFLOW;
	else process.env.PI_THINKFLOW = options.thinkflowEnv;
	cleanups.push(() => {
		if (savedThinkflowConfig === undefined) delete process.env.PI_THINKFLOW_CONFIG;
		else process.env.PI_THINKFLOW_CONFIG = savedThinkflowConfig;
		if (savedThinkflowState === undefined) delete process.env.PI_THINKFLOW;
		else process.env.PI_THINKFLOW = savedThinkflowState;
	});

	const loaded = await pi.discoverAndLoadExtensions([EXTENSION_PATH], projectDir, agentDir, pi.createEventBus());
	assert.deepEqual(loaded.errors, [], "pi 的扩展加载器不应该报错");
	const extension = loaded.extensions[0];
	assert.ok(extension, "应该加载到 thinking-collapse 扩展");
	assert.ok(extension.markdownTransformer, "应该注册 markdown transformer");

	const notifies: Array<{ text: string; level?: string }> = [];
	// 假 tui：只提供 `requestRender()`（扩展靠 `setWidget` 工厂拿它，用来推灯光帧）。
	let lightFrames = 0;
	const fakeTui = { requestRender: () => { lightFrames += 1; } };
	const ctx = {
		mode: "tui",
		hasUI: true,
		cwd: projectDir,
		ui: {
			notify: (text: string, level?: string) => notifies.push({ text, level }),
			// 探针 widget：工厂被调时把 tui 句柄交给扩展（与 `below-editor-after-statusline` 同一手法）
			setWidget: (_key: string, content: unknown, _options?: unknown) => {
				if (typeof content === "function") (content as (tui: unknown, theme: unknown) => unknown)(fakeTui, {});
			},
			theme: {
				colors: { text: "#e5e5e7", thinkingText: "#a0a0a8" },
				getColorMode: () => "truecolor",
				fg: (_color: string, text: string) => text,
			},
		},
		sessionManager: {
			getEntries: () => [...(options.history ?? [])],
		},
	};

	return {
		transform: extension.markdownTransformer.transformer,
		command: async (args: string, name = "thinkflow") => {
			const command = extension.commands.get(name);
			assert.ok(command, `应该注册 /${name} 命令`);
			await command.handler(args, ctx);
		},
		startSession: async () => {
			for (const handler of extension.handlers.get("session_start") ?? []) await handler({}, ctx);
		},
		emit: async (event, payload = {}) => {
			for (const handler of extension.handlers.get(event) ?? []) await handler({ type: event, ...payload }, ctx);
		},
		notifies,
		thinkflowFile,
		commands: [...extension.commands.keys()],
		lightFrames: () => lightFrames,
	};
}

/**
 * 建 harness 并跑一遍 `session_start`。
 *
 * 真 pi 在会话开始/恢复时**总是**发 `session_start`，transform 则在那之后才被调 ——
 * 所以这里跟着走同一个次序，才能保证测的是真实生命周期。
 */
async function loadSession(
	options: {
		thinkflow?: boolean;
		history?: Array<Record<string, unknown>>;
		thinkflowEnv?: string;
	} = {},
): Promise<Harness> {
	const harness = await loadHarness(options);
	await harness.startSession();
	return harness;
}

const STREAMING = { messageType: "assistant-thinking", isStreaming: true, availableWidth: 60 };
const SETTLED = { messageType: "assistant-thinking", isStreaming: false, availableWidth: 60 };

/**
 * 去掉所有 ANSI，拿回纯文本（与 pi-tui 的 visibleWidth 同口径地剥 CSI 序列）。
 *
 * 连 APC 一起剥：行行模式的流式出口行尾巴上挂着灯光标记（`\x1b_pi:thinklight=N\x07`），
 * 它是**渲染层**的抓手，不是可见文字。标记前垫的那个空格也是（防 marked 把它吸进行尾裸 URL）。
 */
function plain(text: string): string {
	return text
		.replace(/\u001b\[[0-9;]*m/g, "")
		.replace(/\s*\u001b_pi:thinklight=\d+(?::[0-9a-f]+)?\u0007/g, "");
}

/** 解析一行里每个可见字符的斜体状态（SGR 3 开 / 23 关），返回 `needle` 首字符处的状态。 */
function italicStateOf(line: string, needle: string): boolean | undefined {
	let italic = false;
	let text = "";
	const states: boolean[] = [];
	let i = 0;
	while (i < line.length) {
		const m = /^\u001b\[([0-9;]*)m/.exec(line.slice(i));
		if (m) {
			for (const code of m[1].split(";").map(Number)) {
				if (code === 3) italic = true;
				if (code === 23) italic = false;
				if (code === 0) italic = false;
			}
			i += m[0].length;
			continue;
		}
		if (line[i] === "\u001b") {
			const end = line[i + 1] === "_" ? line.indexOf("\u0007", i) + 1 : line.length;
			i = end > i ? end : i + 1;
			continue;
		}
		text += line[i];
		states.push(italic);
		i++;
	}
	const at = text.indexOf(needle);
	return at >= 0 ? states[at] : undefined;
}

/**
 * 取**扩展实际 patch 的那份** pi-tui。
 *
 * ⚠️ **模块实例陷阱**（2026-12-08 踩到）：扩展 `import "@earendil-works/pi-tui"` 拿到的是
 * **pi 加载器 alias 指向的那份**（bundle 形态下是 bundle 自己的命名空间），而从磁盘
 * `import` 的 `pi-tui/dist/index.js` 是**另一个模块实例** —— `Markdown.prototype` 不是同一个
 * 对象。灯光扫过的补丁（`Markdown.prototype.render`）只打在扩展那一份上，拿磁盘那份渲染出来的行
 * **永远不会被剥标记 / 上色**，用例会误报成「补丁没生效」（实测：`DIAG patched?` 为空）。
 *
 * 所以优先用扩展在 `PI_TEST_EXPOSE_TUI=1` 下挂到 globalThis 的那一份；拿不到才退回磁盘
 * （退回的那份**不会**被 patch，只用于纯渲染断言）。
 */
async function loadTui(): Promise<{
	Markdown: new (
		text: string,
		padX: number,
		padY: number,
		theme: Record<string, unknown>,
		style: Record<string, unknown>,
		options: Record<string, unknown>,
	) => { render(width: number): string[] };
	visibleWidth: (text: string) => number;
}> {
	const exposed = (globalThis as Record<symbol, unknown>)[Symbol.for("pi-thinking-light.tui")] as
		| { Markdown: unknown; visibleWidth: unknown }
		| undefined;
	if (exposed && typeof exposed.Markdown === "function" && typeof exposed.visibleWidth === "function") {
		return exposed as never;
	}

	const { createRequire } = await import("node:module");
	const candidates: string[] = [];

	// 1) **与扩展同一条路径**（见文件头）：pi-coding-agent 包根的同级 `pi-tui/dist/index.js`。
	//    只有这一份上的 `Markdown.prototype` 会被扩展的灯光补丁打中。
	const pkgMarker = `${path.sep}node_modules${path.sep}@earendil-works${path.sep}pi-coding-agent${path.sep}`;
	const markerAt = (piEntry as string).indexOf(pkgMarker);
	if (markerAt >= 0) {
		const pkgRoot = (piEntry as string).slice(0, markerAt + pkgMarker.length - 1);
		let realPkgRoot = pkgRoot;
		try {
			realPkgRoot = fs.realpathSync(pkgRoot);
		} catch {
			// 链接断了就用字面路径继续试
		}
		candidates.push(path.join(path.dirname(realPkgRoot), "pi-tui", "dist", "index.js"));
		try {
			// store 里那份（realpath 相同、字符串不同 ⇒ 另一个模块实例，补丁打不到）
			candidates.push(createRequire(path.join(realPkgRoot, "package.json")).resolve("@earendil-works/pi-tui"));
		} catch {
			// bundle 安装：这个包不是它的声明依赖，require.resolve 会失败
		}
	}

	// 2) 兜底：piEntry 字面路径的旁边、以及 pi 自己装外部包的目录（版本可能更旧，排在最后）。
	candidates.push(
		path.join(path.dirname(piEntry as string), "..", "node_modules", "@earendil-works", "pi-tui", "dist", "index.js"),
		path.join(os.homedir(), ".pi/agent/npm/node_modules/@earendil-works/pi-tui/dist/index.js"),
	);

	const seen = new Set<string>();
	for (const candidate of candidates) {
		if (seen.has(candidate) || !fs.existsSync(candidate)) continue;
		seen.add(candidate);
		const mod = (await import(pathToFileURL(candidate).href)) as Record<string, unknown>;
		// 版本对不上时（旧 pi-tui 没有色彩工具）宁可换下一份，除非已经没得选
		if (typeof mod.visibleWidth === "function" && typeof mod.Markdown === "function") return mod as never;
	}
	throw new Error(`找不到可用的 pi-tui：${[...seen].join(", ")}`);
}

const identity = (text: string) => text;
const MD_THEME = {
	heading: identity,
	link: identity,
	linkUrl: identity,
	code: (text: string) => `\u001b[38;2;230;192;123m${text}\u001b[39m`,
	codeBlock: identity,
	codeBlockBorder: identity,
	quote: identity,
	quoteBorder: identity,
	hr: identity,
	listBullet: identity,
	bold: identity,
	italic: identity,
	underline: identity,
	strikethrough: identity,
	highlightCode: (code: string) => code.split("\n"),
};

test("renders through pi-tui's real Markdown to exactly one line, and never wider than the budget", { skip }, async () => {
	const h = await loadSession({});
	const tui = await loadTui();

	const cases: Array<{ text: string; width: number }> = [
		{ text: "alpha beta gamma delta epsilon zeta eta theta", width: 40 },
		{ text: "中文思考内容每个字一个颜色一二三四五六七八九十", width: 30 },
		{ text: "mixed 中英 file 里的 `code span` tail", width: 36 },
		{ text: "x".repeat(300), width: 24 },
		{ text: "head `span` tail\n\n" + "再一段中文内容", width: 28 },
	];

	for (const { text, width } of cases) {
		// 走扩展的 transformer → 交给 pi-tui 的真 Markdown 组件渲染
		const transformed = h.transform(text, {
			messageType: "assistant-thinking",
			isStreaming: true,
			availableWidth: width - 2, // Markdown 组件左右各 1 列 padding
		});
		const component = new tui.Markdown(transformed, 1, 0, MD_THEME, { color: identity, italic: false }, {});
		const lines = component.render(width);
		const nonEmpty = lines.filter((line) => line.trim() !== "");
		assert.equal(nonEmpty.length, 1, `出口必须恰好一行：${JSON.stringify(nonEmpty)}`);
		for (const line of lines) {
			assert.ok(
				tui.visibleWidth(line) <= width,
				`行宽 ${tui.visibleWidth(line)} 超过 ${width}：${JSON.stringify(plain(line))}`,
			);
		}
	}
});

/**
 * 右侧留白（用户 2026-10-27 定）：滚动行不顶格到右边界，屏幕上离右边框约 3 个英文字符。
 *
 * 这条用例走**真渲染**：`availableWidth = width - 2`（Markdown 组件左右各 1 列 padding），
 * 所以留白后的出口行在屏幕上应 ≤ `width - 2 - 3`。只看纯函数会漏掉接线问题（转义 / marked
 * 把行弄宽后又顶回去）—— 而本特性的全部价值就是屏幕上长什么样。
 */
test("the scrolling line stops three columns short of the right edge on screen", { skip }, async () => {
	// 固定成滚动模式（默认已是行行切换）：行行模式铺满整行，这条留白断言只对滚动行成立
	const h = await loadSession({ thinkflow: true });
	const tui = await loadTui();

	for (const width of [80, 60, 40]) {
		const transformed = h.transform("x".repeat(400), {
			messageType: "assistant-thinking",
			isStreaming: true,
			availableWidth: width - 2,
		});
		const component = new tui.Markdown(transformed, 1, 0, MD_THEME, { color: identity, italic: false }, {});
		const lines = component.render(width);
		const nonEmpty = lines.filter((line) => line.trim() !== "");
		assert.equal(nonEmpty.length, 1, `宽度 ${width} 下必须恰好一行：${JSON.stringify(nonEmpty.map(plain))}`);
		const rendered = tui.visibleWidth(nonEmpty[0].replace(/ +$/, ""));
		// 渲染行自带 Markdown 组件的 1 列左 padding；内容预算是 `width - 2 - 3`，
		// 所以可见宽度上限 = 1 + (width - 5) = width - 4（屏幕上离右边框 = 1 列组件 padding + 3 列留白）。
		assert.ok(
			rendered <= width - 4,
			`宽度 ${width} 下行宽 ${rendered} 顶到了右边界（应 ≤ ${width - 4}）：${JSON.stringify(plain(nonEmpty[0]))}`,
		);
	}
});

/**
 * 可见文字里出现了 CSI 参数残尾（如 `38;2;149;174;43m`）—— 那就是我们夹的 ANSI 转义被
 * marked 拆开了，转义的尾巴当成普通字显示出来。这种残尾既会弄脏文字，也会把行宽顶超
 * 预算（pi 于是二次折行）。只删 CSI 后再找 `\[[0-9;]*m?` 这种形状。
 */
function leakedEscapeResidue(rendered: string): string[] {
	const visible = plain(rendered);
	return visible.match(/\[?[0-9]{1,3}(;[0-9]{1,3})+m?/g) ?? [];
}

/**
 * 把一段带 ANSI 的文本里的 **所有** 终端转义剔干净（CSI 任意终止符 + OSC + APC）。
 *
 * 比文件头的 `plain()` 强：那个只剔 `m` 结尾的 SGR，而 pi 渲染链接时会发 OSC-8
 * （`\x1b]8;;url\x1b\\`）—— 不剔掉它，两边的可见文字就对不上。
 *
 * 用来算“基准渲染”：同一份文字但一条转义都没有时，marked 会把它渲染成什么样。
 */
function stripAllAnsi(text: string): string {
	return text
		.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "")
		.replace(/\u001b[\]_][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
		.replace(/\s*\u001b_pi:thinklight=\d+(?::[0-9a-f]+)?\u0007/g, "");
}

/** 渲染结果去转义 + 去 padding，拿到可与基准直接比的可见文字。 */
function visibleOf(lines: readonly string[]): string {
	return lines.map((line) => stripAllAnsi(line).replace(/ +$/, "").trim()).join("");
}

/**
 * 折行的真因（用户 2026-10-12 报的 bug，已用真实会话文本逐字复现）：
 *
 * pi 会把本扩展的出口文本再交给 marked 解析一次，而窗口夹在标签两边的斜体转义
 * `\x1b[23m` / `\x1b[3m` 对 marked 而言只是一串普通字符 —— 它的 email 自动链接规则
 * （`url` tokenizer 的 `[A-Za-z0-9._+-]+(@)[a-zA-Z0-9-_]+(?:\.[a-zA-Z0-9-_]*[a-zA-Z0-9])+`）
 * 会把尾巴上的 `3m` 当成邮箱**用户名的一部分**吞进链接，转义于是被截成
 * `\x1b[` —— 没有终止字符 `m`，pi 的 `visibleWidth` 不认它，残尾就变成
 * 可见文字（屏幕上就是 `3mfoo@bar.com` 这种形状），行宽跟着超出预算，
 * pi 再折一次 —— 折出来的续行没有 `Think: ` 标签。
 *
 * 同类第二条路径（**至今仍然活在绝大多数情况下**）：正文里的 `](` 让 CSI 的 `[`
 * 变成 markdown 链接的左括号，`[3msee foo](bar)` 整个被当成链接，链接文字只剩 `3msee foo`。
 *
 * 两条路径的共同修法：把 `@` 与**窗口内未配对**的 `]` 转义成 `\@` / `\]`（marked 的 escape 规则会把
 * 反斜杠吃掉，渲染后逐字变回原样）。本用例钉住三个不变量：出口仍然恰好一行、无转义残尾、
 * 可见文字与“同一份文本不带任何 ANSI”的基准渲染逐字相同（后一条就是“转义对 markdown 必须透明”；
 * 刻意不拿原文比，因为像 `[0](x)` 这种**本来就是合法链接**的内容，marked 会渲染成 `0` ——
 * 那是内容驱动的行为，与本 bug 无关，带不带转义都一样）。
 */
test("an email-looking token after an ANSI escape does not wrap the line", { skip }, async () => {
	const h = await loadSession({});
	const tui = await loadTui();

	const cases: Array<{ text: string; width: number }> = [
		// 用户报的原句（取自 2026-10-12 真实会话的 thinking）
		{
			text:
				"The packages entry needs full dependency graph of pi-web-access@0.39.0 — same as 0.38.0 (same ranges). So: duplicate the entry.",
			width: 78,
		},
		// 最小复现：一个 email 形状的 token 就够
		{ text: "check pi-web-access@0.39.0 now", width: 40 },
		{ text: "mail foo@bar.com ok", width: 24 },
		// 同类第二路径：`]( ` 把 CSI 的 `[` 当成链接左括号
		{ text: "see foo](bar) and arr[0](x) here", width: 40 },
		{ text: "a [label](http://x.dev) b", width: 34 },
		// 带凭据的裸 URL：里面的 `@` 不转义（转了会渲染出多一个反斜杠的假 URL）
		{ text: "curl https://user:pass@localhost:8002/x now", width: 44 },
	];

	for (const { text, width } of cases) {
		const transformed = h.transform(text, {
			messageType: "assistant-thinking",
			isStreaming: true,
			availableWidth: width - 2,
		});
		const component = new tui.Markdown(transformed, 1, 0, MD_THEME, { color: identity, italic: false }, {});
		const lines = component.render(width);
		const nonEmpty = lines.filter((line) => line.trim() !== "");
		const rendered = nonEmpty.join("");

		assert.deepEqual(
			leakedEscapeResidue(rendered),
			[],
			`ANSI 转义被 marked 拆开了（可见文字里出现 CSI 参数）：${JSON.stringify(stripAllAnsi(rendered))}`,
		);
		assert.equal(nonEmpty.length, 1, `出口必须恰好一行：${JSON.stringify(nonEmpty.map(plain))}`);
		for (const line of lines) {
			assert.ok(
				tui.visibleWidth(line) <= width,
				`行宽 ${tui.visibleWidth(line)} 超过 ${width}：${JSON.stringify(plain(line))}`,
			);
		}

		// 转义对 markdown 必须透明：可见文字等于“同一份文本不带任何 ANSI”的基准渲染。
		//
		// 基准必须**连灯光标记一起剥**（`stripAllAnsi` 不认 APC）：行行模式的流式出口行尾巴上
		// 挂着那个零宽标记，它不是可见文字；而灯光本身是渲染后上色，也不进这个比较。
		const reference = visibleOf(
			new tui.Markdown(
				stripAllAnsi(transformed.replace(/\s*\u001b_pi:thinklight=\d+(?::[0-9a-f]+)?\u0007/g, "")),
				1,
				0,
				MD_THEME,
				{ color: identity, italic: false },
				{},
			)
				.render(width)
				.filter((line) => line.trim() !== ""),
		);
		assert.equal(
			visibleOf(nonEmpty),
			reference,
			`可见文字应与无色基准渲染逐字相同（原文：${JSON.stringify(text)}）`,
		);
		// 转义不得把反斜杠泄露成可见字符（marked 的 escape 规则应该把它吃掉）
		assert.ok(
			!visibleOf(nonEmpty).includes("\\"),
			`不该出现可见的反斜杠：${JSON.stringify(visibleOf(nonEmpty))}`,
		);
	}
});

// =============================================================================
// /thinkflow：两种模式（on = 水流滚动，off = 行行切换）+ 唯一的收尾摘要
// =============================================================================

/** 一段 thinking 走完的完整事件序列，返回值能控制段的时长。 */
async function runThinking(
	h: Harness,
	text: string,
	options: { settle?: boolean; durationMs?: number; contentIndex?: number } = {},
): Promise<void> {
	const contentIndex = options.contentIndex ?? 0;
	const chunks = splitHalf(text);
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex } });
	for (const chunk of chunks) {
		await h.emit("message_update", {
			assistantMessageEvent: { type: "thinking_delta", contentIndex, delta: chunk },
		});
		// 真实时间流逝：段计时用的是 `Date.now()`，这里真等（毫秒级，不值当去 stub 时钟）
		await new Promise((resolve) => setTimeout(resolve, 2));
	}
	await h.emit("message_update", {
		assistantMessageEvent: { type: "thinking_end", contentIndex, content: text },
	});
	if (options.settle !== false) {
		await h.emit("message_end", {
			message: { role: "assistant", content: [{ type: "thinking", thinking: text }], durationMs: options.durationMs ?? 5_000 },
		});
	}
}

/** 把文本切成两三块（模拟流式增量），空串返回空数组。 */
function splitHalf(text: string): string[] {
	if (text === "") return [];
	const mid = Math.max(1, Math.floor(text.length / 2));
	return [text.slice(0, mid), text.slice(mid)].filter((part) => part !== "");
}

/** 流式期间逐 delta 推进，收集每一次 transformer 的出口（模拟每帧渲染）。 */
async function streamChunks(
	h: Harness,
	chunks: readonly string[],
	availableWidth = 60,
): Promise<string[]> {
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	const frames: string[] = [];
	let text = "";
	for (const chunk of chunks) {
		text += chunk;
		await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: chunk } });
		frames.push(h.transform(text, { messageType: "assistant-thinking", isStreaming: true, availableWidth }));
	}
	return frames;
}

test("/think-tail is gone", { skip }, async () => {
	const h = await loadSession({});
	assert.equal(h.commands.includes("think-tail"), false, `/think-tail 应已注销：${h.commands.join(", ")}`);
	assert.equal(h.commands.includes("thinkflow"), true, "应注册 /thinkflow");
});

test("the settled line is always the Thought summary", { skip }, async () => {
	// 删掉 /think-tail 之后没有「残影」形态了：定型 + 查得到秒数 ⇒ 只有摘要
	const h = await loadSession({});
	await runThinking(h, "alpha beta gamma", { durationMs: 23_000 });
	const settled = h.transform("alpha beta gamma", SETTLED);
	const text = plain(settled);
	assert.match(text, /^Thought for \d+s \(\d+ tokens\)$/, `定型后应是单行摘要：${JSON.stringify(text)}`);
	assert.equal(settled.includes("\n"), false, "摘要必须恰好一行");
});

test("the summary measures only the thinking span, not the whole response", { skip }, async () => {
	// 用户选的口径：`Thought for Ns` 只算 Think 段。`durationMs` 是整条响应（这里故意给很大），
	// live 路径必须用实测的段时长而不是它。
	const h = await loadSession({});
	await runThinking(h, "短思考", { durationMs: 600_000 });
	const text = plain(h.transform("短思考", SETTLED));
	assert.ok(!/Thought for (\d+)m/.test(text), `不该用整条响应的 10 分钟：${text}`);
	assert.match(text, /^Thought for \ds \(\d+ tokens\)$/, `应是实测的零秒级时长：${text}`);
});

test("the summary falls back to the plain view when the duration is unknown", { skip }, async () => {
	// 会话恢复前的历史消息 / 时钟异常：宁可保持原样，也不自造一个数字
	const h = await loadSession({});
	assert.equal(plain(h.transform("从没见过的思考内容", SETTLED)), "Think: 从没见过的思考内容");
});

test("the summary survives the message_end re-render and a width change", { skip }, async () => {
	const h = await loadSession({});
	await runThinking(h, "alpha beta", { durationMs: 9_000 });
	assert.match(plain(h.transform("alpha beta", SETTLED)), /^Thought for /);
	assert.match(plain(h.transform("alpha beta", { ...SETTLED, availableWidth: 100 })), /^Thought for /);
});

test("the summary swaps in as soon as thinking ends (answer still streaming)", { skip }, async () => {
	// 用户 2026-10-26 选的口径：thinking 一结束就换，不等整条消息（正文还在流也无所谓）
	const h = await loadSession({});
	await runThinking(h, "alpha beta", { settle: false });
	const midStream = h.transform("alpha beta", STREAMING);
	assert.match(plain(midStream), /^Thought for \ds \(\d+ tokens\)$/, `thinking 结束就该换摘要：${JSON.stringify(plain(midStream))}`);
});

test("the summary reports the estimated token count of that thinking block", { skip }, async () => {
	const h = await loadSession({});
	// 5 个汉字 = 5 token（宽字符每字 1 token，与 working-indicator 同口径）
	await runThinking(h, "中文五个字", { durationMs: 3_000 });
	assert.match(plain(h.transform("中文五个字", SETTLED)), /\(5 tokens\)$/);
	// ASCII 每 4 个 1 token：`abcdefgh` = 2
	await runThinking(h, "abcdefgh", { durationMs: 3_000 });
	assert.match(plain(h.transform("abcdefgh", SETTLED)), /\(2 tokens\)$/);
});

test("the summary honors the whitespace-normalized key (streaming vs rendered text)", { skip }, async () => {
	// 流式事件里攒的原文与渲染器拿到的 markdown 空白形态不同，键必须归一到同一口径
	const h = await loadSession({});
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "第一段\n\n第二段" } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "第一段\n\n第二段" } });
	await h.emit("message_end", {
		message: { role: "assistant", content: [{ type: "thinking", thinking: "第一段\n\n第二段" }], durationMs: 3_000 },
	});
	// 渲染器拿到的形态带前后空白
	assert.match(plain(h.transform("  第一段\n\n\n第二段  ", SETTLED)), /^Thought for /);
});

test("no summary is shown for a message without thinking", { skip }, async () => {
	const h = await loadSession({});
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_end", { message: { role: "assistant", content: [], durationMs: 4_000 } });
	assert.doesNotMatch(plain(h.transform("别的内容", SETTLED)), /^Thought for /);
});

test("the Thought summary carries no ANSI from the extension", { skip }, async () => {
	const h = await loadSession({});
	await runThinking(h, "alpha beta gamma", { durationMs: 4_000 });
	const settled = h.transform("alpha beta gamma", SETTLED);
	assert.ok(!settled.includes("\u001b[3m") && !settled.includes("\u001b[23m"), "摘要行不夹斜体控制码（pi 自己给）");
});

test("the Thought summary truncates instead of wrapping on a narrow terminal", { skip }, async () => {
	const h = await loadSession({});
	await runThinking(h, "alpha", { durationMs: 3_600_000 });
	const out = h.transform("alpha", { ...SETTLED, availableWidth: 18 });
	assert.equal(out.includes("\n"), false, "仍然恰好一行");
	assert.ok(out.endsWith("…"), `窄终端从尾部截断：${JSON.stringify(out)}`);
	assert.ok(out.startsWith("Thought for"), `头部优先保留：${JSON.stringify(out)}`);
});

// -----------------------------------------------------------------------------
// /thinkflow：on（默认水流滚动）/ off（行行切换）
// -----------------------------------------------------------------------------

test("thinkflow off is the summary spinner (factory default)", { skip }, async () => {
	// 不传 thinkflow ⇒ 不写配置文件 ⇒ 出厂默认是 `off` = **摘要 spinner**
	// （用户 2026-12-08 定，重新设计了这一模式：这一行不再承载流式文本）
	const h = await loadSession({});
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "行行中" } });
	const streaming = h.transform("行行中", STREAMING);

	// 与滚动行的区别不再是「补不补 `…`」，而是**超长内容被截成一句**（尾部截断）而不是滚动窗口
	const long = h.transform("a".repeat(100), STREAMING);
	assert.equal(plain(long).includes("\u2026"), true, `超预算的一行应被尾部截断：${JSON.stringify(plain(long))}`);
	assert.ok(plain(long).length <= 60, `摘要行必须收在预算内：${plain(long).length}`);

	// 短内容：首帧占位就是原文首行（要求三：Think 不能空）
	assert.equal(plain(streaming), "Think: 行行中", "首帧退回到原文首行");
	// 行行模式挂灯光标记（摘要切换由灯驱动）
	assert.equal(streaming.includes("\u001b_pi:thinklight="), true, "摘要行必须挂灯光标记");
});

test("thinkflow on is the scrolling line", { skip }, async () => {
	const h = await loadSession({ thinkflow: true });
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "滚动中" } });
	const streaming = h.transform("滚动中", STREAMING);
	assert.equal(plain(streaming), "Think: 滚动中", "流式期间必须还是滚动行");
	assert.equal(streaming.includes("\u001b[2m"), false, "滚动模式不夹 faint");
	assert.equal(streaming.includes("\u001b_pi:thinklight="), false, "滚动模式不参与灯光扫过");
});

test("thinkflow off never wraps and never grows the line as tokens arrive", { skip }, async () => {
	// 用户 2026-12-08 定的两条核心要求：
	//   要求二：这一行永不折行，也不超预算；
	//   要求三：这一行**不再承载流式文本** —— 正文不该跟着 token 一帧帧变长。
	const h = await loadSession({ thinkflow: false });
	const tui = await loadTui();
	// 20 列 ⇒ width 17、正文预算 10。用一段**没有可用摘要句**的文本（每帧都退回首行原文），
	// 于是能看到「首行占位」的形态本身：它只在整段文本的第一行内变长，一旦超出一行就被截住。
	const chars = Array.from({ length: 60 }, (_, i) => String.fromCharCode(97 + (i % 26)));
	const frames = await streamChunks(h, chars, 20);

	// 每一帧都恰好一行、不超宽（走真 pi-tui 渲染）
	for (const frame of frames) {
		const component = new tui.Markdown(frame, 1, 0, MD_THEME, { color: identity, italic: false }, {});
		const lines = component.render(20).filter((line) => line.trim() !== "");
		assert.equal(lines.length, 1, `摘要 spinner 必须恰好一行：${JSON.stringify(lines.map(plain))}`);
		assert.ok(tui.visibleWidth(lines[0]) <= 20, `超预算：${tui.visibleWidth(lines[0])}`);
	}

	// 关键：正文**不再逐帧变长**。第 1 行填满（10 个字符）之后，后面 50 个字符都不能再让它变长 ——
	// 这正是「滚动的观感」被消掉的地方。
	const filled = plain(frames[9] ?? "");
	assert.equal(filled, plain(frames[59] ?? ""), `首行填满后正文不得再变：${JSON.stringify([filled, plain(frames[59] ?? "")])}`);
});

test("thinkflow off never emits a faint beat and keeps the mark on live rows only", { skip }, async () => {
	// 用户 2026-12-08 定：去掉渐隐渐显，改成硬切 + 灯光扫过。灯光只挂**正在流式的那条**
	// Think 行（`context.isStreaming && thinkingStreaming`）——历史 / 恢复 / 定型后的行不挂。
	const h = await loadSession({ thinkflow: false });
	const chars = Array.from({ length: 25 }, (_, i) => String.fromCharCode(97 + i));
	const frames = await streamChunks(h, chars, 20);
	assert.equal(
		frames.some((frame) => frame.includes("\u001b[2m")),
		false,
		`不得有任何 faint 拍：${JSON.stringify(frames.map(plain))}`,
	);
	assert.equal(
		frames.some((frame) => frame.includes("\u001b_pi:thinklight=")),
		true,
		`live 行必须挂灯光标记：${JSON.stringify(frames.at(-1))}`,
	);

	// 定型行（isStreaming: false，秒数未知）：保持 Think 行形态、不自造摘要，但**不挂**灯标
	const settled = h.transform("a".repeat(30), { ...SETTLED, availableWidth: 20 });
	assert.equal(settled.includes("\u001b_pi:thinklight="), false, `定型行不得挂标记：${JSON.stringify(settled)}`);
	assert.equal(settled.includes("Thought for"), false, "秒数未知时不得自造摘要");
});

test("thinkflow off shows the first summary immediately and stays stable within the cooldown", { skip }, async () => {
	// 首帧抽得到摘要就立即显示（不等冷却）；同一段文本重复渲染必须逐字节相同。
	const h = await loadSession({ thinkflow: false });
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	const thinking = [
		"Let me look at the file first.", // 过程话，不可用
		"",
		"The handler returns undefined when the flag is off.", // 可用
	].join("\n");
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: thinking } });

	// 首帧占位：抽得到摘要就显示摘要（首帧不等待）；60 列预算下会被尾部截断补 `…`
	const first = h.transform(thinking, STREAMING);
	assert.ok(
		plain(first).startsWith("Think: The handler returns undefined"),
		`首帧就该是那句摘要（过程话必须被跳过）：${JSON.stringify(plain(first))}`,
	);
	assert.ok(plain(first).length <= 60, `必须收在预算内：${JSON.stringify(plain(first))}`);

	// 同一段文本再渲染一次必须逐字节相同（冷却期内不重算、不抖）
	const again = h.transform(thinking, STREAMING);
	assert.equal(again, first, "同一段文本重复渲染必须完全一致");
});

test("summary switches only after the random cooldown and shows the latest cached sentence", { skip }, async () => {
	// 冷却期内的新候选不切换（缓存着）；冷却过后（最大 1.3s）直接切到最新的一句。
	const h = await loadSession({ thinkflow: false });
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	const a = "The cache is cold now.";
	const b = "The lock is orphaned.";
	const c = "The retry budget is 5.";

	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: a } });
	const first = h.transform(a, STREAMING);
	assert.ok(plain(first).includes(a), `首帧显示第一句：${JSON.stringify(plain(first))}`);

	// 冷却期内来 B（距首次显示 < 1s）：必须继续显示 A
	await h.emit("message_update", {
		assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: `\n\n${b}` },
	});
	const during = h.transform(`${a}\n\n${b}`, STREAMING);
	assert.ok(plain(during).includes(a), `冷却期内应保持 A：${JSON.stringify(plain(during))}`);
	assert.equal(plain(during).includes("orphaned"), false, `冷却期内不得换句：${JSON.stringify(plain(during))}`);

	// 等过最大冷却 1.3s，再来 C：应直接切到最新的 C（不是较早的 B）
	await new Promise((resolve) => setTimeout(resolve, 1_500));
	await h.emit("message_update", {
		assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: `\n\n${c}` },
	});
	const after = h.transform(`${a}\n\n${b}\n\n${c}`, STREAMING);
	assert.ok(plain(after).includes(c), `冷却到点后应切到最新一句 C：${JSON.stringify(plain(after))}`);
	assert.equal(plain(after).includes("orphaned"), false, `不应切到较早的 B：${JSON.stringify(plain(after))}`);
});

test("the light only sweeps the live Think row (settled rows are static)", { skip }, async () => {
	// 用户 2026-12-08 定「只要有 Think 文字就有动画」已在 2026-12-16 改成**只给 live 行**：
	// 定型 / 历史 / 恢复的行没有灯——否则 regular 模式下 resize 让历史重渲染时，它们会
	// 被挂上灯标、每帧变化 ⇒ `firstChanged < viewportTop` ⇒ `fullRender(true)` 清屏重画整份
	// transcript。查不到实测秒数时也不自造摘要，只是静态的 `Think: …` 行。
	//
	// 注意 `thinking_end` 自己就会收表（`finishRun`）⇒ 有秒数 ⇒ 会换摘要。所以这里得用
	// 「压根不发 thinking_end、也不发 message_end」的那种形态（后端不发 thinking_end）。
	const h = await loadSession({ thinkflow: false });
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "abc" } });
	const streaming = h.transform("abc", STREAMING);
	assert.equal(streaming.includes("\u001b_pi:thinklight="), true, "live 行有标记");

	// isStreaming 翻假（组件定型；没发 thinking_end / message_end，也没登记秒数）⇒ 不换摘要、不挂灯
	const stillThinking = h.transform("abc", { ...SETTLED, availableWidth: 60 });
	assert.equal(plain(stillThinking), "Think: abc", `应是 Think 行：${JSON.stringify(stillThinking)}`);
	assert.equal(stillThinking.includes("\u001b_pi:thinklight="), false, `定型行不得有灯：${JSON.stringify(stillThinking)}`);
});

test("the mark never disturbs a bare URL at the end of the row", { skip }, async () => {
	// 标记紧跟在行尾裸 URL 后面时会被 marked 并进 URL token，渲染成 OSC-8 超链接
	// （可见文字不变，但凭空多出一个链接）。所以行尾是裸 URL 时标记前**垫一个空格**（实测）。
	//
	// 用例必须让 URL **真的落在行尾**：行行模式的出口会把超预算的正文从尾部截断，
	// 所以这里用一段刚好放得下的宽终端。
	const h = await loadSession({ thinkflow: false });
	const tui = await loadTui();
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "curl https://user:pass@localhost:8002/x" } });
	const text = "curl https://user:pass@localhost:8002/x";
	const width = 100;
	const transformed = h.transform(text, {
		messageType: "assistant-thinking",
		isStreaming: true,
		availableWidth: width - 2,
	});
	assert.equal(transformed.includes("localhost:8002/x"), true, `用例前提：URL 必须在行尾：${JSON.stringify(transformed)}`);
	assert.equal(transformed.includes(" \u001b_pi:thinklight="), true, `行尾裸 URL 必须垫空格：${JSON.stringify(transformed)}`);
	const component = new tui.Markdown(transformed, 1, 0, MD_THEME, { color: identity, italic: false }, {});
	const lines = component.render(width);
	const reference = new tui.Markdown(
		transformed.replace(/\s*\u001b_pi:thinklight=\d+(?::[0-9a-f]+)?\u0007/, ""),
		1,
		0,
		MD_THEME,
		{ color: identity, italic: false },
		{},
	).render(width);
	assert.equal(
		visibleOf(lines.filter((line) => line.trim() !== "")),
		visibleOf(reference.filter((line) => line.trim() !== "")),
		"标记不得改变可见文字",
	);
	const links = (ls: string[]): number => ls.join("\n").split("\u001b]8;;").length - 1;
	assert.equal(links(lines), links(reference), "标记不得凭空多出超链接");
	// 标记被吸进 URL token 的形状：OSC-8 的 URL 部分里出现标记
	assert.equal(
		/\u001b\]8;;[^\u001b]*\u001b_pi:thinklight=/.test(lines.join("\n")),
		false,
		`标记不得被吸进 URL token：${JSON.stringify(lines.join("\n"))}`,
	);
});

test("a row with no room for the mark's spacer is left unmarked", { skip }, async () => {
	// 只有**行尾是裸 URL / `](`** 时标记前才需要垫空格（否则会被 marked 吸进 URL token）。
	// 那个空格占 1 列，垫不了（行尾没余量）就**不挂**那一帧：退回静态行，换行照旧硬切。
	const h = await loadSession({ thinkflow: false });
	const tui = await loadTui();
	const text = "a [label](http://x.dev) b";
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: text } });
	const width = 34;
	const transformed = h.transform(text, {
		messageType: "assistant-thinking",
		isStreaming: true,
		availableWidth: width - 2,
	});
	assert.equal(
		transformed.includes("\u001b_pi:thinklight=") && !transformed.includes(" \u001b_pi:thinklight="),
		false,
		`行尾是裸 URL 时要么带空格挂、要么不挂，不许裸挂：${JSON.stringify(transformed)}`,
	);
	// 挂了就必须带空格；没挂就一行都不带 —— 两种情况都不许改渲染结构
	const lines = new tui.Markdown(transformed, 1, 0, MD_THEME, { color: identity, italic: false }, {}).render(width);
	const reference = new tui.Markdown(
		transformed.replace(/\s*\u001b_pi:thinklight=\d+(?::[0-9a-f]+)?\u0007/g, ""),
		1,
		0,
		MD_THEME,
		{ color: identity, italic: false },
		{},
	).render(width);
	assert.equal(
		visibleOf(lines.filter((line) => line.trim() !== "")),
		visibleOf(reference.filter((line) => line.trim() !== "")),
		"可见文字不得变",
	);
	assert.equal(
		/\u001b\]8;;[^\u001b]*\u001b_pi:thinklight=/.test(lines.join("\n")),
		false,
		`标记不得被吸进 URL token：${JSON.stringify(lines.join("\n"))}`,
	);
});

test("the light sweep keeps the rendered text and width byte-for-byte intact", { skip }, async () => {
	// 渲染后上色只许改颜色，不许改可见文字 / 行宽 / 行数 —— 这是本扩展「恰好一行」的核心约束。
	const h = await loadSession({ thinkflow: false });
	const tui = await loadTui();
	const text = "alpha beta 看 [文档](https://example.com) `code` foo@bar.com ](x) $a+b$ <http://x.dev> 中文";
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: text } });
	for (const width of [40, 60, 100]) {
		const transformed = h.transform(text, {
			messageType: "assistant-thinking",
			isStreaming: true,
			availableWidth: width - 2,
		});
		const component = new tui.Markdown(transformed, 1, 0, MD_THEME, { color: identity, italic: false }, {});
		const lines = component.render(width);
		const nonEmpty = lines.filter((line) => line.trim() !== "");
		assert.equal(nonEmpty.length, 1, `宽度 ${width}：必须恰好一行：${JSON.stringify(nonEmpty.map(plain))}`);
		assert.equal(
			lines.some((line) => line.includes("\u001b_pi:thinklight=")),
			false,
			`标记必须在渲染层被剥掉，不能漏到屏幕上：${JSON.stringify(nonEmpty.map(plain))}`,
		);
		for (const line of lines) assert.ok(tui.visibleWidth(line) <= width, `超宽：${tui.visibleWidth(line)}`);

		// 上色不得改变可见文字：与「同一份文本不带标记、不上色」的基准渲染逐字相同
		const reference = new tui.Markdown(
			transformed.replace(/\s*\u001b_pi:thinklight=\d+(?::[0-9a-f]+)?\u0007/g, ""),
			1,
			0,
			MD_THEME,
			{ color: identity, italic: false },
			{},
		).render(width);
		assert.equal(
			visibleOf(nonEmpty),
			visibleOf(reference.filter((line) => line.trim() !== "")),
			`宽度 ${width}：灯光不得改变可见文字`,
		);
	}
});

test("the patched Markdown render lights streaming rows and leaves everything else alone", { skip }, async () => {
	// 补丁装在**渲染层**（`Markdown.prototype.render`）：只有带标记的那一行被剥标记 + 上色，
	// 其它任何 Markdown 组件的输出逐字节不变（助手正文、用户消息、工具块都靠这条）。
	const h = await loadSession({ thinkflow: false });
	const tui = await loadTui();
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "alpha beta gamma" } });

	const plainText = "普通的助手正文，不带标记";
	const plainBefore = new tui.Markdown(plainText, 1, 0, MD_THEME, { color: identity, italic: false }, {}).render(60);

	const transformed = h.transform("alpha beta gamma", {
		messageType: "assistant-thinking",
		isStreaming: true,
		availableWidth: 58,
	});
	// 这个用例要真的走一遍上色：内容不以裸 URL 结尾 ⇒ 标记直接挂在行尾（不需要垫空格）
	assert.equal(transformed.includes("\u001b_pi:thinklight="), true, `用例前提：应挂上标记：${JSON.stringify(transformed)}`);
	const component = new tui.Markdown(transformed, 1, 0, MD_THEME, { color: identity, italic: false }, {});
	const lines = component.render(60);
	const nonEmpty = lines.filter((line) => line.trim() !== "");
	assert.equal(nonEmpty.length, 1, `必须恰好一行：${JSON.stringify(nonEmpty.map(plain))}`);
	assert.equal(
		lines.some((line) => line.includes("\u001b_pi:thinklight=")),
		false,
		"标记必须被剥掉",
	);
	// 可见文字与「同一份文本不带标记」的基准渲染逐字相同
	const reference = new tui.Markdown(
		transformed.replace(/\s*\u001b_pi:thinklight=\d+(?::[0-9a-f]+)?\u0007/, ""),
		1,
		0,
		MD_THEME,
		{ color: identity, italic: false },
		{},
	).render(60);
	assert.equal(
		visibleOf(nonEmpty),
		visibleOf(reference.filter((line) => line.trim() !== "")),
		`灯光不得改变可见文字：${JSON.stringify(visibleOf(nonEmpty))}`,
	);

	// 不带标记的组件逐字节不变
	const plainAfter = new tui.Markdown(plainText, 1, 0, MD_THEME, { color: identity, italic: false }, {}).render(60);
	assert.deepEqual(plainAfter, plainBefore, "不带标记的 Markdown 输出必须逐字节不变");
});

test("the rendered summary row keeps the Markdown left padding after a light-pass replacement", { skip }, async () => {
	// 灯光补丁替整行正文时会重拼出口行（没有 pi-tui 的 paddingX 内边距）；
	// 替换层必须把行首位置与总宽补回去，否则 Think 行会顶格左移。
	const h = await loadSession({ thinkflow: false });
	const tui = await loadTui();
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	const thinking = "The handler returns undefined when the flag is off.";
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: thinking } });
	const transformed = h.transform(thinking, { messageType: "assistant-thinking", isStreaming: true, availableWidth: 58 });
	assert.equal(transformed.includes("\u001b_pi:thinklight="), true, "用例前提：应挂上灯光标记");
	const component = new tui.Markdown(transformed, 1, 0, MD_THEME, { color: identity, italic: false }, {});
	const lines = component.render(60).filter((line) => line.trim() !== "");
	assert.equal(lines.length, 1, `必须恰好一行：${JSON.stringify(lines.map(plain))}`);
	const visible = plain(lines[0] ?? "");
	assert.equal(visible.startsWith(" Think:"), true, `行首必须保留 Markdown 的一格内边距：${JSON.stringify(visible)}`);
	// 字体样式与原版一致：Think: 标签与正文都是斜体（pi 给 thinking 块的默认样式）
	assert.equal(italicStateOf(lines[0] ?? "", "Think"), true, `Think: 标签应保持斜体：${JSON.stringify(lines[0])}`);
	assert.equal(italicStateOf(lines[0] ?? "", "The handler"), true, "摘要正文应是斜体");
});

test("a resize while thinking is streaming leaves history rows static and unmarked", { skip }, async () => {
	// 2026-12-16 实测（tmux + PI_TUI_DEBUG_REDRAW=1）：regular 模式 + thinking 流式期间 resize
	// → 宽度变 ⇒ pi 所有 Markdown 缓存失效、整份历史重渲染。曾经的 `thinkingStreaming` 全局
	// 判据把所有历史 thinking 行都当 live：共用 `liveSummaryKey`、挂上灯标，灯光每 16ms
	// 改它们 ⇒ `firstChanged < viewportTop` ⇒ `fullRender(true)` 清屏重画整份 transcript。
	// 修法：live 只认 `context.isStreaming`（且 thinking 仍在流）——历史行永远走
	// `thoughtRunKey`、不挂灯标，重复渲染逐字节一致。
	const h = await loadSession({ thinkflow: false });
	// 一条已定型、有实测秒数的历史 thinking（`Thought for …` 摘要）
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "old thought" } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "old thought" } });
	await h.emit("message_end", {
		message: { role: "assistant", content: [{ type: "thinking", thinking: "old thought" }], durationMs: 7_000 },
	});
	const historySummary = h.transform("old thought", { ...SETTLED, availableWidth: 60 });
	assert.match(plain(historySummary), /^Thought for /);

	// 另一条定型但查不到秒数的历史 thinking（静态 `Think: …` 行）
	const historyPlain = h.transform("an uncached historical thought", { ...SETTLED, availableWidth: 60 });
	assert.equal(plain(historyPlain), "Think: an uncached historical thought");

	// 开始新的流式 thinking
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "live thought" } });

	// resize 让历史重渲染：两条历史行必须原样（逐字节相同、无灯标），不得借用 live 的键
	const historySummaryAfter = h.transform("old thought", { ...SETTLED, availableWidth: 60 });
	const historyPlainAfter = h.transform("an uncached historical thought", { ...SETTLED, availableWidth: 60 });
	assert.equal(historySummaryAfter, historySummary, "历史摘要行在流式期间重渲染必须逐字节相同");
	assert.equal(historyPlainAfter, historyPlain, "历史静态 Think 行在流式期间重渲染必须逐字节相同");
	assert.equal(historySummaryAfter.includes("\u001b_pi:thinklight="), false, "历史摘要行不得挂灯标");
	assert.equal(historyPlainAfter.includes("\u001b_pi:thinklight="), false, "历史静态 Think 行不得挂灯标");

	// live 行照旧：挂灯标，且与历史行的键（thoughtRunKey）不同
	const live = h.transform("live thought", STREAMING);
	assert.equal(live.includes("\u001b_pi:thinklight="), true, "live 行必须挂灯标");
	assert.notEqual(live, historyPlainAfter.replace("an uncached historical thought", "live thought"));
});

test("the light sweeps only the live thinking row (history stays static, no mark)", { skip }, async () => {
	// 用户 2026-12-08 定「只要有 Think 文字就要有动画」在 2026-12-16 收窄成只给 live 行：
	// 历史 / 恢复会话的行永远不挂灯光标记（没有灯标 ⇒ `Markdown.prototype.render` 补丁逐字节
	// 原样返回 ⇒ regular 模式 resize 让历史重渲染时不会每帧变 ⇒ 不触 fullRender 清屏）。
	// 摘要行（`Thought for Ns`）不是 Think 文字，同样不参与。
	const h = await loadSession({ thinkflow: false });
	const history = [
		{ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "历史里的思考" }] } },
	];
	const settled = h.transform("历史里的思考", { ...SETTLED, availableWidth: 60 });
	assert.equal(settled.includes("\u001b_pi:thinklight="), false, `历史 Think 行不该有灯标：${JSON.stringify(settled)}`);
	assert.equal(plain(settled), "Think: 历史里的思考");
	// 摘要行不挂
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "abc" } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "abc" } });
	await h.emit("message_end", {
		message: { role: "assistant", content: [{ type: "thinking", thinking: "abc" }], durationMs: 5_000 },
	});
	const summary = h.transform("abc", SETTLED);
	assert.equal(summary.startsWith("Thought for"), true, `应换成摘要：${JSON.stringify(summary)}`);
	assert.equal(summary.includes("\u001b_pi:thinklight="), false, `摘要行不该有灯：${JSON.stringify(summary)}`);
});

test("the light sweep stops while the user is answering a question", { skip }, async () => {
	// 弹窗期间 pi 的主屏渲染每次重绘都把视口钉回底部，任何周期性重绘都会把用户手动上翻的
	// 滚动位置拉回去（`working-indicator` 踩过同一个坑）。所以 `ui_prompt_start` 必须停表。
	const h = await loadSession({ thinkflow: false });
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "abc" } });
	await new Promise((resolve) => setTimeout(resolve, 120));
	assert.equal(h.lightFrames() > 0, true, "流式期间必须有推帧");

	await h.emit("ui_prompt_start", {});
	const frozen = h.lightFrames();
	await new Promise((resolve) => setTimeout(resolve, 120));
	assert.equal(h.lightFrames(), frozen, "弹窗期间不该推帧");

	// 两秒周期里只有扫过的那一段有帧，所以恢复后的观察窗口必须跨过一个周期边界。
	await h.emit("ui_prompt_end", {});
	await new Promise((resolve) => setTimeout(resolve, 2_200));
	assert.equal(h.lightFrames() > frozen, true, "弹窗结束后应该恢复推帧");
});

test("the light sweep stops once the summary replaces the Think row", { skip }, async () => {
	// 摘要行不是 Think 文字 ⇒ 换成摘要那一刻灯停（否则空闲会话一直空转重绘）。
	const h = await loadSession({ thinkflow: false });
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "abc" } });
	await new Promise((resolve) => setTimeout(resolve, 120));
	assert.equal(h.lightFrames() > 0, true, "流式期间必须有推帧");

	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "abc" } });
	await h.emit("message_end", {
		message: { role: "assistant", content: [{ type: "thinking", thinking: "abc" }], durationMs: 5_000 },
	});
	// transformer 必须被调一次（换成摘要）才会停灯
	const summary = h.transform("abc", SETTLED);
	assert.equal(summary.startsWith("Thought for"), true, `应换成摘要：${JSON.stringify(summary)}`);
	const afterSummary = h.lightFrames();
	await new Promise((resolve) => setTimeout(resolve, 150));
	assert.equal(h.lightFrames(), afterSummary, "换成摘要后不该再推帧");
});

test("the light sweep never runs in scrolling mode", { skip }, async () => {
	const h = await loadSession({ thinkflow: true });
	await h.emit("message_start", { message: { role: "assistant", content: [] } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	await h.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "abc" } });
	await new Promise((resolve) => setTimeout(resolve, 120));
	assert.equal(h.lightFrames(), 0, "滚动模式没有行切换，不该有灯光推帧");
});

test("/thinkflow on persists to thinkflow.json and takes effect without reload", { skip }, async () => {
	const h = await loadSession({});
	// 没写过盘就没有配置文件（出厂默认不落盘）
	assert.equal(fs.existsSync(h.thinkflowFile), false, "默认不写盘");

	await h.command("on");
	assert.deepEqual(JSON.parse(fs.readFileSync(h.thinkflowFile, "utf8")), { scroll: true }, "开要落盘");
	const on = await streamChunks(h, ["a".repeat(30)], 20);
	// 滚动模式超宽时从头部截断补 `…`（既有行为）
	assert.ok(plain(on.at(-1) ?? "").startsWith("Think: …"), `on 后立刻回到滚动行：${JSON.stringify(plain(on.at(-1) ?? ""))}`);

	await h.command("off");
	assert.deepEqual(JSON.parse(fs.readFileSync(h.thinkflowFile, "utf8")), { scroll: false }, "关也要落盘");
	const off = await streamChunks(h, ["a".repeat(30)], 20);
	// off = 摘要 spinner：再也看不到滚动窗口的 `…`，正文收在预算内
	assert.equal(plain(off.at(-1) ?? "").includes("\u2026"), true, `off 后是摘要行（尾部截断）：${JSON.stringify(plain(off.at(-1) ?? ""))}`);

	// 无参数 / status 只报状态，不改状态
	await h.command("");
	assert.deepEqual(JSON.parse(fs.readFileSync(h.thinkflowFile, "utf8")), { scroll: false });
	assert.equal(h.notifies.at(-1)?.text?.includes("off"), true, "应提示当前为 off");
});

test("/thinkflow rejects an unknown argument and keeps the state", { skip }, async () => {
	const h = await loadSession({ thinkflow: false });
	await h.command("maybe");
	assert.deepEqual(JSON.parse(fs.readFileSync(h.thinkflowFile, "utf8")), { scroll: false }, "状态不该被改");
	assert.equal(h.notifies.at(-1)?.level, "warning");
});

test("PI_THINKFLOW=on only changes the initial value; the command still works", { skip }, async () => {
	// 总闸只影响初始值，不写盘；命令照旧能改回来
	const h = await loadSession({ thinkflowEnv: "on" });
	const on = await streamChunks(h, ["a".repeat(30)], 20);
	assert.ok(plain(on.at(-1) ?? "").startsWith("Think: …"), `总闸应让初始为滚动：${JSON.stringify(plain(on.at(-1) ?? ""))}`);
	await h.command("off");
	const off = await streamChunks(h, ["a".repeat(30)], 20);
	assert.equal(plain(off.at(-1) ?? "").includes("\u2026"), true, `命令仍能切到摘要模式：${JSON.stringify(plain(off.at(-1) ?? ""))}`);
});

test("restored sessions render the last row and the summary, without animation", { skip }, async () => {
	// 历史消息没有流式事件：必须直接落在最后一行，绝不重放淡入淡出
	const history = [
		{
			type: "message",
			message: {
				role: "assistant",
				content: [{ type: "thinking", thinking: "历史里的思考" }],
				durationMs: 42_000,
			},
		},
	];
	const h = await loadSession({ thinkflow: false, history });
	const settled = h.transform("历史里的思考", SETTLED);
	assert.equal(plain(settled), "Thought for 42s (6 tokens)", `应从历史预填秒数：${JSON.stringify(plain(settled))}`);
});

test("restored sessions without durationMs render the last row, not the rolling line", { skip }, async () => {
	// spec §边界情形 5：历史消息也走切行模式（没有动画，直接落最后一行）。
	// 用一段**会跨行**的文本才看得出区别：滚动行会从头部截断补 \u2026，切行行不会。
	const long = "a".repeat(40);
	const history = [
		{ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: long }] } },
	];
	const h = await loadSession({ thinkflow: false, history });
	const settled = h.transform(long, { ...SETTLED, availableWidth: 20 });
	const text = plain(settled);
	assert.equal(text.includes("\u2026"), true, `历史消息也是摘要行（预算内截断）：${JSON.stringify(text)}`);
	assert.equal(settled.includes("\u001b[2m"), false, "历史消息不该有淡入淡出");
	// 历史消息没有流式事件：必须直接落在最后一行，绝不重放淡入淡出；也不挂灯光标记
	// （只有正在流式的那一条 Think 行才有灯——见 2026-12-16 的 fullRender 修复）。
	assert.equal(settled.includes("\u001b_pi:thinklight="), false, "历史 Think 行不该有灯");
	assert.ok(text.length <= 20, `必须收在预算内：${JSON.stringify(text)}`);
});

test("thinkflow off never wraps through pi-tui's Markdown at narrow widths", { skip }, async () => {
	const h = await loadSession({ thinkflow: false });
	const tui = await loadTui();
	const text = "a".repeat(9) + " foo@bar.com ](x) `tick 中文思考内容";
	for (const width of [40, 24, 12]) {
		// 逐字符推进到文本结束，每一帧都要恰好一行、不超宽
		for (let end = 1; end <= text.length; end++) {
			const transformed = h.transform(text.slice(0, end), {
				messageType: "assistant-thinking",
				isStreaming: true,
				availableWidth: width - 2,
			});
			const component = new tui.Markdown(transformed, 1, 0, MD_THEME, { color: identity, italic: false }, {});
			const lines = component.render(width).filter((line) => line.trim() !== "");
			assert.equal(lines.length, 1, `宽度 ${width} / 前 ${end} 字：出口必须恰好一行：${JSON.stringify(lines.map(plain))}`);
			for (const line of lines) {
				assert.ok(tui.visibleWidth(line) <= width, `宽度 ${width} / 前 ${end} 字：超宽 ${tui.visibleWidth(line)}`);
			}
		}
	}
});
