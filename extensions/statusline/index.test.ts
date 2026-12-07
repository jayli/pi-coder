/**
 * statusline 的接线验证：纯格式化在 `line.test.ts` / `context-estimate.test.ts` 里，
 * 这里**不 mock pi**，用 pi 自己的扩展加载器（`discoverAndLoadExtensions`）真加载 `index.ts`，
 * 抓住它塞给 `ctx.ui.setFooter` 的那个工厂，再用假 TUI / 假 footerData 渲染真实的行。
 *
 * 要钉的是「压缩后 `Ctx` 从 `?` 变成 `~x%`」这条链路：pi 在「最近一次压缩后、还没有任何响应」
 * 时返回 `percent: null`（源码注释：压缩前的 usage 不可信），statusline 用会话投影现算一个估算值
 * 顶上。这条窗口实测中位 72s / p90 464s / 最长 9.2 小时，长到足以让人以为坏掉了。
 *
 *   node --test clients/pi/extensions/statusline/index.test.ts
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const EXTENSION_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.ts");

/** 找本机 pi 的库入口（自动装的 `~/.pi/agent/npm` 里那份常是空壳，所以排在最后）。 */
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

interface FooterComponentLike {
	render(width: number): string[];
	dispose(): void;
	invalidate(): void;
}

interface Harness {
	component: FooterComponentLike;
	/** 渲染一帧并返回可见文本（去掉自造皮肤的 `slot(text)` 包装）。 */
	render(width?: number): string;
	setContextUsage(usage: { percent: number | null; contextWindow?: number } | undefined): void;
	setProjection(messages: unknown[]): void;
}

const cleanup: Array<() => void> = [];

test.after(() => {
	for (const fn of cleanup) fn();
});

async function loadHarness(): Promise<Harness> {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as {
		discoverAndLoadExtensions: (
			configuredPaths: string[],
			cwd: string,
			agentDir?: string,
			eventBus?: unknown,
		) => Promise<{ extensions: any[]; errors: Array<{ path: string; error: string }> }>;
		createEventBus: () => unknown;
	};

	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-statusline-ext-"));
	cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
	const projectDir = path.join(root, "project");
	const agentDir = path.join(root, "agent");
	fs.mkdirSync(projectDir, { recursive: true });
	fs.mkdirSync(agentDir, { recursive: true });

	const loaded = await pi.discoverAndLoadExtensions([EXTENSION_PATH], projectDir, agentDir, pi.createEventBus());
	assert.deepEqual(loaded.errors, [], "pi 的扩展加载器不应该报错");
	const extension = loaded.extensions[0];
	assert.ok(extension, "应该加载到 statusline 扩展");

	let contextUsage: { percent: number | null; contextWindow?: number } | undefined = undefined;
	let projection: unknown[] = [];
	let footerFactory: ((tui: unknown, theme: unknown, footerData: unknown) => FooterComponentLike) | undefined;

	const ctx = {
		mode: "tui",
		hasUI: true,
		cwd: projectDir,
		model: { id: "qwen3.8-flash" },
		thinkingLevel: "xhigh",
		isIdle: () => true,
		ui: {
			notify: () => {},
			setStatus: () => {},
			setFooter: (factory: typeof footerFactory) => {
				footerFactory = factory;
			},
			// 自造皮肤：颜色槽直接可见，但不是本文件要断言的东西（形态在 line.test.ts）
			theme: { fg: (_color: string, text: string) => text },
		},
		getContextUsage: () => contextUsage,
		sessionManager: {
			getSessionId: () => "test-session",
			getBranch: () => [],
			buildContextEntries: () => [],
			buildSessionProjection: () => ({ entries: [], messages: projection }),
		},
	};

	for (const handler of extension.handlers.get("session_start") ?? []) await handler({}, ctx);
	assert.ok(footerFactory, "session_start 必须挂上自己的 footer");

	const component = footerFactory(
		{ requestRender: () => {} },
		{ fg: (_color: string, text: string) => text },
		{ getGitBranch: () => "main", getExtensionStatuses: () => new Map(), onBranchChange: () => () => {} },
	);
	// footer 组件自带一个 30s 的 git 慢轮询 `setInterval`：真实 pi 里它跟着进程活，
	// 但在 `node --test` 里不喂掉就会把用例挂到超时。`dispose()` 才会清表。
	cleanup.push(() => component.dispose());

	return {
		component,
		render(width = 120) {
			// `theme.fg(color, text)` 在本测试里是恒等函数，所以行里就是可见文本
			return component.render(width).join("\n");
		},
		setContextUsage: (usage) => {
			contextUsage = usage;
		},
		setProjection: (messages) => {
			projection = messages;
		},
	};
}

// =============================================================================
// 用例
// =============================================================================

test("压缩后 pi 报 percent: null 时渲染 `~x%` 而不是 `?`", { skip }, async () => {
	const h = await loadHarness();
	h.setContextUsage({ percent: null, contextWindow: 1_000_000 });
	// 系统提示 40k 字符 + 压缩摘要 1000 个汉字 + 一段保留的用户消息 400 字符
	h.setProjection([
		{ role: "system", content: "s".repeat(40_000) },
		{ role: "compactionSummary", summary: "中".repeat(1_000) },
		{ role: "user", content: [{ type: "text", text: "u".repeat(400) }] },
	]);
	// 10000 + 1000 + 100 = 11100 / 1_000_000
	assert.match(h.render(), /\| Ctx ~1\.1% \|/);
	assert.doesNotMatch(h.render(), /Ctx \?/);
});

test("pi 自己有读数时优先用它，估算值不参与", { skip }, async () => {
	const h = await loadHarness();
	h.setContextUsage({ percent: 12.5, contextWindow: 1_000_000 });
	h.setProjection([{ role: "system", content: "s".repeat(40_000) }]);
	assert.match(h.render(), /\| Ctx 12\.5% \|/);
	assert.doesNotMatch(h.render(), /~/);
});

test("拿不到 contextWindow 或投影为空时仍退回 `?`", { skip }, async () => {
	const h = await loadHarness();
	h.setProjection([]);
	h.setContextUsage({ percent: null });
	assert.match(h.render(), /\| Ctx \? \|/);

	// 有窗口但投影为空：估算是 0 token，会显示 `~0.0%`（压缩完一条消息都没有时才可能）
	h.setContextUsage({ percent: null, contextWindow: 200_000 });
	assert.match(h.render(), /\| Ctx ~0\.0% \|/);
});

test("没有 model 时 `getContextUsage()` 返回 undefined，仍是 `?`", { skip }, async () => {
	const h = await loadHarness();
	h.setContextUsage(undefined);
	h.setProjection([{ role: "system", content: "s".repeat(40) }]);
	assert.match(h.render(), /Ctx \?/);
});

test("session_compact 会排一帧（手动 /compact 没有 agent 事件）", { skip }, async () => {
	const pi = (await import(pathToFileURL(piEntry as string).href)) as any;
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-statusline-compact-"));
	cleanup.push(() => fs.rmSync(root, { recursive: true, force: true }));
	const loaded = await pi.discoverAndLoadExtensions(
		[EXTENSION_PATH],
		path.join(root, "p"),
		path.join(root, "a"),
		pi.createEventBus(),
	);
	assert.equal(loaded.errors.length, 0);
	const handlers = loaded.extensions[0].handlers.get("session_compact") ?? [];
	assert.equal(handlers.length, 1, "必须监听 session_compact，否则估算值要等到下一次工具调用才出现");
});