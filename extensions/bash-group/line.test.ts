/**
 * bash-group / line —— 命令行渲染回调的契约与纯文本兜底。
 *
 * 不加载 pi 的部分（`commandOf` / `plainBashLine` / 单例往返）能 `node --test` 直跑；
 * 真回调那条在文件末尾，需要本机 pi（找不到就带信息 skip）。
 *
 * Run with:  node --test clients/pi/extensions/bash-group/line.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
	commandOf,
	getBashLineRenderer,
	plainBashLine,
	registerBashLineRenderer,
	renderBashBody,
	resetBashLineRendererForTesting,
} from "./line.ts";

test("commandOf 只认非空字符串", () => {
	assert.equal(commandOf({ command: "ls" }), "ls");
	assert.equal(commandOf({ command: "" }), undefined);
	assert.equal(commandOf({ command: "   " }), undefined);
	assert.equal(commandOf({}), undefined);
	assert.equal(commandOf(null), undefined);
	assert.equal(commandOf(undefined), undefined);
	assert.equal(commandOf({ command: 42 }), undefined);
});

test("plainBashLine 单行命令", () => {
	assert.equal(plainBashLine("ls -la", 80), "Run ls -la");
});

test("plainBashLine 多行命令只取首行", () => {
	assert.equal(plainBashLine("echo a\necho b", 80), "Run echo a");
});

test("plainBashLine 超宽时行尾换成 …（宽度不超预算）", () => {
	const line = plainBashLine("x".repeat(200), 20)!;
	assert.equal(line.endsWith("…"), true);
	// 预算 20 列，`Run ` 占 4 列，所以正文最多 16 列
	assert.equal(line.length <= 20, true);
});

test("plainBashLine 空命令返回 undefined", () => {
	assert.equal(plainBashLine("", 80), undefined);
	assert.equal(plainBashLine("   ", 80), undefined);
});

test("回调注册 / 读取 / 重置（globalThis 单例）", () => {
	resetBashLineRendererForTesting();
	assert.equal(getBashLineRenderer(), undefined);
	const fn = () => "sentinel";
	registerBashLineRenderer(fn);
	assert.equal(getBashLineRenderer(), fn);
	resetBashLineRendererForTesting();
	assert.equal(getBashLineRenderer(), undefined);
});

test("单例挂在 globalThis 的 symbol 上（跨模块实例可见）", () => {
	resetBashLineRendererForTesting();
	const fn = () => "shared";
	registerBashLineRenderer(fn);
	const host = globalThis as unknown as Record<symbol, unknown>;
	assert.equal(host[Symbol.for("pi-bash-group:line-renderer")], fn);
	resetBashLineRendererForTesting();
});

test("renderBashBody：有回调时用回调，没有时退纯文本", () => {
	resetBashLineRendererForTesting();
	const theme = {
		fg: (slot: string, text: string) => `\x1b[${slot}]${text}\x1b[39m`,
	};
	assert.equal(
		renderBashBody(theme, { command: "npm test" }, 80),
		`  \x1b[dim]└ \x1b[39mRun npm test`,
	);

	registerBashLineRenderer((_args, width) => `HIT-${width}`);
	assert.equal(renderBashBody(theme, { command: "npm test" }, 80), `  \x1b[dim]└ \x1b[39mHIT-76`);
	resetBashLineRendererForTesting();
});

test("renderBashBody：回调返回 undefined 时退纯文本", () => {
	resetBashLineRendererForTesting();
	const theme = { fg: (_slot: string, text: string) => text };
	registerBashLineRenderer(() => undefined);
	assert.equal(renderBashBody(theme, { command: "npm test" }, 80), "  └ Run npm test");
	resetBashLineRendererForTesting();
});

test("renderBashBody：空命令 / 非字符串 command 返回空串", () => {
	const theme = { fg: (_slot: string, text: string) => text };
	assert.equal(renderBashBody(theme, { command: "" }, 80), "");
	assert.equal(renderBashBody(theme, { command: 42 }, 80), "");
	assert.equal(renderBashBody(theme, {}, 80), "");
});

test("renderBashBody：宽度预算要先扣掉左缩进与 └ ", () => {
	resetBashLineRendererForTesting();
	const theme = { fg: (_slot: string, text: string) => text };
	registerBashLineRenderer((_args, width) => `W${width}`);
	assert.equal(renderBashBody(theme, { command: "x" }, 40), "  └ W36");
	resetBashLineRendererForTesting();
});

test("renderBashBody：极窄终端也不产生负预算", () => {
	resetBashLineRendererForTesting();
	const theme = { fg: (_slot: string, text: string) => text };
	registerBashLineRenderer((_args, width) => `W${width}`);
	assert.equal(renderBashBody(theme, { command: "x" }, 2).endsWith("W1"), true);
	resetBashLineRendererForTesting();
});

// ── 真回调：需要本机 pi（找不到就 skip）──────────────────────────────────────
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT_DIR = path.join(HERE, "..");
const SKIP = "找不到本机 pi 的库入口（装过 pi 才有）";

/** 与 explored-group / bash-command-collapse 的渲染测试同一套查找。 */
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

test("真回调：bash-command-collapse 加载后能画出带 Run / timeout / 高亮的行", { skip }, async () => {
	// 只加载 bash 扩展（它注册回调），不加载别的事件接线。
	const pi = (await import(pathToFileURL(piEntry!).href)) as unknown as {
		discoverAndLoadExtensions: (
			paths: string[],
			cwd: string,
			agentDir?: string,
			eventBus?: unknown,
		) => Promise<{ errors: Array<{ path: string; error: string }> }>;
		createEventBus: () => unknown;
		initTheme: (name?: string, interactive?: boolean) => void;
	};
	pi.initTheme("pi-coder-1337", false);
	resetBashLineRendererForTesting();
	const loaded = await pi.discoverAndLoadExtensions(
		[path.join(EXT_DIR, "bash-command-collapse.ts")],
		process.cwd(),
		undefined,
		pi.createEventBus(),
	);
	assert.deepEqual(loaded.errors, [], "扩展加载不该有错误");

	const renderer = getBashLineRenderer();
	assert.notEqual(renderer, undefined, "bash-command-collapse 应当注册命令行回调");

	/** 剥真 SGR（`\x1b[数字;m`）与假 theme 的槽名形式（`\x1b[槽名]`）。 */
	const plainText = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\[[a-zA-Z]+\]/g, "");

	const theme = { fg: (slot: string, text: string) => `\x1b[${slot}]${text}\x1b[39m`, bold: (t: string) => `\x1b[1m${t}\x1b[22m` };
	const line = renderer!({ command: "git commit -m x", timeout: 30 }, 80, theme)!;
	assert.equal(typeof line, "string");
	// `Run` **不加粗**（用户 2026-12-13 定：分组正文是组头下方的摘要行），但仍带 toolTitle 色。
	assert.equal(line.includes("\x1b[1m"), false, "分组正文行不该有任何粗体");
	assert.equal(plainText(line).startsWith("Run "), true, `应当以 Run 起头：${JSON.stringify(plainText(line).slice(0, 12))}`);
	assert.equal(line.includes("(timeout 30s)"), true);
	// 语法高亮生效：命令名走 syntaxFunction。
	assert.equal(line.includes("\x1b[syntaxFunction]"), true, "命令名应当走 syntaxFunction 上色");
	assert.equal(line.includes("git"), true);

	// 超宽要折成一行 + 行尾 `…`。
	const long = renderer!({ command: "echo " + "x".repeat(300) }, 40, theme)!;
	assert.equal(long.split("\n").length, 1, "必须只有一行");
	const plain = plainText(long);
	assert.equal(plain.endsWith("…"), true, `超宽行尾必须是 …，实际 ${JSON.stringify(plain.slice(-10))}`);
	assert.equal(plain.startsWith("Run echo "), true, `开头仍是 Run + 命令名，实际 ${JSON.stringify(plain.slice(0, 20))}`);

	// 配色收口（用户 2026-12-13 定「避免颜色过于五颜六色太花」）：路径与字符串都走正文前景色 `fg`。
	const used: string[] = [];
	const spyTheme = {
		fg: (slot: string, text: string) => {
			used.push(slot);
			return `\x1b[${slot}]${text}\x1b[39m`;
		},
		bold: (t: string) => `\x1b[1m${t}\x1b[22m`,
	};
	const colored = renderer!({ command: `cd /Users/example/project && node --test "a b.test.ts"` }, 200, spyTheme)!;
	assert.ok(colored, "该画出内容");
	assert.equal(used.includes("syntaxString"), false, `路径/字符串不该再用 syntaxString：${JSON.stringify(used)}`);
	// 正文色的**主题槽**名是 `text`（`fg` 只是 vars 里的变量名，`theme.fg("fg", …)` 会抛
	// `Unknown theme color: fg` —— 真机实测踩过）。假 theme 在这里骗不了人，因为
	// 下面这条断言就是盯着槽名的。
	assert.equal(used.includes("text"), true, `路径/字符串应走正文色 text：${JSON.stringify(used)}`);
	assert.equal(used.includes("fg"), false, `不该出现 fg（它不是合法槽名）：${JSON.stringify(used)}`);

	// 空命令不画
	assert.equal(renderer!({ command: "" }, 80, theme), undefined);
});
