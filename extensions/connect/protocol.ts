/**
 * connect 协议纯逻辑：消息形状、NDJSON 编解码、session id / socket 路径校验、
 * 以及对端回合结束后该回传哪段文本。
 *
 * 刻意不 import pi / pi-tui —— 这些函数都能 `node --test` 直接跑（见 protocol.test.ts）。
 */

import os from "node:os";
import path from "node:path";

/** socket 目录默认名：`~/.pi/agent/connect`（`PI_CONNECT_DIR` 可覆盖）。 */
export const DEFAULT_SOCKET_DIR_NAME = "connect";
export const SOCKET_SUFFIX = ".sock";

/** 单行上限：超过即认为对端失序，断开连接（1 MiB）。 */
export const MAX_LINE_BYTES = 1024 * 1024;

export type HelloWireMessage = {
	type: "hello";
	sessionId: string;
	/** 发起方申请到的边框配色槽位；没拿到（池用尽 / 老版本）时省略。 */
	color?: string;
};
export type TextWireMessage = { type: "message"; id: string; from: string; text: string };
export type ReplyWireMessage = { type: "reply"; id: string; from: string; text?: string; error?: string };
/** 拒收：接收侧未建链 / 发送者身份不符时回给发送方，让它立刻拿到失败而不是空等。 */
export type RejectWireMessage = { type: "reject"; id: string; from: string; reason: string };
/**
 * 建链核实（接收方 → 发送方）：「你自己有没有一条指向 target 的活连接？」
 * 反连发送方自报的 socket 问这一句 —— 裸脚本无法让发送方进程持有那条连接。
 */
export type LinkCheckWireMessage = { type: "linkcheck"; id: string; from: string; target: string };
/** 建链核实的答复（发送方 → 接收方）。 */
export type LinkOkWireMessage = { type: "linkok"; id: string; from: string; linked: boolean };
export type WireMessage =
	| HelloWireMessage
	| TextWireMessage
	| ReplyWireMessage
	| RejectWireMessage
	| LinkCheckWireMessage
	| LinkOkWireMessage;

/** 与 pi 的 `assertValidSessionId` 同一套字符集（字母数字开头结尾，中间可含 `._-`）。 */
const SESSION_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

export function isValidSessionId(id: string): boolean {
	return typeof id === "string" && SESSION_ID_PATTERN.test(id);
}

/**
 * socket 目录：`PI_CONNECT_DIR` 优先，否则 `~/.pi/agent/connect`。
 * home 可注入，方便测试；env 也按调用时现读（测试在进程内切目录）。
 */
export function resolveSocketDir(
	env: Record<string, string | undefined> = process.env,
	homedir: string = os.homedir(),
): string {
	const override = env.PI_CONNECT_DIR?.trim();
	return override ? override : path.join(homedir, ".pi", "agent", DEFAULT_SOCKET_DIR_NAME);
}

export function socketPathFor(dir: string, sessionId: string): string {
	return path.join(dir, `${sessionId}${SOCKET_SUFFIX}`);
}

export function encodeWireMessage(message: WireMessage): string {
	return `${JSON.stringify(message)}\n`;
}

/** 解析一行 JSON；形状不对 / 未知 type 一律返回 undefined（忽略该行）。 */
export function parseWireMessage(line: string): WireMessage | undefined {
	const trimmed = line.trim();
	if (!trimmed) return undefined;
	let raw: unknown;
	try {
		raw = JSON.parse(trimmed);
	} catch {
		return undefined;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const record = raw as Record<string, unknown>;
	if (record.type === "hello") {
		if (typeof record.sessionId !== "string" || !isValidSessionId(record.sessionId)) return undefined;
		const hello: HelloWireMessage = { type: "hello", sessionId: record.sessionId };
		if (typeof record.color === "string" && record.color.trim() !== "") hello.color = record.color.trim();
		return hello;
	}
	if (record.type === "message") {
		if (typeof record.id !== "string" || record.id.length === 0) return undefined;
		if (typeof record.from !== "string") return undefined;
		if (typeof record.text !== "string") return undefined;
		return { type: "message", id: record.id, from: record.from, text: record.text };
	}
	if (record.type === "reply") {
		if (typeof record.id !== "string" || record.id.length === 0) return undefined;
		if (typeof record.from !== "string") return undefined;
		const reply: ReplyWireMessage = { type: "reply", id: record.id, from: record.from };
		if (typeof record.text === "string") reply.text = record.text;
		if (typeof record.error === "string") reply.error = record.error;
		return reply;
	}
	if (record.type === "reject") {
		if (typeof record.id !== "string" || record.id.length === 0) return undefined;
		if (typeof record.from !== "string") return undefined;
		if (typeof record.reason !== "string" || record.reason.trim() === "") return undefined;
		return { type: "reject", id: record.id, from: record.from, reason: record.reason };
	}
	if (record.type === "linkcheck") {
		if (typeof record.id !== "string" || record.id.length === 0) return undefined;
		if (typeof record.from !== "string" || !isValidSessionId(record.from)) return undefined;
		if (typeof record.target !== "string" || !isValidSessionId(record.target)) return undefined;
		return { type: "linkcheck", id: record.id, from: record.from, target: record.target };
	}
	if (record.type === "linkok") {
		if (typeof record.id !== "string" || record.id.length === 0) return undefined;
		if (typeof record.from !== "string") return undefined;
		if (typeof record.linked !== "boolean") return undefined;
		return { type: "linkok", id: record.id, from: record.from, linked: record.linked };
	}
	return undefined;
}

export type AtTargetInput = { target: string; message: string };

const AT_TARGET_PATTERN = /^@([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s+([\s\S]+)$/;

/**
 * `@<sessionID> <消息>` 显式发送前缀。
 * 只有 `@` 紧跟合法 session id、空白分隔、后接非空正文才命中；
 * 其他输入（含空串、`@file` 无正文、`@id` 与正文连写）返回 undefined，留给本会话。
 */
export function parseAtTargetInput(text: string): AtTargetInput | undefined {
	const trimmed = typeof text === "string" ? text.trim() : "";
	if (!trimmed.startsWith("@")) return undefined;
	const match = AT_TARGET_PATTERN.exec(trimmed);
	if (!match) return undefined;
	const message = match[2]!.trim();
	if (!message) return undefined;
	return { target: match[1]!, message };
}

export interface LineDecoder {
	push(chunk: Buffer | string): void;
}

/**
 * NDJSON 行解码器：按字节切 `\n`（不按 Unicode 行分隔符），容忍 CRLF 与任意分片边界。
 * 单行超过 maxLineBytes 调 onOverflow 一次并从此忽略后续字节（调用方据此断开 socket）。
 */
export function createLineDecoder(
	onLine: (line: string) => void,
	onOverflow: (bytes: number) => void = () => {},
	maxLineBytes: number = MAX_LINE_BYTES,
): LineDecoder {
	let buffer = Buffer.alloc(0);
	let overflowed = false;
	return {
		push(chunk: Buffer | string): void {
			if (overflowed) return;
			const incoming = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
			if (incoming.length === 0) return;
			buffer = buffer.length === 0 ? incoming : Buffer.concat([buffer, incoming]);
			while (!overflowed) {
				const newlineIndex = buffer.indexOf(0x0a);
				if (newlineIndex === -1) {
					if (buffer.length > maxLineBytes) {
						overflowed = true;
						onOverflow(buffer.length);
					}
					return;
				}
				const rawLine = buffer.subarray(0, newlineIndex);
				buffer = buffer.subarray(newlineIndex + 1);
				if (rawLine.length > maxLineBytes) {
					overflowed = true;
					onOverflow(rawLine.length);
					return;
				}
				const endsWithCr = rawLine.length > 0 && rawLine[rawLine.length - 1] === 0x0d;
				const line = rawLine.subarray(0, endsWithCr ? rawLine.length - 1 : rawLine.length).toString("utf8");
				onLine(line);
			}
		},
	};
}

function textFromContent(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	return content
		.filter((block): block is { type?: unknown; text?: unknown } => Boolean(block) && typeof block === "object")
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text as string)
		.join("\n")
		.trim();
}

export interface ReplyPayload {
	text?: string;
	error?: string;
}

/**
 * 从分支条目倒序找对端回合的最终回复：
 * - 最新带文本的 assistant 消息就是回复；
 * - `aborted` / `error` 的 assistant 一律回 error（即便带半截文本）；
 * - 只有 thinking 的 assistant 跳过，继续往前找带文本的；
 * - 一条都找不到时回 error，避免请求方永久等待。
 */
export function lastAssistantReply(entries: unknown[]): ReplyPayload {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i] as
			| { type?: string; message?: { role?: string; content?: unknown; stopReason?: string; errorMessage?: string } }
			| undefined;
		if (entry?.type !== "message") continue;
		const message = entry.message;
		if (!message || message.role !== "assistant") continue;
		if (message.stopReason === "aborted") return { error: "peer aborted the turn" };
		if (message.stopReason === "error") {
			const detail = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
			return { error: detail || "peer turn failed" };
		}
		const text = textFromContent(message.content);
		if (text) return { text };
		// 只有 thinking 的 stop 消息没有可回传内容 —— 继续往前找（voice 的 lastAssistantText 同款）。
	}
	return { error: "peer returned no assistant text" };
}
