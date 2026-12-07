/**
 * Tests for context-estimate.ts — 压缩后本地上下文估算
 *
 * Run with:  node --test clients/pi/extensions/statusline/context-estimate.test.ts
 *
 * 纯逻辑模块（不 import pi / pi-tui），所以直接喂结构化假消息。用例分两类：
 * 形状类（每种消息角色只算哪些字段，与 pi 的 `estimateTokens` 口径对齐）和量级类
 * （CJK 与英文的折算差异、图片块不能按 base64 长度算）。
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	IMAGE_CHARS,
	estimateContextTokens,
	estimateMessageTokens,
	type EstimatedMessage,
} from "./context-estimate.ts";

const user = (text: string): EstimatedMessage => ({ role: "user", content: [{ type: "text", text }] });

describe("estimateMessageTokens: 消息形状", () => {
	it("按四字符一 token 量英文", () => {
		assert.equal(estimateMessageTokens(user("a".repeat(400))), 100);
		assert.equal(estimateMessageTokens(user("")), 0);
	});

	it("CJK 一个字一个 token（不是 /4）", () => {
		// 三种典型形态各一条：纯汉字、汉字 + 全角标点、日文假名
		assert.equal(estimateMessageTokens(user("中".repeat(40))), 40);
		assert.equal(estimateMessageTokens(user("中文，标点。")), 6);
		assert.equal(estimateMessageTokens(user("ひらがなカタカナ")), 8);
	});

	it("汉字与英文混排时分别折算", () => {
		// 4 个汉字 + 8 个英文字符 = 4 + 2
		assert.equal(estimateMessageTokens(user("中文消息abcdefgh")), 6);
	});

	it("system 消息算正文 + 每个非空 section + toolsAdded", () => {
		const base: EstimatedMessage = {
			role: "system",
			content: "a".repeat(40),
			sections: { rules: "b".repeat(40), empty: "", missing: undefined },
		};
		assert.equal(estimateMessageTokens(base), 20);
		// toolsAdded 走 JSON 序列化：`{"bash":"x"}` 是 12 字符 ⇒ 3 token
		assert.equal(estimateMessageTokens({ ...base, toolsAdded: { bash: "x" } }), 23);
	});

	it("assistant 算 text + thinking + toolCall（名字 + 参数 JSON）", () => {
		assert.equal(
			estimateMessageTokens({
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "h".repeat(40) },
					{ type: "text", text: "t".repeat(40) },
					// `read{"path":"x"}` = 4 + 12 = 16 字符
					{ type: "toolCall", name: "read", arguments: { path: "x" } },
				],
			}),
			10 + 10 + 4,
		);
	});

	it("compactionSummary / branchSummary 只算 summary", () => {
		assert.equal(
			estimateMessageTokens({ role: "compactionSummary", summary: "s".repeat(400), tokensBefore: 999_999 }),
			100,
		);
		assert.equal(estimateMessageTokens({ role: "branchSummary", summary: "s".repeat(40) }), 10);
	});

	it("bashExecution 在 excludeFromContext 时算 0", () => {
		const bash = { role: "bashExecution", command: "c".repeat(40), output: "o".repeat(40) };
		assert.equal(estimateMessageTokens(bash), 20);
		assert.equal(estimateMessageTokens({ ...bash, excludeFromContext: true }), 0);
	});

	it("图片块折固定字符数，不按 base64 长度算", () => {
		// 10KB 的 data URL 若按长度算会估成 2500 token，实际应按 IMAGE_CHARS/4 = 1200
		const huge = "data:image/png;base64,".padEnd(10_000, "A");
		assert.equal(
			estimateMessageTokens({
				role: "user",
				content: [
					{ type: "text", text: "look" },
					{ type: "image", source: { type: "base64", data: huge } },
				],
			}),
			Math.ceil((4 + IMAGE_CHARS) / 4),
		);
	});

	it("认不出的角色退回 strings / text 块，什么都不算返回 0", () => {
		assert.equal(estimateMessageTokens({ role: "custom", content: "c".repeat(40) }), 10);
		assert.equal(estimateMessageTokens({ role: "toolResult" }), 0);
	});
});

describe("estimateContextTokens: 整份上下文", () => {
	it("只算最后一条 system 消息", () => {
		assert.equal(
			estimateContextTokens([
				{ role: "system", content: "a".repeat(400) },
				{ role: "system", content: "b".repeat(40) },
				user("c".repeat(40)),
			]),
			10 + 10,
		);
	});

	it("没有 system 消息时照常累加", () => {
		assert.equal(estimateContextTokens([user("a".repeat(40)), user("b".repeat(40))]), 20);
	});

	it("空消息列表是 0", () => {
		assert.equal(estimateContextTokens([]), 0);
	});

	it("压缩后的典型形态：系统提示 + 摘要 + 保留轮次", () => {
		const tokens = estimateContextTokens([
			{ role: "system", content: "a".repeat(40_000) },
			{ role: "compactionSummary", summary: "中".repeat(1_000) },
			user("b".repeat(400)),
		]);
		assert.equal(tokens, 10_000 + 1_000 + 100);
	});
});