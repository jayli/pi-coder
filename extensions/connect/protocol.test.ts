/**
 * connect/protocol.ts 的纯逻辑单测：消息编解码、行分片、id/路径校验、回复提取。
 *
 *   node --test clients/pi/extensions/connect/protocol.test.ts
 */

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
	DEFAULT_SOCKET_DIR_NAME,
	MAX_LINE_BYTES,
	createLineDecoder,
	encodeWireMessage,
	isValidSessionId,
	lastAssistantReply,
	parseAtTargetInput,
	parseWireMessage,
	resolveSocketDir,
	socketPathFor,
} from "./protocol.ts";

test("session id 校验与 pi 的 assertValidSessionId 同口径", () => {
	for (const id of ["abc123", "3f2a9c1e-1234-4abc-9def-0123456789ab", "a.b_c-d", "A1"]) {
		assert.equal(isValidSessionId(id), true, id);
	}
	for (const id of ["", "-abc", "abc-", ".abc", "has space", "slash/id", "中文", "a\nb"]) {
		assert.equal(isValidSessionId(id), false, JSON.stringify(id));
	}
});

test("socket 目录：PI_CONNECT_DIR 优先，否则 ~/.pi/agent/connect（路径推导可注入 home）", () => {
	assert.equal(resolveSocketDir({}, "/home/u"), path.join("/home/u", ".pi", "agent", DEFAULT_SOCKET_DIR_NAME));
	assert.equal(resolveSocketDir({ PI_CONNECT_DIR: "/tmp/x" }, "/home/u"), "/tmp/x");
	assert.equal(resolveSocketDir({ PI_CONNECT_DIR: "   " }, "/home/u"), path.join("/home/u", ".pi", "agent", DEFAULT_SOCKET_DIR_NAME));
	assert.equal(socketPathFor("/tmp/x", "sess-1"), path.join("/tmp/x", "sess-1.sock"));
});

test("encode / parse：四类合法消息往返一致", () => {
	const cases = [
		{ type: "hello", sessionId: "peer-1" },
		{ type: "hello", sessionId: "peer-1", color: "accent" },
		{ type: "message", id: "m1", from: "me", text: "hello\nworld" },
		{ type: "reply", id: "m1", from: "peer-1", text: "done" },
		{ type: "reply", id: "m2", from: "peer-1", error: "peer aborted the turn" },
		{ type: "reject", id: "m3", from: "peer-1", reason: "not linked" },
		{ type: "linkcheck", id: "c1", from: "peer-1", target: "me-2" },
		{ type: "linkok", id: "c1", from: "me-2", linked: true },
		{ type: "linkok", id: "c2", from: "me-2", linked: false },
	] as const;
	for (const message of cases) {
		assert.deepEqual(parseWireMessage(encodeWireMessage(message).trim()), message);
	}
});

test("parse hello.color：只保留非空 string；空串 / 非字符串当作没带", () => {
	assert.deepEqual(parseWireMessage(JSON.stringify({ type: "hello", sessionId: "peer-1", color: "syntaxKeyword" })), {
		type: "hello",
		sessionId: "peer-1",
		color: "syntaxKeyword",
	});
	for (const color of ["", "   ", 7, null, {}, ["accent"]]) {
		assert.deepEqual(parseWireMessage(JSON.stringify({ type: "hello", sessionId: "peer-1", color })), {
			type: "hello",
			sessionId: "peer-1",
		});
	}
});

test("parse：非法 JSON / 非对象 / 未知 type / 缺字段一律返回 undefined", () => {
	assert.equal(parseWireMessage("not json"), undefined);
	assert.equal(parseWireMessage("{}"), undefined);
	assert.equal(parseWireMessage("[]"), undefined);
	assert.equal(parseWireMessage("null"), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "unknown" })), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "hello", sessionId: "bad id" })), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "message", id: "", from: "a", text: "x" })), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "message", id: "m", from: "a" })), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "reply", id: "", from: "a", text: "x" })), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "reject", id: "", from: "a", reason: "not linked" })), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "reject", id: "m", from: "a" })), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "reject", id: "m", from: "a", reason: "" })), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "linkcheck", id: "", from: "a", target: "b" })), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "linkcheck", id: "c", from: "a", target: "bad id" })), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "linkok", id: "c", from: "a" })), undefined);
	assert.equal(parseWireMessage(JSON.stringify({ type: "linkok", id: "c", from: "a", linked: "yes" })), undefined);
	assert.equal(parseWireMessage(""), undefined);
});

test("parseAtTargetInput：只有 `@<合法 id> <非空正文>` 命中，其余留给本会话", () => {
	assert.deepEqual(parseAtTargetInput("@peer-2 帮我查一下 auth.ts"), {
		target: "peer-2",
		message: "帮我查一下 auth.ts",
	});
	assert.deepEqual(parseAtTargetInput("  @a1  hello  "), { target: "a1", message: "hello" });
	assert.deepEqual(parseAtTargetInput("@peer-2 第一行\n第二行"), {
		target: "peer-2",
		message: "第一行\n第二行",
	});
	for (const text of [
		"",
		"普通文本",
		"/send hello",
		"@",
		"@peer-2",
		"@peer-2   ",
		"@peer-2hello",
		"@/etc/passwd hello",
		"hello @peer-2 world",
	]) {
		assert.equal(parseAtTargetInput(text), undefined, JSON.stringify(text));
	}
	// 带空格的“@bad id hello”会按首个 token 拆成 target=bad、正文“id hello”；
	// 是否真发由 index 层看 socket 是否存在决定，不存在就当普通输入放行。
	assert.deepEqual(parseAtTargetInput("@bad id hello"), { target: "bad", message: "id hello" });
});

test("line decoder：任意分片、多行一包、CRLF 都还原成完整行", () => {
	const lines: string[] = [];
	const decoder = createLineDecoder((line) => lines.push(line));
	const payload = `${encodeWireMessage({ type: "hello", sessionId: "a1" })}${encodeWireMessage({ type: "message", id: "m", from: "a1", text: "你好" }).replace(/\n/g, "\r\n")}${encodeWireMessage({ type: "reply", id: "m", from: "b2", text: "ok" })}`;
	const bytes = Buffer.from(payload, "utf8");
	for (let i = 0; i < bytes.length; i++) decoder.push(bytes.subarray(i, i + 1));
	assert.equal(lines.length, 3);
	assert.deepEqual(parseWireMessage(lines[0]!), { type: "hello", sessionId: "a1" });
	assert.deepEqual(parseWireMessage(lines[1]!), { type: "message", id: "m", from: "a1", text: "你好" });
	assert.deepEqual(parseWireMessage(lines[2]!), { type: "reply", id: "m", from: "b2", text: "ok" });
});

test("line decoder：超过行长上限调一次 onOverflow，之后忽略所有字节", () => {
	const lines: string[] = [];
	let overflows = 0;
	const decoder = createLineDecoder((line) => lines.push(line), () => overflows++, 16);
	decoder.push("x".repeat(20));
	assert.equal(overflows, 1);
	decoder.push("\n");
	decoder.push("next\n");
	assert.equal(overflows, 1);
	assert.deepEqual(lines, []);
	// 刚好等于上限且后续换行：不算溢出
	const lines2: string[] = [];
	let overflows2 = 0;
	const decoder2 = createLineDecoder((line) => lines2.push(line), () => overflows2++, 16);
	decoder2.push("x".repeat(16));
	decoder2.push("\n");
	assert.equal(overflows2, 0);
	assert.deepEqual(lines2, ["x".repeat(16)]);
	assert.equal(MAX_LINE_BYTES, 1024 * 1024);
});

const assistantEntry = (content: unknown, stopReason = "stop") => ({
	type: "message",
	message: { role: "assistant", content, stopReason },
});

test("lastAssistantReply：取最新带文本的 assistant；只有 thinking 的跳过继续往前", () => {
	const entries = [
		assistantEntry([{ type: "text", text: "earlier" }]),
		assistantEntry([{ type: "thinking", thinking: "hmm" }], "stop"),
		assistantEntry([{ type: "text", text: "final answer" }]),
	];
	assert.deepEqual(lastAssistantReply(entries), { text: "final answer" });
});

test("lastAssistantReply：aborted / error 回 error，不把半截文本当结果", () => {
	assert.deepEqual(lastAssistantReply([assistantEntry([{ type: "text", text: "half" }], "aborted")]), {
		error: "peer aborted the turn",
	});
	assert.deepEqual(
		lastAssistantReply([{ type: "message", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "boom" } }]),
		{ error: "boom" },
	);
});

test("lastAssistantReply：非 message / 非 assistant / 无文本都跳过，找不到回 error", () => {
	assert.deepEqual(lastAssistantReply([]), { error: "peer returned no assistant text" });
	assert.deepEqual(
		lastAssistantReply([
			{ type: "model_change" },
			{ type: "message", message: { role: "user", content: "hi" } },
			{ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "only" }], stopReason: "stop" } },
		]),
		{ error: "peer returned no assistant text" },
	);
});
