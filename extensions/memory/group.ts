/**
 * memory/group.ts —— 连续 `memory_read` / `memory_write` 调用合并成 `Memory Read` /
 * `Memory Write` 组块的共享状态与断组规则。
 *
 * 用户 2026-12-15 定：连续读 / 写多条记忆时不再每条各画一个 `• memory_read` /
 * `• memory_write` 块，而是各自合并成一个 `Memory Read (N memories)` /
 * `Memory Write (N memories)` 组块，每行一条 `1. <name>: <description>`（形态见
 * `render.ts` 与 `index.ts`）。
 *
 * ## 断组规则（严格连续，read / write 一样）
 *
 * 一个分组 = 不被打断的最长连续同类序列（可跨 assistant 消息）。以下任一出现即封口：
 *
 *   - 非空 `thinking` 块（空块不断 —— `deepseek-flash` 每轮都会开一个空 thinking 块）
 *   - assistant 的非空 `text`（旁白）
 *   - `user` 消息
 *   - 任何其它类别的工具调用（`memory_search` / `read` / `bash` / …，包括 read 与 write 互插）
 *   - 不带 `name` 的 `memory_read`（「列全部」不是读一条记忆，保持原有列表渲染，同时断组）
 *
 * 空 thinking / 空 text 不断；换 assistant 消息不断（中间没有上述断点时仍算连续）。
 *
 * ## 为什么是 `globalThis` 单例 + armed 闸
 *
 * 渲染层（`memory/index.ts` 的 `renderCall` / `renderResult`）与事件接线（`message_*` /
 * `tool_call`）可能拿不到同一个模块实例 —— pi 的加载器不保证（`explored-group/registry.ts`
 * 与 `background-tasks/group.ts` 都记过这条实测）。armed 闸的理由同它们：折叠靠「按
 * toolCallId 查表」，那张表跨会话存活，渲染测试会拿固定 id 反复构造组件，没开闸就不该有
 * 任何块参与折叠。
 *
 * ## 事件重放（历史 / 流式共用一套）
 *
 * 断组依据是**内容顺序**，只有 assistant 消息的 content 数组能提供它。pi 在
 * `message_update` 里发的是 `{...partialMessage}`（每次都是新对象），所以去重键用**内容
 * 指纹**而不是对象身份（详见 `explored-group` / `bash-group` 的同名注释）。历史重建
 * （`/resume` / `/fork`）时 pi 不发 `message_*`，由 `hydrateFromHistory` 从
 * `buildContextEntries()` 重放一遍。
 *
 * 纯逻辑、零 pi 依赖（只 import 同目录的纯模块 `render.ts`），`node --test` 能直跑。
 */

import {
	classifyMemoryToolOutcome,
	parseMemoryReadHeader,
	type MemoryToolOutcome,
} from "./render.ts";

/** 参与合并的工具类别。 */
export type MemoryGroupKind = "read" | "write";

/** 一条成员的展示信息。`ready` 之前不画行（结果还没到，描述未知）。 */
export interface MemoryReadMember {
	id: string;
	kind: MemoryGroupKind;
	name?: string;
	description?: string;
	type?: string;
	modified?: string;
	outcome?: MemoryToolOutcome;
	/** 结果文本的第一条非空行 —— 没有元信息头（not_found / 失败等）时的行内兜底。 */
	fallbackText?: string;
	/** `memory_write` 的回压警告行（折叠态仍要可见）。 */
	lints?: string[];
	ready: boolean;
}

/** 一个分组：第一个成员是组长，只由它画组头与全部行。 */
export interface MemoryReadGroup {
	leaderId: string;
	kind: MemoryGroupKind;
	members: MemoryReadMember[];
}

/** 组头圆点可用的色槽（与单个记忆工具块同一套结局灯）。 */
export type MemoryGroupDotSlot = "dim" | "success" | "error";

interface MemoryGroupState {
	open: MemoryReadGroup | null;
	byId: Map<string, MemoryReadGroup>;
	invalidators: Map<string, () => void>;
	/** 已由内容重放按正确位置处理过的 toolCallId（防止迟到的 `tool_call` 补断点）。 */
	seenIds: Set<string>;
	cursor: { contentKey: string; done: number; lastKey: string } | null;
	armed: boolean;
}

const STATE_KEY = "pi-memory-read-group-state";

function getState(): MemoryGroupState {
	const host = globalThis as unknown as Record<string, MemoryGroupState | undefined>;
	let state = host[STATE_KEY];
	if (!state) {
		state = {
			open: null,
			byId: new Map(),
			invalidators: new Map(),
			seenIds: new Set(),
			cursor: null,
			armed: false,
		};
		host[STATE_KEY] = state;
	}
	return state;
}

/** 标记本扩展已接手（`session_start` / 任一 message 事件）。 */
export function arm(): void {
	getState().armed = true;
}

/** 是否已接手（渲染层据此决定要不要折叠）。 */
export function isArmed(): boolean {
	return getState().armed;
}

/** 供测试：整块重置（含 armed 与游标）。 */
export function resetForTesting(): void {
	const host = globalThis as unknown as Record<string, unknown>;
	delete host[STATE_KEY];
}

/**
 * 清掉已有分组（保留 armed）：新会话的第一帧不该继承上一会话的分组。
 * 清完由 `hydrateFromHistory` 重新登记，所以历史不会丢。
 */
export function resetGroups(): void {
	const state = getState();
	state.open = null;
	state.byId.clear();
	state.invalidators.clear();
	state.seenIds.clear();
	state.cursor = null;
}

/** 封口：下一个可分组的调用开新组。已登记的成员不受影响。 */
export function beginBreak(): void {
	getState().open = null;
}

/** 从工具参数里取 memory 名（非字符串 / 空串 → ""）。 */
export function memoryArgName(args: unknown): string {
	const name = (args as { name?: unknown } | null | undefined)?.name;
	return typeof name === "string" ? name.trim() : "";
}

/** 兼容旧导出名（`memory_read` 时期的名字）。 */
export const memoryReadArgName = memoryArgName;

/** 工具名 → 分组类别（不参与分组的返回 undefined）。 */
export function memoryGroupKindForTool(toolName: string): MemoryGroupKind | undefined {
	if (toolName === "memory_read") return "read";
	if (toolName === "memory_write") return "write";
	return undefined;
}

function isUsableId(id: unknown): id is string {
	return typeof id === "string" && id !== "";
}

/** 组长登记「重渲我自己」的回调（`renderCall` 里调，幂等）。 */
export function setMemberInvalidate(id: string, fn: () => void): void {
	if (!isUsableId(id)) return;
	getState().invalidators.set(id, fn);
}

/** 叫醒组长重渲（组长还没渲染过时回调不存在 —— 那次渲染自然会带上最新状态）。 */
export function notifyLeader(group: MemoryReadGroup): void {
	getState().invalidators.get(group.leaderId)?.();
}

/**
 * 登记一个成员（幂等）。只登记带 name 的 `memory_read` / `memory_write`；不带 name 的
 * `memory_read`（「列全部」）返回 null，由调用方按原有列表渲染处理并断组。
 *
 * 严格连续：当前开着的组一旦类别不同（read ↔ write）就封口开新组。
 *
 * 返回 `null` 的情况：未 armed、id 非法、或参数里没有 name。
 */
export function registerMember(id: string, args: unknown, kind: MemoryGroupKind = "read"): MemoryReadGroup | null {
	if (!isArmed() || !isUsableId(id)) return null;
	const name = memoryArgName(args);
	if (name === "") return null;
	const state = getState();
	const existing = state.byId.get(id);
	if (existing) {
		const member = existing.members.find((entry) => entry.id === id);
		if (member && member.name !== name) member.name = name;
		return existing;
	}
	if (state.open && state.open.kind !== kind) state.open = null;
	if (!state.open) state.open = { leaderId: id, kind, members: [] };
	const group = state.open;
	const record = args as { description?: unknown; type?: unknown } | null | undefined;
	const description = typeof record?.description === "string" ? record.description.trim() : undefined;
	const type = typeof record?.type === "string" ? record.type.trim() : undefined;
	group.members.push({ id, kind, name, description, type, ready: false });
	state.byId.set(id, group);
	if (group.leaderId !== id) notifyLeader(group);
	return group;
}

export interface MemoryReadResultInfo {
	name?: string;
	description?: string;
	type?: string;
	modified?: string;
	outcome?: MemoryToolOutcome;
	fallbackText?: string;
	lints?: string[];
}

/**
 * 某成员的结果到了（`renderResult` / 历史 `toolResult` 里调）：写回展示信息并置 ready，
 * 叫醒组长重渲（新行要长出来）。
 *
 * 幂等；同一个成员重复调用只刷新字段。结果先于 `renderCall` 到达时凭 `info.name` 补登记。
 */
export function setMemberResult(id: string, info: MemoryReadResultInfo): MemoryReadGroup | null {
	if (!isArmed() || !isUsableId(id)) return null;
	const state = getState();
	let group = state.byId.get(id);
	if (!group) {
		if (!info.name) return null;
		group = registerMember(id, { name: info.name });
		if (!group) return null;
	}
	const member = group.members.find((entry) => entry.id === id);
	if (!member) return group;
	if (info.name) member.name = info.name;
	if (info.description !== undefined) member.description = info.description;
	if (info.type !== undefined) member.type = info.type;
	if (info.modified !== undefined) member.modified = info.modified;
	if (info.outcome !== undefined) member.outcome = info.outcome;
	if (info.fallbackText !== undefined) member.fallbackText = info.fallbackText;
	if (info.lints !== undefined) member.lints = info.lints;
	member.ready = true;
	// 组长自己的行由它下一次 render 直接读到（pi 的 updateDisplay 先调 callRenderer 再调
	// resultRenderer，而 callRenderer 返回的组件 render() 时实时读组状态）；这里若反向
	// 调 context.invalidate() 会重入同一个组件的 updateDisplay ⇒ 递归爆栈。
	if (group.leaderId !== id) notifyLeader(group);
	return group;
}

/** 本块属于哪个组（未登记 → `undefined`）。 */
export function groupOfMember(id: string | undefined): MemoryReadGroup | undefined {
	if (!isUsableId(id)) return undefined;
	return getState().byId.get(id);
}

/** 本块是不是组长（只有组长画整棵树，其余成员折叠态投 0 行）。 */
export function isGroupLeader(id: string | undefined): boolean {
	const group = groupOfMember(id);
	return group !== undefined && group.leaderId === id;
}

/** 组内成员列表（只读视图；按调用顺序）。 */
export function membersOf(group: MemoryReadGroup): readonly MemoryReadMember[] {
	return group.members;
}

/** 组头圆点颜色：任一错误 → 红；全部成功 → 绿；否则（还在跑 / 有 declined / 未就绪）灰。 */
export function groupDotSlot(group: MemoryReadGroup): MemoryGroupDotSlot {
	let allSuccess = group.members.length > 0;
	for (const member of group.members) {
		if (member.outcome === "error") return "error";
		if (!member.ready || member.outcome !== "success") allSuccess = false;
	}
	return allSuccess ? "success" : "dim";
}

/** 单块身份：工具块用 id，其余用类型。 */
function blockKey(block: unknown): string {
	const b = block as { id?: string; type?: string } | undefined;
	return b?.id ?? b?.type ?? "";
}

/**
 * 内容指纹：长度 + 最后一个块的身份。
 *
 * thinking 带正文长度（空 thinking → 有字必须推进指纹）；toolCall 带参数 JSON 长度
 * （`name` 从空到有必须推进指纹，否则停在游标上的成员永远等不到终态判定）。
 */
function contentKey(content: unknown[]): string {
	const last = content[content.length - 1] as
		| { type?: string; thinking?: unknown; id?: string; arguments?: unknown }
		| undefined;
	const thinkingSize =
		last?.type === "thinking" && typeof last.thinking === "string" ? `:${last.thinking.length}` : "";
	const argsSize =
		last?.type === "toolCall" && last.arguments !== undefined
			? `:${JSON.stringify(last.arguments)?.length ?? 0}`
			: "";
	return `${content.length}:${blockKey(last)}${thinkingSize}${argsSize}`;
}

function thinkingText(block: unknown): string {
	const b = block as { thinking?: unknown; text?: unknown } | null | undefined;
	const value = typeof b?.thinking === "string" ? b.thinking : b?.text;
	return typeof value === "string" ? value : "";
}

/**
 * 按内容顺序重放一条 assistant 消息里尚未处理过的块 —— 登记与断组的唯一权威来源。
 *
 * | 块 | 动作 |
 * |---|---|
 * | `thinking` | 非空 → 断组；空的停在游标上（见下） |
 * | 非空 `text` | 断组 |
 * | 带 name 的 `memory_read` toolCall | 登记 |
 * | 不带 name 的 `memory_read` / 其它 toolCall | 断组 |
 *
 * 空 thinking 块停在游标上不推进，下一次更新带正文回来再判（与 `explored-group` 同口径）。
 */
export function replayMessage(message: unknown, argsIncomplete = false): number {
	const msg = message as { role?: string; content?: unknown } | null | undefined;
	if (!msg || msg.role !== "assistant" || !Array.isArray(msg.content)) return 0;
	arm();
	const state = getState();
	const key = contentKey(msg.content);
	const prev = state.cursor;
	if (prev && prev.contentKey === key && prev.done >= msg.content.length) return 0;
	const sameMessage =
		prev !== null && prev.done <= msg.content.length && blockKey(msg.content[prev.done - 1]) === prev.lastKey;
	let index = sameMessage ? prev!.done : 0;
	const from = index;
	for (; index < msg.content.length; index++) {
		const block = msg.content[index] as
			| { type?: string; name?: string; id?: string; arguments?: unknown; text?: string }
			| null;
		if (!block) continue;
		if (block.type === "thinking") {
			if (thinkingText(block).trim() === "") {
				if (index === msg.content.length - 1) break;
				continue;
			}
			beginBreak();
			continue;
		}
		if (block.type === "text") {
			if (typeof block.text === "string" && block.text.trim() !== "") beginBreak();
			continue;
		}
		if (block.type === "toolCall" && typeof block.name === "string" && typeof block.id === "string") {
			// 流式期间最后一块的参数还没收齐：停住游标等下一帧。
			if (argsIncomplete && index === msg.content.length - 1) break;
			state.seenIds.add(block.id);
			const kind = memoryGroupKindForTool(block.name);
			if (kind !== undefined && memoryArgName(block.arguments) !== "") {
				registerMember(block.id, block.arguments, kind);
			} else {
				beginBreak();
			}
		}
	}
	state.cursor = { contentKey: key, done: index, lastKey: blockKey(msg.content[index - 1]) };
	return index - from;
}

/** `user` 消息也断组。 */
export function noteUserMessage(): void {
	arm();
	beginBreak();
}

/**
 * `tool_call` 事件的兜底：带 name 的 `memory_read` 登记（幂等），其余一律断组。
 *
 * 内容重放已按正确位置断过的 id（`seenIds`）不再补断，避免 `tool_call` 事件晚于内容重放
 * 到达时把后面已经登记的组拆开（`bash-group` 同一条修法）。
 */
export function noteToolCall(id: string, toolName: string, args: unknown): void {
	arm();
	if (!isUsableId(id)) return;
	const state = getState();
	const kind = memoryGroupKindForTool(toolName);
	if (kind !== undefined && memoryArgName(args) !== "") {
		registerMember(id, args, kind);
		return;
	}
	if (!state.seenIds.has(id)) beginBreak();
}

/** 历史 `toolResult` 条目里的文本（`content` 里的 text 块按顺序拼接）。 */
function resultText(content: unknown): string {
	if (!Array.isArray(content)) return "";
	return content
		.filter((block) => (block as { type?: string } | null)?.type === "text")
		.map((block) => String((block as { text?: unknown }).text ?? ""))
		.join("\n");
}

function firstNonEmptyLine(text: string): string | undefined {
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (trimmed !== "") return trimmed;
	}
	return undefined;
}

/** 从 `memory_write` 结果的 details / 文本里取出回压警告行。 */
function writeLintLines(details: Record<string, unknown>, text: string): string[] {
	const lints: string[] = [];
	if (Array.isArray(details.lints)) {
		for (const lint of details.lints) {
			const value = lint && typeof lint === "object" ? (lint as { text?: unknown }).text : undefined;
			if (typeof value === "string") lints.push(...value.split("\n"));
		}
	}
	if (lints.length === 0) {
		const lines = text.split("\n");
		if (lines.length > 1) {
			const rest = lines.slice(1).join("\n").trim();
			if (rest !== "") lints.push(...rest.split("\n"));
		}
	}
	return lints;
}

/** 历史 `toolResult` 条目：补齐成员的展示信息、结局与就绪位（重建时不重发 `renderResult`）。 */
export function noteToolResult(message: unknown): void {
	arm();
	const msg = message as
		| {
				role?: string;
				toolCallId?: unknown;
				content?: unknown;
				details?: unknown;
				isError?: unknown;
		  }
		| null
		| undefined;
	if (!msg || msg.role !== "toolResult" || typeof msg.toolCallId !== "string") return;
	const group = getState().byId.get(msg.toolCallId);
	if (!group) return;
	const member = group.members.find((entry) => entry.id === msg.toolCallId);
	const text = resultText(msg.content);
	const lines = text.split("\n");
	const header = parseMemoryReadHeader(lines);
	const details = (msg.details ?? {}) as Record<string, unknown>;
	const outcome = classifyMemoryToolOutcome(msg.isError === true, msg.details);
	const isWrite = member?.kind === "write";
	const name = isWrite
		? typeof details.name === "string"
			? details.name
			: header.name
		: header.name;
	const type = isWrite
		? typeof details.type === "string"
			? details.type
			: header.type
		: header.type;
	const modified = isWrite
		? typeof details.modified === "string"
			? details.modified
			: header.modified
		: header.modified;
	const lints = isWrite ? writeLintLines(details, text) : undefined;
	setMemberResult(msg.toolCallId, {
		name,
		description: isWrite ? (outcome === "success" ? undefined : "") : header.description,
		type,
		modified,
		outcome,
		fallbackText: firstNonEmptyLine(text),
		lints,
	});
}

/**
 * 从历史条目重放一遍（`/resume` / `/fork` / `/reload`）。
 * pi 重建历史时不发 `message_*`，所以在这里按序走与流式同样的 `replayMessage` /
 * `noteUserMessage`，并从 `toolResult` 补齐结果信息。
 */
export function hydrateFromHistory(entries: unknown): void {
	arm();
	if (!Array.isArray(entries)) return;
	for (const entry of entries) {
		const message = (entry as { message?: unknown } | null)?.message ?? entry;
		const role = (message as { role?: string } | null)?.role;
		if (role === "user") noteUserMessage();
		else if (role === "assistant") replayMessage(message, false);
		else noteToolResult(message);
	}
}
