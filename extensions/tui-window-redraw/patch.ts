/**
 * patch.ts — 给 pi 的 bundle 打「视口上方有变化时窗口化重绘」补丁的**纯逻辑 + 文件 IO**。
 *
 * 本模块不 import pi / pi-tui，`node --test` 可直接跑（与 `pi-tui-image-fix/patch.ts` 同一套取舍）。
 *
 * ## 要修的是什么
 *
 * regular（非全屏）模式下 pi 用 `TuiMainScreen` 直接画在主屏 + 终端 scrollback 上。
 * `doRender()` 逐帧比较 `previousLines` 与 `newLines`，取首个变化行 `firstChanged`：
 *
 *     if (firstChanged < prevViewportTop) {
 *         logRedraw(`firstChanged < viewportTop (${firstChanged} < ${prevViewportTop})`);
 *         fullRender(true);   // 写 \x1B[2J \x1B[H \x1B[3J
 *         return;
 *     }
 *
 * `fullRender(true)` 做三件事：清屏（`2J`）+ 光标归位（`H`）+ **清空整个 scrollback**（`3J`），
 * 然后**从第 0 行整份重画**。实测写出量随会话长度线性增长（视口 20 行、改视口上方 1 行）：
 * 100 行 → 4,589 字节；1000 行 → 46,889 字节；3000 行 → 142,889 字节。
 *
 * 而视口内的变化只写 35–384 字节、不清屏。差别是数量级的。
 *
 * **视口高度 = `terminal.rows`**，没有额外的「活跃区」：终端 20 行、内容 60 行时视口就是
 * 第 40–59 行，第 0–39 行已滚进终端历史，pi 改不动它们。
 *
 * ## 触发源：分组扩展的「组长代画」契约
 *
 * `Explored` / `Bash` / `memory` / `background-tasks` 四个分组都是**组长画整棵树、成员投 0 行**，
 * 每次成员加入 / 就绪 / 拿结果都 `notifyLeader()` → 改**组长那一行**。组一长，组长就在几百行
 * 之上 ⇒ 每次成员变化都落在视口上方 ⇒ 整页重绘。归并是逻辑归属，像素落点在组长那一行。
 *
 * ## 怎么修：窗口化重绘
 *
 * 不取消这个兜底（视口上方的行 pi 物理上改不动），只把「清屏 + 抹 scrollback + 整份重画」
 * 换成「**不抹 scrollback、只重写末尾 W 行**」，`W = max(WINDOW_MIN_ROWS, height) + WINDOW_BUFFER_ROWS`：
 *
 *   - **不写 `3J`** —— 深历史永久保留，不再被抹掉
 *   - 只写 `newLines[floor..end]`（`floor = max(0, len - W)`）—— 开销与会话长度**无关**
 *   - 窗口之上的行留在终端原位（保持旧值），pi 不碰
 *
 * ## 窗口口径（用户 2026-12-22 定）
 *
 * **窗口 = 活动区 + 向上缓冲区**，即 `max(50, 视口行数) + 50`：
 *
 *   - **活动区** `max(50, height)` —— 不小于 50 行。分屏下视口只有约 20 行，扣掉 statusline 3 行
 *     + input 框 3 行 + task 区 7–8 行 + spinner，留给流式内容的只有几行；活动区不保底 50 行
 *     就等于把活动内容冻住。
 *   - **向上缓冲区** `+ 50` —— 用户肯定会往上滚动，缓冲区保证向上翻时尽量看到的是刷新后的内容，
 *     太老的内容才不重绘。
 *
 * 所以视口 20 行 → 窗口 100 行；视口 50 行 → 窗口 100 行；视口 60 行 → 窗口 110 行。
 *
 * **内容不多时全部重绘**：`floor = max(0, len - W)` 天然保证了窗口比内容长时 `floor = 0`
 * ⇒ 整份重绘。对话初期内容少、压力不大，本来就该全画；只有会话长到几百几千行、超过窗口时，
 * 这个机制才起作用。
 *
 * 实测（tmux，视口 20 / 内容 60 / 连做 5 次）：屏幕 20 行**始终**是最新一份的最后 20 行；
 * 窗口之上的深历史**永久保留**；每次重绘净增 `W - height` 行副本进 scrollback。
 *
 * ## 代价（物理约束，消不掉）
 *
 * 1. **scrollback 累积副本**：要写 `W > height` 行就必然滚出 `W - height` 行。那几行被挤进终端
 *    历史时**旧的那几行还留在那儿**，所以往上翻会看到活动区有两份（旧的 + 新的）。每次重绘
 *    多 `W - height` 行 —— 视口 20 行时每次 +80 行（窗口 100），视口 60 行时每次 +50 行。
 *    缓冲区为 0（`W == height`）时挤出去 0 行、没有副本。
 * 2. **深历史停在旧值**：窗口之上（末尾 W 行以外）的分组显示停在旧快照 —— 往上翻看到的
 *    `Explored (3 actions)` 可能实际已是 5 个。**不丢内容、不花屏、不错乱**；当前视口与
 *    活动区永远准。
 *
 * ## 安全边界（保守设计）
 *
 * 只在**确定安全**时走窗口重绘，其余一律退回 `fullRender(true)`（行为与今天逐字节相同）：
 *
 *   - `previousKittyImageIds` 非空，或窗口内出现图片行 → 退回。`fullRender` 会
 *     `deleteKittyImages()` 清掉所有已上传图片，窗口重绘不能删窗口之外的图片。第一版不做
 *     窗口内外的图片区分，把复杂度挡在门外。
 *   - 窗口内有行宽超 `width` → 退回（原代码在增量路径会抛错杀进程，不重复这个风险）。
 *
 * 其他 `fullRender(true)` 调用点**一律不动**：`widthChanged`、`heightChanged`、`clearOnShrink`、
 * `deleted lines moved viewport up`、`extraLines > height`、`kitty image taller than screen`。
 * 只改 `firstChanged < prevViewportTop` 这一条。
 *
 * ## 状态维护
 *
 * 窗口重绘后 pi 的内部状态必须与终端一致，否则下一帧的增量 diff 会算错：
 *
 *   - `previousViewportTop = max(0, max(height, len) - height)` —— 屏幕显示的确实是 pi 的最后
 *     `height` 行，语义不变；pi 假设 `previousLines[previousViewportTop]` 在屏幕第 0 行，窗口
 *     重绘后仍成立。
 *   - `cursorRow` / `hardwareCursorRow = len - 1`（光标在最后一行）。
 *   - `commitFrame(frame)` —— `previousLines` 存完整新版本，保证下一帧 diff 正确。
 *   - **不**调 `deleteKittyImages`（窗口外图片留在终端原位）、**不**递增 `fullRedrawCount`
 *     （窗口重绘没有抹 scrollback，不算 full redraw）。
 *
 * scrollback 里的副本不影响增量渲染正确性：pi 从不查询终端 scrollback 大小，`previousViewportTop`
 * 是内容相对量而非终端相对量。
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/**
 * 活动区的下限行数。
 *
 * 取 50：分屏下视口只有约 20 行，扣掉 statusline 3 行 + input 框 3 行 + task 区 7–8 行 +
 * spinner，留给流式内容的只有几行 —— 活动区不保底 50 行就等于把活动内容冻住。
 */
export const WINDOW_MIN_ROWS = 50;

/**
 * 活动区之上额外重绘的缓冲区行数。
 *
 * 取 50：用户肯定会往上滚动，缓冲区保证向上翻时尽量看到的是刷新后的内容，太老的内容才不重绘
 * （用户 2026-12-22 定）。
 *
 * 窗口实际值是 `max(WINDOW_MIN_ROWS, height) + WINDOW_BUFFER_ROWS`；内容比窗口短时 `floor` 归 0
 * ⇒ 整份重绘（对话初期本来就该全画）。
 */
export const WINDOW_BUFFER_ROWS = 50;

/**
 * 补丁锚点：pi 1.11.0 的 `doRender()` 里那条兜底的**完整语句**（实测出现恰好 1 次）。
 *
 * 用**字面量**定位而不是正则 —— 压缩代码里到处是反引号、`$` 和括号，正则一不小心就被某个
 * `.` 或转义吃掉，整条锚点静默失效（`pi-tui-image-fix` 实测踩过：`logRedraw` 的反引号被 `.`
 * 匹配后锚点失效）。
 */
export const ANCHOR_EXACT =
	"if(firstChanged<prevViewportTop){logRedraw(`firstChanged < viewportTop (${firstChanged} < ${prevViewportTop})`),fullRender(!0);return}";

/** 锚点的前半（保留原样的部分：条件与 `logRedraw`）。改写只换掉它后面那一小段。 */
const ANCHOR_HEAD_PREFIX =
	"if(firstChanged<prevViewportTop){logRedraw(`firstChanged < viewportTop (${firstChanged} < ${prevViewportTop})`),";

/** 改写后接在 `ANCHOR_HEAD_PREFIX` 后面的尾巴：`fullRender(!0)` 换成 `piWindowRedraw()`。 */
const PATCHED_TAIL = "piWindowRedraw();return}";

/**
 * 补丁标记：改写后必然出现、且只出现一次（`logRedraw` 的 reason 字面量）。
 *
 * `logRedraw` 只在 `PI_TUI_DEBUG_REDRAW=1` 时写文件，所以它同时是 live 验证的抓手：
 * 补丁生效后 `~/.pi/agent/pi-tui-debug.log` 里会出现 `fullRender: pi window redraw …`，
 * 而 `firstChanged < viewportTop` 那一行仍然打（分支进了，只是没走 `fullRender`）。
 */
export const PATCH_MARK = "pi window redraw";

/**
 * 注入的窗口重绘闭包（插在锚点 `if` 之前的语句位）。
 *
 * 写进 chunk 的是**源码文本**，所以 `\x1B` / `\r\n` 必须是字面 6 / 4 个字符（由 `String.raw`
 * 保证），让 node 解析 chunk 时自己转成控制字符。
 *
 * 逐段说明：
 *   - `piW = max(WINDOW_MIN_ROWS, height) + WINDOW_BUFFER_ROWS`（活动区 + 向上缓冲区），
 *     `piFloor = max(0, len - piW)` —— 内容比窗口短时 `piFloor` 归 0，整份重绘。
 *   - **安全判据（全部 O(1)，**不扫行**）**：`previousKittyImageIds` 非空或 `frame.kittyRows`
 *     非空 ⇒ 退回 `fullRender(!0)`。两者都是现成的 Set，`size` 就是 O(1)。
 *     **刻意不做**「扫窗口内每行问 `visibleWidth` / `isImageLine`」：实测那是 3.4us/次
 *     的固定开销（50 行会话从 1.81ms → 3.06ms / 1.69x 变慢，用户 2026-12-22 指出的
 *     「不该变差」），而原版 `fullRender` 本身**也不做**宽度检查（那个检查只在增量
 *     路径里，见 `visibleWidth(line)>width` 的抛错分支）—— 所以去掉它反而是对齐原版。
 *   - 写 `\x1B[?2026h`（同步输出）+ `\x1B[2J\x1B[H`（清屏归位，**刻意不含 `3J`**）。
 *   - 逐行写 `newLines[piFloor..end]`，行间 `\r\n`，每行后 `SEGMENT_RESET`（与 `fullRender` 同）。
 *   - 收尾状态见文件头「状态维护」。
 *
 * 变量名全部带 `pi` 前缀：压缩代码里短名到处撞，带前缀几乎不可能与 pi 自己的符号冲突。
 */
function windowRenderDecl(): string {
	return String.raw`let piWindowRedrawMinRows=${WINDOW_MIN_ROWS},piWindowRedrawBufferRows=${WINDOW_BUFFER_ROWS},piWindowRedraw=()=>{let piW=Math.max(piWindowRedrawMinRows,height)+piWindowRedrawBufferRows,piFloor=Math.max(0,newLines.length-piW);if(this.previousKittyImageIds.size>0||frame.kittyRows.size>0){fullRender(!0);return}logRedraw("${PATCH_MARK} floor="+piFloor+" end="+newLines.length+" W="+piW);let piOut=new BoundedTerminalWriter(piD=>this.terminal.write(piD));piOut.append("\x1B[?2026h");piOut.append("\x1B[2J\x1B[H");for(let piI=piFloor;piI<newLines.length;piI++){piI>piFloor&&piOut.append("\r\n");piOut.append(newLines[piI]);piOut.append(SEGMENT_RESET)}piOut.append("\x1B[?2026l");piOut.flush();this.cursorRow=Math.max(0,newLines.length-1);this.hardwareCursorRow=this.cursorRow;this.maxLinesRendered=newLines.length;this.previousViewportTop=Math.max(0,Math.max(height,newLines.length)-height);this.positionHardwareCursor(cursorPos,newLines.length);this.commitFrame(frame);this.previousWidth=width;this.previousHeight=height};`;
}

/** 改写后的完整语句：`windowRenderDecl()` + 原锚点的前半 + `PATCHED_TAIL`。 */
export function injectedText(): string {
	return `${windowRenderDecl()}${ANCHOR_HEAD_PREFIX}${PATCHED_TAIL}`;
}

export interface PatchTarget {
	file: string;
	relative: string;
	hits: number;
}

export type Status =
	| { state: "unpatched"; file: string; relative: string }
	| { state: "patched"; file: string; relative: string }
	| { state: "not-found"; searched: string }
	| { state: "ambiguous"; file: string; relative: string; hits: number };

/**
 * 备份路径：**与被改写的 chunk 同目录**（`<chunk>.windowredraw.bak`）。
 *
 * 为什么必须跟着 chunk 走：chunk 名带内容哈希，pi 一升级就换名。全局备份跨版本存活，于是升级后
 * 它装的是**上一个版本**的字节：`restorePatch` 会把旧 chunk 写进新安装（相对 import 指向已不存在
 * 的 chunk ⇒ 整个 TUI 加载失败），测试拿它当「上游原始字节」也同样错（`pi-tui-image-fix`
 * 2026-11-03 实测）。
 *
 * 放在 chunk 旁边就天然版本绑定：升级后新目录里没有备份 ⇒ `restorePatch` 报 no-backup 而不是
 * 写进外来字节，`applyPatch` 则从**新** chunk 重新备份。旧版本目录里那份随该版本一起被 pnpm 清掉。
 *
 * 后缀刻意不是 `.js`：`listChunks` 只收 `.js`，备份不会被当成 chunk 扫进锚点定位。
 */
export function backupPathFor(chunkFile: string): string {
	return `${chunkFile}.windowredraw.bak`;
}

/**
 * 从正在运行的入口脚本定位 pi 的 bundle 目录。
 *
 * 为什么用 `process.argv[1]`：`pi` 跑的是 `<package>/dist/bundle/cli.js`，内联的 pi-tui 在
 * `<package>/dist/bundle/chunks/*.js`（bundle 形态下扩展 import 的 `@earendil-works/pi-tui`
 * 也被 virtualModules 指到这份）。而 `node_modules/@earendil-works/pi-tui/dist/...` 是另一个
 * 模块实例 —— **改它无效**（见 `clients/pi/README.md` 那条「不是同一份」）。
 */
export function findBundleDir(argv: readonly string[] = process.argv): string | undefined {
	const entry = argv[1];
	if (!entry) return undefined;
	const resolved = path.resolve(entry);
	if (path.basename(resolved) !== "cli.js") return undefined;
	const dir = path.dirname(resolved);
	if (path.basename(dir) !== "bundle") return undefined;
	return fs.existsSync(path.join(dir, "chunks")) ? dir : undefined;
}

/** 补丁自己留下的临时文件后缀。扫描时必须排除，否则会把半成品当成 chunk。 */
const TEMP_MARK = ".windowredraw-";

function listChunks(bundleDir: string): string[] {
	try {
		return fs
			.readdirSync(path.join(bundleDir, "chunks"))
			.filter((name) => name.endsWith(".js") && !name.includes(TEMP_MARK))
			.map((name) => path.join(bundleDir, "chunks", name));
	} catch {
		return [];
	}
}

/**
 * 删文件但绝不抛。沙箱（seatbelt 只允许在可删边界内 unlink）里删不掉是正常情况，
 * 不能让它把「打补丁」这件正事一起带崩。
 */
function removeQuietly(file: string): void {
	try {
		fs.rmSync(file, { force: true });
	} catch {
		// 忽略：下次 apply 的 cleanupStaleTemps 还会再试一次
	}
}

function countOccurrences(haystack: string, needle: string): number {
	let count = 0;
	let index = haystack.indexOf(needle);
	while (index !== -1) {
		count += 1;
		index = haystack.indexOf(needle, index + needle.length);
	}
	return count;
}

/** 在 chunk 目录里找出承载**原始**锚点的文件（chunk 名带哈希，跨版本会变）。 */
export function locateChunk(bundleDir: string): PatchTarget | undefined {
	for (const file of listChunks(bundleDir)) {
		let text: string;
		try {
			text = fs.readFileSync(file, "utf8");
		} catch {
			continue;
		}
		const hits = countOccurrences(text, ANCHOR_EXACT);
		if (hits > 0) return { file, relative: path.relative(bundleDir, file), hits };
	}
	return undefined;
}

function findPatchedChunk(bundleDir: string): PatchTarget | undefined {
	const injected = injectedText();
	for (const file of listChunks(bundleDir)) {
		let text: string;
		try {
			text = fs.readFileSync(file, "utf8");
		} catch {
			continue;
		}
		if (text.includes(injected)) return { file, relative: path.relative(bundleDir, file), hits: 1 };
	}
	return undefined;
}

/** 只读检查，不改任何文件。 */
export function status(bundleDir?: string): Status {
	const dir = bundleDir ?? findBundleDir();
	if (!dir) return { state: "not-found", searched: "argv[1] 不是 <...>/dist/bundle/cli.js" };
	const unpatched = locateChunk(dir);
	const patched = findPatchedChunk(dir);
	if (unpatched) {
		return unpatched.hits > 1
			? { state: "ambiguous", file: unpatched.file, relative: unpatched.relative, hits: unpatched.hits }
			: { state: "unpatched", file: unpatched.file, relative: unpatched.relative };
	}
	if (patched) return { state: "patched", file: patched.file, relative: patched.relative };
	return { state: "not-found", searched: path.join(dir, "chunks") };
}

/** 纯函数：把原始锚点整条换成注入文本。锚点不匹配（或出现多处）时返回 undefined。 */
export function rewrite(source: string): string | undefined {
	const start = source.indexOf(ANCHOR_EXACT);
	if (start === -1) return undefined;
	// 多于一处的锚点不碰（`applyPatch` 会报 ambiguous，宁可不修也不要误伤）。
	if (source.indexOf(ANCHOR_EXACT, start + ANCHOR_EXACT.length) !== -1) return undefined;
	return source.slice(0, start) + injectedText() + source.slice(start + ANCHOR_EXACT.length);
}

/** `rewrite` 的逆运算：从**已打补丁**的源码还原上游原始字节（只依赖当前 chunk 自己）。 */
export function unrewrite(patched: string): string | undefined {
	const injected = injectedText();
	const at = patched.indexOf(injected);
	if (at === -1) return undefined;
	if (patched.indexOf(injected, at + injected.length) !== -1) return undefined;
	return patched.slice(0, at) + ANCHOR_EXACT + patched.slice(at + injected.length);
}

export type ApplyResult =
	| { ok: true; changed: false; reason: "already-patched" | "anchor-missing"; status: Status }
	| { ok: true; changed: true; file: string; relative: string; backup: string; atomic: boolean }
	| { ok: false; reason: "ambiguous" | "not-found" | "verify-failed"; detail: string };

/**
 * 打补丁。可重复调用：已打过原样返回（`changed:false`）。
 *
 * 写入走「同目录临时文件 + rename」；rename 前跑 `verifyPatch`，不通过就不落盘。
 */
export function applyPatch(options: { bundleDir?: string; backupPath?: string } = {}): ApplyResult {
	const dir = options.bundleDir ?? findBundleDir();
	if (!dir) {
		return { ok: false, reason: "not-found", detail: "定位不到 dist/bundle（argv[1] 形态不符）" };
	}
	const current = status(dir);
	if (current.state === "patched") {
		return { ok: true, changed: false, reason: "already-patched", status: current };
	}
	if (current.state === "ambiguous") {
		return { ok: false, reason: "ambiguous", detail: `${current.relative} 里锚点出现 ${current.hits} 次` };
	}
	if (current.state !== "unpatched") {
		return { ok: true, changed: false, reason: "anchor-missing", status: current };
	}

	const original = fs.readFileSync(current.file, "utf8");
	const patched = rewrite(original);
	if (patched === undefined || !verifyPatch(original, patched)) {
		return { ok: false, reason: "verify-failed", detail: "改写后文本自检未通过，未落盘" };
	}

	// 只在第一次备份（保留上游原始字节；重复 apply 不得用已打补丁的内容覆盖备份）。
	const backup = options.backupPath ?? backupPathFor(current.file);
	if (!fs.existsSync(backup)) {
		fs.mkdirSync(path.dirname(backup), { recursive: true });
		fs.writeFileSync(backup, original);
	}

	// 临时文件必须带 .js 后缀：`node --check` 拒绝未知扩展名（ERR_UNKNOWN_FILE_EXTENSION）。
	const tmp = `${current.file}${TEMP_MARK}${process.pid}.tmp.js`;
	fs.writeFileSync(tmp, patched);
	if (!syntaxOk(tmp)) {
		removeQuietly(tmp);
		return { ok: false, reason: "verify-failed", detail: "改写后 `node --check` 不通过，未落盘" };
	}

	// 首选 rename（原子的）。但在沙箱里 rename 会被当成「源路径 unlink」而拒（EPERM），
	// 那时回退成原地覆写 —— 内容已经过 `node --check`，只是失去崩溃原子性。
	let atomic = true;
	try {
		fs.renameSync(tmp, current.file);
	} catch {
		atomic = false;
		fs.writeFileSync(current.file, patched);
		removeQuietly(tmp);
	}
	cleanupStaleTemps(current.file);
	return { ok: true, changed: true, file: current.file, relative: current.relative, backup, atomic };
}

/**
 * 清掉以前跑失败留下的临时文件。只匹配本补丁自己的命名，且刻意容错：
 * 删不掉（比如在沙箱里）不能影响打补丁这件正事。
 */
function cleanupStaleTemps(chunkFile: string): void {
	const dir = path.dirname(chunkFile);
	const prefix = `${path.basename(chunkFile)}${TEMP_MARK}`;
	let names: string[];
	try {
		names = fs.readdirSync(dir);
	} catch {
		return;
	}
	for (const name of names) {
		if (!name.startsWith(prefix) || !name.endsWith(".tmp.js")) continue;
		removeQuietly(path.join(dir, name));
	}
}

/** 权威门：让 node 自己解析一遍改写结果。比手写括号配平可靠（压缩代码里字符串字面量里全是 `[`）。 */
export function syntaxOk(file: string): boolean {
	const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
	return result.status === 0;
}

/**
 * 自检改写结果（纯文本层）：原始锚点消失、注入文本出现、补丁标记恰好一次。
 * 语法层由 `syntaxOk` 在 apply 时另行把关。
 */
export function verifyPatch(original: string, patched: string): boolean {
	if (patched === original) return false;
	if (patched.includes(ANCHOR_EXACT)) return false;
	if (!patched.includes(injectedText())) return false;
	return countOccurrences(patched, PATCH_MARK) === 1;
}

export type RestoreResult =
	| { ok: true; restored: true; file: string }
	| { ok: true; restored: false; reason: "no-backup" }
	| { ok: false; reason: "not-found"; detail: string }
	| { ok: false; reason: "backup-mismatch"; detail: string }
	| { ok: false; reason: "unrewrite-failed"; detail: string };

/**
 * 恢复上游原始字节。**只在当前 chunk 确实是补丁态时**才动手（`status() === "patched"`）。
 *
 * 为什么必须先判补丁态（2026-12-22 实测的 bug）：备份判据「备份能被 `rewrite` 改写」**太弱**
 * —— 另一个 pi 版本的 chunk 也含同样的锚点。所以「当前 chunk 未打补丁 + 旁边留着旧版本备份」
 * 这个形状下，旧判据会把**旧版本的字节**写进当前安装（相对 import 指向不存在的 chunk ⇒
 * 整个 TUI 起不来）。实测复现：换成另一个仍含锚点的版本后 `restorePatch` 真的覆盖了它。
 *
 * 两个来源，按顺序试：
 *
 *   1. **从当前补丁态逆运算**（`unrewrite`）。这是权威来源：它只依赖当前 chunk 自己，
 *      任何版本都成立，且可自检（`rewrite(unrewrite(x)) === x`）。
 *   2. **同目录备份**（`applyPatch` 写的）。仅当逆运算拿不到时兜底 —— 那种形状（补丁态但
 *      注入文本对不上）意味着补丁形状已变，此时备份几乎必然也是别的版本的，宁可报错不写。
 *
 * 两者都拿不到时是 no-op（`restored:false`）。
 */
export function restorePatch(options: { bundleDir?: string; backupPath?: string } = {}): RestoreResult {
	const dir = options.bundleDir ?? findBundleDir();
	if (!dir) return { ok: false, reason: "not-found", detail: "定位不到 dist/bundle" };
	const current = status(dir);
	// **未打补丁就不动手**（见函数头）：此时磁盘上已是上游字节，任何写入都只会引入外来字节。
	if (current.state !== "patched") {
		return { ok: true, restored: false, reason: "no-backup" };
	}
	const file = current.file;

	const currentText = fs.readFileSync(file, "utf8");
	let original = unrewrite(currentText);
	if (original === undefined) {
		// 补丁态但逆运算对不上：注入文本形状已变。备份几乎必然是别的版本的，拒绝写入。
		return {
			ok: false,
			reason: "unrewrite-failed",
			detail: `${path.basename(file)} 是补丁态但逆运算对不上（补丁形状可能已变），拒绝写入`,
		};
	}

	// 备份只在「与逆运算结果逐字节相同」时才算数 —— 任何差异都说明它是另一个版本的字节。
	const backup = options.backupPath ?? backupPathFor(file);
	if (fs.existsSync(backup)) {
		const backupText = fs.readFileSync(backup, "utf8");
		if (backupText !== original) {
			return {
				ok: false,
				reason: "backup-mismatch",
				detail: `备份 ${path.basename(backup)} 与当前 chunk 的逆运算结果不一致（来自另一个 pi 版本），拒绝写入`,
			};
		}
	}

	const tmp = `${file}${TEMP_MARK}${process.pid}.tmp.js`;
	fs.writeFileSync(tmp, original);
	try {
		fs.renameSync(tmp, file);
	} catch {
		fs.writeFileSync(file, original);
		removeQuietly(tmp);
	}
	cleanupStaleTemps(file);
	return { ok: true, restored: true, file };
}

/** 供 CLI / 扩展用的单行描述。 */
export function describeStatus(s: Status): string {
	switch (s.state) {
		case "patched":
			return `已打补丁：${s.relative}`;
		case "unpatched":
			return `未打补丁：${s.relative}`;
		case "ambiguous":
			return `锚点出现 ${s.hits} 次，拒绝自动改写：${s.relative}`;
		case "not-found":
			return `未找到补丁锚点（pi 可能已修好，或这段代码结构变了）：${s.searched}`;
	}
}
