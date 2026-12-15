/**
 * probe.ts — 探测「后台任务扩展还有没有会触发后续回合的工作」。
 *
 * working-indicator 的回合结束符断言「这一轮真做完了」：要是后台任务还在跑、或者终态通知
 * 还在微批窗口里没投递，通知的 `triggerTurn` 会在 `agent_settled` 之后再起一轮 —— 提前写下的
 * 「· done HH:MM」就被顶进了内容流中间。所以写结束符前必须问一句「还有后台工作吗」，有就
 * 先不写（等通知唤醒的那一轮真正收尾时再写）。
 *
 * 为什么走进程内事件总线 RPC，而不是 import background-tasks 的闭包状态：
 *   - 扩展由 pi 分别加载，两个模块实例的闭包变量并不共享；总线由宿主统一提供，是唯一可靠
 *     的跨扩展通道（与 `../recap/subagents.ts` 的 pi-subagents RPC 同一套模式）。
 *   - 本文件**不 import pi**（总线按接口注入），照着 `../recap/subagents.test.ts` 的假总线
 *     就能 `node --test` 直跑；对端在 `../background-tasks/index.ts` 注册应答。
 *   - 失败一律当「没有」：扩展没装 / 协议变了 / 回包不认 / 超时 / 抛异常 —— 全部返回 false
 *     （fail-open）。结束符只是装饰，不能因为探测把回合收尾卡住。
 */

/** pi 事件总线的子集（真实 `EventBus` 结构兼容）。 */
export interface BackgroundProbeEventBus {
	on(channel: string, handler: (data: unknown) => void): (() => void) | void;
	emit(channel: string, data: unknown): void;
}

/** background-tasks 的 RPC 频道（协议版本 1）。 */
export const BACKGROUND_RPC_REQUEST = "background-tasks:rpc:v1:request";
export const BACKGROUND_RPC_REPLY_PREFIX = "background-tasks:rpc:v1:reply:";
export const BACKGROUND_RPC_VERSION = 1;

/** 探测超时：对端是内存快照，毫秒级就回；超时就当对端不在。 */
export const BACKGROUND_RPC_TIMEOUT_MS = 1_000;

let requestSeq = 0;

/** 每个请求一个唯一 id —— 只认自己那条回复频道，不会吃到别人的回复。 */
export function nextBackgroundRequestId(now = Date.now()): string {
	requestSeq += 1;
	return `bg-probe-${requestSeq}-${now.toString(36)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 从 `status` 的回复里判断「还有后台工作」。
 *
 * 回包形状：`{ version, requestId, method: "status", success: true, data: { pending: boolean } }`。
 * 任何不认识 / 失败的回包都返回 false（fail-open）。
 */
export function isBackgroundWorkActiveReply(reply: unknown): boolean {
	if (!isRecord(reply) || reply.success !== true) return false;
	const data = reply.data;
	if (!isRecord(data)) return false;
	return data.pending === true;
}

/**
 * 问一次 background-tasks：现在还有会触发后续回合的后台工作吗。
 *
 * 正常路径：先订阅回复频道 → 发 request → 收到回复（或超时）→ 退订 → 解析。
 * 任何一步出错都当「没有」，本函数**不抛异常**。
 */
export async function hasActiveBackgroundWork(
	events: BackgroundProbeEventBus,
	options: { timeoutMs?: number; requestId?: string } = {},
): Promise<boolean> {
	const timeoutMs = options.timeoutMs ?? BACKGROUND_RPC_TIMEOUT_MS;
	const requestId = options.requestId ?? nextBackgroundRequestId();

	const reply = await new Promise<unknown>((resolve) => {
		let settled = false;
		let unsubscribe: (() => void) | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const finish = (value: unknown) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			try {
				unsubscribe?.();
			} catch {
				// 退订失败无所谓：handler 已经 settled，再来回复也直接忽略。
			}
			resolve(value);
		};

		try {
			const off = events.on(`${BACKGROUND_RPC_REPLY_PREFIX}${requestId}`, finish);
			if (typeof off === "function") unsubscribe = off;
			timer = setTimeout(() => finish(undefined), timeoutMs);
			events.emit(BACKGROUND_RPC_REQUEST, {
				version: BACKGROUND_RPC_VERSION,
				requestId,
				method: "status",
				params: {},
				source: { extension: "working-indicator" },
			});
		} catch {
			finish(undefined);
		}
	});

	return isBackgroundWorkActiveReply(reply);
}
