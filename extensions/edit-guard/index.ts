/**
 * edit-guard —— edit 工具的两处补强（2026-12-18）：
 *
 *   1. **盲改守卫**（`tool_call` 钩子）：本会话既没 read/write 过该文件、oldText 的锚点
 *      也没在任何之前的工具输出里出现过 → 拦下并提示先 read。只拦这一小类（14 天全库 2 次、
 *      且 2 次都是真失败）；不照搬 CC 的「没 read 过就拦」（会误拦 150 次成功编辑 —— 很多
 *      文件是在 bash 里 `cat`/`grep` 见过的，或 write 刚写的）。
 *   2. **失败时补「最近匹配」**（`tool_result` 钩子）：`Could not find edits[N]` /
 *      `Could not find the exact text` 时，用 Dice 系数在该文件里找与 oldText 最长行最相似的
 *      一行，把行号 + 原文（+ 相似度）拼在错误消息后面 —— 把「读文件→重发」的往返压成 1 轮。
 *
 * 纯逻辑在 `core.ts`（无 pi 依赖，`node --test` 直跑）；这里只做接线与状态。
 * 开关：`PI_EDIT_GUARD=off` 关整个扩展（加载期读一次）。`PI_EDIT_GUARD_NO_HINT=1` 只关提示。
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import {
	addEvidence,
	contentText,
	createEvidence,
	enhanceEditFailure,
	guardEdit,
	noteSeenPath,
	resetEvidence,
	resolveLoosePath,
} from "./core.ts";

type ToolCallBlock = { type?: string; id?: string; name?: string; arguments?: unknown };
type MessageLike = { role?: string; content?: unknown; toolCallId?: string; toolName?: string; isError?: boolean };
type EntryLike = { type?: string; message?: MessageLike };

function recordText(store: ReturnType<typeof createEvidence>, content: unknown): void {
	addEvidence(store, contentText(content));
}

export default function editGuard(pi: ExtensionAPI): void {
	if ((process.env.PI_EDIT_GUARD ?? "").trim().toLowerCase() === "off") return;
	const hintOn = (process.env.PI_EDIT_GUARD_NO_HINT ?? "").trim() !== "1";

	const store = createEvidence();

	/** 会话历史（/resume /fork /reload /session_tree）里重建「见过什么」。 */
	function hydrate(ctx: ExtensionContext): void {
		resetEvidence(store);
		try {
			const entries = (ctx?.sessionManager?.buildContextEntries?.() ?? []) as unknown[];
			const pathsByCallId = new Map<string, { name: string; path: string | undefined; content: string | undefined }>();
			for (const raw of entries) {
				const entry = raw as EntryLike;
				const message = entry?.message ?? (raw as MessageLike);
				if (!message || typeof message !== "object") continue;
				if (message.role === "assistant") {
					const blocks = Array.isArray(message.content) ? (message.content as ToolCallBlock[]) : [];
					for (const block of blocks) {
						if (block?.type !== "toolCall" || typeof block.id !== "string") continue;
						const args = (block.arguments ?? {}) as { path?: unknown; content?: unknown };
						const path = resolveLoosePath(args.path, ctx?.cwd, homedir());
						pathsByCallId.set(block.id, {
							name: String(block.name ?? ""),
							path,
							content: typeof args.content === "string" ? args.content : undefined,
						});
					}
				} else if (message.role === "toolResult") {
					const call = typeof message.toolCallId === "string" ? pathsByCallId.get(message.toolCallId) : undefined;
					if (call && !message.isError && (call.name === "read" || call.name === "write") && call.path) {
						noteSeenPath(store, call.path);
					}
					if (call?.name === "write" && !message.isError && call.content) addEvidence(store, call.content);
					recordText(store, message.content);
				}
			}
		} catch {
			// 拿不到历史就当作空证据：只是守卫保护面小一点，不影响正确性。
		}
	}

	pi.on("session_start", (_event, ctx) => {
		hydrate(ctx);
	});
	pi.on("session_tree", (_event, ctx) => {
		hydrate(ctx);
	});

	// ── 守卫：盲改 ────────────────────────────────────────────────────────
	pi.on("tool_call", (event, ctx) => {
		if (event.toolName !== "edit") return undefined;
		const input = event.input as { path?: unknown; edits?: unknown };
		const resolved = resolveLoosePath(input?.path, ctx?.cwd, homedir());
		const reason = guardEdit(input, store, resolved);
		if (reason) return { block: true, reason };
		return undefined;
	});

	// ── 证据收集 + 失败提示 ──────────────────────────────────────────────
	pi.on("tool_result", (event, ctx) => {
		const input = event.input as { path?: unknown; edits?: unknown; content?: unknown } | undefined;
		const resolved = resolveLoosePath(input?.path, ctx?.cwd, homedir());

		if (event.toolName === "read" || event.toolName === "write") {
			if (!event.isError) {
				noteSeenPath(store, resolved);
				if (event.toolName === "write" && typeof input?.content === "string") addEvidence(store, input.content);
			}
		}
		recordText(store, event.content);

		if (event.toolName !== "edit" || !event.isError) return undefined;
		if (!hintOn) return undefined;
		if (!resolved) return undefined;
		const message = contentText(event.content);
		if (message === "") return undefined;
		const enhanced = enhanceEditFailure(message, input, (p) => {
			try {
				return readFileSync(p, "utf8");
			} catch {
				return undefined;
			}
		}, resolved);
		if (enhanced === message) return undefined;
		return { content: [{ type: "text", text: enhanced }] };
	});
}
