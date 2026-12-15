/**
 * bash-group —— 把「连续非只读 bash」折成一个 `Bash` 块的扩展入口。
 *
 * 这个文件只做接线，三件事：
 *
 *   1. **断组 + 登记** —— 按内容顺序重放 assistant 消息（thinking / 旁白 / user 消息夹在
 *      哪里决定了分组边界，而 `tool_call` 只有 tool 的信息、看不到那个顺序关系）。
 *   2. **重放历史** —— `/resume` / `/fork` / `/reload` 时 pi **一个扩展事件都不发**，
 *      历史块只能从 `buildContextEntries()` 补上断组、登记、就绪位与成败。
 *   3. **把成败写回分组** —— 组头把那两个数字印在屏幕上，所以每一个信号都得接住。
 *
 * 渲染不在这里：成员块的 `renderCall` / `renderResult` 由 `bash-command-collapse.ts`
 * 接管（它持有命令行着色与输出预览的全部实现），本扩展只维护状态。这是
 * `explored-group` 验证过的分工 —— 渲染层拿得到 `toolCallId` 与 `invalidate`，
 * 而断组信号只有事件层看得到。
 *
 * ## 三个成败信号（缺一个组头的数字就会撒谎）
 *
 *   1. `tool_execution_end` —— 活会话的主信号；
 *   2. 历史里的 `toolResult` 条目 —— 重建时不重发 ①，不读它整段历史都是 `N running`
 *      （实测历史条目 `isError` 990/990 条都有）；
 *   3. `message_end` 的 `stopReason: aborted | error` —— 这两条路径 pi 只调
 *      `updateResult`、**不发 `tool_execution_end`**（`interactive-mode.js`），不兜的话
 *      那些成员永久停在 `running`。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	arm,
	failRunningMembers,
	hydrateFromHistory,
	markMemberReady,
	noteToolCall,
	noteUserMessage,
	replayMessage,
	resetGroups,
	setMemberStatus,
} from "./group.ts";

export default function (pi: ExtensionAPI) {
	// ── 会话开始：清旧状态 + 从历史重放 ─────────────────────────────────
	//
	// 会话替换（`/clear`、`/new`、`/resume`）也会发 `session_shutdown`，但扩展实例不死，
	// 所以清理由 `session_start` 负责。`resetGroups` 保留 armed —— 新会话仍要折叠。
	//
	// `hydrateFromHistory` 一次做全：断组、登记、开就绪闸（历史块都是**已经吐完**的，
	// 不开闸它们会整段隐身）、以及从 `toolResult` 读成败。它内部对每条 entry 分派到
	// `noteUserMessage` / `replayMessage` + `markMessageReady` / `noteToolResult`，
	// 所以这里**不需要**再单独扫一遍 `toolResult`。
	pi.on("session_start", (_event, ctx) => {
		resetGroups();
		arm();
		try {
			hydrateFromHistory(ctx?.sessionManager?.buildContextEntries?.());
		} catch {
			// 拿不到会话记录就当作空历史：不影响正确性，只是历史块的画法旧一点。
		}
	});

	// ── 断组 + 登记：按内容顺序重放 assistant 消息 ──────────────────────
	//
	// `message_update` 随流式反复触发，`group.ts` 内部按内容指纹去重，所以重复调用是安全的。
	pi.on("message_start", (event) => {
		// 流式期间参数是半截的：传 argsIncomplete=true，最后一块停在游标上等下一帧
		// （与 explored-group 同口径；否则半截参数会被当终态判定）。
		replayMessage((event as { message?: unknown }).message, true);
	});
	pi.on("message_update", (event) => {
		replayMessage((event as { message?: unknown }).message, true);
	});
	pi.on("message_end", (event) => {
		const message = (event as { message?: { role?: string; stopReason?: string } | undefined }).message;
		if (message?.role === "user") {
			noteUserMessage();
			return;
		}
		// `message_end` 的参数已收齐 → 传 false（与历史重放同一条口径）。
		replayMessage(message, false);
		// 中止 / 报错：把还在跑的成员结算成失败（见文件头第 3 个信号）。
		if (message?.stopReason === "aborted" || message?.stopReason === "error") failRunningMembers();
	});

	// ── 兜底：其它工具的 `tool_call` 也要断组 ───────────────────────────
	//
	// `message_*` 重放已覆盖 content 里的每个工具调用，但事件侧能保证断组与真实执行顺序
	// 一致（content 里可能只有一部分块）。`input` 是参数 —— 只读 bash 的判定要用它。
	pi.on("tool_call", (event) => {
		const typed = event as { toolName?: string; toolCallId?: string; input?: unknown };
		noteToolCall(String(typed.toolCallId ?? ""), String(typed.toolName ?? ""), typed.input);
	});

	// ── 成败 + 就绪位（活会话主信号）────────────────────────────────────
	pi.on("tool_execution_end", (event) => {
		const typed = event as { toolName?: string; toolCallId?: string; isError?: boolean };
		if (typed.toolName !== "bash" || typeof typed.toolCallId !== "string") return;
		setMemberStatus(typed.toolCallId, typed.isError === true ? "error" : "ok");
		// 执行完了 ⇒ 参数必然已定（pi 不可能带着半截 args 去执行）。这是 `message_end`
		// 的兜底开闸：实测有路径拿不到那个事件，不补这一下那个成员永远进不了正文。
		markMemberReady(typed.toolCallId);
	});
}
