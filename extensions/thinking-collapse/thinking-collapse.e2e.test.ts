import assert from "node:assert/strict";
import test from "node:test";
import { installThinkingContentFilter } from "./hide-content.ts";

test("thinking blocks are removed before the assistant component builds any visible child", () => {
	let received: { content?: unknown } | undefined;
	const prototype = {
		updateContent(message: { content?: unknown }) {
			received = message;
		},
	};
	assert.equal(installThinkingContentFilter(prototype), true);
	prototype.updateContent({
		content: [
			{ type: "thinking", thinking: "private chain of thought" },
			{ type: "text", text: "visible answer" },
		],
	});
	assert.deepEqual(received?.content, [{ type: "text", text: "visible answer" }]);
});

test("messages without thinking pass through byte-for-byte and installation is idempotent", () => {
	let original: { content?: unknown } | undefined;
	const message = Object.freeze({ content: Object.freeze([{ type: "text", text: "hello" }]) });
	const prototype = {
		updateContent(input: { content?: unknown }) {
			original = input;
		},
	};
	installThinkingContentFilter(prototype);
	const installed = prototype.updateContent;
	prototype.updateContent(message);
	assert.equal(original, message);
	assert.equal(installThinkingContentFilter(prototype), false);
	assert.equal(prototype.updateContent, installed);
});
