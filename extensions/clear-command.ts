/**
 * /clear — 清空当前上下文但**不更换 session**（保持 session id / socket / link 不断）。
 *
 * 实现：用 pi 原生的会话树导航 `ctx.navigateTree` 把 leaf 移回当前分支的第一个条目
 * （通常是 `model_change` / `thinking_level_change`，不产出任何模型上下文消息）。
 * 这走的是内置 `/tree` 的同一条路径：session 文件与 id 不变，只有后续模型上下文消失，
 * 交互界面同时清空聊天区（`session_tree` 后 pi 自己 `chatContainer.clear()` +
 * `renderInitialMessages()`，新上下文为空）。
 *
 * 清完后追加一个自定义条目（`clear-context`，不参与模型上下文、无渲染器不上屏），
 * 让「已清空」的 leaf 落盘：否则清空后不发言就退出 / resume 时，pi 会按文件最后一条
 * 旧消息重建 leaf，旧上下文会回来。
 *
 * 细节：
 *   - 先 `await waitForIdle()`：agent 正在跑时 navigateTree 会拒绝。
 *   - 第一个条目若是 user / custom_message，导航器会把它当“要回到的提示”放回编辑器，
 *     正常 `/clear` 时编辑器应为空，这时把刚填进去的旧提示再清掉（原本有草稿则不动）。
 *   - 当前分支没有任何对话消息（只有 model/thinking/system 等）时提示“已经是空的”，不报错、不追加条目。
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

type BranchEntryLike = {
	id?: string;
	type?: string;
	message?: { role?: string };
};

const CLEAR_MARKER_CUSTOM_TYPE = "clear-context";

/** 返回 /clear 应导航到的条目 id；分支为空返回 undefined。 */
export function pickClearTarget(branch: readonly unknown[]): { targetId: string; resetsToRoot: boolean } | undefined {
	const entries = branch as BranchEntryLike[];
	if (entries.length === 0) return undefined;
	const first = entries[0];
	if (!first || typeof first.id !== "string" || first.id === "") return undefined;
	const isRootReset = first.type === "message" && first.message?.role === "user";
	return { targetId: first.id, resetsToRoot: isRootReset };
}

/** 投影里是否存在任何对话消息（user / assistant / toolResult / custom_message / custom 等；system 不算）。 */
export function hasConversationMessages(messages: readonly unknown[]): boolean {
	for (const item of messages) {
		const role = (item as { role?: unknown } | null)?.role;
		if (role === "system") continue;
		if (typeof role === "string" && role !== "") return true;
	}
	return false;
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("clear", {
		description: "Clear the conversation context without changing the session (keeps session id and links)",
		handler: async (_args, ctx: ExtensionCommandContext) => {
			await ctx.waitForIdle();
			const branch = (ctx.sessionManager?.getBranch?.() ?? []) as unknown[];
			const messages = ctx.sessionManager?.buildSessionProjection?.().messages ?? [];
			if (!hasConversationMessages(messages)) {
				ctx.ui.notify("Context is already empty", "info");
				return;
			}
			const target = pickClearTarget(branch);
			if (!target) {
				ctx.ui.notify("Nothing to clear", "info");
				return;
			}
			const editorBefore = ctx.ui?.getEditorText?.() ?? "";
			const result = await ctx.navigateTree(target.targetId, { summarize: false });
			if (result?.cancelled) {
				ctx.ui.notify("Clear cancelled by an extension", "warning");
				return;
			}
			// 根条目若是 user 消息，导航器会把旧提示放回空编辑器 —— 把它清掉（原本有草稿则保留）。
			if (target.resetsToRoot && editorBefore.trim() === "") {
				try {
					ctx.ui.setEditorText("");
				} catch {
					// 非 TUI / 旧宿主
				}
			}
			// 把清空后的 leaf 落盘（custom 条目不进模型上下文，也没有渲染器所以不上屏）。
			try {
				pi.appendEntry(CLEAR_MARKER_CUSTOM_TYPE, { at: Date.now() });
			} catch {
				// 宿主不支持 appendEntry：至少本次会话上下文已清空
			}
			ctx.ui.notify("Context cleared (session kept)", "info");
		},
	});
}
