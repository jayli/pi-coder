import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	advanceThinkSpinner,
	formatThinkSpinnerBody,
	formatThinkSpinnerFlow,
} from "./think-spinner.ts";
import { flattenPrompt } from "./working-summary.ts";

const widthOf = (text: string) => [...text].length;
const truncate = (text: string, width: number, ellipsis: string) => {
	const chars = [...text];
	return chars.length > width ? `${chars.slice(0, Math.max(0, width - 1)).join("")}${ellipsis}` : text;
};

describe("formatThinkSpinnerBody", () => {
	it("uses the extracted summary instead of the raw stream", () => {
		const state = advanceThinkSpinner(
			undefined,
			"First I inspect the files. The handler returns undefined when no route matches.",
			0,
		);
		assert.equal(
			formatThinkSpinnerBody(state, "First I inspect the files. The handler returns undefined when no route matches.", 80, widthOf, truncate),
			"The handler returns undefined when no route matches.",
		);
	});

	it("falls back to flattened thinking text before a complete sentence exists", () => {
		assert.equal(
			formatThinkSpinnerBody(undefined, "  checking\n\n  the cache  ", 80, widthOf, truncate),
			flattenPrompt("  checking\n\n  the cache  "),
		);
	});

	it("truncates from the tail with an ellipsis and never returns more than the budget", () => {
		const body = formatThinkSpinnerBody(undefined, "abcdefghij", 6, widthOf, truncate);
		assert.equal(body, "abcde…");
		assert.equal(widthOf(body), 6);
	});

	it("returns an empty body when the spinner has no room or thinking is empty", () => {
		assert.equal(formatThinkSpinnerBody(undefined, "hello", 0, widthOf, truncate), "");
		assert.equal(formatThinkSpinnerBody(undefined, "", 20, widthOf, truncate), "");
	});
});

describe("formatThinkSpinnerFlow", () => {
	it("keeps the newest tail and marks the hidden head with an ellipsis", () => {
		assert.equal(formatThinkSpinnerFlow("abcdefghij", 6, widthOf), "…fghij");
		assert.equal(widthOf(formatThinkSpinnerFlow("abcdefghij", 6, widthOf)), 6);
	});

	it("returns the whole flattened stream when it fits", () => {
		assert.equal(formatThinkSpinnerFlow("one\n\ntwo", 20, widthOf), "one two");
	});
});
