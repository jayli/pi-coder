/**
 * Tests for working-indicator/index.ts — 「长提示词异步请模型压成一句话」这条链路。
 *
 * Run with:  node --test clients/pi/extensions/working-indicator/index.test.ts
 *
 * pi 自己的扩展加载器真的加载 `index.ts`（所以 `./summary-request.ts` 的 import、
 * 事件注册面都在覆盖范围内），假的是扩展外面的一切：ctx（录制 `setWorkingMessage`
 * 与 `modelRegistry.complete`）和事件总线的另一端。模型调用是手动 resolve 的
 * promise，于是「旧请求回来时新提示词已经就位」这类时序能被精确摆出来。
 *
 * 终端宽度：`process.stdout.columns` 在测试进程里是 undefined，`terminalWidth()` 退回
 * 80；于是可用宽度 = min(40 - 2, 76 - 34 - 1 - 2) = 38 列，触发线就是 38 列（默认倍数 1，
 * 放不下一列就请求）。用例里的长提示词都远超它、短提示词都远低于它。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
	DEFAULT_FRAMES_PER_COLOR,
	SPINNER_COLOR_TOKENS,
	SPINNER_FRAMES,
	SPINNER_INTERVAL_MS,
} from "./spinner-frames.ts";
import { TURN_MARKER_ENTRY_TYPE, TURN_MARKER_VERBS } from "./turn-marker.ts";

/**
 * 摘要失败重试的延时（与下面写进 `PI_WORKING_SUMMARY_RETRY_MS` 的值一致）。用例靠它
 * 分两半断言：「延时内不该重试」/「延时后重试了一次」。300ms 比默认 3s 快一个数量级，
 * 又足够宽裕，不会被慢机器上的调度抖动搔成假阴性。
 */
const RETRY_DELAY_MS = 300;
// index.ts 的重试延时是**模块级常量**，必须在扩展第一次被加载之前设置（pi 的加载器
// 只会读一次）；下面所有用例共用这个值。
process.env.PI_WORKING_SUMMARY_RETRY_MS = String(RETRY_DELAY_MS);

/**
 * watchdog 提示的触发延时（同样是模块级常量，必须在加载前设）。200ms 比默认 2s
 * 快一个数量级，用例里等它触发不用真等两秒。
 */
const WATCHDOG_DELAY_MS = 200;
process.env.PI_WORKING_INDICATOR_WATCHDOG_DELAY_MS = String(WATCHDOG_DELAY_MS);

/**
 * 结束符前那次子代理探测的超时（同样是模块级常量，必须在加载前设）。
 *
 * 本文件里**只有一个**用例真的等它：`subagentBus(0, { reply: false })` 那一条
 * （"没对端时不卡住"）。其余用例喂的假总线都秒回，超时值对它们没影响。
 */
const PROBE_TIMEOUT_MS = 300;
process.env.PI_TURN_MARKER_PROBE_TIMEOUT_MS = String(PROBE_TIMEOUT_MS);

/**
 * 标签扫光的参数（同样是模块级常量，必须在加载前设）。
 *
 * 为什么要把扫过段拉长：影子位置只由**回合时钟**决定，而 7 列的短词在默认 20 列/秒下只要
 * 0.65s 就飞过去了（剩下 1.35s 词上没影子）。那样用例取样时间一漂，「有没有影子」就变。
 *
 * 改成 **2 列/秒 + 带宽 20 列 + 60s 周期**后：
 *   - `Working`（7 列）要扫 (7+20)/2 = 13.5s，`Reading` 一样，整个用例（< 10s）都落在扫过段；
 *   - 60s 周期远大于用例时长 ⇒ 不会回绕到下一趟，不存在相位问题；
 *   - 每列 500ms ⇒ 2.2s 窗口里仍有 4+ 帧，“逐列重绘”仍然可测。
 */
process.env.PI_LABEL_SHADOW_SPEED = "2";
process.env.PI_LABEL_SHADOW_BAND = "20";
process.env.PI_LABEL_SHADOW_PERIOD_MS = "60000";

const EXTENSION_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.ts");
const SKIP = "找不到本机 pi 的库入口（装过 pi 才有）";

/**
 * pi 的库入口（非 CLI）：bundle 是 `pi` 实际跑的形态，dist 是 node 构建形态。
 *
 * 先从 `pi` 可执行文件反查**真正的安装位置**（pnpm/npm 的 shim 脚本里留有
 * `# cmd-shim-target=<绝对路径>`；npm 在 Unix 上则是符号链接，两种都试），再退回
 * `~/.pi/agent/npm` 那份副本 —— 后者是**扩展包的安装根**，`pi update --extensions` 会用
 * `--config.auto-install-peers=false` 把自动装进去的 `@earendil-works/pi-*` 同伴包剪掉，
 * 于是那份副本只剩空壳（文件都在、import 报 `ERR_MODULE_NOT_FOUND`；2026-09 升
 * pi-subagents 0.68.0 时实测踩到）。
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

interface TestBus {
	emit(channel: string, data: unknown): void;
	on(channel: string, handler: (data: unknown) => void): () => void;
}

function createTestBus(): TestBus {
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

/** 一次 `modelRegistry.complete` 调用的记录。 */
interface CompleteCall {
	/** 请求提示词（user 消息里的文本）。 */
	prompt: string;
	maxTokens: number | undefined;
	temperature: number | undefined;
	/** 手动放行这次调用。 */
	resolve: (text: string) => void;
	/** 让这次调用失败（模型报错 / 超时）。 */
	reject: (error: Error) => void;
}

interface Recorder {
	completes: CompleteCall[];
	/** 每次 `setWorkingMessage(<string>)` 记一条。 */
	workingMessages: string[];
	/** 无参 `setWorkingMessage()`（回合结束恢复默认）次数。 */
	resets: number;
}

interface ContextOptions {
	/** 主题 `fg` 实现；缺省恒等（保持既有布局用例的宽度口径）。 */
	themeFg?: (color: string, text: string) => string;
	/**
	 * 完整替掉 `ctx.ui.theme`（影子动画要 `colors` + `getColorMode`，只有 `fg` 的假主题会被
	 * `createShadowPaint` 判成「拿不到具体色值」而退回静态标签）。
	 */
	themeOverride?: unknown;
	/** 每次 `setWorkingIndicator` 记一条（`undefined` = 无参调用，即恢复 pi 默认帧）。 */
	onIndicator?: (options: { frames?: string[]; intervalMs?: number } | undefined) => void;
	/** 每次 `setWidget` 记一条（`content === undefined` = 清掉这个 key）。 */
	onWidget?: (key: string, content: unknown) => void;
	/**
	 * `sessionManager.getBranch()` 的返回值（延续短语的上下文兜底路径要读它）。
	 * 缺省空数组 = 「分支里没有任何历史」。
	 */
	sessionBranch?: unknown[];
}

/** 取请求上下文里的 user 文本（请求体形状由 `summary-request.ts` 决定）。 */
function promptTextOf(context: unknown): string {
	const messages = (context as { messages?: Array<{ content?: Array<{ text?: string }> }> }).messages ?? [];
	return messages.map((message) => message.content?.map((block) => block.text ?? "").join("") ?? "").join("");
}

function createContext(recorder: Recorder, options: ContextOptions = {}): unknown {
	return {
		mode: "tui",
		hasUI: true,
		model: { provider: "test", id: "test-model" },
		sessionManager: { getBranch: () => options.sessionBranch ?? [] },
		modelRegistry: {
			find: () => undefined,
			getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "test", headers: {} }),
			complete: (_model: unknown, context: unknown, options: { maxTokens?: number; temperature?: number }) =>
				new Promise((resolve, reject) => {
					recorder.completes.push({
						prompt: promptTextOf(context),
						maxTokens: options?.maxTokens,
						temperature: options?.temperature,
						resolve: (text: string) => resolve({ content: [{ type: "text", text }] }),
						reject,
					});
				}),
		},
		ui: {
			theme: options.themeOverride ?? { fg: options.themeFg ?? ((_color: string, text: string) => text) },
			setWorkingIndicator: (indicator?: { frames?: string[]; intervalMs?: number }) =>
				options.onIndicator?.(indicator),
			setWorkingMessage: (message?: string) => {
				if (message === undefined) recorder.resets += 1;
				else recorder.workingMessages.push(message);
			},
			setWidget: (key: string, content?: unknown) => options.onWidget?.(key, content),
		},
	};
}

function makeWorkspace(): { agentDir: string; projectDir: string; cleanup: () => void } {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-working-indicator-"));
	const agentDir = path.join(root, "agent");
	const projectDir = path.join(root, "project");
	fs.mkdirSync(agentDir);
	fs.mkdirSync(projectDir);
	return {
		agentDir,
		projectDir,
		cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
	};
}

interface LoadedExtension {
	handlers: Map<string, Handler[]>;
	errors: Array<{ path: string; error: string }>;
	/** `pi.registerEntryRenderer` 注册的渲染器（按 customType）。 */
	entryRenderers?: Map<string, EntryRenderer>;
	/** 扩展共用的 runtime：`appendEntry` 等 action 会打在这里（加载期是抛错的桩）。 */
	runtime: Record<string, unknown>;
}

/** `registerEntryRenderer` 的渲染器形状（只取本扩展用到的那几个字段）。 */
type EntryRenderer = (
	entry: { customType?: string; data?: unknown },
	options: { expanded: boolean },
	theme: ThemeLike,
) => { render(width: number): string[]; invalidate(): void } | undefined;

/** `theme.fg` 的假实现形状（渲染器只要这一个方法）。 */
interface ThemeLike {
	fg(color: string, text: string): string;
}

/**
 * 用 pi 自己的加载器加载本扩展（`./summary-request.ts` 等 import 也一起验证）。
 *
 * `bus` 是 pi 的事件总线：本扩展用它做「还有子代理在跑吗」的探测（`../recap/subagents.ts`）。
 * 不传就是 `createTestBus()` —— **没有对端应答**，正是「没装 pi-subagents」的形态；
 * 要摆出「有子代理在跑」就传一个会应答 `status` 的假总线（见下面的 `subagentBus`）。
 */
async function loadExtension(
	workspace: { agentDir: string; projectDir: string },
	bus: TestBus = createTestBus(),
	onAppendEntry?: (customType: string, data: unknown) => void,
): Promise<LoadedExtension> {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as {
		discoverAndLoadExtensions: (
			configuredPaths: string[],
			cwd: string,
			agentDir?: string,
			eventBus?: unknown,
		) => Promise<{
			extensions: LoadedExtension[];
			errors: Array<{ path: string; error: string }>;
			runtime: Record<string, unknown>;
		}>;
	};
	const loaded = await pi.discoverAndLoadExtensions(
		[EXTENSION_PATH],
		workspace.projectDir,
		workspace.agentDir,
		bus,
	);
	assert.deepEqual(loaded.errors, [], "pi 的扩展加载器不应该报错");
	assert.equal(loaded.extensions.length, 1);
	const extension = loaded.extensions[0];
	assert.ok(extension);
	// 加载期的 `appendEntry` 是「runtime not initialized」的抛错桩；接上录制器才能断言
	// 结束符真的写进了会话日志（其余 action 本组用例用不到，保持原样）。
	loaded.runtime.appendEntry = (customType: string, data: unknown) => onAppendEntry?.(customType, data);
	extension.runtime = loaded.runtime;
	return extension;
}

/**
 * 结束符条目：用**真注册的**渲染器画一行（假 theme）。没注册渲染器 / 条目形状不对时返回 undefined。
 *
 * 走的是 pi 在会话回放 / 实时追加时走的同一条路（`registerEntryRenderer` 拿到的那个函数），
 * 而不是直接拼字符串 —— 否则测的是测试自己而不是产品代码。
 */
function renderEntryLines(
	extension: LoadedExtension,
	customType: string,
	data: unknown,
	themeFg?: (color: string, text: string) => string,
): string[] | undefined {
	const renderer = extension.entryRenderers?.get(customType) as EntryRenderer | undefined;
	assert.ok(renderer, `应该为 ${customType} 注册了条目渲染器`);
	const colors: string[] = [];
	const component = renderer(
		{ customType, data },
		{ expanded: false },
		{
			fg: (color, text) => {
				colors.push(color);
				return themeFg ? themeFg(color, text) : text;
			},
		},
	);
	if (component === undefined) return undefined;
	// 上色槽记录下来，供调用方断言（渲染器的色槽是契约的一部分）。
	return component.render(120);
}

/** 渲染器调用过的色槽（单独跑一次，不污染行内容）。 */
function entryRenderColors(extension: LoadedExtension, customType: string, data: unknown): string[] {
	const colors: string[] = [];
	const renderer = extension.entryRenderers?.get(customType) as EntryRenderer | undefined;
	assert.ok(renderer, `应该为 ${customType} 注册了条目渲染器`);
	const component = renderer(
		{ customType, data },
		{ expanded: false },
		{
			fg: (color, text) => {
				colors.push(color);
				return text;
			},
		},
	);
	component?.render(120);
	return colors;
}

/**
 * 会应答子代理探测的假总线：收到 `status` 请求就按 `totalActive` 回一条 fleet 状态。
 * 频道名与回包形状照 `../recap/subagents.test.ts` 的 `fakeBus`（协议版本 1）。
 *
 * 顺带把请求记下来（`requests`），好用例断言「探测真的发过 / 压根没发」。
 */
function subagentBus(
	totalActive: number,
	options: { reply?: boolean; delayMs?: number; backgroundPending?: boolean } = {},
): TestBus & {
	requests: Array<Record<string, unknown>>;
	backgroundRequests: Array<Record<string, unknown>>;
} {
	const handlers = new Map<string, Set<(data: unknown) => void>>();
	const requests: Array<Record<string, unknown>> = [];
	const backgroundRequests: Array<Record<string, unknown>> = [];
	return {
		requests,
		backgroundRequests,
		on(channel, handler) {
			const set = handlers.get(channel) ?? new Set<(data: unknown) => void>();
			handlers.set(channel, set);
			set.add(handler);
			return () => {
				set.delete(handler);
			};
		},
		emit(channel, data) {
			if (channel === "background-tasks:rpc:v1:request") {
				const request = data as Record<string, unknown>;
				backgroundRequests.push(request);
				const reply = {
					version: 1,
					requestId: request.requestId,
					method: "status",
					success: true,
					data: { pending: options.backgroundPending === true },
				};
				const replyChannel = `background-tasks:rpc:v1:reply:${String(request.requestId)}`;
				for (const handler of [...(handlers.get(replyChannel) ?? [])]) handler(reply);
				return;
			}
			if (channel !== "subagents:rpc:v1:request") return;
			const request = data as Record<string, unknown>;
			requests.push(request);
			if (options.reply === false) return;
			const reply = {
				version: 1,
				requestId: request.requestId,
				method: "status",
				success: true,
				data: { text: "…", fleet: { version: 1, entries: [], totalActive, omitted: 0 } },
			};
			const deliver = () => {
				const replyChannel = `subagents:rpc:v1:reply:${String(request.requestId)}`;
				for (const handler of [...(handlers.get(replyChannel) ?? [])]) handler(reply);
			};
			// delayMs > 0：把回包推后，好把「探测进行中」那段窗口搬进用例。
			if (options.delayMs !== undefined && options.delayMs > 0) setTimeout(deliver, options.delayMs);
			else deliver();
		},
	};
}

function handlersOf(extension: LoadedExtension): {
	input: Handler;
	agentStart: Handler;
	agentEnd: Handler;
	agentSettled: Handler;
	agentBeforeSettle: Handler;
	beforeCompact: Handler;
	shutdown: Handler;
} {
	const input = extension.handlers.get("input")?.[0];
	const agentStart = extension.handlers.get("agent_start")?.[0];
	const agentEnd = extension.handlers.get("agent_end")?.[0];
	const agentSettled = extension.handlers.get("agent_settled")?.[0];
	const agentBeforeSettle = extension.handlers.get("agent_before_settle")?.[0];
	const beforeCompact = extension.handlers.get("session_before_compact")?.[0];
	const shutdown = extension.handlers.get("session_shutdown")?.[0];
	assert.ok(input, "应该注册了 input");
	assert.ok(agentStart, "应该注册了 agent_start");
	assert.ok(agentEnd, "应该注册了 agent_end");
	assert.ok(agentSettled, "应该注册了 agent_settled");
	assert.ok(agentBeforeSettle, "应该注册了 agent_before_settle");
	assert.ok(beforeCompact, "应该注册了 session_before_compact");
	assert.ok(shutdown, "应该注册了 session_shutdown");
	return { input, agentStart, agentEnd, agentSettled, agentBeforeSettle, beforeCompact, shutdown };
}

/** 等谓词成立；超时把「在等什么」一并报出来。 */
async function waitFor(predicate: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error(`等不到：${what}（超时 ${timeoutMs}ms）`);
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 远超 76 列触发线的多行中文提示词。 */
const LONG_PROMPT = [
	"帮我优化一下 working 行尾的提示词摘要",
	"现在长提示词被生硬地截断，看不出在干什么",
	"希望超过可显示宽度时让模型压成一句话",
	"而且这个请求要和主任务并行，不要互相影响",
].join("\n");

test("长提示词异步请求一次摘要，回来后替换行尾原文；请求不阻塞主回合", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);

		assert.equal(recorder.completes.length, 1, "长提示词应该发一次摘要请求");
		const call = recorder.completes[0];
		assert.ok(call);
		// 请求里带上了算好的目标长度（38 列可用 × 0.9 = 34）与列宽口径。
		assert.match(call.prompt, /34 display columns/);
		assert.match(call.prompt, /CJK\/full-width character counts as 2 columns/);
		// 压平后的原文整段都在（多行 → 一句）。
		assert.ok(call.prompt.includes("帮我优化一下 working 行尾的提示词摘要"));
		// 不传 temperature：本机这些路由在 0 温度下会退化成停不下来的长思考（实测）。
		assert.equal(call.temperature, undefined);
		// maxTokens 必须容下强制 thinking（网关给这些路由写死了 thinking: enabled，关不掉）。
		assert.ok((call.maxTokens ?? 0) >= 512, `maxTokens 应给 thinking 留足份额，实际 ${call.maxTokens}`);

		// 摘要还没回来：先显示的是截断后的原文。
		const before = recorder.workingMessages.at(-1) ?? "";
		assert.match(before, /✦ /);
		assert.ok(!before.includes("模型压缩"), "模型还没回包时不该凭空出现摘要");

		call.resolve("把行尾长提示词交给模型压成一句话");

		await waitFor(
			() => (recorder.workingMessages.at(-1) ?? "").includes("把行尾长提示词交给模型压成一句话"),
			"摘要替换成模型返回的一句话",
		);
		const after = recorder.workingMessages.at(-1) ?? "";
		assert.ok(after.includes("✦ "), "摘要仍带 `✦ ` 前缀");
		assert.ok(!after.includes("希望超过可显示宽度时"), "摘要应该顶掉原文，而不是两者并存");

		await agentSettled({}, ctx);
		assert.equal(recorder.resets, 1, "回合结束应恢复 pi 默认文案");
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("请求不阻塞 input：模型永不回包时 input handler 也立刻返回", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);
		const startedAt = Date.now();
		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		const elapsed = Date.now() - startedAt;
		assert.equal(recorder.completes.length, 1, "请求已发出");
		assert.ok(elapsed < 500, `input handler 不能等模型（耗时 ${elapsed}ms）`);

		// 请求一直挂着也不影响后续事件：回合照常结束。
		await handlersOf(extension).agentSettled({}, ctx);
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("短提示词不请求；同一条消息重复 input 也不重复请求", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);
		await input({ text: "hi", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await delay(50);
		assert.equal(recorder.completes.length, 0, "短提示词整段放得下，不该请求");

		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await waitFor(() => recorder.completes.length === 1, "第一次长提示词请求");
		// 扩展命令的 sendUserMessage 会让同一条消息走两次 input。
		await input({ text: LONG_PROMPT, source: "extension" }, ctx);
		await delay(50);
		assert.equal(recorder.completes.length, 1, "同一条文本重复触发不该重新请求");

		// 换一条真正不同的长提示词才会发第二次。
		await input({ text: `${LONG_PROMPT}（第二版）`, source: "interactive" }, ctx);
		await waitFor(() => recorder.completes.length === 2, "新提示词的第二次请求");
		assert.ok(recorder.completes[1]?.prompt.includes("（第二版）"));

		// 会话被替换后，同一条文本必须重新请求（去重键不能跨会话留着）。
		await shutdown({}, ctx);
		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await waitFor(() => recorder.completes.length === 3, "新会话里的同一条提示词");
	} finally {
		workspace.cleanup();
	}
});

test("触发线就是可用宽度：39 列（放不下一列）请求，38 列（刚好放得下）不请求", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);
		// 测试进程里终端宽度退回 80 → 摘要可用 38 列（推导见文件头注释）。
		await input({ text: "a".repeat(38), source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await delay(50);
		assert.equal(recorder.completes.length, 0, "刚好放得下不该请求");

		await input({ text: "a".repeat(39), source: "interactive" }, ctx);
		await waitFor(() => recorder.completes.length === 1, "放不下一列就该请求");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("新提示词作废旧请求：旧摘要回来也不会顶掉新的", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);
		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "第一条提示词的请求");
		await input({ text: `${LONG_PROMPT} 改成模型压缩`, source: "interactive" }, ctx);
		await waitFor(() => recorder.completes.length === 2, "第二条提示词的请求");

		// 旧请求后回来：必须被丢弃（abort + 序号两道护栏）。
		recorder.completes[0]?.resolve("第一条的摘要");
		await delay(50);
		assert.ok(
			!recorder.workingMessages.some((message) => message.includes("第一条的摘要")),
			"过期摘要绝不能显示",
		);

		recorder.completes[1]?.resolve("第二条的摘要");
		await waitFor(
			() => (recorder.workingMessages.at(-1) ?? "").includes("第二条的摘要"),
			"当前提示词的摘要",
		);

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("摘要超长只截断、不追问：成功返回后不会二次请求", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);
		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "摘要请求");
		const overlong = "这是一段远超可用宽度的模型摘要".repeat(20);
		recorder.completes[0]?.resolve(overlong);

		await waitFor(
			() => (recorder.workingMessages.at(-1) ?? "").includes("…"),
			"超长摘要被截断补省略号",
		);
		const message = recorder.workingMessages.at(-1) ?? "";
		assert.ok(!message.includes("这是一段远超可用宽度的模型摘要这是一段"), "超长摘要应被截掉大半");
		// 等过一个 1s tick，确认没有任何「第二次请求」。
		await delay(1_200);
		assert.equal(recorder.completes.length, 1, "回来的摘要再长也不重试");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("首次失败静默退回截断后的原文，延时后自动重试一次；重试成功就换上摘要", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);
		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "摘要请求");
		recorder.completes[0]?.reject(new Error("boom"));

		// 重试还在延时里：这一格先退回截断后的原文（不空着、也不急着重新发）。
		await delay(Math.floor(RETRY_DELAY_MS / 3));
		const fallback = recorder.workingMessages.at(-1) ?? "";
		assert.ok(fallback.includes("✦ "), "失败后仍显示摘要段（这里是截断后的原文）");
		assert.ok(fallback.includes("帮我优化"), "原文前缀还在");
		assert.equal(recorder.completes.length, 1, "延时未到不该重试");

		await waitFor(() => recorder.completes.length === 2, "失败后的自动重试");
		assert.equal(recorder.completes[1]?.prompt, recorder.completes[0]?.prompt, "重试问的是同一个问题");
		recorder.completes[1]?.resolve("把行尾长提示词交给模型压成一句话");
		await waitFor(
			() => (recorder.workingMessages.at(-1) ?? "").includes("把行尾长提示词交给模型压成一句话"),
			"重试回来的摘要上屏",
		);

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("空回复（只出了 thinking、没有正文）也算失败：同样重试一次", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);
		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "摘要请求");
		recorder.completes[0]?.resolve(""); // 清洗后空串（真实场景：只出了 thinking）

		await waitFor(() => recorder.completes.length === 2, "空回复后的自动重试");
		assert.ok(
			(recorder.workingMessages.at(-1) ?? "").includes("帮我优化"),
			"空回复什么都没换上，仍是截断后的原文",
		);

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("重试也失败就彻底放弃：每个提示词最多两次请求", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);
		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "摘要请求");
		recorder.completes[0]?.reject(new Error("boom-1"));
		await waitFor(() => recorder.completes.length === 2, "失败后的自动重试");
		recorder.completes[1]?.reject(new Error("boom-2"));

		await delay(RETRY_DELAY_MS * 2);
		assert.equal(recorder.completes.length, 2, "第二次失败后不再重试");
		assert.ok((recorder.workingMessages.at(-1) ?? "").includes("帮我优化"), "仍显示截断后的原文");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("新提示词作废待重试的那次：不会为旧提示词补发", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);
		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "第一条提示词的请求");
		recorder.completes[0]?.reject(new Error("boom"));

		// 先等失败落地、重试定时器真的排上，再换提示词 —— 否则被下面的 `seq` 护栏挡住了，
		// 根本没机会验证「待重试的那次会被取消」。
		await delay(Math.floor(RETRY_DELAY_MS / 6));
		await input({ text: `${LONG_PROMPT}（第二版）`, source: "interactive" }, ctx);
		await waitFor(() => recorder.completes.length === 2, "新提示词的请求");
		assert.ok(recorder.completes[1]?.prompt.includes("（第二版）"));

		await delay(RETRY_DELAY_MS * 2);
		assert.equal(recorder.completes.length, 2, "旧提示词的待重试定时器应该被清掉");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("回合结束作废待重试的那次：不会在回合外补发请求", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);
		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "摘要请求");
		recorder.completes[0]?.reject(new Error("boom"));

		// 同上：先让重试定时器排上，再结束回合（`agentSettled` → `stopActivity` → 清定时器）。
		await delay(Math.floor(RETRY_DELAY_MS / 6));
		await agentSettled({}, ctx); // 回合结束 → stopActivity → 清掉待重试的定时器
		await delay(RETRY_DELAY_MS * 2);
		assert.equal(recorder.completes.length, 1, "回合结束后不该再有重试");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

// ---------------------------------------------------------------------------
// spinner 幻彩帧（`spinner-frames.ts` + index.ts 的三个安装时机）
// ---------------------------------------------------------------------------

/** 七色假主题；`colors` 就地改就是「换肤」（`theme.fg` 的 live proxy 替身）。 */
function createMutableTheme(): { colors: Record<string, string>; fg: (color: string, text: string) => string } {
	const colors: Record<string, string> = Object.fromEntries(
		SPINNER_COLOR_TOKENS.map((token, index) => [token, `<c${index}>`]),
	);
	return { colors, fg: (color, text) => `${colors[color] ?? `<${color}>`}${text}` };
}

/** 一次 `setWorkingIndicator` 调用的记录（`undefined` = 无参调用，即恢复 pi 默认帧）。 */
type IndicatorCall = { frames?: string[]; intervalMs?: number } | undefined;

test("回合开始装上幻彩帧表：十帧盲文 × 七色、间隔 80ms、每色 19 帧（≈1.5s）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const theme = createMutableTheme();
		const calls: IndicatorCall[] = [];
		const ctx = createContext(recorder, { themeFg: theme.fg, onIndicator: (o) => calls.push(o) });

		await agentStart({}, ctx);

		const installed = calls.at(-1);
		assert.ok(installed, "agent_start 应该装一次 indicator");
		assert.equal(installed.intervalMs, SPINNER_INTERVAL_MS);
		const frames = installed.frames as string[];
		// 帧表周期 = lcm(10, 19 × 7) = 1330：既是一轮调色板的整数倍，也是盲文圈长的整数倍（回绕不跳色）。
		assert.equal(frames.length, 1330);
		assert.equal(frames.length % (DEFAULT_FRAMES_PER_COLOR * SPINNER_COLOR_TOKENS.length), 0);
		assert.equal(frames.length % SPINNER_FRAMES.length, 0);
		for (const [index, frame] of frames.entries()) {
			assert.equal(frame.at(-1), SPINNER_FRAMES[index % SPINNER_FRAMES.length]);
			assert.equal(
				frame.slice(0, -1),
				theme.colors[
					SPINNER_COLOR_TOKENS[
						Math.floor(index / DEFAULT_FRAMES_PER_COLOR) % SPINNER_COLOR_TOKENS.length
					] as string
				],
			);
		}

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("换主题后一秒内重装帧表：指纹没变不重装、变了才重装", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { agentStart, shutdown } = handlersOf(extension);
		const messageUpdate = extension.handlers.get("message_update")?.[0];
		assert.ok(messageUpdate, "应该注册了 message_update");
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const theme = createMutableTheme();
		const calls: IndicatorCall[] = [];
		const ctx = createContext(recorder, { themeFg: theme.fg, onIndicator: (o) => calls.push(o) });

		await agentStart({}, ctx);
		assert.equal(calls.length, 1, "回合开始装一次");

		// 主题没变：每个流式 delta 都跑的 refresh 不该反复重装（重装会复位动画相位）。
		await messageUpdate({ assistantMessageEvent: { type: "text_delta", delta: "hi" } }, ctx);
		await messageUpdate({ assistantMessageEvent: { type: "text_delta", delta: "!" } }, ctx);
		assert.equal(calls.length, 1, "指纹没变就不该重装");

		// 换肤：下一次 refresh 现读到的新颜色让指纹变化 → 重装。
		theme.colors.accent = "<new-accent>";
		await messageUpdate({ assistantMessageEvent: { type: "text_delta", delta: "?" } }, ctx);
		assert.equal(calls.length, 2, "换肤后应该重装一次");
		const refreshed = calls[1]?.frames?.[0] as string;
		assert.ok(refreshed.startsWith("<new-accent>"), `新帧表应该用新主题的颜色，实际 ${refreshed}`);

		// 再刷新也不会重复装。
		await messageUpdate({ assistantMessageEvent: { type: "text_delta", delta: "?" } }, ctx);
		assert.equal(calls.length, 2, "同主题下不该再装");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("问卷结束时补装彩帧（ask-user-question 的冻结会把它换成 pi 默认帧）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { agentStart, shutdown } = handlersOf(extension);
		const toolEnd = extension.handlers.get("tool_execution_end")?.[0];
		assert.ok(toolEnd, "应该注册了 tool_execution_end");
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const theme = createMutableTheme();
		const calls: IndicatorCall[] = [];
		const ctx = createContext(recorder, { themeFg: theme.fg, onIndicator: (o) => calls.push(o) });

		await agentStart({}, ctx);
		const afterStart = calls.length;

		// 别的工具结束不碰 indicator（每次工具结束都重装会把动画相位按工具调用切碎）。
		await toolEnd({ toolCallId: "1", toolName: "bash" }, ctx);
		assert.equal(calls.length, afterStart, "非问卷工具不该重装");

		// 问卷结束：补装一次彩帧（questionnaire 的 finally 已经无参恢复成 pi 默认帧）。
		await toolEnd({ toolCallId: "2", toolName: "ask_user_question" }, ctx);
		assert.equal(calls.length, afterStart + 1, "问卷结束应该补装");
		assert.equal((calls.at(-1)?.frames as string[]).length, 1330);

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("单色主题（NO_COLOR / 恒等 fg）不下发帧表，而是无参交回 pi 默认 spinner", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const calls: IndicatorCall[] = [];
		// 不传 themeFg：既有 fake ctx 的恒等主题，七个色槽取出来是同一个颜色。
		const ctx = createContext(recorder, { onIndicator: (o) => calls.push(o) });

		await agentStart({}, ctx);

		assert.equal(calls.length, 1, "仍然要交回一次控制权");
		assert.equal(calls[0], undefined, "单色主题应恢复 pi 默认帧而不是装一张假动画");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

// ---------------------------------------------------------------------------
// 标签扫光（`label-shadow.ts` + index.ts 的上色/排帧）
// ---------------------------------------------------------------------------

/**
 * 能做扫光的假主题：`colors` 给出具体色值、`getColorMode` 报 truecolor。
 *
 * `fg` 故意长得像真 `Theme.fg`（`<slot>text\x1b[39m`），这样「影子段自己带 ANSI + 自己的重置」
 * 与「整段走 fg」两种路径在字符串上可区分 —— 用例靠这个判「到底扫没扫」。
 */
function createShadowTheme(): {
	colors: Record<string, unknown>;
	getColorMode: () => string;
	fg: (color: string, text: string) => string;
} {
	return {
		colors: { text: { kind: "rgb", r: 248, g: 248, b: 242 } },
		getColorMode: () => "truecolor",
		fg: (color, text) => `<${color}>${text}\u001b[39m`,
	};
}

/** 从一条 working message 里数「有多少段带真彩前景转义」（影子段）。 */
function shadowedRunCount(message: string): number {
	return (message.match(/\u001b\[38;2;\d+;\d+;\d+m/g) ?? []).length;
}

test("标签扫光：扫过段逐列压暗（多段真彩）、可见文本不被改写", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder, { themeOverride: createShadowTheme() });

		await agentStart({}, ctx);
		// 列时长来自用例 env（2 列/秒 ⇒ 500ms/列，带宽 20 列 ⇒ 扫过段很长），见文件头。
		await waitFor(() => recorder.workingMessages.length >= 3, "扫过段的逐列重绘", 8_000);

		// 逐列重绘：影子位置每列都变 ⇒ 2.4s 里至少有 4 条新文案（而非只靠 1s 读秒 tick）。
		const beforeWindow = recorder.workingMessages.length;
		await delay(2_400);
		const window = recorder.workingMessages.slice(beforeWindow);
		assert.ok(
			window.length >= 3,
			`扫过段应该逐列重绘，2.4s 只新增 ${window.length} 条`,
		);

		// 整个窗口一起看：影子在移动 ⇒ 至少有一帧出现过多段压暗（软边两侧同时可见）。
		const all = recorder.workingMessages.slice(beforeWindow - 3);
		assert.ok(
			all.some((message) => shadowedRunCount(message) >= 2),
			`扫过时应该出现多段压暗，实际：${JSON.stringify(all.slice(-6))}`,
		);
		// 可见内容不变（只变色）：把 ANSI 与假主题的槽位标记剥掉后每帧都是 `Working (Ns)`。
		for (const message of all) {
			const plain = message.replace(/\u001b\[[0-9;]*m/g, "").replace(/<[^>]+>/g, "");
			assert.match(plain, /^Working \(\d+s\)/, `可见文本不该被扫光改写：${plain}`);
		}

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("标签扫光：假主题只有 fg（拿不到具体色值）时退回静态标签，不猜颜色", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		// 只有 `fg` 的假主题（`colors` / `getColorMode` 都没有）—— 就是既有用例的形状。
		const ctx = createContext(recorder, { themeFg: (color, text) => `<${color}>${text}` });

		await agentStart({}, ctx);
		await waitFor(() => recorder.workingMessages.length >= 1, "第一条文案");
		const title = recorder.workingMessages.length;
		await delay(200);

		assert.equal(
			shadowedRunCount(recorder.workingMessages.at(-1) ?? ""),
			0,
			"拿不到具体色值时不该拼出任何真彩段",
		);
		assert.ok(recorder.workingMessages.length <= title + 1, "不排帧就不会有多余重绘");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

// =============================================================================
// 弹窗期间冻结重绘（ui_prompt_start / ui_prompt_end）
// =============================================================================

/**
 * 从一条 working message 里找出「最深那一段的第一列」（用来跟另一个标签上的位置比对）。
 * 没有影子（全部强度 0）时返回 null。
 */
function darkestColumnOf(message: string): number | null {
	const runs = [...message.matchAll(/\u001b\[38;2;(\d+);(\d+);(\d+)m([^\u001b]*)/g)];
	if (runs.length === 0) return null;
	// 越暗 = RGB 分量越小；只取标签段（跳过 spinner 与统计段：它们也带真彩）。
	let column = 0;
	let best: { column: number; luminance: number } | null = null;
	for (const run of runs) {
		const text = run[4] ?? "";
		if (!/^[A-Za-z ]+$/.test(text)) continue;
		const luminance = Number(run[1]) + Number(run[2]) + Number(run[3]);
		if (text.trim() === "") continue;
		if (best === null || luminance < best.luminance) best = { column, luminance };
		column += [...text].length;
	}
	return best?.column ?? null;
}

test("标签扫光：Thinking / Editing / Writing 不扫，Tools Calling / Reading / Working 扫（用户 2026-12-05 定）", { skip, timeout: 40_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { agentStart, shutdown } = handlersOf(extension);
		const messageUpdate = extension.handlers.get("message_update")?.[0];
		const toolStart = extension.handlers.get("tool_execution_start")?.[0];
		const toolEnd = extension.handlers.get("tool_execution_end")?.[0];
		assert.ok(messageUpdate, "应该注册了 message_update");
		assert.ok(toolStart, "应该注册了 tool_execution_start");
		assert.ok(toolEnd, "应该注册了 tool_execution_end");
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder, { themeOverride: createShadowTheme() });

		const push = async (run: () => Promise<void>, ms: number): Promise<string[]> => {
			const from = recorder.workingMessages.length;
			await run();
			await delay(ms);
			return recorder.workingMessages.slice(from);
		};

		await agentStart({}, ctx);

		// —— 排除：Thinking + 两个编辑态 —— 1s 窗口（足够影子穿过任何标签）里一帧都不该有压暗段。
		// 这些断言与相位无关：被排除时永远 0 段；没被排除时 1s 内必然出现 >0。
		for (const toolName of ["edit", "write"]) {
			const frames = await push(async () => {
				await toolStart({ toolCallId: toolName, toolName }, ctx);
			}, 1_000);
			assert.ok(frames.length > 0, `${toolName} 应该有文案`);
			for (const message of frames) {
				assert.equal(shadowedRunCount(message), 0, `${toolName} 态不该扫光，实际：${message}`);
			}
			await toolEnd({ toolCallId: toolName, toolName }, ctx);
		}

		const thinkingFrames = await push(async () => {
			await messageUpdate({ assistantMessageEvent: { type: "thinking_start" } }, ctx);
		}, 1_000);
		assert.ok(thinkingFrames.length > 0, "Thinking 应该有文案");
		for (const message of thinkingFrames) {
			assert.ok(
				message.replace(/\u001b\[[0-9;]*m/g, "").replace(/<[^>]+>/g, "").startsWith("Thinking"),
				`这一段应该是 Thinking 态：${message}`,
			);
			assert.equal(shadowedRunCount(message), 0, `Thinking 态不该扫光，实际：${message}`);
		}

		// —— 保留：Tools Calling / Reading 与 Working，必须看得到压暗段 ——
		// 判据是「至少一段压暗」：`plain` 路径产生 0 个真彩段，`shaded` 至少 1 个。
		// 窗口取 2.4s（> 一个 2s 周期），与相位无关：任何长度的标签在一趟里都会被扫到。
		await messageUpdate({ assistantMessageEvent: { type: "thinking_end" } }, ctx);
		await toolStart({ toolCallId: "bash-1", toolName: "bash" }, ctx);
		const bashFrames = await push(async () => {}, 2_400);
		assert.ok(
			bashFrames.some((message) => shadowedRunCount(message) >= 1),
			`Tools Calling 态应该扫光，实际：${JSON.stringify(bashFrames)}`,
		);
		await toolEnd({ toolCallId: "bash-1", toolName: "bash" }, ctx);

		await toolStart({ toolCallId: "read-1", toolName: "read" }, ctx);
		const readingFrames = await push(async () => {}, 1_200);
		assert.ok(
			readingFrames.some((message) => shadowedRunCount(message) >= 1),
			`Reading 态应该扫光，实际：${JSON.stringify(readingFrames)}`,
		);
		await toolEnd({ toolCallId: "read-1", toolName: "read" }, ctx);

		const workingFrames = await push(async () => {}, 1_200);
		assert.ok(
			workingFrames.some((message) => shadowedRunCount(message) >= 1),
			`Working 态应该扫光，实际：${JSON.stringify(workingFrames)}`,
		);

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("标签扫光跨状态连续：切标签时影子位置不重置到句首", { skip, timeout: 40_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { agentStart, shutdown } = handlersOf(extension);
		const toolStart = extension.handlers.get("tool_execution_start")?.[0];
		const toolEnd = extension.handlers.get("tool_execution_end")?.[0];
		assert.ok(toolStart, "应该注册了 tool_execution_start");
		assert.ok(toolEnd, "应该注册了 tool_execution_end");
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder, { themeOverride: createShadowTheme() });

		await agentStart({}, ctx);
		// 无工具态 = `Working`（7 列）。等影子扫到中段（4 列/秒 ⇒ 第 2 列约在 0.6s）。
		await waitFor(() => (darkestColumnOf(recorder.workingMessages.at(-1) ?? "") ?? 0) >= 2, "影子走到中段", 8_000);
		const columnBefore = darkestColumnOf(recorder.workingMessages.at(-1) ?? "");
		assert.ok(columnBefore !== null && columnBefore >= 2, `切换前应已有影子，实际 ${columnBefore}`);

		// 切成 `Reading`（仍在扫光名单里）。真实现用的是**回合时钟**，所以同一时刻的
		// 影子列位不变 —— 这就是用户要的「扫到一半换状态，接着从这个位置扫」。
		await toolStart({ toolCallId: "r1", toolName: "read" }, ctx);
		const afterSwitch = recorder.workingMessages.at(-1) ?? "";
		const afterPlain = afterSwitch.replace(/\u001b\[[0-9;]*m/g, "").replace(/<[^>]+>/g, "");
		assert.ok(afterPlain.startsWith("Reading"), `应该已换成 Reading 标签：${afterPlain}`);
		const columnAfter = darkestColumnOf(afterSwitch);
		assert.ok(columnAfter !== null, "换标签后影子应该还在词上");
		assert.ok(columnAfter >= columnBefore, `影子位置不能倒回去（之前 ${columnBefore}，之后 ${columnAfter}）`);

		await toolEnd({ toolCallId: "r1", toolName: "read" }, ctx);
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("弹窗开始：spinner 冻结成单帧、读秒定时器停（1.2s 内无新文案）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentSettled, shutdown } = handlersOf(extension);
		const promptStart = extension.handlers.get("ui_prompt_start")?.[0];
		assert.ok(promptStart, "应该注册了 ui_prompt_start");
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const calls: IndicatorCall[] = [];
		const ctx = createContext(recorder, { onIndicator: (o) => calls.push(o) });

		await input({ text: "跑一个长命令", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.workingMessages.length >= 1, "回合开始后的第一条文案");

		await promptStart({}, ctx);

		// 冻结帧：单帧盲文全集字符（与 ask-user-question 同字），accent 上色。
		const frozen = calls.at(-1);
		assert.ok(frozen?.frames, "弹窗开始应装冻结帧");
		assert.equal(frozen.frames.length, 1, "单帧才能停掉 Loader 的 80ms 动画定时器");
		assert.ok(frozen.frames[0].endsWith("⠿"), "冻结帧应是盲文全集字符");

		// 定时器已停：等过一个 TICK（1s）也不该有新文案。
		const countAtFreeze = recorder.workingMessages.length;
		await delay(1_200);
		assert.equal(recorder.workingMessages.length, countAtFreeze, "弹窗期间读秒定时器不该再出文案");

		await agentSettled({}, ctx);
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("弹窗结束：重装幻彩帧表、重启读秒、立即补刷一次", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentSettled, shutdown } = handlersOf(extension);
		const promptStart = extension.handlers.get("ui_prompt_start")?.[0];
		const promptEnd = extension.handlers.get("ui_prompt_end")?.[0];
		assert.ok(promptStart && promptEnd, "应该注册了 ui_prompt_start / ui_prompt_end");
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const calls: IndicatorCall[] = [];
		// 用可区分的七色主题：默认恒等主题是单色的，`spinnerPalette` 会返回 null 帧表
		// （恢复时走无参调用），测不到「重装 1330 帧幻彩」这一步。
		const theme = createMutableTheme();
		const ctx = createContext(recorder, { themeFg: theme.fg, onIndicator: (o) => calls.push(o) });

		await input({ text: "跑一个长命令", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.workingMessages.length >= 1, "回合开始后的第一条文案");

		await promptStart({}, ctx);
		await promptEnd({}, ctx);

		// 帧表重装成 1330 帧幻彩（覆盖掉单帧冻结帧）。恢复时的立即 refresh 受 lastMessage
		// 去重保护：弹窗只持续几毫秒、文案没变就不重发 —— 那是设计行为，不是 bug。
		const restored = calls.at(-1);
		assert.equal((restored?.frames as string[] | undefined)?.length, 1330, "应重装完整幻彩帧表");

		// 定时器重启：再过 1.2s 应继续出文案。
		const countAfterResume = recorder.workingMessages.length;
		await waitFor(() => recorder.workingMessages.length > countAfterResume, "恢复后读秒定时器继续走", 3_000);

		await agentSettled({}, ctx);
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("回合外的弹窗（无 agent_start）：冻结不崩、结束不起定时器", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const promptStart = extension.handlers.get("ui_prompt_start")?.[0];
		const promptEnd = extension.handlers.get("ui_prompt_end")?.[0];
		const shutdown = extension.handlers.get("session_shutdown")?.[0];
		assert.ok(promptStart && promptEnd && shutdown);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const calls: IndicatorCall[] = [];
		const ctx = createContext(recorder, { onIndicator: (o) => calls.push(o) });

		// 没有 agent_start：ctxRef 为 null、turnStartedAt 为 null。
		await promptStart({}, ctx);
		assert.equal(calls.length, 1, "仍应装一次冻结帧");
		await promptEnd({}, ctx);
		// 不该凭空起读秒定时器：等过一个 TICK 也没有文案。
		await delay(1_200);
		assert.equal(recorder.workingMessages.length, 0, "回合外不该有读秒文案");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

// ---------------------------------------------------------------------------
// watchdog 审查提示（agent_end 后阻塞窗口 → WATCHDOG_LABEL）
// ---------------------------------------------------------------------------

test("agent_end 后迟迟不 settle：文案切成 Subagent watchdog reviewing", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentEnd, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await input({ text: "short prompt", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await agentEnd({}, ctx); // watchdog 开始阻塞（模拟）

		await waitFor(
			() => recorder.workingMessages.some((m) => m.includes("Subagent watchdog reviewing")),
			"watchdog 文案出现",
		);
		// 文案就是用户指定的那一句，不带时长 / token 段
		const last = recorder.workingMessages.at(-1) as string;
		assert.equal(last.includes("tokens"), false, "watchdog 文案不该带 token 段");
		assert.equal(/\d+s\)/.test(last), false, "watchdog 文案不该带时长");

		// 回合结束：恢复默认（无参 setWorkingMessage）
		await agentSettled({}, ctx);
		assert.ok(recorder.resets >= 1, "settle 后应恢复默认文案");
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("agent_end 后立刻 settle：不显示 watchdog 文案（正常回合不误报）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentEnd, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await input({ text: "short prompt", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await agentEnd({}, ctx);
		await agentSettled({}, ctx); // 毫秒级 settle：定时器还没到点就被清掉

		await delay(WATCHDOG_DELAY_MS * 3);
		assert.equal(
			recorder.workingMessages.some((m) => m.includes("Subagent watchdog reviewing")),
			false,
			"正常回合不该出现 watchdog 文案",
		);
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("agent_before_settle 到达：复位提示（不误标 verify-loop 的 /goal 评估）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentEnd, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await input({ text: "short prompt", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await agentEnd({}, ctx);
		await waitFor(
			() => recorder.workingMessages.some((m) => m.includes("Subagent watchdog reviewing")),
			"watchdog 文案出现",
		);

		// verify-loop 的 /goal 评估发生在 agent_before_settle（watchdog 已结束）
		await agentBeforeSettle({}, ctx);
		const countAfterReset = recorder.workingMessages.length;
		await delay(WATCHDOG_DELAY_MS * 3);
		assert.equal(
			recorder.workingMessages.length,
			countAfterReset,
			"agent_before_settle 之后不该再刷 watchdog 文案",
		);
		await agentSettled({}, ctx);
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("session_before_compact 到达：复位提示（不误标自动压缩）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentEnd, beforeCompact, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await input({ text: "short prompt", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await agentEnd({}, ctx);
		await waitFor(
			() => recorder.workingMessages.some((m) => m.includes("Subagent watchdog reviewing")),
			"watchdog 文案出现",
		);

		await beforeCompact({}, ctx);
		const countAfterReset = recorder.workingMessages.length;
		await delay(WATCHDOG_DELAY_MS * 3);
		assert.equal(recorder.workingMessages.length, countAfterReset, "压缩开始后不该再刷 watchdog 文案");
		await agentSettled({}, ctx);
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("watchdog 提示显示中新回合开始：立刻复位，不残留到下一回合", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentEnd, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await input({ text: "short prompt", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await agentEnd({}, ctx);
		await waitFor(
			() => recorder.workingMessages.some((m) => m.includes("Subagent watchdog reviewing")),
			"watchdog 文案出现",
		);

		// 新回合开始（agent_start 复位）：之后不该再出现 watchdog 文案
		await agentStart({}, ctx);
		const countAfterReset = recorder.workingMessages.length;
		await delay(WATCHDOG_DELAY_MS * 3);
		assert.equal(
			recorder.workingMessages.slice(countAfterReset).some((m) => m.includes("Subagent watchdog reviewing")),
			false,
			"新回合开始后不该再有 watchdog 文案",
		);
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

/**
 * 回合结束符（`turn-marker.ts` + `agent_settled` 里的 `writeTurnMarker`）。用户 2026-10-07 定：
 * spinner 消失后留一行 `✻ <词> for <时长> · done <时刻>`，dim 色，只有正常完成的回合才写。
 *
 * 用户 2026-10-26 改：这一行从「编辑器上方的 widget」改成**会话条目**（`pi.appendEntry`），
 * 于是它留在对话流里 —— 下一回合开始不再清掉（旧用例里那条 `agent_start 清掉` 的断言
 * 就是这次需求的反面，已改写为「agent_start 不碰它」）。
 */
test("正常完成：settle 写入结束符条目（✻ 词 + 时长 + 时刻，dim 色），下一回合开始也不消失", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const entries: Array<{ customType: string; data: unknown }> = [];
		const extension = await loadExtension(workspace, createTestBus(), (customType, data) =>
			entries.push({ customType, data }),
		);
		const { agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await agentStart({}, ctx);
		await agentBeforeSettle({ outcome: "completed" }, ctx);
		await agentSettled({}, ctx);

		assert.equal(entries.length, 1, "settle 时应写一条结束符条目");
		assert.equal(entries[0]?.customType, TURN_MARKER_ENTRY_TYPE, "customType 必须是会话日志里的识别符");
		const data = entries[0]?.data as { text?: unknown };
		assert.equal(typeof data?.text, "string", "data.text 存拼好的整行文案");
		const text = data.text as string;
		assert.ok(
			TURN_MARKER_VERBS.some((verb) => text.startsWith(`✻ ${verb} for `)),
			`词必须来自词表：${text}`,
		);
		assert.match(text, /^✻ \S+ for \d+s · done \d{1,2}:\d{2} (AM|PM)$/);

		// 渲染器：单行、行首缩进一格、整行走 dim。
		const rendered = renderEntryLines(extension, TURN_MARKER_ENTRY_TYPE, data);
		assert.deepEqual(rendered, [` ${text}`], "渲染器只画一行（前导空行由 CustomEntryComponent 自带）");
		assert.deepEqual(
			entryRenderColors(extension, TURN_MARKER_ENTRY_TYPE, data),
			["dim"],
			"整行（含 ✻）走 dim 色槽（与 recap 的 `Recap:` 标签同档）",
		);

		// 下一回合开始：条目是历史，不该被清（这正是这次需求的目的）。
		const widgets: Array<{ key: string; content: unknown }> = [];
		const ctx2 = createContext(recorder, { onWidget: (key, content) => widgets.push({ key, content }) });
		await agentStart({}, ctx2);
		assert.equal(entries.length, 1, "agent_start 不该再写 / 清任何条目");
		assert.deepEqual(widgets, [], "结束符不再是 widget，agent_start 不该碰 widget 区");
		await shutdown({}, ctx2);
	} finally {
		workspace.cleanup();
	}
});

test("打断 / 报错收尾不写结束符（只有正常完成的回合才写）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const entries: Array<{ customType: string; data: unknown }> = [];
		const extension = await loadExtension(workspace, createTestBus(), (customType, data) =>
			entries.push({ customType, data }),
		);
		const { agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		for (const outcome of ["aborted", "error"] as const) {
			await agentStart({}, ctx);
			await agentBeforeSettle({ outcome }, ctx);
			await agentSettled({}, ctx);
		}
		// 连 agent_before_settle 都没到（拿不到结局）时同样不写
		await agentStart({}, ctx);
		await agentSettled({}, ctx);

		assert.equal(entries.length, 0, "非 completed 的回合不该出现结束符");
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("无 UI（print / json 模式）不写结束符，也不注册进模型上下文", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const entries: Array<{ customType: string; data: unknown }> = [];
		const extension = await loadExtension(workspace, createTestBus(), (customType, data) =>
			entries.push({ customType, data }),
		);
		const { agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);
		const headless = { ...(ctx as Record<string, unknown>), hasUI: false };

		await agentStart({}, headless);
		await agentBeforeSettle({ outcome: "completed" }, headless);
		await agentSettled({}, headless);

		// 结束符是屏幕装饰：print / json / rpc 模式写进会话只会变成垃圾。
		assert.equal(entries.length, 0, "无 UI 时不该写结束符条目");
		await shutdown({}, headless);
	} finally {
		workspace.cleanup();
	}
});

/**
 * 有子代理在跑时不写结束符（用户 2026-10-08 要求）。
 *
 * 病根：异步子代理脱离回合，主回合结束那一刻它还在后台跑，而结束符那行 `· done 8:04 AM`
 * 恰好贴在 pi-subagents 的 `async subagent · background` 块下面 —— 它断言「这轮真做完了」，
 * 但并没有。判据是 `../recap/subagents.ts` 的进程内 RPC 探测（`fleet.totalActive`）。
 */
test("还有子代理在跑：不写结束符（探测走 pi-subagents 的 RPC）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const bus = subagentBus(1);
		const entries: Array<{ customType: string; data: unknown }> = [];
		const extension = await loadExtension(workspace, bus, (customType, data) =>
			entries.push({ customType, data }),
		);
		const { agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await agentStart({}, ctx);
		await agentBeforeSettle({ outcome: "completed" }, ctx);
		await agentSettled({}, ctx);

		assert.equal(bus.requests.length, 1, "settle 时应真的问过一次「还有子代理吗」");
		assert.equal(bus.requests[0]?.method, "status", "探测走 status 方法");
		assert.equal(entries.length, 0, "子代理还在跑就不该写结束符（那行 done 此刻是假的）");
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("子代理都跑完了：照常写结束符", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		// totalActive = 0：对端在线但没活。
		const bus = subagentBus(0);
		const entries: Array<{ customType: string; data: unknown }> = [];
		const extension = await loadExtension(workspace, bus, (customType, data) =>
			entries.push({ customType, data }),
		);
		const { agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await agentStart({}, ctx);
		await agentBeforeSettle({ outcome: "completed" }, ctx);
		await agentSettled({}, ctx);

		assert.equal(bus.requests.length, 1, "问过");
		assert.equal(entries.length, 1, "没有活跃子代理时结束符照常写");
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

/**
 * 后台任务还在跑 / 终态通知尚未投递时不写结束符（2026-12-15）。
 *
 * 病根：`agent_settled` 之后后台任务的终态通知会 `triggerTurn` 再起一轮，若上一轮已经写了
 * 「· done HH:MM」，后面追加的通知与回答就把它顶进了内容流中间 —— 结束符断言的「这轮真做完了」
 * 并不成立。判据走 background-tasks 扩展的进程内 RPC 探测（与子代理探测并行）。
 */
test("还有后台任务在跑 / 通知待投递：不写结束符（探测走 background-tasks 的 RPC）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const bus = subagentBus(0, { backgroundPending: true });
		const entries: Array<{ customType: string; data: unknown }> = [];
		const extension = await loadExtension(workspace, bus, (customType, data) =>
			entries.push({ customType, data }),
		);
		const { agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await agentStart({}, ctx);
		await agentBeforeSettle({ outcome: "completed" }, ctx);
		await agentSettled({}, ctx);

		assert.equal(bus.backgroundRequests.length, 1, "settle 时应问过一次 background-tasks");
		assert.equal(entries.length, 0, "后台任务仍未收尾时不该写结束符（那行 done 此刻是假的）");
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("后台任务已收尾（pending=false）：照常写结束符", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const bus = subagentBus(0, { backgroundPending: false });
		const entries: Array<{ customType: string; data: unknown }> = [];
		const extension = await loadExtension(workspace, bus, (customType, data) =>
			entries.push({ customType, data }),
		);
		const { agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await agentStart({}, ctx);
		await agentBeforeSettle({ outcome: "completed" }, ctx);
		await agentSettled({}, ctx);

		assert.equal(bus.backgroundRequests.length, 1, "问过 background-tasks");
		assert.equal(entries.length, 1, "后台任务都收尾了，结束符照常写");
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

/**
 * fail-open（用户 2026-10-08 选的口径，与 recap / verify-loop 一致）：
 * 没装 pi-subagents（无人应答）时结束符照常出，且只等一次超时就返回 —— 不能因为探测把
 * 回合收尾卡住。pi 的事件总线没有 listenerCount，探不到对端时只能等满这一次超时。
 */
test("没装 pi-subagents：探测超时后照常写结束符，且不卡住", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const bus = subagentBus(0, { reply: false });
		const entries: Array<{ customType: string; data: unknown }> = [];
		const extension = await loadExtension(workspace, bus, (customType, data) =>
			entries.push({ customType, data }),
		);
		const { agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await agentStart({}, ctx);
		await agentBeforeSettle({ outcome: "completed" }, ctx);
		const startedAt = Date.now();
		await agentSettled({}, ctx);
		const elapsed = Date.now() - startedAt;

		assert.equal(bus.requests.length, 1, "探测发出去了（只是没人应答）");
		assert.ok(
			elapsed >= PROBE_TIMEOUT_MS - 50,
			`应等满一次探测超时（等不到对端），实际 ${elapsed}ms`,
		);
		assert.ok(elapsed < PROBE_TIMEOUT_MS * 5, `不该无限等，实际 ${elapsed}ms`);
		assert.equal(entries.length, 1, "探测不到对端 = 当作没有子代理，结束符照常写（fail-open）");
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

/**
 * 探测位置：放在 completed / startedAt 两道判断**之后**。
 *
 * 被打断 / 报错的回合本来就不写结束符，没必要为它白跑一次 RPC（更没必要让 ESC 之后多等
 * 一个超时）。
 */
test("被打断 / 报错的回合不去探测子代理（探测在 completed 判断之后）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const bus = subagentBus(0);
		const extension = await loadExtension(workspace, bus);
		const { agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		for (const outcome of ["aborted", "error"] as const) {
			await agentStart({}, ctx);
			await agentBeforeSettle({ outcome }, ctx);
			await agentSettled({}, ctx);
		}

		assert.equal(bus.requests.length, 0, "非 completed 的回合一次都不该问");
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

/**
 * 探测是异步的（最多等一个超时），这段窗口里可能已经有**新回合**起来了 —— 子代理完成会
 * `triggerTurn` 唤醒一轮、用户也可能直接发下一句。
 *
 * 旧 widget 方案在这种情况下必须放弃绘制（否则结束符会盖在活 spinner 上方）；现在写的是
 * 会话条目 —— 它属于刚结束的那一轮，就算探测回来时新回合已经开始，也应照常写进历史。
 * 这条用例钉的就是这个反转后的语义。
 */
test("探测窗口内起了新回合：结束符照常写入历史（条目不再让位给 spinner）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		// totalActive = 0（本该写），但回包推后 150ms —— 正好让新回合插进这段窗口。
		const bus = subagentBus(0, { delayMs: 150 });
		const entries: Array<{ customType: string; data: unknown }> = [];
		const extension = await loadExtension(workspace, bus, (customType, data) =>
			entries.push({ customType, data }),
		);
		const { agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await agentStart({}, ctx);
		await agentBeforeSettle({ outcome: "completed" }, ctx);
		const pending = agentSettled({}, ctx);
		// 探测发出去了才动新回合，不然测的是另一件事。
		await waitFor(() => bus.requests.length === 1, "探测发出");
		await agentStart({}, ctx); // 新回合：子代理唤醒 / 用户发了下一句
		await pending;

		assert.equal(entries.length, 1, "上一轮的结束符仍应写进历史，不能因为新回合开始就丢掉");
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

// =============================================================================
// 延续短语的摘要延续（`summary-continuation.ts` + `lastTurnSummary`）
//
// 用户 2026-10-07 定：`继续` / `ok` / `go ahead` 这类输入本身没有任务语义，那一格只显示
// 短语等于没显示。判定按**词表**（不按长度 —— 语料里 `commit and push` 出现 144 次，短
// 但是独立指令），上下文取**上一回合的摘要**，没有则退回 session 分支里上一条 user 消息。
// =============================================================================

/** 一条 user 文本消息的 session 分支条目（`previousUserPromptText` 读的形状）。 */
function userEntry(text: string): unknown {
	return { type: "message", message: { role: "user", content: [{ type: "text", text }] } };
}

/** 一条 assistant 文本消息的 session 分支条目。 */
function assistantEntry(text: string): unknown {
	return { type: "message", message: { role: "assistant", content: [{ type: "text", text }] } };
}

test("延续短语带上上一回合的摘要重算：请求里有上一任务 + 短语，摘要回来后上屏", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		// 第一回合：长提示词 → 摘要算成 → settle 时留存。
		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "第一回合的摘要请求");
		recorder.completes[0]?.resolve("优化 spinner 行尾的提示词摘要");
		await waitFor(
			() => (recorder.workingMessages.at(-1) ?? "").includes("优化 spinner 行尾的提示词摘要"),
			"第一回合的摘要上屏",
		);
		await agentBeforeSettle({ outcome: "completed" }, ctx);
		await agentSettled({}, ctx);

		// 第二回合：只敲「继续」。它宽度上放得下（不会触发宽度判定），但语义上值得压。
		await input({ text: "继续", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 2, "延续短语应该发一次融合摘要请求");

		const call = recorder.completes[1];
		assert.ok(call);
		assert.ok(call.prompt.includes("优化 spinner 行尾的提示词摘要"), "请求里要带上上一任务的摘要");
		assert.ok(call.prompt.includes("继续"), "请求里要带上这条短语");
		assert.ok(call.prompt.includes("brief follow-up"), "要说明这是上一任务的跟进");
		assert.ok(call.prompt.includes("34 display columns"), "目标列数与渲染同一份数学");

		// 等待期间先显示短语本身（与长提示词「先显示截断原文」同一套行为）。
		const before = recorder.workingMessages.at(-1) ?? "";
		assert.ok(before.includes("✦ 继续"), `摘要没回来前显示短语本身，实际 ${JSON.stringify(before)}`);

		call.resolve("继续优化提示词摘要的延续性");
		await waitFor(
			() => (recorder.workingMessages.at(-1) ?? "").includes("继续优化提示词摘要的延续性"),
			"融合后的摘要替换掉短语",
		);

		await agentBeforeSettle({ outcome: "completed" }, ctx);
		await agentSettled({}, ctx);
		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("上一回合没算摘要时退回 session 分支里上一条 user 消息（工具结果不算）", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		// 恢复的会话 / 上一轮提示词太短没算摘要：分支里有历史，但 lastTurnSummary 是空的。
		const ctx = createContext(recorder, {
			sessionBranch: [
				userEntry("把 gateway 的 qoder 重试退避从 2s 改成 5s"),
				assistantEntry("已改好。"),
				// 工具结果是 `toolResult` role，必须被跳过（否则上下文会变成工具输出）。
				{ type: "message", message: { role: "toolResult", content: [{ type: "text", text: "工具输出噪声" }] } },
			],
		});

		await input({ text: "好的", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "延续短语应该发一次融合摘要请求");

		const call = recorder.completes[0];
		assert.ok(call);
		assert.ok(call.prompt.includes("把 gateway 的 qoder 重试退避从 2s 改成 5s"), "上下文应是上一条 user 消息");
		assert.ok(!call.prompt.includes("工具输出噪声"), "工具结果不能当上下文");
		assert.ok(!call.prompt.includes("已改好。"), "assistant 的回复不是「上一任务」");
		assert.ok(call.prompt.includes("好的"), "短语本身也要在请求里");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("没有任何上下文时退回现状：短语原样显示，不发请求", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder); // 空分支 + 没有上一回合

		await input({ text: "继续", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await delay(50);

		assert.equal(recorder.completes.length, 0, "没上下文可携带就不该白花一次请求");
		assert.ok((recorder.workingMessages.at(-1) ?? "").includes("✦ 继续"), "短语原样显示（现状行为）");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("独立短指令不被误当延续：commit and push 既不融合也不请求", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		// 分支里明明有上一任务：若按长度阈值判定，这条就会被误融合成「继续上一任务」。
		const ctx = createContext(recorder, { sessionBranch: [userEntry("重构 adapter 的路由分发")] });

		for (const text of ["commit and push", "推送", "hi", "你是什么大模型"]) {
			await input({ text, source: "interactive" }, ctx);
			await agentStart({}, ctx);
			await delay(30);
			assert.equal(recorder.completes.length, 0, `${JSON.stringify(text)} 是独立指令，不该发融合请求`);
			assert.ok(
				(recorder.workingMessages.at(-1) ?? "").includes(text),
				`${JSON.stringify(text)} 应原样显示`,
			);
			await shutdown({}, ctx);
			await agentStart({}, ctx); // 复位，让下一条输入不被去重键吃掉
		}

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("换会话后不延续：session_shutdown 清掉上一任务的摘要", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "第一回合的摘要请求");
		recorder.completes[0]?.resolve("优化 spinner 行尾的提示词摘要");
		await waitFor(
			() => (recorder.workingMessages.at(-1) ?? "").includes("优化 spinner 行尾的提示词摘要"),
			"摘要上屏",
		);
		await agentBeforeSettle({ outcome: "completed" }, ctx);
		await agentSettled({}, ctx);

		// 会话被替换（/new、/resume）：新会话里的「继续」与上一会话无关。
		await shutdown({}, ctx);
		await input({ text: "继续", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await delay(50);

		assert.equal(recorder.completes.length, 1, "换会话后不该再拿旧摘要当上下文");
		assert.ok((recorder.workingMessages.at(-1) ?? "").includes("✦ 继续"), "退回短语原样显示");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("本回合摘要没算成时沿用更早那次：延续链不会因为一次失败断掉", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		// 回合 1：摘要 A 算成。
		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "回合 1 的请求");
		recorder.completes[0]?.resolve("摘要 A");
		await waitFor(() => (recorder.workingMessages.at(-1) ?? "").includes("摘要 A"), "摘要 A 上屏");
		await agentBeforeSettle({ outcome: "completed" }, ctx);
		await agentSettled({}, ctx);

		// 回合 2：请求两次都失败 → 这一回合没有摘要可留存。
		await input({ text: `${LONG_PROMPT}（第二版）`, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 2, "回合 2 的请求");
		recorder.completes[1]?.reject(new Error("boom-1"));
		await waitFor(() => recorder.completes.length === 3, "回合 2 的重试");
		recorder.completes[2]?.reject(new Error("boom-2"));
		await delay(RETRY_DELAY_MS * 2);
		await agentBeforeSettle({ outcome: "completed" }, ctx);
		await agentSettled({}, ctx);

		// 回合 3：「继续」应该延续到**摘要 A**（宁可延续更早的任务，也不清空）。
		await input({ text: "继续", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 4, "延续短语的请求");
		assert.ok(recorder.completes[3]?.prompt.includes("摘要 A"), "上下文应是更早那次的摘要 A");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});

test("被打断的回合也留存摘要：ESC 之后敲「继续」续的就是那件事", { skip, timeout: 30_000 }, async () => {
	const workspace = makeWorkspace();
	try {
		const extension = await loadExtension(workspace);
		const { input, agentStart, agentBeforeSettle, agentSettled, shutdown } = handlersOf(extension);
		const recorder: Recorder = { completes: [], workingMessages: [], resets: 0 };
		const ctx = createContext(recorder);

		await input({ text: LONG_PROMPT, source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 1, "摘要请求");
		recorder.completes[0]?.resolve("跑一遍全量测试");
		await waitFor(() => (recorder.workingMessages.at(-1) ?? "").includes("跑一遍全量测试"), "摘要上屏");

		// 用户按 ESC 打断：outcome 是 aborted，结束符不画，但摘要要留着。
		await agentBeforeSettle({ outcome: "aborted" }, ctx);
		await agentSettled({}, ctx);

		await input({ text: "go ahead", source: "interactive" }, ctx);
		await agentStart({}, ctx);
		await waitFor(() => recorder.completes.length === 2, "延续短语的请求");
		assert.ok(recorder.completes[2 - 1]?.prompt.includes("跑一遍全量测试"), "被打断那件事仍是上下文");
		assert.ok(recorder.completes[1]?.prompt.includes("go ahead"), "短语本身也在请求里");

		await shutdown({}, ctx);
	} finally {
		workspace.cleanup();
	}
});
