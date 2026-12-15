/**
 * bash-group / group —— 连续「非只读 bash」折叠成一个 `Bash` 块的共享状态 + 断组规则。
 *
 * 用户 2026-12-13 定。形态见 `render.ts` / `title.ts`；判定复用 `../explored-group/classify.ts`。
 *
 * ## 一个分组 = 同一断点区间内全部非只读 bash（可跨 assistant 消息，也可跨 Explored）
 *
 * 用户 2026-12-15 定：Explored 与 Bash 互不打断，交替出现时各自就近并进同一区间里那个
 * 类别的组（没有才新建）。以下任一出现才封口（与 `explored-group` / `background-tasks`
 * 同一套断组语言，两个组都封）：
 *
 *   - **非空** `thinking` 块（空块不断，理由见 `replayMessage`）
 *   - assistant 的**非空** `text`（旁白）
 *   - `user` 消息
 *   - 不可折叠的**非 bash** 工具调用（`edit` / `write` / 读 SKILL.md / 其它）
 *
 * 只读 bash 归 `Explored`（`classifyBash(...).kind !== null`）；`read` / `grep` / `find` /
 * `ls` / `glob` 这些可折叠的 Explored 工具也**不**打断 Bash 组。
 *
 * 不在列表里的一律不断：换 assistant 消息不断（模型常分两条消息连发命令），隔着 Explored
 * 动作也不断。
 *
 * ## 归属让位：已被 `Explored` 认领的 id 一律不碰
 *
 * 流式期间 `isPendingArgs` 只把 `command === ""` 当 pending，所以一条**非空的部分命令**会
 * 立刻被分类。于是存在这条真实路径：`grep -n foo`（只读 → 进 `Explored`）在后续 delta 里
 * 长成 `grep -n foo > out.txt`（写重定向 → 不可折叠）。`explored-group` 的登记**幂等且
 * 从不反注册**，所以归属在它认领那一刻就定了 —— 我们只要不抢，就永远不会「一个块两个组长」。
 *
 * 所以 `register` 里有一道 `exploredGroupOf(id) !== undefined → return null`。这是**只读
 * import**，不改 `explored-group` 一个字符。代价：这类块不会出现在 `Bash` 里，但它本来就
 * 是 `Explored` 里的一行 —— 观感与改这条之前完全一致。
 *
 * ## 为什么是 `globalThis` 单例 + armed 闸
 *
 * 两个扩展（`index.ts` 的接线与 `bash-command-collapse.ts` 的渲染层）要读同一份状态，而 pi
 * 的加载器**不保证**给它们同一个模块实例（`explored-group/registry.ts` 与
 * `background-tasks/group.ts` 都记过这条实测）。armed 闸的理由同它们：折叠靠「按
 * toolCallId 查表 → 命中就投 0 行」，那张表跨会话存活，任何拿固定 id 反复渲染组件的代码
 * （渲染测试就是）撞上登记过的 id 就会静默变 0 行。
 *
 * ## 事件重放：去重靠内容指纹，不靠消息对象
 *
 * `message_update` 每次发 `{...partialMessage}` —— **每次都是新对象**，拿对象当键的
 * `WeakMap` 永远命中不了，于是每个 token 更新都会重新从 `content[0]` 跑一遍、每轮再断一次组
 *（用户实测表现为「每个工具块自成一组」）。所以游标用**内容指纹**：
 * `content.length + 最后一个块的身份`（thinking 块额外带正文长度，见 `contentKey`）。
 *
 * 纯逻辑、零 pi 依赖（只 import 两个 explored-group 纯函数），`node --test` 直跑。
 */

import { classifyBash, classifyToolCall, isPendingArgs, isStreamingAmbiguous as isStreamingAmbiguousCommand } from "../explored-group/classify.ts";
import { groupOf as exploredGroupOf } from "../explored-group/registry.ts";
import type { GroupCounts } from "./title.ts";

/** 一个分组。成员的**参数与状态**存在旁表里（见 `BashGroupState`），这里只留顺序。 */
export interface BashGroup {
	/** 组长（第一个成员）的 toolCallId —— 只由它画整棵树，其余成员投 0 行。 */
	leaderId: string;
	/** 成员 id，顺序 == 登记顺序 == 调用顺序。 */
	members: string[];
}

export type MemberStatus = "running" | "ok" | "error";

interface BashGroupState {
	/** 当前打开（还能吸收成员）的分组；`null` = 下一个可折叠 bash 开新组。 */
	open: BashGroup | null;
	/** id → 所属分组（渲染层 O(1) 查）。 */
	byId: Map<string, BashGroup>;
	/** id → 该成员的 args（渲染时取 `command` / `timeout`）。 */
	argsById: Map<string, unknown>;
	/** id → 状态。 */
	status: Map<string, MemberStatus>;
	/**
	 * 已经「吐完参数」的 id 集合 —— 正文只显示 ready 的成员。
	 *
	 * 需要独立集合而不只看旁表：就绪信号走**事件侧**（`message_end`），而登记既可能早于它
	 *（实时流：`message_update` 先到），也可能晚于它（`/resume`：`hydrateFromHistory` 先跑、
	 * 组件后构造）。迟登记的成员在 `register()` 里从这里补上就绪位。
	 */
	readyIds: Set<string>;
	/** 组长 id → 触发它重渲的函数（`renderCall` 里登记）。 */
	leaderInvalidate: Map<string, () => void>;
	/** 当前正在追的 assistant 消息（内容指纹游标，见文件头）。 */
	cursor: { contentKey: string; done: number; lastKey: string } | null;
	/**
	 * `replayMessage` 已经按**内容顺序**处理过的 toolCallId。
	 *
	 * 与 explored-group 同一目的：`tool_call` 事件在整条消息流完之后才逐个发，content 里
	 * 有的不可折叠工具（`edit` / `write` …）已由重放按正确位置断过组，事件侧不得再补一次
	 * 「迟到的断点」；只有 content 里没有的（codemode 嵌套调用）才由 `noteToolCall` 补断。
	 */
	seenIds: Set<string>;
	/** 是否已接手（见过会话事件）。见文件头「armed 闸」。 */
	armed: boolean;
}

const STATE_KEY = "pi-bash-group-state";

function getState(): BashGroupState {
	const host = globalThis as unknown as Record<string, BashGroupState | undefined>;
	let state = host[STATE_KEY];
	if (!state) {
		state = {
			open: null,
			byId: new Map(),
			argsById: new Map(),
			status: new Map(),
			readyIds: new Set(),
			leaderInvalidate: new Map(),
			cursor: null,
			seenIds: new Set(),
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
 *
 * `byId` 是进程级的，不清的话 `/clear` 之后的块理论上可能撞上旧 id 被静默折叠。清完由
 * `hydrateFromHistory` 重新登记，所以历史不会丢。
 */
export function resetGroups(): void {
	const state = getState();
	state.open = null;
	state.byId.clear();
	state.argsById.clear();
	state.status.clear();
	state.readyIds.clear();
	state.leaderInvalidate.clear();
	state.cursor = null;
	state.seenIds.clear();
}

/** 封口：下一个可折叠 bash 开新组。已画出来的成员不受影响。 */
export function beginBreak(): void {
	getState().open = null;
}

/** 命令是不是空的（非字符串也算空）—— 用于「不要用空参数覆盖已有参数」。 */
function isEmptyCommand(args: unknown): boolean {
	const command = (args as { command?: unknown } | null | undefined)?.command;
	return typeof command !== "string" || command === "";
}

/** 只读 bash 判定：`classifyBash` 给出非 null 的 kind 就是「归 Explored」那一类。 */
function isReadOnlyBash(args: unknown): boolean {
	const command = (args as { command?: unknown } | null | undefined)?.command;
	if (typeof command !== "string") return false;
	return classifyBash(command).kind !== null;
}

/**
 * 流式期间「只读」的结论还靠不靠得住 —— 直接转给 `explored-group/classify.ts` 那一份，
 * 两个扩展用**同一套口径**，否则一个等一帧、一个不等，归属依旧会错。
 */
function isStreamingAmbiguous(args: unknown, argsIncomplete: boolean): boolean {
	const command = (args as { command?: unknown } | null | undefined)?.command;
	if (typeof command !== "string") return false;
	// 只对「本来会判成只读」的帧有意义：非只读的结论不会被后续字符翻成只读。
	if (!isReadOnlyBash(args)) return false;
	return isStreamingAmbiguousCommand(command, argsIncomplete);
}

/**
 * 把一个 id 从它所在的 Bash 组里**移出**（反向让位时用）。
 *
 * 为什么必须能移出：`isPendingArgs` 只把 `command === ""` 当 pending，所以任何**非空的
 * 流式前缀**都会立即分类 —— `git` / `git s` 的子命令为空 ⇒ `classifyBash` 给 `kind: null`
 * ⇒ 先被本组登记；下一帧长成 `git status` 时它是**只读**、被 `Explored` 认领。
 * 此时两个组会同时持有这个 id（`Explored` 画自己的树、而本组把其他成员全当成员投 0 行），
 * 屏幕上就是「命令消失」。
 *
 * 移出后三种收尾：组空 → 丢弃；被移出的是组长 → 从剩下的成员里重选组长；否则只重渲。
 */
function evictFromGroup(state: BashGroupState, id: string, group: BashGroup): void {
	group.members = group.members.filter((member) => member !== id);
	state.byId.delete(id);
	state.argsById.delete(id);
	state.status.delete(id);
	state.readyIds.delete(id);
	state.leaderInvalidate.delete(id);
	if (group.members.length === 0) {
		if (state.open === group) state.open = null;
		return;
	}
	if (group.leaderId === id) {
		// 组长被移出 → 重选第一个剩下的成员，并把「重渲」登记转移给它。
		group.leaderId = group.members[0]!;
		notifyGroupMembers(group, "");
		return;
	}
	notifyGroupMembers(group, id);
}

/**
 * 登记一个成员（**幂等**）。
 *
 * 返回 `null` 的四种情况，语义各不相同：
 *   - 未 armed —— 本扩展没接手，不该折叠任何东西
 *   - 已被 `Explored` 认领 —— **让位**（见文件头）
 *   - 参数还没到齐 —— 调用方应等下一帧，**不要**据此断组
 *   - 只读 bash —— 归 `Explored`，调用方（`noteToolCall`）据此封口
 */
export function register(id: string, args: unknown, argsIncomplete = false): BashGroup | null {
	if (!isArmed() || id === "") return null;	const state = getState();
	// 归属让位**必须在「已登记」之前判**（审查发现的 P1，2026-12-13）：
	// `git` → `git s` → `git status` 这条流式路径上，前两帧会被本组登记（子命令为空
	// ⇒ 不可折叠），第三帧才被 `Explored` 认领。只判一次的话那个 id 会永远留在两个组里，
	// 而 `renderCall` 里 `Explored` 的早返回先命中 ⇒ 本组没有组长画组头，其余成员投 0 行
	// ⇒ 屏幕上那几条命令**彻底消失**。所以每一帧都重新判，认出被认领就反向让位。
	const existing = state.byId.get(id);
	if (exploredGroupOf(id) !== undefined) {
		if (existing) evictFromGroup(state, id, existing);
		return null;
	}
	if (existing) {
		// 幂等：刷新 args（流式里参数会一片片长出来），不重复加成员。
		//
		// **空的命令不覆盖已有的非空命令**（审查发现的 P2，2026-12-13）：
		// `argsById` 一旦被一个空 `command` 覆盖，正文就会变成空串、块从两行退化成
		// 一行（只剩组头）。流式参数只会变长，所以「保留那个非空的」永远是正确的选择。
		if (!isEmptyCommand(args)) state.argsById.set(id, args);
		return existing;
	}
	// 参数没到齐：不下结论。
	if (isPendingArgs("bash", args)) return null;
	// 流式期间「只读」的结论可能被后续字符推翻（`cd X && cat` → `cd X && cat > f`）。
	// 这一帧**两边归属都不能定**：我们不入组、也不替 Explored 做判断，等最后一帧。
	// 这就是那个实测回归的修复点 —— 以前它只能被当「不可折叠」，于是 Explored 抢先认领、
	// 永不释放，这条命令就再也折叠不了（用户 2026-12-13 报的「某类命令漏折」）。
	if (isStreamingAmbiguous(args, argsIncomplete)) return null;
	// 只读 bash 归 Explored。
	if (isReadOnlyBash(args)) return null;

	if (!state.open) state.open = { leaderId: id, members: [] };
	const group = state.open;
	group.members.push(id);
	state.byId.set(id, group);
	state.argsById.set(id, args);
	state.status.set(id, "running");
	notifyGroupMembers(group, id);
	return group;
}

/** 渲染层入口：未 armed 时返回 `null`（= 不参与折叠，走原有渲染）。 */
export function ensureRegistered(id: string, args: unknown, argsIncomplete = false): BashGroup | null {
	if (!isArmed()) return null;
	return register(id, args, argsIncomplete);
}

/** 本块属于哪个 Bash 组（未登记 → `undefined`）。 */
export function groupOfBash(id: string): BashGroup | undefined {
	return getState().byId.get(id);
}

/** 本块是不是组长。组长负责画整棵树，其余成员投 0 行。 */
export function isLeader(id: string): boolean {
	const group = getState().byId.get(id);
	return group !== undefined && group.leaderId === id;
}

/** 组长登记「重渲我自己」的回调（`renderCall` 里调，幂等）。 */
export function setLeaderInvalidate(id: string, fn: () => void): void {
	getState().leaderInvalidate.set(id, fn);
}

/** 叫醒组里**除自己以外**的成员重判。新成员加入 / 领导变化时用。 */
function notifyGroupMembers(group: BashGroup, exceptId: string): void {
	const state = getState();
	for (const id of group.members) {
		if (id === exceptId) continue;
		state.leaderInvalidate.get(id)?.();
	}
}

/** 叫醒组长重渲（组长还没渲染过时回调不存在 —— 那次渲染自然会带上最新状态）。 */
export function notifyLeader(group: BashGroup): void {
	getState().leaderInvalidate.get(group.leaderId)?.();
}

/** 该成员是否已吐完参数（可以进正文）。未登记 → 视为已就绪，不影响调用方。 */
export function isMemberReady(id: string): boolean {
	const state = getState();
	if (!state.byId.has(id)) return true;
	return state.readyIds.has(id);
}

/** 成员的 args（未登记 → `undefined`）。 */
export function argsOf(id: string): unknown {
	return getState().argsById.get(id);
}

/** 标记一个成员的参数已吐完。**只在第一次置位时**叫醒组长重渲。 */
export function markMemberReady(id: string): void {
	const state = getState();
	const first = !state.readyIds.has(id);
	state.readyIds.add(id);
	const group = state.byId.get(id);
	if (!group || !first) return;
	notifyLeader(group);
}

/**
 * 一条 assistant 消息**流完了** → 它里面所有工具调用的参数都收齐了。
 *
 * 这是主信号：pi 的时序是「消息流完 → 再执行工具」，所以 `message_end` 就是「命令吐完」
 * 那一刻。用事件侧而不是在 `renderCall` 里判 `argsComplete`：后者把就绪与否绑在了
 *「这个块自己渲染过几次」上，而树是由**组长**渲染的 —— 两者不一定同步。
 */
export function markMessageReady(message: unknown): void {
	const msg = message as { role?: string; content?: unknown } | null | undefined;
	if (!msg || msg.role !== "assistant" || !Array.isArray(msg.content)) return;
	for (const block of msg.content) {
		const b = block as { type?: string; id?: string } | null;
		if (b?.type === "toolCall" && typeof b.id === "string") markMemberReady(b.id);
	}
}

/** 渲染时的开闸兜底：`argsComplete` 或结果已回，都说明参数不再变。 */
export function markReadyIfSettled(id: string, argsComplete: boolean, isPartial: boolean): void {
	if (!argsComplete && isPartial) return;
	markMemberReady(id);
}

/** 更新成员状态。状态真的变了才叫醒组长重渲。 */
export function setMemberStatus(id: string, status: MemberStatus): void {
	const state = getState();
	const group = state.byId.get(id);
	if (!group) return;
	if (state.status.get(id) === status) return;
	state.status.set(id, status);
	notifyGroupMembers(group, id);
}

/**
 * 中止 / 报错：把当前开着的组里所有还在跑的成员置 `error`。
 *
 * 为什么需要它：pi 在 `message_end` 的 `aborted` / `error` 分支上对 pending 工具只调
 * `updateResult(...)`，**不发 `tool_execution_end`**（`interactive-mode.js`）。只靠
 * `tool_execution_end` 的话那些成员会永远停在 `running`，组头就永久显示 `N running`。
 *
 * 不引入第四种状态：这套界面的语言只有三态（在跑 / 成功 / 失败），命令没跑完算失败是可读
 * 的，也比「永久在跑」诚实。
 */
export function failRunningMembers(): void {
	const state = getState();
	const group = state.open;
	if (!group) return;
	for (const id of group.members) {
		if (state.status.get(id) === "running") state.status.set(id, "error");
	}
	if (group.members.length > 0) notifyGroupMembers(group, "");
}

/** 组头计数：total 是成员总数，其余按状态分桶。 */
export function countsFor(group: BashGroup): GroupCounts {
	const state = getState();
	let ok = 0;
	let error = 0;
	let running = 0;
	for (const id of group.members) {
		const status = state.status.get(id) ?? "running";
		if (status === "ok") ok += 1;
		else if (status === "error") error += 1;
		else running += 1;
	}
	return { total: group.members.length, ok, error, running };
}

/**
 * 「正文该显示谁」：**从后往前第一个已吐完参数的成员**。
 *
 * 正在执行的成员也算（正文要能显示当前那条命令）；一个都没有 → `undefined`（那时连正文
 * 都不画，组头也一并不画，见 `render.ts`）。
 */
export function latestReadyMember(group: BashGroup): string | undefined {
	const state = getState();
	for (let index = group.members.length - 1; index >= 0; index -= 1) {
		const id = group.members[index]!;
		if (state.readyIds.has(id)) return id;
	}
	return undefined;
}

/** 单个块的身份：工具块用 id，其余用类型。 */
function blockKey(block: unknown): string {
	const b = block as { id?: string; type?: string } | undefined;
	return b?.id ?? b?.type ?? "";
}

/**
 * 内容指纹：长度 + 最后一个块的身份。
 *
 * thinking 块额外带上正文长度：还没吐出第一个 delta 的空 thinking 块会停在游标上等下一次
 * 更新（见 `replayMessage`）。指纹不含长度的话那次「空 → 有字」的更新跟上一帧一模一样，
 * 会被去重直接挡掉 —— 于是真 Think 到达时不断组，分组反而吞掉一段看得见的推理。
 *
 * toolCall 块额外带上**参数的 JSON 指纹**（2026-12-13 实现时由用例发现）：工具参数是流式
 * 一片片到达的，只算块 id 的话「空命令」与「命令到齐」两帧的指纹相同，第二帧会被去重挡掉、
 * 那个成员永远不会登记（真实流程里 `tool_call` / `renderCall` 会补上，但那时分组顺序已经
 * 不可靠）。带上参数指纹后，参数一变指纹就前进，重放能看到它。
 */
function contentKey(content: unknown[]): string {
	const last = content[content.length - 1] as
		| { type?: string; thinking?: unknown; id?: string; arguments?: unknown }
		| undefined;
	const thinkingSize =
		last?.type === "thinking" && typeof last.thinking === "string" ? `:${last.thinking.length}` : "";
	// 只对 toolCall 加参数指纹（其它块没有 arguments）。用长度而不是整串 JSON：
	// 这只是一道「变了没有」的闸，不需要可逆，也不需要稳定。
	const argsSize =
		last?.type === "toolCall" && last.arguments !== undefined
			? `:${JSON.stringify(last.arguments)?.length ?? 0}`
			: "";
	return `${content.length}:${blockKey(last)}${thinkingSize}${argsSize}`;
}

/** thinking 块的正文（真实字段是 `thinking`；测试夹具历史上也写过 `text`，两种都收）。 */
function thinkingText(block: unknown): string {
	const b = block as { thinking?: unknown; text?: unknown } | null | undefined;
	const value = typeof b?.thinking === "string" ? b.thinking : b?.text;
	return typeof value === "string" ? value : "";
}

/**
 * 按**内容顺序**重放一条 assistant 消息里**尚未处理过**的块 —— 断组与登记的权威来源。
 *
 * | 块 | 动作 |
 * |---|---|
 * | `thinking` | 非空 → 封口；空的停在游标上（见下） |
 * | 非空 `text` | 封口 |
 * | bash 且只读 | 不断（归 `Explored`；若曾有流式前缀入组则移出） |
 * | bash 且参数未到齐 | 什么都不做（既不断也不登记） |
 * | bash 且可折叠 | 登记 |
 * | 可折叠的非 bash toolCall（`read` / `grep` / `find` / `ls` / `glob`） | 不断（归 `Explored`） |
 * | 不可折叠的非 bash toolCall（`edit` / `write` / 读 SKILL.md / …） | 封口 |
 *
 * **空 thinking 不断组**（与 `explored-group` 逐字一致，用户 2026-10-18 定）：`deepseek-flash`
 * 这类路由每轮都会开一个 thinking 块，没有推理时就是一个空块；它把组拆了就会表现为
 *「中间明明没有 Think，相邻两个分组却没合并」。同理 `text` 也只有 `trim()` 非空才断。
 *
 * **最后一格是空 thinking 时停在那里、不推进游标**：pi 在 `content_block_start` 就把块塞进
 * content（`thinking: ""`），正文随后才到一个 delta。停住 + `contentKey` 含正文长度 ⇒ 那一帧
 * 不会被去重挡掉，下一次更新带着文本回来再判。它若到结束都是空的，游标最多落后一块，
 * 下一帧重看一遍，无副作用。
 */
export function replayMessage(message: unknown, argsIncomplete = false): number {
	const msg = message as { role?: string; content?: unknown } | null | undefined;
	if (!msg || msg.role !== "assistant" || !Array.isArray(msg.content)) return 0;
	arm();
	const state = getState();
	const key = contentKey(msg.content);
	const prev = state.cursor;
	// 指纹相同**且上次已经走完**才跳过：流式期间对参数未到齐的最后一块会停在游标上
	// （`done < content.length`），若与 `message_end` 的指纹相同就直接返回，那一块将
	// 永远等不到终态判定（与 explored-group 同一个修法）。
	if (prev && prev.contentKey === key && prev.done >= msg.content.length) return 0;
	// 指纹已经不同了，只能靠**已处理过的那个前缀**来认「同一条消息的追加」还是「新消息」：
	// 把上次游标位置的块拿出来对一下，对得上就是同一条消息又长长了。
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
			// 流式期间最后一块的参数还没收齐：停住游标等下一帧（与 explored-group 同口径）。
			if (argsIncomplete && index === msg.content.length - 1) break;
			if (block.name !== "bash") {
				const verdict = classifyToolCall(block.name, block.arguments);
				if (verdict.pending) continue;
				state.seenIds.add(block.id);
				// 可折叠的非 bash 工具（read / grep / find / ls / glob）归 Explored，不打断 Bash；
				// 其余不可折叠工具（edit / write / 读 SKILL.md / …）才是真正的断点。
				if (!verdict.kind) beginBreak();
				continue;
			}
			const command =
				typeof (block.arguments as { command?: unknown } | null | undefined)?.command === "string"
					? (block.arguments as { command: string }).command
					: "";
			// 参数还没到齐：**停在这里不推进游标**（与空 thinking 同一条手法）。
			// `contentKey` 带参数指纹，所以下一次更新带着真命令回来时不会被去重挡掉。
			if (command === "") break;
			// 只读 bash 归 Explored —— 与 Explored 交替时不打断 Bash 组；若它先前因流式前缀
			// 入过 Bash 组（`git` → `git status`），在这里把它移出（归属让位）。
			if (classifyBash(command).kind !== null) {
				const existing = state.byId.get(block.id);
				if (existing) evictFromGroup(state, block.id, existing);
				continue;
			}
			const group = register(block.id, block.arguments);
			if (group) {
				// 重放经过已登记的块时把 open 恢复到它的组（与 explored-group 同一条修法），
				// 否则前面块触发的封口会让后面的命令另开一组。
				state.open = group;
				notifyGroupMembers(group, block.id);
			}
		}
	}
	state.cursor = { contentKey: key, done: index, lastKey: blockKey(msg.content[index - 1]) };
	return index - from;
}

/** `user` 消息也封口（新一轮提问之后不该和上一轮的命令并在一起）。 */
export function noteUserMessage(): void {
	arm();
	beginBreak();
}

/**
 * `tool_call` 事件的兜底：bash 登记；不可折叠的非 bash 工具封口。
 *
 * 返回 `true` = 已被本扩展纳管。
 *
 * 「不纳管」的分支语义（用户 2026-12-15 定）：
 *   - 可折叠的非 bash 工具（`read` / `grep` / `find` / `ls` / `glob`）→ **不封口**：
 *     它是 Explored 组的一员，与 Bash 交替出现不打断本组。
 *   - 不可折叠的非 bash 工具（`edit` / `write` / 读 SKILL.md / …）→ 封口；但 content 里
 *     已经由重放按内容顺序断过的（`seenIds`）不在这里补断，避免迟到的断点。
 *   - 已被 `Explored` 认领 / 只读 bash → **不封口**：它们都是 Explored 动作，不再把 Bash
 *     组切开。
 */
export function noteToolCall(id: string, toolName: string, args: unknown): boolean {
	arm();
	if (toolName !== "bash") {
		const verdict = classifyToolCall(toolName, args);
		if (verdict.pending || verdict.kind) return false;
		if (!getState().seenIds.has(id)) beginBreak();
		return false;
	}
	if (isPendingArgs("bash", args)) return false;
	// 归属已定（被 Explored 认领）→ 让位且不封口。
	if (exploredGroupOf(id) !== undefined) return false;
	const group = register(id, args);
	if (!group) {
		// 只读（归 Explored）→ 不封口（Explored 与 Bash 交替不打断）。
		return false;
	}
	notifyGroupMembers(group, id);
	return true;
}

/**
 * 历史里的 `toolResult`：置成败 + 开就绪闸。
 *
 * 为什么必须有：`/resume` 重建历史时**不重发 `tool_execution_end`**，只靠那个事件的话恢复
 * 出来的组头会全部显示 `N running`、丢掉所有成败数字 —— `Explored` 的沉默圆点让这个缺陷
 * 无害，而组头把数字印在屏幕上。历史条目里 `isError` 实测 990/990 条都有。
 */
export function noteToolResult(message: unknown): void {
	const msg = message as { role?: string; toolCallId?: unknown; isError?: unknown } | null | undefined;
	if (!msg || msg.role !== "toolResult" || typeof msg.toolCallId !== "string") return;
	if (!getState().byId.has(msg.toolCallId)) return;
	setMemberStatus(msg.toolCallId, msg.isError === true ? "error" : "ok");
	markMemberReady(msg.toolCallId);
}

/**
 * 从历史条目重放一遍（`/resume` / `/fork` / `/reload`）。
 *
 * pi 重建历史时**一个扩展事件都不发** —— `renderInitialMessages()` → `renderSessionItems()`
 * 只构造 `ToolExecutionComponent` 就渲染。所以历史里的块只能靠渲染时登记，而没有断组信号，
 * 结果会把一段不相连的历史并成一个大组（`explored-group` 实测：367 个会话里 319 个变成
 *「整个会话一个块」）。这里按序重放，走的是与流式期间**同一个** `replayMessage`。
 *
 * 三类条目各有归宿：`user` → 封口；`assistant` → 重放 + 开就绪闸；其余（含 `toolResult`）
 * → `noteToolResult`。历史块都是**已经吐完**的，不开就绪闸它们会整段隐身。
 */
export function hydrateFromHistory(entries: unknown): void {
	arm();
	if (!Array.isArray(entries)) return;
	for (const entry of entries) {
		const message = (entry as { message?: unknown } | null)?.message ?? entry;
		const role = (message as { role?: string } | null)?.role;
		if (role === "user") noteUserMessage();
		else if (role === "assistant") {
			replayMessage(message);
			markMessageReady(message);
		} else noteToolResult(message);
	}
}
