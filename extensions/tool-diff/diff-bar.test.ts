/**
 * Tests for diff-bar.ts — `/diff-bar` 的配置 IO（`~/.pi/agent/diff-bar.json`）。
 *
 * Run with:  node --test clients/pi/extensions/tool-diff/diff-bar.test.ts
 *
 * 被测模块不 import pi / pi-tui，所以能直接跑。这里钉住四件事：出厂默认（画竖线）、
 * 坏文件一律退回默认、原子写不漏临时文件、三个路径覆盖（`PI_DIFF_BAR_CONFIG` /
 * `PI_CODING_AGENT_DIR` / `~` 展开）。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
	DEFAULT_DIFF_BAR_CONFIG,
	DIFF_BAR_CONFIG_FILENAME,
	diffBarConfigPath,
	loadDiffBarConfig,
	saveDiffBarConfig,
} from "./diff-bar.ts";

function tempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("diff-bar config", () => {
	it("defaults to drawing the bar", () => {
		assert.equal(DEFAULT_DIFF_BAR_CONFIG.bar, true);
		assert.equal(DIFF_BAR_CONFIG_FILENAME, "diff-bar.json");
	});

	it("falls back to the default for missing / broken / wrong-shaped files", () => {
		const dir = tempDir("pi-diff-bar-");
		assert.deepEqual(loadDiffBarConfig(path.join(dir, "nope.json")), DEFAULT_DIFF_BAR_CONFIG);
		for (const [name, content] of [
			["bad.json", "{ not json"],
			["array.json", "[]"],
			["null.json", "null"],
			["str.json", '"hello"'],
			["wrong-type.json", '{"bar":"no"}'],
		] as const) {
			const file = path.join(dir, name);
			fs.writeFileSync(file, content);
			assert.deepEqual(loadDiffBarConfig(file), DEFAULT_DIFF_BAR_CONFIG, `${name} 应退回默认值`);
		}
	});

	it("round-trips a saved value and leaves no temp file behind", () => {
		const file = path.join(tempDir("pi-diff-bar-"), "nested", "deeper", "diff-bar.json");
		assert.deepEqual(saveDiffBarConfig(file, { bar: false }), { bar: false });
		assert.deepEqual(loadDiffBarConfig(file), { bar: false });
		assert.deepEqual(saveDiffBarConfig(file, { bar: true }), { bar: true });
		assert.deepEqual(loadDiffBarConfig(file), { bar: true });
		// 原子写不该留下临时文件
		assert.deepEqual(fs.readdirSync(path.dirname(file)), ["diff-bar.json"]);
	});

	it("honors PI_DIFF_BAR_CONFIG and PI_CODING_AGENT_DIR", () => {
		assert.equal(diffBarConfigPath({ PI_DIFF_BAR_CONFIG: "/tmp/explicit.json" }), "/tmp/explicit.json");
		assert.equal(diffBarConfigPath({ PI_CODING_AGENT_DIR: "/tmp/agent" }), "/tmp/agent/diff-bar.json");
		assert.ok(diffBarConfigPath({}).endsWith(".pi/agent/diff-bar.json"));
	});

	it("expands a leading ~ in the override", () => {
		assert.equal(diffBarConfigPath({ PI_DIFF_BAR_CONFIG: "~/x.json" }), path.join(os.homedir(), "x.json"));
	});
});
