/**
 * background-tasks/notice-group.ts —— 终态通知的分组状态（**屏幕侧**，纯逻辑）。
 *
 * 用户 2026-12-13 定：通知一到就上屏，上屏时看能不能折进已有的通知块 —— 能就折进去（那个块
 * 原地长出新行），不能就新开一个。屏幕上的折叠靠 custom entry（`pi.appendEntry` +
 * `registerEntryRenderer`）实现：本模块只维护「组 id + 组里有哪些通知」，渲染器每帧读它。
 *
 * ## 为什么是 custom entry 而不是 custom message（实测）
 *
 * `CustomMessageComponent` 的构造器硬编码了 `addChild(new Spacer(1))` —— 渲染器返回 0 行仍占
 * 1 行（`[""]`），所以「前面几块画 0 行」对它不成立。`CustomEntryComponent` 的渲染器返回
 * `undefined` ⇒ `hasContent() === false` ⇒ `addCustomEntryToChat` 整块跳过（`[]`），真 0 行。
 *
 * 而 `pi.appendEntry` 走 `entry_appended` 事件 → `addCustomEntryToChat` + `requestRender`，
 * **不进队列、不看流式状态** —— 这才是「通知一到就上屏」。模型侧文本仍由 `sendMessage` 承担
 * （custom entry 不进上下文：`sessionEntryToContextMessages` 对 `type: "custom"` 返回 `[]`）。
 *
 * ## 一个组只有一个 head
 *
 * 组开时 append 的那条 entry 带 `head: true`，之后每条都是 member（渲染器返回 `undefined`）。
 * head 每帧读组状态、原地长行；member 的 append 本身就触发 `requestRender`。
 *
 * 为什么不按「谁是组尾」挑 head：旧 head 已经在 `chatContainer` 里，要它退场必须触发
 * `CustomEntryComponent.rebuild()`，而扩展拿不到那个组件的引用。head 只有一个 ⇒ 没有退场问题。
 *
 * ## 断组规则：只有 user 消息封口
 *
 * `run_in_background` 那套（非空 thinking / 其它工具调用 / user 消息）**不适用**：通知是异步
 * 到达的，模型在两条通知之间会插几十个工具块 —— 按内容顺序断组的话真实会话里一条都折不起来
 * （实测 `01a26f55`：7 条通知之间隔着约 50 个工具块）。所以这里只认 `user` 消息：新一轮提问
 * 之后不该和上一轮的通知并在一起。thinking / 旁白 / 任何工具调用都不断。
 *
 * ## `globalThis` 单例 + armed 闸
 *
 * 与 `group.ts` / `sandbox-mode.ts` 同一手法：pi 的加载器不保证渲染层与事件接线在同一个模块
 * 实例里，所以状态挂 `globalThis`（`/reload` 之后还是同一份）。armed 闸的理由同 `group.ts`：
 * 渲染测试会拿固定 id 反复构造组件，没开闸就不该有任何块被折叠。
 */

/** 通知 entry 的 `customType`（`pi.appendEntry` / `pi.registerEntryRenderer` 的键）。 */
export const NOTICE_ENTRY_TYPE = "background-task-notice";

/** 一条通知在 entry data 里的形状（渲染器只读它，不碰 registry）。 */
export interface NoticeEntryData {
	/** 所属组的 id（同组的通知折进同一个 head）。 */
	group: string;
	/** 组的第一个 entry —— 只有它画整块，其余返回 `undefined`（0 行）。 */
	head: boolean;
	notice: {
		/** 任务快照（`taskDetails` 的形状；渲染器读 id / command / status / 时间算表）。 */
		task: Record<string, unknown>;
		/** 折叠态正文那唯一的一行 status（与 `buildNotification` 的首行同源）。 */
		statusLine: string;
		/** 完整通知正文（含 `<background-task-notification>` 包裹），展开态画它。 */
		body: string;
	};
}

interface NoticeGroupState {
	/** 当前开着的组 id；`null` = 下一条通知要开新组。 */
	open: string | null;
	/** 组 id → 成员（按登记顺序）。 */
	members: Map<string, NoticeEntryData[]>;
	/** 幂等键（`group\0taskId`）→ 已登记。 */
	seen: Set<string>;
	/** 自增的组 id 序号（测试里 id 不唯一也无所谓，真会话里也只是个键）。 */
	counter: number;
	/** 是否已接手（见过会话事件）。 */
	armed: boolean;
}

const STATE_KEY = "pi-background-tasks-notice-group";

function getState(): NoticeGroupState {
	const host = globalThis as unknown as Record<string, NoticeGroupState | undefined>;
	let state = host[STATE_KEY];
	if (!state) {
		state = { open: null, members: new Map(), seen: new Set(), counter: 0, armed: false };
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

/** 供测试：整块重置（含 armed 与序号）。 */
export function resetForTesting(): void {
	const host = globalThis as unknown as Record<string, unknown>;
	delete host[STATE_KEY];
}

/** 清掉已有分组（保留 armed）：新会话不该继承上一会话的组。 */
export function resetNotices(): void {
	const state = getState();
	state.open = null;
	state.members.clear();
	state.seen.clear();
}

/** 封口：下一条通知开新组。已登记的成员不受影响（已画出来的照旧）。 */
export function beginBreak(): void {
	getState().open = null;
}

/** `user` 消息封口（唯一封口点，见文件头）。 */
export function noteUserMessage(): void {
	arm();
	beginBreak();
}

/** 当前开着的组 id；没有就新造一个并记住（同一条通知连续调两次拿到同一个 id）。 */
export function currentGroupId(): string {
	const state = getState();
	if (state.open === null) {
		state.counter += 1;
		state.open = `n${state.counter}`;
	}
	return state.open;
}

/**
 * 登记一条通知（**幂等**：同一 `group + task.id` 只登记一次）。
 *
 * 幂等是历史重放正确性的前提：pi 回放历史条目时会重复送同一个 entry。
 * 未 armed 时不登记 —— 分组表是进程级的，而渲染测试会拿固定 id 反复构造组件。
 */
export function registerNotice(data: NoticeEntryData): void {
	if (!isArmed()) return;
	const state = getState();
	const id = String((data.notice?.task as { id?: unknown } | undefined)?.id ?? "");
	const key = `${data.group}\u0000${id}`;
	if (state.seen.has(key)) return;
	state.seen.add(key);
	const list = state.members.get(data.group);
	if (list === undefined) state.members.set(data.group, [data]);
	else list.push(data);
}

/**
 * 撤销一条登记（`appendEntry` 抛错时回滚用）。
 *
 * 屏幕侧要求先登记再 `appendEntry`（`appendEntry` 会同步触发 entry 渲染器）；
 * 条目没落盘就撤销登记，否则下一条通知会被当成 member、屏幕上永远没有 head。
 */
export function unregisterNotice(data: NoticeEntryData): void {
	if (!isArmed()) return;
	const state = getState();
	const id = String((data.notice?.task as { id?: unknown } | undefined)?.id ?? "");
	const key = `${data.group}\u0000${id}`;
	state.seen.delete(key);
	const list = state.members.get(data.group);
	if (list === undefined) return;
	const index = list.findIndex((member) => member === data);
	if (index !== -1) list.splice(index, 1);
	if (list.length === 0) state.members.delete(data.group);
}

/** 某组的成员（按登记顺序）；未登记 / 未 armed → `[]`。 */
export function groupMembers(group: string): NoticeEntryData[] {
	if (!isArmed()) return [];
	return getState().members.get(group) ?? [];
}

/**
 * 从历史条目重放一遍（`/resume` / `/fork` / `/reload`）。
 *
 * pi 重建历史时不发 `message_*` —— 所以这里按 `buildContextEntries()` 的顺序扫一遍：
 * `user` 消息封口、`background-task-notice` 的 entry 登记（head 与 member 都登记）。
 *
 * 只认 `type: "custom"` 与 `type: "message"` 两种 entry（不像 `group.ts` 那样把
 * `entry.message ?? entry` 当消息 —— 这里要的是 entry 自身的 `customType` / `data`）。
 */
export function hydrateFromHistory(entries: unknown): void {
	// 先开闸再判内容：即使这次没有任何历史，也应当从现在起参与折叠。
	arm();
	if (!Array.isArray(entries)) return;
	for (const entry of entries) {
		const record = entry as { type?: unknown; customType?: unknown; data?: unknown; message?: unknown } | null;
		if (!record) continue;
		if (record.type === "message") {
			if ((record.message as { role?: unknown } | null)?.role === "user") noteUserMessage();
			continue;
		}
		if (record.type === "custom" && record.customType === NOTICE_ENTRY_TYPE) {
			const data = record.data as NoticeEntryData | undefined;
			if (data && typeof data.group === "string" && data.notice) registerNotice(data);
		}
	}
}
