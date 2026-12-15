/**
 * background-tasks/group.ts —— 连续 `run_in_background` / `background_output` 调用折叠成**一整块**的共享状态。
 *
 * 用户 2026-12-13 定：一次起 5 个后台任务时，屏幕上原来是 5 个几乎一样的块 —— 每个都带
 * 自己的「已启动 / 命令 / 日志」三行，而且**每块都把整张总览表再贴一遍**（第 N 块里前 N-1
 * 行是重复的）。现在连续的调用折叠成一块：
 *
 * ```
 * • run_in_background (5 tasks)
 *   │ Started bg_5 in the background (pid 21615).
 *   │ Command: sleep 2; echo "task5: …"
 *   │ Log:…/bg-tasks/<session>/bg_5.log
 *   └ ┌──────┬──────────────────────────┬─────────┬──────┐
 *     │ bg_1 │ sleep 2; echo "task1: …   │ running │    0s │
 *     …
 *     │ → bg_5 │ sleep 2; echo "task5: … │ running │    0s │
 *     └──────┴──────────────────────────┴─────────┴──────┘
 * ```
 *
 * 三条已定的决定：
 *
 *   1. **只留一块画**，且画的是**最新已有结果**的那一块。用户原话：「`run_in_background`
 *      下面的三行内容只输出**当前创建出来**的任务的信息，然后下面是最新的表格」。那一块的
 *      结果里本来就带着**完整快照**（`details.tasks` / `tableNow` / `focusId` 是整张注册表），
 *      所以它不需要读别的块的数据 —— 其余块返回 0 行即可。这个取舍的价值在于「不搬运结果
 *      正文」：本模块只存顺序与「谁有结果了」，不存内容，渲染层各块仍然只读自己的 `details`。
 *
 *      **为什么是「最新已有结果」而不是「最后一块」**（2026-12-13 用户实测报回）：后者要等
 *      最后一个工具也返回结果才显示正文，五个任务在跑的那整段里区里只剩一行标题、下方空白，
 *      全部启动后才一次性跳出完整表格。改成「最新已出结果的那块」之后，第一个结果一到就有
 *      三行正文 + 表格，之后每回来一个就接力一次 —— 表格行数随之一行一行长起来。
 *   2. **标题带数量**：`(N tasks)` / `(N outputs)` / `(N kills)` 只在 N > 1 时出现（`render.ts` 的
 *      `taskCountSuffix` / `outputCountSuffix` / `killCountSuffix`），单块时标题与改这条之前逐字节相同 —— 历史块
 *      重放不变形。
 *   3. **展开态（ctrl+o）不折叠**：每块各画自己的正文。折叠是「默认视图」，要看全用 pi
 *      自己的展开键，与 explored-group 同一套口径。
 *
 * ## 断组规则（与 explored-group 同源，用户 2026-12-13 定）
 *
 * 一个分组 = **不被打断的最长连续同工具序列**（可跨 assistant 消息）。以下
 * 任一出现即封口：
 *
 *   - **非空** `thinking` 块（空块不断 —— `deepseek-flash` 每轮都会开一个空 thinking 块）
 *   - `user` 消息
 *   - 任何**其它**工具调用（换一种可折叠工具也算：`run_in_background` / `background_output` /
 *     `background_kill` 各自成组；`bg_wait` / bash 等直接封口）
 *
 * 不在列表里的一律不断 —— 换了 assistant 消息也不断（模型常在一条消息里连起几个，也会
 * 分两条消息起：实测 mc-heavy 会话就是 `text | bg` 然后下一条消息 `bg`）。
 *
 * ## 旁白（非空 `text`）为什么**不**断组（用户 2026-12-13 定）
 *
 * 用户给的规则是穷举的：**只在被 Think / 其它工具调用 / Explored 隔断时才不折叠**，旁白
 * 不在那个列表里 —— 它是模型对紧跟其后那个任务的解释，不是一个事件。
 *
 * 这条原先写的是「非空 `text` 断组：旁白属于它前面那组」。实测它是个**空操作**：扫遍
 * `~/.pi/agent/sessions` 全部 169 个会话，「两个 `run_in_background` 之间只隔着旁白」的
 * 情形**一例都没有**（旁白总是与别的工具调用一起出现），所以改不改它都是 44%。留着它
 * 反而把规则弄模糊了：现在的断组条件与用户那句话逐字对应。
 *
 * 真正切断零散任务的是「其它工具调用」（`01a26df7` 那次会话 5 个任务里有 4 个前面紧跟着
 * bash）。**那不是 bug，是这条规则本身**：它们中间确实插了别的东西，按用户定的口径不该折叠。
 *
 * ## 为什么是 `globalThis` 单例 + 为什么需要 armed 闸
 *
 * 渲染层（`index.ts` 的三个 renderer）与事件接线（`message_*` / `tool_call`）可能不在同一个
 * 模块实例里 —— pi 的加载器不保证，所以状态挂在 `globalThis` 上（与 `sandbox-mode.ts`、
 * `explored-group/registry.ts` 同一手法，`/reload` 之后也还是同一份）。
 *
 * armed 闸的理由同 explored-group：折叠靠「按 toolCallId 查表 → 命中就投 0 行」，而那张表
 * 跨会话存活；任何只拿固定 id 反复渲染组件的代码（渲染测试就是）只要撞上登记过的 id，
 * 那个块就会静默变成 0 行。真会话里 id 唯一，但那是运气不是设计。所以只有见过会话事件
 * （`session_start` / `message_*`）之后才认分组。
 *
 * ## 事件重放（历史 / 流式共用一套）
 *
 * 断组依据是**内容顺序**，只有 assistant 消息的 content 数组能提供它，所以权威来源是
 * `message_start` / `message_update` / `message_end` 的重放（`replayMessage`）。pi 在
 * `message_update` 里发的是 `{...partialMessage}` —— **每次都是新对象**，所以去重键必须用
 * **内容指纹**（长度 + 最后一个块的身份）而不是对象身份（详细教训见 explored-group 的
 * `replayMessage` 注释）。
 *
 * 历史重建（`/resume`、`/fork`）时 pi 不发 `message_*`，只有 `session_start`，所以那一次
 * 从 `ctx.sessionManager.buildContextEntries()` 重放一遍 —— 与流式期间走**同一个**函数。
 */

/** 参与折叠的工具名（本扩展自己注册的三个：起任务、读输出、杀任务）。 */
export const GROUPED_TOOL = "run_in_background";
export const GROUPED_OUTPUT_TOOL = "background_output";
export const GROUPED_KILL_TOOL = "background_kill";

/**
 * 某个工具名是否参与「连续调用折叠成一整块」（用户 2026-12-15 定：`background_output`
 * 与 `background_kill` 也折叠）。不同工具混进同一组会互相干扰（起任务 / 读输出 / 杀任务是
 * 三种不同的陈述），所以分组按工具名隔离（见 `register`）。
 */
export function isGroupedTool(name: unknown): name is string {
	return name === GROUPED_TOOL || name === GROUPED_OUTPUT_TOOL || name === GROUPED_KILL_TOOL;
}

/** 一个分组：成员是 toolCallId，顺序 = 调用顺序（**最后一个**是最新启动的那个）。 */
interface Group {
	/** 组内工具名：不同可折叠工具不混进同一个组。 */
	tool: string;
	members: string[];
	/**
	 * 已经有**结果**到达的成员（`renderResult` 时登记）。
	 *
	 * 谁是「画正文的那一块」靠它判：从后往前找第一个已有结果的成员。没有它就只能等到
	 * 最后一个成员也出结果才显示正文 —— 那是实测报回来的观感问题（用户 2026-12-13：
	 * 五个任务在跑时区里只剩一行标题、下方空白，任务全部启动后才一次性跳出完整表格）。
	 */
	ready: Set<string>;
}

interface GroupState {
	/** 当前开着（还能继续吸收成员）的分组；`null` = 下一个调用要开新组。 */
	open: Group | null;
	/** id → 所属分组（渲染层 O(1) 查）。 */
	byId: Map<string, Group>;
	/**
	 * 成员 id → 「叫醒这块重渲」的回调（`renderCall` 里登记）。
	 *
	 * 为什么需要：折叠与否取决于**分组里现在有几个成员**，而先画出来的那几块在下一个
	 * 成员登记时必须重新判一次 —— 它们要从「画正文」变成「0 行」。pi 只会在
	 * `invalidate()` 之后重渲某个块，所以这里存下入口。
	 */
	invalidators: Map<string, () => void>;
	/**
	 * 当前正在追的 assistant 消息（见文件头「事件重放」）。
	 *
	 * - `contentKey`：已处理到的那一段的**内容指纹**
	 * - `done`：处理到第几个块
	 * - `lastKey`：**第 `done` 个块**的身份，用来区分「同一条消息的追加」与「一条新消息」
	 */
	cursor: { contentKey: string; done: number; lastKey: string } | null;
	/** 是否已接手（见过会话事件）。见文件头「armed 闸」。 */
	armed: boolean;
}

const STATE_KEY = "pi-background-tasks-group-state";

function getState(): GroupState {
	const host = globalThis as unknown as Record<string, GroupState | undefined>;
	let state = host[STATE_KEY];
	if (!state) {
		state = { open: null, byId: new Map(), invalidators: new Map(), cursor: null, armed: false };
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
 *
 * 分组本身只是画法，不影响行为；但 `byId` 是进程级的，若不清，`/clear` 之后的块理论上可能
 * 撞上旧 id 而被静默折叠。清完由 `hydrateFromHistory` 重新登记，所以历史不会丢。
 */
export function resetGroups(): void {
	const state = getState();
	state.open = null;
	state.byId.clear();
	state.invalidators.clear();
	state.cursor = null;
}

/** 封口：下一个 `run_in_background` 开新组。分组本身里的成员不受影响（已画出来的照旧）。 */
export function beginBreak(): void {
	getState().open = null;
}

/** 登记「叫醒这块重渲」的入口（`renderCall` / `renderResult` 每次都会调，幂等）。 */
function setMemberInvalidate(id: string | undefined, invalidate: () => void): void {
	if (!isUsableId(id)) return;
	getState().invalidators.set(id, invalidate);
}

/**
 * 渲染层入口：登记本块**并**存下它的重渲入口（`renderCall` / `renderResult` 都调它）。
 *
 * 两个动作绑在一起，因为它们的调用点总在一起；分开写只会读出一堆重复两行的调用。
 */
export function registerWithInvalidate(id: string | undefined, invalidate: () => void, tool: string = GROUPED_TOOL): void {
	setMemberInvalidate(id, invalidate);
	register(id as string, tool);
}

/**
 * 分组成员变动后叫醒**同组已有的**成员重判折叠态。
 *
 * 只叫同组：别的组的大小没变，它们的状态不可能变（叫了只是白重渲）；而本组的老成员在
 * 新成员加入那一刻从「最后一块」变成「被覆盖的前缀」，必须重画成 0 行。
 */
function notifyGroupMembers(group: Group, exceptId: string): void {
	const state = getState();
	for (const id of group.members) {
		if (id === exceptId) continue;
		state.invalidators.get(id)?.();
	}
}

/** 合法的 toolCallId 才进表（渲染测试里的假 ctx 没有 id，不能因此并成一组）。 */
function isUsableId(id: unknown): id is string {
	return typeof id === "string" && id !== "";
}

/**
 * 登记一个成员（**幂等**）：已在某个组里 → 原样返回那个组；否则并进当前开着的那组，
 * 没有开着的组就开一个。
 *
 * 幂等是重放正确性的前提：`message_update` 会把整段 content 反复送来，同一个 id 会被登记
 * 很多次 —— 若每次都新开组，5 个块会变成 5 个只有自己的组。
 *
 * **未 armed 时不登记**：分组表是进程级的，而渲染测试会拿固定 toolCallId 反复构造组件；
 * 没开闸就不该有任何块被折叠（详见文件头）。真会话里 `message_start` / `session_start`
 * 一定先于第一个块渲染。
 */
export function register(id: string, tool: string = GROUPED_TOOL): Group | null {
	if (!isArmed() || !isUsableId(id)) return null;
	const state = getState();
	const existing = state.byId.get(id);
	if (existing) return existing;
	// 同工具的连续调用归同一组；换了工具就另开一组（`run_in_background` 与
	// `background_output` 不混在一起）。
	if (!state.open || state.open.tool !== tool) state.open = { tool, members: [], ready: new Set() };
	const group = state.open;
	group.members.push(id);
	state.byId.set(id, group);
	// 新成员加入 ⇒ 它成了最新成员（分组里一个结果都没有时由它画标题），而前面那块要从
	// 「画正文」变成「0 行」，所以主动把同组已有的成员重渲一次。
	notifyGroupMembers(group, id);
	return group;
}

/**
 * 「画正文的那一块」是哪个成员：**从后往前第一个已有结果的**，一个都没有就退化成最新成员。
 *
 * 为什么是「最新已有结果」而不是「最后一块」：后者要等全部任务都回来才显示正文，中间那整段
 * 只看得见一行标题（用户 2026-12-13 实测报的观感问题）。前者是递减的可见反馈 —— 谁刚回来
 * 就显示谁，表格行数随之一行一行长起来，最后停在最新那一块。
 *
 * 退回「最新成员」只发生在一个结果都没有时（还在流式 / 刚开始 spawn）：那时它至少能把标题
 * 与数量画出来，比整块空白强。
 */
function leaderOf(group: Group): string | undefined {
	for (let index = group.members.length - 1; index >= 0; index -= 1) {
		const id = group.members[index]!;
		if (group.ready.has(id)) return id;
	}
	return group.members[group.members.length - 1];
}

/**
 * 某块的结果到了（`renderResult` 里调）—— 它会**抢走**「画正文」的位置。
 *
 * 抢到之后必须叫醒原来那块，否则它会一直停在「画正文」的旧状态：pi 只在收到
 * `invalidate()` 时才重画，而结果到达本身只重画**自己**那一块。
 *
 * 幂等：同一块的重复结果直接返回（不会重复叫醒）。
 */
export function markResultArrived(id: string | undefined): void {
	if (!isUsableId(id)) return;
	const state = getState();
	const group = state.byId.get(id);
	if (group === undefined || group.ready.has(id)) return;
	const previous = leaderOf(group);
	group.ready.add(id);
	// 领导没换（已经由更新的成员出过结果）就不必叫醒任何人。
	if (leaderOf(group) === previous) return;
	notifyGroupMembers(group, id);
}

/** 渲染层入口：确保本块已登记（未 armed 时返回 `null`，即「不参与折叠」）。 */
export function ensureGrouped(id: string | undefined): Group | null {
	if (!isArmed()) return null;
	return register(id as string);
}

/** 本块所属分组的大小（未登记 / 未 armed → 0）。 */
export function groupMemberCount(id: string | undefined): number {
	if (!isArmed() || !isUsableId(id)) return 0;
	return getState().byId.get(id)?.members.length ?? 0;
}

/**
 * 本块是否应当**一行都不画**（折叠掉）。
 *
 * 只要它已经被同组另一块顶替成「不是画正文的那一块」就折叠 —— 顶替者确实是**最新已有结果**
 * 的成员（见 `leaderOf`），所以区里始终看得到最新的一条真实信息。
 * 展开态（`expanded`，ctrl+o）一律不折叠 —— 那时每块画自己的正文，是「看全部」的出口。
 */
export function shouldCollapseGroupedBlock(id: string | undefined, expanded: boolean): boolean {
	if (expanded) return false;
	if (!isArmed() || !isUsableId(id)) return false;
	const group = getState().byId.get(id);
	if (group === undefined || group.members.length < 2) return false;
	return leaderOf(group) !== id;
}

/** 单个块的身份：工具块用 id，其余用类型。 */
function blockKey(block: unknown): string {
	const b = block as { id?: string; type?: string } | undefined;
	return b?.id ?? b?.type ?? "";
}

/**
 * 内容指纹：长度 + 最后一个块的 id（工具块）或其类型（thinking / text）。
 *
 * thinking 块额外带上正文长度：还没吐出第一个 delta 的空 thinking 块会停在游标上等下一次
 * 更新（见 `replayMessage`），指纹不含长度的话那次「空 → 有字」的更新会被去重挡掉，
 * 于是真 Think 到达时不断组，分组反而吞掉一段看得见的推理。
 */
function contentKey(content: unknown[]): string {
	const last = content[content.length - 1] as { type?: string; thinking?: unknown } | undefined;
	const thinkingSize = last?.type === "thinking" && typeof last.thinking === "string" ? `:${last.thinking.length}` : "";
	return `${content.length}:${blockKey(last)}${thinkingSize}`;
}

/** thinking 块的正文（真实字段是 `thinking`；历史夹具里也出现过 `text`，两种都收）。 */
function thinkingText(block: unknown): string {
	const b = block as { thinking?: unknown; text?: unknown } | null | undefined;
	const value = typeof b?.thinking === "string" ? b.thinking : b?.text;
	return typeof value === "string" ? value : "";
}

/**
 * 按**内容顺序**重放一条 assistant 消息里尚未处理过的块 —— 登记与断组的唯一权威来源。
 *
 * 逐块语义：
 *
 * | 块 | 动作 |
 * |---|---|
 * | `thinking` | 非空 → 断组；空的停在游标上（见下） |
 * | `text` | 不断组（旁白，见文件头） |
 * | `run_in_background` / `background_output` / `background_kill` 的 toolCall | 登记（同工具归一组，换工具开新组） |
 * | 其它 toolCall | 断组 |
 *
 * 空 thinking 块的处理与 explored-group 逐字一致：pi 在 `content_block_start` 就把块塞进
 * content（`thinking: ""`），正文随后才到 —— 所以**最后一块**是空 thinking 时停在那里、
 * 不推进游标，下一次更新再判（`contentKey` 含正文长度，那一帧不会被去重挡掉）；它若到
 * 结束都是空的（后面跟了别的块），游标最多落后一块，下一帧重看一遍，无副作用。
 */
export function replayMessage(message: unknown): number {
	const msg = message as { role?: string; content?: unknown } | null | undefined;
	if (!msg || msg.role !== "assistant" || !Array.isArray(msg.content)) return 0;
	arm();
	const state = getState();
	const key = contentKey(msg.content);
	// 指纹相同 = 同一条消息的那一段已经处理过
	if (state.cursor && state.cursor.contentKey === key) return 0;
	// 指纹已经不同了，所以只能靠**已处理过的那个前缀**来认「追加」还是「新消息」：
	// 把上次游标位置的块拿出来对一下，对得上就是同一条消息又长长了。
	const prev = state.cursor;
	const sameMessage = prev !== null && prev.done <= msg.content.length && blockKey(msg.content[prev.done - 1]) === prev.lastKey;
	let index = sameMessage ? prev!.done : 0;
	const from = index;
	for (; index < msg.content.length; index++) {
		const block = msg.content[index] as
			| { type?: string; name?: string; id?: string; text?: string }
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
			// 旁白**不断组**（用户 2026-12-13 第二轮定，理由见文件头「旁白为什么不断组」）：
			// 模型几乎每条后台任务前面都会说一句，把它当边界会让零散建立的任务永远折叠不起来。
			continue;
		}
		if (block.type === "toolCall" && typeof block.name === "string" && typeof block.id === "string") {
			if (isGroupedTool(block.name)) register(block.id, block.name);
			else beginBreak();
		}
	}
	state.cursor = { contentKey: key, done: index, lastKey: blockKey(msg.content[index - 1]) };
	return index - from;
}

/** `user` 消息也断组（新一轮提问之后不该和上一轮起的任务并在一起）。 */
export function noteUserMessage(): void {
	arm();
	beginBreak();
}

/**
 * 从历史条目重放一遍（`/resume` / `/fork` / `/reload`）。
 *
 * pi 重建历史时不发 `message_*` 事件 —— `renderInitialMessages()` 只构造
 * `ToolExecutionComponent` 然后渲染。于是历史里那几块只能靠渲染时的 `register` 登记，而
 * 登记顺序取决于渲染顺序、且没有断组信号（Thinking / 其它工具都不发事件）——
 * 结果会把一段不相连的历史并成一个大组。所以在这里用 `buildContextEntries()` 按顺序
 * 重放一遍，走的是与流式期间**同一个** `replayMessage` / `noteUserMessage`。
 *
 * 历史长这样：`{ role: "user" }` 之后跟一条 `{ role: "assistant" }`。只传 message 就够了，
 * 本模块不关心别的事件。
 */
export function hydrateFromHistory(entries: unknown): void {
	// 先开闸再判内容：即使这次没有任何历史（新会话的第一帧就是它），也应当从现在起参与折叠。
	arm();
	if (!Array.isArray(entries)) return;
	for (const entry of entries) {
		const message = (entry as { message?: unknown } | null)?.message ?? entry;
		if ((message as { role?: string } | null)?.role === "user") noteUserMessage();
		else replayMessage(message);
	}
}

/**
 * `tool_call` 事件的兜底：可折叠的工具登记，**其余一律断组**。
 *
 * 为什么还需要它：`message_*` 重放已经覆盖了 assistant content 里的每个工具调用，但
 * 「模型先起了一个任务、随后调 `background_output` 读它」这类序列里，只有事件侧能保证
 * 断组与真实执行顺序一致（重放只看内容顺序，而 content 里可能只有一部分块）。
 */
export function noteToolCall(toolName: string, id: string): void {
	arm();
	if (isGroupedTool(toolName)) {
		register(id, toolName);
		return;
	}
	beginBreak();
}
