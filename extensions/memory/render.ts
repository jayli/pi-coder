/**
 * memory/render.ts — 四个记忆工具调用块的**展示形态**纯逻辑层。
 *
 * 不 import pi / pi-tui —— 颜色由主题的 `fg(slot, text)` 注入、折行由 index.ts 那侧做
 * （那边才拿得到真 theme 与 `wrapTextWithAnsi`），所以 `node --test` 能直接断言结局分类、
 * 标题装饰、树前缀、预览截断这些**决定**。与 `background-tasks/render.ts`、
 * `plan-mode/render.ts` 同一套取舍：纯模块定形态，接线模块上色折行。
 *
 * ## 形态（用户 2026-09-30 定：与 bash / plan / 后台任务块同族）
 *
 * `memory_write` / `memory_read` / `memory_forget` / `memory_search` 原先走 pi 的默认工具壳：
 * 整块套 `toolSuccessBg` 底色、`Box(1, 1)` 的 paddingY 给上下各一行空行、标题只有加粗
 * 工具名、结果全文平铺（且被 pi 默认裁到 10 行）。现在统一改成树形观感：
 *
 * ```
 * • memory_write
 *   │ Updated memory "checkmark-means-task-finished-not-call-succeeded"
 *   └ (feedback). Index: 4 memories.
 * ```
 *
 * **工具块只有圆点、不打任何标记**（`checkmark-means-task-finished-not-call-succeeded`
 * 那条记忆定的界面语言）：点的颜色就是结局灯 —— 绿 = 成功、灰 = 执行中 / 没办成、
 * 红 = 真错误。`✔` / `✘` 都不画：对号在这套语言里断言「任务跑完了」，而记忆工具是
 * 一次同步读写、没有「还在跑」的后续；叉号也是同一件事说两遍（圆点已经表达结局，
 * 且「名字不合法 / 记忆不存在」是模型自己下一步就能纠正的普通分支，正文里已写了原因）。
 *
 * 几何与 plan / 后台任务块是**同一张表**：标题行从状态圆点起**顶格**（圆点是这一块的状态灯，
 * 贴着左边界块与块才分得开），正文树前面挂 **2 列**缩进（`BODY_INDENT`），于是 `•` 在列 0、
 * `│` / `└` 在列 2、正文在列 4 —— `│` 正好落在 `memory_write` 首字母 `m` 正下方。
 * 结构符 `│` / `└` 走 `dim` 槽且**自成一段 SGR**（不让后面正文的颜色透上来），正文走
 * `text` 槽（与 `exit_plan_mode` 下方正文同色）。
 *
 * ## 预览截断（保留 pi 默认壳原有的行为）
 *
 * pi 的默认结果壳把正文裁到 10 行并给一条 `... (N more lines, ctrl+o to expand)` 提示；
 * 换成 self 壳后这条裁剪会消失，所以本模块自己补回来（`PREVIEW_MAX_LINES` +
 * `previewMoreLinesHint`），否则 `memory_read` 读一条长正文、或 `memory_read` 不带 name
 * 列出几十条记忆时会平铺满屏。展开态（ctrl+o，`expanded`）不裁，与 bash / 后台任务块一致。
 * 截断按**折行之后**的视觉行数算（与树前缀同口径）。
 *
 * ## `memory_read` / `memory_write` 合并组（用户 2026-12-15 定）
 *
 * `memory_read` 与 `memory_write` 折叠态不再画单条详细块，而是把连续读 / 写单条记忆的调用
 * 各自合并成 `Memory Read` / `Memory Write` 组：标题 `• Memory Read (N memories)` /
 * `• Memory Write (N memories)`，每行一条 `1. <name>: <description>`（不折行，超宽以 `…`
 * 截断，不设行数上限）；**单成员组允许这一条折成两行**（用户 2026-12-15 定，免得单成员分组
 * 太单薄，第二行超宽才截断补 `…`）；`memory_write` 的回压 lints 紧跟在该条下面（同样单行
 * 截断）。组的分组状态/断组在 `group.ts`；行分段由 `memoryReadGroupRowSegments` /
 * `memoryReadGroupRowSegmentLines` 定。展开态（ctrl+o）仍沿用下面这套单条详细形态。
 *
 * ## `memory_read` / `memory_write` 的简化形态（用户 2026-12-14 定，展开态沿用）
 *
 * `memory_read` 读一条时（展开态），`type` 与 `modified` 不再占正文头两行，而是挪进标题右侧括号：
 *
 * ```
 * • memory_read (feedback · 2026-10-28 13:40:21)
 *   │ name: sync-to-pi-means-repo-to-install
 *   │ description: 用户两次纠正「同步到 pi」的方向与范围：repo→install，但只…
 *   └ … (28 more lines, ctrl+o to expand)
 * ```
 *
 * 正文头只留 `name:` 与 `description:`；`description` 在折叠态**固定占一行**，超宽在可见
 * 宽度处截断并补 `…`（`truncateSingleLine`），正文整段收起，末尾照旧挂
 * `… (N more lines, ctrl+o to expand)`。展开态（ctrl+o）显示完整 `description`（可折行）
 * 与正文，类型 / 时间仍只在标题里（不重复画）。
 *
 * `memory_write`（`created` / `updated`）同形：标题右侧括号同样写 `(type · 时间)`，正文头
 * 显示 `name:` + 单行 `description:`，展开态显示完整内容与回压 lints（折叠态是上面的合并组，
 * lints 紧跟组行可见）。
 *
 * 只对「读一条」与成功的写入的展开态生效。`memory_search` 的多条命中块（用户 2026-12-15 定）折叠态
 * 只留 **3 行**（`SEARCH_PREVIEW_MAX_LINES`），其余收起在 `ctrl+o` 后；`memory_read` 不带 name
 * 时的列表与失败 / declined 结果仍维持老的 10 行平铺截断。
 *
 * ## 元信息头的字段名走语法关键字色（用户 2026-10-17 定）
 *
 * `name:` / `type:` / `modified:` / `description:` 这四个**字段名**用 `syntaxKeyword` 槽
 * 渲染，冒号后的值仍是正文的 `text` 槽 —— 与 bash 命令行里选项的着色、`/theme` 预览里的
 * 关键字同一支笔。判定在 `memoryMetaKeyLength`：只对头部的**源行首行**上色，因此折行出来
 * 的续行不会被误认，正文里恰好以 `name:` 开头的行（比如讲 frontmatter 的记忆）也不受影响。
 *
 * ## 列表 / 检索命中行的字段着色（用户 2026-12-14 定）
 *
 * `memory_read` 列表行与 `memory_search` 命中标题行里，**名字走 `syntaxKeyword`**（与
 * `name:` 字段名、tool_search 正文工具名同一支笔），**括号里的类型 / 日期走 `muted`**
 * （与工具标题右侧括号同槽），描述与摘要留在 `text`：
 *
 * ```
 * - alilang-interception-detectable-by-tls-issuer (project, 2026-10-21) — 判断…
 *   ^^^^^^^^^ syntaxKeyword                         ^^^^^^^^^^^^^^^^^^^^^ muted
 * ## hit-1 (user)
 *    ^^^^^^^ syntaxKeyword      ^^^^^^ muted
 * ```
 *
 * 分段由 `memoryListEntrySegments` / `memorySearchHeadingSegments` 决定，接线模块按分段拼
 * 好 SGR **再**交给 `wrapTextWithAnsi`（它会在折行续行上重开活动色，窄终端折在字段中间也
 * 不会丢色）。只认列表行与命中标题行的形状，单句结果 / 描述 / 摘要原样返回单个 `text` 段。
 */

/** 树前缀：`│ ` = 还有下文，`└ ` = 末行。各自 2 列（box-drawing 字符 + 空格）。 */
export const TREE_PIPE = "│ ";
export const TREE_LAST = "└ ";

/**
 * 正文树的前导缩进与树形 gutter 的几何（与 plan-mode / background-tasks 同值）：
 * `•` 在列 0、`│` / `└` 在列 2、正文在列 4。
 */
export const BODY_INDENT = "  ";
export const GUTTER_WIDTH = 2;

/**
 * 非展开态下正文最多渲染的**视觉行**数（与 pi 默认壳的 `FALLBACK_PREVIEW_LINES` 同值，
 * 保持从默认壳换到 self 壳后截断行为不回归）。展开态（ctrl+o）不受此限。
 */
export const PREVIEW_MAX_LINES = 10;

/**
 * `memory_search` 命中块折叠态最多渲染的视觉行数（用户 2026-12-15 定：正文只留三行，多的就折叠）。
 * 命中块第一条一般是 `## name (type)` + description + snippet 首行；展开态（ctrl+o）不受此限。
 */
export const SEARCH_PREVIEW_MAX_LINES = 3;

/**
 * 连续 `memory_read` / `memory_write` 合并组的标题（用户 2026-12-15 定）。计数挂在右侧
 * muted 括号里：`Memory Read (4 memories)` / `Memory Write (3 memories)`。
 */
export const MEMORY_READ_GROUP_TITLE = "Memory Read";
export const MEMORY_WRITE_GROUP_TITLE = "Memory Write";

export function memoryGroupCountText(count: number): string {
	const value = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
	return value === 1 ? " (1 memory)" : ` (${value} memories)`;
}

export function memoryReadGroupCountText(count: number): string {
	return memoryGroupCountText(count);
}

export function memoryWriteGroupCountText(count: number): string {
	return memoryGroupCountText(count);
}

/**
 * 一次工具调用的**展示结局**。
 *
 * `pending` 是「结果还没到」（执行中），不由 `classifyMemoryToolOutcome` 产生 ——
 * 那个函数只在有结果时被调用。
 */
export type MemoryToolOutcome = "pending" | "success" | "declined" | "error";

/** 标题行的点能用的语义槽（三套本机皮肤与 pi 内置 dark/light 都有）。 */
export type MemoryToolSlot = "dim" | "success" | "error";

/**
 * 工具自己回的 `details.action` 里，哪些算「没办成但不是错」。
 *
 * 四个工具的每种非成功返回都带一个明确的 action：`rejected`（名字非法 / 类型非法 /
 * 缺 description 或 content）、`blocked`（本项目关了记忆）、`not_found`（读 / 删的名字
 * 不存在）。它们在 pi 眼里都是**正常返回**（`isError` 为 false），所以分类必须读 details，
 * 不能只看 isError —— 与 plan / 后台任务块同一个理由。
 */
const DECLINED_ACTIONS = new Set(["rejected", "blocked", "not_found"]);

/**
 * 把一次工具结果分类成展示结局。
 *
 * 判定顺序：**isError 优先**（真错误压过 details 里的任何字段），然后 details.action
 * 落在 `DECLINED_ACTIONS` 里算 `declined`，其余一律 `success`。
 *
 * 为什么「其余」都算成功而不是「认不出就算没成」（与 background-tasks 的 `details.ok`
 * 严格判定相反）：记忆工具的成功 action 有六种（`created` / `updated` / `list` / `read` /
 * `deleted` / `search`），逐个列白名单会在将来加一种 action 时静默变灰；而失败形态只有
 * 上面那三种、且都是扩展自己写死的字面量，列黑名单不会漏。details 缺失（历史会话里的
 * 旧形状）按成功画绿点：那一次调用确实把记忆读 / 写成了，只是没带 action 字段。
 */
export function classifyMemoryToolOutcome(isError: boolean, details: unknown): MemoryToolOutcome {
	if (isError) return "error";
	if (details !== null && typeof details === "object") {
		const record = details as { action?: unknown };
		if (typeof record.action === "string" && DECLINED_ACTIONS.has(record.action)) return "declined";
	}
	return "success";
}

/** 工具块标题行该画什么：只有点的色槽（工具块**不打任何标记**）。 */
export interface MemoryToolTitleParts {
	dotSlot: MemoryToolSlot;
}

/**
 * 标题装饰：只有圆点，**不打任何标记**（用户 2026-09-30 定，与后台任务块同一套语言）。
 *
 * 点的颜色就是结局灯：绿 = 成功（`success`）、灰 = 执行中 / 没办成（`dim`）、
 * 红 = 真错误（`error`）。
 *
 * 代价（已接受，与 background-tasks 同）：declined 与 pending 的圆点同为 `dim`，两者在
 * 标题行上不可区分 —— 但 pending 没有正文（结果未到），declined 有（`Invalid memory
 * name "../evil": …`），所以屏幕上仍分得开。也因为标题行三态同文，断言配色必须用
 * **着色主题**（plain 主题分不出来），见 `render.test.ts`。
 */
export function memoryToolTitleParts(outcome: MemoryToolOutcome): MemoryToolTitleParts {
	switch (outcome) {
		case "error":
			return { dotSlot: "error" };
		case "declined":
		case "pending":
			return { dotSlot: "dim" };
		default:
			return { dotSlot: "success" };
	}
}

/**
 * 每行的树前缀：末行 `└ `，其余 `│ `。
 *
 * 0 行返回空数组（调用方据此不画正文），1 行返回 `["└ "]`（只有一行时它就是末行）。
 * 传入的行数是**折行 + 预览截断之后**的视觉行数 —— 折行碎片与截断提示行各算独立行，
 * 否则一个折成三行的长句会在第一片就画上 `└`，看起来像树提前结束了。
 */
export function memoryResultTreePrefixes(lineCount: number): string[] {
	if (lineCount <= 0) return [];
	const prefixes: string[] = [];
	for (let index = 0; index < lineCount; index += 1) {
		prefixes.push(index === lineCount - 1 ? TREE_LAST : TREE_PIPE);
	}
	return prefixes;
}

/**
 * `memory_read` 读一条记忆时，结果文本的元信息头占几行源行（`name` / `type` / `modified` /
 * `description`），即**第一个空行之前**的那几行。
 *
 * 返回 0 表示「没有可分离的头」，调用方按老的平铺截断处理：没有空行（`not_found` 之类
 * 的单句结果）、头前面就是空行、或结果只有头没有正文（那时没有可收起的东西）。
 * 注意这里数的是**源行**，折行后的视觉行数由 `memoryPreviewRows` 接。
 */
/**
 * `memory_read` 元信息头的字段名（顺序即结果文本里的顺序）。
 *
 * 白名单而不是「任意 `xxx:` 前缀」：头是 `index.ts` 自己拼的、键集固定，限制成这四个可以
 * 避免将来别的形态（检索命中块、正文）里同形的行被顺手着色。
 */
export const MEMORY_META_KEYS = ["name", "type", "modified", "description"] as const;

export interface MemoryReadHeader {
	name?: string;
	type?: string;
	modified?: string;
	description?: string;
}

const MEMORY_META_PREFIX = new RegExp(`^(${MEMORY_META_KEYS.join("|")}):`);

/**
 * 一行元信息源行的**字段名段长度**（`name:` → 5，即 key + 冒号），0 表示这行不是字段行。
 *
 * 返回的是**字符**数而非可见宽度：调用方只拿它切字符串（`slice`），切点之后上色交给主题；
 * key 全是 ASCII，所以在这个键集上两者恰好相同。冒号后的空白不计进来 —— 让值的着色从
 * 第一个非空白字符起，空格本来也没有字形。
 */
export function memoryMetaKeyLength(line: string): number {
	const match = MEMORY_META_PREFIX.exec(line);
	return match ? match[0].length : 0;
}

export function memoryReadHeaderLineCount(lines: readonly string[]): number {
	const blank = lines.findIndex((line) => line.trim() === "");
	if (blank <= 0) return 0;
	return blank;
}

/** 从 `memory_read` 的元信息头解析四个字段（值去掉首尾空白；不认识的键忽略）。 */
export function parseMemoryReadHeader(lines: readonly string[]): MemoryReadHeader {
	const header: MemoryReadHeader = {};
	const end = memoryReadHeaderLineCount(lines);
	for (let index = 0; index < end; index += 1) {
		const line = lines[index] ?? "";
		const keyLength = memoryMetaKeyLength(line);
		if (keyLength === 0) continue;
		const key = line.slice(0, keyLength - 1) as keyof MemoryReadHeader;
		header[key] = line.slice(keyLength).trim();
	}
	return header;
}

/** 行内一个着色段：`slot` 是主题语义槽，`text` 是原样文字（含空格 / 括号等标点）。 */
export type MemoryRowSlot = "syntaxKeyword" | "muted" | "text";

export interface MemoryRowSegment {
	slot: MemoryRowSlot;
	text: string;
}

/**
 * `memory_read` 列表行（`- <name> (<type>[, <YYYY-MM-DD>]) — <description>`）的着色分段。
 *
 * - `- <name>` → `syntaxKeyword`
 * - ` (<type>[, <date>])`（含括号前的空格）→ `muted`
 * - ` — <description>` → `text`
 *
 * 不匹配列表行形状（单句结果等）时原样返回单个 `text` 段。判形状时要求行首是 `- ` 且
 * 跟着一对括号（`memory_read` 列表由扩展自己生成，描述里的同形片段不会被误认成列表行）。
 */
export function memoryListEntrySegments(line: string): MemoryRowSegment[] {
	const match = /^(- .+?) (\([^)]*\))(.*)$/.exec(line);
	if (!match) return [{ slot: "text", text: line }];
	const segments: MemoryRowSegment[] = [
		{ slot: "syntaxKeyword", text: match[1]! },
		{ slot: "muted", text: ` ${match[2]!}` },
	];
	if (match[3]) segments.push({ slot: "text", text: match[3]! });
	return segments;
}

/**
 * `memory_search` 命中块标题行（`## <name> (<type>)`）的着色分段：
 * `## <name>` → `syntaxKeyword`，` (<type>)`（含前导空格）→ `muted`。
 * 其余行（description / snippet / 空行 / 不带括号类型的文字）原样返回单个 `text` 段。
 */
export function memorySearchHeadingSegments(line: string): MemoryRowSegment[] {
	const match = /^(## .+?) (\([^)]*\))$/.exec(line);
	if (!match) return [{ slot: "text", text: line }];
	return [
		{ slot: "syntaxKeyword", text: match[1]! },
		{ slot: "muted", text: ` ${match[2]!}` },
	];
}

/** 合并组里一行的输入：序号（1 起）+ 名字 / 描述（或失败时首行兜底）。 */
export interface MemoryReadGroupRowInput {
	index: number;
	name?: string;
	description?: string;
	fallbackText?: string;
}

/**
 * 合并组里的一条 `1. <name>: <description>` 行分段（用户 2026-12-15 定：每行一条、不折行，
 * 超宽以 `…` 收尾）。
 *
 * - 序号 `1. ` → `muted`
 * - 名字 → `syntaxKeyword`
 * - `: ` → `muted`
 * - 描述 → `text`
 *
 * 放不下时优先截描述（名字保持完整）；名字本身都放不下才截整行并退回纯 `text` 段。
 * 返回的是分段，调用方按段上色 —— 宽度计算全程在纯文本上做，ANSI 不参与。
 */
export function memoryReadGroupRowSegments(
	entry: MemoryReadGroupRowInput,
	maxWidth: number,
): MemoryRowSegment[] {
	if (maxWidth <= 0) return [];
	const index = Number.isFinite(entry.index) ? Math.max(1, Math.floor(entry.index)) : 1;
	const prefix = `${index}. `;
	const name = entry.name?.trim() ?? "";
	if (name !== "") {
		const description = (entry.description ?? "").replace(/\s+/g, " ").trim();
		// 拿不到 description（失败 / 旧记录）时用结果首行兜底，免得只剩一个光名。
		const rawDescription =
			description !== "" ? description : (entry.fallbackText ?? "").replace(/\s+/g, " ").trim();
		const nameAndSep = `${prefix}${name}: `;
		const full = rawDescription === "" ? `${prefix}${name}` : `${nameAndSep}${rawDescription}`;
		if (visibleWidth(full) <= maxWidth) {
			const segments: MemoryRowSegment[] = [
				{ slot: "muted", text: prefix },
				{ slot: "syntaxKeyword", text: name },
			];
			if (rawDescription !== "") {
				segments.push({ slot: "muted", text: ": " }, { slot: "text", text: rawDescription });
			}
			return segments;
		}
		if (rawDescription !== "" && visibleWidth(nameAndSep) + 1 <= maxWidth) {
			const remaining = maxWidth - visibleWidth(nameAndSep);
			return [
				{ slot: "muted", text: prefix },
				{ slot: "syntaxKeyword", text: name },
				{ slot: "muted", text: ": " },
				{ slot: "text", text: truncateSingleLine(rawDescription, remaining) },
			];
		}
		return [{ slot: "text", text: truncateSingleLine(full, maxWidth) }];
	}
	const fallback = (entry.fallbackText ?? entry.description ?? "").replace(/\s+/g, " ").trim();
	const plain = fallback === "" ? `${prefix}(unknown)` : `${prefix}${fallback}`;
	const truncated = truncateSingleLine(plain, maxWidth);
	if (truncated.startsWith(prefix)) {
		return [
			{ slot: "muted", text: prefix },
			{ slot: "text", text: truncated.slice(prefix.length) },
		];
	}
	return [{ slot: "text", text: truncated }];
}

/** 按可见宽度把纯文本切成头 / 余两段（贪心装包，不折词）。 */
function splitByVisibleWidth(text: string, maxWidth: number): { head: string; rest: string } {
	if (maxWidth <= 0) return { head: "", rest: text };
	const chars = Array.from(text);
	let used = 0;
	let index = 0;
	for (; index < chars.length; index += 1) {
		const width = charWidth(chars[index]!);
		if (used + width > maxWidth) break;
		used += width;
	}
	return { head: chars.slice(0, index).join(""), rest: chars.slice(index).join("") };
}

/**
 * 合并组里一条记录的**多行**分段（用户 2026-12-15 定：组里只有一条记录时允许它占两行，
 * 免得单成员分组看起来太单薄；两条以上每条仍只占一行）。
 *
 * `maxLines <= 1` 与 `memoryReadGroupRowSegments` 逐字节相同。`maxLines >= 2` 时：
 *   - 单行放得下 → 仍是单行（不为了凑两行而折行）；
 *   - 放不下 → 第一行是 `序号. 名字: 描述前半`，第二行是描述续行，超过第二行才截断补 `…`；
 *   - 名字自己就占满 / 没名字的兜底形状 → 沿用单行的截断回退。
 */
export function memoryReadGroupRowSegmentLines(
	entry: MemoryReadGroupRowInput,
	maxWidth: number,
	maxLines: number = 1,
): MemoryRowSegment[][] {
	const single = memoryReadGroupRowSegments(entry, maxWidth);
	const limit = Number.isFinite(maxLines) ? Math.max(1, Math.floor(maxLines)) : 1;
	if (limit <= 1 || maxWidth <= 0) return [single];
	const index = Number.isFinite(entry.index) ? Math.max(1, Math.floor(entry.index)) : 1;
	const prefix = `${index}. `;
	const name = entry.name?.trim() ?? "";
	if (name !== "") {
		const description = (entry.description ?? "").replace(/\s+/g, " ").trim();
		const body = description !== "" ? description : (entry.fallbackText ?? "").replace(/\s+/g, " ").trim();
		const nameAndSep = `${prefix}${name}: `;
		if (body === "" || visibleWidth(nameAndSep) + visibleWidth(body) <= maxWidth) return [single];
		if (visibleWidth(nameAndSep) + 1 > maxWidth) return [single];
		const { head, rest } = splitByVisibleWidth(body, maxWidth - visibleWidth(nameAndSep));
		const first: MemoryRowSegment[] = [
			{ slot: "muted", text: prefix },
			{ slot: "syntaxKeyword", text: name },
			{ slot: "muted", text: ": " },
			{ slot: "text", text: head.trimEnd() },
		];
		const remaining = rest.trimStart();
		if (remaining === "") return [first];
		return [first, [{ slot: "text", text: truncateSingleLine(remaining, maxWidth) }]];
	}
	const fallback = (entry.fallbackText ?? entry.description ?? "").replace(/\s+/g, " ").trim();
	const plain = fallback === "" ? `${prefix}(unknown)` : `${prefix}${fallback}`;
	if (visibleWidth(plain) <= maxWidth) return [single];
	const { head, rest } = splitByVisibleWidth(plain, maxWidth);
	const first: MemoryRowSegment[] = head.startsWith(prefix)
		? [
				{ slot: "muted", text: prefix },
				{ slot: "text", text: head.slice(prefix.length).trimEnd() },
			]
		: [{ slot: "text", text: head.trimEnd() }];
	const remaining = rest.trimStart();
	if (remaining === "") return [first];
	return [first, [{ slot: "text", text: truncateSingleLine(remaining, maxWidth) }]];
}

/** `memory_read` 读一条时，元信息头之后（第一个空行之后）的正文源行。 */
export function memoryReadBodyLines(lines: readonly string[]): string[] {
	const blank = lines.findIndex((line) => line.trim() === "");
	if (blank <= 0) return [];
	return lines.slice(blank + 1);
}

/** `modified` 时间显示成 `YYYY-MM-DD HH:MM:SS`（不转时区，直接取 ISO 的前 19 字符）。 */
export function formatMemoryTime(value: string): string {
	const trimmed = value.trim();
	const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(trimmed);
	return match ? `${match[1]} ${match[2]}` : trimmed;
}

/** 标题右侧括号里的元信息：`feedback · 2026-10-28 13:40:21`，缺一项就只留另一项。 */
export function memoryTitleMetaText(meta: { type?: string; modified?: string }): string {
	const parts: string[] = [];
	const type = meta.type?.trim() ?? "";
	if (type !== "") parts.push(type);
	const modified = meta.modified?.trim() ?? "";
	if (modified !== "") parts.push(formatMemoryTime(modified));
	return parts.join(" · ");
}

/** 单个字符的可见列宽近似（CJK / 全角 2 列，与 pi-tui 折行口径对齐；本模块不 import pi-tui）。 */
function charWidth(ch: string): number {
	const code = ch.codePointAt(0) ?? 0;
	const wide =
		code >= 0x1100 &&
		(code <= 0x115f ||
			code === 0x2329 ||
			code === 0x232a ||
			(code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
			(code >= 0xac00 && code <= 0xd7a3) ||
			(code >= 0xf900 && code <= 0xfaff) ||
			(code >= 0xfe30 && code <= 0xfe6f) ||
			(code >= 0xff00 && code <= 0xff60) ||
			(code >= 0xffe0 && code <= 0xffe6) ||
			(code >= 0x20000 && code <= 0x3fffd));
	return wide ? 2 : 1;
}

/** 一段纯文本的可见宽度。 */
export function visibleWidth(text: string): number {
	let width = 0;
	for (const ch of Array.from(text)) width += charWidth(ch);
	return width;
}

/**
 * 压成**单行**并按可见宽度截断，超宽时以 `…` 收尾（`…` 算在 `maxWidth` 里）。
 *
 * 供 `description:` 行使用：折叠态固定占一行，不交给 `wrapTextWithAnsi` 折行。
 */
export function truncateSingleLine(text: string, maxWidth: number): string {
	const single = text.replace(/\s+/g, " ").trim();
	if (maxWidth <= 0) return "";
	if (visibleWidth(single) <= maxWidth) return single;
	let out = "";
	let used = 0;
	for (const ch of Array.from(single)) {
		const width = charWidth(ch);
		if (used + width > maxWidth - 1) break;
		out += ch;
		used += width;
	}
	return `${out}…`;
}

/**
 * 折叠态的可见行预算（**视觉行**）：`headRows` 是被收起正文之前的头行数（0 表示不分离头）。
 *
 * - 头分离成立（`0 < headRows < totalRows`）→ 只留头，正文整段算作被裁；头自己就超过
 *   上限（`description` 特别长）时仍按上限裁头。
 * - 其余情况 → 老的平铺截断：最多 `maxRows` 行。
 *
 * 展开态不调用本函数（那里一行都不裁）。
 */
export function memoryPreviewRows(
	totalRows: number,
	headRows: number,
	maxRows: number = PREVIEW_MAX_LINES,
): { visibleRows: number; hiddenRows: number } {
	if (totalRows <= 0) return { visibleRows: 0, hiddenRows: 0 };
	const budget = headRows > 0 && headRows < totalRows ? Math.min(headRows, maxRows) : maxRows;
	if (totalRows <= budget) return { visibleRows: totalRows, hiddenRows: 0 };
	return { visibleRows: budget, hiddenRows: totalRows - budget };
}

/**
 * 预览被裁时的提示行文案（不含树前缀与缩进，由调用方挂）。`hidden` 是被裁掉的视觉行数。
 *
 * 措辞与 pi 默认壳的 `... (N more lines, ctrl+o to expand)` 同族（`…` 用 U+2026，与
 * bash-command-collapse / background-tasks 的截断提示一致）；`ctrl+o` 是 `app.tools.expand`
 * 的默认绑定（本机 keybindings.json 未改绑它）。
 */
export function previewMoreLinesHint(hidden: number): string {
	return `… (${hidden} more line${hidden === 1 ? "" : "s"}, ctrl+o to expand)`;
}
