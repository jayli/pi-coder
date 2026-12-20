/**
 * terminal-title.ts — 终端标题栏里的 Prompt 摘要（Rex Terminal / Ghostty 兼容的标准 OSC 0）。
 *
 * `working-indicator` 在任务运行中通过 `ctx.ui.setTitle()` 把标题栏写成
 * `π - <目录名> - <完整 Prompt 摘要>`，任务结束 / pi 退出时恢复成 pi 自己的标题
 * `π - [<sessionName> - ]<目录名>`（与 pi 的 `updateTerminalTitle()` 逐字一致）。
 *
 * 这个模块只做纯字符串拼接，不 import pi / pi-tui：单测直接跑：
 *
 *     node --test clients/pi/extensions/working-indicator/terminal-title.test.ts
 *
 * ## 摘要口径（用户 2026-12-20 定）
 *
 * - 标题栏直接使用 statusline 第三行收到的**完整 Prompt 摘要文本**：不做按宽度的提前缩略、
 *   也不主动补 `…` —— 标题栏通常比第三行宽，缩略交给终端标题栏自己的逻辑。
 * - 只做 OSC 0 安全所需的清洗：压成单行、剥 ANSI / 控制字符（换行 / BEL / ESC 会提前结束
 *   或破坏标题序列）。
 * - 标题栏没有颜色：不带 ANSI 转义。
 *
 * ## 标题形状
 *
 * - 空闲 / 恢复：`π - <目录名>`（有 sessionName 时为 `π - <sessionName> - <目录名>`）—— 照抄 pi 的
 *   `updateTerminalTitle()`；π 前缀是 pi 的 `APP_TITLE`（本机 pi 没设 `piConfig.name`，值为 `π`）。
 * - 任务运行中：`π - <目录名> - <完整摘要>` —— 用户 2026-12-20 定「π - 目录名 - 摘要」，运行中
 *   的标题里不掺 sessionName。
 */

/** pi 的默认应用标题前缀（`APP_TITLE` 在本机未设 `piConfig.name` 时的值）。 */
export const PI_APP_TITLE = "π";

/** 标题段间分隔符（与 pi 自己拼标题用的 `" - "` 一致）。 */
const TITLE_SEPARATOR = " - ";

/**
 * ANSI / VT 转义序列（CSI / OSC / 双字符转义）：标题走 OSC 0 纯文本，带 ESC 会被 pi 的
 * `setTitle` 换成空格或让序列提前结束 —— 必须剥掉。
 */
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/** 把路径末尾的斜杠去掉（`/a/b/` → `/a/b`；根路径保持 `/`）。 */
function stripTrailingSlash(value: string): string {
	let out = value;
	while (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1);
	return out;
}

/** 目录名（`path.basename` 同义，不依赖 node:path 以便单测直接跑）。 */
function basename(value: string): string {
	const clean = stripTrailingSlash(value);
	if (clean === "") return "";
	if (clean === "/") return "/";
	const slash = clean.lastIndexOf("/");
	return slash === -1 ? clean : clean.slice(slash + 1);
}

/**
 * pi 自己的标题：`π - [<sessionName> - ]<cwd 的 basename>`。
 * 与 pi 的 `updateTerminalTitle()` 逐字一致 —— 任务结束 / pi 退出时就写回这个。
 */
export function piBaseTitle(cwd: string, sessionName?: string): string {
	const dir = basename(cwd);
	const name = sessionName?.trim();
	if (name && name !== "") {
		return `${PI_APP_TITLE}${TITLE_SEPARATOR}${name}${TITLE_SEPARATOR}${dir}`;
	}
	return `${PI_APP_TITLE}${TITLE_SEPARATOR}${dir}`;
}

/** 压平成单行（摘要来源可能带换行 / 控制字符；OSC 0 里 BEL / ESC 会提前结束序列）。 */
function singleLine(text: string): string {
	return text
		.replace(ANSI_RE, "")
		.replace(/[\u0000-\u001f\u007f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

export interface TerminalTitleOptions {
	/** 当前工作目录（`ctx.cwd`）；只取 basename 进标题。 */
	cwd: string;
	/** 会话显示名（`ctx.sessionManager.getSessionName()`）；只用在恢复的 pi 原标题里。 */
	sessionName?: string;
	/** 当前 Prompt 摘要 / 原文；空串（或纯空白）表示空闲态，返回 pi 原标题。 */
	prompt: string;
}

/**
 * 组装标题栏文本：运行中（prompt 非空）`π - <目录名> - <完整摘要>`，否则 pi 原标题
 * （含 sessionName）。摘要只做单行 / ANSI / 控制字符清洗，不按宽度截断、也不主动补 `…`。
 */
export function formatTerminalTitle(options: TerminalTitleOptions): string {
	const base = piBaseTitle(options.cwd, options.sessionName);
	const prompt = singleLine(options.prompt);
	if (prompt === "") return base;
	const dir = basename(options.cwd);
	return `${PI_APP_TITLE}${TITLE_SEPARATOR}${dir}${TITLE_SEPARATOR}${prompt}`;
}
