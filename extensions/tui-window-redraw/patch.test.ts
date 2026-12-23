/**
 * patch.test.ts — `patch.ts` 的回归测试。
 *
 * 三层：
 *   1. **纯文本层**：锚点识别、幂等、锚点缺失时是 no-op、备份不被覆盖、restore 还原、
 *      锚点多处时拒绝、unrewrite 往返。全用临时目录 + 假 chunk 文件，不碰真安装。
 *   2. **真实安装**：装了 pi 才有意义；锚点找不到（上游改了这段代码）就 skip —— 那是
 *      环境状况，不是回归。
 *   3. **行为层**：拿真实 pi-tui 的 `TuiMainScreen` 驱动真 chunk，钉住窗口口径
 *      （`W = max(50, height) + 50`）、不再出现 `\x1B[3J`、写出量与会话长度无关、
 *      内容不足时整份重绘、图片场景仍回退整屏重画、视口内变化不受影响。
 *      真 chunk 在「锚点不存在」时同样 skip。
 *
 * 运行：`node --test clients/pi/extensions/tui-window-redraw/patch.test.ts`
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import {
	ANCHOR_EXACT,
	PATCH_MARK,
	WINDOW_BUFFER_ROWS,
	WINDOW_MIN_ROWS,
	applyPatch,
	backupPathFor,
	injectedText,
	locateChunk,
	restorePatch,
	rewrite,
	status,
	unrewrite,
	verifyPatch,
} from "./patch.ts";

// ---------------------------------------------------------------------------
// 假 chunk：形状与 pi 的真实压缩代码一致，只保留补丁锚点那一段
// ---------------------------------------------------------------------------

/** 假 chunk 里的锚点语句（与真 chunk 逐字相同的字面量）。 */
const FAKE_ANCHOR = ANCHOR_EXACT;

function makeFakeBundle(root: string, source = `var x=1;function r(){${FAKE_ANCHOR}}\n`): string {
	const bundle = path.join(root, "dist", "bundle");
	const chunks = path.join(bundle, "chunks");
	fs.mkdirSync(chunks, { recursive: true });
	fs.writeFileSync(path.join(bundle, "cli.js"), "#!/usr/bin/env node\n");
	fs.writeFileSync(path.join(chunks, "chunk-AAAAAAAA.js"), source);
	fs.writeFileSync(path.join(chunks, "chunk-BBBBBBBB.js"), "var other=1;\n");
	return bundle;
}

function tmpRoot(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), "tui-window-redraw-"));
}

// ---------------------------------------------------------------------------
// 1. 纯文本层
// ---------------------------------------------------------------------------

test("rewrite: 把整条兜底换成窗口重绘，原 logRedraw 保留", () => {
	const source = `var x=1;function r(){${FAKE_ANCHOR}}\n`;
	const out = rewrite(source);
	assert.ok(out, "锚点存在时必须能改写");
	assert.equal(out!.includes(ANCHOR_EXACT), false, "原始锚点必须消失");
	assert.ok(out!.includes(injectedText()), "注入文本必须出现");
	assert.ok(out!.includes(PATCH_MARK), "应写入补丁标记");
	// 原 `logRedraw` 那句必须原样保留 —— 分支仍然进，只是不再走 fullRender
	assert.ok(
		out!.includes("if(firstChanged<prevViewportTop){logRedraw(`firstChanged < viewportTop"),
		"条件与 logRedraw 必须保留",
	);
});

test("rewrite: 窗口算式是 max(活动区下限, 视口) + 缓冲区", () => {
	const injected = injectedText();
	assert.ok(
		injected.includes(
			`piW=Math.max(piWindowRedrawMinRows,height)+piWindowRedrawBufferRows`,
		),
		"窗口必须是 max(WINDOW_MIN_ROWS, height) + WINDOW_BUFFER_ROWS",
	);
	assert.ok(injected.includes(`piWindowRedrawMinRows=${WINDOW_MIN_ROWS}`), "活动区下限常量");
	assert.ok(injected.includes(`piWindowRedrawBufferRows=${WINDOW_BUFFER_ROWS}`), "缓冲区常量");
	assert.ok(injected.includes("piFloor=Math.max(0,newLines.length-piW)"), "floor 必须夹在 0 以上");
});

test("rewrite: 锚点不存在时返回 undefined（上游改了这段代码就什么都不做）", () => {
	assert.equal(rewrite("var x=1;"), undefined);
	assert.equal(rewrite("if(firstChanged<prevViewportTop){fullRender(!0)}"), undefined);
});

test("rewrite: 锚点出现两次时拒绝改写（ambiguous）", () => {
	const source = `function a(){${FAKE_ANCHOR}}function b(){${FAKE_ANCHOR}}`;
	assert.equal(rewrite(source), undefined, "多处锚点必须拒绝");
});

test("verifyPatch: 拒绝没改/改错/标记重复的结果", () => {
	const source = `var x=1;function r(){${FAKE_ANCHOR}}\n`;
	const good = rewrite(source)!;
	assert.equal(verifyPatch(source, good), true);
	assert.equal(verifyPatch(source, source), false, "没改过不算通过");
	assert.equal(verifyPatch(source, source.replace("prevViewportTop", "prevViewportTopX")), false);
	assert.equal(verifyPatch(source, good + good), false, "标记重复不算通过");
});

test("unrewrite: rewrite 的逆运算，往返还原", () => {
	const source = `var x=1;function r(){${FAKE_ANCHOR}}\n`;
	const patched = rewrite(source)!;
	assert.equal(unrewrite(patched), source, "改写后再逆运算必须逐字还原");
	assert.equal(unrewrite(source), undefined, "未打补丁的源码没有注入文本，返回 undefined");
	assert.equal(unrewrite(patched + patched), undefined, "注入文本重复时拒绝还原");
});

test("applyPatch: 打补丁 + 幂等 + 备份只写一次", () => {
	const root = tmpRoot();
	const bundle = makeFakeBundle(root);
	const backup = path.join(root, "backup.bak");
	const original = fs.readFileSync(path.join(bundle, "chunks", "chunk-AAAAAAAA.js"), "utf8");

	const first = applyPatch({ bundleDir: bundle, backupPath: backup });
	assert.equal(first.ok, true);
	assert.equal(first.changed, true);
	assert.equal(fs.readFileSync(backup, "utf8"), original, "备份必须是上游原始字节");

	const patchedText = fs.readFileSync(path.join(bundle, "chunks", "chunk-AAAAAAAA.js"), "utf8");
	assert.notEqual(patchedText, original);

	// 第二次：识别成已打补丁，不动文件、不覆盖备份
	const second = applyPatch({ bundleDir: bundle, backupPath: backup });
	assert.equal(second.ok, true);
	assert.equal(second.changed, false);
	assert.equal(second.reason, "already-patched");
	assert.equal(fs.readFileSync(path.join(bundle, "chunks", "chunk-AAAAAAAA.js"), "utf8"), patchedText);
	assert.equal(fs.readFileSync(backup, "utf8"), original, "备份不能被已打补丁的内容覆盖");

	const st = status(bundle);
	assert.equal(st.state, "patched");
	assert.ok(st.state === "patched" && st.relative.endsWith("chunk-AAAAAAAA.js"));
});

test("applyPatch: 锚点缺失时 no-op，不写文件、不留备份", () => {
	const root = tmpRoot();
	const bundle = makeFakeBundle(root, "var nothing=1;\n");
	const backup = path.join(root, "backup.bak");
	const result = applyPatch({ bundleDir: bundle, backupPath: backup });
	assert.equal(result.ok, true);
	assert.equal(result.changed, false);
	assert.equal(result.reason, "anchor-missing");
	assert.equal(fs.existsSync(backup), false);
	assert.equal(fs.readFileSync(path.join(bundle, "chunks", "chunk-AAAAAAAA.js"), "utf8"), "var nothing=1;\n");
});

test("applyPatch: 锚点出现两次时拒绝改写（ambiguous）", () => {
	const root = tmpRoot();
	const bundle = makeFakeBundle(root, `function a(){${FAKE_ANCHOR}}function b(){${FAKE_ANCHOR}}\n`);
	const result = applyPatch({ bundleDir: bundle, backupPath: path.join(root, "b.bak") });
	assert.equal(result.ok, false);
	assert.equal(result.reason, "ambiguous");
});

test("restorePatch: 用备份还上游原始字节；未打补丁时是 no-op", () => {
	const root = tmpRoot();
	const bundle = makeFakeBundle(root);
	const backup = path.join(root, "backup.bak");
	const original = fs.readFileSync(path.join(bundle, "chunks", "chunk-AAAAAAAA.js"), "utf8");

	const before = restorePatch({ bundleDir: bundle, backupPath: backup });
	assert.deepEqual({ ok: before.ok, restored: before.restored }, { ok: true, restored: false });

	applyPatch({ bundleDir: bundle, backupPath: backup });
	assert.notEqual(fs.readFileSync(path.join(bundle, "chunks", "chunk-AAAAAAAA.js"), "utf8"), original);

	const restored = restorePatch({ bundleDir: bundle, backupPath: backup });
	assert.equal(restored.ok, true);
	assert.equal(restored.restored, true);
	assert.equal(fs.readFileSync(path.join(bundle, "chunks", "chunk-AAAAAAAA.js"), "utf8"), original);
	assert.equal(status(bundle).state, "unpatched");
});

test("restorePatch: 未打补丁时绝不写入（旁边留着旧版本备份也不行）", () => {
	const root = tmpRoot();
	const bundle = makeFakeBundle(root);
	const chunk = path.join(bundle, "chunks", "chunk-AAAAAAAA.js");
	const original = fs.readFileSync(chunk, "utf8");

	// 先打一次补丁把备份写出来，然后模拟「升级后当前 chunk 是新版本、旁边还留着旧版本备份」
	applyPatch({ bundleDir: bundle });
	fs.rmSync(backupPathFor(chunk), { force: true });
	applyPatch({ bundleDir: bundle });
	assert.equal(status(bundle).state, "patched");
	fs.writeFileSync(chunk, original); // 当前 chunk 回到未打补丁（另一个版本的形状）
	assert.equal(status(bundle).state, "unpatched");

	const result = restorePatch({ bundleDir: bundle });
	assert.deepEqual({ ok: result.ok, restored: result.restored }, { ok: true, restored: false });
	assert.equal(fs.readFileSync(chunk, "utf8"), original, "未打补丁时不得写入任何字节");
});

test("restorePatch: 备份与当前 chunk 逆运算结果不一致时拒绝写入（来自另一个 pi 版本）", () => {
	const root = tmpRoot();
	const bundle = makeFakeBundle(root);
	const chunk = path.join(bundle, "chunks", "chunk-AAAAAAAA.js");
	const original = fs.readFileSync(chunk, "utf8");

	applyPatch({ bundleDir: bundle });
	assert.equal(status(bundle).state, "patched");
	// 把备份换成另一个版本的字节（同含锚点，但内容不同）
	fs.writeFileSync(backupPathFor(chunk), `var OTHER=1;function r(){${FAKE_ANCHOR}}\n`);

	const result = restorePatch({ bundleDir: bundle });
	assert.equal(result.ok, false);
	assert.equal(result.reason, "backup-mismatch");
	assert.notEqual(fs.readFileSync(chunk, "utf8"), original, "拒绝写入时不得动 chunk");
	assert.equal(status(bundle).state, "patched", "chunk 应保持补丁态");
});

test("restorePatch: 已打补丁但旁边没备份时，靠 unrewrite 逆运算还原（升级后自愈那份的形状）", () => {
	const root = tmpRoot();
	const bundle = makeFakeBundle(root);
	const chunk = path.join(bundle, "chunks", "chunk-AAAAAAAA.js");
	const original = fs.readFileSync(chunk, "utf8");

	applyPatch({ bundleDir: bundle });
	assert.equal(status(bundle).state, "patched");
	fs.rmSync(backupPathFor(chunk), { force: true });

	const restored = restorePatch({ bundleDir: bundle });
	assert.equal(restored.ok, true, `应能还原：${JSON.stringify(restored)}`);
	assert.equal(restored.ok === true && restored.restored, true);
	assert.equal(fs.readFileSync(chunk, "utf8"), original, "逆运算结果必须与上游原始字节逐字相同");
	assert.equal(status(bundle).state, "unpatched");
});

test("locateChunk: 按内容找，不按文件名（chunk 名带哈希、跨版本会变）", () => {
	const root = tmpRoot();
	const bundle = makeFakeBundle(root);
	const target = locateChunk(bundle);
	assert.ok(target);
	assert.ok(target!.file.endsWith("chunk-AAAAAAAA.js"));
	assert.equal(target!.hits, 1);
});

test("备份与 chunk 同目录：跨版本不串台（升级后旧备份不得用于 restore）", () => {
	const root = tmpRoot();
	const bundle = makeFakeBundle(root);
	const chunk = path.join(bundle, "chunks", "chunk-AAAAAAAA.js");
	const original = fs.readFileSync(chunk, "utf8");

	// 备份落在 chunk 旁边（而不是全局单文件）—— pi 升级换 chunk 名时备份天然跟着换。
	assert.equal(backupPathFor(chunk), `${chunk}.windowredraw.bak`);

	applyPatch({ bundleDir: bundle });
	assert.equal(fs.existsSync(backupPathFor(chunk)), true);

	// 模拟升级：当前 chunk 换成另一个仍含锚点的版本，旁边留着旧版本备份。
	const otherVersion = `var OTHER_VERSION=1;function r(){${FAKE_ANCHOR}}\n`;
	fs.writeFileSync(chunk, otherVersion);
	assert.equal(status(bundle).state, "unpatched");

	const result = restorePatch({ bundleDir: bundle });
	assert.deepEqual(
		{ ok: result.ok, restored: result.restored },
		{ ok: true, restored: false },
		"未打补丁时必须是 no-op，绝不能用旧版本备份覆盖当前 chunk",
	);
	assert.equal(fs.readFileSync(chunk, "utf8"), otherVersion, "chunk 必须逐字节不变");

	// 正常形状仍能还原
	fs.writeFileSync(chunk, original);
	applyPatch({ bundleDir: bundle });
	assert.equal(status(bundle).state, "patched");
	const ok = restorePatch({ bundleDir: bundle });
	assert.equal(ok.ok, true);
	assert.equal(fs.readFileSync(chunk, "utf8"), original);
});

// ---------------------------------------------------------------------------
// 2/3. 真实安装：装了 pi 才跑，锚点不存在就 skip（环境状况，不是回归）
// ---------------------------------------------------------------------------

/**
 * 找本机真实的 pi bundle。`PI_TUI_WINDOW_REDRAW_BUNDLE` 可直接指向 `dist/bundle`；
 * 否则扫 pnpm 的全局虚拟仓（`<root>/<hash>/node_modules/@earendil-works/...`）。
 */
function realBundleDir(): string | undefined {
	const direct = process.env.PI_TUI_WINDOW_REDRAW_BUNDLE;
	if (direct && fs.existsSync(path.join(direct, "chunks"))) return direct;
	const roots = [
		path.join(os.homedir(), "Library/pnpm/global/v11"),
		path.join(os.homedir(), ".local/share/pnpm/global/5"),
	];
	for (const root of roots) {
		let entries: string[];
		try {
			entries = fs.readdirSync(root);
		} catch {
			continue;
		}
		const scopes = [path.join(root, "@earendil-works")].concat(
			entries.map((e) => path.join(root, e, "node_modules", "@earendil-works")),
		);
		for (const scope of scopes) {
			let names: string[];
			try {
				names = fs.readdirSync(scope);
			} catch {
				continue;
			}
			for (const name of names) {
				if (!name.startsWith("pi-coding-agent")) continue;
				const dir = path.join(scope, name, "dist", "bundle");
				if (fs.existsSync(path.join(dir, "chunks"))) return dir;
			}
		}
	}
	return undefined;
}

const realBundle = realBundleDir();
// 已打过补丁的安装里 `locateChunk` 只认**原始**锚点（找不到），所以经 `status()` 解析目标 chunk。
const realStatus = realBundle ? status(realBundle) : undefined;
const realAnchor =
	realStatus && (realStatus.state === "unpatched" || realStatus.state === "patched")
		? { file: realStatus.file, relative: realStatus.relative, hits: 1 }
		: undefined;
const hasReal = Boolean(realAnchor);
const skipReal = hasReal ? false : "本机 pi 的 bundle 里没有补丁锚点（上游可能已修，或版本结构变了）";

/** 取上游原始字节：从**当前** chunk 自己取，不碰任何备份文件（备份可能跨版本）。 */
function pristineSource(): string | undefined {
	const st = status(realBundle!);
	if (st.state === "unpatched") return fs.readFileSync(st.file, "utf8");
	if (st.state === "patched") return unrewrite(fs.readFileSync(st.file, "utf8"));
	return undefined;
}

test("真实 pi：rewrite 后的 chunk 能过 node --check，且不再含原始锚点", { skip: skipReal }, () => {
	const source = pristineSource();
	if (source === undefined) return;
	const out = rewrite(source);
	assert.ok(out, "真实 chunk 里应能找到锚点");
	assert.equal(verifyPatch(source, out!), true);
	const dir = tmpRoot();
	const file = path.join(dir, "chunk-check.js");
	fs.writeFileSync(file, out!);
	const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
	assert.equal(result.status, 0, `改写结果必须有合法语法：${result.stderr}`);
});

/** 把真实 chunks 复制到临时目录、只替换目标 chunk，然后 import 它的 `TuiMainScreen`。 */
async function loadPatchedTui(): Promise<{ TuiMainScreen: new (t: unknown) => any } | undefined> {
	const source = pristineSource();
	if (source === undefined) return undefined;
	const root = tmpRoot();
	const workChunks = path.join(root, "chunks");
	fs.cpSync(path.join(realBundle!, "chunks"), workChunks, { recursive: true });
	const chunkFile = path.join(workChunks, path.basename(realAnchor!.file));
	fs.writeFileSync(chunkFile, rewrite(source)!);
	return await import("file://" + chunkFile + "?test=" + Date.now());
}

function makeTui(TuiMainScreen: new (t: unknown) => any, rows: number) {
	const written: string[] = [];
	const terminal = {
		columns: 120,
		rows,
		write(d: string) {
			written.push(d);
		},
		start() {},
		stop() {},
		hideCursor() {},
		showCursor() {},
		restoreOnExit() {},
	};
	const tui = new TuiMainScreen(terminal);
	const lines: string[] = [];
	// **必须返回新数组**：pi 的 `prepareFrame` 拿 `rawLines[i] === previousRawLines[i]` 复用旧行，
	// 而 `previousRawLines` 就是上一次 `render()` 的返回值 —— 返回同一引用会让两者恒等，
	// 于是任何原地改动都检测不到（实测 0 字节输出，测试假通过）。
	tui.addChild({ render: () => [...lines], invalidate() {} });
	return { tui, lines, written, out: () => written.join("") };
}

test("真实 pi：视口上方变化后窗口重绘，不抹 scrollback、写出量与窗口同宽", { skip: skipReal }, async () => {
	const mod = await loadPatchedTui();
	if (!mod) return;
	const { TuiMainScreen } = mod;

	// 窗口 = max(50, 视口) + 50；内容不足窗口时整份重绘
	for (const [height, total] of [
		[20, 60],
		[20, 300],
		[20, 3000],
		[50, 3000],
		[60, 3000],
		[80, 3000],
	]) {
		const window = Math.max(WINDOW_MIN_ROWS, height) + WINDOW_BUFFER_ROWS;
		const expectRows = Math.min(total, window);

		const { tui, lines, written, out } = makeTui(TuiMainScreen, height);
		for (let i = 0; i < total; i++) lines.push(`line-${i}  some typical content here`);
		tui.doRender();
		written.length = 0;

		lines[2] = "CHANGED"; // 视口上方的行
		tui.doRender();
		const text = out();

		assert.equal(text.includes("\x1b[3J"), false, `h=${height} n=${total}: 不应抹 scrollback`);
		const rows = (text.match(/\r\n/g) || []).length + 1;
		assert.equal(rows, expectRows, `h=${height} n=${total}: 应写 ${expectRows} 行（窗口 ${window}）`);
		// `PATCH_MARK` 是 `logRedraw` 的 reason 参数，只在 PI_TUI_DEBUG_REDRAW=1 时写日志文件，
		// **不进终端字节流** —— 所以这里查不到它是对的（live 验证靠日志文件，不靠字节）。
		assert.equal(text.includes(PATCH_MARK), false, "补丁标记不该出现在终端字节里");
	}
});

test("真实 pi：写出量与会话长度无关（3000 行不再整份重画）", { skip: skipReal }, async () => {
	const mod = await loadPatchedTui();
	if (!mod) return;
	const { TuiMainScreen } = mod;

	const measure = (total: number) => {
		const { tui, lines, written, out } = makeTui(TuiMainScreen, 20);
		for (let i = 0; i < total; i++) lines.push(`line-${i}  some typical content here`);
		tui.doRender();
		written.length = 0;
		lines[2] = "CHANGED";
		tui.doRender();
		return out().length;
	};

	const small = measure(300);
	const huge = measure(3000);
	// 窗口固定 100 行：300 与 3000 行写出量应几乎相同（差值只是行号位数）
	assert.ok(
		huge < small * 1.5,
		`写出量应与会话长度无关：300 行=${small} 字节，3000 行=${huge} 字节`,
	);
	// 而原版 3000 行要写 142KB 量级
	assert.ok(huge < 20_000, `3000 行写出量应远小于整份重画（实测 ${huge} 字节）`);
});

test("真实 pi：内容不足窗口时整份重绘（对话初期不该丢内容）", { skip: skipReal }, async () => {
	const mod = await loadPatchedTui();
	if (!mod) return;
	const { TuiMainScreen } = mod;

	const height = 20;
	const window = Math.max(WINDOW_MIN_ROWS, height) + WINDOW_BUFFER_ROWS;
	const total = window - 20; // 明显短于窗口
	const { tui, lines, written, out } = makeTui(TuiMainScreen, height);
	for (let i = 0; i < total; i++) lines.push(`line-${i}`);
	tui.doRender();
	written.length = 0;
	lines[1] = "CHANGED";
	tui.doRender();
	const rows = (out().match(/\r\n/g) || []).length + 1;
	assert.equal(rows, total, `内容 ${total} 行 < 窗口 ${window} ⇒ 应整份重绘`);
});

test("真实 pi：视口内变化 / 尾部追加不受影响（仍走增量，0 次 fullRender）", { skip: skipReal }, async () => {
	const mod = await loadPatchedTui();
	if (!mod) return;
	const { TuiMainScreen } = mod;

	const { tui, lines, written, out } = makeTui(TuiMainScreen, 20);
	for (let i = 0; i < 60; i++) lines.push(`line-${i}`);
	tui.doRender();
	written.length = 0;
	const before = tui.fullRedraws;

	lines[55] = "CHANGED-IN-VIEWPORT"; // 视口内
	tui.doRender();
	assert.equal(tui.fullRedraws - before, 0, "视口内变化不应 fullRender");
	assert.equal(out().includes("\x1b[3J"), false);
	assert.equal(out().includes(PATCH_MARK), false, "视口内变化不该走窗口重绘分支");

	written.length = 0;
	lines.push("APPENDED"); // 尾部追加
	tui.doRender();
	assert.equal(tui.fullRedraws - before, 0, "尾部追加不应 fullRender");
	assert.equal(out().includes("\x1b[3J"), false);
});

test("真实 pi：窗口内有 kitty 图片时回退整屏重绘（保守边界）", { skip: skipReal }, async () => {
	const mod = await loadPatchedTui();
	if (!mod) return;
	const { TuiMainScreen } = mod;

	const kittyLine = "\x1b_Ga=T,f=100,q=2,C=1,c=48,r=2,i=9;AAAA\x1b\\";
	const { tui, lines, written, out } = makeTui(TuiMainScreen, 20);
	for (let i = 0; i < 60; i++) lines.push(`line-${i}`);
	tui.doRender();
	written.length = 0;
	const before = tui.fullRedraws;

	// 视口上方变化 + 窗口内出现图片行 ⇒ 必须回退 fullRender（图片删除序列不能省）
	lines[2] = "CHANGED";
	lines.push(kittyLine, "");
	tui.doRender();
	assert.equal(tui.fullRedraws - before, 1, "窗口内有图片时必须回退 fullRender");
	assert.ok(out().includes("\x1b[3J"), "回退时才出现 3J");
});

test("真实 pi：超宽行不扫描、不做宽度检查（对齐原版 fullRender）", { skip: skipReal }, async () => {
	const mod = await loadPatchedTui();
	if (!mod) return;
	const { TuiMainScreen } = mod;

	const { tui, lines, written, out } = makeTui(TuiMainScreen, 20);
	for (let i = 0; i < 60; i++) lines.push(`line-${i}`);
	tui.doRender();
	written.length = 0;
	const before = tui.fullRedraws;

	lines[2] = "CHANGED";
	lines.push("X".repeat(500)); // 超宽行
	tui.doRender();
	// 原版 `fullRender` 也不做宽度检查（那个抛错分支只在**增量**路径里）—— 所以窗口重绘
	// 跟它一样直接写，不扫行。扫行是 3.4us/次的固定开销，正是 50 行会话变慢的来源。
	assert.equal(tui.fullRedraws - before, 0, "超宽行不应触发 fullRender（原版 fullRender 也不检）");
	assert.equal(out().includes("\x1b[3J"), false, "不应抹 scrollback");
	assert.ok(out().includes(PATCH_MARK) === false, "补丁标记不进终端字节");
});

test("真实 pi：长会话上窗口重绘比原版快（性能回归）", { skip: skipReal }, async () => {
	const patchedMod = await loadPatchedTui();
	if (!patchedMod) return;
	// 同时载入**未打补丁**的原版：同一台机器、同一份代码，只差补丁。
	const pristineDir = tmpRoot();
	const pristineChunks = path.join(pristineDir, "chunks");
	fs.cpSync(path.join(realBundle!, "chunks"), pristineChunks, { recursive: true });
	const pristineFile = path.join(pristineChunks, path.basename(realAnchor!.file));
	fs.writeFileSync(pristineFile, pristineSource()!);
	const pristineMod = await import("file://" + pristineFile + "?p=" + Date.now());

	const bench = (TuiMainScreen: new (t: unknown) => any, total: number, rounds: number): number => {
		const { tui, lines } = makeTui(TuiMainScreen, 30);
		for (let i = 0; i < total; i++) lines.push(`line-${i}  some typical content here padding text`);
		tui.doRender();
		lines[2] = "warm"; tui.doRender();
		const t0 = process.hrtime.bigint();
		for (let k = 0; k < rounds; k++) { lines[2] = "CHANGED-" + k; tui.doRender(); }
		return Number(process.hrtime.bigint() - t0) / 1e6;
	};

	// 短会话（内容 < 窗口）：两边都写全部行，耗时应相当（不能因为多扫一遍而变慢）。
	const shortOld = bench(pristineMod.TuiMainScreen, 50, 200);
	const shortNew = bench(patchedMod.TuiMainScreen, 50, 200);
	// 短会话下补丁不可能变慢很多；阈值宽松（含测量噪声）。
	// 2026-12-22 实测：加全窗口扫描时是 1.69–2.16x 变慢，去掉后回到 ~1.0x。
	assert.ok(
		shortNew < shortOld * 1.6,
		`短会话不应变慢很多：原版 ${shortOld.toFixed(1)}ms，补丁 ${shortNew.toFixed(1)}ms`,
	);

	// 长会话（内容 >> 窗口）：补丁只写窗口，原版写整份，差距随长度拉大。
	const longOld = bench(pristineMod.TuiMainScreen, 3000, 200);
	const longNew = bench(patchedMod.TuiMainScreen, 3000, 200);
	assert.ok(
		longNew < longOld * 0.7,
		`长会话上补丁应明显更快：原版 ${longOld.toFixed(1)}ms，补丁 ${longNew.toFixed(1)}ms`,
	);
});

test("真实 pi：补丁后状态一致（下一帧 diff 正确，不重复重绘）", { skip: skipReal }, async () => {
	const mod = await loadPatchedTui();
	if (!mod) return;
	const { TuiMainScreen } = mod;

	const { tui, lines, written } = makeTui(TuiMainScreen, 20);
	for (let i = 0; i < 3000; i++) lines.push(`line-${i}  some typical content here`);
	tui.doRender();
	written.length = 0;

	lines[2] = "CHANGED";
	tui.doRender();
	written.length = 0;

	// 同一份内容再渲一次：previousLines 已是完整新版本 ⇒ 不应有输出
	tui.doRender();
	assert.equal(written.length, 0, "窗口重绘后同一帧再渲应无输出（previousLines 已同步）");

	// 尾部追加仍走增量（说明 previousViewportTop 与终端一致）
	written.length = 0;
	lines.push("APPENDED");
	tui.doRender();
	const text = written.join("");
	assert.equal(text.includes("\x1b[3J"), false, "追加不应抹 scrollback");
	assert.ok(text.includes("APPENDED"), "追加的行必须画出来");
});

test("真实 pi：连续多次上方变化不累积 fullRedraws", { skip: skipReal }, async () => {
	const mod = await loadPatchedTui();
	if (!mod) return;
	const { TuiMainScreen } = mod;

	const { tui, lines, out } = makeTui(TuiMainScreen, 20);
	for (let i = 0; i < 3000; i++) lines.push(`line-${i}  some typical content here`);
	tui.doRender();
	const before = tui.fullRedraws;

	// 模拟「组长树在视口上方长高」连做 10 次
	for (let k = 0; k < 10; k++) {
		lines.splice(3, 0, `MEMBER-${k}`);
		tui.doRender();
		assert.equal(out().includes("\x1b[3J"), false, `第 ${k + 1} 次不应抹 scrollback`);
	}
	assert.equal(tui.fullRedraws - before, 0, "10 次上方变化都不应触发 fullRender");
});
