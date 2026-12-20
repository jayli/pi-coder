/**
 * Tests for index.ts — 端到端：pi 自己的扩展加载器真的加载本扩展，补丁真的落在 **pi 渲染用的
 * 那个** `AssistantMessageComponent` 上，再用 pi 自己的组件渲染一条 assistant 消息做 A/B 对照
 * （同一份文本、同一个宽度：补丁前 vs 补丁后）。
 *
 * Run with:  node --test clients/pi/extensions/assistant-message-bar/index.test.ts
 *
 * 为什么非得绕这一圈（不直接 new 一个组件来渲染）：这个特性的**唯一**风险就是「补丁打在另一个类
 * 上」—— `pi` 命令跑的是 `dist/bundle/cli.js`，pi 的类内联在 chunk 里，而扩展 import 到的是扩展
 * 加载器 virtualModules 给的那一份。只有真过一遍 pi 的加载器 + pi 自己的渲染组件，才能证明这两者
 * **是同一个类**（链路见 `bar.ts` 文件头）。`bar.test.ts` 覆盖纯逻辑与边界条件。
 *
 * 断言口径（A/B 逐行对照，比"看起来对不对"硬）：
 *   - 每一行的可见宽度与补丁前**完全一致**（pi-tui 对超宽行直接抛错，多一格都不行）；
 *   - 正文首行从「空格 + 正文」变成「`•` + 空格 + 正文」，续行用两格空格对齐；
 *     多出来的格从**行尾补白**里吃（宽度不变），每个正文块只有一个 `•`；
 *   - thinking 行、空行逐字节不变（仍是 pi 的 1 格内边距）；
 *   - `•` 颜色 = 皮肤 `accent`（这里注入的是一份自造皮肤，色值可控）；
 *   - 会话替换窗口内（旧 ctx 已作废、新 ctx 未到）渲染不抛异常、只是标记不上色（2026-09-20 回归）。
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
const ESC = "\u001b";

const BULLET = "\u2022";
/** 自造皮肤的 `accent`（`#95c4ce`）—— 默认取色槽（用户 2026-12-17 定）。 */
const ACCENT = "#95c4ce";
const ACCENT_FG = "\u001b[38;2;149;196;206m";
/** 自造皮肤的 `muted`（`#818596`）—— 兜底槽。 */
const MUTED = "#818596";
const MUTED_FG = "\u001b[38;2;129;133;150m";
/** 标记字形（带粗体与前景复位），与 `bar.ts` 的 `buildBullet` 同形。 */
const BAR = `${ACCENT_FG}\u001b[1m${BULLET}\u001b[22m\u001b[39m`;
/** 自造皮肤的 `toolDiffAdded`（`#89b8c2`）：用于验证显式换色。 */
const DIFF_ADDED = "#89b8c2";
const DIFF_ADDED_FG = "\u001b[38;2;137;184;194m";
/** `#2d2c5d` = 自造皮肤的 select 色：背景槽，用来验证显式指定背景槽时的 38/48 转换。 */
const SELECTED_BG = "#2d2c5d";
const SELECTED_BG_FG = "\u001b[38;2;45;44;93m";
/** `#6d6d6d` = nightfox 的 comment：`dim` / `thinkingText` 用的那个灰。 */
const DIM = "#6d6d6d";

/**
 * pi 的库入口（非 CLI）：bundle 是 `pi` 实际跑的形态，dist 是 node 构建形态。
 *
 * 先从 `pi` 可执行文件反查**真正的安装位置**（npm 的 shim 是符号链接；pnpm 的 shim 脚本里留有
 * `# cmd-shim-target=<绝对路径>`，两种都试），再退回 `~/.pi/agent/npm` 那份副本 —— 后者是**扩展包
 * 的安装根**，`pi update --extensions` 会用 `--config.auto-install-peers=false` 把自动装进去的
 * `@earendil-works/pi-*` 同伴包剪掉，于是那份副本只剩空壳（文件都在、import 报
 * `ERR_MODULE_NOT_FOUND`；2026-09 实测踩到）。
 *
 * 判定方式是**能不能真 import**，不是路径存不存在 —— 只有真 import 一次才分得清空壳。
 * 全都不行就返回 undefined，调用方整体 skip（不假装通过）。
 */
async function findPiLibraryEntry(): Promise<string | undefined> {
	const candidates: string[] = [];
	if (process.env.PI_TEST_PI_ENTRY) candidates.push(process.env.PI_TEST_PI_ENTRY);

	for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
		if (!dir) continue;
		const shimPath = path.join(dir, "pi");
		try {
			// npm 的 shim 是符号链接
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
		// pnpm 的 shim 是**shell 脚本**（不是符号链接、也没有 `cmd-shim-target`），真安装在它的
		// `exec … "$basedir/<相对路径>/dist/bundle/cli.js"` 那一行里 —— 本机就属于这种。
		// 路径里带 `$basedir`，先用 shim 自己的目录把它代掉再解析（不然那个候选永远不存在）。
		try {
			const script = fs.readFileSync(shimPath, "utf8");
			const target = /["']([^"']*\/pi-coding-agent\/dist\/(?:bundle\/)?(?:cli|index)\.js)["']/.exec(script)?.[1];
			if (target) {
				const absolute = path.resolve(path.dirname(shimPath), target.replace(/^\$\{?basedir\}?/, "."));
				// 只推它旁边的 `index.js`（库入口），**不推** `cli.js` 本身：import 那个会启动整个 CLI。
				candidates.push(path.join(path.dirname(absolute), "index.js"));
			}
		} catch {
			// 不是文本 shim：跳过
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

type Handler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface LoadedExtension {
	handlers: Map<string, Handler[]>;
	commands: Map<string, unknown>;
	errors: Array<{ path: string; error: string }>;
}

interface PiApi {
	discoverAndLoadExtensions: (
		configuredPaths: string[],
		cwd: string,
		agentDir?: string,
		eventBus?: unknown,
	) => Promise<{ extensions: LoadedExtension[]; errors: Array<{ path: string; error: string }> }>;
	getMarkdownTheme: () => Record<string, unknown>;
	initTheme: (name?: string) => void;
	Theme: new (fgColors: Record<string, string>, bgColors: Record<string, string>, mode: string) => unknown;
	AssistantMessageComponent: new (
		message: unknown,
		hideThinkingBlock: boolean,
		markdownTheme: unknown,
		hiddenThinkingLabel: string,
		outputPad: number,
		transformers: unknown[],
	) => { render(width: number): string[] };
}

let pi: PiApi | undefined;
if (piEntry) pi = (await import(pathToFileURL(piEntry).href)) as unknown as PiApi;

/** 注入给扩展的 `ctx.ui.theme`：一份自造皮肤，色值可控。
 *  `muted` / `thinkingXhigh` / `text` 是 Theme 构造器做兜底时读的（scrollbarTrack ← muted 等），
 *  少了它们构造器会在 `fgAnsi(undefined)` 上抛。 */
function createTheme(): unknown {
	return createThemeWith({});
}

/** 同上，但可以覆盖个别色值（验证 `/theme` 换肤后标记真的换色）。 */
function createThemeWith(overrides: { accent?: string; muted?: string }): unknown {
	assert.ok(pi);
	return new pi.Theme(
		{
			accent: overrides.accent ?? ACCENT,
			dim: DIM,
			text: "#c6c8d1",
			muted: overrides.muted ?? MUTED,
			thinkingText: DIM,
			thinkingXhigh: "#626262",
			toolDiffAdded: DIFF_ADDED,
		},
		{ selectedBg: SELECTED_BG, userMessageBg: "#1b1c1d" },
		"truecolor",
	);
}

function createTestBus(): {
	emit(channel: string, data: unknown): void;
	on(channel: string, handler: (data: unknown) => void): () => void;
} {
	const handlers = new Map<string, Set<(data: unknown) => void>>();
	return {
		on(channel, handler) {
			const set = handlers.get(channel) ?? new Set<(data: unknown) => void>();
			handlers.set(channel, set);
			set.add(handler);
			return () => {
				set.delete(handler);
			};
		},
		emit(channel, data) {
			for (const handler of [...(handlers.get(channel) ?? [])]) handler(data);
		},
	};
}

function makeWorkspace(): { agentDir: string; projectDir: string; cleanup: () => void } {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-assistant-message-bar-"));
	const agentDir = path.join(root, "agent");
	const projectDir = path.join(root, "project");
	fs.mkdirSync(agentDir);
	fs.mkdirSync(projectDir);
	return {
		agentDir,
		projectDir,
		cleanup: () => {
			fs.rmSync(root, { recursive: true, force: true });
		},
	};
}

/** 用 pi 自己的加载器加载本扩展（`./bar.ts` 的 import 也一起验证）。 */
async function loadExtension(workspace: { agentDir: string; projectDir: string }): Promise<LoadedExtension> {
	assert.ok(pi);
	const loaded = await pi.discoverAndLoadExtensions(
		[EXTENSION_PATH],
		workspace.projectDir,
		workspace.agentDir,
		createTestBus(),
	);
	assert.deepEqual(loaded.errors, [], "pi 的扩展加载器不应该报错");
	assert.equal(loaded.extensions.length, 1);
	const extension = loaded.extensions[0];
	assert.ok(extension);
	return extension;
}

/** 触达 pi 真实事件链路的那一步：`session_start` 带 ctx，扩展在这里拿到皮肤。 */
async function fireSessionStart(extension: LoadedExtension, theme: unknown): Promise<void> {
	await fireSessionStartWithCtx(extension, { ui: { theme } });
}

async function fireSessionStartWithCtx(extension: LoadedExtension, ctx: unknown): Promise<void> {
	const handlers = extension.handlers.get("session_start") ?? [];
	assert.ok(handlers.length > 0, "本扩展必须注册 session_start（否则拿不到皮肤）");
	for (const handler of handlers) await handler({ type: "session_start" }, ctx);
}

/** pi 的会话替换 / reload 先 emit 这个事件，再把旧 ctx 作废（`extensionRunner.invalidate()`）。 */
async function fireSessionShutdown(extension: LoadedExtension): Promise<void> {
	const handlers = extension.handlers.get("session_shutdown") ?? [];
	assert.ok(handlers.length > 0, "本扩展必须注册 session_shutdown（旧 ctx 作废前摘掉取色源）");
	for (const handler of handlers) await handler({ type: "session_shutdown", reason: "new" }, undefined);
}

/** pi 作废旧 ctx 时抛的那一句（`ExtensionRunner.assertActive()`）。 */
const STALE_CTX = "This extension ctx is stale after session replacement or reload.";

/** 一个与作废后的旧 ctx 行为一致的 ctx：读任何属性都抛。 */
function staleCtx(): unknown {
	return new Proxy(
		{},
		{
			get() {
				throw new Error(STALE_CTX);
			},
		},
	);
}

/** 走 pi 自己的组件渲染一条 assistant 消息（`outputPad = 1`，与真实渲染一致）。 */
function renderAssistant(
	content: Array<Record<string, unknown>>,
	width: number,
	options: { outputPad?: number; hideThinkingBlock?: boolean } = {},
): string[] {
	assert.ok(pi);
	pi.initTheme("dark");
	const markdownTheme = { ...pi.getMarkdownTheme(), codeBlockIndent: "  " };
	const message = { role: "assistant", content, stopReason: "stop" };
	const component = new pi.AssistantMessageComponent(
		message,
		options.hideThinkingBlock ?? true,
		markdownTheme,
		"Thinking...",
		options.outputPad ?? 1,
		[],
	);
	return component.render(width);
}

/** 去掉 CSI 颜色与 OSC 133 标记（assistant 消息首尾各挂一个）。 */
const plainText = (line: string): string =>
	line.replace(/\u001b\][^\u0007]*\u0007/g, "").replace(/\u001b\[[0-9;:?]*[a-zA-Z]/g, "");

/**
 * 可见列数：剥掉零宽序列后按列数算（fixture 里只有 ASCII、汉字与 `•`；汉字 2 列，其余 1 列）。
 * 独立实现一份是为了验证 pi 自己算出的宽度与我们一致 —— 它是会不会撞上 pi-tui 超宽抛错的判据。
 */
const visibleWidth = (line: string): number => {
	let width = 0;
	for (const ch of plainText(line)) {
		const code = ch.codePointAt(0) ?? 0;
		const wide =
			(code >= 0x1100 && code <= 0x115f) ||
			(code >= 0x2e80 && code <= 0xa4cf) ||
			(code >= 0xac00 && code <= 0xd7a3) ||
			(code >= 0xf900 && code <= 0xfaff) ||
			(code >= 0xfe30 && code <= 0xfe6f) ||
			(code >= 0xff00 && code <= 0xff60) ||
			(code >= 0xffe0 && code <= 0xffe6);
		width += wide ? 2 : 1;
	}
	return width;
};

const hasBody = (line: string | undefined): boolean => plainText(line ?? "").trim().length > 0;

const TEXT = [
	{ type: "text", text: "第一行正文\n\n第二段正文正文正文正文正文正文正文正文" },
];
const MESSAGE_WIDTH = 46;

/** 原型补丁是**进程级**的，一旦装上就活到进程结束 —— 这条必须排在任何一次真实安装之前，
 *  否则看到的是前面用例留下的补丁。真实世界里 off 是启动开关（模块根本不加载），没有这个问题。 */
test("PI_ASSISTANT_MESSAGE_BAR=off 时连补丁都不装", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	process.env.PI_ASSISTANT_MESSAGE_BAR = "off";
	try {
		const extension = await loadExtension(workspace);
		assert.equal(extension.handlers.size, 0, "off 时连 session_start 都不注册");
		const lines = renderAssistant(TEXT, MESSAGE_WIDTH);
		assert.equal(lines.some((line) => line.includes(BULLET)), false, "不画标记");
	} finally {
		delete process.env.PI_ASSISTANT_MESSAGE_BAR;
		workspace.cleanup();
	}
});

test("扩展能被 pi 的加载器加载，只注册 session_start / session_shutdown", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		assert.equal(extension.handlers.get("session_start")?.length, 1, "注册了一个 session_start");
		assert.equal(extension.handlers.get("session_shutdown")?.length, 1, "注册了一个 session_shutdown");
		assert.equal(extension.handlers.size, 2, "只注册这两个事件");
		assert.equal(extension.commands.size, 0, "本扩展不提供命令");
	} finally {
		workspace.cleanup();
	}
});

test("拿到皮肤后：正文首行是加粗的 accent `• `，续行两格对齐，行宽与正文不变", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		// 补丁在模块求值时已装（此时取色源为空 ⇒ 会画一个不上色的 `•`）。A/B 的「之前」因此
		// 要用 `PI_ASSISTANT_MESSAGE_BAR=off` 那次的形状做基准 —— 这里直接用同一份文本、同宽度，
		// 只比较宽度与「正文起点从第 1 列变到第 2 列」两件事。
		await fireSessionStart(extension, createTheme());
		const lines = renderAssistant(TEXT, MESSAGE_WIDTH);

		const bodyIndexes = lines.flatMap((line, index) => (hasBody(line) ? [index] : []));
		assert.equal(bodyIndexes.length >= 2, true, "测试消息应包含正文首行与续行");
		const firstBody = bodyIndexes[0]!;
		assert.equal(
			lines.filter((line) => line.includes(BAR)).length,
			1,
			"整条消息只有一个加粗的 accent 标记",
		);
		assert.equal(plainText(lines[firstBody] ?? "").startsWith(`${BULLET} 第一行正文`), true, "首行是标记 + 一格");
		for (const index of bodyIndexes.slice(1)) {
			assert.equal(plainText(lines[index] ?? "").startsWith("  第二段正文"), true, `第 ${index} 行续行用两格`);
		}
		for (const [i, line] of lines.entries()) {
			if (!hasBody(line)) {
				// pi 自己插的 `Spacer(1)` 行就是空串（没经过 Markdown 的整行补白）—— 它们一格不碰
				assert.equal(plainText(line).trim(), "", `第 ${i} 行是空行`);
				continue;
			}
			assert.equal(visibleWidth(line), MESSAGE_WIDTH, `第 ${i} 行正好 ${MESSAGE_WIDTH} 列（超一格 pi-tui 就抛错）`);
		}
		assert.equal(lines[0]?.startsWith(`${ESC}]133;A\u0007`) ?? false, true, "zone 标记仍在首行最前");
	} finally {
		workspace.cleanup();
	}
});

/**
 * thinking 行（pi 要么用 `Text` 渲染隐藏态标签、要么用另一个 `Markdown` 渲染可见态）**一格不碰**：
 * 仍是 1 格内边距、不带 `•`。正文块的缩进不影响它。
 */
test("thinking 行不受影响：仍是一格内边距、不带标记", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		await fireSessionStart(extension, createTheme());
		const visibleThinking = renderAssistant(
			[{ type: "thinking", thinking: "Let me think." }, ...TEXT],
			MESSAGE_WIDTH,
			{ hideThinkingBlock: false },
		);
		const hiddenThinking = renderAssistant(
			[{ type: "thinking", thinking: "Let me think." }, ...TEXT],
			MESSAGE_WIDTH,
			{ hideThinkingBlock: true },
		);

		const visibleLine = visibleThinking.find((line) => plainText(line).includes("Let me think."));
		assert.ok(visibleLine, "可见 thinking 行应该在");
		assert.equal(plainText(visibleLine).startsWith(" Let me think."), true, "仍是一格内边距");
		assert.equal(visibleLine.includes(BULLET), false, "thinking 行不画标记");

		const hiddenLine = hiddenThinking.find((line) => plainText(line).includes("Thinking..."));
		assert.ok(hiddenLine, "隐藏态标签应该在");
		assert.equal(plainText(hiddenLine).startsWith(" Thinking..."), true, "仍是一格内边距");

		for (const lines of [visibleThinking, hiddenThinking]) {
			for (const [i, line] of lines.entries()) {
				if (hasBody(line)) assert.equal(visibleWidth(line), MESSAGE_WIDTH, `第 ${i} 行宽度不变`);
			}
		}
	} finally {
		workspace.cleanup();
	}
});

/** 正文折到满行的那些行：`Markdown` 的右边距保证行尾至少一格补白，所以标记与缩进永远吃得下。 */
test("正文折行到满行时也能空出那一格：每行仍然正好 width 列", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		await fireSessionStart(extension, createTheme());
		const long = [{ type: "text", text: "正文".repeat(60) }];
		const lines = renderAssistant(long, MESSAGE_WIDTH);

		assert.equal(lines.length > 3, true, "长正文应该折成多行");
		const firstBody = lines.findIndex(hasBody);
		for (const [i, line] of lines.entries()) {
			if (!hasBody(line)) continue;
			assert.equal(visibleWidth(line), MESSAGE_WIDTH, `第 ${i} 行正好 ${MESSAGE_WIDTH} 列`);
			assert.equal(
				plainText(line).startsWith(i === firstBody ? `${BULLET} ` : "  "),
				true,
				`第 ${i} 行行首对齐`,
			);
		}
		assert.equal(lines.filter((line) => line.includes(BULLET)).length, 1, "长正文也只有一个首行标记");
	} finally {
		workspace.cleanup();
	}
});

test("`outputPad = 0`（pi 设置项）时两格都向行尾借，宽度仍不变", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		await fireSessionStart(extension, createTheme());
		const lines = renderAssistant(TEXT, MESSAGE_WIDTH, { outputPad: 0 });

		const bodyIndexes = lines.flatMap((line, index) => (hasBody(line) ? [index] : []));
		assert.equal(bodyIndexes.length >= 2, true);
		assert.equal(plainText(lines[bodyIndexes[0]!] ?? "").startsWith(`${BULLET} 第一行正文`), true);
		assert.equal(plainText(lines[bodyIndexes[1]!] ?? "").startsWith("  第二段正文"), true);
		for (const [i, line] of lines.entries()) {
			if (hasBody(line)) assert.equal(visibleWidth(line), MESSAGE_WIDTH, `第 ${i} 行宽度不变`);
		}
	} finally {
		workspace.cleanup();
	}
});

test("PI_ASSISTANT_MESSAGE_BAR_COLOR=toolDiffAdded 显式换成另一个前景槽（不做 38/48 转换）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	process.env.PI_ASSISTANT_MESSAGE_BAR_COLOR = "toolDiffAdded";
	try {
		const extension = await loadExtension(workspace);
		await fireSessionStart(extension, createTheme());
		const lines = renderAssistant(TEXT, MESSAGE_WIDTH);

		const marked = lines.find((line) => line.includes(BULLET));
		assert.ok(marked);
		assert.equal(marked.includes(`${DIFF_ADDED_FG}\u001b[1m${BULLET}\u001b[22m`), true, "标记用 toolDiffAdded 且加粗");
		assert.equal(marked.includes(ACCENT_FG), false, "没有用默认的 accent");
	} finally {
		delete process.env.PI_ASSISTANT_MESSAGE_BAR_COLOR;
		workspace.cleanup();
	}
});

test("PI_ASSISTANT_MESSAGE_BAR_COLOR=selectedBg 也能用：背景槽转成前景（38/48）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	process.env.PI_ASSISTANT_MESSAGE_BAR_COLOR = "selectedBg";
	try {
		const extension = await loadExtension(workspace);
		await fireSessionStart(extension, createTheme());
		const lines = renderAssistant(TEXT, MESSAGE_WIDTH);

		const marked = lines.find((line) => line.includes(BULLET));
		assert.ok(marked);
		assert.equal(marked.includes(`${SELECTED_BG_FG}\u001b[1m${BULLET}\u001b[22m`), true, "标记用 selectedBg 的 38 等值且加粗");
		assert.equal(marked.includes(ACCENT_FG), false, "没有用默认的 accent");
		assert.equal(marked.includes(`\u001b[48;2;45;44;93m${BULLET}`), false, "不该把背景槽直接当背景铺上去");
	} finally {
		delete process.env.PI_ASSISTANT_MESSAGE_BAR_COLOR;
		workspace.cleanup();
	}
});

/**
 * 回归：会话被替换的那一瞬间（`/clear`、`/new`、`/resume`、`/fork`、`/reload`），pi 会让旧 ctx
 * 作废、但旧消息还挂在 `chatContainer` 上、新 ctx 还没到手 —— 这段时间里的渲染 tick 一读旧 ctx
 * 就会抛，而这个异常从渲染回调抛出没人接得住，直接把 pi `exit(1)`（`user-message-bar` 2026-09-20
 * 实测过）。所以「拿不到皮肤」必须是这一帧标记不上色，而不是把异常放出去。
 */
test("旧 ctx 已作废时渲染不抛（标记照画，只是不上色）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		await fireSessionStartWithCtx(extension, staleCtx());

		const lines = renderAssistant(TEXT, MESSAGE_WIDTH); // 以前这里会抛 → 直达 pi 的 uncaughtException
		assert.equal(lines.some((line) => line.includes(BULLET)), true, "标记照画（裸字形）");
		assert.equal(lines.some((line) => line.includes(`${ESC}[1m${BULLET}`)), false, "不上色也不加粗");
		assert.equal(plainText(lines.join("\n")).includes("第一行正文"), true, "正文一字不少");
	} finally {
		workspace.cleanup();
	}
});

/**
 * 回归：`session_shutdown` 一到就复位取色源。断言方式是「让旧 ctx 之后开始抛」—— 复位生效的话
 * 渲染根本不会去读它；没复位则会像上一条那样抛。
 */
test("session_shutdown 后不再碰旧 ctx（此后它开始抛也不炸），标记退回无色", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		let live = true;
		const theme = createTheme();
		await fireSessionStartWithCtx(extension, {
			ui: {
				get theme() {
					if (!live) throw new Error(STALE_CTX);
					return theme;
				},
			},
		});
		const before = renderAssistant(TEXT, MESSAGE_WIDTH);
		assert.equal(before.some((line) => line.includes(`${ACCENT_FG}\u001b[1m${BULLET}\u001b[22m`)), true, "换之前有皮肤，画加粗标记");

		await fireSessionShutdown(extension);
		live = false; // 此刻起旧 ctx 已作废：只要有人读它就会抛
		const after = renderAssistant(TEXT, MESSAGE_WIDTH);

		assert.equal(after.some((line) => line.includes(ACCENT_FG)), false, "shutdown 之后不再取色");
		assert.equal(after.some((line) => line.includes(BULLET)), true, "标记照画（裸字形）");
		for (const [i, line] of after.entries()) {
			assert.equal(visibleWidth(line), visibleWidth(before[i] ?? ""), `第 ${i} 行宽度不变`);
			if (!hasBody(line)) assert.equal(line, before[i], `第 ${i} 行空行逐字节不变`);
		}
	} finally {
		workspace.cleanup();
	}
});

/**
 * 取色源本身抛（不是返回 `undefined`）：老 ctx 作废时 `ctx.ui.theme` 那层 Proxy 直接抛，
 * `index.ts` 的 `liveTheme` 已经吞了一层，这里再钉一遍「即使真抛到 `bar.ts` 也画裸字形」——
 * 渲染 tick 里的异常会把 pi 带走，宁可标记不上色。
 */
test("取色源自己抛异常时画裸字形（不让异常穿过 render）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		await fireSessionStartWithCtx(extension, {
			ui: {
				get theme(): unknown {
					throw new Error(STALE_CTX);
				},
			},
		});
		const lines = renderAssistant(TEXT, MESSAGE_WIDTH);
		assert.equal(lines.some((line) => line.includes(BULLET)), true, "标记照画");
		assert.equal(lines.some((line) => line.includes(ACCENT_FG)), false, "没有颜色（退回裸字形）");
	} finally {
		workspace.cleanup();
	}
});

/**
 * 缓存按「源数组身份 + 标记字形」命中：同一个源数组重复渲染必须返回**同一个数组对象**
 * （长会话里每帧都渲染全部消息，不缓存就是每帧重算）；而字形一变（`/theme` 换肤）就得重算，
 * 否则旧颜色会被一直缓存下去 —— `ctx.ui.theme` 是活 Proxy，换肤后引用可以不变。
 */
test("同一源数组重复渲染命中缓存；换肤（字形变了）后重新上色", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		await fireSessionStart(extension, createTheme());

		// 同一个组件实例连渲染两次：第二次必须拿回同一个数组（命中缓存）。
		assert.ok(pi);
		pi.initTheme("dark");
		const markdownTheme = { ...pi.getMarkdownTheme(), codeBlockIndent: "  " };
		const component = new pi.AssistantMessageComponent(
			{ role: "assistant", content: TEXT, stopReason: "stop" },
			true,
			markdownTheme,
			"Thinking...",
			1,
			[],
		);
		const first = component.render(MESSAGE_WIDTH);
		const second = component.render(MESSAGE_WIDTH);
		assert.equal(first, second, "第二个帧命中了缓存（同一个数组）");
		assert.equal(first.some((line) => line.includes(ACCENT_FG)), true, "带 accent 色");

		// 换一份皮肤（色值不同）：同一个组件实例再渲染必须换色，不能命中旧缓存。
		await fireSessionStart(extension, createThemeWith({ accent: "#ff0000" }));
		const afterSwitch = component.render(MESSAGE_WIDTH);
		assert.equal(afterSwitch.some((line) => line.includes(ACCENT_FG)), false, "旧颜色不再出现");
		assert.equal(
			afterSwitch.some((line) => line.includes(`${ESC}[38;2;255;0;0m\u001b[1m${BULLET}`)),
			true,
			"换肤后标记用新颜色",
		);
	} finally {
		workspace.cleanup();
	}
});
