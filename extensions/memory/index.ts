/**
 * memory — pi 的类 CC auto-memory 扩展（方案 C：索引 + 正文，索引机械派生）。
 *
 * 设计：docs/superpowers/specs/2026-09-26-pi-memory-design.md
 *
 * 存储布局（per-project，CC 式 slug）：
 *
 *   ~/.pi/agent/memory/<project-slug>/
 *   ├── MEMORY.md        索引，扩展机械生成（模型不手写，永不忘更新）
 *   ├── <name>.md        一条记忆一个文件，CC 兼容 frontmatter
 *   └── .disabled        存在即关闭本项目记忆（/memory 切换）
 *
 * 注入：before_agent_start 改 systemPromptOptions.sections.memory ——
 * 纪律文本 + 索引。section 进 system message、随 transcript 重放、压缩后存活；
 * 索引只在写入时变化，字节天然稳定，不需要 pi-memory 的快照机制。
 *
 * 与 pi-memory@0.4.2（日志+便签范式）的关键差异见设计文档末尾对照表。
 *
 * 开关：PI_MEMORY=off 整体关闭；PI_MEMORY_DIR 覆盖记忆根（测试隔离）。
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { Type } from "typebox";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";

import { buildMemoryContext } from "./context.ts";
import {
	lintDescription,
	lintFile,
	lintIndex,
	type MemoryLint,
} from "./lint.ts";
import {
	BODY_INDENT,
	GUTTER_WIDTH,
	MEMORY_READ_GROUP_TITLE,
	MEMORY_WRITE_GROUP_TITLE,
	PREVIEW_MAX_LINES,
	SEARCH_PREVIEW_MAX_LINES,
	TREE_PIPE,
	classifyMemoryToolOutcome,
	memoryGroupCountText,
	memoryListEntrySegments,
	memoryPreviewRows,
	memoryReadBodyLines,
	memoryReadGroupRowSegmentLines,
	memoryReadGroupRowSegments,
	memoryReadHeaderLineCount,
	memorySearchHeadingSegments,
	memoryMetaKeyLength,
	memoryResultTreePrefixes,
	memoryTitleMetaText,
	memoryToolTitleParts,
	parseMemoryReadHeader,
	previewMoreLinesHint,
	truncateSingleLine,
	type MemoryRowSegment,
	type MemoryToolOutcome,
} from "./render.ts";
import {
	arm,
	groupDotSlot,
	groupOfMember,
	hydrateFromHistory,
	isArmed,
	isGroupLeader,
	membersOf,
	memoryArgName,
	type MemoryGroupKind,
	noteToolCall,
	noteUserMessage,
	registerMember,
	replayMessage,
	resetGroups,
	setMemberInvalidate,
	setMemberResult,
	type MemoryGroupDotSlot,
	type MemoryReadMember,
} from "./group.ts";
import {
	DISABLED_MARKER,
	INDEX_FILENAME,
	MEMORY_TYPES,
	type MemoryEntry,
	type MemoryType,
	buildIndex,
	findProjectRoot,
	isValidMemoryName,
	loadMemories,
	resolveMemoryDir,
	searchMemories,
	serializeMemoryFile,
} from "./store.ts";

const SECTION_NAME = "memory";
const SEARCH_SNIPPET_CHARS = 240;
function isDisabled(dir: string): boolean {
	try {
		fs.statSync(path.join(dir, DISABLED_MARKER));
		return true;
	} catch {
		return false;
	}
}

function setDisabled(dir: string, disabled: boolean): void {
	const marker = path.join(dir, DISABLED_MARKER);
	if (disabled) {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(marker, new Date().toISOString(), "utf-8");
	} else {
		try {
			fs.unlinkSync(marker);
		} catch {
			// 本来就没有，忽略
		}
	}
}

/** 原子写：临时文件 + rename（同目录，POSIX 原子）。目录不存在时先建（首次写入）。 */
function writeFileAtomic(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
	fs.writeFileSync(tmp, content, "utf-8");
	fs.renameSync(tmp, filePath);
}

/**
 * 从全部正文文件重建索引；内容没变不落盘（保持 mtime / 缓存稳定）。
 *
 * 排序固定为 `modified` 降序（与 CC 同口径）：索引超限时丢的是**最旧**的那条。
 * 写入磁盘的 `MEMORY.md` 与注入用的索引必须同序，否则两边看到的条目集合会不一致。
 */
function rebuildIndex(dir: string): {
	droppedCount: number;
	totalCount: number;
	sizeBytes: number;
	lineCount: number;
} {
	const entries = loadMemories(dir, "modified");
	const index = buildIndex(entries);
	const indexPath = path.join(dir, INDEX_FILENAME);
	let current = "";
	try {
		current = fs.readFileSync(indexPath, "utf-8");
	} catch {
		current = "";
	}
	if (current !== index.content) {
		fs.mkdirSync(dir, { recursive: true });
		writeFileAtomic(indexPath, index.content);
	}
	return {
		droppedCount: index.droppedCount,
		totalCount: index.totalCount,
		// 回压必须拿**重建后的真实体积**判闸：旧值/估算值会在超限那一刻漏报。
		sizeBytes: Buffer.byteLength(index.content, "utf-8"),
		lineCount: index.content.split("\n").length - 1,
	};
}

/** 回压文案拼到工具结果末尾（空行分隔）。无命中时原文不动。 */
function withLints(text: string, lints: MemoryLint[]): string {
	if (lints.length === 0) return text;
	return [text, ...lints.map((lint) => lint.text)].join("\n\n");
}

/** 读一个记忆正文；不存在返回 undefined。 */
function readMemory(dir: string, name: string): MemoryEntry | undefined {
	return loadMemories(dir).find((entry) => entry.name === name);
}

function textResult(text: string, details: Record<string, unknown>) {
	return { content: [{ type: "text" as const, text }], details };
}

// =============================================================================
// 展示形态：四个工具共用的 self 壳 + 树形标题/正文（形态决定见 render.ts 文件头）
// =============================================================================

/** pi 传给 renderCall / renderResult 的渲染上下文（跨帧同一个 state 对象）。 */
interface MemoryToolRenderContext {
	state?: {
		outcome?: MemoryToolOutcome;
		titleMeta?: string;
		/** 未 armed 时的单成员组形态本地状态。 */
		groupName?: string;
		groupDescription?: string;
		groupFallback?: string;
		groupOutcome?: MemoryToolOutcome;
		groupLints?: string[];
		groupReady?: boolean;
	};
	isPartial: boolean;
	isError: boolean;
	args?: unknown;
	toolCallId?: string;
	invalidate?: () => void;
	expanded?: boolean;
	/** 参数是否已吐完（pi 只在实时流的 `message_end` 里调 `setArgsComplete()`）。 */
	argsComplete?: boolean;
	/** 工具是否已开始执行（已开始执行 ⇒ 参数必然已齐）。 */
	executionStarted?: boolean;
}

/** 结果块里的文本正文（其余块类型这四个工具不会产生）。 */
interface MemoryToolResultLike {
	content?: ReadonlyArray<{ type?: string; text?: string }>;
	details?: unknown;
}

/** 把结果里的所有 text 块拼成全文（按块顺序，块之间换行）。 */
function memoryResultText(result: MemoryToolResultLike): string {
	const blocks = Array.isArray(result.content) ? result.content : [];
	return blocks
		.filter((block) => block?.type === "text" && typeof block.text === "string")
		.map((block) => block.text as string)
		.join("\n");
}

/** 被折叠 / 被接管时一行都不画的组件。 */
const EMPTY_TOOL_COMPONENT = {
	render(): string[] {
		return [];
	},
	invalidate(): void {},
};

function memoryFirstNonEmptyLine(text: string): string | undefined {
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (trimmed !== "") return trimmed;
	}
	return undefined;
}

function localGroupDotSlot(context: MemoryToolRenderContext): MemoryGroupDotSlot {
	const outcome: MemoryToolOutcome =
		context.state?.groupOutcome ?? (context.isPartial ? "pending" : context.isError ? "error" : "declined");
	return memoryToolTitleParts(outcome).dotSlot;
}

/** 从 `memory_write` 结果里取回压警告行（details.lints 优先，旧形状从首行之后取）。 */
function extractWriteLints(details: Record<string, unknown>, sourceLines: readonly string[]): string[] {
	const lints: string[] = [];
	if (Array.isArray(details.lints)) {
		for (const lint of details.lints) {
			const text = lint && typeof lint === "object" ? (lint as { text?: unknown }).text : undefined;
			if (typeof text === "string") lints.push(...text.split("\n"));
		}
	}
	if (lints.length === 0 && sourceLines.length > 1) {
		const rest = sourceLines.slice(1).join("\n").trim();
		if (rest !== "") lints.push(...rest.split("\n"));
	}
	return lints;
}

/**
 * 画合并组的组头 + 已就绪成员行（`memory_read` / `memory_write` 共用，用户 2026-12-15 定）。
 *
 * 每行一条、不折行：行文本先按可见宽度截断补 `…`（`memoryReadGroupRowSegmentLines`），
 * 再按段上色 —— 宽度算法不碰 ANSI。全部成员逐行列出，不设行数上限；`memory_write` 的回压
 * 警告（lints）紧跟在该条下面，同样单行截断 —— 警告不能藏在 ctrl+o 里。
 *
 * **组里只有一条记录时允许它占两行**（用户 2026-12-15 定：单成员分组太单薄）；两条以上
 * 每条仍只占一行。
 */
function renderMemoryGroupLines(
	theme: Theme,
	width: number,
	members: readonly MemoryReadMember[],
	dotSlot: MemoryGroupDotSlot,
	titleText: string,
): string[] {
	const title =
		`${theme.fg(dotSlot, "\u2022")} ${theme.fg("toolTitle", theme.bold(titleText))}` +
		theme.fg("muted", memoryGroupCountText(members.length));
	const lines = wrapTextWithAnsi(title, Math.max(1, width || 80));
	const bodyWidth = Math.max(1, (width || 80) - BODY_INDENT.length - GUTTER_WIDTH);
	const ready = members
		.map((member, index) => ({ member, position: index + 1 }))
		.filter((entry) => entry.member.ready);
	if (ready.length === 0) return lines;
	// 只有一条记录时放行两行（组里成员数，不是已就绪数：成员一登记就定下组的大小）。
	const rowMaxLines = members.length === 1 ? 2 : 1;
	const bodies: string[] = [];
	for (const entry of ready) {
		const segmentLines = memoryReadGroupRowSegmentLines(
			{
				index: entry.position,
				name: entry.member.name,
				description: entry.member.description,
				fallbackText: entry.member.fallbackText,
			},
			bodyWidth,
			rowMaxLines,
		);
		for (const segments of segmentLines) {
			bodies.push(segments.map((segment) => theme.fg(segment.slot, segment.text)).join(""));
		}
		for (const lint of entry.member.lints ?? []) {
			bodies.push(theme.fg("text", truncateSingleLine(lint, bodyWidth)));
		}
	}
	const prefixes = memoryResultTreePrefixes(bodies.length);
	bodies.forEach((body, rowIndex) => {
		lines.push(BODY_INDENT + theme.fg("dim", prefixes[rowIndex] ?? TREE_PIPE) + body);
	});
	return lines;
}

function createGroupTree(
	context: MemoryToolRenderContext,
	theme: Theme,
	grouped: boolean,
	kind: MemoryGroupKind,
) {
	const titleText = kind === "read" ? MEMORY_READ_GROUP_TITLE : MEMORY_WRITE_GROUP_TITLE;
	return {
		render(width: number): string[] {
			if (grouped) {
				const group = groupOfMember(context.toolCallId);
				if (!group || !isGroupLeader(context.toolCallId)) return [];
				return renderMemoryGroupLines(theme, width, membersOf(group), groupDotSlot(group), titleText);
			}
			const argName = memoryArgName(context.args);
			const localMember: MemoryReadMember = {
				id: "local",
				kind,
				name: context.state?.groupName ?? (argName !== "" ? argName : undefined),
				description: context.state?.groupDescription,
				fallbackText: context.state?.groupFallback,
				outcome: context.state?.groupOutcome,
				lints: context.state?.groupLints,
				ready: context.state?.groupReady === true,
			};
			return renderMemoryGroupLines(theme, width, [localMember], localGroupDotSlot(context), titleText);
		},
		invalidate() {},
	};
}

/**
 * 这一帧是不是「参数还在流」—— 是的话 `memory_read` / `memory_write` 块一行都不画。
 *
 * 用户 2026-12-22 报：流式期间 pi 用半截 args（多半还是 `{}`）先调一次 `renderCall`，旧实现
 * 看到没有 `name` 就退回 base 渲染器，于是屏幕上先冒出一个孤零零的 `• memory_read` /
 * `• memory_write` 标题，等 args 收齐、这个块并进合并组之后那个标题才消失。现在这一帧直接
 * 投 0 行，等合并组自己长出来（组长画组头 + 逐行）。
 *
 * 判据与 explored-group 的 `isArgsStreaming` 同口径：`argsComplete !== true && isPartial === true`
 * —— 历史重建（`/resume` / `/reload` / 压缩后重建）从不调 `setArgsComplete()`，那些块只能靠
 * `isPartial === false` 认终态，只看 `argsComplete` 会把整个历史判成流式帧。再加
 * `executionStarted !== true` 兜底：工具一旦开始执行，参数必然已齐，不会因为某个路径没置
 * `argsComplete` 而永久隐身；被 Esc 中断的块同样靠 `updateResult` 把 `isPartial` 置 false 回到
 * 可见态（与 explored-group 的 `shouldHideWhilePending` 同一条理由）。
 */
function isArgsStreamingFrame(context: MemoryToolRenderContext): boolean {
	return (
		context.argsComplete !== true && context.isPartial === true && context.executionStarted !== true
	);
}

/**
 * `memory_read` / `memory_write` 专用渲染器（用户 2026-12-15 定）：折叠态画合并组
 * （`Memory Read/Write (N memories)` + 逐行列表），展开态（ctrl+o）沿用原有的单条详细块
 * （能看完整 description 与正文 / content）。
 *
 * 不带 name 的 `memory_read`（「列全部」）不参与分组，继续走原有列表渲染。
 *
 * 参数还在流的那几帧整块投 0 行（见 `isArgsStreamingFrame`）—— 那个「先冒出来、等并组后
 * 又消失」的孤立标题就是这么来的。
 */
function memoryGroupRenderers(toolName: "memory_read" | "memory_write") {
	const kind: MemoryGroupKind = toolName === "memory_read" ? "read" : "write";
	const base = memoryToolRenderers(toolName);
	return {
		renderShell: "self" as const,
		renderCall(args: unknown, theme: Theme, context: MemoryToolRenderContext) {
			if (isArgsStreamingFrame(context)) return EMPTY_TOOL_COMPONENT;
			const argName = memoryArgName(args);
			const expanded = context.expanded === true;
			if (argName !== "" && context.toolCallId) {
				if (isArmed()) {
					registerMember(context.toolCallId, args, kind);
					if (context.invalidate) setMemberInvalidate(context.toolCallId, context.invalidate);
				}
				if (!expanded) {
					if (isArmed()) {
						const group = groupOfMember(context.toolCallId);
						if (!group) return createGroupTree(context, theme, false, kind);
						if (!isGroupLeader(context.toolCallId)) return EMPTY_TOOL_COMPONENT;
						return createGroupTree(context, theme, true, kind);
					}
					return createGroupTree(context, theme, false, kind);
				}
			}
			return base.renderCall(args, theme, context);
		},
		renderResult(
			result: MemoryToolResultLike,
			options: { expanded: boolean },
			theme: Theme,
			context: MemoryToolRenderContext,
		) {
			if (isArgsStreamingFrame(context)) return EMPTY_TOOL_COMPONENT;
			const expanded = options?.expanded === true;
			const argName = memoryArgName(context.args);
			const grouped =
				argName !== "" || (context.state?.groupReady === true && context.state?.groupName !== undefined);
			// base 会写入 state.outcome / titleMeta（供展开态标题/正文用），未分组时就是完整渲染。
			const baseComponent = base.renderResult(result, options, theme, context);
			if (grouped) {
				const text = memoryResultText(result ?? {});
				const lines = text.split("\n");
				const header = parseMemoryReadHeader(lines);
				const details = (result?.details ?? {}) as Record<string, unknown>;
				const args = (context.args ?? {}) as Record<string, unknown>;
				const outcome = classifyMemoryToolOutcome(context.isError === true, result?.details);
				const fallback = memoryFirstNonEmptyLine(text);
				let name: string | undefined;
				let description: string | undefined;
				let type: string | undefined;
				let modified: string | undefined;
				let lints: string[] | undefined;
				if (kind === "read") {
					name = header.name ?? (argName !== "" ? argName : undefined);
					description = header.description;
					type = header.type;
					modified = header.modified;
				} else {
					name = typeof details.name === "string" ? details.name : argName !== "" ? argName : undefined;
					const argDescription = typeof args.description === "string" ? args.description.trim() : "";
					// 失败时清空描述（空串覆盖参数里的旧值），让行尾退到结果首行（错误原因）。
					description = outcome === "success" && argDescription !== "" ? argDescription : "";
					type =
						typeof details.type === "string"
							? details.type
							: typeof args.type === "string"
								? args.type
								: undefined;
					modified = typeof details.modified === "string" ? details.modified : undefined;
					lints = extractWriteLints(details, lines);
				}
				if (context.state) {
					context.state.groupName = name;
					context.state.groupDescription = description;
					context.state.groupFallback = fallback;
					context.state.groupOutcome = outcome;
					context.state.groupLints = lints;
					context.state.groupReady = true;
				}
				if (isArmed() && context.toolCallId) {
					const regArgs = context.args && typeof context.args === "object" ? context.args : { name };
					if (!groupOfMember(context.toolCallId)) registerMember(context.toolCallId, regArgs, kind);
					setMemberResult(context.toolCallId, {
						name,
						description,
						type,
						modified,
						outcome,
						fallbackText: fallback,
						lints,
					});
				}
				if (!expanded) return EMPTY_TOOL_COMPONENT;
			}
			return baseComponent;
		},
	};
}

function memoryReadRenderers() {
	return memoryGroupRenderers("memory_read");
}

function memoryWriteRenderers() {
	return memoryGroupRenderers("memory_write");
}

/**
 * 四个工具共用的渲染器：`renderShell: "self"` + 树形标题/正文。
 *
 * ## 为什么必须 self 壳
 *
 * 默认壳是 `contentBox = new Box(1, 1, bgFn)`（tool-execution.js）：整块套
 * `toolPendingBg` / `toolSuccessBg` / `toolErrorBg` 底色，`paddingY = 1` 给上下各一行
 * 空行，构造时那个 `Spacer(1)` 再给上方一行。self 模式下 `render()` 绕过
 * `super.render()`（Spacer 不画）、容器是纯 `Container`（`instanceof Box` 为 false，
 * bgFn 套不上去），于是**没有底色、下方没有空行**；上方只剩 pi 在 self 分支里写死的
 * 那一行 `lines.push("")` —— 去不掉，bash / simple-task / plan / 后台任务块同样如此。
 *
 * 形态（圆点顶格、正文列 4 对齐工具名首字母、除末行 `│ ` 末行 `└ `、无标记、10 行预览
 * 截断）与配色槽位全部由 `render.ts` 定，这里只负责上色与折行。
 */
function memoryToolRenderers(toolName: string) {
	return {
		renderShell: "self" as const,
		renderCall(_args: unknown, theme: Theme, context: MemoryToolRenderContext) {
			// state 是跨帧同一个对象，所以 render(width) 时读到的是 renderResult 刚写的分类；
			// 兜底（state 里还没有 outcome）只发生在「结果没到过」的行：执行中按 isPartial
			// 判 pending，其余按 isError 判 error / declined。
			const state = context.state;
			return {
				render(width: number): string[] {
					const outcome: MemoryToolOutcome =
						state?.outcome ?? (context.isPartial ? "pending" : context.isError ? "error" : "declined");
					// 工具块只有圆点、不打任何标记：点的颜色就是结局灯（见 render.ts）
					const parts = memoryToolTitleParts(outcome);
					// 类型与时间信息挂在标题右侧括号里（用户 2026-12-14 定），muted 槽不抢工具名
					const meta = state?.titleMeta;
					const title =
						`${theme.fg(parts.dotSlot, "\u2022")} ${theme.fg("toolTitle", theme.bold(toolName))}` +
						(meta ? theme.fg("muted", ` (${meta})`) : "");
					// 标题行顶格（不挂 BODY_INDENT），所以折行预算就是整个宽度
					return wrapTextWithAnsi(title, Math.max(1, width || 80));
				},
				invalidate() {},
			};
		},
		renderResult(
			result: MemoryToolResultLike,
			options: { expanded: boolean },
			theme: Theme,
			context: MemoryToolRenderContext,
		) {
			// isError 必须从 **context** 读：pi 传给 resultRenderer 的对象是
			// `{ content, details }`，**没有 isError 字段**（它只在 getRenderContext() 里）。
			const details = (result?.details ?? {}) as Record<string, unknown>;
			if (context.state) {
				context.state.outcome = classifyMemoryToolOutcome(context.isError === true, result?.details);
				context.state.titleMeta = undefined;
			}
			const action = typeof details.action === "string" ? details.action : undefined;
			const args = (context.args ?? {}) as Record<string, unknown>;
			const sourceLines = memoryResultText(result ?? {}).split("\n");

			// 简化形态：memory_read 读一条（有四行元信息头）与 memory_write 成功写入。
			// 其余形状（列表 / 检索命中 / 单句结果 / declined）走老的 10 行平铺截断。
			const readSimplified = action === "read" && memoryReadHeaderLineCount(sourceLines) > 0;
			const readHeader = readSimplified ? parseMemoryReadHeader(sourceLines) : undefined;
			const writeSimplified = action === "created" || action === "updated";

			const writeName =
				typeof details.name === "string" ? details.name : typeof args.name === "string" ? args.name : "";
			const writeDescription = typeof args.description === "string" ? args.description : "";
			const writeContent = typeof args.content === "string" ? args.content : "";
			const writeStatus = sourceLines[0] ?? "";
			const writeLints: string[] = writeSimplified ? extractWriteLints(details, sourceLines) : [];

			if (context.state) {
				if (readSimplified) {
					context.state.titleMeta =
						memoryTitleMetaText({ type: readHeader?.type, modified: readHeader?.modified }) || undefined;
				} else if (writeSimplified) {
					const type =
						typeof details.type === "string"
							? details.type
							: typeof args.type === "string"
								? args.type
								: undefined;
					context.state.titleMeta =
						memoryTitleMetaText({
							type,
							modified: typeof details.modified === "string" ? details.modified : undefined,
						}) || undefined;
				}
			}

			const simplified = readSimplified || writeSimplified;
			const readBody = readSimplified ? memoryReadBodyLines(sourceLines) : [];
			const expanded = options?.expanded === true;
			// 结果是静态的，按 width 缓存排版（同 plan 块 / 后台任务块）
			const cache = new Map<number, string[]>();
			return {
				render(width: number): string[] {
					const hit = cache.get(width);
					if (hit !== undefined) return hit;
					const bodyWidth = Math.max(1, (width || 80) - BODY_INDENT.length - GUTTER_WIDTH);
					const rows: string[] = [];
					// 每视觉行对应的字段名段长（0 = 不是元信息字段行）：只有源行的**首块**能拿到
					// 上色段（续行不可能是字段名，见 render.ts）。
					const rowKeyLengths: number[] = [];
					// 已按字段分段上好色的视觉行（列表条目 / 检索命中标题）：折行由
					// wrapTextWithAnsi 带着 SGR 走（续行重开活动色），不再套一层 text 槽。
					const rowPreColored: boolean[] = [];
					let hidden = 0;

					const pushWrapped = (line: string, keyed: boolean) => {
						// 空行也占一行（wrapTextWithAnsi("") → [""]）：段落间距是可读性的一部分
						const wrapped = wrapTextWithAnsi(line, bodyWidth);
						const keyLength = keyed ? memoryMetaKeyLength(line) : 0;
						wrapped.forEach((fragment, fragmentIndex) => {
							rows.push(fragment);
							// 窄终端下折行可能把字段名本身切开，只有切点落在首块内才能安全 slice
							const paintable = fragmentIndex === 0 && keyLength > 0 && keyLength <= fragment.length;
							rowKeyLengths.push(paintable ? keyLength : 0);
							rowPreColored.push(false);
						});
					};
					const pushSegmented = (segments: readonly MemoryRowSegment[]) => {
						// 名字 syntaxKeyword / 括号元信息 muted / 其余 text，逐段上色后再拆行：
						// wrapTextWithAnsi 会把活动色带到折出的续行上。
						const colored = segments.map((segment) => theme.fg(segment.slot, segment.text)).join("");
						for (const fragment of wrapTextWithAnsi(colored, bodyWidth)) {
							rows.push(fragment);
							rowKeyLengths.push(0);
							rowPreColored.push(true);
						}
					};
					const countWrapped = (lines: readonly string[]): number => {
						let count = 0;
						for (const line of lines) count += wrapTextWithAnsi(line, bodyWidth).length;
						return count;
					};

					if (simplified) {
						const nameValue = readSimplified ? (readHeader?.name ?? "") : writeName;
						const descriptionValue = readSimplified ? (readHeader?.description ?? "") : writeDescription;
						pushWrapped(`name: ${nameValue}`, true);
						const descriptionLine = `description: ${descriptionValue}`;
						if (expanded) {
							// 展开态（ctrl+o）：description 完整折行，正文也全画；类型 / 时间只在标题里
							pushWrapped(descriptionLine, true);
							if (readSimplified) {
								if (readBody.length > 0) {
									pushWrapped("", false);
									for (const line of readBody) pushWrapped(line, false);
								}
							} else {
								if (writeStatus !== "") pushWrapped(writeStatus, false);
								for (const lintLine of writeLints) pushWrapped(lintLine, false);
								if (writeContent !== "") {
									pushWrapped("", false);
									for (const line of writeContent.split("\n")) pushWrapped(line, false);
								}
							}
						} else {
							// 折叠态 description 固定占一行，超宽在可见宽度处截断补 …（不交给折行）
							const single = truncateSingleLine(descriptionLine, bodyWidth);
							rows.push(single);
							const singleKeyLength = memoryMetaKeyLength(single);
							rowKeyLengths.push(
								singleKeyLength > 0 && singleKeyLength <= single.length ? singleKeyLength : 0,
							);
							// 回压 lints 是警告，折叠态也照旧可见
							if (writeSimplified) {
								for (const lintLine of writeLints) pushWrapped(lintLine, false);
							}
							if (readSimplified) {
								// 空行 + 正文整段收起
								hidden = readBody.length > 0 ? 1 + countWrapped(readBody) : 0;
							} else {
								const statusRows = writeStatus === "" ? 0 : countWrapped([writeStatus]);
								const contentRows =
									writeContent === "" ? 0 : 1 + countWrapped(writeContent.split("\n"));
								hidden = statusRows + contentRows;
							}
						}
					} else {
						for (const line of sourceLines) {
							if (action === "list") pushSegmented(memoryListEntrySegments(line));
							else if (action === "search") pushSegmented(memorySearchHeadingSegments(line));
							else pushWrapped(line, false);
						}
					}
					if (rows.every((row) => row.trim() === "")) {
						cache.set(width, []);
						return [];
					}
					let visible = rows;
					let visibleKeyLengths = rowKeyLengths;
					let visiblePreColored = rowPreColored;
					if (!simplified && !expanded) {
						const previewLimit = action === "search" ? SEARCH_PREVIEW_MAX_LINES : PREVIEW_MAX_LINES;
						const preview = memoryPreviewRows(rows.length, 0, previewLimit);
						visible = rows.slice(0, preview.visibleRows);
						visibleKeyLengths = rowKeyLengths.slice(0, preview.visibleRows);
						visiblePreColored = rowPreColored.slice(0, preview.visibleRows);
						hidden = preview.hiddenRows;
					}
					// 前缀按**折行 + 截断之后**的视觉行数算：折行碎片与截断提示行各算独立行，
					// 否则一个折成三行的长句会在第一片就画上 `└`，看着像树提前结束了。
					const lineCount = visible.length + (hidden > 0 ? 1 : 0);
					const prefixes = memoryResultTreePrefixes(lineCount);
					// 元信息头的字段名（name/description）走 syntaxKeyword（与 bash 命令选项、
					// /theme 预览里的关键字同一支笔），冒号后的值仍是 text；两段各自成一段 SGR。
					const lines = visible.map((row, index) => {
						const keyLength = visibleKeyLengths[index] ?? 0;
						const body = visiblePreColored[index]
							? row
							: keyLength > 0
								? theme.fg("syntaxKeyword", row.slice(0, keyLength)) + theme.fg("text", row.slice(keyLength))
								: theme.fg("text", row);
						return BODY_INDENT + theme.fg("dim", prefixes[index] ?? TREE_PIPE) + body;
					});
					if (hidden > 0) {
						lines.push(
							BODY_INDENT +
								theme.fg("dim", prefixes[visible.length] ?? TREE_PIPE) +
								theme.fg("muted", previewMoreLinesHint(hidden)),
						);
					}
					cache.set(width, lines);
					return lines;
				},
				invalidate() {
					cache.clear();
				},
			};
		},
	};
}

export default function memory(pi: ExtensionAPI): void {
	if (process.env.PI_MEMORY === "off") return;

	const dirFor = (ctx: ExtensionContext): string => resolveMemoryDir(ctx.cwd);

	// --- 连续 memory_read 合并组：会话历史 / 流式消息 / 工具调用三路信号 ---
	pi.on("session_start", (_event, ctx) => {
		resetGroups();
		arm();
		try {
			hydrateFromHistory(ctx?.sessionManager?.buildContextEntries?.());
		} catch {
			// 拿不到会话记录就当作空历史：不影响正确性，只是历史块的画法旧一点。
		}
	});
	pi.on("message_start", (event) => {
		replayMessage((event as { message?: unknown }).message, true);
	});
	pi.on("message_update", (event) => {
		replayMessage((event as { message?: unknown }).message, true);
	});
	pi.on("message_end", (event) => {
		const message = (event as { message?: { role?: string } }).message;
		if (message?.role === "user") {
			noteUserMessage();
			return;
		}
		replayMessage(message, false);
	});
	pi.on("tool_call", (event) => {
		const typed = event as {
			toolName?: string;
			toolCallId?: string;
			input?: unknown;
			args?: unknown;
		};
		noteToolCall(
			String(typed.toolCallId ?? ""),
			String(typed.toolName ?? ""),
			typed.input ?? typed.args,
		);
	});

	// --- 注入：纪律 + 索引（空库 / disabled 时不注入） ---
	pi.on("before_agent_start", async (event, ctx) => {
		const dir = dirFor(ctx);
		if (isDisabled(dir)) return;
		// 手改正文文件后索引自动跟上（幂等：内容一致不落盘）
		await withFileMutationQueue(path.join(dir, INDEX_FILENAME), async () => {
			rebuildIndex(dir);
		});
		// 与 CC 同序：`modified` 降序（最新在前）⇒ 超限时丢的是**最旧**的，最新的一定保住。
		const entries = loadMemories(dir, "modified");
		const context = buildMemoryContext(entries);
		if (context.text === undefined) return;
		event.systemPromptOptions.sections[SECTION_NAME] = context.text;
	});

	// --- memory_write：写正文 + 机械重建索引 ---
	pi.registerTool({
		name: "memory_write",
		label: "Memory Write",
		...memoryWriteRenderers(),
		description: [
			"Save or update one durable memory for this project (one topic per memory).",
			"Use when the user says 'remember this', or when the user's latest message taught a durable, applicable lesson (a correction, a confirmed approach, a standing preference, a decision with its reason).",
			"Save past-tense observations (measurements, decisions, rejected options) — never present-tense claims about this repo's current state (line numbers, config values, task progress), and never secrets.",
			"Updating an existing name overwrites that memory; check memory_read first to avoid near-duplicates.",
		].join("\n"),
		promptSnippet: "Save or update one durable memory for this project.",
		parameters: Type.Object({
			name: Type.String({ description: "short-kebab-case-slug, e.g. gitlab-push-rule" }),
			description: Type.String({ description: "One specific line (~150 chars) used to decide relevance in future sessions" }),
			type: Type.Union(MEMORY_TYPES.map((t) => Type.Literal(t)), {
				description: "user | feedback | project | reference",
			}),
			content: Type.String({ description: "The memory body: fact, then **Why:** and **How to apply:** lines; absolute dates" }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const dir = dirFor(ctx);
			if (isDisabled(dir)) return textResult("Memory is disabled for this project (run /memory to enable).", { action: "blocked" });
			const name = String(params?.name ?? "").trim();
			const description = String(params?.description ?? "").trim();
			const type = String(params?.type ?? "") as MemoryType;
			const content = String(params?.content ?? "").trim();
			if (!isValidMemoryName(name)) {
				return textResult(`Invalid memory name "${name}": use short-kebab-case (a-z, 0-9, hyphens).`, { action: "rejected", name });
			}
			if (!MEMORY_TYPES.includes(type)) {
				return textResult(`Invalid type "${type}": one of ${MEMORY_TYPES.join(", ")}.`, { action: "rejected", name });
			}
			if (!description || !content) {
				return textResult("Both description and content are required.", { action: "rejected", name });
			}
			const existing = readMemory(dir, name);
			const modified = new Date().toISOString();
			const serialized = serializeMemoryFile({
				name,
				description,
				type,
				modified,
				body: content,
			});
			const result = await withFileMutationQueue(path.join(dir, INDEX_FILENAME), async () => {
				writeFileAtomic(path.join(dir, `${name}.md`), serialized);
				return rebuildIndex(dir);
			});
			const verb = existing ? "Updated" : "Saved";
			// CC 的写入侧回压（PostToolUse 钩子在 pi 里的等价位置）。
			// 优先级：index-size > file-size > continuation > missing-description > long-description。
			const lints: MemoryLint[] = [];
			// droppedCount 必须传：buildIndex 先判后加，字节闸先撞时 content 仍 ≤ 上限，
			// 光看体积会把「已丢弃条目」误报成「接近上限」。
			const indexLint = lintIndex(result.sizeBytes, result.lineCount, result.droppedCount);
			if (indexLint) lints.push(indexLint);
			// 量**整文件**（含 frontmatter），与 CC d4t 同口径；只量正文会让卡边界的文件漏报。
			lints.push(
				...lintFile(
					name,
					Buffer.byteLength(serialized, "utf-8"),
					serialized.split("\n").length,
					fs.readdirSync(dir),
				),
			);
			const descLint = lintDescription(description);
			if (descLint) lints.push(descLint);
			return textResult(
				withLints(`${verb} memory "${name}" (${type}). Index: ${result.totalCount} memories.`, lints),
				{
					action: existing ? "updated" : "created",
					name,
					type,
					modified,
					totalCount: result.totalCount,
					lints,
				},
			);
		},
	});

	// --- memory_read：读正文 / 列全部 ---
	pi.registerTool({
		name: "memory_read",
		label: "Memory Read",
		...memoryReadRenderers(),
		description: [
			"Read one memory's full body by name, or list all memories when name is omitted.",
			"The injected index only carries one-line descriptions; read the body before acting on a memory.",
		].join("\n"),
		promptSnippet: "Read one memory body, or list all memories.",
		parameters: Type.Object({
			name: Type.Optional(Type.String({ description: "Memory name from the index; omit to list all" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const dir = dirFor(ctx);
			const name = String(params?.name ?? "").trim();
			const entries = loadMemories(dir);
			if (!name) {
				if (entries.length === 0) return textResult("No memories saved yet for this project.", { action: "list", count: 0 });
				const lines = entries.map((e) => `- ${e.name} (${e.type}${e.modified ? `, ${e.modified.slice(0, 10)}` : ""}) — ${e.description}`);
				return textResult(lines.join("\n"), { action: "list", count: entries.length });
			}
			const entry = entries.find((e) => e.name === name);
			if (!entry) return textResult(`No memory named "${name}". Call memory_read without a name to list all.`, { action: "not_found", name });
			const head = `name: ${entry.name}\ntype: ${entry.type}\nmodified: ${entry.modified || "unknown"}\ndescription: ${entry.description}\n\n`;
			return textResult(head + entry.body, { action: "read", name, type: entry.type });
		},
	});

	// --- memory_forget：删除 + 索引更新 ---
	pi.registerTool({
		name: "memory_forget",
		label: "Memory Forget",
		...memoryToolRenderers("memory_forget"),
		description:
			"Delete one memory that turned out wrong, obsolete, or superseded. Prefer updating (memory_write with the same name) unless nothing in it is worth keeping.",
		promptSnippet: "Delete one obsolete or wrong memory.",
		parameters: Type.Object({
			name: Type.String({ description: "Memory name to delete" }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const dir = dirFor(ctx);
			const name = String(params?.name ?? "").trim();
			const entry = readMemory(dir, name);
			if (!entry) return textResult(`No memory named "${name}" — nothing deleted.`, { action: "not_found", name });
			const result = await withFileMutationQueue(path.join(dir, INDEX_FILENAME), async () => {
				fs.unlinkSync(path.join(dir, entry.filename));
				return rebuildIndex(dir);
			});
			// 删完索引变小，通常不再命中；不跑 lintFile / lintDescription（文件已删）。
			const indexLint = lintIndex(result.sizeBytes, result.lineCount, result.droppedCount);
			const lints: MemoryLint[] = indexLint ? [indexLint] : [];
			return textResult(withLints(`Deleted memory "${name}".`, lints), { action: "deleted", name, lints });
		},
	});

	// --- memory_search：零依赖关键词检索 ---
	pi.registerTool({
		name: "memory_search",
		label: "Memory Search",
		...memoryToolRenderers("memory_search"),
		description:
			"Keyword search across all memories (names, descriptions, bodies). Use when the injected index does not obviously contain what you need.",
		promptSnippet: "Keyword search across all memories.",
		parameters: Type.Object({
			query: Type.String({ description: "Search terms" }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const dir = dirFor(ctx);
			const query = String(params?.query ?? "").trim();
			if (!query) return textResult("Empty query.", { action: "search", count: 0 });
			const hits = searchMemories(loadMemories(dir), query);
			if (hits.length === 0) return textResult(`No memories match "${query}".`, { action: "search", count: 0 });
			const blocks = hits.map((e) => {
				const snippet = e.body.replace(/\s+/g, " ").trim().slice(0, SEARCH_SNIPPET_CHARS);
				return `## ${e.name} (${e.type})\n${e.description}\n${snippet}${e.body.length > SEARCH_SNIPPET_CHARS ? "…" : ""}`;
			});
			return textResult(blocks.join("\n\n"), { action: "search", count: hits.length });
		},
	});

	// --- /memory：唯一用户交互面（对标 CC 三项 + 索引显示） ---
	pi.registerCommand("memory", {
		description: "Auto-memory: status, open folder, show index, toggle",
		async handler(_args, ctx) {
			const dir = dirFor(ctx);
			const disabled = isDisabled(dir);
			const entries = loadMemories(dir);
			const status = `Auto-memory: ${disabled ? "off" : "on"} · ${entries.length} memories · ${dir}`;

			if (!ctx.hasUI) {
				ctx.ui.notify(status, "info");
				return;
			}

			const choice = await ctx.ui.select("Memory", [
				status,
				"Open memory folder",
				"Show memory index",
				disabled ? "Enable auto-memory" : "Disable auto-memory",
			]);
			if (!choice || choice === status) return;

			if (choice === "Open memory folder") {
				fs.mkdirSync(dir, { recursive: true });
				const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
				try {
					spawn(opener, [dir], { stdio: "ignore", detached: true }).unref();
				} catch {
					ctx.ui.notify(dir, "info");
				}
				return;
			}

			if (choice === "Show memory index") {
				if (entries.length === 0) {
					ctx.ui.notify("No memories saved yet for this project.", "info");
					return;
				}
				const index = buildIndex(entries);
				const lines = index.content.trimEnd().split("\n").slice(0, 40);
				if (index.droppedCount > 0) lines.push(`… +${index.droppedCount} over the index limit`);
				ctx.ui.setWidget("memory-index", lines);
				return;
			}

			// Enable / Disable
			setDisabled(dir, !disabled);
			ctx.ui.notify(`Auto-memory ${!disabled ? "disabled" : "enabled"} for this project.`, "info");
		},
	});
}
