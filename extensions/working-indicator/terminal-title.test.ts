/**
 * Tests for terminal-title.ts — Prompt 摘要同步到终端标题栏的纯逻辑。
 *
 * Run with:  node --test clients/pi/extensions/working-indicator/terminal-title.test.ts
 *
 * 被测模块不 import pi / pi-tui：纯字符串拼接，直接断言。
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	PI_APP_TITLE,
	formatTerminalTitle,
	piBaseTitle,
} from "./terminal-title.ts";

function titleOf(
	options: {
		cwd?: string;
		sessionName?: string;
		prompt?: string;
	} = {},
): string {
	return formatTerminalTitle({
		cwd: options.cwd ?? "/Users/example/litellm-any",
		sessionName: options.sessionName,
		prompt: options.prompt ?? "",
	});
}

describe("PI_APP_TITLE", () => {
	it("keeps the π prefix pi itself uses for the terminal title", () => {
		assert.equal(PI_APP_TITLE, "π");
	});
});

describe("piBaseTitle", () => {
	it("matches pi's own title shape without a session name", () => {
		assert.equal(piBaseTitle("/Users/example/litellm-any"), "π - litellm-any");
	});

	it("includes the session name in the middle, like pi's updateTerminalTitle", () => {
		assert.equal(piBaseTitle("/Users/example/litellm-any", "my-session"), "π - my-session - litellm-any");
	});

	it("drops a trailing slash before taking the basename", () => {
		assert.equal(piBaseTitle("/a/b/c/"), "π - c");
	});
});

describe("formatTerminalTitle — idle / restore", () => {
	it("returns pi's base title when there is no prompt", () => {
		assert.equal(titleOf({ prompt: "" }), "π - litellm-any");
	});

	it("returns pi's base title (with session name) for an empty prompt", () => {
		assert.equal(titleOf({ prompt: "", sessionName: "demo" }), "π - demo - litellm-any");
	});

	it("treats a whitespace-only prompt as no prompt", () => {
		assert.equal(titleOf({ prompt: "  \n\t  " }), "π - litellm-any");
	});
});

describe("formatTerminalTitle — running prompt", () => {
	it("shows π - <dir> - <summary> verbatim while a task is running", () => {
		assert.equal(titleOf({ prompt: "Fix the statusline tests" }), "π - litellm-any - Fix the statusline tests");
	});

	it("does not include the session name in the running title (user chose π - 目录 - 摘要)", () => {
		assert.equal(titleOf({ prompt: "Fix tests", sessionName: "demo" }), "π - litellm-any - Fix tests");
	});

	it("passes the full summary through without truncating or adding an ellipsis", () => {
		const long = "a".repeat(200);
		assert.equal(titleOf({ prompt: long }), `π - litellm-any - ${long}`);
		assert.equal(titleOf({ prompt: "short…" }), "π - litellm-any - short…");
	});

	it("flattens newlines and control characters into single spaces", () => {
		assert.equal(titleOf({ prompt: "line one\nline two\t\x1b[31m" }).includes("\n"), false);
		assert.equal(titleOf({ prompt: "a\nb\tc" }), "π - litellm-any - a b c");
	});

	it("strips ANSI escape sequences", () => {
		assert.equal(titleOf({ prompt: "\u001b[31mred\u001b[0m text" }), "π - litellm-any - red text");
	});
});
